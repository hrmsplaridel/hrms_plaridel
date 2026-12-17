const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/docutrackerSigningUnitDependencies');

const workflow = require('../src/services/docutrackerWorkflowService');
const oic = require('../src/services/docutrackerOicDesignationService');
const physicalSig = require('../src/services/docutrackerPhysicalSignatureService');

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const STEP_1_ID = '22222222-2222-4222-8222-222222222201';
const STEP_2_ID = '22222222-2222-4222-8222-222222222202';
const STEP_3_ID = '22222222-2222-4222-8222-222222222203';
const STEP_2_V1_ID = '22222222-2222-4222-8222-222222222299';
const PRIMARY_ID = '33333333-3333-4333-8333-333333333301';
const BACKUP_ID = '33333333-3333-4333-8333-333333333302';
const ADMIN_BACKUP_ID = '33333333-3333-4333-8333-333333333303';
const STEP_3_PRIMARY_ID = '33333333-3333-4333-8333-333333333304';
const CREATOR_ID = '33333333-3333-4333-8333-333333333305';
const OIC_ID = '44444444-4444-4444-8444-444444444401';

function buildStepConfig({
  stepOrder = 2,
  label = 'Budget Review',
  signaturePolicy = 'none',
  allowedActions = ['approve', 'forward', 'return', 'reject'],
  primaryId = PRIMARY_ID,
  backupIds = [BACKUP_ID],
} = {}) {
  return {
    step_order: stepOrder,
    assignee_type: 'user',
    assignee_source: 'specific_users',
    label,
    enabled: true,
    requires_signature: signaturePolicy !== 'none',
    signature_policy: signaturePolicy,
    signature_evidence_policy: signaturePolicy === 'physical' ? 'optional' : 'not_required',
    user_ids: [primaryId, ...backupIds],
    allowed_actions: allowedActions,
  };
}

function makeWorkflowMockClient({
  documentType = 'purchaseRequest',
  workflowVersion = 2,
  currentStep = 2,
  stepRows = {
    1: { id: STEP_1_ID, label: 'Initial Check', primary: PRIMARY_ID, backups: [BACKUP_ID], signature_policy: 'none' },
    2: { id: STEP_2_ID, label: 'Budget Review', primary: PRIMARY_ID, backups: [BACKUP_ID, ADMIN_BACKUP_ID], signature_policy: 'none' },
    3: { id: STEP_3_ID, label: 'Final Approval', primary: STEP_3_PRIMARY_ID, backups: [BACKUP_ID], signature_policy: 'none' },
  },
  oicDesignations = [],
  documentOverrides = {},
  onWrite = null,
} = {}) {
  const steps = Object.entries(stepRows).map(([order, cfg]) =>
    buildStepConfig({
      stepOrder: Number(order),
      label: cfg.label,
      signaturePolicy: cfg.signature_policy || 'none',
      allowedActions: cfg.allowed_actions || ['approve', 'forward', 'return', 'reject'],
      primaryId: cfg.primary,
      backupIds: cfg.backups || [],
    })
  );

  const doc = {
    id: DOC_ID,
    document_type: documentType,
    workflow_version: workflowVersion,
    current_step: currentStep,
    current_holder_id: stepRows[currentStep]?.primary || PRIMARY_ID,
    created_by: CREATOR_ID,
    status: 'in_review',
    title: 'Q4 Budget Request',
    registration_mode: 'native',
    document_format: 'physical_and_digital',
    last_confirmed_physical_custodian_id: BACKUP_ID,
    current_step_occurrence_id: '55555555-5555-4555-8555-555555555501',
    ...documentOverrides,
  };

  const writes = [];
  const query = async (sql, params = []) => {
    const s = String(sql || '');
    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (s.includes("to_regclass('public.docutracker_oic_designations')")) {
      return { rows: [{ ready: true, exists: true }], rowCount: 1 };
    }
    if (s.includes("information_schema.columns") && s.includes("workflow_step_id")) {
      return { rows: [{ cnt: 3, exists: true }], rowCount: 1 };
    }
    if (s.includes("to_regclass('public.docutracker_physical_signatures')")) {
      return { rows: [{ exists: true }], rowCount: 1 };
    }
    if (s.includes('SELECT * FROM docutracker_documents WHERE id = $1')) {
      return { rows: [doc], rowCount: 1 };
    }
    if (s.includes('FROM docutracker_routing_config_versions')) {
      return {
        rows: [{
          document_type: documentType,
          version: workflowVersion,
          steps,
          review_deadline_hours: 24,
        }],
        rowCount: 1,
      };
    }
    if (s.includes('FROM docutracker_workflow_steps') && s.includes('AND step_order = $3')) {
      const order = Number(params[2]);
      const cfg = stepRows[order];
      if (!cfg) return { rows: [], rowCount: 0 };
      return {
        rows: [{
          id: cfg.id,
          document_type: documentType,
          workflow_version: workflowVersion,
          step_order: order,
          label: cfg.label,
          enabled: true,
          assignee_source: 'specific_users',
        }],
        rowCount: 1,
      };
    }
    if (s.includes('FROM docutracker_workflow_step_assignees a') && s.includes('WHERE a.step_id = $1::uuid')) {
      const stepId = String(params[0]);
      const entry = Object.values(stepRows).find((r) => r.id === stepId);
      if (!entry) return { rows: [], rowCount: 0 };
      const actions = entry.allowed_actions || ['approve', 'forward', 'return', 'reject'];
      const rows = [
        { user_id: entry.primary, is_primary: true, backup_rank: null, is_enabled: true, allowed_actions: actions },
        ...(entry.backups || []).map((b, idx) => ({
          user_id: b,
          is_primary: false,
          backup_rank: idx + 1,
          is_enabled: true,
          allowed_actions: actions,
        })),
      ];
      return { rows, rowCount: rows.length };
    }
    if (s.includes('FROM docutracker_workflow_steps s') && s.includes('JOIN docutracker_workflow_step_assignees a') && s.includes('JOIN users u')) {
      const order = Number(params[2]);
      const cfg = stepRows[order];
      if (!cfg) return { rows: [], rowCount: 0 };
      const rows = [cfg.primary, ...(cfg.backups || [])].map((uid) => ({ user_id: uid }));
      return { rows, rowCount: rows.length };
    }
    // Primary suspension OIC check
    if (s.includes('FROM docutracker_oic_designations d') && s.includes("primary_authority_mode = 'suspend_primary'")) {
      const primaryUserId = String(params[0]);
      const dt = String(params[1]);
      const stepId = params[3] ? String(params[3]) : null;
      const now = Date.now();
      const match = oicDesignations.find((d) =>
        d.primary_user_id === primaryUserId &&
        d.primary_authority_mode === 'suspend_primary' &&
        d.status === 'approved' &&
        !d.revoked_at &&
        new Date(d.effective_start_at).getTime() <= now &&
        new Date(d.effective_end_at).getTime() > now &&
        (d.scopes || []).some((sc) =>
          sc.document_type === dt &&
          (stepId ? sc.workflow_step_id === stepId : true)
        )
      );
      return { rows: match ? [match] : [], rowCount: match ? 1 : 0 };
    }
    if (s.includes('clock_timestamp()') && s.includes('FROM docutracker_oic_designations')) {
      const match = oicDesignations.find((d) => d.id === params[0] &&
        d.status === 'approved' && !d.revoked_at && new Date(d.effective_end_at) > new Date());
      return { rows: match ? [match] : [], rowCount: match ? 1 : 0 };
    }
    // Exact step-scoped OIC lookup
    if (s.includes('FROM docutracker_oic_designations d') && s.includes('s.workflow_step_id = $4::uuid')) {
      const altId = String(params[0]);
      const priId = String(params[1]);
      const dt = String(params[2]);
      const stepId = String(params[3]);
      const action = String(params[4]);
      const wfVer = params[6] != null ? Number(params[6]) : null;
      const now = Date.now();
      const match = oicDesignations.find((d) =>
        d.alternate_user_id === altId &&
        d.primary_user_id === priId &&
        d.status === 'approved' &&
        !d.revoked_at &&
        new Date(d.effective_start_at).getTime() <= now &&
        new Date(d.effective_end_at).getTime() > now &&
        (d.allowed_actions || []).includes(action) &&
        (d.scopes || []).some((sc) =>
          sc.scope_type === 'workflow_step' &&
          sc.document_type === dt &&
          sc.workflow_step_id === stepId &&
          (wfVer == null || sc.workflow_version == null || Number(sc.workflow_version) === wfVer)
        )
      );
      return { rows: match ? [match] : [], rowCount: match ? 1 : 0 };
    }
    // Diagnostic OIC block reason query
    if (s.includes('FROM docutracker_oic_designations d') && s.includes('AS scopes')) {
      const altId = String(params[0]);
      const matched = oicDesignations.filter((d) => d.alternate_user_id === altId);
      return { rows: matched, rowCount: matched.length };
    }
    // Next-step active OIC notification query
    if (s.includes('SELECT DISTINCT d.alternate_user_id::text AS user_id') && s.includes('docutracker_oic_designation_scopes')) {
      const dt = String(params[0]);
      const wfVer = Number(params[1]);
      const stepOrder = Number(params[2]);
      const targetStep = stepRows[stepOrder];
      const now = Date.now();
      const matched = oicDesignations
        .filter(
          (d) =>
            d.status === 'approved' &&
            !d.revoked_at &&
            new Date(d.effective_start_at).getTime() <= now &&
            new Date(d.effective_end_at).getTime() > now &&
            (d.scopes || []).some(
              (sc) =>
                sc.document_type === dt &&
                Number(sc.workflow_version) === wfVer &&
                targetStep &&
                sc.workflow_step_id === targetStep.id
            )
        )
        .map((d) => ({ user_id: d.alternate_user_id }));
      return { rows: matched, rowCount: matched.length };
    }
    // Active delegated scopes list for visibility
    if (s.includes('FROM docutracker_oic_designations d') && s.includes('WHERE d.alternate_user_id = $1::uuid')) {
      const altId = String(params[0]);
      const now = Date.now();
      const out = [];
      for (const d of oicDesignations) {
        if (
          d.alternate_user_id === altId &&
          d.status === 'approved' &&
          !d.revoked_at &&
          new Date(d.effective_start_at).getTime() <= now &&
          new Date(d.effective_end_at).getTime() > now
        ) {
          for (const sc of d.scopes || []) {
            out.push({
              designation_id: d.id,
              primary_user_id: d.primary_user_id,
              allowed_actions: d.allowed_actions,
              acting_title: d.acting_title,
              memo_number: d.memo_number,
              ...sc,
            });
          }
        }
      }
      return { rows: out, rowCount: out.length };
    }
    // Users lookup
    if (s.includes('FROM users')) {
      const uid = String(params[0] || PRIMARY_ID);
      return { rows: [{ id: uid, full_name: 'Mock User', is_active: true }], rowCount: 1 };
    }
    // Routing / document update / history / OIC event writes
    if (s.startsWith('UPDATE ') || s.startsWith('INSERT ') || s.startsWith('DELETE ')) {
      writes.push({ sql: s, params });
      if (onWrite) onWrite({ sql: s, params });
      if (s.includes('UPDATE docutracker_documents') && s.includes('RETURNING *')) {
        const nextStatus = params[0];
        const nextStep = params[1];
        const nextHolder = params[2];
        return {
          rows: [{ ...doc, status: nextStatus, current_step: nextStep, current_holder_id: nextHolder }],
          rowCount: 1,
        };
      }
      if (s.includes('INSERT INTO docutracker_routing_records') && s.includes('RETURNING id')) {
        return { rows: [{ id: '66666666-6666-4666-8666-666666666601' }], rowCount: 1 };
      }
      return { rows: [{ id: '77777777-7777-4777-8777-777777777701' }], rowCount: 1 };
    }
    if (s.includes('FROM docutracker_routing_records') && s.includes('step_order = $2')) {
      return { rows: [{ assignee_id: PRIMARY_ID }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };

  const client = { query, release() {} };
  const pool = {
    query,
    connect: async () => client,
  };
  return { client, pool, doc, writes };
}

function makeOicRecord({
  id = OIC_ID,
  primaryUserId = PRIMARY_ID,
  alternateUserId = BACKUP_ID,
  status = 'approved',
  revokedAt = null,
  effectiveStartAt = new Date(Date.now() - 3600_000).toISOString(),
  effectiveEndAt = new Date(Date.now() + 86400_000).toISOString(),
  primaryAuthorityMode = 'co_sign_allowed',
  allowedActions = ['approve', 'forward', 'return', 'reject'],
  workflowStepId = STEP_2_ID,
  workflowVersion = 2,
  documentType = 'purchaseRequest',
  actingTitle = 'Officer-in-Charge, Budget Office',
  memoNumber = 'OM-2026-045',
} = {}) {
  return {
    id,
    version_no: 1,
    primary_user_id: primaryUserId,
    alternate_user_id: alternateUserId,
    primary_user_name: 'Primary Officer',
    alternate_user_name: 'Backup Officer',
    acting_title: actingTitle,
    memo_number: memoNumber,
    status,
    revoked_at: revokedAt,
    effective_start_at: effectiveStartAt,
    effective_end_at: effectiveEndAt,
    primary_authority_mode: primaryAuthorityMode,
    allowed_actions: allowedActions,
    scopes: [
      {
        scope_type: 'workflow_step',
        document_type: documentType,
        workflow_version: workflowVersion,
        workflow_step_id: workflowStepId,
        step_order_snapshot: 2,
        step_label_snapshot: 'Budget Review',
        signatory_role: `workflow_step:${workflowStepId}`,
      },
    ],
  };
}

describe('Primary and Backup Assignee integration with mandatory step-scoped OIC', () => {
  test('post-receipt actions require View and the exact current OIC scope and signing grant', async () => {
    const user = { id: BACKUP_ID, role: 'employee' };
    const read = async (designation, documentOverrides = {}) => {
      const { pool } = makeWorkflowMockClient({
        oicDesignations: designation ? [designation] : [],
        documentOverrides,
      });
      return physicalSig.getDocumentSignatureStatus(pool, user, DOC_ID, { receiptContinuation: true });
    };
    const scoped = makeOicRecord({ allowedActions: ['approve', 'sign_in_app'] });
    const status = await read(scoped);
    assert.deepEqual(status.receipt_continuation.actions, [
      { action: 'approve', can_sign_in_app: true, acting_as_oic: true },
    ]);
    assert.match(status.receipt_continuation.workflow_state, /^[a-f0-9]{64}$/);
    const approvalOnly = await read(makeOicRecord({ allowedActions: ['approve'] }));
    assert.deepEqual(approvalOnly.receipt_continuation.actions, [
      { action: 'approve', can_sign_in_app: false, acting_as_oic: true },
    ]);
    const gated = await read(scoped, { physical_receipt_gate_handoff_id: DOC_ID });
    assert.equal(gated.receipt_continuation, undefined);
    const { pool, doc } = makeWorkflowMockClient({ oicDesignations: [scoped] });
    const query = pool.query;
    pool.query = async (sql, params) => {
      if (sql.includes('FROM docutracker_permissions') && params[0][0] === 'view') {
        return {
          rows: [{ user_id: BACKUP_ID, document_type: doc.document_type, granted: false }],
          rowCount: 1,
        };
      }
      return query(sql, params);
    };
    await assert.rejects(
      physicalSig.getDocumentSignatureStatus(pool, user, DOC_ID, { receiptContinuation: true }),
      { code: 'FORBIDDEN' },
    );
    for (const designation of [
      null,
      makeOicRecord({ allowedActions: ['approve'], workflowStepId: STEP_1_ID }),
      makeOicRecord({ allowedActions: ['approve'], status: 'pending' }),
    ]) {
      const { client, doc } = makeWorkflowMockClient({
        oicDesignations: designation ? [designation] : [],
      });
      const config = await workflow.getRoutingConfig(client, doc.document_type, doc.workflow_version);
      assert.deepEqual(await workflow.getReceiptWorkflowActions(client, {
        user, document: doc, config, isMayorFinal: false,
      }), []);
    }
  });

  test('stale receipt actions fail under the workflow lock even on a return to the same step', async () => {
    const user = { id: PRIMARY_ID, role: 'employee' };
    const { pool, doc, writes } = makeWorkflowMockClient();
    const expected = workflow.workflowActionState(doc, user);
    await assert.rejects(workflow.transitionDocument(pool, user, DOC_ID, 'approve', {
      expected_workflow_state: workflow.workflowActionState(doc, { id: BACKUP_ID }),
    }), { code: 'CONFLICT' });
    doc.current_step_occurrence_id = '55555555-5555-4555-8555-555555555502';
    await assert.rejects(workflow.transitionDocument(pool, user, DOC_ID, 'approve', {
      expected_workflow_state: expected,
    }), { code: 'CONFLICT' });
    assert.deepEqual(writes, []);
  });

  test('protected View follows a valid exact-step designation and does not survive expiry, revocation or progression', async () => {
    for (const [designation, currentStep, expected] of [
      [makeOicRecord(), 2, true],
      [makeOicRecord({ status: 'revoked' }), 2, false],
      [makeOicRecord({ effectiveEndAt: new Date(Date.now() - 1000).toISOString() }), 2, false],
      [makeOicRecord({ workflowVersion: 1 }), 2, false],
      [makeOicRecord(), 3, false],
    ]) {
      const { client, doc } = makeWorkflowMockClient({
        currentStep, oicDesignations: [designation], documentOverrides: { confidentiality_level: 'restricted' },
      });
      const result = await workflow.canUserPerformDocumentAction(client, {
        user: { id: BACKUP_ID, role: 'employee' }, document: doc, action: 'view',
      });
      assert.equal(result, expected);
    }
  });

  test('an active scoped OIC can open document attachments unless View is explicitly denied', async () => {
    const designation = makeOicRecord({ workflowStepId: STEP_2_ID, workflowVersion: 2 });
    const { client, doc } = makeWorkflowMockClient({ oicDesignations: [designation] });
    const query = client.query.bind(client);
    let viewDenied = false;
    let scopeReads = 0;
    client.query = async (sql, params) => {
      if (sql.includes('FROM docutracker_permissions') && params[0][0] === 'view') {
        const rows = viewDenied ? [{ user_id: BACKUP_ID, document_type: doc.document_type, granted: false }] : [];
        return { rows, rowCount: rows.length };
      }
      if (sql.includes('SELECT a.user_id::text AS user_id') && sql.includes('JOIN users u')) {
        return { rows: [{ user_id: PRIMARY_ID }], rowCount: 1 };
      }
      if (sql.includes('FROM docutracker_routing_records rr')) return { rows: [], rowCount: 0 };
      if (sql.includes('SELECT d.id AS designation_id')) {
        scopeReads += 1;
        const rows = designation.scopes.map((scope) => ({ ...scope, primary_user_id: PRIMARY_ID }));
        return { rows, rowCount: rows.length };
      }
      return query(sql, params);
    };
    const input = { document: doc, user: { id: BACKUP_ID, role: 'employee' }, action: 'download' };
    assert.equal(await workflow.canUserPerformDocumentAction(client, input), true);
    assert.equal(scopeReads, 1);
    viewDenied = true;
    assert.equal(await workflow.canUserPerformDocumentAction(client, input), false);
    assert.equal(scopeReads, 1);
  });

  test('Primary Assignee acts normally on No Signature Required step without any OIC', async () => {
    const { client, doc } = makeWorkflowMockClient();
    for (const action of ['approve', 'forward', 'return', 'reject']) {
      const auth = await workflow.authorizeStepWorkflowAction(client, {
        user: { id: PRIMARY_ID, role: 'employee' },
        document: doc,
        action,
      });
      assert.equal(auth.allowed, true, `Primary should be allowed to ${action}`);
      assert.equal(auth.acting_as, 'primary');
      assert.equal(auth.oic_designation, null);
    }
  });

  test('Backup Assignee WITHOUT OIC is strictly blocked on ALL actions even on No Signature Required step', async () => {
    const { client, pool, doc } = makeWorkflowMockClient();
    for (const action of ['approve', 'forward', 'return', 'reject']) {
      const auth = await workflow.authorizeStepWorkflowAction(client, {
        user: { id: BACKUP_ID, role: 'employee' },
        document: doc,
        action,
      });
      assert.equal(auth.allowed, false, `Backup without OIC must be blocked from ${action}`);
      assert.equal(auth.block_code, 'backup_requires_oic');
      assert.equal(auth.is_configured_backup, true);
      assert.match(auth.block_message, /approved and active OIC designation/i);
    }

    // Cannot add own signature field
    assert.equal(
      await workflow.canAddOwnSignatureToDocument(client, {
        document: doc,
        user: { id: BACKUP_ID, role: 'employee' },
      }),
      false
    );

    // Combined Receipt & Approve must be blocked
    const physicalApproval = await workflow.describePhysicalApproval(
      client,
      { id: BACKUP_ID, role: 'employee' },
      doc
    );
    assert.equal(physicalApproval.can_approve, false);
    assert.equal(physicalApproval.approval_block, 'backup_requires_oic');

    // Permission explanation reports exact backup_requires_oic code
    const exp = await workflow.getEffectivePermissionExplanation(client, {
      user: { id: BACKUP_ID, role: 'employee' },
      action: 'approve',
      documentType: 'purchaseRequest',
      document: doc,
    });
    assert.equal(exp.final_decision, false);
    assert.equal(exp.reason, 'backup_requires_oic');

    // Physical signature status also blocks backup without OIC
    const sigStatus = await physicalSig.getDocumentSignatureStatus(
      pool,
      { id: BACKUP_ID, role: 'employee' },
      DOC_ID
    );
    assert.equal(sigStatus.can_record_physical, false);
    assert.equal(sigStatus.can_sign_and_approve, false);
    assert.equal(sigStatus.oic_block_code, 'backup_requires_oic');
  });

  test('Administrator role assigned as Backup Assignee WITHOUT OIC cannot bypass OIC requirement', async () => {
    const { client, doc } = makeWorkflowMockClient();
    const auth = await workflow.authorizeStepWorkflowAction(client, {
      user: { id: ADMIN_BACKUP_ID, role: 'admin' },
      document: doc,
      action: 'approve',
    });
    assert.equal(auth.allowed, false);
    assert.equal(auth.block_code, 'backup_requires_oic');
  });

  test('Backup Assignee is blocked across pending, scheduled, expired, and revoked OIC states', async () => {
    const cases = [
      {
        label: 'pending_verification',
        oicRec: makeOicRecord({ status: 'pending_verification' }),
        expectedCode: 'oic_pending_verification',
      },
      {
        label: 'scheduled',
        oicRec: makeOicRecord({
          status: 'approved',
          effectiveStartAt: new Date(Date.now() + 86400_000).toISOString(),
          effectiveEndAt: new Date(Date.now() + 2 * 86400_000).toISOString(),
        }),
        expectedCode: 'oic_scheduled',
      },
      {
        label: 'expired',
        oicRec: makeOicRecord({
          status: 'approved',
          effectiveStartAt: new Date(Date.now() - 2 * 86400_000).toISOString(),
          effectiveEndAt: new Date(Date.now() - 3600_000).toISOString(),
        }),
        expectedCode: 'oic_expired',
      },
      {
        label: 'revoked',
        oicRec: makeOicRecord({
          status: 'revoked',
          revokedAt: new Date().toISOString(),
        }),
        expectedCode: 'oic_revoked',
      },
    ];

    for (const c of cases) {
      const { client, doc } = makeWorkflowMockClient({ oicDesignations: [c.oicRec] });
      const auth = await workflow.authorizeStepWorkflowAction(client, {
        user: { id: BACKUP_ID, role: 'employee' },
        document: doc,
        action: 'approve',
      });
      assert.equal(auth.allowed, false, `${c.label} must be blocked`);
      assert.equal(auth.block_code, c.expectedCode);
    }
  });

  test('Step-specific isolation: active OIC for Step 2 allows Step 2 but blocks Step 3 and wrong workflow version', async () => {
    const step2Oic = makeOicRecord({
      workflowStepId: STEP_2_ID,
      workflowVersion: 2,
      allowedActions: ['approve', 'forward'],
    });

    // Step 2: allowed for approve & forward, blocked for reject (not in allowed_actions)
    const step2Env = makeWorkflowMockClient({ currentStep: 2, oicDesignations: [step2Oic] });
    const allowApprove = await workflow.authorizeStepWorkflowAction(step2Env.client, {
      user: { id: BACKUP_ID, role: 'employee' },
      document: step2Env.doc,
      action: 'approve',
    });
    assert.equal(allowApprove.allowed, true);
    assert.equal(allowApprove.acting_as, 'oic');
    assert.equal(allowApprove.oic_designation.id, OIC_ID);

    const denyReject = await workflow.authorizeStepWorkflowAction(step2Env.client, {
      user: { id: BACKUP_ID, role: 'employee' },
      document: step2Env.doc,
      action: 'reject',
    });
    assert.equal(denyReject.allowed, false);
    assert.equal(denyReject.block_code, 'oic_action_not_allowed');

    // Step 3 (same Backup configured on Step 3, same Primary for clean step mismatch test)
    const step3Env = makeWorkflowMockClient({
      currentStep: 3,
      stepRows: {
        1: { id: STEP_1_ID, label: 'Initial Check', primary: PRIMARY_ID, backups: [BACKUP_ID] },
        2: { id: STEP_2_ID, label: 'Budget Review', primary: PRIMARY_ID, backups: [BACKUP_ID] },
        3: { id: STEP_3_ID, label: 'Final Approval', primary: PRIMARY_ID, backups: [BACKUP_ID] },
      },
      oicDesignations: [step2Oic],
    });
    const denyStep3 = await workflow.authorizeStepWorkflowAction(step3Env.client, {
      user: { id: BACKUP_ID, role: 'employee' },
      document: step3Env.doc,
      action: 'approve',
    });
    assert.equal(denyStep3.allowed, false);
    assert.equal(denyStep3.block_code, 'oic_scope_mismatch');

    // Workflow version mismatch: OIC scoped to v1 step ID must not authorize v2 step
    const v1Oic = makeOicRecord({
      workflowStepId: STEP_2_V1_ID,
      workflowVersion: 1,
    });
    const v2Env = makeWorkflowMockClient({
      workflowVersion: 2,
      currentStep: 2,
      oicDesignations: [v1Oic],
    });
    const denyWrongVer = await workflow.authorizeStepWorkflowAction(v2Env.client, {
      user: { id: BACKUP_ID, role: 'employee' },
      document: v2Env.doc,
      action: 'approve',
    });
    assert.equal(denyWrongVer.allowed, false);
    assert.equal(denyWrongVer.block_code, 'oic_scope_mismatch');
  });

  test('Primary suspension OIC suspends Primary ONLY on the authorized step, not other steps', async () => {
    const suspendOic = makeOicRecord({
      workflowStepId: STEP_2_ID,
      primaryAuthorityMode: 'suspend_primary',
    });
    const step2Env = makeWorkflowMockClient({ currentStep: 2, oicDesignations: [suspendOic] });
    const blockedPrimary = await workflow.authorizeStepWorkflowAction(step2Env.client, {
      user: { id: PRIMARY_ID, role: 'employee' },
      document: step2Env.doc,
      action: 'approve',
    });
    assert.equal(blockedPrimary.allowed, false);
    assert.equal(blockedPrimary.block_code, 'primary_suspended_by_oic');

    // Step 1 is NOT covered by Step 2's OIC -> Primary retains authority on Step 1
    const step1Env = makeWorkflowMockClient({ currentStep: 1, oicDesignations: [suspendOic] });
    const allowedPrimary = await workflow.authorizeStepWorkflowAction(step1Env.client, {
      user: { id: PRIMARY_ID, role: 'employee' },
      document: step1Env.doc,
      action: 'approve',
    });
    assert.equal(allowedPrimary.allowed, true);
    assert.equal(allowedPrimary.acting_as, 'primary');
  });

  test('transitionDocument by active step-scoped OIC on No Signature Required step records OIC audit, skips unauthorized next-step backup snapshot & notification', async () => {
    const step2Oic = makeOicRecord({
      workflowStepId: STEP_2_ID,
      allowedActions: ['approve', 'forward'],
    });
    const { pool, writes } = makeWorkflowMockClient({
      currentStep: 2,
      oicDesignations: [step2Oic],
    });

    const updated = await workflow.transitionDocument(
      pool,
      { id: BACKUP_ID, role: 'employee' },
      DOC_ID,
      'approve',
      { remarks: 'Approved as OIC for Budget Review' }
    );
    assert.equal(updated.current_step, 3);

    // 1. Document history recorded OIC attribution columns + metadata
    const historyWrite = writes.find((w) =>
      w.sql.includes('INSERT INTO docutracker_document_history')
    );
    assert.ok(historyWrite, 'Expected document history insert');
    assert.ok(historyWrite.sql.includes('oic_designation_id'));
    assert.equal(historyWrite.params.includes(OIC_ID), true);
    assert.equal(historyWrite.params.includes(PRIMARY_ID), true);
    assert.equal(historyWrite.params.includes('Officer-in-Charge, Budget Office'), true);

    // 2. OIC designation audit event logged delegated_action_used
    const oicEventWrite = writes.find((w) =>
      w.sql.includes('INSERT INTO docutracker_oic_designation_events')
    );
    assert.ok(oicEventWrite, 'Expected delegated_action_used event in OIC audit log');
    assert.equal(oicEventWrite.params[0], OIC_ID);
    assert.equal(oicEventWrite.params[1], 'delegated_action_used');

    // 3. Next-step routing snapshot contains ONLY Step 3 Primary (NOT unauthorized Step 3 Backup)
    const snapshotWrites = writes.filter((w) =>
      w.sql.includes('INSERT INTO docutracker_routing_record_assignees')
    );
    const snapshottedUserIds = snapshotWrites.map((w) => w.params[1]);
    assert.deepEqual(snapshottedUserIds, [STEP_3_PRIMARY_ID]);

    // 4. Next-step assigned notification sent ONLY to Step 3 Primary (NOT unauthorized Backup)
    const notifWrites = writes.filter((w) =>
      w.sql.includes('INSERT INTO docutracker_notifications')
    );
    const notifiedUserIds = notifWrites.map((w) => w.params[1]);
    assert.deepEqual(notifiedUserIds, [STEP_3_PRIMARY_ID]);
  });

  test('validateAndBuildWorkflowStepScopes enforces exact Primary/Backup match and signature-policy compatibility', async () => {
    const stepMockClient = {
      async query(sql, params = []) {
        if (sql.includes('FROM docutracker_workflow_steps ws')) {
          return {
            rows: [{
              id: STEP_2_ID,
              document_type: 'purchaseRequest',
              workflow_version: 2,
              step_order: 2,
              label: 'Budget Review',
              enabled: true,
              assignee_source: 'specific_users',
              version_steps: [buildStepConfig({ stepOrder: 2, signaturePolicy: 'none' })],
            }],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM docutracker_workflow_step_assignees')) {
          return {
            rows: [
              { step_id: STEP_2_ID, user_id: PRIMARY_ID, is_primary: true, backup_rank: null, is_enabled: true, allowed_actions: ['approve', 'forward', 'return'] },
              { step_id: STEP_2_ID, user_id: BACKUP_ID, is_primary: false, backup_rank: 1, is_enabled: true, allowed_actions: ['approve', 'forward', 'return'] },
            ],
            rowCount: 2,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    };

    // Valid primary + backup + no-signature actions succeeds
    const valid = await oic.validateAndBuildWorkflowStepScopes(stepMockClient, {
      workflowStepIds: [STEP_2_ID],
      primaryUserId: PRIMARY_ID,
      alternateUserId: BACKUP_ID,
      allowedActions: ['approve', 'forward'],
    });
    assert.equal(valid.length, 1);
    assert.equal(valid[0].workflow_step_id, STEP_2_ID);
    assert.equal(valid[0].scope_type, 'workflow_step');

    // Wrong primary rejected
    await assert.rejects(
      () =>
        oic.validateAndBuildWorkflowStepScopes(stepMockClient, {
          workflowStepIds: [STEP_2_ID],
          primaryUserId: STEP_3_PRIMARY_ID,
          alternateUserId: BACKUP_ID,
          allowedActions: ['approve'],
        }),
      /Primary Assignee/i
    );

    // Unconfigured backup rejected
    await assert.rejects(
      () =>
        oic.validateAndBuildWorkflowStepScopes(stepMockClient, {
          workflowStepIds: [STEP_2_ID],
          primaryUserId: PRIMARY_ID,
          alternateUserId: CREATOR_ID,
          allowedActions: ['approve'],
        }),
      /Backup Assignee/i
    );

    // Signing action on No Signature Required step rejected
    await assert.rejects(
      () =>
        oic.validateAndBuildWorkflowStepScopes(stepMockClient, {
          workflowStepIds: [STEP_2_ID],
          primaryUserId: PRIMARY_ID,
          alternateUserId: BACKUP_ID,
          allowedActions: ['sign_in_app'],
        }),
      /In-app signing is not enabled/i
    );
  });
});
