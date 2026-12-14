const { v5: uuidv5 } = require('uuid');
const { digest, securityError } = require('./signatureSecurity');
const { loadContent } = require('./signatureIntegrity');
const { requireSigningAuthorization } = require('./signatureAuthorization');
const activeRoutingStatuses = new Set(['pending', 'in_review', 'returned', 'overdue', 'escalated']);

// Signing and workflow transitions already lock the document. Take the routing
// lock second, and derive a stable ID for challenge rollback and retry.
async function initializeSigningOccurrence(client, document, step) {
  const conflict = () => securityError(
    'The current workflow occurrence could not be verified. Ask a DocuTracker administrator to review the routing record.'
  );
  if (!step?.workflowStepId || !step.enabled || !document.workflow_version ||
      Number(step.workflowVersion) !== Number(document.workflow_version) ||
      Number(step.stepOrder) !== Number(document.current_step)) throw conflict();

  const routing = await client.query(
    `SELECT id, assignee_id, status, sent_time, occurrence_id
     FROM docutracker_routing_records
     WHERE document_id = $1::uuid AND step_order = $2
     FOR UPDATE`,
    [document.id, document.current_step]
  );
  const route = routing.rows[0];
  if (routing.rowCount !== 1 || !document.current_holder_id ||
      route.assignee_id !== document.current_holder_id || !activeRoutingStatuses.has(route.status) ||
      (route.occurrence_id ?? null) !== (document.current_step_occurrence_id ?? null)) throw conflict();
  if (document.current_step_occurrence_id) return document.current_step_occurrence_id;

  const occurrence = uuidv5(digest({
    purpose: 'initialize_current_signing_occurrence',
    version: document.workflow_version,
    step: step.workflowStepId,
    route: route.id,
    sent_at: route.sent_time instanceof Date ? route.sent_time.toISOString() : route.sent_time,
  }), document.id);
  const prior = await client.query(
    `SELECT 1 FROM docutracker_routing_records WHERE document_id = $1 AND occurrence_id = $2::uuid
     UNION ALL
     SELECT 1 FROM docutracker_physical_signatures WHERE document_id = $1 AND step_occurrence_id = $2::uuid
     UNION ALL
     SELECT 1 FROM docutracker_signature_enrollment_events WHERE document_id = $1
       AND metadata #>> '{fulfillment,step_occurrence_id}' = $2::uuid::text
     LIMIT 1`,
    [document.id, occurrence]
  );
  if (prior.rowCount) throw conflict();
  await client.query(
    'UPDATE docutracker_documents SET current_step_occurrence_id = $2::uuid WHERE id = $1::uuid',
    [document.id, occurrence]
  );
  await client.query(
    'UPDATE docutracker_routing_records SET occurrence_id = $2::uuid WHERE id = $1::uuid',
    [route.id, occurrence]
  );
  document.current_step_occurrence_id = occurrence;
  return occurrence;
}

function signaturePlacement(field, isNew = false) {
  return {
    field_id: isNew ? null : String(field.id),
    label: field.label,
    assigned_user_id: String(field.assigned_signer_id),
    page: Number(field.page_number),
    x: Number(field.position_x),
    y: Number(field.position_y),
    width: Number(field.width),
    height: Number(field.height),
  };
}

async function signingContext(client, {
  document, userId, action, step, placement = null, enrollment = null,
  asset = null, oic = null, fulfillment = null,
}) {
  const content = await loadContent(client, 'native_document', document.id);
  return {
    purpose: 'docutracker_native_signing',
    signer_id: String(userId),
    document_id: String(document.id),
    content_digest: digest(content),
    workflow_version: step?.workflowVersion ?? document.workflow_version ?? null,
    workflow_step_id: step?.workflowStepId ?? null,
    step_order: Number(document.current_step || 1),
    step_occurrence_id: document.current_step_occurrence_id ?? null,
    document_status: document.status ?? null,
    confidentiality_level: document.confidentiality_level ?? null,
    physical_receipt_gate_handoff_id: document.physical_receipt_gate_handoff_id ?? null,
    current_holder_id: document.current_holder_id ?? null,
    workflow_primary_user_id: step?.primaryRow?.user_id ?? null,
    responsibility_user_id: oic?.primary_user_id ?? userId,
    placement,
    enrollment_id: enrollment?.id ?? null,
    enrollment_version: enrollment ? Number(enrollment.version_no) : null,
    asset,
    oic_designation_id: oic?.id ?? null,
    oic_designation_version: oic ? Number(oic.version_no) : null,
    action,
    fulfillment,
  };
}

async function authorizeDocuTrackerSigning(client, userId, context) {
  if (context.oic_designation_id) {
    const eligibility = await client.query(
      `SELECT 1 FROM docutracker_oic_designations
       WHERE id = $1::uuid AND status = 'approved' AND revoked_at IS NULL
         AND effective_start_at <= clock_timestamp() AND effective_end_at > clock_timestamp()`,
      [context.oic_designation_id]
    );
    if (!eligibility.rowCount) {
      throw securityError('The OIC designation has expired or been revoked. Refresh the document before continuing.', 'FORBIDDEN', 403);
    }
  }
  try {
    return await requireSigningAuthorization(client, userId, digest(context));
  } catch (error) {
    if (error.message === 'Signing authorization does not match this request.') {
      throw securityError('Signing confirmation expired or the document, assignment, or signature enrollment changed. Refresh and confirm again.', 'FORBIDDEN', 403);
    }
    throw error;
  }
}

module.exports = { authorizeDocuTrackerSigning, initializeSigningOccurrence, signaturePlacement, signingContext };
