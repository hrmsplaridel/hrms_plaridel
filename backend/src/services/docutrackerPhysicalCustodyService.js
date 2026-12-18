const crypto = require('crypto');
const { pool } = require('../config/db');
const { sameEntityId } = require('../utils/sameEntityId');
const { todayInHrmsTimezone } = require('../utils/dateRangeParser');
const { getEmployeeDepartmentForDate, resolveDepartmentReviewers } = require('./departmentReviewerService');
const { isProtectedDocument } = require('./docutrackerConfidentiality');
const {
  hasAnyExplicitPhysicalAllow,
  physicalReceiptConfigurationError,
  resolvePhysicalPermission,
} = require('./docutrackerPhysicalAccess');

const ACTIVE_HANDOFF_STATUSES = ['prepared', 'in_transit', 'awaiting_receipt', 'disputed'];
const METHODS = new Set(['qr', 'manual', 'search', 'exception']);
const MANUAL_REASONS = new Set([
  'qr_damaged',
  'qr_unreadable',
  'qr_missing',
  'qr_link_broken',
  'scanner_unavailable',
  'other',
]);
const EXCEPTION_PROBLEMS = new Set([
  'no_qr',
  'no_tracking_number',
  'ambiguous_identity',
  'wrong_office',
  'suspected_duplicate',
  'damaged_document',
  'missing_pages',
  'conflicting_custody',
  'original_missing',
  'wrong_document',
  'not_received',
  'other',
]);
const RECEIPT_UNLOCK_PROBLEMS = new Set([
  'no_qr',
  'no_tracking_number',
  'ambiguous_identity',
  'suspected_duplicate',
  'damaged_document',
  'missing_pages',
]);
const INCIDENT_STATUS = {
  original_missing: 'missing',
  wrong_office: 'disputed',
  wrong_document: 'disputed',
  conflicting_custody: 'disputed',
};
const RECOVERY_ACTIONS = new Set([
  'continue_search',
  'return_to_custodian',
  'acknowledge_return',
  'cancel_transfer',
  'found',
  'redispatch',
  'link_replacement',
  'escalate',
]);
const UNRESOLVED_STATUSES = ['awaiting_receipt', 'missing', 'disputed'];
const CLOSED_REDISPATCH_STATUSES = ['cancelled', 'returned_to_sender'];
const REPLACEMENT_LINK_LOCK_KEY = 907533;
const VERIFICATION_CONDITIONS = new Set(['intact', 'worn', 'damaged', 'incomplete', 'sealed']);

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value || ''),
  );
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function validateReceiveRequest(body) {
  const input = body && typeof body === 'object' ? body : {};
  if (input.confirmedOriginalInHand !== true) {
    throw fail(400, 'Confirm that the original physical document is in your possession.');
  }
  const method = String(input.method || '').trim().toLowerCase();
  if (!METHODS.has(method)) {
    throw fail(400, 'Choose a receiving method.');
  }
  const reason = String(input.reason || '').trim().toLowerCase();
  const explanation = String(input.explanation || '').trim();
  if (method === 'manual') {
    if (!MANUAL_REASONS.has(reason)) {
      throw fail(400, 'Choose why manual receiving is being used.');
    }
    if (reason === 'other' && explanation.length < 3) {
      throw fail(400, 'Describe why manual receiving is being used.');
    }
  }
  const idempotencyKey = String(input.idempotencyKey || input.idempotency_key || '').trim();
  const alsoApprove = input.alsoApprove === true || input.also_approve === true;
  const approvalAcknowledged = input.approvalAcknowledged === true
    || input.approval_acknowledged === true;
  const identityVerified = input.identityVerified === true
    || input.identity_verified === true;
  const workflowVersion = input.workflowVersion ?? input.workflow_version ?? null;
  if (alsoApprove && !approvalAcknowledged) {
    throw fail(400, 'Confirm that this receipt will also approve the workflow step.');
  }
  if (alsoApprove && method === 'exception') {
    throw fail(400, 'Confirm receipt only. An exception receipt cannot approve the workflow.');
  }
  if (alsoApprove && !idempotencyKey) {
    throw fail(400, 'An idempotency key is required.');
  }
  return {
    method,
    reason: reason || null,
    explanation: explanation || null,
    idempotencyKey: idempotencyKey || null,
    alsoApprove,
    approvalAcknowledged,
    identityVerified,
    workflowVersion,
  };
}

function workflowError(error) {
  if (error?.status || error?.statusCode === 428) return error;
  if (error?.code === 'VALIDATION') return fail(409, error.message);
  if (error?.code === 'FORBIDDEN') return fail(403, error.message);
  if (error?.code === 'NOT_FOUND') return fail(404, error.message);
  return error;
}

async function actorIsActive(client, userId) {
  const row = await client.query(
    `SELECT id, role, is_active
     FROM users
     WHERE id = $1::uuid`,
    [userId],
  );
  const user = row.rows[0];
  if (!user || user.is_active === false) return null;
  return user;
}

async function departmentIdFor(client, userId) {
  const department = await getEmployeeDepartmentForDate(
    client,
    userId,
    todayInHrmsTimezone(),
  );
  return department?.departmentId ? String(department.departmentId) : null;
}

function departmentMatchesHandoff(departmentId, handoff) {
  if (!departmentId || !handoff) return false;
  return (
    sameEntityId(departmentId, handoff.destination_department_id) ||
    sameEntityId(departmentId, handoff.sending_department_id)
  );
}

async function physicalDecision(client, user, handoff, action) {
  return resolvePhysicalPermission(client, {
    user,
    documentType: handoff?.document_type || '*',
    action,
  });
}

async function userHasHandoffReceiveRelationship(client, userId, handoff) {
  const designated = await client.query(
    `SELECT 1
     FROM docutracker_physical_handoff_receivers
     WHERE handoff_id = $1::uuid AND user_id = $2::uuid`,
    [handoff.id, userId],
  );
  if (designated.rowCount > 0) return true;
  if (!handoff.destination_department_id) return false;
  const departmentId = await departmentIdFor(client, userId);
  return departmentId != null && sameEntityId(departmentId, handoff.destination_department_id);
}

async function userMayReceive(client, user, handoff) {
  const actor = await actorIsActive(client, user.id);
  if (!actor) return false;
  const decision = await physicalDecision(
    client,
    { id: user.id, role: actor.role || user.role },
    handoff,
    'receive_physical',
  );
  if (decision === 'deny') return false;
  return userHasHandoffReceiveRelationship(client, user.id, handoff);
}

async function pendingReceiptForNotification(db, user, documentId) {
  const result = await db.query(
    `SELECT h.*, d.document_type FROM docutracker_physical_handoffs h
     JOIN docutracker_documents d ON d.id = h.document_id
     WHERE h.document_id = $1 AND h.status = 'awaiting_receipt' AND d.deleted_at IS NULL
       AND (d.physical_receipt_gate_handoff_id IS NULL OR d.physical_receipt_gate_handoff_id = h.id)
     ORDER BY h.dispatched_at DESC, h.id DESC`,
    [documentId],
  );
  for (const handoff of result.rows) {
    if (await userMayReceive(db, user, handoff)) return true;
  }
  return false;
}

async function userMayDecideException(client, user, handoff) {
  const actor = await actorIsActive(client, user.id);
  if (!actor) return false;
  const principal = { id: user.id, role: actor.role || user.role };
  const decision = await physicalDecision(client, principal, handoff, 'resolve_physical_incident');
  if (decision === 'deny') return false;
  if (decision === 'allow') {
    const departmentId = await departmentIdFor(client, user.id);
    return departmentMatchesHandoff(departmentId, handoff);
  }
  const role = String(actor.role || user.role || '').trim().toLowerCase();
  if (!['supervisor', 'hr', 'hr_staff', 'dept_head', 'admin'].includes(role)) {
    return false;
  }
  if (role === 'hr' || role === 'hr_staff') return true;
  const departmentId = await departmentIdFor(client, user.id);
  return (
    departmentId != null &&
    handoff.destination_department_id &&
    sameEntityId(departmentId, handoff.destination_department_id)
  );
}

function requireIdempotencyKey(body) {
  const key = String(body?.idempotencyKey || body?.idempotency_key || '').trim();
  if (key.length < 8 || key.length > 200) {
    throw fail(400, 'An idempotency key is required.');
  }
  return key;
}

function requestFingerprint(kind, fields) {
  return crypto.createHash('sha256').update(JSON.stringify({ kind, fields })).digest('hex');
}

function receiveRequestFingerprint(parsed) {
  const fields = {
    method: parsed.method,
    reason: parsed.reason,
    explanation: parsed.explanation,
  };
  if (parsed.alsoApprove) {
    fields.alsoApprove = true;
    fields.approvalAcknowledged = parsed.approvalAcknowledged === true;
  }
  if (parsed.identityVerified) {
    fields.identityVerified = true;
  }
  return requestFingerprint('receive', fields);
}

function incidentRequestFingerprint(problem, details) {
  return requestFingerprint('incident', { problem, details });
}

function resolveRequestFingerprint(action, reason, body) {
  const receiverIds = [...new Set((body?.receiverIds || []).map(String).filter(isUuid))].sort();
  return requestFingerprint('resolve', {
    action,
    reason,
    possessionAcknowledged: body?.possessionAcknowledged === true,
    identityVerified: body?.identityVerified === true,
    condition: String(body?.condition || '').trim(),
    receiverIds,
    replacementDocumentId: String(body?.replacementDocumentId || '').trim(),
    destinationDepartmentId: isUuid(body?.destinationDepartmentId) ? String(body.destinationDepartmentId) : '',
  });
}

function replayStoredAction(stored, fingerprint) {
  if (!stored || stored.request_fingerprint !== fingerprint) {
    throw fail(409, 'This idempotency key was already used for a different physical custody request.');
  }
  const safe = { ...stored };
  delete safe.request_fingerprint;
  delete safe.qr_token;
  return safe;
}

function incidentTargetStatus(problem) {
  return INCIDENT_STATUS[problem] || null;
}

async function userMayReportIncident(client, user, handoff) {
  const actor = await actorIsActive(client, user.id);
  if (!actor) return false;
  const decision = await physicalDecision(
    client,
    { id: user.id, role: actor.role || user.role },
    handoff,
    'report_physical_incident',
  );
  if (decision === 'deny') return false;
  if (
    sameEntityId(handoff.sending_user_id, user.id) ||
    sameEntityId(handoff.created_by, user.id) ||
    sameEntityId(handoff.last_confirmed_custodian_id, user.id) ||
    sameEntityId(handoff.last_confirmed_physical_custodian_id, user.id)
  ) {
    return true;
  }
  return userHasHandoffReceiveRelationship(client, user.id, handoff);
}

async function userMayResolveIncident(client, user, handoff) {
  const actor = await actorIsActive(client, user.id);
  if (!actor) return false;
  const principal = { id: user.id, role: actor.role || user.role };
  const decision = await physicalDecision(client, principal, handoff, 'resolve_physical_incident');
  if (decision === 'deny') return false;
  const departmentId = await departmentIdFor(client, user.id);
  if (decision === 'allow') return departmentMatchesHandoff(departmentId, handoff);
  const role = String(actor.role || '').trim().toLowerCase();
  if (role === 'hr' || role === 'hr_staff') return true;
  if (!['supervisor', 'dept_head', 'admin'].includes(role)) return false;
  return departmentMatchesHandoff(departmentId, handoff);
}

async function userMayRedispatch(client, user, handoff) {
  const actor = await actorIsActive(client, user.id);
  if (!actor) return false;
  const decision = await physicalDecision(
    client,
    { id: user.id, role: actor.role || user.role },
    handoff,
    'redispatch_physical',
  );
  return decision !== 'deny';
}

async function lockDocumentThenHandoff(client, handoffId) {
  const peek = await client.query(
    'SELECT document_id FROM docutracker_physical_handoffs WHERE id = $1::uuid',
    [handoffId],
  );
  if (!peek.rowCount) return null;
  await client.query(
    'SELECT id FROM docutracker_documents WHERE id = $1::uuid FOR UPDATE',
    [peek.rows[0].document_id],
  );
  return loadHandoff(client, handoffId, { lock: true });
}

function assertCurrentGate(handoff) {
  if (!sameEntityId(handoff.physical_receipt_gate_handoff_id, handoff.id)) {
    throw fail(409, 'This handoff is not the current physical transfer.');
  }
}

async function readStoredAction(client, handoffId, actorId, key) {
  const prior = await client.query(
    `SELECT response_payload
     FROM docutracker_receive_requests
     WHERE handoff_id = $1::uuid AND actor_id = $2::uuid AND idempotency_key = $3`,
    [handoffId, actorId, key],
  );
  return prior.rows[0]?.response_payload || null;
}

async function storeStoredAction(client, handoffId, actorId, key, payload, fingerprint) {
  const safe = { ...(payload || {}), request_fingerprint: fingerprint };
  delete safe.qr_token;
  await client.query(
    `INSERT INTO docutracker_receive_requests
      (handoff_id, actor_id, idempotency_key, response_payload)
     VALUES ($1::uuid, $2::uuid, $3, $4::jsonb)`,
    [handoffId, actorId, key, JSON.stringify(safe)],
  );
}

async function notifyParties(client, handoff, { type, title, body, eventKey }) {
  const ids = new Set(
    [handoff.sending_user_id, handoff.last_confirmed_custodian_id, handoff.created_by].filter(Boolean),
  );
  const receivers = await client.query(
    'SELECT user_id FROM docutracker_physical_handoff_receivers WHERE handoff_id = $1::uuid',
    [handoff.id],
  );
  for (const row of receivers.rows) ids.add(row.user_id);
  for (const userId of ids) {
    await notify(client, {
      documentId: handoff.document_id,
      userId,
      type,
      title,
      body,
      eventKey,
    });
  }
}

async function appendEvent(client, payload) {
  await client.query(
    `INSERT INTO docutracker_custody_events
      (document_id, handoff_id, event_type, actor_id, method, reason, metadata)
     VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7::jsonb)`,
    [
      payload.documentId,
      payload.handoffId || null,
      payload.eventType,
      payload.actorId || null,
      payload.method || null,
      payload.reason || null,
      JSON.stringify(payload.metadata || {}),
    ],
  );
}

async function notify(client, payload) {
  if (!payload.userId) return;
  await client.query(
    `INSERT INTO docutracker_notifications
      (document_id, user_id, type, title, body, event_key)
     SELECT d.id, $2::uuid, $3,
            CASE WHEN d.confidentiality_level IN ('confidential', 'restricted') THEN 'Physical custody update' ELSE $4 END,
            CASE WHEN d.confidentiality_level IN ('confidential', 'restricted') THEN 'A physical document requires your authorized attention.' ELSE $5 END,
            $6
     FROM docutracker_documents d WHERE d.id = $1::uuid
     ON CONFLICT (document_id, user_id, type, event_key)
       WHERE event_key IS NOT NULL
     DO NOTHING`,
    [
      payload.documentId,
      payload.userId,
      payload.type,
      payload.title,
      payload.body,
      payload.eventKey,
    ],
  );
}

function publicHandoff(row, extras = {}) {
  return {
    id: row.id,
    document_id: row.document_id,
    document_number: row.document_number || null,
    document_title: row.title || row.document_title || null,
    document_type: row.document_type || null,
    digital_status: row.digital_status || row.status_digital || null,
    sending_user_id: row.sending_user_id,
    sending_department_id: row.sending_department_id,
    destination_department_id: row.destination_department_id,
    last_confirmed_custodian_id: row.last_confirmed_custodian_id,
    dispatched_at: row.dispatched_at,
    expected_receipt_at: row.expected_receipt_at,
    received_by: row.received_by,
    received_at: row.received_at,
    receiving_method: row.receiving_method,
    status: row.status,
    dispute_reason: row.dispute_reason,
    workflow_action: row.workflow_action,
    ...extras,
  };
}

/** Identification payload for someone who is allowed to receive this handoff. */
function receivingHandoff(row, extras = {}) {
  return {
    id: row.id,
    document_id: row.document_id,
    document_number: row.document_number || null,
    official_document_number: row.official_document_number || null,
    document_title: row.title || row.document_title || null,
    document_type: row.document_type || null,
    registration_mode: row.registration_mode || 'native',
    document_format: row.document_format || 'digital_only',
    physical_page_count:
      row.physical_page_count != null ? Number(row.physical_page_count) : null,
    physical_condition: row.physical_condition || null,
    physical_condition_notes: row.physical_condition_notes || null,
    supporting_attachments_summary: row.supporting_attachments_summary || null,
    has_reference_attachment: row.has_reference_attachment === true,
    digital_status: row.digital_status || null,
    status: row.status,
    sending_department_id: row.sending_department_id || null,
    sending_department_name: row.sending_department_name || null,
    destination_department_id: row.destination_department_id || null,
    destination_department_name: row.destination_department_name || null,
    dispatched_at: row.dispatched_at || null,
    expected_receipt_at: row.expected_receipt_at || null,
    ...extras,
  };
}

async function mayReadHandoffDocument(db, user, row) {
  const { canUserPerformDocumentAction } = require('./docutrackerWorkflowService');
  const document = row.access_document || {
    ...row, id: row.document_id, status: row.digital_status,
  };
  if (!document.id) return false;
  return canUserPerformDocumentAction(db, { user, document, action: 'view' });
}

function receiptOnlyHandoff(row, extras = {}) {
  return {
    id: row.id,
    document_id: row.document_id,
    document_number: row.document_number ?? null,
    official_document_number: isProtectedDocument(row) ? null : (row.official_document_number ?? null),
    registration_mode: row.registration_mode,
    physical_page_count: row.physical_page_count ?? null,
    physical_condition: VERIFICATION_CONDITIONS.has(row.physical_condition) ? row.physical_condition : null,
    status: row.status,
    sending_department_id: row.sending_department_id ?? null,
    sending_department_name: row.sending_department_name ?? null,
    destination_department_id: row.destination_department_id ?? null,
    destination_department_name: row.destination_department_name ?? null,
    dispatched_at: row.dispatched_at ?? null,
    expected_receipt_at: row.expected_receipt_at ?? null,
    combined_action_available: false,
    content_redacted: true,
    ...extras,
  };
}

async function visibleReceivingHandoff(db, user, row) {
  if (await mayReadHandoffDocument(db, user, row)) {
    return receivingHandoff(row, await receiptApprovalFields(db, user, row));
  }
  return receiptOnlyHandoff(row);
}

function visibleCustodyEvent(event) {
  return {
    id: event.id, handoff_id: event.handoff_id, event_type: event.event_type,
    method: event.method, created_at: event.created_at,
  };
}

function visibleException(exception) {
  return {
    id: exception.id, handoff_id: exception.handoff_id, problem: exception.problem,
    status: exception.status, sender_confirmed_at: exception.sender_confirmed_at,
  };
}

const RECEIVING_HANDOFF_SQL = `
  h.id, h.document_id, h.status, h.sending_department_id, h.destination_department_id,
  h.dispatched_at, h.expected_receipt_at, h.sending_user_id,
  h.last_confirmed_custodian_id, h.received_by, h.received_at, h.workflow_action,
  d.document_number, d.official_document_number, d.title, d.document_type,
  d.registration_mode, d.document_format, d.physical_page_count,
  d.physical_condition, d.physical_condition_notes, d.supporting_attachments_summary,
  (d.file_path IS NOT NULL AND btrim(d.file_path) <> '') AS has_reference_attachment,
  d.status AS digital_status,
  d.created_by, d.last_confirmed_physical_custodian_id, d.confidentiality_level,
  d.physical_receipt_gate_handoff_id, d.workflow_version, d.current_step, d.source_module,
  row_to_json(d) AS access_document,
  sending_office.name AS sending_department_name,
  destination_office.name AS destination_department_name
`;

const RECEIVING_OFFICE_JOINS = `
  LEFT JOIN departments sending_office ON sending_office.id = h.sending_department_id
  LEFT JOIN departments destination_office ON destination_office.id = h.destination_department_id
`;

const HANDOFF_LOOKUP_MISS = 'No pending physical handoff matches that code.';

async function receiptApprovalFields(db, user, row) {
  const fields = {
    workflow_version: row.workflow_version ?? null,
    current_step: row.current_step ?? null,
    final_step: false,
    can_approve_current_step: false,
    combined_action_available: false,
    signature_required: false,
    signature_complete: false,
    signature_policy: 'none',
    signature_evidence_policy: 'not_required',
    release_follows_approval: false,
    approval_block: null,
  };
  try {
    const workflow = require('./docutrackerWorkflowService');
    const approval = await workflow.describePhysicalApproval(db, user, {
      id: row.document_id,
      document_type: row.document_type,
      workflow_version: row.workflow_version,
      current_step: row.current_step,
      status: row.digital_status,
      source_module: row.source_module,
      created_by: row.created_by,
      registration_mode: row.registration_mode,
      document_format: row.document_format,
      current_step_occurrence_id: row.current_step_occurrence_id || null,
    });
    fields.final_step = approval.final_step === true;
    fields.can_approve_current_step = approval.can_approve === true;
    fields.combined_action_available = combinedActionAvailable(row, approval);
    fields.signature_required = approval.signature_required === true;
    fields.signature_complete = approval.signature_complete === true;
    fields.signature_policy = approval.signature_policy || (approval.signature_required ? 'in_app' : 'none');
    fields.signature_evidence_policy = approval.signature_evidence_policy || 'not_required';
    fields.release_follows_approval = approval.release_follows_approval === true;
    fields.approval_block = approval.approval_block || null;
  } catch (_) {
    // Lookup still identifies the handoff when approval context cannot be read.
  }
  return fields;
}

function combinedActionAvailable(row, approval) {
  if (!row || !approval) return false;
  if (approval.final_step !== true || approval.can_approve !== true) return false;
  if (approval.signature_required === true && approval.signature_complete !== true) return false;
  if (row.status !== 'awaiting_receipt') return false;
  return sameEntityId(row.physical_receipt_gate_handoff_id, row.id);
}

function custodyFollowUpMessage({
  gateActive,
  physicalStatus,
  digitalStatus,
  finalStep,
  releaseRequired,
}) {
  if (gateActive) {
    return 'Physical receipt required. Confirm possession of the original document under Receive Physical before performing workflow actions.';
  }
  if (physicalStatus !== 'received') return null;
  if (digitalStatus === 'approved' && releaseRequired) {
    return 'Physical original received. The workflow is approved. Release is still required.';
  }
  if (digitalStatus === 'approved' || digitalStatus === 'rejected' || digitalStatus === 'cancelled') {
    return 'Physical original received. The workflow decision is complete.';
  }
  if (finalStep) {
    return 'Physical original received. Final approval is still required.';
  }
  return 'Physical original received. The document is ready for the authorized reviewer to forward, return, or reject.';
}

async function issueQrToken(client, handoffId, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await client.query(
    `UPDATE docutracker_document_qr_tokens
     SET revoked_at = now()
     WHERE handoff_id = $1::uuid AND revoked_at IS NULL`,
    [handoffId],
  );
  await client.query(
    `INSERT INTO docutracker_document_qr_tokens (handoff_id, token_hash, created_by)
     VALUES ($1::uuid, $2, $3::uuid)`,
    [handoffId, hashToken(token), userId],
  );
  return token;
}

async function openPhysicalHandoffForTransition(client, {
  document,
  actorId,
  receiverIds,
  destinationDepartmentId,
  expectedReceiptAt,
  workflowTransitionAction,
}) {
  if (!document?.id || document.source_module) return null;
  const receivers = [...new Set((receiverIds || []).map(String).filter(isUuid))];
  if (!receivers.length) {
    throw fail(400, 'Physical receipt requires at least one designated receiver.');
  }
  await client.query(
    `UPDATE docutracker_physical_handoffs
     SET status = 'cancelled', updated_at = now()
     WHERE document_id = $1::uuid
       AND status = ANY($2::text[])`,
    [document.id, ACTIVE_HANDOFF_STATUSES],
  );
  const inserted = await client.query(
    `INSERT INTO docutracker_physical_handoffs
      (document_id, sending_user_id, sending_department_id, destination_department_id,
       last_confirmed_custodian_id, dispatched_at, expected_receipt_at, status, workflow_action)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, now(), $6, 'awaiting_receipt', $7)
     RETURNING *`,
    [
      document.id,
      actorId,
      document.originating_department_id || null,
      destinationDepartmentId || null,
      document.last_confirmed_physical_custodian_id || actorId,
      expectedReceiptAt || null,
      workflowTransitionAction || null,
    ],
  );
  const handoff = inserted.rows[0];
  for (const userId of receivers) {
    await client.query(
      `INSERT INTO docutracker_physical_handoff_receivers (handoff_id, user_id)
       VALUES ($1::uuid, $2::uuid)
       ON CONFLICT DO NOTHING`,
      [handoff.id, userId],
    );
  }
  const token = await issueQrToken(client, handoff.id, actorId);
  await appendEvent(client, {
    documentId: document.id,
    handoffId: handoff.id,
    eventType: 'dispatched',
    actorId,
    metadata: { workflow_action: workflowTransitionAction || null },
  });
  await notify(client, {
    documentId: document.id,
    userId: actorId,
    type: 'physical_dispatched',
    title: 'Physical document dispatched',
    body: `${document.document_number || 'Document'} is awaiting physical receipt.`,
    eventKey: `physical_dispatched:${handoff.id}`,
  });
  for (const userId of receivers) {
    await notify(client, {
      documentId: document.id,
      userId,
      type: 'physical_receipt_pending',
      title: 'Physical receipt pending',
      body: `Confirm receipt of ${document.document_number || 'the document'} when the original is in hand.`,
      eventKey: `physical_receipt_pending:${handoff.id}`,
    });
  }
  return { ...handoff, qr_token: token };
}

async function loadHandoff(client, handoffId, { lock = false } = {}) {
  const q = await client.query(
    `SELECT h.*, d.document_number, d.official_document_number, d.title, d.document_type,
            d.status AS digital_status, d.confidentiality_level, d.created_by,
            d.last_confirmed_physical_custodian_id, d.physical_receipt_gate_handoff_id,
            d.workflow_version, d.current_step, d.source_module,
            d.registration_mode, d.document_format, d.physical_page_count,
            d.physical_condition, d.physical_condition_notes, d.supporting_attachments_summary,
            (d.file_path IS NOT NULL) AS has_reference_attachment, row_to_json(d) AS access_document
     FROM docutracker_physical_handoffs h
     JOIN docutracker_documents d ON d.id = h.document_id
     WHERE h.id = $1::uuid AND d.deleted_at IS NULL
     ${lock ? 'FOR UPDATE OF h' : ''}`,
    [handoffId],
  );
  return q.rows[0] || null;
}

async function confirmPhysicalReceipt(db, user, documentId, handoffId, body) {
  const parsed = validateReceiveRequest(body);
  if (!isUuid(documentId) || !isUuid(handoffId)) throw fail(404, 'Handoff not found');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'SELECT id FROM docutracker_documents WHERE id = $1::uuid FOR UPDATE',
      [documentId],
    );
    const handoff = await loadHandoff(client, handoffId, { lock: true });
    if (!handoff || !sameEntityId(handoff.document_id, documentId)) {
      throw fail(404, 'Handoff not found');
    }
    if (!(await userMayReceive(client, user, handoff))) {
      throw fail(403, 'You are not authorized to receive this physical document.');
    }
    const fingerprint = receiveRequestFingerprint(parsed);
    if (parsed.idempotencyKey) {
      const prior = await client.query(
        `SELECT response_payload
         FROM docutracker_receive_requests
         WHERE handoff_id = $1::uuid AND actor_id = $2::uuid AND idempotency_key = $3`,
        [handoffId, user.id, parsed.idempotencyKey],
      );
      if (prior.rowCount) {
        const stored = replayStoredAction(prior.rows[0].response_payload, fingerprint);
        const mayRead = parsed.alsoApprove && await mayReadHandoffDocument(client, user, handoff);
        await client.query('COMMIT');
        return mayRead ? stored : receiptOnlyHandoff({ ...handoff, status: stored.status }, {
          already_received: stored.already_received === true, also_approved: stored.also_approved === true,
        });
      }
    }
    if (
      handoff.physical_receipt_gate_handoff_id &&
      !sameEntityId(handoff.physical_receipt_gate_handoff_id, handoff.id)
    ) {
      throw fail(409, 'This handoff is not the current physical transfer.');
    }
    if (
      parsed.alsoApprove
      && !sameEntityId(handoff.physical_receipt_gate_handoff_id, handoff.id)
    ) {
      throw fail(409, 'This handoff is not the current physical transfer.');
    }
    if (parsed.alsoApprove && handoff.status === 'received') {
      throw fail(409, 'Physical receipt was already confirmed. Final approval stays a separate workflow action.');
    }
    if (handoff.status === 'received' && sameEntityId(handoff.received_by, user.id)) {
      const existing = receiptOnlyHandoff(handoff, { already_received: true });
      await client.query('COMMIT');
      return existing;
    }
    if (handoff.status !== 'awaiting_receipt') {
      throw fail(409, 'A missing, disputed, or closed handoff cannot be received.');
    }
    if (
      String(handoff.registration_mode || 'native').toLowerCase() === 'external' &&
      parsed.identityVerified !== true
    ) {
      throw fail(
        400,
        'Confirm that you verified the registered physical document details before confirming receipt.',
      );
    }
    if (parsed.method === 'exception') {
      const approved = await client.query(
        `SELECT *
         FROM docutracker_receiving_exceptions
         WHERE handoff_id = $1::uuid AND status = 'approved'
         ORDER BY decided_at DESC NULLS LAST
         LIMIT 1`,
        [handoffId],
      );
      const exception = approved.rows[0];
      if (!exception) throw fail(409, 'An approved receiving exception is required.');
      if (!RECEIPT_UNLOCK_PROBLEMS.has(exception.problem)) {
        throw fail(409, 'This incident cannot be closed by receiving the document.');
      }
      if (
        handoff.confidentiality_level === 'restricted' &&
        !exception.sender_confirmed_at
      ) {
        throw fail(409, 'The sender must confirm this restricted document before receipt.');
      }
    }
    if (
      parsed.alsoApprove
      && parsed.workflowVersion != null
      && String(parsed.workflowVersion) !== ''
      && String(parsed.workflowVersion) !== String(handoff.workflow_version)
    ) {
      throw fail(409, 'This document workflow version changed. Refresh and try again.');
    }
    if (parsed.alsoApprove) {
      const workflow = require('./docutrackerWorkflowService');
      const approval = await workflow.describePhysicalApproval(client, user, {
        id: documentId,
        document_type: handoff.document_type,
        workflow_version: handoff.workflow_version,
        current_step: handoff.current_step,
        status: handoff.digital_status,
        source_module: handoff.source_module,
        created_by: handoff.created_by,
      });
      if (!approval.final_step) {
        throw fail(409, 'This step is not the final workflow step. Confirm receipt only, then choose the next workflow action.');
      }
      if (approval.approval_block === 'signature') {
        throw fail(409, 'A required signature is still missing. Confirm receipt only, then sign and approve from the document.');
      }
      if (!approval.can_approve) {
        throw fail(403, 'You can receive this document, but you are not authorized to approve this workflow step.');
      }
      if (!(await mayReadHandoffDocument(client, user, handoff))) {
        throw fail(403, 'You can receive this document, but cannot access it for approval.');
      }
    }
    const updated = await client.query(
      `UPDATE docutracker_physical_handoffs
       SET status = 'received',
           received_by = $2::uuid,
           received_at = now(),
           receiving_method = $3,
           updated_at = now()
       WHERE id = $1::uuid AND status = 'awaiting_receipt'
       RETURNING *`,
      [handoffId, user.id, parsed.method],
    );
    if (!updated.rowCount) throw fail(409, 'This handoff was received by someone else.');
    const cleared = await client.query(
      `UPDATE docutracker_documents
       SET last_confirmed_physical_custodian_id = $2::uuid,
           physical_receipt_gate_handoff_id = NULL,
           updated_at = now()
       WHERE id = $1::uuid
         AND (
           physical_receipt_gate_handoff_id = $3::uuid
           OR physical_receipt_gate_handoff_id IS NULL
         )
       RETURNING id`,
      [documentId, user.id, handoffId],
    );
    if (!cleared.rowCount) throw fail(409, 'The physical receipt gate changed.');
    await appendEvent(client, {
      documentId,
      handoffId,
      eventType: 'receipt_confirmed',
      actorId: user.id,
      method: parsed.method,
      reason: parsed.reason,
      metadata: {
        explanation: parsed.explanation,
        also_approve: parsed.alsoApprove === true,
        identity_verified: parsed.identityVerified === true,
      },
    });
    await notify(client, {
      documentId,
      userId: handoff.sending_user_id,
      type: 'physical_receipt_confirmed',
      title: 'Physical receipt confirmed',
      body: `${handoff.document_number || 'Document'} was received.`,
      eventKey: `physical_receipt_confirmed:${handoffId}`,
    });
    const project = parsed.alsoApprove ? receivingHandoff : receiptOnlyHandoff;
    let payload = project(
      { ...handoff, ...updated.rows[0], status: 'received' },
      { already_received: false, also_approved: false },
    );
    if (parsed.alsoApprove) {
      try {
        const workflow = require('./docutrackerWorkflowService');
        const approved = await workflow.transitionDocument(
          db,
          user,
          documentId,
          'approve',
          { idempotency_key: `physical-approve:${parsed.idempotencyKey}` },
          { joinTransaction: true, client },
        );
        payload.also_approved = true;
        payload.document_status = approved?.status || null;
        payload.release_required = approved?.release_required === true;
        if (approved?.content_redacted) {
          payload = receiptOnlyHandoff({ ...handoff, status: 'received' }, {
            already_received: false, also_approved: true,
          });
        }
      } catch (error) {
        throw workflowError(error);
      }
    }
    if (parsed.idempotencyKey) {
      await storeStoredAction(client, handoffId, user.id, parsed.idempotencyKey, payload, fingerprint);
    }
    await client.query('COMMIT');
    return payload;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) { /* already closed */ }
    throw error;
  } finally {
    client.release();
  }
}

async function listPendingForUser(db, user) {
  const actor = await actorIsActive(db, user.id);
  if (!actor) return [];
  const departmentId = await departmentIdFor(db, user.id);
  const q = await db.query(
    `SELECT ${RECEIVING_HANDOFF_SQL}
     FROM docutracker_physical_handoffs h
     JOIN docutracker_documents d ON d.id = h.document_id
     ${RECEIVING_OFFICE_JOINS}
      WHERE h.status IN ('awaiting_receipt', 'missing', 'disputed') AND d.deleted_at IS NULL
       AND (
         EXISTS (
           SELECT 1 FROM docutracker_physical_handoff_receivers r
           WHERE r.handoff_id = h.id AND r.user_id = $1::uuid
         )
         OR ($2::uuid IS NOT NULL AND h.destination_department_id = $2::uuid)
       )
     ORDER BY h.expected_receipt_at NULLS LAST, h.dispatched_at DESC
      `,
    [user.id, departmentId],
  );
  const visible = [];
  for (const row of q.rows) {
    if (await userMayReceive(db, user, row)) {
      visible.push(await visibleReceivingHandoff(db, user, row));
      if (visible.length === 50) break;
    }
  }
  return visible;
}

async function lookupHandoff(db, user, { token, documentNumber, trackingDocumentId }) {
  let row;
  if (token) {
    const q = await db.query(
      `SELECT ${RECEIVING_HANDOFF_SQL}
       FROM docutracker_document_qr_tokens t
       JOIN docutracker_physical_handoffs h ON h.id = t.handoff_id
       JOIN docutracker_documents d ON d.id = h.document_id
       ${RECEIVING_OFFICE_JOINS}
       WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND d.deleted_at IS NULL
       LIMIT 1`,
      [hashToken(token)],
    );
    row = q.rows[0];
  } else {
    const byTrackingLabel = trackingDocumentId !== undefined;
    if (byTrackingLabel && !isUuid(trackingDocumentId)) throw fail(404, HANDOFF_LOOKUP_MISS);
    const number = String(documentNumber || '').trim();
    if (!byTrackingLabel && !number) throw fail(400, 'Enter the printed tracking number.');
    const q = await db.query(
      `SELECT ${RECEIVING_HANDOFF_SQL}
       FROM docutracker_physical_handoffs h
       JOIN docutracker_documents d ON d.id = h.document_id
       ${RECEIVING_OFFICE_JOINS}
       WHERE ${byTrackingLabel
         ? "d.id = $1::uuid AND d.registration_mode = 'external' AND d.source_module IS NULL AND d.document_format IN ('physical_only', 'physical_and_digital')"
         : 'upper(d.document_number) = upper($1)'} AND d.deleted_at IS NULL
         AND h.status = 'awaiting_receipt'
       LIMIT 1`,
      [byTrackingLabel ? trackingDocumentId : number],
    );
    row = q.rows[0];
  }
  const eligible = row
    && row.status === 'awaiting_receipt'
    && (
      !row.physical_receipt_gate_handoff_id
      || sameEntityId(row.physical_receipt_gate_handoff_id, row.id)
    )
    && await userMayReceive(db, user, row);
  if (!eligible) throw fail(404, HANDOFF_LOOKUP_MISS);
  return visibleReceivingHandoff(db, user, row);
}

async function searchPending(db, user, query) {
  const departmentId = await departmentIdFor(db, user.id);
  const params = [user.id, departmentId];
  const where = [
    `h.status = 'awaiting_receipt' AND d.deleted_at IS NULL`,
    `(EXISTS (
        SELECT 1 FROM docutracker_physical_handoff_receivers r
        WHERE r.handoff_id = h.id AND r.user_id = $1::uuid
      ) OR ($2::uuid IS NOT NULL AND h.destination_department_id = $2::uuid))`,
  ];
  const type = String(query.documentType || '').trim();
  const term = String(query.q || '').trim().toLowerCase();
  if (query.destinationDepartmentId && isUuid(query.destinationDepartmentId)) {
    params.push(query.destinationDepartmentId);
    where.push(`h.destination_department_id = $${params.length}::uuid`);
  }
  if (query.sendingDepartmentId && isUuid(query.sendingDepartmentId)) {
    params.push(query.sendingDepartmentId);
    where.push(`h.sending_department_id = $${params.length}::uuid`);
  }
  if (query.from) {
    params.push(query.from);
    where.push(`h.dispatched_at >= $${params.length}::timestamptz`);
  }
  if (query.to) {
    params.push(query.to);
    where.push(`h.dispatched_at <= $${params.length}::timestamptz`);
  }
  const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 50);
  const q = await db.query(
    `SELECT ${RECEIVING_HANDOFF_SQL}
     FROM docutracker_physical_handoffs h
     JOIN docutracker_documents d ON d.id = h.document_id
     ${RECEIVING_OFFICE_JOINS}
     WHERE ${where.join(' AND ')}
     ORDER BY h.dispatched_at DESC
      `,
    params,
  );
  const visible = [];
  for (const row of q.rows) {
    if (await userMayReceive(db, user, row)) {
      const handoff = await visibleReceivingHandoff(db, user, row);
      if (type && handoff.document_type !== type) continue;
      if (term && ![handoff.document_number, handoff.official_document_number, handoff.document_title]
        .some((value) => String(value || '').toLowerCase().includes(term))) continue;
      visible.push(handoff);
      if (visible.length === limit) break;
    }
  }
  return visible;
}

async function reportException(db, user, handoffId, body) {
  const result = await reportIncident(db, user, handoffId, body);
  return result.exception;
}

async function decideException(db, user, exceptionId, body) {
  const decision = String(body?.decision || '').trim().toLowerCase();
  if (decision !== 'approved' && decision !== 'rejected') {
    throw fail(400, 'Approve or reject the exception.');
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const peek = await client.query(
      `SELECT h.document_id
       FROM docutracker_receiving_exceptions e
       JOIN docutracker_physical_handoffs h ON h.id = e.handoff_id
       WHERE e.id = $1::uuid`,
      [exceptionId],
    );
    if (!peek.rowCount) throw fail(404, 'Exception is not pending.');
    await client.query(
      'SELECT id FROM docutracker_documents WHERE id = $1::uuid FOR UPDATE',
      [peek.rows[0].document_id],
    );
    const current = await client.query(
      `SELECT e.*, h.document_id, h.destination_department_id, h.sending_department_id,
              h.sending_user_id, h.status AS handoff_status, d.document_type,
              row_to_json(d) AS access_document
       FROM docutracker_receiving_exceptions e
       JOIN docutracker_physical_handoffs h ON h.id = e.handoff_id
       JOIN docutracker_documents d ON d.id = h.document_id
       WHERE e.id = $1::uuid AND d.deleted_at IS NULL
       FOR UPDATE OF e`,
      [exceptionId],
    );
    const row = current.rows[0];
    if (!row || row.status !== 'pending') throw fail(404, 'Exception is not pending.');
    if (!(await userMayDecideException(client, user, row))) {
      throw fail(403, 'You are not authorized to decide this receiving exception.');
    }
    const updated = await client.query(
      `UPDATE docutracker_receiving_exceptions
       SET status = $2, decided_by = $3::uuid, decided_at = now(), decision_notes = $4
       WHERE id = $1::uuid AND status = 'pending'
       RETURNING *`,
      [exceptionId, decision, user.id, String(body?.notes || '').trim() || null],
    );
    const targetStatus = incidentTargetStatus(row.problem);
    if (decision === 'approved' && targetStatus) {
      await client.query(
        `UPDATE docutracker_physical_handoffs
         SET status = $2, dispute_reason = COALESCE(dispute_reason, $3), updated_at = now()
         WHERE id = $1::uuid AND status = 'awaiting_receipt'`,
        [row.handoff_id, targetStatus, row.problem],
      );
    }
    await appendEvent(client, {
      documentId: row.document_id,
      handoffId: row.handoff_id,
      eventType: 'exception_decided',
      actorId: user.id,
      reason: decision,
      metadata: { exception_id: exceptionId, problem: row.problem },
    });
    await notify(client, {
      documentId: row.document_id,
      userId: row.reported_by,
      type: 'physical_exception_decided',
      title: decision === 'approved' ? 'Receiving exception approved' : 'Receiving exception rejected',
      body: 'The supervisor recorded a decision. Receipt still requires physical confirmation.',
      eventKey: `physical_exception_decided:${exceptionId}`,
    });
    const result = visibleException(updated.rows[0]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw error;
  } finally {
    client.release();
  }
}

async function listCustody(db, user, documentId) {
  const visible = await db.query(
    `SELECT d.*
     FROM docutracker_documents d
     WHERE d.id = $1::uuid
       AND d.deleted_at IS NULL
       AND (
         d.created_by = $2::uuid
         OR d.current_holder_id = $2::uuid
         OR d.last_confirmed_physical_custodian_id = $2::uuid
         OR EXISTS (
           SELECT 1 FROM docutracker_physical_handoffs h
           JOIN docutracker_physical_handoff_receivers r ON r.handoff_id = h.id
           WHERE h.document_id = d.id AND r.user_id = $2::uuid
         )
       )`,
    [documentId, user.id],
  );
  if (!visible.rowCount && !(await userMayReadDepartmentCustody(db, user, documentId))) {
    throw fail(404, 'Custody history is not available.');
  }
  const events = await db.query(
    `SELECT id, document_id, handoff_id, event_type, actor_id, method, reason, metadata, created_at
     FROM docutracker_custody_events
     WHERE document_id = $1::uuid
     ORDER BY created_at ASC`,
    [documentId],
  );
  const document = visible.rows[0] || (await db.query(
    'SELECT * FROM docutracker_documents WHERE id = $1 AND deleted_at IS NULL',
    [documentId],
  )).rows[0];
  if (!document) throw fail(404, 'Custody history is not available.');
  return await mayReadHandoffDocument(db, user, { access_document: document })
    ? events.rows : events.rows.map(visibleCustodyEvent);
}

async function reissueQrLabel(db, user, handoffId) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const handoff = await lockDocumentThenHandoff(client, handoffId);
    if (!handoff) throw fail(404, 'Handoff not found');
    if (handoff.status !== 'awaiting_receipt') {
      throw fail(409, 'A label can be reissued only while the handoff is awaiting receipt.');
    }
    const reissueDecision = await physicalDecision(client, user, handoff, 'reissue_physical_qr');
    if (reissueDecision === 'deny') throw fail(403, 'You cannot reissue this receiving label.');
    const allowed =
      sameEntityId(handoff.sending_user_id, user.id) ||
      sameEntityId(handoff.created_by, user.id) ||
      (await userHasHandoffReceiveRelationship(client, user.id, handoff));
    if (!allowed) throw fail(403, 'You cannot reissue this receiving label.');
    const token = await issueQrToken(client, handoffId, user.id);
    await appendEvent(client, {
      documentId: handoff.document_id,
      handoffId,
      eventType: 'qr_reissued',
      actorId: user.id,
    });
    await client.query('COMMIT');
    return {
      handoff_id: handoffId,
      document_id: handoff.document_id,
      document_number: handoff.document_number,
      qr_token: token,
    };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw error;
  } finally {
    client.release();
  }
}

async function confirmRestrictedSender(db, user, handoffId) {
  if (!isUuid(handoffId)) throw fail(404, 'Handoff not found');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const handoff = await lockDocumentThenHandoff(client, handoffId);
    if (!handoff) throw fail(404, 'Handoff not found');
    const isSender =
      sameEntityId(handoff.sending_user_id, user.id) ||
      sameEntityId(handoff.created_by, user.id);
    if (!isSender) {
      throw fail(403, 'Only the sender can confirm this restricted document.');
    }
    const updated = await client.query(
      `UPDATE docutracker_receiving_exceptions
       SET sender_confirmed_by = $2::uuid, sender_confirmed_at = now()
       WHERE handoff_id = $1::uuid AND status IN ('pending', 'approved')
         AND sender_confirmed_at IS NULL
       RETURNING *`,
      [handoffId, user.id],
    );
    if (!updated.rowCount) {
      throw fail(409, 'There is no receiving exception waiting for sender confirmation.');
    }
    await appendEvent(client, {
      documentId: handoff.document_id,
      handoffId,
      eventType: 'sender_confirmed',
      actorId: user.id,
    });
    const result = visibleException(updated.rows[0]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw error;
  } finally {
    client.release();
  }
}

async function reportIncident(db, user, handoffId, body) {
  const problem = String(body?.problem || '').trim();
  if (!EXCEPTION_PROBLEMS.has(problem)) throw fail(400, 'Choose a receiving problem.');
  const details = String(body?.details || body?.explanation || '').trim();
  if ((problem === 'other' || problem === 'not_received') && details.length < 3) {
    throw fail(400, 'Describe the problem.');
  }
  const idempotencyKey = requireIdempotencyKey(body);
  const fingerprint = incidentRequestFingerprint(problem, details);
  if (!isUuid(handoffId)) throw fail(404, 'Handoff not found');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const handoff = await lockDocumentThenHandoff(client, handoffId);
    if (!handoff) throw fail(404, 'Handoff not found');
    assertCurrentGate(handoff);
    if (!(await userMayReportIncident(client, user, handoff))) {
      throw fail(403, 'You are not authorized to report a receiving problem for this document.');
    }
    const stored = await readStoredAction(client, handoffId, user.id, idempotencyKey);
    if (stored) {
      const replay = replayStoredAction(stored, fingerprint);
      if (replay.exception) {
        replay.exception = visibleException(replay.exception);
      }
      await client.query('COMMIT');
      return replay;
    }
    if (handoff.status !== 'awaiting_receipt') {
      throw fail(409, 'This handoff is no longer awaiting receipt.');
    }
    const duplicate = await client.query(
      `SELECT id FROM docutracker_receiving_exceptions
       WHERE handoff_id = $1::uuid AND problem = $2 AND status = 'pending'
       LIMIT 1`,
      [handoffId, problem],
    );
    if (duplicate.rowCount) {
      throw fail(409, 'This problem is already reported for the current handoff.');
    }
    const inserted = await client.query(
      `INSERT INTO docutracker_receiving_exceptions
        (handoff_id, reported_by, problem, details)
       VALUES ($1::uuid, $2::uuid, $3, $4)
       RETURNING *`,
      [handoffId, user.id, problem, details || null],
    );
    const targetStatus = incidentTargetStatus(problem);
    let status = handoff.status;
    if (targetStatus) {
      const moved = await client.query(
        `UPDATE docutracker_physical_handoffs
         SET status = $2,
             dispute_reason = CASE WHEN $2 = 'disputed' THEN $3 ELSE dispute_reason END,
             updated_at = now()
         WHERE id = $1::uuid AND status = 'awaiting_receipt'
         RETURNING status`,
        [handoffId, targetStatus, problem],
      );
      if (!moved.rowCount) throw fail(409, 'This handoff is no longer awaiting receipt.');
      status = moved.rows[0].status;
    }
    const eventType = status === 'missing' ? 'missing' : status === 'disputed' ? 'disputed' : 'exception_reported';
    await appendEvent(client, {
      documentId: handoff.document_id,
      handoffId,
      eventType,
      actorId: user.id,
      reason: problem,
      metadata: { details: details || null },
    });
    const noticeType = status === 'missing' ? 'physical_missing' : status === 'disputed' ? 'physical_disputed' : 'physical_exception_reported';
    await notifyParties(client, handoff, {
      type: noticeType,
      title: status === 'missing' ? 'Physical original reported missing' : 'Physical custody problem reported',
      body: 'The document was not marked received.',
      eventKey: `${noticeType}:${inserted.rows[0].id}`,
    });
    const payload = {
      exception: visibleException(inserted.rows[0]),
      handoff_status: status,
      received: false,
    };
    await storeStoredAction(client, handoffId, user.id, idempotencyKey, payload, fingerprint);
    await client.query('COMMIT');
    return payload;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw error;
  } finally {
    client.release();
  }
}

async function resolveIncident(db, user, exceptionId, body) {
  const action = String(body?.action || '').trim();
  if (!RECOVERY_ACTIONS.has(action)) throw fail(400, 'Choose a recovery action.');
  const reason = String(body?.reason || '').trim();
  if (reason.length < 3) throw fail(400, 'A recovery reason is required.');
  const idempotencyKey = requireIdempotencyKey(body);
  const fingerprint = resolveRequestFingerprint(action, reason, body);
  if (!isUuid(exceptionId)) throw fail(404, 'Exception is not pending.');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const peek = await client.query(
      `SELECT h.id AS handoff_id, h.document_id
       FROM docutracker_receiving_exceptions e
       JOIN docutracker_physical_handoffs h ON h.id = e.handoff_id
       WHERE e.id = $1::uuid`,
      [exceptionId],
    );
    if (!peek.rowCount) throw fail(404, 'Exception is not pending.');
    const documentIds = [String(peek.rows[0].document_id)];
    if (action === 'link_replacement' && isUuid(body?.replacementDocumentId)) {
      documentIds.push(String(body.replacementDocumentId));
    }
    for (const documentId of [...new Set(documentIds)].sort()) {
      await client.query(
        'SELECT id FROM docutracker_documents WHERE id = $1::uuid FOR UPDATE',
        [documentId],
      );
    }
    const locked = await loadHandoff(client, peek.rows[0].handoff_id, { lock: true });
    if (!locked) throw fail(404, 'Handoff not found');
    assertCurrentGate(locked);
    if (locked.status === 'received' || locked.received_at) {
      throw fail(409, 'A completed receipt cannot be changed.');
    }
    if (action === 'acknowledge_return') {
      if (!sameEntityId(user.id, locked.last_confirmed_custodian_id)) {
        throw fail(403, 'Only the confirmed custodian can acknowledge physical return.');
      }
    } else if (!(await userMayResolveIncident(client, user, locked))) {
      throw fail(403, 'You are not authorized to resolve this physical incident.');
    }
    const stored = await readStoredAction(client, locked.id, user.id, idempotencyKey);
    if (stored) {
      const replay = replayStoredAction(stored, fingerprint);
      await client.query('COMMIT');
      return replay;
    }
    const exception = await client.query(
      `SELECT * FROM docutracker_receiving_exceptions WHERE id = $1::uuid FOR UPDATE`,
      [exceptionId],
    );
    const incident = exception.rows[0];
    if (!incident || !sameEntityId(incident.handoff_id, locked.id)) {
      throw fail(404, 'Exception is not pending.');
    }
    if (incident.status !== 'pending') {
      const closedRedispatch = action === 'redispatch' && CLOSED_REDISPATCH_STATUSES.includes(locked.status);
      if (!closedRedispatch) throw fail(409, 'This incident is already closed.');
    }
    let result;
    if (action === 'continue_search') {
      if (!['missing', 'disputed'].includes(locked.status)) {
        throw fail(409, 'Search can continue only for a missing or disputed original.');
      }
      await appendEvent(client, {
        documentId: locked.document_id,
        handoffId: locked.id,
        eventType: 'recovery_decided',
        actorId: user.id,
        reason,
        metadata: { action },
      });
      result = { action, handoff_status: locked.status, gate_cleared: false, received: false };
    } else if (action === 'return_to_custodian') {
      if (!locked.last_confirmed_custodian_id) {
        throw fail(409, 'There is no confirmed custodian to return this document to.');
      }
      if (!UNRESOLVED_STATUSES.includes(locked.status)) {
        throw fail(409, 'This handoff can no longer be returned.');
      }
      await appendEvent(client, {
        documentId: locked.document_id,
        handoffId: locked.id,
        eventType: 'recovery_decided',
        actorId: user.id,
        reason,
        metadata: {
          action,
          authorized_by: user.id,
          intended_custodian_id: locked.last_confirmed_custodian_id,
          possession_acknowledged: false,
        },
      });
      result = {
        action,
        handoff_status: locked.status,
        intended_custodian_id: locked.last_confirmed_custodian_id,
        possession_acknowledged: false,
        gate_cleared: false,
        received: false,
      };
    } else if (action === 'acknowledge_return') {
      const authorized = await client.query(
        `SELECT 1
         FROM docutracker_custody_events
         WHERE handoff_id = $1::uuid
           AND event_type = 'recovery_decided'
           AND metadata->>'action' = 'return_to_custodian'
           AND metadata->>'intended_custodian_id' = $2::text
         LIMIT 1`,
        [locked.id, user.id],
      );
      if (!authorized.rowCount) {
        throw fail(409, 'A recovery officer must authorize the return before possession can be acknowledged.');
      }
      const moved = await client.query(
        `UPDATE docutracker_physical_handoffs
         SET status = 'returned_to_sender', updated_at = now()
         WHERE id = $1::uuid AND status = ANY($2::text[]) AND received_at IS NULL
         RETURNING status`,
        [locked.id, UNRESOLVED_STATUSES],
      );
      if (!moved.rowCount) throw fail(409, 'This handoff can no longer be returned.');
      const confirmed = await client.query(
        `UPDATE docutracker_documents
         SET last_confirmed_physical_custodian_id = $2::uuid, updated_at = now()
         WHERE id = $1::uuid AND physical_receipt_gate_handoff_id = $3::uuid
         RETURNING id`,
        [locked.document_id, user.id, locked.id],
      );
      if (!confirmed.rowCount) throw fail(409, 'The physical receipt gate changed.');
      await appendEvent(client, {
        documentId: locked.document_id,
        handoffId: locked.id,
        eventType: 'returned',
        actorId: user.id,
        reason,
        metadata: { action, possession_acknowledged: true, custodian_id: user.id },
      });
      result = {
        action,
        handoff_status: 'returned_to_sender',
        possession_acknowledged: true,
        gate_cleared: false,
        received: false,
      };
    } else if (action === 'cancel_transfer') {
      const moved = await client.query(
        `UPDATE docutracker_physical_handoffs
         SET status = 'cancelled', updated_at = now()
         WHERE id = $1::uuid AND status = ANY($2::text[]) AND received_at IS NULL
         RETURNING status`,
        [locked.id, UNRESOLVED_STATUSES],
      );
      if (!moved.rowCount) throw fail(409, 'A completed receipt cannot be cancelled.');
      await appendEvent(client, {
        documentId: locked.document_id,
        handoffId: locked.id,
        eventType: 'handoff_cancelled',
        actorId: user.id,
        reason,
      });
      result = { action, handoff_status: 'cancelled', gate_cleared: false, received: false };
    } else if (action === 'found') {
      if (body?.identityVerified !== true || String(body?.condition || '').trim().length < 3) {
        throw fail(400, 'Confirm the document identity and describe its physical condition.');
      }
      const moved = await client.query(
        `UPDATE docutracker_physical_handoffs
         SET status = 'awaiting_receipt', updated_at = now()
         WHERE id = $1::uuid AND status = ANY($2::text[])
         RETURNING status`,
        [locked.id, ['missing', 'disputed']],
      );
      if (!moved.rowCount) throw fail(409, 'Only a missing or disputed original can be marked found.');
      await appendEvent(client, {
        documentId: locked.document_id,
        handoffId: locked.id,
        eventType: 'found',
        actorId: user.id,
        reason,
        metadata: { condition: String(body.condition).trim(), identity_verified: true },
      });
      result = { action, handoff_status: 'awaiting_receipt', gate_cleared: false, received: false };
    } else if (action === 'redispatch') {
      result = await redispatchHandoff(client, user, locked, body, reason);
    } else if (action === 'link_replacement') {
      result = await linkReplacementDocument(client, user, locked, body, reason);
    } else {
      await appendEvent(client, {
        documentId: locked.document_id,
        handoffId: locked.id,
        eventType: 'recovery_decided',
        actorId: user.id,
        reason,
        metadata: { action: 'escalate' },
      });
      await notifyReviewers(client, locked, {
        type: locked.status === 'missing' ? 'physical_missing' : 'physical_disputed',
        title: 'Physical custody incident escalated',
        body: reason,
        eventKey: `physical_recovery_escalated:${locked.id}:${idempotencyKey}`,
      });
      result = { action, handoff_status: locked.status, gate_cleared: false, received: false };
    }
    const closesIncident = action === 'cancel_transfer'
      || action === 'found'
      || action === 'redispatch'
      || action === 'acknowledge_return';
    if (closesIncident) {
      await client.query(
        `UPDATE docutracker_receiving_exceptions
         SET status = 'approved', decided_by = $2::uuid, decided_at = now(), decision_notes = $3
         WHERE id = $1::uuid AND status = 'pending'`,
        [exceptionId, user.id, `${action}: ${reason}`],
      );
    }
    await storeStoredAction(client, locked.id, user.id, idempotencyKey, result, fingerprint);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw error;
  } finally {
    client.release();
  }
}

async function notifyReviewers(client, handoff, payload) {
  const departments = [handoff.destination_department_id, handoff.sending_department_id].filter(Boolean);
  const ids = new Set();
  for (const departmentId of departments) {
    const resolved = await resolveDepartmentReviewers(client, { departmentId });
    for (const reviewer of resolved.reviewers || []) {
      if (reviewer.reviewer_id) ids.add(reviewer.reviewer_id);
    }
  }
  for (const userId of ids) {
    await notify(client, {
      documentId: handoff.document_id,
      userId,
      type: payload.type,
      title: payload.title,
      body: payload.body,
      eventKey: payload.eventKey,
    });
  }
}

async function redispatchHandoff(client, user, locked, body, reason) {
  if (!(await userMayRedispatch(client, user, locked))) {
    throw fail(403, 'You are not authorized to redispatch this physical document.');
  }
  const receivers = [...new Set((body?.receiverIds || []).map(String).filter(isUuid))];
  if (!receivers.length) throw fail(400, 'Redispatch requires at least one receiver.');
  if (locked.received_at || locked.status === 'received') {
    throw fail(409, 'A completed receipt cannot be redispatched.');
  }
  const closedRecoverable = CLOSED_REDISPATCH_STATUSES.includes(locked.status);
  if (closedRecoverable) {
    if (body?.identityVerified !== true || String(body?.condition || '').trim().length < 3) {
      throw fail(400, 'Confirm the recovered document identity and describe its physical condition.');
    }
  } else if (!UNRESOLVED_STATUSES.includes(locked.status)) {
    throw fail(409, 'This handoff can no longer be redispatched.');
  }
  const others = await client.query(
    `SELECT count(*)::int AS count
     FROM docutracker_physical_handoffs
     WHERE document_id = $1::uuid
       AND id <> $2::uuid
       AND status IN ('prepared', 'in_transit', 'awaiting_receipt', 'disputed', 'missing')`,
    [locked.document_id, locked.id],
  );
  if (others.rows[0].count > 0) throw fail(409, 'Another unresolved physical handoff already exists.');
  if (!closedRecoverable) {
    const closed = await client.query(
      `UPDATE docutracker_physical_handoffs
       SET status = 'cancelled', updated_at = now()
       WHERE id = $1::uuid AND status = ANY($2::text[]) AND received_at IS NULL
       RETURNING id`,
      [locked.id, UNRESOLVED_STATUSES],
    );
    if (!closed.rowCount) throw fail(409, 'This handoff can no longer be redispatched.');
  }
  await client.query(
    `UPDATE docutracker_document_qr_tokens
     SET revoked_at = now()
     WHERE handoff_id = $1::uuid AND revoked_at IS NULL`,
    [locked.id],
  );
  const destination = isUuid(body?.destinationDepartmentId) ? body.destinationDepartmentId : locked.destination_department_id;
  const inserted = await client.query(
    `INSERT INTO docutracker_physical_handoffs
      (document_id, sending_user_id, sending_department_id, destination_department_id,
       last_confirmed_custodian_id, dispatched_at, expected_receipt_at, status, workflow_action)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, now(), $6, 'awaiting_receipt', 'redispatch')
     RETURNING id`,
    [
      locked.document_id,
      user.id,
      locked.sending_department_id,
      destination,
      locked.last_confirmed_custodian_id,
      locked.expected_receipt_at,
    ],
  );
  const newId = inserted.rows[0].id;
  for (const receiverId of receivers) {
    await client.query(
      `INSERT INTO docutracker_physical_handoff_receivers (handoff_id, user_id)
       VALUES ($1::uuid, $2::uuid) ON CONFLICT DO NOTHING`,
      [newId, receiverId],
    );
  }
  const token = await issueQrToken(client, newId, user.id);
  const gated = await client.query(
    `UPDATE docutracker_documents
     SET physical_receipt_gate_handoff_id = $2::uuid, updated_at = now()
     WHERE id = $1::uuid AND physical_receipt_gate_handoff_id = $3::uuid
     RETURNING id`,
    [locked.document_id, newId, locked.id],
  );
  if (!gated.rowCount) throw fail(409, 'The physical receipt gate changed.');
  await appendEvent(client, {
    documentId: locked.document_id,
    handoffId: locked.id,
    eventType: closedRecoverable ? 'recovery_decided' : 'handoff_cancelled',
    actorId: user.id,
    reason,
    metadata: {
      action: 'redispatch',
      superseded_by: newId,
      identity_verified: closedRecoverable,
      condition: closedRecoverable ? String(body.condition).trim() : undefined,
      preserved_status: closedRecoverable ? locked.status : undefined,
    },
  });
  await appendEvent(client, {
    documentId: locked.document_id,
    handoffId: newId,
    eventType: 'dispatched',
    actorId: user.id,
    reason,
    metadata: { action: 'redispatch', supersedes: locked.id },
  });
  return {
    action: 'redispatch',
    handoff_id: newId,
    previous_handoff_id: locked.id,
    handoff_status: 'awaiting_receipt',
    gate_cleared: false,
    received: false,
    qr_token: token,
  };
}

async function linkReplacementDocument(client, user, locked, body, reason) {
  await client.query('SELECT pg_advisory_xact_lock($1)', [REPLACEMENT_LINK_LOCK_KEY]);
  const replacementId = String(body?.replacementDocumentId || '').trim();
  if (!isUuid(replacementId)) throw fail(400, 'Choose the replacement document.');
  if (sameEntityId(replacementId, locked.document_id)) {
    throw fail(400, 'A document cannot replace itself.');
  }
  const replacement = await client.query(
    `SELECT id, created_by, current_holder_id FROM docutracker_documents WHERE id = $1::uuid`,
    [replacementId],
  );
  if (!replacement.rowCount) throw fail(404, 'Replacement document not found.');
  const row = replacement.rows[0];
  const canAccessReplacement = sameEntityId(row.created_by, user.id) || sameEntityId(row.current_holder_id, user.id);
  if (!canAccessReplacement) throw fail(403, 'You cannot link that replacement document.');
  const cycle = await client.query(
    `WITH RECURSIVE chain AS (
       SELECT document_id, replacement_document_id
       FROM docutracker_physical_handoffs
       WHERE document_id = $1::uuid AND replacement_document_id IS NOT NULL
       UNION
       SELECT h.document_id, h.replacement_document_id
       FROM docutracker_physical_handoffs h
       JOIN chain c ON h.document_id = c.replacement_document_id
       WHERE h.replacement_document_id IS NOT NULL
     )
     SELECT 1 FROM chain WHERE replacement_document_id = $2::uuid LIMIT 1`,
    [replacementId, locked.document_id],
  );
  if (cycle.rowCount) throw fail(409, 'That replacement link would create a cycle.');
  await client.query(
    `UPDATE docutracker_physical_handoffs
     SET replacement_document_id = $2::uuid, updated_at = now()
     WHERE id = $1::uuid AND received_at IS NULL`,
    [locked.id, replacementId],
  );
  await appendEvent(client, {
    documentId: locked.document_id,
    handoffId: locked.id,
    eventType: 'recovery_decided',
    actorId: user.id,
    reason,
    metadata: { action: 'link_replacement', replacement_document_id: replacementId },
  });
  return {
    action: 'link_replacement',
    handoff_status: locked.status,
    replacement_document_id: replacementId,
    gate_cleared: false,
    received: false,
  };
}

async function listIncidents(db, user) {
  const actor = await actorIsActive(db, user.id);
  if (!actor) return [];
  const departmentId = await departmentIdFor(db, user.id);
  const role = String(actor.role || '').trim().toLowerCase();
  const q = await db.query(
    `SELECT h.*, d.document_number, d.title, d.document_type, d.status AS digital_status, row_to_json(d) AS access_document,
            d.physical_receipt_gate_handoff_id, e.id AS exception_id, e.problem, e.details,
            COALESCE(hist.events, '[]'::json) AS custody_events
     FROM docutracker_physical_handoffs h
     JOIN docutracker_documents d ON d.id = h.document_id
     LEFT JOIN LATERAL (
       SELECT id, problem, details
       FROM docutracker_receiving_exceptions
       WHERE handoff_id = h.id
       ORDER BY created_at DESC
       LIMIT 1
     ) e ON true
     LEFT JOIN LATERAL (
       SELECT json_agg(json_build_object(
         'event_type', ev.event_type,
         'created_at', ev.created_at,
         'reason', ev.reason,
         'actor_id', ev.actor_id
       ) ORDER BY ev.created_at DESC) AS events
       FROM (
         SELECT event_type, created_at, reason, actor_id
         FROM docutracker_custody_events
         WHERE document_id = h.document_id
         ORDER BY created_at DESC
         LIMIT 8
       ) ev
     ) hist ON true
      WHERE h.status IN ('missing', 'disputed', 'cancelled', 'returned_to_sender') AND d.deleted_at IS NULL
       AND d.physical_receipt_gate_handoff_id = h.id
       AND (
         $1::text IN ('hr', 'hr_staff')
         OR ($2::uuid IS NOT NULL AND (h.destination_department_id = $2::uuid OR h.sending_department_id = $2::uuid))
         OR h.last_confirmed_custodian_id = $3::uuid
       )
      ORDER BY h.updated_at DESC, h.id DESC`,
    [role, departmentId, user.id],
  );
  const incidents = [];
  for (const row of q.rows) {
    const canResolve = await userMayResolveIncident(db, user, row);
    const canAcknowledge = sameEntityId(row.last_confirmed_custodian_id, user.id)
      && UNRESOLVED_STATUSES.includes(row.status);
    if (!canResolve && !canAcknowledge) continue;
    const mayRead = await mayReadHandoffDocument(db, user, row);
    const events = Array.isArray(row.custody_events) ? row.custody_events : [];
    incidents.push({
      id: row.id,
      document_id: row.document_id,
      document_number: row.document_number || null,
      document_title: mayRead ? (row.title || null) : null,
      document_type: mayRead ? (row.document_type || null) : null,
      status: row.status,
      exception_id: row.exception_id || null,
      problem: row.problem || null,
      details: mayRead ? (row.details || null) : null,
      sending_department_id: row.sending_department_id || null,
      destination_department_id: row.destination_department_id || null,
      dispatched_at: row.dispatched_at || null,
      expected_receipt_at: row.expected_receipt_at || null,
      custody_events: events.map((event) => ({
        event_type: event.event_type,
        created_at: event.created_at,
        reason: mayRead ? event.reason : null,
      })),
      can_resolve: canResolve,
      can_acknowledge_return: canAcknowledge,
    });
    if (incidents.length === 50) break;
  }
  return incidents;
}

async function userMayReadDepartmentCustody(db, user, documentId) {
  const actor = await actorIsActive(db, user.id);
  if (!actor) return false;
  const departmentId = await departmentIdFor(db, user.id);
  if (!departmentId) return false;
  const scoped = await db.query(
    `SELECT d.document_type, h.sending_department_id, h.destination_department_id
     FROM docutracker_documents d
     LEFT JOIN docutracker_physical_handoffs h ON h.document_id = d.id
     WHERE d.id = $1::uuid`,
    [documentId],
  );
  for (const row of scoped.rows) {
    if (!departmentMatchesHandoff(departmentId, row)) continue;
    const decision = await physicalDecision(
      db,
      { id: user.id, role: actor.role },
      row,
      'view_department_custody',
    );
    if (decision === 'allow') return true;
  }
  return false;
}

async function listDepartmentCustody(db, user) {
  const actor = await actorIsActive(db, user.id);
  if (!actor) throw fail(403, 'Department custody is not available.');
  const departmentId = await departmentIdFor(db, user.id);
  if (!departmentId) throw fail(403, 'Department custody requires a current department assignment.');
  const principal = { id: user.id, role: actor.role };
  const granted = await hasAnyExplicitPhysicalAllow(db, principal, 'view_department_custody');
  if (!granted) throw fail(403, 'Department custody is not available.');
  const q = await db.query(
    `SELECT ${RECEIVING_HANDOFF_SQL}
     FROM docutracker_physical_handoffs h
     JOIN docutracker_documents d ON d.id = h.document_id
     ${RECEIVING_OFFICE_JOINS}
     WHERE (h.sending_department_id = $1::uuid OR h.destination_department_id = $1::uuid)
       AND d.deleted_at IS NULL
     ORDER BY h.dispatched_at DESC NULLS LAST, h.id DESC`,
    [departmentId],
  );
  const handoffs = [];
  for (const row of q.rows) {
    const typeDecision = await physicalDecision(db, principal, row, 'view_department_custody');
    if (typeDecision !== 'allow') continue;
    handoffs.push(await mayReadHandoffDocument(db, user, row) ? receivingHandoff(row) : receiptOnlyHandoff(row));
    if (handoffs.length === 50) break;
  }
  return handoffs;
}

async function designatedReceiverCanReceive(client, userId, documentType) {
  if (!isUuid(userId)) return false;
  const actor = await actorIsActive(client, userId);
  if (!actor) return false;
  const decision = await resolvePhysicalPermission(client, {
    user: { id: actor.id, role: actor.role },
    documentType: documentType || '*',
    action: 'receive_physical',
  });
  return decision !== 'deny';
}

async function assertPublishablePhysicalReceipt(client, steps, documentType) {
  for (const step of steps || []) {
    const message = physicalReceiptConfigurationError(step);
    if (message) return message;
    if (step?.enabled === false || step?.requires_physical_receipt !== true) continue;
    const source = String(step.assignee_source || 'specific_users').trim().toLowerCase();
    if (source === 'specific_users') {
      const ids = (Array.isArray(step.user_ids) ? step.user_ids : []).filter(Boolean);
      let eligible = 0;
      for (const userId of ids) {
        if (await designatedReceiverCanReceive(client, userId, documentType)) eligible += 1;
      }
      if (!eligible) {
        return `Step ${step.step_order} has no active receiver who is allowed to receive the original.`;
      }
    }
    if (source === 'department_reviewers' && step.department_id) {
      const resolved = await resolveDepartmentReviewers(client, {
        departmentId: step.department_id,
      });
      const reviewers = (resolved?.reviewers || []).filter((row) => row.reviewer_id);
      if (!reviewers.length) {
        return `Step ${step.step_order} has no active department reviewer who can receive the original.`;
      }
      let eligible = 0;
      for (const reviewer of reviewers) {
        if (await designatedReceiverCanReceive(client, reviewer.reviewer_id, documentType)) {
          eligible += 1;
        }
      }
      if (!eligible) {
        return `Step ${step.step_order} has no active department reviewer who is allowed to receive the original.`;
      }
    }
  }
  return null;
}

async function getPhysicalSummary(db, user, documentId) {
  const events = await listCustody(db, user, documentId);
  const current = await db.query(
    `SELECT d.id AS document_id, d.status AS digital_status, d.physical_receipt_gate_handoff_id, row_to_json(d) AS access_document,
            d.document_number, d.title, d.document_type, d.workflow_version, d.current_step,
            d.source_module, d.release_required, d.created_by,
            h.id, h.status, h.dispatched_at, h.expected_receipt_at, h.received_at,
            h.destination_department_id, h.sending_department_id, h.sending_user_id,
            custodian.full_name AS custodian_name,
            dest.name AS destination_name,
            e.id AS exception_id, e.problem, e.details, e.status AS exception_status
     FROM docutracker_documents d
     LEFT JOIN LATERAL (
       SELECT *
       FROM docutracker_physical_handoffs
       WHERE document_id = d.id
       ORDER BY CASE WHEN id = d.physical_receipt_gate_handoff_id THEN 0 ELSE 1 END,
                COALESCE(received_at, updated_at, created_at) DESC
       LIMIT 1
     ) h ON true
     LEFT JOIN users custodian ON custodian.id = d.last_confirmed_physical_custodian_id
     LEFT JOIN departments dest ON dest.id = h.destination_department_id
     LEFT JOIN LATERAL (
       SELECT id, problem, details, status
       FROM docutracker_receiving_exceptions
       WHERE handoff_id = h.id
       ORDER BY created_at DESC
       LIMIT 1
     ) e ON true
     WHERE d.id = $1::uuid AND d.deleted_at IS NULL`,
    [documentId],
  );
  const row = current.rows[0] || {};
  const mayRead = await mayReadHandoffDocument(db, user, row);
  let qrLabelActive = false;
  let designatedReceiverNames = [];
  if (row.id) {
    const activeLabel = await db.query(
      `SELECT 1
       FROM docutracker_document_qr_tokens
       WHERE handoff_id = $1::uuid AND revoked_at IS NULL
       LIMIT 1`,
      [row.id],
    );
    qrLabelActive = activeLabel.rowCount > 0;
    if (mayRead) {
      const receivers = await db.query(
      `SELECT u.full_name
       FROM docutracker_physical_handoff_receivers r
       JOIN users u ON u.id = r.user_id
       WHERE r.handoff_id = $1::uuid
       ORDER BY u.full_name ASC`,
      [row.id],
    );
      designatedReceiverNames = receivers.rows.map((item) => item.full_name).filter(Boolean);
    }
  }
  const gateActive = Boolean(row.physical_receipt_gate_handoff_id);
  let finalStep = false;
  let signatureRequired = false;
  let signatureComplete = false;
  if (row.document_id && mayRead) {
    const approval = await receiptApprovalFields(db, user, row);
    finalStep = approval.final_step === true;
    signatureRequired = approval.signature_required === true;
    signatureComplete = approval.signature_complete === true;
  }
  return {
    events,
    digital_status: mayRead ? (row.digital_status || null) : null,
    physical_status: row.status || null,
    last_confirmed_custodian_name: mayRead ? (row.custodian_name || null) : null,
    received_at: row.received_at || null,
    expected_destination_name: row.destination_name || null,
    dispatched_at: row.dispatched_at || null,
    expected_receipt_at: row.expected_receipt_at || null,
    receipt_gate_active: gateActive,
    receipt_gate_cleared: !gateActive && row.status === 'received',
    signature_required: signatureRequired,
    signature_complete: signatureComplete,
    release_required: mayRead && row.release_required === true,
    custody_message: custodyFollowUpMessage({
      gateActive,
      physicalStatus: row.status || null,
      digitalStatus: mayRead ? (row.digital_status || null) : null,
      finalStep,
      releaseRequired: mayRead && row.release_required === true,
    }),
    qr_label_active: qrLabelActive,
    designated_receiver_names: designatedReceiverNames,
    incident: row.exception_id ? {
      id: row.exception_id,
      problem: row.problem,
      details: mayRead ? row.details : null,
      status: row.exception_status,
    } : null,
    can_resolve: row.id ? await userMayResolveIncident(db, user, row) : false,
  };
}

const PHYSICAL_OVERDUE_LOCK_KEY = 907532;

async function processPhysicalOverdueOnce(db = pool) {
  const client = await db.connect();
  let locked = false;
  let inTransaction = false;
  try {
    const lock = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [PHYSICAL_OVERDUE_LOCK_KEY]);
    if (!lock?.rows?.[0]?.locked) return { notified: 0 };
    locked = true;
    await client.query('BEGIN');
    inTransaction = true;
    const due = await client.query(
      `SELECT h.*, d.document_number
       FROM docutracker_physical_handoffs h
       JOIN docutracker_documents d ON d.id = h.document_id
       WHERE h.status = 'awaiting_receipt'
         AND h.expected_receipt_at IS NOT NULL
         AND h.dispatched_at IS NOT NULL
         AND (
           now() >= h.expected_receipt_at
           OR now() >= h.dispatched_at + ((h.expected_receipt_at - h.dispatched_at) / 2)
         )
       FOR UPDATE OF h SKIP LOCKED`,
    );
    let notified = 0;
    for (const handoff of due.rows) {
      const overdue = new Date(handoff.expected_receipt_at).getTime() <= Date.now();
      const threshold = overdue ? 'overdue' : 'halfway';
      const type = overdue ? 'physical_receipt_overdue' : 'physical_receipt_pending';
      const receivers = await client.query(
        'SELECT user_id FROM docutracker_physical_handoff_receivers WHERE handoff_id = $1::uuid',
        [handoff.id],
      );
      const ids = new Set([handoff.sending_user_id, ...receivers.rows.map((row) => row.user_id)].filter(Boolean));
      if (handoff.destination_department_id) {
        const reviewers = await resolveDepartmentReviewers(client, {
          departmentId: handoff.destination_department_id,
        });
        for (const reviewer of reviewers.reviewers || []) {
          if (reviewer.reviewer_id) ids.add(reviewer.reviewer_id);
        }
      }
      for (const userId of ids) {
        await notify(client, {
          documentId: handoff.document_id,
          userId,
          type,
          title: overdue ? 'Physical receipt overdue' : 'Physical receipt reminder',
          body: `${handoff.document_number || 'Document'} is still awaiting the original.`,
          eventKey: `physical_receipt_${threshold}:${handoff.id}`,
        });
        notified += 1;
      }
    }
    await client.query('COMMIT');
    inTransaction = false;
    return { notified };
  } catch (error) {
    if (inTransaction) {
      try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    }
    throw error;
  } finally {
    let discardClient = false;
    if (locked) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [PHYSICAL_OVERDUE_LOCK_KEY]);
      } catch (unlockError) {
        discardClient = true;
        console.error('[docutracker physical overdue] advisory unlock failed', unlockError);
      }
    }
    client.release(discardClient);
  }
}

module.exports = {
  ACTIVE_HANDOFF_STATUSES,
  MANUAL_REASONS,
  EXCEPTION_PROBLEMS,
  validateReceiveRequest,
  hashToken,
  requestFingerprint,
  combinedActionAvailable,
  receiveRequestFingerprint,
  incidentRequestFingerprint,
  resolveRequestFingerprint,
  openPhysicalHandoffForTransition,
  confirmPhysicalReceipt,
  listPendingForUser,
  pendingReceiptForNotification,
  lookupHandoff,
  searchPending,
  listDepartmentCustody,
  assertPublishablePhysicalReceipt,
  physicalReceiptConfigurationError,
  receivingHandoff,
  HANDOFF_LOOKUP_MISS,
  reportException,
  reportIncident,
  resolveIncident,
  listIncidents,
  getPhysicalSummary,
  processPhysicalOverdueOnce,
  decideException,
  confirmRestrictedSender,
  listCustody,
  reissueQrLabel,
  appendEvent,
  userMayReceive,
  userMayReportIncident,
  userMayResolveIncident,
  userMayRedispatch,
  pool,
};
