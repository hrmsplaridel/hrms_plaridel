/**
 * Per-document Printed Form snapshot helpers.
 *
 * print_form_selection:
 * - official: built-in Memo/PR / editor page; ignore type template pointer
 * - custom: frozen print_template_version_id
 * - unset: legacy pre-snapshot row (compatibility only; not claimed original)
 */

const BUILTIN_OFFICIAL_TYPES = new Set(['memo', 'purchaseRequest']);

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
async function snapshotFromTypeDefault(db, documentType) {
  const key = String(documentType || '').trim();
  const q = await db.query(
    `SELECT dt.print_template_version_id AS version_id, v.print_layout
     FROM docutracker_document_types dt
     LEFT JOIN docutracker_print_template_versions v
       ON v.id = dt.print_template_version_id
     WHERE dt.document_type = $1`,
    [key],
  );
  const row = q.rows[0];
  const layout = row?.print_layout;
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
  resolvedPrintVersionId,
  printSnapshotMeta,
};
