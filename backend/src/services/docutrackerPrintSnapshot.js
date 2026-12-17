/**
 * Per-document Printed Form snapshot helpers.
 *
 * print_form_selection:
 * - official: built-in Memo/PR / editor page; ignore type template pointer
 * - custom: frozen print_template_version_id
 * - unset: legacy pre-snapshot row (compatibility only; not claimed original)
 */

const BUILTIN_OFFICIAL_TYPES = new Set(['memo', 'purchaseRequest']);
const { normalizeDocuTrackerPrintLayout } = require('./docutrackerPrintLayout');

function invalidWorkflowForm() {
  return Object.assign(new Error(
    'The published workflow has an invalid Printed Form. Ask a DocuTracker administrator to save a valid Printed Form and publish the workflow again.',
  ), { code: 'VALIDATION', statusCode: 400 });
}

function normalizeSelection(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'official' || value === 'custom' || value === 'unset') {
    return value;
  }
  return 'unset';
}

function isBuiltinOfficialType(documentType) {
  return BUILTIN_OFFICIAL_TYPES.has(String(documentType || '').trim());
}

/**
 * Read the type's current default as a create-time snapshot payload.
 */
async function snapshotFromTypeDefault(db, documentType, { strict = false } = {}) {
  const key = String(documentType || '').trim();
  const q = await db.query(
    `SELECT dt.print_template_version_id AS version_id, v.print_layout
     FROM docutracker_document_types dt
     LEFT JOIN docutracker_print_template_versions v
       ON v.id = dt.print_template_version_id AND v.document_type = dt.document_type
     WHERE dt.document_type = $1`,
    [key],
  );
  const row = q.rows[0];
  const layout = row?.print_layout;
  if (strict && row?.version_id) {
    try {
      if (!normalizeDocuTrackerPrintLayout(layout)) throw invalidWorkflowForm();
    } catch (_) {
      throw invalidWorkflowForm();
    }
  }
  if (
    row?.version_id &&
    layout &&
    typeof layout === 'object' &&
    !Array.isArray(layout)
  ) {
    return {
      print_form_selection: 'custom',
      print_template_version_id: row.version_id,
    };
  }
  return {
    print_form_selection: 'official',
    print_template_version_id: null,
  };
}

async function snapshotFromPublishedWorkflow(db, documentType, workflow) {
  const settings = Array.isArray(workflow?.steps) ? workflow.steps[0] : null;
  // Older workflow versions may predate the assignment. Do not borrow a saved
  // custom form whose publication status is unknown.
  if (!settings || !Object.hasOwn(settings, 'print_form_snapshot')) {
    const legacyDefault = await snapshotFromTypeDefault(db, documentType, { strict: true });
    if (legacyDefault.print_form_selection === 'custom') throw invalidWorkflowForm();
    return legacyDefault;
  }
  const snapshot = settings.print_form_snapshot;
  if (snapshot?.print_form_selection === 'official' && snapshot.print_template_version_id === null) {
    return snapshot;
  }
  if (snapshot?.print_form_selection !== 'custom' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(snapshot.print_template_version_id || '')) {
    throw invalidWorkflowForm();
  }
  const { rows } = await db.query(
    'SELECT print_layout FROM docutracker_print_template_versions WHERE id = $1 AND document_type = $2',
    [snapshot.print_template_version_id, documentType],
  );
  try {
    if (normalizeDocuTrackerPrintLayout(rows[0]?.print_layout)) return snapshot;
  } catch (_) {
    throw invalidWorkflowForm();
  }
  throw invalidWorkflowForm();
}

/**
 * Which template version id (if any) a document should use for print/fill.
 * Never follows the live type pointer for official or custom snapshots.
 */
function resolvedPrintVersionId(documentRow, typeVersionId) {
  const selection = normalizeSelection(documentRow?.print_form_selection);
  if (selection === 'custom') {
    return documentRow.print_template_version_id || null;
  }
  if (selection === 'official') {
    return null;
  }
  // Legacy unset
  if (isBuiltinOfficialType(documentRow?.document_type)) {
    return null;
  }
  return typeVersionId || null;
}

function printSnapshotMeta(documentRow) {
  const selection = normalizeSelection(documentRow?.print_form_selection);
  return {
    print_form_selection: selection,
    print_snapshot_legacy: selection === 'unset',
  };
}

module.exports = {
  BUILTIN_OFFICIAL_TYPES,
  isBuiltinOfficialType,
  normalizeSelection,
  snapshotFromTypeDefault,
  snapshotFromPublishedWorkflow,
  resolvedPrintVersionId,
  printSnapshotMeta,
};
