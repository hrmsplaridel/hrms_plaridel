const LEVELS = ['public', 'internal', 'confidential', 'restricted'];

function classificationOf(document) {
  return document.confidentiality_level ?? 'internal';
}

function isProtectedDocument(document) {
  return LEVELS.indexOf(classificationOf(document)) >= 2;
}

function canTightenClassification(document, user) {
  return String(document.created_by) === String(user.id) &&
    document.status === 'pending' && !document.submitted_at &&
    !document.sent_time && !document.current_step && !document.current_holder_id &&
    !document.released_at && !document.deleted_at &&
    classificationOf(document) !== 'restricted';
}

function projectDocumentHistory(row) {
  if (!row.metadata?.oic_designation_id && !row.oic_designation_id) return row;
  const {
    oic_memo_number_snapshot: _memoNumber,
    metadata: { oic_memo_number: _nestedMemoNumber, ...metadata } = {},
    ...history
  } = { ...row, metadata: row.metadata || {} };
  return { ...history, metadata };
}

module.exports = { LEVELS, classificationOf, isProtectedDocument, canTightenClassification, projectDocumentHistory };
