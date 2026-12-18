'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { canUserPerformDocumentAction } = require('./docutrackerWorkflowService');
const { getOcrConfig, extractExternalMemorandumFile } = require('./docutrackerOicMemoOcrService');

const PREFIX = 'docutracker:document:v1:';
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const REFERENCE = /^DOC-\d{4}-\d{1,12}$/i;
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

async function lookupPhysicalTracking(pool, user, input, { print = false } = {}) {
  const value = typeof input === 'string' ? input.trim() : '';
  const id = value.startsWith(PREFIX) ? value.slice(PREFIX.length) : '';
  const byId = UUID.test(id);
  if (!byId && !(!print && REFERENCE.test(value))) return null;

  const { rows: [document] } = await pool.query(
    `SELECT * FROM docutracker_documents
      WHERE ${byId ? 'id = $1::uuid' : 'document_number = $1'} AND deleted_at IS NULL
        AND registration_mode = 'external' AND source_module IS NULL
        AND document_format IN ('physical_only', 'physical_and_digital')`,
    [byId ? id : value.toUpperCase()],
  );
  if (!document?.document_number ||
      !(await canUserPerformDocumentAction(pool, { user, document, action: 'view' }))) return null;
  if (print) {
    if (!(await canUserPerformDocumentAction(pool, { user, document, action: 'download' }))) return null;
    return { tracking_reference: document.document_number, qr_payload: PREFIX + document.id };
  }
  return { id: document.id, document_number: document.document_number };
}

function scanDate(value) {
  if (!value) return null;
  let date = value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const monthFirst = date.match(/^([a-z]+)\s+(\d{1,2}),?\s+(\d{4})$/i);
    const dayFirst = date.match(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i);
    if (!monthFirst && !dayFirst) return null;
    const [, month, day, year] = monthFirst || [null, dayFirst[2], dayFirst[1], dayFirst[3]];
    const index = MONTHS.indexOf(month.slice(0, 3).toLowerCase());
    if (index < 0) return null;
    date = `${year}-${String(index + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
  }
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function physicalScanSuggestions(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim());
  const value = (pattern, limit) => {
    const match = lines.map(line => line.match(pattern)).find(Boolean);
    return match?.[1]?.trim().slice(0, limit) || null;
  };
  const heading = lines.find(line => /^(memorandum|purchase request)\b/i.test(line));
  return {
    document_type: heading ? (/^memorandum/i.test(heading) ? 'memo' : 'purchaseRequest') : null,
    title: value(/^(?:subject|title|re)\s*[:\-]\s*(.+)/i, 200),
    official_document_number: value(/^(?:(?:official\s+)?(?:document|reference|memorandum|memo|request|pr)\s*(?:no\.?|number|#)|ref\.?)(?:\s*[:\-]\s*|\s+)(.+)/i, 100),
    original_document_date: scanDate(value(/^date\s*[:\-]\s*(.+)/i, 40)),
    originating_office: value(/^(?:from|originating office|issuing office|office)\s*[:\-]\s*(.+)/i, 160),
  };
}

async function scanPhysicalRegistration(buffer, { config = getOcrConfig(), extract = extractExternalMemorandumFile } = {}) {
  if (!config.enabled) return null;
  await fs.mkdir(config.tempRoot, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(config.tempRoot, 'registration-'));
  try {
    const file = path.join(dir, 'scan');
    await fs.writeFile(file, buffer, { mode: 0o600, flag: 'wx' });
    const result = await extract(file, { configOverride: { ...config, tempRoot: dir } });
    if (!result.extracted_text?.trim()) return null;
    const suggestions = physicalScanSuggestions(result.extracted_text);
    return Object.values(suggestions).some(Boolean) ? suggestions : null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

module.exports = { PREFIX, lookupPhysicalTracking, physicalScanSuggestions, scanPhysicalRegistration };
