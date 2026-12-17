const crypto = require('crypto');
const fs = require('fs');
const { sameEntityId } = require('../utils/sameEntityId');
const { mapDocumentRow, normalizeStatus } = require('./docutrackerDocumentMapper');
const { isProtectedDocument } = require('./docutrackerConfidentiality');
const { initializeSigningOccurrence } = require('./docutrackerSigningContext');

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SIGNATURE_POLICIES = Object.freeze([
  'none',
  'in_app',
  'physical',
  'either',
  'both',
]);
const SIGNATURE_POLICY_SET = new Set(SIGNATURE_POLICIES);

const SIGNATURE_EVIDENCE_POLICIES = Object.freeze([
  'not_required',
  'optional',
  'required',
]);
const SIGNATURE_EVIDENCE_POLICY_SET = new Set(SIGNATURE_EVIDENCE_POLICIES);

const PHYSICAL_CAPABLE_POLICIES = new Set(['physical', 'either', 'both']);
const IN_APP_CAPABLE_POLICIES = new Set(['in_app', 'either', 'both']);
const VALID_WORKFLOW_ACTIONS = new Set(['standalone', 'approve', 'forward']);
const ACTIVE_CUSTODY_BLOCK_STATUSES = ['awaiting_receipt', 'disputed', 'missing'];
const MAYOR_FINAL_TYPES = new Set(['memo']);

function serviceError(code, message, status) {
  const err = new Error(message);
  err.code = code;
  if (status) err.status = status;
  return err;
}

function isUuid(value) {
  return UUID_RE.test(String(value || '').trim());
}

/**
 * Resolves dynamic signature & evidence policy for a workflow step with full
 * backward compatibility for legacy workflow versions storing only
 * `requires_signature`.
 */
function normalizeStepSignaturePolicy(step = {}) {
  const rawPolicy = String(
    step.signature_policy ?? step.signaturePolicy ?? ''
  ).trim().toLowerCase();
  const legacyReq =
    step.requires_signature === true || step.requiresSignature === true;
  const signaturePolicy = SIGNATURE_POLICY_SET.has(rawPolicy)
    ? rawPolicy
    : legacyReq
      ? 'in_app'
      : 'none';

  const rawEvidence = String(
    step.signature_evidence_policy ?? step.signatureEvidencePolicy ?? ''
  ).trim().toLowerCase();
  let evidencePolicy;
  if (!PHYSICAL_CAPABLE_POLICIES.has(signaturePolicy)) {
    evidencePolicy = 'not_required';
  } else if (SIGNATURE_EVIDENCE_POLICY_SET.has(rawEvidence)) {
    evidencePolicy = rawEvidence;
  } else {
    evidencePolicy = 'optional';
  }

  return {
    signature_policy: signaturePolicy,
    signature_evidence_policy: evidencePolicy,
    requires_signature: signaturePolicy !== 'none',
  };
}

/**
 * Validates explicit incoming step signature configuration on workflow publish.
 * Returns null if valid, or a user-facing validation message string.
 */
function validateStepSignaturePolicyInput(rawStep = {}, stepOrder = 1) {
  const rawPolicy = rawStep.signature_policy ?? rawStep.signaturePolicy;
  if (rawPolicy != null && String(rawPolicy).trim() !== '') {
    const normalized = String(rawPolicy).trim().toLowerCase();
    if (!SIGNATURE_POLICY_SET.has(normalized)) {
      return `Step ${stepOrder} has an invalid signature_policy '${rawPolicy}'.`;
    }
  }
  const rawEvidence =
    rawStep.signature_evidence_policy ?? rawStep.signatureEvidencePolicy;
  if (rawEvidence != null && String(rawEvidence).trim() !== '') {
    const normalizedEv = String(rawEvidence).trim().toLowerCase();
    if (!SIGNATURE_EVIDENCE_POLICY_SET.has(normalizedEv)) {
      return `Step ${stepOrder} has an invalid signature_evidence_policy '${rawEvidence}'.`;
    }
    const resolved = normalizeStepSignaturePolicy({
      ...rawStep,
      signature_evidence_policy: undefined,
    });
    if (
      !PHYSICAL_CAPABLE_POLICIES.has(resolved.signature_policy) &&
      normalizedEv !== 'not_required'
    ) {
      return `Step ${stepOrder} cannot require or accept physical signing evidence when signature_policy is '${resolved.signature_policy}'.`;
    }
  }
  return null;
}

/**
 * Evaluates whether a document's registration mode and format are compatible
 * with every enabled step in a published workflow version.
 */
function evaluateWorkflowFormatCompatibility({
  steps = [],
  documentType = '',
  registrationMode = 'native',
  documentFormat = 'digital_only',
  hasConfirmedPhysicalCustody = false,
} = {}) {
  const mode = String(registrationMode || 'native').trim().toLowerCase();
  const format = String(documentFormat || 'digital_only').trim().toLowerCase();
  const docType = String(documentType || '').trim();
  const isExternal = mode === 'external';
  const hasPhysicalOriginal =
    format === 'physical_only' ||
    format === 'physical_and_digital' ||
    hasConfirmedPhysicalCustody === true;

  const enabledSteps = (Array.isArray(steps) ? steps : [])
    .filter((s) => s && s.enabled !== false && s.is_enabled !== false)
    .map((s) => ({
      ...s,
      ...normalizeStepSignaturePolicy(s),
      requires_physical_receipt:
        s.requires_physical_receipt === true || s.requiresPhysicalReceipt === true,
    }));

  const issues = [];
  let sawPhysicalReceiptBeforeOrAt = false;

  for (let i = 0; i < enabledSteps.length; i += 1) {
    const step = enabledSteps[i];
    const isFinal = i === enabledSteps.length - 1;
    const stepName = step.label
      ? `Step ${step.step_order} (${step.label})`
      : `Step ${step.step_order}`;
    if (step.requires_physical_receipt) {
      sawPhysicalReceiptBeforeOrAt = true;
    }

    if (isExternal && format === 'digital_only' && step.requires_physical_receipt) {
      issues.push({
        code: 'DIGITAL_ONLY_PHYSICAL_RECEIPT',
        step_order: step.step_order,
        message:
          'This workflow requires receiving an original physical document, which is incompatible with a digital-only registration.',
      });
    }

    if (isExternal) {
      if (format === 'digital_only') {
        if (step.signature_policy !== 'none') {
          issues.push({
            code: 'EXTERNAL_DIGITAL_SIGNATURE_UNSUPPORTED',
            step_order: step.step_order,
            message: `${stepName} requires a signature, which is not supported for digital-only registered external documents to protect the original file.`,
          });
        }
      } else {
        // Registered external physical_only or physical_and_digital
        if (step.signature_policy === 'in_app' || step.signature_policy === 'both') {
          issues.push({
            code: 'EXTERNAL_IN_APP_SIGNATURE_UNSUPPORTED',
            step_order: step.step_order,
            message:
              'This workflow requires an in-app digital signature, which is not supported for registered external documents to protect the original file.',
          });
        }
      }
    } else {
      // Native documents
      if (
        (step.signature_policy === 'physical' || step.signature_policy === 'both') &&
        !hasPhysicalOriginal &&
        !sawPhysicalReceiptBeforeOrAt
      ) {
        issues.push({
          code: 'NATIVE_PHYSICAL_SIGNATURE_NO_CUSTODY',
          step_order: step.step_order,
          message: `${stepName} requires a physical signature, but this digital native workflow has no prior physical receipt step to establish physical custody.`,
        });
      }
    }

    if (isFinal && MAYOR_FINAL_TYPES.has(docType) && isExternal) {
      if (format === 'digital_only') {
        if (!issues.some((x) => x.step_order === step.step_order)) {
          issues.push({
            code: 'EXTERNAL_DIGITAL_MEMO_SIGNATURE_REQUIRED',
            step_order: step.step_order,
            message:
              'Official Memoranda require the Mayor’s signature before final approval, which is not supported for digital-only registered external documents.',
          });
        }
      } else if (!PHYSICAL_CAPABLE_POLICIES.has(step.signature_policy)) {
        if (!issues.some((x) => x.step_order === step.step_order)) {
          issues.push({
            code: 'EXTERNAL_MEMO_WORKFLOW_REQUIRES_IN_APP',
            step_order: step.step_order,
            message:
              'This Memorandum workflow requires an in-app digital signature at final approval. Publish a Memo workflow version that allows physical signing for external paper Memoranda.',
          });
        }
      }
    }
  }

  // Deduplicate identical messages while preserving first occurrence order.
  const seen = new Set();
  const uniqueIssues = issues.filter((item) => {
    const key = `${item.code}:${item.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const policies = enabledSteps.map((s) => s.signature_policy);
  return {
    compatible: uniqueIssues.length === 0,
    issues: uniqueIssues,
    summary: {
      step_count: enabledSteps.length,
      requires_physical_receipt: enabledSteps.some((s) => s.requires_physical_receipt),
      requires_any_signature: enabledSteps.some((s) => s.signature_policy !== 'none'),
      requires_in_app_signature: enabledSteps.some(
        (s) => s.signature_policy === 'in_app' || s.signature_policy === 'both'
      ),
      allows_physical_signature: enabledSteps.some((s) =>
        PHYSICAL_CAPABLE_POLICIES.has(s.signature_policy)
      ),
      signature_policies: Array.from(new Set(policies)),
    },
  };
}

function mapPhysicalSignatureRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    document_id: row.document_id,
    workflow_version: Number(row.workflow_version),
    step_order: Number(row.step_order),
    workflow_step_id: row.workflow_step_id || null,
    step_occurrence_id: row.step_occurrence_id,
    signatory_role: row.signatory_role || null,
    signed_by: row.signed_by,
    signer_name_snapshot: row.signer_name_snapshot,
    signer_position_snapshot: row.signer_position_snapshot || null,
    signer_role_snapshot: row.signer_role_snapshot || null,
    signing_method: row.signing_method || 'physical_attestation',
    confirmed_custody_handoff_id: row.confirmed_custody_handoff_id || null,
    confirmed_custodian_id: row.confirmed_custodian_id,
    acknowledged_personal_signature: row.acknowledged_personal_signature === true,
    signed_at: row.signed_at,
    remarks: row.remarks || null,
    has_evidence: Boolean(row.evidence_file_id),
    evidence_file_id: row.evidence_file_id || null,
    evidence_file_name: row.evidence_file_name || null,
    evidence_mime_type: row.evidence_mime_type || null,
    evidence_file_size:
      row.evidence_file_size != null ? Number(row.evidence_file_size) : null,
    evidence_checksum: row.evidence_checksum || null,
    workflow_action: row.workflow_action || null,
    invalidated_at: row.invalidated_at || null,
    invalidated_by: row.invalidated_by || null,
    invalidation_reason: row.invalidation_reason || null,
    oic_designation_id: row.oic_designation_id || null,
    oic_designation_version:
      row.oic_designation_version != null ? Number(row.oic_designation_version) : null,
    on_behalf_of_user_id: row.on_behalf_of_user_id || null,
    acting_capacity_label: row.acting_capacity_label || null,
    oic_memo_number_snapshot: row.oic_memo_number_snapshot || null,
  };
}

async function hasPhysicalSignaturesTable(client) {
  const res = await client.query(
    `SELECT to_regclass('public.docutracker_physical_signatures') IS NOT NULL AS exists`
  );
  return res.rows?.[0]?.exists === true;
}

async function hasUserPhysicallySignedStep(
  client,
  { documentId, userId, stepOccurrenceId = null, workflowVersion = null, stepOrder = null }
) {
  if (!(await hasPhysicalSignaturesTable(client))) return false;
  if (stepOccurrenceId && isUuid(stepOccurrenceId)) {
    const res = await client.query(
      `SELECT 1
       FROM docutracker_physical_signatures
       WHERE document_id = $1::uuid
         AND step_occurrence_id = $2::uuid
         AND signed_by = $3::uuid
         AND invalidated_at IS NULL
       LIMIT 1`,
      [documentId, stepOccurrenceId, userId]
    );
    return res.rowCount > 0;
  }
  const params = [documentId, userId];
  const where = [
    'document_id = $1::uuid',
    'signed_by = $2::uuid',
    'invalidated_at IS NULL',
  ];
  if (workflowVersion != null) {
    params.push(Number(workflowVersion));
    where.push(`workflow_version = $${params.length}`);
  }
  if (stepOrder != null) {
    params.push(Number(stepOrder));
    where.push(`step_order = $${params.length}`);
  }
  const res = await client.query(
    `SELECT 1 FROM docutracker_physical_signatures WHERE ${where.join(' AND ')} LIMIT 1`,
    params
  );
  return res.rowCount > 0;
}

async function listDocumentPhysicalSignatures(client, documentId) {
  if (!(await hasPhysicalSignaturesTable(client))) return [];
  const res = await client.query(
    `SELECT ps.*,
            df.file_name AS evidence_file_name,
            df.mime_type AS evidence_mime_type,
            df.file_size AS evidence_file_size
     FROM docutracker_physical_signatures ps
     LEFT JOIN docutracker_document_files df ON df.id = ps.evidence_file_id
     WHERE ps.document_id = $1::uuid
     ORDER BY ps.signed_at DESC`,
    [documentId]
  );
  return (res.rows || []).map(mapPhysicalSignatureRow);
}

async function inspectConfirmedPhysicalCustody(client, document, userId) {
  const format = String(document.document_format || 'digital_only').toLowerCase();
  const mode = String(document.registration_mode || 'native').toLowerCase();
  if (mode === 'external' && format === 'digital_only') {
    return {
      has_confirmed_custody: false,
      block_reason: 'digital_only_document',
      block_message: 'A digital-only document has no physical original to sign.',
      latest_handoff_id: null,
    };
  }
  if (document.physical_receipt_gate_handoff_id) {
    return {
      has_confirmed_custody: false,
      block_reason: 'receipt_pending',
      block_message:
        'Confirm physical receipt of the original document before recording a physical signature.',
      latest_handoff_id: null,
    };
  }
  const activeHandoff = await client.query(
    `SELECT id, status
     FROM docutracker_physical_handoffs
     WHERE document_id = $1::uuid
       AND status = ANY($2::text[])
     ORDER BY created_at DESC
     LIMIT 1`,
    [document.id, ACTIVE_CUSTODY_BLOCK_STATUSES]
  );
  if (activeHandoff.rowCount > 0) {
    const status = activeHandoff.rows[0].status;
    return {
      has_confirmed_custody: false,
      block_reason: `handoff_${status}`,
      block_message:
        status === 'missing'
          ? 'This original physical document is currently reported missing and cannot be physically signed.'
          : status === 'disputed'
            ? 'Physical custody of this document is currently disputed and must be resolved before signing.'
            : 'Confirm physical receipt of the original document before recording a physical signature.',
      latest_handoff_id: activeHandoff.rows[0].id,
    };
  }
  if (!sameEntityId(document.last_confirmed_physical_custodian_id, userId)) {
    return {
      has_confirmed_custody: false,
      block_reason: 'not_confirmed_custodian',
      block_message:
        'Only the employee with confirmed physical possession of the original document can record a physical signature.',
      latest_handoff_id: null,
    };
  }
  const receivedRes = await client.query(
    `SELECT id
     FROM docutracker_physical_handoffs
     WHERE document_id = $1::uuid
       AND status = 'received'
       AND received_by = $2::uuid
     ORDER BY received_at DESC NULLS LAST
     LIMIT 1`,
    [document.id, userId]
  );
  return {
    has_confirmed_custody: true,
    block_reason: null,
    block_message: null,
    latest_handoff_id: receivedRes.rows[0]?.id || null,
  };
}

/**
 * Evaluates whether the acting reviewer has fulfilled the current step's
 * signature obligation (including Mayor final-approval rule when applicable).
 */
async function evaluateStepSignatureFulfillment(
  client,
  { document, stepConfig, userId, isMayorFinal = false, hasInAppSignedFn, oicDesignation }
) {
  const policy = normalizeStepSignaturePolicy(stepConfig || {});
  const mode = String(document.registration_mode || 'native').toLowerCase();
  const isExternal = mode === 'external';
  const format = String(document.document_format || 'digital_only').toLowerCase();

  let effectivePolicy = policy.signature_policy;
  if (isMayorFinal && effectivePolicy === 'none') {
    effectivePolicy = isExternal && format !== 'digital_only' ? 'physical' : 'in_app';
  }

  const inAppRequired =
    effectivePolicy === 'in_app' || effectivePolicy === 'both';
  const physicalRequired =
    effectivePolicy === 'physical' || effectivePolicy === 'both';
  const eitherRequired = effectivePolicy === 'either';

  const inAppCompleted =
    !isExternal && IN_APP_CAPABLE_POLICIES.has(effectivePolicy)
      ? await hasInAppSignedFn(client, { document, userId, oicDesignation })
      : false;
  let resolvedOccurrenceId = document.current_step_occurrence_id || null;
  if (
    !resolvedOccurrenceId &&
    PHYSICAL_CAPABLE_POLICIES.has(effectivePolicy) &&
    document.id &&
    (await hasPhysicalSignaturesTable(client))
  ) {
    try {
      const occRes = await client.query(
        'SELECT current_step_occurrence_id FROM docutracker_documents WHERE id = $1::uuid LIMIT 1',
        [document.id]
      );
      resolvedOccurrenceId = occRes.rows?.[0]?.current_step_occurrence_id || null;
    } catch (_) {
      resolvedOccurrenceId = null;
    }
  }

  const physicalCompleted = PHYSICAL_CAPABLE_POLICIES.has(effectivePolicy)
    ? await hasUserPhysicallySignedStep(client, {
        documentId: document.id,
        userId,
        stepOccurrenceId: resolvedOccurrenceId,
        workflowVersion: document.workflow_version || null,
        stepOrder: document.current_step || 1,
      })
    : false;

  let satisfied = true;
  if (effectivePolicy === 'in_app') {
    satisfied = inAppCompleted;
  } else if (effectivePolicy === 'physical') {
    satisfied = physicalCompleted;
  } else if (effectivePolicy === 'either') {
    satisfied = isExternal ? physicalCompleted : inAppCompleted || physicalCompleted;
  } else if (effectivePolicy === 'both') {
    satisfied = inAppCompleted && physicalCompleted;
  }

  const availableMethods = [];
  if (
    !isExternal &&
    IN_APP_CAPABLE_POLICIES.has(effectivePolicy)
  ) {
    availableMethods.push('in_app');
  }
  if (
    PHYSICAL_CAPABLE_POLICIES.has(effectivePolicy) &&
    !(isExternal && format === 'digital_only')
  ) {
    availableMethods.push('physical');
  }

  const completedCount =
    effectivePolicy === 'both'
      ? (inAppCompleted ? 1 : 0) + (physicalCompleted ? 1 : 0)
      : satisfied && effectivePolicy !== 'none'
        ? 1
        : 0;
  const requiredCount =
    effectivePolicy === 'both' ? 2 : effectivePolicy === 'none' ? 0 : 1;

  return {
    signature_policy: effectivePolicy,
    signature_evidence_policy: policy.signature_evidence_policy,
    requires_signature: effectivePolicy !== 'none',
    in_app_required: inAppRequired,
    physical_required: physicalRequired,
    either_method: eitherRequired,
    in_app_completed: inAppCompleted,
    physical_completed: physicalCompleted,
    satisfied,
    completed_count: completedCount,
    required_count: requiredCount,
    available_methods: availableMethods,
  };
}

/**
 * Read-only summary of the current step's dynamic signature state, custody
 * readiness, authorized actions, and historical physical signing records.
 */
async function getDocumentSignatureStatus(pool, user, documentId, { receiptContinuation = false } = {}) {
  if (!isUuid(documentId)) throw serviceError('NOT_FOUND', 'Document not found', 404);
  const workflow = require('./docutrackerWorkflowService');
  const docRes = await pool.query(
    'SELECT * FROM docutracker_documents WHERE id = $1::uuid AND deleted_at IS NULL LIMIT 1',
    [documentId]
  );
  const doc = docRes.rows[0];
  if (!doc) throw serviceError('NOT_FOUND', 'Document not found', 404);
  if (!(await workflow.canUserPerformDocumentAction(pool, { user, document: doc, action: 'view' }))) {
    throw serviceError('FORBIDDEN', 'You do not have access to this document', 403);
  }
  if (doc.source_module) {
    return {
      document_id: doc.id,
      registration_mode: 'native',
      document_format: doc.document_format || 'digital_only',
      workflow_version: doc.workflow_version || null,
      current_step: doc.current_step || null,
      step_occurrence_id: doc.current_step_occurrence_id || null,
      signature_policy: 'none',
      signature_evidence_policy: 'not_required',
      requires_signature: false,
      in_app_completed: false,
      physical_completed: false,
      satisfied: true,
      completed_count: 0,
      required_count: 0,
      available_methods: [],
      has_confirmed_custody: false,
      custody_block_reason: null,
      custody_block_message: null,
      can_record_physical: false,
      can_record_standalone: false,
      can_sign_and_approve: false,
      can_sign_and_forward: false,
      is_final_step: false,
      physical_signatures: [],
    };
  }

  const config = await workflow.getRoutingConfig(
    pool,
    doc.document_type,
    doc.workflow_version || null
  );
  const steps = workflow.parseSteps(config?.steps || []);
  const stepOrder = Number(doc.current_step || 1);
  const currentStep = workflow.getStepByOrder(steps, stepOrder);
  const nextStep = workflow.nextStepFromConfig(config, stepOrder);
  const isFinalStep = Boolean(currentStep) && !nextStep;
  const status = normalizeStatus(doc.status);
  const isActionableStatus = ['in_review', 'overdue', 'escalated', 'returned'].includes(status);
  const isMayorFinal = await workflow.isMayorFinalApproval(pool, { document: doc, config });
  const inAppAuthority = isActionableStatus
    ? await workflow.resolveAddOwnSignatureAuth(pool, { document: doc, user })
    : null;

  const fulfillment = await evaluateStepSignatureFulfillment(pool, {
    document: doc,
    stepConfig: currentStep,
    userId: user.id,
    isMayorFinal,
    hasInAppSignedFn: workflow.hasUserSignedDocument,
    oicDesignation: inAppAuthority?.oic_designation ?? null,
  });

  const custody = await inspectConfirmedPhysicalCustody(pool, doc, user.id);
  const approveAuth = isActionableStatus
    ? await workflow.authorizeStepWorkflowAction(pool, {
        user,
        document: doc,
        action: 'approve',
        ignorePhysicalReceiptGate: true,
        oicActionOverride: 'sign_physical',
        exactOicOnly: receiptContinuation,
        config,
      })
    : {
        allowed: false,
        acting_as: null,
        oic_designation: null,
        block_code: null,
        block_message: null,
      };
  const forwardAuth =
    isActionableStatus && Boolean(nextStep)
      ? await workflow.authorizeStepWorkflowAction(pool, {
          user,
          document: doc,
          action: 'forward',
          ignorePhysicalReceiptGate: true,
          oicActionOverride: 'sign_physical',
          exactOicOnly: receiptContinuation,
          config,
        })
      : {
          allowed: false,
          acting_as: null,
          oic_designation: null,
          block_code: null,
          block_message: null,
        };

  const activeOic = approveAuth.oic_designation || forwardAuth.oic_designation || null;
  const activeOicActions = Array.isArray(activeOic?.allowed_actions)
    ? activeOic.allowed_actions
    : [];
  const canSignPhysicallyOnStep = approveAuth.allowed || forwardAuth.allowed;
  const allowApprove =
    approveAuth.allowed && (!activeOic || activeOicActions.includes('approve'));
  const allowForward =
    forwardAuth.allowed &&
    Boolean(nextStep) &&
    (!activeOic || activeOicActions.includes('forward'));
  const mayorOk =
    !isMayorFinal ||
    (await workflow.isAuthorizedMayorOrOic(pool, {
      document: doc,
      userId: user.id,
      action: 'sign_physical',
    }));

  const physicalAllowedByPolicy =
    fulfillment.available_methods.includes('physical') &&
    !fulfillment.physical_completed;
  const canRecordPhysical =
    isActionableStatus &&
    physicalAllowedByPolicy &&
    custody.has_confirmed_custody &&
    canSignPhysicallyOnStep &&
    (!isMayorFinal || mayorOk);

  const canCompleteTransitionAfterPhysical =
    fulfillment.signature_policy !== 'both' || fulfillment.in_app_completed;

  const physicalSignatures = await listDocumentPhysicalSignatures(pool, doc.id);
  const receiptActions = receiptContinuation && isActionableStatus && currentStep
    ? await workflow.getReceiptWorkflowActions(pool, { user, document: doc, config, isMayorFinal })
    : [];

  return {
    document_id: doc.id,
    registration_mode: doc.registration_mode || 'native',
    document_format: doc.document_format || 'digital_only',
    workflow_version: doc.workflow_version || (config?.version ?? null),
    current_step: doc.current_step || null,
    current_step_label: currentStep?.label || null,
    step_occurrence_id: doc.current_step_occurrence_id || null,
    ...fulfillment,
    has_confirmed_custody: custody.has_confirmed_custody,
    custody_block_reason: custody.block_reason,
    custody_block_message: custody.block_message,
    acting_as: approveAuth.acting_as || forwardAuth.acting_as || null,
    oic_block_code: canSignPhysicallyOnStep ? null : (approveAuth.block_code || forwardAuth.block_code || null),
    oic_block_message: canSignPhysicallyOnStep ? null : (approveAuth.block_message || forwardAuth.block_message || null),
    active_oic_designation: activeOic
      ? {
          id: activeOic.id,
          acting_title: activeOic.acting_title,
          memo_number: activeOic.memo_number,
          effective_to: activeOic.effective_end_at || activeOic.effective_to || null,
          primary_user_id: activeOic.primary_user_id,
          primary_user_name: activeOic.primary_user_name || null,
        }
      : null,
    can_record_physical: canRecordPhysical,
    can_record_standalone: canRecordPhysical,
    can_sign_and_approve:
      canRecordPhysical &&
      allowApprove &&
      mayorOk &&
      canCompleteTransitionAfterPhysical,
    can_sign_and_forward:
      canRecordPhysical &&
      allowForward &&
      canCompleteTransitionAfterPhysical,
    is_final_step: isFinalStep,
    physical_signatures: physicalSignatures,
    ...(receiptActions.length ? {
      receipt_continuation: {
        workflow_state: workflow.workflowActionState(doc, user),
        actions: receiptActions,
        type_requires_release: isFinalStep
          ? await workflow.typeRequiresRelease(pool, doc.document_type)
          : null,
      },
    } : {}),
  };
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function buildRequestFingerprint({
  workflowAction,
  remarks,
  evidenceChecksum,
  expectedWorkflowState,
}) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        workflow_action: String(workflowAction || 'standalone'),
        remarks: String(remarks || ''),
        evidence_checksum: evidenceChecksum || null,
        expected_workflow_state: expectedWorkflowState,
      })
    )
    .digest('hex');
}

/**
 * Atomically records an authenticated employee's physical signing attestation
 * (with optional or required supporting evidence) and optionally performs
 * Sign & Approve or Sign & Forward in the exact same PostgreSQL transaction.
 */
async function recordPhysicalSignature(
  pool,
  user,
  documentId,
  payload = {},
  uploadedFile = null
) {
  if (!isUuid(documentId)) throw serviceError('NOT_FOUND', 'Document not found', 404);
  if (!user?.id || !isUuid(user.id)) {
    throw serviceError('FORBIDDEN', 'An active authenticated session is required.', 403);
  }

  const workflowAction = String(
    payload.workflow_action ?? payload.workflowAction ?? 'standalone'
  ).trim().toLowerCase();
  if (!VALID_WORKFLOW_ACTIONS.has(workflowAction)) {
    throw serviceError(
      'VALIDATION',
      'workflow_action must be standalone, approve, or forward.',
      400
    );
  }

  const ackRaw =
    payload.acknowledged_personal_signature ?? payload.acknowledgedPersonalSignature;
  const acknowledged = ackRaw === true || String(ackRaw).toLowerCase() === 'true';
  if (!acknowledged) {
    throw serviceError(
      'VALIDATION',
      'You must confirm that you personally signed the original physical document.',
      400
    );
  }

  const remarks =
    typeof payload.remarks === 'string' && payload.remarks.trim()
      ? payload.remarks.trim()
      : null;
  if (remarks && remarks.length > 1000) {
    throw serviceError('VALIDATION', 'Remarks must be 1000 characters or fewer.', 400);
  }

  const idempotencyKey =
    typeof (payload.idempotency_key ?? payload.idempotencyKey) === 'string' &&
    String(payload.idempotency_key ?? payload.idempotencyKey).trim()
      ? String(payload.idempotency_key ?? payload.idempotencyKey).trim().slice(0, 128)
      : null;

  const evidenceChecksum =
    uploadedFile?.absPath && fs.existsSync(uploadedFile.absPath)
      ? sha256File(uploadedFile.absPath)
      : null;

  const workflow = require('./docutrackerWorkflowService');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Document-first row lock.
    const docRes = await client.query(
      'SELECT * FROM docutracker_documents WHERE id = $1::uuid AND deleted_at IS NULL FOR UPDATE',
      [documentId]
    );
    const doc = docRes.rows[0];
    if (!doc) throw serviceError('NOT_FOUND', 'Document not found', 404);
    if (doc.source_module) {
      throw serviceError(
        'VALIDATION',
        'Source-module records do not support DocuTracker physical signing.',
        400
      );
    }

    // Active authenticated signer check + identity snapshot.
    const signerRes = await client.query(
      `SELECT u.id, u.full_name, u.role, COALESCE(u.is_active, true) AS is_active,
              p.name AS position_name
       FROM users u
       LEFT JOIN assignments a
         ON a.employee_id = u.id
        AND COALESCE(a.is_active, true) = true
        AND a.effective_from <= CURRENT_DATE
        AND (a.effective_to IS NULL OR a.effective_to >= CURRENT_DATE)
       LEFT JOIN positions p ON p.id = a.position_id
       WHERE u.id = $1::uuid
       ORDER BY a.effective_from DESC NULLS LAST
       LIMIT 1`,
      [user.id]
    );
    const signerRow = signerRes.rows[0];
    if (!signerRow || signerRow.is_active !== true) {
      throw serviceError('FORBIDDEN', 'Only an active user account can record a signature.', 403);
    }

    if (!(await workflow.canUserPerformDocumentAction(client, { user, document: doc, action: 'view' }))) {
      throw serviceError('FORBIDDEN', 'You do not have access to this document.', 403);
    }

    const requestFingerprint = buildRequestFingerprint({
      workflowAction,
      remarks,
      evidenceChecksum,
      expectedWorkflowState: payload.expected_workflow_state,
    });

    // Idempotent retry check (evaluated BEFORE step/status checks so legitimate
    // retries after Sign & Approve / Sign & Forward replay cleanly).
    if (idempotencyKey) {
      const prior = await client.query(
        `SELECT request_fingerprint, response_payload
         FROM docutracker_physical_signatures
         WHERE document_id = $1::uuid
           AND signed_by = $2::uuid
           AND idempotency_key = $3
         LIMIT 1`,
        [documentId, user.id, idempotencyKey]
      );
      if (prior.rowCount > 0) {
        const stored = prior.rows[0];
        if (
          stored.request_fingerprint &&
          stored.request_fingerprint !== requestFingerprint
        ) {
          throw serviceError(
            'CONFLICT',
            'This idempotency key was already used with different signing details.',
            409
          );
        }
        await client.query('COMMIT');
        return {
          ...(stored.response_payload || {}),
          already_recorded: true,
        };
      }
    }

    workflow.assertWorkflowActionState(doc, user, payload.expected_workflow_state);
    const exactOicOnly = payload.expected_workflow_state !== undefined;
    const status = normalizeStatus(doc.status);
    if (!['in_review', 'overdue', 'escalated', 'returned'].includes(status)) {
      throw serviceError(
        'VALIDATION',
        `Physical signature cannot be recorded while the document is in '${status}' status.`,
        400
      );
    }

    const config = await workflow.getRoutingConfig(
      client,
      doc.document_type,
      doc.workflow_version || null
    );
    const steps = workflow.parseSteps(config?.steps || []);
    const stepOrder = Number(doc.current_step || 1);
    const currentStep = workflow.getStepByOrder(steps, stepOrder);
    if (!currentStep) {
      throw serviceError('VALIDATION', 'Current workflow step configuration was not found.', 400);
    }

    // Current-step assignee & step-scoped OIC authorization (never bypassed by admin role).
    const oic = require('./docutrackerOicDesignationService');
    let oicDesignation = null;
    let canApproveStep = false;
    let canForwardStep = false;
    let blockMessage =
      'Only an assigned reviewer or authorized Officer-in-Charge for the current workflow step can record a physical signature.';

    if (workflowAction === 'approve' || workflowAction === 'forward') {
      const signAuth = await workflow.authorizeStepWorkflowAction(client, {
        user,
        document: doc,
        action: workflowAction,
        lockForShare: true,
        oicActionOverride: 'sign_physical',
        exactOicOnly,
        config,
      });
      if (!signAuth.allowed) {
        if (signAuth.block_code === 'physical_receipt_required') {
          throw serviceError('VALIDATION', signAuth.block_message, 400);
        }
        throw serviceError('FORBIDDEN', signAuth.block_message || blockMessage, 403);
      }
      oicDesignation = signAuth.oic_designation || null;
      if (oicDesignation) {
        const oicActions = Array.isArray(oicDesignation.allowed_actions)
          ? oicDesignation.allowed_actions
          : [];
        if (!oicActions.includes(workflowAction)) {
          throw serviceError(
            'FORBIDDEN',
            `Your OIC designation does not permit '${workflowAction}' on this workflow step.`,
            403
          );
        }
      }
      canApproveStep = workflowAction === 'approve';
      canForwardStep = workflowAction === 'forward';
    } else {
      const approveAuth = await workflow.authorizeStepWorkflowAction(client, {
        user,
        document: doc,
        action: 'approve',
        lockForShare: true,
        ignorePhysicalReceiptGate: true,
        oicActionOverride: 'sign_physical',
        exactOicOnly,
        config,
      });
      const forwardAuth = approveAuth.allowed
        ? { allowed: false, oic_designation: null, block_message: null }
        : await workflow.authorizeStepWorkflowAction(client, {
            user,
            document: doc,
            action: 'forward',
            lockForShare: true,
            ignorePhysicalReceiptGate: true,
            oicActionOverride: 'sign_physical',
            exactOicOnly,
            config,
          });
      canApproveStep = approveAuth.allowed === true;
      canForwardStep = forwardAuth.allowed === true;
      oicDesignation = approveAuth.oic_designation || forwardAuth.oic_designation || null;
      if (!canApproveStep && !canForwardStep) {
        blockMessage = approveAuth.block_message || forwardAuth.block_message || blockMessage;
        throw serviceError('FORBIDDEN', blockMessage, 403);
      }
    }

    const isMayorFinal = await workflow.isMayorFinalApproval(client, {
      document: doc,
      config,
    });
    if (isMayorFinal) {
      const mayorAllowed = await workflow.isAuthorizedMayorOrOic(client, {
        document: doc,
        userId: user.id,
        action: workflowAction === 'approve' ? 'approve' : 'sign_physical',
        lockForShare: true,
        oicDesignation,
      });
      if (!mayorAllowed) {
        throw serviceError(
          'FORBIDDEN',
          'Only the active Mayor or an authorized Officer-in-Charge can sign and issue this Memorandum at final approval.',
          403
        );
      }
    }

    const stepContext = await workflow.resolveCurrentWorkflowStepContext(client, { document: doc, config });
    const stepOccurrenceId = await initializeSigningOccurrence(client, doc, stepContext);
    const fulfillment = await evaluateStepSignatureFulfillment(client, {
      document: doc,
      stepConfig: currentStep,
      userId: user.id,
      isMayorFinal,
      hasInAppSignedFn: workflow.hasUserSignedDocument,
      oicDesignation,
    });

    if (!fulfillment.available_methods.includes('physical')) {
      throw serviceError(
        'VALIDATION',
        'Physical signing is not enabled or compatible for this document at the current workflow step.',
        400
      );
    }

    if (fulfillment.physical_completed) {
      throw serviceError(
        'CONFLICT',
        'You have already recorded your physical signature for this workflow step.',
        409
      );
    }

    // Confirmed physical custody enforcement.
    const custody = await inspectConfirmedPhysicalCustody(client, doc, user.id);
    if (!custody.has_confirmed_custody) {
      throw serviceError('CONFLICT', custody.block_message, 409);
    }

    // Supporting evidence policy enforcement.
    const evidencePolicy = fulfillment.signature_evidence_policy;
    if (evidencePolicy === 'required' && !uploadedFile) {
      throw serviceError(
        'VALIDATION',
        'This workflow step requires attaching signed supporting evidence (PDF, JPG, or PNG) before completing physical signing.',
        400
      );
    }
    if (evidencePolicy === 'not_required' && uploadedFile) {
      throw serviceError(
        'VALIDATION',
        'This workflow step does not accept signing evidence attachments.',
        400
      );
    }

    // Store optional/required evidence separately from the document's reference file.
    let evidenceFileId = null;
    if (uploadedFile) {
      const nextVer = await client.query(
        `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
         FROM docutracker_document_files
         WHERE document_id = $1::uuid AND file_name = $2`,
        [documentId, uploadedFile.fileName]
      );
      const version = Number(nextVer.rows?.[0]?.next_version || 1);
      const fileIns = await client.query(
        `INSERT INTO docutracker_document_files
           (document_id, file_name, file_path, mime_type, file_size, checksum,
            version, uploaded_by, is_current, file_kind)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::uuid, false, 'physical_signature_evidence')
         RETURNING id`,
        [
          documentId,
          uploadedFile.fileName,
          uploadedFile.relPath,
          uploadedFile.mimeType || null,
          uploadedFile.fileSize ?? null,
          evidenceChecksum,
          version,
          user.id,
        ]
      );
      evidenceFileId = fileIns.rows[0].id;
    }

    // Resolve optional normalized workflow_step_id.
    const wsRes = await client.query(
      `SELECT id
       FROM docutracker_workflow_steps
       WHERE document_type = $1
         AND workflow_version = $2
         AND step_order = $3
       LIMIT 1`,
      [doc.document_type, Number(doc.workflow_version || config?.version || 1), stepOrder]
    );
    const workflowStepId = wsRes.rows[0]?.id || null;
    const signatoryRole = isMayorFinal
      ? 'memo_approved_by'
      : currentStep.label || null;

    const sigIns = await client.query(
      `INSERT INTO docutracker_physical_signatures
         (document_id, workflow_version, step_order, workflow_step_id,
          step_occurrence_id, signatory_role, signed_by, signer_name_snapshot,
          signer_position_snapshot, signer_role_snapshot, signing_method,
          confirmed_custody_handoff_id, confirmed_custodian_id,
          acknowledged_personal_signature, remarks, evidence_file_id,
          evidence_checksum, workflow_action, idempotency_key, request_fingerprint)
       VALUES ($1::uuid, $2, $3, $4::uuid,
               $5::uuid, $6, $7::uuid, $8,
               $9, $10, 'physical_attestation',
               $11::uuid, $7::uuid,
               true, $12, $13::uuid,
               $14, $15, $16, $17)
       RETURNING *`,
      [
        documentId,
        Number(doc.workflow_version || config?.version || 1),
        stepOrder,
        workflowStepId,
        stepOccurrenceId,
        signatoryRole,
        user.id,
        String(signerRow.full_name || 'Employee').trim(),
        signerRow.position_name ? String(signerRow.position_name).trim() : null,
        signerRow.role ? String(signerRow.role).trim() : null,
        custody.latest_handoff_id,
        remarks,
        evidenceFileId,
        evidenceChecksum,
        workflowAction,
        idempotencyKey,
        requestFingerprint,
      ]
    );
    const createdSig = sigIns.rows[0];
    createdSig.evidence_file_name = uploadedFile?.fileName || null;
    createdSig.evidence_mime_type = uploadedFile?.mimeType || null;
    createdSig.evidence_file_size = uploadedFile?.fileSize ?? null;

    if (oicDesignation && (await oic.hasOicDesignationSchema(client))) {
      await client.query(
        `UPDATE docutracker_physical_signatures
         SET oic_designation_id = $2::uuid,
             oic_designation_version = $3,
             on_behalf_of_user_id = $4::uuid,
             acting_capacity_label = $5,
             oic_memo_number_snapshot = $6
         WHERE id = $1::uuid`,
        [
          createdSig.id,
          oicDesignation.id,
          Number(oicDesignation.version_no || 1),
          oicDesignation.primary_user_id,
          oicDesignation.acting_title,
          oicDesignation.memo_number,
        ]
      );
      createdSig.oic_designation_id = oicDesignation.id;
      createdSig.oic_designation_version = Number(oicDesignation.version_no || 1);
      createdSig.on_behalf_of_user_id = oicDesignation.primary_user_id;
      createdSig.acting_capacity_label = oicDesignation.acting_title;
      createdSig.oic_memo_number_snapshot = oicDesignation.memo_number;
      await oic.appendOicEvent(client, {
        designationId: oicDesignation.id,
        eventType: 'delegated_action_used',
        actorId: user.id,
        remarks: `Recorded physical signature as ${oicDesignation.acting_title} (Memo ${oicDesignation.memo_number})`,
        metadata: {
          document_id: documentId,
          physical_signature_id: createdSig.id,
          signing_method: 'physical_attestation',
          workflow_action: workflowAction,
        },
      });
    }

    await client.query(
      `INSERT INTO docutracker_document_history
         (document_id, action, actor_id, actor_name, from_step, to_step,
          from_status, to_status, remarks, metadata)
       VALUES ($1::uuid, 'physical_signed', $2::uuid, $3, $4, $4, $5, $5, $6, $7::jsonb)`,
      [
        documentId,
        user.id,
        String(signerRow.full_name || 'Employee').trim(),
        stepOrder,
        status,
        remarks || 'Confirmed personal physical signature on original document.',
        JSON.stringify({
          physical_signature_id: createdSig.id,
          workflow_version: Number(doc.workflow_version || config?.version || 1),
          step_order: stepOrder,
          step_occurrence_id: stepOccurrenceId,
          signing_method: 'physical_attestation',
          has_evidence: Boolean(evidenceFileId),
          evidence_file_id: evidenceFileId,
          workflow_action: workflowAction,
          ...(oicDesignation
            ? {
                oic_designation_id: oicDesignation.id,
                oic_designation_version: Number(oicDesignation.version_no || 1),
                on_behalf_of_user_id: oicDesignation.primary_user_id,
                acting_capacity_label: oicDesignation.acting_title,
                oic_memo_number: oicDesignation.memo_number,
              }
            : {}),
        }),
      ]
    );

    if (doc.created_by && !sameEntityId(doc.created_by, user.id)) {
      await client.query(
        `INSERT INTO docutracker_notifications
           (document_id, user_id, type, event_key, title, body)
         VALUES ($1::uuid, $2::uuid, 'physical_signature_recorded', $3, $4, $5)
         ON CONFLICT (document_id, user_id, type, event_key)
         WHERE event_key IS NOT NULL
         DO NOTHING`,
        [
          documentId,
          doc.created_by,
          `physical_signed:${createdSig.id}`,
          isProtectedDocument(doc) ? 'Document update' : 'Physical signature recorded',
          isProtectedDocument(doc) ? 'A document requires your authorized attention.'
            : `${signerRow.full_name || 'A reviewer'} confirmed physically signing "${doc.title}".`,
        ]
      );
    }

    let finalDocument = mapDocumentRow(doc);
    let transitioned = false;
    if (workflowAction === 'approve' || workflowAction === 'forward') {
      try {
        finalDocument = await workflow.transitionDocument(
          pool,
          user,
          documentId,
          workflowAction,
          {
            remarks,
            idempotency_key: idempotencyKey
              ? `phys_sign_${workflowAction}_${idempotencyKey}`
              : undefined,
          },
          { joinTransaction: true, client, newPhysicalSignature: createdSig, exactOicOnly }
        );
        transitioned = true;
      } catch (transitionErr) {
        if (transitionErr?.statusCode === 428) {
          throw transitionErr;
        }
        const baseMsg =
          transitionErr?.message || `Unable to ${workflowAction} this document.`;
        throw serviceError(
          transitionErr?.code || 'VALIDATION',
          `${baseMsg} Your physical signing record was not saved—you do not need to sign the paper again; resolve the issue and retry recording.`,
          transitionErr?.status
        );
      }
    }

    if (!transitioned && isProtectedDocument(doc) &&
        !(await workflow.canUserPerformDocumentAction(client, { user, document: doc, action: 'view' }))) {
      finalDocument = { id: doc.id, status: doc.status, content_redacted: true };
    }
    const responsePayload = {
      physical_signature: finalDocument.content_redacted
        ? { id: createdSig.id, signed_at: createdSig.signed_at }
        : mapPhysicalSignatureRow(createdSig),
      document: finalDocument,
      workflow_action: workflowAction,
      transitioned,
      already_recorded: false,
    };

    if (idempotencyKey) {
      const persisted = {
        ...responsePayload,
        document: { ...responsePayload.document },
      };
      delete persisted.document.physical_qr_token;
      await client.query(
        `UPDATE docutracker_physical_signatures
         SET response_payload = $2::jsonb
         WHERE id = $1::uuid`,
        [createdSig.id, JSON.stringify(persisted)]
      );
    }

    await client.query('COMMIT');
    return responsePayload;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (
      err?.code === '23505' &&
      String(err?.constraint || '').includes('active_obligation')
    ) {
      throw serviceError(
        'CONFLICT',
        'You have already recorded your physical signature for this workflow step.',
        409
      );
    }
    if (
      err?.code === '23505' &&
      String(err?.constraint || '').includes('physical_signatures_idem')
    ) {
      throw serviceError(
        'CONFLICT',
        'A duplicate signing request is already being processed. Refresh and check status.',
        409
      );
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Authorized lookup for downloading or previewing physical signature evidence.
 */
async function getPhysicalSignatureEvidence(pool, user, documentId, signatureId) {
  if (!isUuid(documentId) || !isUuid(signatureId)) {
    throw serviceError('NOT_FOUND', 'Signing evidence not found.', 404);
  }
  const workflow = require('./docutrackerWorkflowService');
  const docRes = await pool.query(
    'SELECT * FROM docutracker_documents WHERE id = $1::uuid AND deleted_at IS NULL LIMIT 1',
    [documentId]
  );
  const doc = docRes.rows[0];
  if (!doc) throw serviceError('NOT_FOUND', 'Document not found', 404);
  const canReadEvidence = await workflow.canUserPerformDocumentAction(pool, {
    user,
    document: doc,
    action: 'download',
  });
  if (!canReadEvidence) {
    throw serviceError('FORBIDDEN', 'You do not have permission to open supporting evidence for this document.', 403);
  }
  const res = await pool.query(
    `SELECT df.id, df.file_path, df.file_name, df.mime_type, df.file_size, df.checksum
     FROM docutracker_physical_signatures ps
     JOIN docutracker_document_files df ON df.id = ps.evidence_file_id
     WHERE ps.id = $1::uuid
       AND ps.document_id = $2::uuid
       AND df.document_id = ps.document_id
       AND df.uploaded_by IS NOT DISTINCT FROM ps.signed_by
       AND df.checksum = ps.evidence_checksum
       AND df.file_kind = 'physical_signature_evidence'
     LIMIT 1`,
    [signatureId, documentId]
  );
  if (!res.rowCount) {
    throw serviceError('NOT_FOUND', 'No supporting evidence is attached to this signature.', 404);
  }
  return res.rows[0];
}

module.exports = {
  SIGNATURE_POLICIES,
  SIGNATURE_EVIDENCE_POLICIES,
  PHYSICAL_CAPABLE_POLICIES,
  IN_APP_CAPABLE_POLICIES,
  normalizeStepSignaturePolicy,
  validateStepSignaturePolicyInput,
  evaluateWorkflowFormatCompatibility,
  evaluateStepSignatureFulfillment,
  hasUserPhysicallySignedStep,
  listDocumentPhysicalSignatures,
  inspectConfirmedPhysicalCustody,
  getDocumentSignatureStatus,
  recordPhysicalSignature,
  getPhysicalSignatureEvidence,
};
