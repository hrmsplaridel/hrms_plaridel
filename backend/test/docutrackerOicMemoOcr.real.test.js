'use strict';

/**
 * Phase C — Real Local OCR & Poppler Synthetic Fixture Benchmark.
 * Uses REAL Tesseract OCR 5 + REAL Poppler (pdftotext, pdftoppm, pdfinfo)
 * against locally generated TEST ONLY synthetic memorandum fixtures.
 * Zero real municipal documents; cleans up all temporary files in `finally`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const ocr = require('../src/services/docutrackerOicMemoOcrService');
const extractor = require('../src/services/docutrackerOicMemoExtractor');

const execFileAsync = promisify(execFile);

const SYNTHETIC_EMPLOYEES = [
  { id: '11111111-1111-4111-8111-111111111101', full_name: 'Elena Navarro', department_name: 'Accounting Office' },
  { id: '11111111-1111-4111-8111-111111111102', full_name: 'Marco Villanueva', department_name: 'Accounting Office' },
  { id: '11111111-1111-4111-8111-111111111103', full_name: 'Liza Mendoza', department_name: 'Budget Office' },
  { id: '11111111-1111-4111-8111-111111111104', full_name: 'Liza Mendoza', department_name: 'Engineering Office' },
];
const SYNTHETIC_DEPARTMENTS = [
  { id: 'd1111111-1111-4111-8111-111111111101', name: 'Accounting Office' },
  { id: 'd1111111-1111-4111-8111-111111111102', name: 'Budget Office' },
  { id: 'd1111111-1111-4111-8111-111111111103', name: 'Engineering Office' },
];

const STANDARD_MEMO_LINES = [
  'TEST ONLY - SYNTHETIC FIXTURE',
  'Republic of the Philippines',
  'Office of the Municipal Mayor',
  'MEMORANDUM NO. OIC-2026-881',
  'DATE: December 10, 2026',
  'TO: MARCO VILLANUEVA',
  'SUBJECT: Designation as Officer-in-Charge, Accounting Office',
  'You are hereby designated as Officer-in-Charge, Accounting Office',
  'in place of Elena Navarro during her official travel effective',
  'December 15-18, 2026. You are authorized to sign and approve',
  'routine vouchers, except real property transfers.',
];

async function createTextPdf(filePath, pagesLines, { invisible = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const lines of pagesLines) {
    const page = pdf.addPage([612, 792]);
    let y = 730;
    for (const line of lines) {
      if (line) {
        page.drawText(line, {
          x: 50,
          y,
          size: 13,
          font,
          color: invisible ? rgb(1, 1, 1) : rgb(0, 0, 0),
        });
      }
      y -= 24;
    }
  }
  fs.writeFileSync(filePath, await pdf.save());
}

async function renderPdfPageToImage(pdftoppmBin, pdfPath, outPrefix, fmt = 'png', dpi = 250) {
  const flag = fmt === 'jpeg' ? '-jpeg' : '-png';
  await execFileAsync(pdftoppmBin, [flag, '-r', String(dpi), '-singlefile', pdfPath, outPrefix], {
    windowsHide: true,
    shell: false,
  });
  return `${outPrefix}.${fmt === 'jpeg' ? 'jpg' : 'png'}`;
}

async function createScannedImagePdf(pdftoppmBin, sourceTextPdfPath, outScannedPdfPath, tmpDir) {
  const pngPath = await renderPdfPageToImage(
    pdftoppmBin,
    sourceTextPdfPath,
    path.join(tmpDir, 'scan_src'),
    'png',
    250
  );
  const pdf = await PDFDocument.create();
  const pngImg = await pdf.embedPng(fs.readFileSync(pngPath));
  const page = pdf.addPage([612, 792]);
  page.drawImage(pngImg, { x: 0, y: 0, width: 612, height: 792 });
  fs.writeFileSync(outScannedPdfPath, await pdf.save());
  return pngPath;
}

test('Phase C: Real Tesseract 5 + Poppler synthetic fixture suite and benchmark', async () => {
  const cfg = ocr.getOcrConfig();
  assert.ok(fs.existsSync(cfg.tesseractBin), `Tesseract binary not found at ${cfg.tesseractBin}`);
  assert.ok(fs.existsSync(cfg.pdftotextBin), `pdftotext binary not found at ${cfg.pdftotextBin}`);
  assert.ok(fs.existsSync(cfg.pdftoppmBin), `pdftoppm binary not found at ${cfg.pdftoppmBin}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oic-real-ocr-'));
  const tempRoot = path.join(tmp, 'ocr_jobs');
  const testCfg = { ...cfg, tempRoot };
  const metrics = [];

  async function measure(name, fn) {
    const t0 = Date.now();
    const res = await fn();
    const ms = Date.now() - t0;
    metrics.push({
      fixture: name,
      ms,
      method: res?.extraction_method || 'n/a',
      status: res?.extraction_status || 'rejected',
      confidence: res?.mean_confidence ?? null,
    });
    return res;
  }

  try {
    // 1. Valid text-based PDF -> must use direct pdftotext (no OCR)
    const textPdf = path.join(tmp, 'valid_text.pdf');
    await createTextPdf(textPdf, [STANDARD_MEMO_LINES]);
    const rText = await measure('valid_text_pdf', () =>
      ocr.extractExternalMemorandumFile(textPdf, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rText.extraction_method, 'pdftotext');
    assert.equal(rText.extraction_status, 'content_detected');
    assert.equal(rText.extracted_fields.memo_number.value, 'OIC-2026-881');
    assert.equal(rText.extracted_fields.memo_date.value, '2026-12-10');
    assert.equal(rText.extracted_fields.effective_start_date.value, '2026-12-15');
    assert.equal(rText.extracted_fields.effective_end_date.value, '2026-12-18');
    assert.equal(rText.extracted_fields.alternate_employee.user_id, SYNTHETIC_EMPLOYEES[1].id);
    assert.equal(rText.extracted_fields.primary_employee.user_id, SYNTHETIC_EMPLOYEES[0].id);
    assert.equal(rText.extracted_fields.department.value, 'Accounting Office');

    // 2. Valid scanned image-only PDF -> must fall back to real Tesseract 5 OCR
    const scannedPdf = path.join(tmp, 'valid_scanned.pdf');
    const validPng = await createScannedImagePdf(cfg.pdftoppmBin, textPdf, scannedPdf, tmp);
    const rScanned = await measure('valid_scanned_pdf', () =>
      ocr.extractExternalMemorandumFile(scannedPdf, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rScanned.extraction_method, 'tesseract_ocr');
    assert.equal(rScanned.extraction_status, 'content_detected');
    assert.equal(rScanned.extracted_fields.memo_number.value, 'OIC-2026-881');
    assert.equal(rScanned.extracted_fields.effective_start_date.value, '2026-12-15');
    assert.equal(rScanned.extracted_fields.effective_end_date.value, '2026-12-18');
    assert.equal(rScanned.extracted_fields.alternate_employee.user_id, SYNTHETIC_EMPLOYEES[1].id);

    // 3. Valid PNG photograph/scan
    const rPng = await measure('valid_png', () =>
      ocr.extractExternalMemorandumFile(validPng, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rPng.extraction_method, 'tesseract_ocr');
    assert.equal(rPng.extraction_status, 'content_detected');
    assert.equal(rPng.extracted_fields.memo_number.value, 'OIC-2026-881');

    // 4. Valid JPG photograph/scan
    const validJpg = await renderPdfPageToImage(
      cfg.pdftoppmBin,
      textPdf,
      path.join(tmp, 'valid_photo'),
      'jpeg',
      250
    );
    const rJpg = await measure('valid_jpg', () =>
      ocr.extractExternalMemorandumFile(validJpg, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rJpg.extraction_method, 'tesseract_ocr');
    assert.equal(rJpg.extraction_status, 'content_detected');
    assert.equal(rJpg.extracted_fields.memo_number.value, 'OIC-2026-881');

    // 5. Multi-page PDF with incidental blank page -> must succeed (not rejected)
    const multiBlankPdf = path.join(tmp, 'multi_with_incidental_blank.pdf');
    await createTextPdf(multiBlankPdf, [STANDARD_MEMO_LINES, []]);
    const rMulti = await measure('multi_page_incidental_blank', () =>
      ocr.extractExternalMemorandumFile(multiBlankPdf, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rMulti.extraction_status, 'content_detected');
    assert.equal(rMulti.blankPageCount, 1);

    // 6. Completely blank PDF -> hard rejected as invalid_blank
    const blankPdf = path.join(tmp, 'blank.pdf');
    await createTextPdf(blankPdf, [[]]);
    const rBlankPdf = await measure('completely_blank_pdf', () =>
      ocr.extractExternalMemorandumFile(blankPdf, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rBlankPdf.extraction_status, 'invalid_blank');

    // 7. Completely blank PNG image -> hard rejected as invalid_blank
    const blankPng = await renderPdfPageToImage(
      cfg.pdftoppmBin,
      blankPdf,
      path.join(tmp, 'blank_img'),
      'png',
      150
    );
    const rBlankImg = await measure('completely_blank_png', () =>
      ocr.extractExternalMemorandumFile(blankPng, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rBlankImg.extraction_status, 'invalid_blank');

    // 8. Blank PDF containing invisible white-on-white hidden text -> hard rejected as invalid_blank + hiddenTextDetected
    const hiddenPdf = path.join(tmp, 'hidden_white_text.pdf');
    await createTextPdf(hiddenPdf, [STANDARD_MEMO_LINES], { invisible: true });
    const rHidden = await measure('hidden_text_blank_pdf', () =>
      ocr.extractExternalMemorandumFile(hiddenPdf, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rHidden.extraction_status, 'invalid_blank');
    assert.equal(rHidden.hiddenTextDetected, true);

    // 9. Unrelated document PDF -> invalid_unrelated
    const unrelatedPdf = path.join(tmp, 'unrelated.pdf');
    await createTextPdf(unrelatedPdf, [[
      'COMMUNITY FESTIVAL SCHEDULE',
      'Parade starts at 7:00 AM along Rizal Street.',
      'Food booths and acoustic band performance in the evening.',
      'All residents are invited to join the celebration.',
    ]]);
    const rUnrelated = await measure('unrelated_document_pdf', () =>
      ocr.extractExternalMemorandumFile(unrelatedPdf, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rUnrelated.extraction_status, 'invalid_unrelated');

    // 10. Ambiguous employee name (two "Liza Mendoza" in different departments, no department in memo)
    const ambPdf = path.join(tmp, 'ambiguous_emp.pdf');
    await createTextPdf(ambPdf, [[
      'MEMORANDUM NO. OIC-2026-900',
      'DATE: December 10, 2026',
      'TO: LIZA MENDOZA',
      'You are hereby designated as Officer-in-Charge during official travel',
      'effective December 15-18, 2026 to sign routine papers.',
    ]]);
    const rAmb = await measure('ambiguous_employee_pdf', () =>
      ocr.extractExternalMemorandumFile(ambPdf, {
        employees: SYNTHETIC_EMPLOYEES,
        departments: SYNTHETIC_DEPARTMENTS,
        configOverride: testCfg,
      })
    );
    assert.equal(rAmb.extracted_fields.alternate_employee.status, 'ambiguous');
    assert.equal(rAmb.extracted_fields.alternate_employee.user_id, null);
    assert.equal(rAmb.extraction_status, 'review_required');

    // 11. Corrupt PDF -> rejected at Stage 1
    const corruptPdf = path.join(tmp, 'corrupt.pdf');
    fs.writeFileSync(corruptPdf, '%PDF-1.7\ncorrupted-bytes-not-valid');
    await assert.rejects(
      () => ocr.extractExternalMemorandumFile(corruptPdf, { configOverride: testCfg }),
      /corrupt|unreadable/i
    );

    // 12. Verify zero leftover temporary OCR job directories
    assert.equal(fs.existsSync(tempRoot) ? fs.readdirSync(tempRoot).length : 0, 0);

    console.log('REAL_OCR_BENCHMARK_SUMMARY:', JSON.stringify(metrics, null, 2));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
