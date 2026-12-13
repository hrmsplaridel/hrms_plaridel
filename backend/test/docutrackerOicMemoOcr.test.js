const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFDocument } = require('pdf-lib');

const extractor = require('../src/services/docutrackerOicMemoExtractor');
const ocr = require('../src/services/docutrackerOicMemoOcrService');

const EMPLOYEES = [
  { id: '11111111-1111-4111-8111-111111111111', full_name: 'Maria Santos', department_name: 'Accounting Office' },
  { id: '22222222-2222-4222-8222-222222222222', full_name: 'Juan Dela Cruz', department_name: 'Accounting Office' },
  { id: '33333333-3333-4333-8333-333333333333', full_name: 'Carlos Reyes', department_name: 'Budget Office' },
  { id: '44444444-4444-4444-8444-444444444444', full_name: 'Carlos Reyes', department_name: 'Engineering Office' },
];
const DEPARTMENTS = [
  { id: 'd1111111-1111-4111-8111-111111111111', name: 'Accounting Office' },
  { id: 'd2222222-2222-4222-8222-222222222222', name: 'Budget Office' },
];

test('extractOicMemoFields extracts memo number, date, department, effective range, and matched employees', () => {
  const sample = `
    Republic of the Philippines
    Office of the Municipal Mayor
    MEMORANDUM NO. OIC-2026-042
    DATE: December 10, 2026
    TO: JUAN DELA CRUZ
    SUBJECT: Designation as Officer-in-Charge, Accounting Office

    You are hereby designated as Officer-in-Charge, Accounting Office in place of Maria Santos during her official travel effective December 15-18, 2026.
    You are authorized to sign and approve routine vouchers, except real property transfers.
  `;
  const res = extractor.extractOicMemoFields(sample, {
    employees: EMPLOYEES,
    departments: DEPARTMENTS,
  });

  assert.equal(res.extraction_status, 'content_detected');
  assert.equal(res.extracted_fields.memo_number.value, 'OIC-2026-042');
  assert.equal(res.extracted_fields.memo_date.value, '2026-12-10');
  assert.equal(res.extracted_fields.department.value, 'Accounting Office');
  assert.equal(res.extracted_fields.effective_start_date.value, '2026-12-15');
  assert.equal(res.extracted_fields.effective_end_date.value, '2026-12-18');
  assert.equal(res.extracted_fields.alternate_employee.status, 'detected');
  assert.equal(res.extracted_fields.alternate_employee.user_id, EMPLOYEES[1].id);
  assert.equal(res.extracted_fields.primary_employee.status, 'detected');
  assert.equal(res.extracted_fields.primary_employee.user_id, EMPLOYEES[0].id);
  assert.ok(res.extracted_fields.restrictions.value.includes('except real property transfers'));
});

test('matchEmployeeIdentity flags ambiguous employee matches instead of auto-assigning', () => {
  const amb = extractor.matchEmployeeIdentity('Carlos Reyes', EMPLOYEES, null);
  assert.equal(amb.status, 'ambiguous');
  assert.equal(amb.matched_user_id, null);
  assert.equal(amb.candidates.length, 2);

  // Disambiguated when department context matches uniquely
  const unique = extractor.matchEmployeeIdentity('Carlos Reyes', EMPLOYEES, 'Budget Office');
  assert.equal(unique.status, 'detected');
  assert.equal(unique.matched_user_id, EMPLOYEES[2].id);
});

test('assessDocumentContentQuality rejects blank, unreadable, and unrelated documents and flags generic memos', () => {
  assert.equal(extractor.assessDocumentContentQuality('   ').quality, 'invalid_blank');
  assert.equal(
    extractor.assessDocumentContentQuality(
      'This is a long enough paragraph about a birthday picnic and catering menu for Friday afternoon.',
      { meanConfidence: 90 }
    ).quality,
    'invalid_unrelated'
  );
  assert.equal(
    extractor.assessDocumentContentQuality(
      'Memorandum No. 2026-10 effective December 15, 2026 Officer-in-Charge Accounting Office',
      { meanConfidence: 22 }
    ).quality,
    'unreadable'
  );
  assert.equal(
    extractor.assessDocumentContentQuality(
      'MEMORANDUM NO. 2026-12 Please attend the Monday flag ceremony at 8:00 AM in front of the municipal hall.'
    ).quality,
    'review_required'
  );
});

test('compareSubmittedWithExtracted surfaces mismatches and records manual corrections', () => {
  const { mismatches, manualCorrections } = extractor.compareSubmittedWithExtracted(
    {
      memo_number: 'OIC-2026-999',
      memo_date: '2026-12-10',
      effective_start_at: '2026-12-15',
      effective_end_at: '2026-12-20',
      alternate_user_id: EMPLOYEES[2].id,
      primary_user_id: EMPLOYEES[0].id,
    },
    {
      memo_number: { value: 'OIC-2026-042' },
      memo_date: { value: '2026-12-10' },
      effective_start_date: { value: '2026-12-15' },
      effective_end_date: { value: '2026-12-18' },
      alternate_employee: { user_id: EMPLOYEES[1].id, matched_name: 'Juan Dela Cruz' },
      primary_employee: { user_id: EMPLOYEES[0].id, matched_name: 'Maria Santos' },
    }
  );
  assert.equal(mismatches.length, 3);
  assert.ok(manualCorrections.memo_number);
  assert.ok(manualCorrections.effective_end_at);
  assert.ok(manualCorrections.alternate_user_id);
});

test('inspectAndValidateMemoFile rejects empty, fake PDF, and oversized-page-count PDFs', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oic-val-'));
  try {
    const emptyPath = path.join(tmp, 'empty.pdf');
    fs.writeFileSync(emptyPath, Buffer.alloc(0));
    await assert.rejects(() => ocr.inspectAndValidateMemoFile(emptyPath), /empty/i);

    const fakePdf = path.join(tmp, 'fake.pdf');
    fs.writeFileSync(fakePdf, 'not a real pdf');
    await assert.rejects(() => ocr.inspectAndValidateMemoFile(fakePdf), /Unsupported or invalid file content/i);

    // 11-page PDF exceeds MAX_PDF_PAGES (10)
    const bigPdf = await PDFDocument.create();
    for (let i = 0; i < 11; i++) bigPdf.addPage([200, 200]);
    const bigPdfPath = path.join(tmp, 'too_many.pdf');
    fs.writeFileSync(bigPdfPath, await bigPdf.save());
    await assert.rejects(() => ocr.inspectAndValidateMemoFile(bigPdfPath), /between 1 and 10 pages/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('extractExternalMemorandumFile detects hidden-text blank PDF and cleans up temp dir', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oic-ocr-'));
  const tempRoot = path.join(tmp, 'jobs');
  try {
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 300]);
    const pdfPath = path.join(tmp, 'hidden.pdf');
    fs.writeFileSync(pdfPath, await pdf.save());

    // Fake runner: pdftotext returns hidden text, pdftoppm writes all-white PGM (0% ink)
    const fakeRunner = async (bin, args) => {
      if (bin === 'pdftotext') {
        return 'MEMORANDUM NO. OIC-2026-01 Officer-in-Charge hidden white text';
      }
      if (bin === 'pdftoppm') {
        const prefix = args[args.length - 1];
        const header = Buffer.from('P5\n10 10\n255\n', 'ascii');
        const whitePixels = Buffer.alloc(100, 255);
        fs.writeFileSync(`${prefix}-1.pgm`, Buffer.concat([header, whitePixels]));
        return '';
      }
      return '';
    };

    const result = await ocr.extractExternalMemorandumFile(pdfPath, {
      configOverride: {
        tesseractBin: 'tesseract',
        pdftotextBin: 'pdftotext',
        pdftoppmBin: 'pdftoppm',
        pdfinfoBin: 'pdfinfo',
        languages: 'eng',
        tempRoot,
      },
      runner: fakeRunner,
    });

    assert.equal(result.extraction_status, 'invalid_blank');
    assert.equal(result.hiddenTextDetected, true);
    assert.equal(result.validation_findings[0].code, 'HIDDEN_TEXT_ON_BLANK_PDF');
    // Verify per-job temp directory was cleaned up
    assert.equal(fs.readdirSync(tempRoot).length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('extractExternalMemorandumFile handles missing OCR binary cleanly as ocr_unavailable', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oic-miss-'));
  const tempRoot = path.join(tmp, 'jobs');
  try {
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 300]);
    const pdfPath = path.join(tmp, 'memo.pdf');
    fs.writeFileSync(pdfPath, await pdf.save());

    const missingRunner = async () => {
      const err = new Error('Local OCR/PDF utility (pdftotext) is not installed on this server.');
      err.code = 'OCR_UNAVAILABLE';
      throw err;
    };

    const result = await ocr.extractExternalMemorandumFile(pdfPath, {
      configOverride: {
        tesseractBin: 'tesseract',
        pdftotextBin: 'pdftotext',
        pdftoppmBin: 'pdftoppm',
        pdfinfoBin: 'pdfinfo',
        languages: 'eng',
        tempRoot,
      },
      runner: missingRunner,
    });

    assert.equal(result.extraction_status, 'ocr_unavailable');
    assert.equal(result.validation_findings[0].code, 'OCR_BINARY_UNAVAILABLE');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseTesseractTsv reconstructs lines and computes mean confidence', () => {
  const tsv = [
    'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
    '5\t1\t1\t1\t1\t1\t0\t0\t10\t10\t92\tMEMORANDUM',
    '5\t1\t1\t1\t1\t2\t12\t0\t10\t10\t88\tNO.',
    '5\t1\t1\t1\t2\t1\t0\t15\t10\t10\t90\tOIC-2026-01',
  ].join('\n');
  const parsed = ocr.parseTesseractTsv(tsv);
  assert.equal(parsed.text, 'MEMORANDUM NO.\nOIC-2026-01');
  assert.equal(parsed.meanConfidence, 90);
});
