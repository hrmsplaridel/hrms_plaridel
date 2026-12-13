'use strict';

/**
 * Deterministic, local, zero-LLM structured extractor and content validator for
 * OIC (Officer-in-Charge) memoranda. Works on plain text from native DocuTracker
 * Quill pages, Poppler `pdftotext`, or local Tesseract 5 OCR output.
 */

const MONTHS = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toIsoDate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) return null;
  if (!Number.isInteger(m) || m < 1 || m > 12) return null;
  if (!Number.isInteger(d) || d < 1 || d > 31) return null;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/**
 * Extracts plain text from DocuTracker Quill Delta pages JSONB array.
 */
function extractPlainTextFromQuillPages(pages) {
  if (!Array.isArray(pages)) return '';
  const chunks = [];
  for (const page of pages) {
    if (!Array.isArray(page)) continue;
    for (const op of page) {
      if (op && typeof op.insert === 'string') {
        chunks.push(op.insert);
      }
    }
    chunks.push('\n');
  }
  return chunks.join('').replace(/\r\n/g, '\n').trim();
}

function normalizeMemoText(rawText) {
  return String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function parseSingleDate(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  // YYYY-MM-DD
  let m = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (m) return toIsoDate(m[1], m[2], m[3]);

  // Month DD, YYYY (e.g., December 15, 2026)
  m = text.match(
    /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2}),?\s+(\d{4})\b/i
  );
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    return toIsoDate(m[3], month, m[2]);
  }

  // DD Month YYYY (e.g., 15 December 2026)
  m = text.match(
    /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?,?\s+(\d{4})\b/i
  );
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    return toIsoDate(m[3], month, m[1]);
  }

  // MM/DD/YYYY
  m = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (m) return toIsoDate(m[3], m[1], m[2]);

  return null;
}

function extractEffectiveDateRange(text) {
  // Same-month shorthand: "December 15-18, 2026" or "December 15 to 18, 2026"
  const sameMonth = text.match(
    /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})\s*(?:-|–|—|to|until|through)\s*(\d{1,2}),?\s+(\d{4})\b/i
  );
  if (sameMonth) {
    const month = MONTHS[sameMonth[1].toLowerCase()];
    const start = toIsoDate(sameMonth[4], month, sameMonth[2]);
    const end = toIsoDate(sameMonth[4], month, sameMonth[3]);
    if (start && end) {
      return { start, end, snippet: sameMonth[0] };
    }
  }

  // Two explicit dates separated by to/until/through/-
  const dateToken =
    '(?:\\d{4}-\\d{1,2}-\\d{1,2}|(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\\.?\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\\.?,?\\s+\\d{4}|\\d{1,2}\\/\\d{1,2}\\/\\d{4})';
  const rangeRe = new RegExp(
    `(?:effective|from|period|inclusive|valid)?\\s*(${dateToken})\\s*(?:to|until|through|up to|-|–|—)\\s*(${dateToken})`,
    'i'
  );
  const rangeMatch = text.match(rangeRe);
  if (rangeMatch) {
    const start = parseSingleDate(rangeMatch[1]);
    const end = parseSingleDate(rangeMatch[2]);
    if (start && end) {
      return { start, end, snippet: rangeMatch[0].trim() };
    }
  }
  return null;
}

function normalizeNameTokens(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

/**
 * Matches a candidate extracted person string against active employee records.
 * Never auto-assigns an ambiguous match when multiple employees match equally.
 */
function matchEmployeeIdentity(extractedName, employees = [], preferredDepartment = null) {
  const cleaned = String(extractedName || '').trim();
  if (!cleaned || !Array.isArray(employees) || !employees.length) {
    return { status: 'missing', matched_user_id: null, matched_name: null, candidates: [] };
  }
  const targetTokens = normalizeNameTokens(cleaned);
  if (targetTokens.length < 2) {
    return { status: 'uncertain', matched_user_id: null, matched_name: null, candidates: [] };
  }
  const prefDept = String(preferredDepartment || '').trim().toLowerCase();

  const scored = [];
  for (const emp of employees) {
    const fullName = String(emp.full_name || '').trim();
    if (!fullName) continue;
    const empTokens = normalizeNameTokens(fullName);
    if (!empTokens.length) continue;
    let overlap = 0;
    for (const t of targetTokens) {
      if (empTokens.includes(t)) overlap += 1;
    }
    if (overlap < 2) continue;
    const ratio = overlap / Math.max(targetTokens.length, empTokens.length);
    let score = ratio;
    const empDept = String(emp.department_name || '').trim().toLowerCase();
    if (prefDept && empDept && (empDept.includes(prefDept) || prefDept.includes(empDept))) {
      score += 0.25;
    }
    scored.push({
      id: String(emp.id),
      full_name: fullName,
      department_name: emp.department_name || null,
      position_title: emp.position_title || null,
      score: Number(score.toFixed(3)),
    });
  }

  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) {
    return { status: 'missing', matched_user_id: null, matched_name: null, candidates: [] };
  }
  if (scored.length === 1 || scored[0].score - scored[1].score >= 0.2) {
    return {
      status: 'detected',
      matched_user_id: scored[0].id,
      matched_name: scored[0].full_name,
      candidates: scored.slice(0, 3),
    };
  }
  return {
    status: 'ambiguous',
    matched_user_id: null,
    matched_name: null,
    candidates: scored.slice(0, 5),
  };
}

function matchDepartmentName(text, departments = []) {
  const lower = String(text || '').toLowerCase();
  if (!lower || !Array.isArray(departments) || !departments.length) return null;
  const sorted = [...departments]
    .filter((d) => d && d.name && String(d.name).trim().length >= 3)
    .sort((a, b) => String(b.name).length - String(a.name).length);
  for (const dep of sorted) {
    const nameLower = String(dep.name).trim().toLowerCase();
    if (lower.includes(nameLower)) {
      return { id: String(dep.id), name: String(dep.name).trim() };
    }
  }
  return null;
}

/**
 * Assesses whether extracted text contains meaningful OIC memorandum structure
 * (not blank, not gibberish, not a keyword-only spoof, and not an unrelated file).
 */
function assessDocumentContentQuality(text, { meanConfidence = null } = {}) {
  const normalized = normalizeMemoText(text);
  const words = normalized.split(/\s+/).filter((w) => /[A-Za-z0-9]{2,}/.test(w));
  const findings = [];

  if (normalized.length < 25 || words.length < 6) {
    return {
      quality: 'invalid_blank',
      word_count: words.length,
      findings: [
        {
          code: 'INSUFFICIENT_VISIBLE_TEXT',
          severity: 'error',
          message: 'Document contains little or no readable text and appears blank or empty.',
        },
      ],
    };
  }

  if (meanConfidence !== null && Number.isFinite(Number(meanConfidence)) && Number(meanConfidence) < 35) {
    return {
      quality: 'unreadable',
      word_count: words.length,
      findings: [
        {
          code: 'LOW_OCR_CONFIDENCE',
          severity: 'error',
          message: `Document scan quality is too low to read reliably (OCR confidence ${Math.round(meanConfidence)}%). Upload a clearer copy.`,
        },
      ],
    };
  }

  const hasMemoCue = /\b(memorandum|office\s+order|special\s+order|designation\s+order|memo\s+no\.?)\b/i.test(
    normalized
  );
  const hasOicCue = /\b(officer[\s-]+in[\s-]+charge|\boic\b|acting\s+(?:head|chief|director|mayor|officer|treasurer|accountant)|in\s+charge\s+of)\b/i.test(
    normalized
  );
  const hasActionOrDateCue =
    /\b(effective|designated|authorized|sign|approve|absence|leave|official\s+travel|until|from)\b/i.test(
      normalized
    );

  if (!hasOicCue && !hasMemoCue) {
    return {
      quality: 'invalid_unrelated',
      word_count: words.length,
      findings: [
        {
          code: 'UNRELATED_DOCUMENT',
          severity: 'error',
          message:
            'Document does not appear to be an Officer-in-Charge (OIC) designation memorandum.',
        },
      ],
    };
  }

  if (hasMemoCue && !hasOicCue) {
    findings.push({
      code: 'GENERIC_MEMO_NO_OIC_DESIGNATION',
      severity: 'warning',
      message:
        'Memorandum does not clearly mention an Officer-in-Charge (OIC) designation. Verify that this memorandum genuinely grants OIC authority.',
    });
    return {
      quality: 'review_required',
      word_count: words.length,
      findings,
    };
  }

  if (!hasActionOrDateCue) {
    findings.push({
      code: 'MINIMAL_OIC_DETAILS',
      severity: 'warning',
      message:
        'OIC keywords were found, but effective dates or delegated responsibilities are missing or unclear. Manual verification is required.',
    });
    return {
      quality: 'review_required',
      word_count: words.length,
      findings,
    };
  }

  return { quality: 'content_detected', word_count: words.length, findings };
}

/**
 * Extracts structured OIC designation fields from normalized memorandum text.
 */
function extractOicMemoFields(rawText, { employees = [], departments = [], meanConfidence = null } = {}) {
  const text = normalizeMemoText(rawText);
  const qualityAssessment = assessDocumentContentQuality(text, { meanConfidence });

  // 1. Memorandum number
  const memoNoMatch = text.match(
    /\b(?:memorandum|office\s+order|special\s+order|oic[\s-]+memo(?:randum)?|memo)\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Za-z0-9][A-Za-z0-9\/_-]{1,40})/i
  );
  const memoNumber = memoNoMatch ? memoNoMatch[1].trim() : null;

  // 2. Memorandum date (look for "DATE:" line first, else first date in header)
  const dateLineMatch = text.match(/(?:^|\n)\s*DATE\s*[:\-]\s*([^\n]{4,40})/i);
  const memoDate = dateLineMatch
    ? parseSingleDate(dateLineMatch[1])
    : parseSingleDate(text.slice(0, 350));

  // 3. Issuing authority
  const issuingMatch = text.match(
    /\b(Office\s+of\s+the\s+Municipal\s+Mayor|Municipal\s+Mayor|Municipal\s+Administrator|Human\s+Resource\s+Management\s+Office|Office\s+of\s+the\s+[A-Za-z\s]{3,40})/i
  );
  const issuingAuthority = issuingMatch ? issuingMatch[1].trim() : null;

  // 4. Department
  const matchedDept = matchDepartmentName(text, departments);

  // 5. Effective period
  const effectiveRange = extractEffectiveDateRange(text);

  // 6. Designated OIC name (cues: "TO: NAME", "designate NAME as Officer-in-Charge", "NAME is hereby designated")
  let rawOicName = null;
  const oicPatterns = [
    /(?:^|\n)\s*TO\s*[:\-]\s*(?:MR\.?|MS\.?|MRS\.?|ENGR\.?|ATTY\.?|DR\.?)?\s*([A-Z][A-Za-z.\s]{3,55})(?:\n|,|\s+[-–])/m,
    /\b(?:hereby\s+designated|designate|appoint)\s+(?:MR\.?|MS\.?|MRS\.?|ENGR\.?|ATTY\.?|DR\.?)?\s*([A-Z][A-Za-z.\s]{3,55}?)\s+(?:as|to\s+act\s+as)\s+(?:Officer[\s-]+in[\s-]+Charge|OIC|Acting)/i,
  ];
  for (const re of oicPatterns) {
    const m = text.match(re);
    if (m && m[1]) {
      rawOicName = m[1].trim().replace(/[.,;]+$/, '');
      break;
    }
  }
  const alternateMatch = matchEmployeeIdentity(rawOicName, employees, matchedDept?.name);

  // 7. Primary officer name (cues: "in place of NAME", "absence of NAME", "vice NAME")
  let rawPrimaryName = null;
  const primaryMatchRe = text.match(
    /\b(?:in\s+place\s+of|during\s+the\s+(?:absence|leave|official\s+travel)\s+of|vice)\s+(?:MR\.?|MS\.?|MRS\.?|ENGR\.?|ATTY\.?|DR\.?)?\s*([A-Z][A-Za-z.\s]{3,55}?)(?:\.|,|\n|\s+(?:effective|from|who|for))/i
  );
  if (primaryMatchRe && primaryMatchRe[1]) {
    rawPrimaryName = primaryMatchRe[1].trim().replace(/[.,;]+$/, '');
  }
  const primaryMatch = matchEmployeeIdentity(rawPrimaryName, employees, matchedDept?.name);

  // 8. Acting title
  const actingTitleMatch = text.match(
    /\b((?:Officer[\s-]+in[\s-]+Charge|OIC|Acting\s+[A-Za-z]+)(?:\s*,\s*|\s+of\s+the\s+|\s+of\s+)[A-Za-z0-9\s&,-]{3,70})/i
  );
  const actingTitle = actingTitleMatch
    ? actingTitleMatch[1].trim().replace(/[.;,]+$/, '')
    : null;

  // 9. Authorized duties & restrictions
  const duties = [];
  if (/\bsign\b/i.test(text)) duties.push('sign');
  if (/\bapprov(?:e|al)\b/i.test(text)) duties.push('approve');
  if (/\bforward|rout(?:e|ing)\b/i.test(text)) duties.push('forward');
  const restrictionMatch = text.match(/\b(except[^.\n]{5,120}|excluding[^.\n]{5,120}|subject\s+to[^.\n]{5,120})/i);
  const restrictions = restrictionMatch ? restrictionMatch[1].trim() : null;

  const fields = {
    memo_number: {
      value: memoNumber,
      status: memoNumber ? 'detected' : 'missing',
    },
    memo_date: {
      value: memoDate,
      status: memoDate ? 'detected' : 'missing',
    },
    issuing_authority: {
      value: issuingAuthority,
      status: issuingAuthority ? 'detected' : 'missing',
    },
    department: {
      value: matchedDept?.name || null,
      department_id: matchedDept?.id || null,
      status: matchedDept ? 'detected' : 'missing',
    },
    acting_title: {
      value: actingTitle,
      status: actingTitle ? 'detected' : 'missing',
    },
    effective_start_date: {
      value: effectiveRange?.start || null,
      status: effectiveRange?.start ? 'detected' : 'missing',
    },
    effective_end_date: {
      value: effectiveRange?.end || null,
      status: effectiveRange?.end ? 'detected' : 'missing',
    },
    alternate_employee: {
      extracted_name: rawOicName,
      user_id: alternateMatch.matched_user_id,
      matched_name: alternateMatch.matched_name,
      status: alternateMatch.status,
      candidates: alternateMatch.candidates,
    },
    primary_employee: {
      extracted_name: rawPrimaryName,
      user_id: primaryMatch.matched_user_id,
      matched_name: primaryMatch.matched_name,
      status: primaryMatch.status,
      candidates: primaryMatch.candidates,
    },
    authorized_duties: {
      value: duties,
      status: duties.length ? 'detected' : 'missing',
    },
    restrictions: {
      value: restrictions,
      status: restrictions ? 'detected' : 'missing',
    },
  };

  const findings = [...qualityAssessment.findings];
  if (alternateMatch.status === 'ambiguous') {
    findings.push({
      code: 'AMBIGUOUS_ALTERNATE_EMPLOYEE',
      severity: 'warning',
      message: `Multiple employees matched "${rawOicName}". Explicitly select the correct alternate signatory.`,
    });
  }
  if (primaryMatch.status === 'ambiguous') {
    findings.push({
      code: 'AMBIGUOUS_PRIMARY_EMPLOYEE',
      severity: 'warning',
      message: `Multiple employees matched "${rawPrimaryName}". Explicitly select the correct primary signatory.`,
    });
  }

  let extractionStatus = qualityAssessment.quality;
  if (
    extractionStatus === 'content_detected' &&
    (!memoNumber || !effectiveRange || alternateMatch.status === 'ambiguous')
  ) {
    extractionStatus = 'review_required';
  }

  return {
    extraction_status: extractionStatus,
    word_count: qualityAssessment.word_count,
    extracted_fields: fields,
    validation_findings: findings,
  };
}

/**
 * Compares user-submitted OIC designation values against extracted memo values
 * to surface mismatches and record auditable manual corrections.
 */
function compareSubmittedWithExtracted(submitted = {}, extractedFields = {}) {
  const mismatches = [];
  const manualCorrections = {};

  const checkStr = (fieldKey, label, submittedVal, extractedVal) => {
    const sub = String(submittedVal || '').trim();
    const ext = String(extractedVal || '').trim();
    if (!ext || !sub) return;
    if (sub.toLowerCase() !== ext.toLowerCase()) {
      mismatches.push({
        code: `MISMATCH_${fieldKey.toUpperCase()}`,
        field: fieldKey,
        severity: 'warning',
        message: `${label} ("${sub}") differs from memorandum text ("${ext}").`,
        extracted: ext,
        submitted: sub,
      });
      manualCorrections[fieldKey] = { extracted: ext, submitted: sub };
    }
  };

  checkStr('memo_number', 'Memo number', submitted.memo_number, extractedFields.memo_number?.value);
  checkStr('memo_date', 'Memo date', submitted.memo_date, extractedFields.memo_date?.value);
  checkStr(
    'effective_start_at',
    'Effective start date',
    String(submitted.effective_start_at || '').split('T')[0],
    extractedFields.effective_start_date?.value
  );
  checkStr(
    'effective_end_at',
    'Effective end date',
    String(submitted.effective_end_at || '').split('T')[0],
    extractedFields.effective_end_date?.value
  );

  if (
    extractedFields.alternate_employee?.user_id &&
    submitted.alternate_user_id &&
    String(extractedFields.alternate_employee.user_id) !== String(submitted.alternate_user_id)
  ) {
    mismatches.push({
      code: 'MISMATCH_ALTERNATE_EMPLOYEE',
      field: 'alternate_user_id',
      severity: 'warning',
      message: `Selected alternate signatory differs from detected employee (${extractedFields.alternate_employee.matched_name}).`,
      extracted: extractedFields.alternate_employee.matched_name,
      submitted: submitted.alternate_user_id,
    });
    manualCorrections.alternate_user_id = {
      extracted: extractedFields.alternate_employee.user_id,
      submitted: submitted.alternate_user_id,
    };
  }

  if (
    extractedFields.primary_employee?.user_id &&
    submitted.primary_user_id &&
    String(extractedFields.primary_employee.user_id) !== String(submitted.primary_user_id)
  ) {
    mismatches.push({
      code: 'MISMATCH_PRIMARY_EMPLOYEE',
      field: 'primary_user_id',
      severity: 'warning',
      message: `Selected primary signatory differs from detected employee (${extractedFields.primary_employee.matched_name}).`,
      extracted: extractedFields.primary_employee.matched_name,
      submitted: submitted.primary_user_id,
    });
    manualCorrections.primary_user_id = {
      extracted: extractedFields.primary_employee.user_id,
      submitted: submitted.primary_user_id,
    };
  }

  return { mismatches, manualCorrections };
}

module.exports = {
  extractPlainTextFromQuillPages,
  normalizeMemoText,
  parseSingleDate,
  extractEffectiveDateRange,
  matchEmployeeIdentity,
  matchDepartmentName,
  assessDocumentContentQuality,
  extractOicMemoFields,
  compareSubmittedWithExtracted,
};
