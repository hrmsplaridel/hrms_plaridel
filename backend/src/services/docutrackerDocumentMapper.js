const { win32 } = require('path');
const { coalesceDocumentTitle } = require('../utils/docutrackerDisplayTitle');
const { managedAttachmentPath } = require('./docutrackerAttachmentStorage');
const { classificationOf } = require('./docutrackerConfidentiality');

function normalizeStatus(value) {
  if (!value) return 'pending';
  const s = String(value).toLowerCase().trim().replaceAll(' ', '_');
  if (s === 'inreview') return 'in_review';
  // Backward-compatibility: treat legacy 'forwarded' as active in_review.
  if (s === 'forwarded') return 'in_review';
  return s;
}

/** Single document response DTO shared by the workflow service and routes. */
function mapDocumentRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    document_number: row.document_number,
    document_type: row.document_type,
    confidentiality_level: classificationOf(row),
    viewer_can_view: true,
    ...(typeof row.viewer_can_export === 'boolean' ? { viewer_can_export: row.viewer_can_export } : {}),
    ...(typeof row.viewer_can_edit_classification === 'boolean'
      ? { viewer_can_edit_classification: row.viewer_can_edit_classification }
      : {}),
    title: coalesceDocumentTitle(row),
    description: row.description,
    source_module: row.source_module,
    source_table: row.source_table,
    source_record_id: row.source_record_id,
    source_title: row.source_title,
    source_status: row.source_status ?? null,
    source_action: row.source_action ?? null,
    source_action_label: row.source_action_label ?? null,
    file_path: managedAttachmentPath(row.file_path),
    file_name: row.file_name ? win32.basename(row.file_name) : row.file_name,
    created_by: row.created_by,
    originating_department_id: row.originating_department_id ?? null,
    originating_department_name: row.originating_department_name ?? null,
    creator_name: row.creator_name ?? null,
    assignee_name: row.assignee_name ?? null,
    registration_mode: row.registration_mode || 'native',
    official_document_number: row.official_document_number ?? null,
    document_format: row.document_format || 'digital_only',
    original_document_date: row.original_document_date ?? null,
    physical_page_count:
      row.physical_page_count != null ? Number(row.physical_page_count) : null,
    physical_condition: row.physical_condition ?? null,
    physical_condition_notes: row.physical_condition_notes ?? null,
    supporting_attachments_summary: row.supporting_attachments_summary ?? null,
    registration_acknowledged_at: row.registration_acknowledged_at ?? null,
    registration_acknowledged_by: row.registration_acknowledged_by ?? null,
    current_holder_id: row.current_holder_id,
    current_step: row.current_step,
    current_step_occurrence_id: row.current_step_occurrence_id ?? null,
    status: normalizeStatus(row.status),
    sent_time: row.sent_time,
    deadline_time: row.deadline_time,
    reviewed_time: row.reviewed_time,
    workflow_version: row.workflow_version,
    print_form_selection: row.print_form_selection ?? null,
    escalation_level: row.escalation_level,
    needs_admin_intervention: row.needs_admin_intervention,
    signature_signer_ids: Array.isArray(row.signature_signer_ids)
      ? row.signature_signer_ids.map(String)
      : [],
    release_required: row.release_required === true,
    type_requires_release: row.type_requires_release === true,
    released_at: row.released_at ?? null,
    released_to_department_id: row.released_to_department_id ?? null,
    released_to_department_name: row.released_to_department_name ?? null,
    released_by: row.released_by ?? null,
    released_by_name: row.released_by_name ?? null,
    release_remarks: row.release_remarks ?? null,
    viewer_release_access: row.viewer_release_access === true,
    viewer_can_release: row.viewer_can_release === true,
    viewer_is_routing_assignee: row.viewer_is_routing_assignee === true,
    viewer_participated_in_source: row.viewer_participated_in_source === true,
    source_only: row.source_only === true,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_confirmed_physical_custodian_id: row.last_confirmed_physical_custodian_id ?? null,
    physical_receipt_gate_handoff_id: row.physical_receipt_gate_handoff_id ?? null,
    physical_qr_token: row.physical_qr_token || null,
  };
}

module.exports = {
  normalizeStatus,
  mapDocumentRow,
};
