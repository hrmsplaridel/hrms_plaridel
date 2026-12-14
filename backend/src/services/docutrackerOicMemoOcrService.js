'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { v4: uuidv4 } = require('uuid');
const { PDFDocument } = require('pdf-lib');
const { createHeavyWorkQueue } = require('./heavyWorkQueue');
const {
  extractPlainTextFromQuillPages,
  extractOicMemoFields,
} = require('./docutrackerOicMemoExtractor');
const { sameEntityId } = require('../utils/sameEntityId');

const execFileAsync = promisify(execFile);

const MAX_MEMO_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PDF_PAGES = 10;
const MAX_IMAGE_DIMENSION = 8000;
const MAX_IMAGE_PIXELS = 40_000_000;
const MIN_INK_RATIO = 0.002; // 0.2% non-white pixels distinguishes visible text from blank pages
const ALLOWED_LANG_RE = /^[a-z]{3}(?:\+[a-z]{3}){0,2}$/;

// Bounded local OCR concurrency queue (reusing existing HRMS heavyWorkQueue)
const ocrQueue = createHeavyWorkQueue({
  concurrency: 2,
  maxQueue: 4,
  waitMs: 15000,
});

function serviceError(code, message, status) {
  const err = new Error(message);
  err.code = code;
  if (status) err.status = status;
  return err;
}

function getOcrConfig() {
  const rawLang = String(process.env.DOCUTRACKER_OCR_LANGUAGES || 'eng').trim().toLowerCase();
  const languages = ALLOWED_LANG_RE.test(rawLang) ? rawLang : 'eng';
  return {
    enabled: String(process.env.DOCUTRACKER_OCR_ENABLED || 'true').toLowerCase() !== 'false',
    tesseractBin: String(process.env.DOCUTRACKER_OCR_TESSERACT_BIN || 'tesseract').trim(),
    tessdataDir: String(process.env.DOCUTRACKER_OCR_TESSDATA_DIR || '').trim() || null,
    pdftotextBin: String(process.env.DOCUTRACKER_OCR_PDFTOTEXT_BIN || 'pdftotext').trim(),
    pdftoppmBin: String(process.env.DOCUTRACKER_OCR_PDFTOPPM_BIN || 'pdftoppm').trim(),
    pdfinfoBin: String(process.env.DOCUTRACKER_OCR_PDFINFO_BIN || 'pdfinfo').trim(),
    languages,
    tempRoot:
      String(process.env.DOCUTRACKER_OCR_TEMP_DIR || '').trim() ||
      path.join(__dirname, '..', '..', 'uploads', 'docutracker_ocr_tmp'),
  };
}

/**
 * Parses PNG or JPEG dimensions from raw header bytes without native image dependencies.
 */
function parseImageDimensions(bytes, mimeType) {
  if (mimeType === 'image/png' && bytes.length >= 24) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    return { width, height };
  }
  if (mimeType === 'image/jpeg' && bytes.length >= 4) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0xd9) {
        offset += 2;
        continue;
      }
      const segLen = bytes.readUInt16BE(offset + 2);
      if (segLen < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = bytes.readUInt16BE(offset + 5);
        const width = bytes.readUInt16BE(offset + 7);
        return { width, height };
      }
      offset += 2 + segLen;
    }
  }
  return null;
}

/**
 * Validates actual file signature (magic bytes), size, image dimensions, and PDF
 * readability/page count. Never trusts filename or client MIME type.
 */
async function inspectAndValidateMemoFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw serviceError('VALIDATION', 'Supporting OIC memorandum file is missing.', 400);
  }
  const stat = fs.statSync(filePath);
  if (stat.size <= 0) {
    throw serviceError('VALIDATION', 'Uploaded OIC memorandum file is empty.', 400);
  }
  if (stat.size > MAX_MEMO_FILE_BYTES) {
    throw serviceError('VALIDATION', 'Uploaded OIC memorandum exceeds the 10 MB limit.', 400);
  }
  const bytes = fs.readFileSync(filePath);
  const isPdf = bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === '%PDF';
  const isPng =
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg =
    bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

  let mimeType = null;
  if (isPdf) mimeType = 'application/pdf';
  else if (isPng) mimeType = 'image/png';
  else if (isJpeg) mimeType = 'image/jpeg';
  else {
    throw serviceError(
      'VALIDATION',
      'Unsupported or invalid file content. Upload a genuine PDF, PNG, or JPEG memorandum.',
      400
    );
  }

  let pageCount = 1;
  let width = null;
  let height = null;

  if (mimeType === 'application/pdf') {
    try {
      const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: false });
      pageCount = pdfDoc.getPageCount();
    } catch (_) {
      throw serviceError(
        'VALIDATION',
        'PDF file is corrupt, unreadable, or password-protected.',
        400
      );
    }
    if (pageCount < 1 || pageCount > MAX_PDF_PAGES) {
      throw serviceError(
        'VALIDATION',
        `OIC memorandum PDF must contain between 1 and ${MAX_PDF_PAGES} pages (found ${pageCount}).`,
        400
      );
    }
  } else {
    const dims = parseImageDimensions(bytes, mimeType);
    if (!dims || dims.width < 16 || dims.height < 16) {
      throw serviceError('VALIDATION', 'Uploaded image is corrupt or too small to read.', 400);
    }
    if (
      dims.width > MAX_IMAGE_DIMENSION ||
      dims.height > MAX_IMAGE_DIMENSION ||
      dims.width * dims.height > MAX_IMAGE_PIXELS
    ) {
      throw serviceError(
        'VALIDATION',
        `Image dimensions (${dims.width}x${dims.height}) exceed maximum safe processing limits.`,
        400
      );
    }
    width = dims.width;
    height = dims.height;
  }

  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return {
    mimeType,
    sizeBytes: stat.size,
    sha256,
    pageCount,
    width,
    height,
  };
}

/**
 * Evaluates a PGM (P5 binary grayscale) image produced by `pdftoppm -gray` to
 * measure visible ink ratio (non-white pixel fraction). Pure JS, zero native deps.
 */
function measurePgmInkRatio(pgmBytes) {
  if (!Buffer.isBuffer(pgmBytes) || pgmBytes.length < 16) return null;
  if (pgmBytes[0] !== 0x50 || pgmBytes[1] !== 0x35) return null; // 'P5'
  // Parse P5 header skipping comments
  let idx = 2;
  const tokens = [];
  while (idx < pgmBytes.length && tokens.length < 3) {
    while (idx < pgmBytes.length && /\s/.test(String.fromCharCode(pgmBytes[idx]))) idx++;
    if (pgmBytes[idx] === 0x23) {
      while (idx < pgmBytes.length && pgmBytes[idx] !== 0x0a) idx++;
      continue;
    }
    let tok = '';
    while (idx < pgmBytes.length && !/\s/.test(String.fromCharCode(pgmBytes[idx]))) {
      tok += String.fromCharCode(pgmBytes[idx]);
      idx++;
    }
    if (tok) tokens.push(tok);
  }
  idx += 1; // single whitespace delimiter after maxval
  const width = Number(tokens[0]);
  const height = Number(tokens[1]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return null;
  }
  const pixelCount = Math.min(width * height, pgmBytes.length - idx);
  if (pixelCount <= 0) return null;
  let darkPixels = 0;
  for (let i = idx; i < idx + pixelCount; i++) {
    if (pgmBytes[i] < 235) darkPixels += 1;
  }
  return darkPixels / pixelCount;
}

/**
 * Parses Tesseract TSV output into plain text + mean word confidence (0..100).
 */
function parseTesseractTsv(tsvOutput) {
  const lines = String(tsvOutput || '').split(/\r?\n/);
  const words = [];
  const confidences = [];
  let prevLineKey = '';
  const outputLines = [];
  let currentLine = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length < 12) continue;
    const text = String(cols[11] || '').trim();
    const conf = Number(cols[10]);
    if (!text) continue;
    const lineKey = `${cols[2]}:${cols[3]}:${cols[4]}`;
    if (prevLineKey && lineKey !== prevLineKey && currentLine.length) {
      outputLines.push(currentLine.join(' '));
      currentLine = [];
    }
    prevLineKey = lineKey;
    currentLine.push(text);
    words.push(text);
    if (Number.isFinite(conf) && conf >= 0) confidences.push(conf);
  }
  if (currentLine.length) outputLines.push(currentLine.join(' '));
  const meanConfidence = confidences.length
    ? Number(
        (confidences.reduce((sum, c) => sum + c, 0) / confidences.length).toFixed(2)
      )
    : null;
  return {
    text: outputLines.join('\n').trim(),
    wordCount: words.length,
    meanConfidence,
  };
}

/**
 * Safely executes a local binary with explicit argument array (`shell: false`).
 */
async function safeExecBinary(binPath, args, { timeoutMs = 20000, env = null } = {}) {
  try {
    const { stdout } = await execFileAsync(binPath, args, {
      timeout: timeoutMs,
      maxBuffer: 12 * 1024 * 1024,
      windowsHide: true,
      shell: false,
      env: env || process.env,
    });
    return stdout;
  } catch (err) {
    if (err?.code === 'ENOENT') {
      const missing = serviceError(
        'OCR_UNAVAILABLE',
        `Local OCR/PDF utility (${path.basename(binPath)}) is not installed on this server.`,
        503
      );
      missing.binaryMissing = true;
      throw missing;
    }
    if (err?.killed || err?.signal === 'SIGTERM') {
      throw serviceError(
        'OCR_TIMEOUT',
        'Document extraction timed out. Try uploading a smaller or clearer memorandum.',
        504
      );
    }
    throw err;
  }
}

async function runTesseractOnImage(imagePath, cfg, runner = safeExecBinary) {
  const args = [
    imagePath,
    'stdout',
    '-l',
    cfg.languages,
    '--oem',
    '1',
    '--psm',
    '6',
    'tsv',
  ];
  const env = cfg.tessdataDir
    ? { ...process.env, TESSDATA_PREFIX: cfg.tessdataDir }
    : process.env;
  const tsv = await runner(cfg.tesseractBin, args, { timeoutMs: 25000, env });
  return parseTesseractTsv(tsv);
}

/**
 * Runs the staged local extraction pipeline on an uploaded PDF or image file.
 * Supports dependency injection (`runner`) for deterministic unit tests.
 */
async function extractExternalMemorandumFile(
  filePath,
  {
    employees = [],
    departments = [],
    configOverride = null,
    runner = safeExecBinary,
  } = {}
) {
  const cfg = configOverride || getOcrConfig();
  const meta = await inspectAndValidateMemoFile(filePath);
  const jobDir = path.join(cfg.tempRoot, uuidv4());

  return ocrQueue.run(async () => {
    fs.mkdirSync(jobDir, { recursive: true });
    try {
      let combinedText = '';
      let extractionMethod = 'tesseract_ocr';
      let blankPageCount = 0;
      let hiddenTextDetected = false;
      const confidences = [];

      if (meta.mimeType === 'application/pdf') {
        const pageTexts = [];
        let usedDirectText = false;
        let usedOcr = false;

        for (let p = 1; p <= meta.pageCount; p++) {
          // 1. Direct PDF text extraction for page p
          let directText = '';
          try {
            directText = String(
              await runner(
                cfg.pdftotextBin,
                ['-layout', '-f', String(p), '-l', String(p), filePath, '-'],
                { timeoutMs: 10000 }
              )
            ).trim();
          } catch (err) {
            if (err?.code === 'OCR_UNAVAILABLE') throw err;
          }

          // 2. Render page p to grayscale PGM to verify visible ink (detect blank & hidden-text PDFs)
          const prefix = path.join(jobDir, `page_${p}`);
          await runner(
            cfg.pdftoppmBin,
            ['-gray', '-r', '150', '-f', String(p), '-l', String(p), filePath, prefix],
            { timeoutMs: 20000 }
          );
          const renderedFiles = fs
            .readdirSync(jobDir)
            .filter((f) => f.startsWith(`page_${p}`) && f.endsWith('.pgm'));
          const pgmPath = renderedFiles.length ? path.join(jobDir, renderedFiles[0]) : null;
          const inkRatio = pgmPath ? measurePgmInkRatio(fs.readFileSync(pgmPath)) : null;

          const pageIsVisuallyBlank = inkRatio !== null && inkRatio < MIN_INK_RATIO;
          if (pageIsVisuallyBlank) {
            blankPageCount += 1;
            if (directText.length >= 20) {
              hiddenTextDetected = true;
            }
            continue;
          }

          if (directText.length >= 40) {
            usedDirectText = true;
            pageTexts.push(directText);
          } else {
            // Scanned / image-based page -> render at 300 DPI PNG and run Tesseract 5
            const ocrPrefix = path.join(jobDir, `ocr_${p}`);
            await runner(
              cfg.pdftoppmBin,
              ['-png', '-gray', '-r', '300', '-f', String(p), '-l', String(p), filePath, ocrPrefix],
              { timeoutMs: 20000 }
            );
            const pngFiles = fs
              .readdirSync(jobDir)
              .filter((f) => f.startsWith(`ocr_${p}`) && f.endsWith('.png'));
            if (pngFiles.length) {
              const ocrRes = await runTesseractOnImage(
                path.join(jobDir, pngFiles[0]),
                cfg,
                runner
              );
              usedOcr = true;
              if (ocrRes.meanConfidence != null) confidences.push(ocrRes.meanConfidence);
              if (ocrRes.text) pageTexts.push(ocrRes.text);
            }
          }
        }

        if (hiddenTextDetected && pageTexts.length === 0) {
          return {
            ...meta,
            blankPageCount,
            hiddenTextDetected: true,
            extraction_status: 'invalid_blank',
            extraction_method: 'pdftotext',
            languages_used: cfg.languages,
            mean_confidence: null,
            extracted_text: '',
            extracted_fields: {},
            validation_findings: [
              {
                code: 'HIDDEN_TEXT_ON_BLANK_PDF',
                severity: 'error',
                message:
                  'PDF appears visually blank despite containing hidden text. Upload a legible visible memorandum.',
              },
            ],
          };
        }

        if (blankPageCount === meta.pageCount) {
          return {
            ...meta,
            blankPageCount,
            hiddenTextDetected,
            extraction_status: 'invalid_blank',
            extraction_method: 'pdftotext',
            languages_used: cfg.languages,
            mean_confidence: null,
            extracted_text: '',
            extracted_fields: {},
            validation_findings: [
              {
                code: 'BLANK_PDF_DOCUMENT',
                severity: 'error',
                message: 'Uploaded PDF contains only blank pages and cannot support an OIC designation.',
              },
            ],
          };
        }

        combinedText = pageTexts.join('\n\n');
        extractionMethod =
          usedDirectText && usedOcr
            ? 'hybrid_pdf_ocr'
            : usedOcr
              ? 'tesseract_ocr'
              : 'pdftotext';
      } else {
        // Direct JPG/PNG photograph or scan -> local Tesseract 5 OCR
        const ocrRes = await runTesseractOnImage(filePath, cfg, runner);
        combinedText = ocrRes.text;
        extractionMethod = 'tesseract_ocr';
        if (ocrRes.meanConfidence != null) confidences.push(ocrRes.meanConfidence);
      }

      const meanConfidence = confidences.length
        ? Number((confidences.reduce((a, b) => a + b, 0) / confidences.length).toFixed(2))
        : null;

      const parsed = extractOicMemoFields(combinedText, {
        employees,
        departments,
        meanConfidence,
      });

      return {
        ...meta,
        blankPageCount,
        hiddenTextDetected,
        extraction_status: parsed.extraction_status,
        extraction_method: extractionMethod,
        languages_used: cfg.languages,
        mean_confidence: meanConfidence,
        extracted_text: combinedText,
        extracted_fields: parsed.extracted_fields,
        validation_findings: parsed.validation_findings,
      };
    } catch (err) {
      if (err?.code === 'OCR_UNAVAILABLE') {
        return {
          ...meta,
          blankPageCount: 0,
          hiddenTextDetected: false,
          extraction_status: 'ocr_unavailable',
          extraction_method: null,
          languages_used: cfg.languages,
          mean_confidence: null,
          extracted_text: null,
          extracted_fields: {},
          validation_findings: [
            {
              code: 'OCR_BINARY_UNAVAILABLE',
              severity: 'warning',
              message: err.message,
            },
          ],
        };
      }
      throw err;
    } finally {
      // Always clean up per-job temporary rendered images without touching original upload
      try {
        if (fs.existsSync(jobDir)) {
          fs.rmSync(jobDir, { recursive: true, force: true });
        }
      } catch (_) {}
    }
  });
}

async function loadActiveEmployeesAndDepartments(db) {
  const [empRes, depRes] = await Promise.all([
    db.query(
      `SELECT u.id, u.full_name, dept.department_name
       FROM users u
       LEFT JOIN LATERAL (
         SELECT d.name AS department_name
         FROM assignments a
         JOIN departments d ON d.id = a.department_id
         WHERE a.employee_id = u.id AND a.is_active = true
         ORDER BY a.effective_from DESC NULLS LAST, a.created_at DESC
         LIMIT 1
       ) dept ON true
       WHERE COALESCE(u.is_active, true) = true
         AND COALESCE(u.employment_status, 'active') = 'active'`
    ),
    db.query(`SELECT id, name FROM departments`),
  ]);
  return {
    employees: empRes.rows || [],
    departments: depRes.rows || [],
  };
}

/**
 * Starts and persists an authorized OIC memorandum extraction for either an
 * existing approved DocuTracker memorandum (zero OCR) or an uploaded external file.
 */
async function startMemorandumExtraction(pool, user, input = {}, uploadedFile = null) {
  const oic = require('./docutrackerOicDesignationService');
  const cleanupFile = () => {
    if (uploadedFile?.path) {
      try {
        if (fs.existsSync(uploadedFile.path)) fs.unlinkSync(uploadedFile.path);
      } catch (_) {}
    }
  };

  try {
    if (!(await oic.hasOicDesignationSchema(pool))) {
      throw serviceError(
        'UNAVAILABLE',
        'OIC designation schema (Migration 44) is not activated yet.',
        503
      );
    }
    if (!(await oic.canManageOicDesignations(pool, user))) {
      throw serviceError(
        'FORBIDDEN',
        'You are not authorized to extract OIC memorandum content.',
        403
      );
    }

    const memoSource = String(
      input.memo_source || (uploadedFile ? 'uploaded_file' : 'docutracker_document')
    )
      .trim()
      .toLowerCase();

    const { employees, departments } = await loadActiveEmployeesAndDepartments(pool);
    let result;
    let memoDocumentId = null;

    if (memoSource === 'docutracker_document') {
      memoDocumentId = String(input.memo_document_id || '').trim();
      const workflow = require('./docutrackerWorkflowService');
      const docRes = await pool.query(
        `SELECT d.*, c.pages
         FROM docutracker_documents d
         LEFT JOIN docutracker_document_contents c ON c.document_id = d.id
         WHERE d.id = $1::uuid
         LIMIT 1`,
        [memoDocumentId]
      );
      const doc = docRes.rows?.[0];
      if (
        !doc ||
        !(await workflow.canUserPerformDocumentAction(pool, {
          user,
          document: doc,
          action: 'view',
        }))
      ) {
        throw serviceError(
          'FORBIDDEN',
          'Selected OIC memorandum is unavailable or not accessible.',
          403
        );
      }
      if (String(doc.status || '').toLowerCase() !== 'approved' || doc.document_type !== 'memo') {
        throw serviceError(
          'VALIDATION',
          'Linked document must be an already-approved Memorandum.',
          400
        );
      }
      const plainText = [
        doc.title || '',
        doc.official_document_number ? `Memorandum No. ${doc.official_document_number}` : '',
        extractPlainTextFromQuillPages(doc.pages),
      ]
        .filter(Boolean)
        .join('\n');
      const parsed = extractOicMemoFields(plainText, { employees, departments });
      if (!parsed.extracted_fields.memo_number?.value && (doc.official_document_number || doc.document_number)) {
        parsed.extracted_fields.memo_number = {
          value: doc.official_document_number || doc.document_number,
          status: 'detected',
        };
      }
      result = {
        mimeType: null,
        sizeBytes: null,
        sha256: null,
        pageCount: Array.isArray(doc.pages) ? doc.pages.length : 1,
        blankPageCount: 0,
        hiddenTextDetected: false,
        extraction_status: parsed.extraction_status,
        extraction_method: 'native_docutracker',
        languages_used: 'native',
        mean_confidence: 100,
        extracted_text: plainText,
        extracted_fields: parsed.extracted_fields,
        validation_findings: parsed.validation_findings,
      };
    } else if (memoSource === 'uploaded_file') {
      if (!uploadedFile?.path) {
        throw serviceError('VALIDATION', 'Upload a PDF, PNG, or JPEG memorandum file.', 400);
      }
      result = await extractExternalMemorandumFile(uploadedFile.path, {
        employees,
        departments,
      });
    } else {
      throw serviceError('VALIDATION', 'Invalid memo_source.', 400);
    }

    const ins = await pool.query(
      `INSERT INTO docutracker_oic_memo_extractions (
         uploaded_by, memo_source, memo_document_id,
         file_path, file_name, file_mime_type, file_size_bytes, file_sha256,
         page_count, blank_page_count, hidden_text_detected,
         extraction_status, extraction_method, languages_used, mean_confidence,
         extracted_text, extracted_fields, validation_findings,
         started_at, completed_at
       )
       VALUES (
         $1::uuid, $2, $3::uuid,
         $4, $5, $6, $7, $8,
         $9, $10, $11,
         $12, $13, $14, $15,
         $16, $17::jsonb, $18::jsonb,
         now(), now()
       )
       RETURNING id, memo_source, memo_document_id, file_name, file_mime_type,
                 file_size_bytes, file_sha256, page_count, blank_page_count,
                 hidden_text_detected, extraction_status, extraction_method,
                 languages_used, mean_confidence, extracted_fields,
                 validation_findings, created_at, completed_at`,
      [
        user.id,
        memoSource,
        memoDocumentId,
        uploadedFile?.path || null,
        uploadedFile?.originalname ? String(uploadedFile.originalname).slice(0, 255) : null,
        result.mimeType,
        result.sizeBytes,
        result.sha256,
        result.pageCount,
        result.blankPageCount,
        result.hiddenTextDetected,
        result.extraction_status,
        result.extraction_method,
        result.languages_used,
        result.mean_confidence,
        result.extracted_text,
        JSON.stringify(result.extracted_fields || {}),
        JSON.stringify(result.validation_findings || []),
      ]
    );
    return ins.rows[0];
  } catch (err) {
    cleanupFile();
    throw err;
  }
}

/**
 * Read-only GET of an extraction record (strictly restricted to uploader or
 * authorized OIC verifier; never modifies DB state).
 */
async function getMemorandumExtraction(db, user, extractionId) {
  const oic = require('./docutrackerOicDesignationService');
  const res = await db.query(
    `SELECT id, designation_id, uploaded_by, memo_source, memo_document_id,
            file_name, file_mime_type, file_size_bytes, file_sha256,
            page_count, blank_page_count, hidden_text_detected,
            extraction_status, extraction_method, languages_used,
            mean_confidence, extracted_fields, validation_findings,
            manual_corrections, created_at, completed_at
     FROM docutracker_oic_memo_extractions
     WHERE id = $1::uuid
     LIMIT 1`,
    [extractionId]
  );
  const row = res.rows?.[0];
  if (!row) throw serviceError('NOT_FOUND', 'Memorandum extraction record not found.', 404);
  const isUploader = sameEntityId(row.uploaded_by, user.id);
  const canVerify = isUploader ? false : await oic.canVerifyOicDesignations(db, user);
  if (!isUploader && !canVerify) {
    throw serviceError(
      'FORBIDDEN',
      'You are not authorized to access this confidential memorandum extraction.',
      403
    );
  }
  if (row.memo_source === 'docutracker_document') {
    const context = row.designation_id ? (await db.query(
      `SELECT memo_source, memo_document_id, status, submitted_by, primary_user_id, alternate_user_id
       FROM docutracker_oic_designations WHERE id = $1 AND memo_document_id = $2`,
      [row.designation_id, row.memo_document_id],
    )).rows[0] : null;
    if (!(await oic.canReadDesignationMemo(db, user, context || row, Boolean(context && canVerify)))) {
      throw serviceError('FORBIDDEN', 'You are not authorized to access this confidential memorandum extraction.', 403);
    }
  }
  return row;
}

module.exports = {
  MAX_MEMO_FILE_BYTES,
  MAX_PDF_PAGES,
  MAX_IMAGE_DIMENSION,
  MIN_INK_RATIO,
  getOcrConfig,
  parseImageDimensions,
  inspectAndValidateMemoFile,
  measurePgmInkRatio,
  parseTesseractTsv,
  extractExternalMemorandumFile,
  startMemorandumExtraction,
  getMemorandumExtraction,
};
