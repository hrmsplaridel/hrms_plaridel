const { normalizeLocatorPrintLayout } = require('./locatorPrintLayout');
const { normalizeBackgroundPlacement } = require('./docutrackerPrintBackground');

const FIELDS = new Set([
  'title',
  'document_number',
  'description',
  'document_type',
  'status',
  'created_by_name',
  'created_at',
  'department_name',
  'date',
  'subject',
  // Memorandum official fields (also usable on custom designed layouts).
  'to',
  'cc',
  'body',
  'memorandum_heading',
]);

const SIGNATURES = new Set([
  'prepared_by',
  'approved_by',
  'noted_by',
  'reviewer',
  'department_head',
  'mayor',
  'applicant',
]);

function normalizeDocuTrackerPrintLayout(value) {
  const layout = normalizeLocatorPrintLayout(value, {
    fields: FIELDS,
    signatures: SIGNATURES,
  });
  if (!layout) return null;
  const raw = typeof value === 'string' ? JSON.parse(value) : value;
  if (Object.hasOwn(raw, 'background_placement')) {
    layout.background_placement = normalizeBackgroundPlacement(raw.background_placement);
  }
  return layout;
}

module.exports = {
  normalizeDocuTrackerPrintLayout,
  DOCUTRACKER_PRINT_FIELDS: FIELDS,
  DOCUTRACKER_PRINT_SIGNATURES: SIGNATURES,
};
