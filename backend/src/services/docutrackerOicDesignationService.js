'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const {
  MANAGE_OIC_DESIGNATIONS_ACTION,
  VERIFY_OIC_DESIGNATIONS_ACTION,
} = require('./docutrackerSystemAccessActions');
const { writeGovernanceAudit } = require('./docutrackerGovernanceAudit');
const { sameEntityId } = require('../utils/sameEntityId');
const { digest } = require('./signatureSecurity');

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const ALLOWED_OIC_ACTIONS = Object.freeze([
  'sign_in_app',
  'sign_physical',
  'approve',
  'forward',
  'return',
  'reject',
]);
const ALLOWED_OIC_ACTION_SET = new Set(ALLOWED_OIC_ACTIONS);

const PRIMARY_AUTHORITY_MODES = new Set(['co_sign_allowed', 'suspend_primary']);
const MEMO_SOURCES = new Set(['uploaded_file', 'docutracker_document']);
const AUTHENTICITY_SOURCES = new Set([
  'approved_docutracker_record',
  'physical_original_inspected',
  'issuing_office_confirmed',
  'official_logbook_registry',
]);
const BLOCKED_EXTRACTION_STATUSES = new Set([
  'invalid_blank',
  'invalid_unrelated',
  'unreadable',
  'failed',
]);
const MAX_MEMO_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MEMO_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg']);
const DEFAULT_MAX_DESIGNATION_DAYS = Number(process.env.DOCUTRACKER_OIC_MAX_DAYS || 90);
const DEFAULT_TIMEZONE = 'Asia/Manila';

function serviceError(code, message, status) {
  const err = new Error(message);
  err.code = code;
  if (status) err.status = status;
  return err;
}

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

/**
 * Deterministic signing-authorization binding payload for DocuTracker signing
 * operations (in-app and physical, primary and delegated OIC).
 * Passed as `documentBinding` to `requireSigningAuthorization` without
 * modifying external `signatureAuthorization.js` or `signatureIntegrity.js`.
 */
function buildDocuTrackerSigningBinding({
  documentId,
  contentDigest = null,
  workflowVersion = null,
  stepOccurrenceId = null,
  fieldId = null,
  enrollmentId = null,
  enrollmentVersionNo = null,
  oicDesignationId = null,
  oicDesignationVersion = null,
  intendedAction = 'sign',
} = {}) {
  return digest({
    domain: 'docutracker_signing_v1',
    document_id: documentId ? String(documentId) : null,
    content_digest: contentDigest || null,
    workflow_version: workflowVersion == null ? null : Number(workflowVersion),
    step_occurrence_id: stepOccurrenceId ? String(stepOccurrenceId) : null,
    field_id: fieldId ? String(fieldId) : null,
    enrollment_id: enrollmentId ? String(enrollmentId) : null,
    enrollment_version_no:
      enrollmentVersionNo == null ? null : Number(enrollmentVersionNo),
    oic_designation_id: oicDesignationId ? String(oicDesignationId) : null,
    oic_designation_version:
      oicDesignationVersion == null ? null : Number(oicDesignationVersion),
    intended_action: String(intendedAction || 'sign'),
  });
}

/**
 * Checks whether Migration 44 tables exist on the active database connection.
 */
async function hasOicDesignationSchema(db) {
  try {
    const res = await db.query(
      `SELECT to_regclass('public.docutracker_oic_designations') IS NOT NULL AS ready`
    );
    return res.rows?.[0]?.ready === true;
  } catch (_) {
    return false;
  }
}

/**
 * Checks whether Migration 45 step-scope columns exist on
 * `docutracker_oic_designation_scopes`.
 */
async function hasOicStepScopeSchema(db) {
  try {
    const res = await db.query(
      `SELECT COUNT(*)::int AS cnt
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'docutracker_oic_designation_scopes'
         AND column_name IN ('scope_type', 'workflow_version', 'workflow_step_id')`
    );
    return Number(res.rows?.[0]?.cnt || 0) === 3;
  } catch (_) {
    return false;
  }
}

const WORKFLOW_STEP_ROLE_PREFIX = 'workflow_step:';

function workflowStepRoleKey(stepId) {
  return `${WORKFLOW_STEP_ROLE_PREFIX}${String(stepId || '').trim().toLowerCase()}`;
}

function extractWorkflowStepIdFromRole(signatoryRole) {
  const raw = String(signatoryRole || '').trim();
  if (!raw.toLowerCase().startsWith(WORKFLOW_STEP_ROLE_PREFIX)) return null;
  const candidate = raw.slice(WORKFLOW_STEP_ROLE_PREFIX.length).trim();
  return isUuid(candidate) ? candidate : null;
}

async function assertActiveUser(db, userId, label = 'Employee') {
  if (!isUuid(userId)) {
    throw serviceError('VALIDATION', `${label} ID must be a valid UUID.`, 400);
  }
  const res = await db.query(
    `SELECT u.id, u.full_name, u.role,
            COALESCE(u.is_active, true) AS is_active,
            COALESCE(u.employment_status, 'active') AS employment_status
     FROM users u
     WHERE u.id = $1::uuid
     LIMIT 1`,
    [userId]
  );
  const row = res.rows?.[0];
  if (!row) {
    throw serviceError('NOT_FOUND', `${label} account was not found.`, 404);
  }
  if (
    row.is_active !== true ||
    String(row.employment_status || 'active').toLowerCase() !== 'active'
  ) {
    throw serviceError('FORBIDDEN', `${label} account must be active.`, 403);
  }
  return row;
}

async function hasOicPermission(db, user, action) {
  if (!user?.id || !isUuid(user.id)) return false;
  try {
    await assertActiveUser(db, user.id, 'User');
  } catch (_) {
    return false;
  }
  const workflow = require('./docutrackerWorkflowService');
  const rows = await workflow.fetchPermissionRows(db, {
    role: user.role,
    userId: user.id,
    documentType: '*',
    action,
  });
  const decision = workflow.resolvePermissionDecisionFromRows(rows, {
    userId: user.id,
    roleIds: workflow.getRoleVariants(user.role),
    documentType: '*',
  });
  return decision === true;
}

async function canManageOicDesignations(db, user) {
  return hasOicPermission(db, user, MANAGE_OIC_DESIGNATIONS_ACTION);
}

async function canVerifyOicDesignations(db, user) {
  return hasOicPermission(db, user, VERIFY_OIC_DESIGNATIONS_ACTION);
}

/**
 * Parses start/end inputs into UTC Date objects representing half-open
 * interval [effective_start_at, effective_end_at) in Asia/Manila (+08:00).
 * Date-only end inputs (YYYY-MM-DD) are inclusive of the entire Manila day
 * (converted to next-day 00:00:00+08:00).
 */
function parseEffectiveWindow(rawStart, rawEnd) {
  const s = String(rawStart || '').trim();
  const e = String(rawEnd || '').trim();
  if (!s || !e) {
    throw serviceError(
      'VALIDATION',
      'Effective start and end date/time are required.',
      400
    );
  }
  const startDate = DATE_ONLY_RE.test(s)
    ? new Date(`${s}T00:00:00+08:00`)
    : new Date(s);
  let endDate;
  if (DATE_ONLY_RE.test(e)) {
    const base = new Date(`${e}T00:00:00+08:00`);
    endDate = new Date(base.getTime() + 24 * 60 * 60 * 1000);
  } else {
    endDate = new Date(e);
  }
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw serviceError(
      'VALIDATION',
      'Effective start and end must be valid ISO dates or timestamps.',
      400
    );
  }
  if (endDate <= startDate) {
    throw serviceError(
      'VALIDATION',
      'Effective end must be after effective start.',
      400
    );
  }
  const maxDays =
    Number.isFinite(DEFAULT_MAX_DESIGNATION_DAYS) && DEFAULT_MAX_DESIGNATION_DAYS > 0
      ? DEFAULT_MAX_DESIGNATION_DAYS
      : 90;
  const maxMs = maxDays * 24 * 60 * 60 * 1000;
  if (endDate.getTime() - startDate.getTime() > maxMs) {
    throw serviceError(
      'VALIDATION',
      `Single OIC designation cannot exceed ${maxDays} days. Submit a verified extension if additional time is needed.`,
      400
    );
  }
  return { startDate, endDate };
}

function computeEffectiveStatus(row, now = new Date()) {
  const status = String(row?.status || 'draft').toLowerCase();
  if (status !== 'approved') return status;
  const start = new Date(row.effective_start_at);
  const end = new Date(row.effective_end_at);
  if (now < start) return 'scheduled';
  if (now >= end) return 'expired';
  return 'active';
}

function validateMemoFileBuffer(filePath, mimeType) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw serviceError('VALIDATION', 'Supporting OIC memorandum file is required.', 400);
  }
  const stat = fs.statSync(filePath);
  if (stat.size <= 0 || stat.size > MAX_MEMO_FILE_BYTES) {
    throw serviceError(
      'VALIDATION',
      'Supporting OIC memorandum file must be between 1 byte and 10 MB.',
      400
    );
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

  let verifiedMime = mimeType;
  if (isPdf) verifiedMime = 'application/pdf';
  else if (isPng) verifiedMime = 'image/png';
  else if (isJpeg) verifiedMime = 'image/jpeg';
  else {
    throw serviceError(
      'VALIDATION',
      'Supporting OIC memorandum must be a valid PDF, PNG, or JPEG file.',
      400
    );
  }
  if (!ALLOWED_MEMO_MIMES.has(verifiedMime)) {
    throw serviceError('VALIDATION', 'Unsupported memorandum file type.', 400);
  }
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return {
    sizeBytes: stat.size,
    mimeType: verifiedMime,
    sha256,
  };
}

function parseStringArrayField(raw) {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((v) => String(v || '').trim()).filter(Boolean);
        }
      } catch (_) {
        // fall through to comma split
      }
    }
    return trimmed
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeScopeInputs({ documentTypes, signatoryRoles }) {
  const docTypes = [...new Set(parseStringArrayField(documentTypes))];
  if (!docTypes.length) {
    throw serviceError(
      'VALIDATION',
      'At least one authorized document type must be selected.',
      400
    );
  }
  for (const dt of docTypes) {
    if (dt === '*' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(dt)) {
      throw serviceError(
        'VALIDATION',
        `Invalid document type '${dt}'. Wildcard '*' is not allowed for OIC designations.`,
        400
      );
    }
  }
  const roles = [...new Set(parseStringArrayField(signatoryRoles))];
  const effectiveRoles = roles.length ? roles : ['*'];
  const scopes = [];
  for (const dt of docTypes) {
    for (const role of effectiveRoles) {
      scopes.push({ document_type: dt, signatory_role: role });
    }
  }
  return { docTypes, signatoryRoles: effectiveRoles, scopes };
}

function normalizeAllowedActions(rawActions) {
  const actions = [
    ...new Set(parseStringArrayField(rawActions).map((a) => a.toLowerCase())),
  ];
  if (!actions.length) {
    throw serviceError(
      'VALIDATION',
      'Select at least one explicit authorized action.',
      400
    );
  }
  for (const a of actions) {
    if (!ALLOWED_OIC_ACTION_SET.has(a)) {
      throw serviceError(
        'VALIDATION',
        `Unsupported OIC action '${a}'. Allowed: ${ALLOWED_OIC_ACTIONS.join(', ')}.`,
        400
      );
    }
  }
  return actions;
}

async function appendOicEvent(
  client,
  { designationId, eventType, actorId, remarks = null, metadata = {} }
) {
  await client.query(
    `INSERT INTO docutracker_oic_designation_events
       (designation_id, event_type, actor_id, remarks, metadata)
     VALUES ($1::uuid, $2, $3::uuid, $4, $5::jsonb)`,
    [designationId, eventType, actorId, remarks, JSON.stringify(metadata || {})]
  );
}

async function notifyDesignationUpdate(client, { userId, designationId, outcome }) {
  if (!isUuid(userId)) return;
  await client.query(
    `INSERT INTO docutracker_notifications (document_id, user_id, type, event_key, title, body)
     VALUES (NULL, $1::uuid, 'oic_designation', $2, 'OIC designation update', 'Review your OIC designation status.')
     ON CONFLICT (user_id, type, event_key)
     WHERE document_id IS NULL AND event_key IS NOT NULL
     DO NOTHING`,
    [userId, `oic:${designationId}:${outcome}`],
  );
}

async function canReadDesignationMemo(db, user, designation, canVerify = false) {
  if (designation.memo_source !== 'docutracker_document') return true;
  const workflow = require('./docutrackerWorkflowService');
  const { isProtectedDocument } = require('./docutrackerConfidentiality');
  const result = await db.query(
    'SELECT * FROM docutracker_documents WHERE id = $1 AND deleted_at IS NULL',
    [designation.memo_document_id],
  );
  const document = result.rows[0];
  if (!document) return false;
  if (!isProtectedDocument(document)) return true;
  const rows = await workflow.fetchPermissionRows(db, {
    userId: user.id, role: user.role, documentType: document.document_type, action: 'view',
  });
  const employeeView = workflow.resolveUserSpecificPermissionFromRows(rows, {
    userId: user.id, documentType: document.document_type,
  });
  if (employeeView === false) return false;
  if (await workflow.canUserPerformDocumentAction(db, { user, document, action: 'view' })) return true;
  return canVerify && designation.status === 'pending_verification' &&
    ![designation.submitted_by, designation.primary_user_id, designation.alternate_user_id]
      .some((id) => sameEntityId(user.id, id));
}

async function hydrateDesignations(db, rows, actorUser = null, canVerify = false) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const stepScopeSchema = await hasOicStepScopeSchema(db);
  const scopesRes = await db.query(
    stepScopeSchema
      ? `SELECT designation_id, document_type, signatory_role,
                scope_type, workflow_version, workflow_step_id,
                step_order_snapshot, step_label_snapshot
         FROM docutracker_oic_designation_scopes
         WHERE designation_id = ANY($1::uuid[])
         ORDER BY document_type, workflow_version NULLS LAST, step_order_snapshot NULLS LAST, signatory_role`
      : `SELECT designation_id, document_type, signatory_role
         FROM docutracker_oic_designation_scopes
         WHERE designation_id = ANY($1::uuid[])
         ORDER BY document_type, signatory_role`,
    [ids]
  );
  const scopesById = new Map();
  for (const s of scopesRes.rows || []) {
    const list = scopesById.get(s.designation_id) || [];
    const parsedStepId =
      s.workflow_step_id || extractWorkflowStepIdFromRole(s.signatory_role);
    const scopeType =
      s.scope_type || (parsedStepId ? 'workflow_step' : 'signatory_role');
    list.push({
      document_type: s.document_type,
      signatory_role: s.signatory_role,
      scope_type: scopeType,
      workflow_version:
        s.workflow_version != null ? Number(s.workflow_version) : null,
      workflow_step_id: parsedStepId || null,
      step_order_snapshot:
        s.step_order_snapshot != null ? Number(s.step_order_snapshot) : null,
      step_label_snapshot: s.step_label_snapshot || null,
    });
    scopesById.set(s.designation_id, list);
  }
  const now = new Date();
  return Promise.all(rows.map(async (r) => {
    const scopes = scopesById.get(r.id) || [];
    const effectiveStatus = computeEffectiveStatus(r, now);
    const actorId = actorUser?.id || null;
    const isSelfInvolved =
      actorId != null &&
      (sameEntityId(actorId, r.submitted_by) ||
        sameEntityId(actorId, r.primary_user_id) ||
        sameEntityId(actorId, r.alternate_user_id));
    const showMemo = actorUser && await canReadDesignationMemo(db, actorUser, r, canVerify);
    return {
      id: r.id,
      designation_group_id: r.designation_group_id,
      version_no: Number(r.version_no || 1),
      supersedes_designation_id: r.supersedes_designation_id || null,
      primary_user_id: r.primary_user_id,
      primary_user_name: r.primary_user_name || null,
      alternate_user_id: r.alternate_user_id,
      alternate_user_name: r.alternate_user_name || null,
      department_id: r.department_id || null,
      department_name: r.department_name || null,
      acting_title: r.acting_title,
      reason: showMemo ? r.reason : null,
      effective_start_at: r.effective_start_at,
      effective_end_at: r.effective_end_at,
      effective_timezone: r.effective_timezone || DEFAULT_TIMEZONE,
      primary_authority_mode: r.primary_authority_mode,
      allowed_actions: Array.isArray(r.allowed_actions) ? r.allowed_actions : [],
      scopes,
      document_types: [...new Set(scopes.map((s) => s.document_type))],
      signatory_roles: [...new Set(scopes.map((s) => s.signatory_role))],
      memo_source: r.memo_source,
      memo_number: showMemo ? r.memo_number : null,
      memo_date: showMemo ? r.memo_date : null,
      memo_document_id: showMemo ? r.memo_document_id || null : null,
      memo_title_snapshot: showMemo ? r.memo_title_snapshot || null : null,
      memo_file_name: showMemo ? r.memo_file_name || null : null,
      memo_file_mime_type: showMemo ? r.memo_file_mime_type || null : null,
      memo_file_size_bytes:
        !showMemo || r.memo_file_size_bytes == null ? null : Number(r.memo_file_size_bytes),
      memo_file_sha256: showMemo ? r.memo_file_sha256 || null : null,
      memo_extraction_id: showMemo ? r.memo_extraction_id || null : null,
      authenticity_verification_source: r.authenticity_verification_source || null,
      extraction_status: r.extraction_status || null,
      extracted_fields: showMemo ? r.extracted_fields || null : null,
      validation_findings: showMemo && Array.isArray(r.validation_findings)
        ? r.validation_findings
        : [],
      manual_corrections: showMemo ? r.manual_corrections || {} : {},
      status: r.status,
      effective_status: effectiveStatus,
      submitted_by: r.submitted_by,
      submitted_by_name: r.submitted_by_name || null,
      submitted_at: r.submitted_at || null,
      verified_by: r.verified_by || null,
      verified_by_name: r.verified_by_name || null,
      verified_at: r.verified_at || null,
      verification_remarks: showMemo ? r.verification_remarks || null : null,
      rejected_by: r.rejected_by || null,
      rejected_at: r.rejected_at || null,
      rejection_reason: showMemo ? r.rejection_reason || null : null,
      revoked_by: r.revoked_by || null,
      revoked_at: r.revoked_at || null,
      revocation_reason: showMemo ? r.revocation_reason || null : null,
      created_at: r.created_at,
      updated_at: r.updated_at,
      can_verify_this:
        canVerify === true &&
        r.status === 'pending_verification' &&
        !isSelfInvolved,
      can_revoke_this:
        canVerify === true &&
        r.status === 'approved' &&
        (effectiveStatus === 'active' || effectiveStatus === 'scheduled'),
    };
  }));
}

const DESIGNATION_SELECT_SQL = `
  SELECT d.*,
         pu.full_name AS primary_user_name,
         au.full_name AS alternate_user_name,
         su.full_name AS submitted_by_name,
         vu.full_name AS verified_by_name,
         dep.name AS department_name,
         ex.extraction_status,
         ex.extracted_fields,
         ex.validation_findings,
         ex.manual_corrections
  FROM docutracker_oic_designations d
  LEFT JOIN users pu ON pu.id = d.primary_user_id
  LEFT JOIN users au ON au.id = d.alternate_user_id
  LEFT JOIN users su ON su.id = d.submitted_by
  LEFT JOIN users vu ON vu.id = d.verified_by
  LEFT JOIN departments dep ON dep.id = d.department_id
  LEFT JOIN docutracker_oic_memo_extractions ex ON ex.id = d.memo_extraction_id
`;

async function getMyOicState(db, user) {
  const schemaReady = await hasOicDesignationSchema(db);
  if (!schemaReady) {
    return {
      schema_ready: false,
      can_manage: false,
      can_verify: false,
      as_alternate: [],
      as_primary: [],
    };
  }
  const [canManage, canVerify, rowsRes] = await Promise.all([
    canManageOicDesignations(db, user),
    canVerifyOicDesignations(db, user),
    db.query(
      `${DESIGNATION_SELECT_SQL}
       WHERE (d.alternate_user_id = $1::uuid OR d.primary_user_id = $1::uuid)
         AND d.status IN ('approved', 'pending_verification', 'revoked')
       ORDER BY d.effective_start_at DESC, d.created_at DESC
       LIMIT 30`,
      [user.id]
    ),
  ]);
  const hydrated = await hydrateDesignations(db, rowsRes.rows || [], user, canVerify);
  return {
    schema_ready: true,
    can_manage: canManage,
    can_verify: canVerify,
    as_alternate: hydrated.filter((x) => sameEntityId(x.alternate_user_id, user.id)),
    as_primary: hydrated.filter((x) => sameEntityId(x.primary_user_id, user.id)),
  };
}

async function listOicDesignations(db, user, filters = {}) {
  if (!(await hasOicDesignationSchema(db))) {
    throw serviceError(
      'UNAVAILABLE',
      'OIC designation schema (Migration 44) is not activated yet.',
      503
    );
  }
  const [canManage, canVerify] = await Promise.all([
    canManageOicDesignations(db, user),
    canVerifyOicDesignations(db, user),
  ]);
  if (!canManage && !canVerify) {
    throw serviceError(
      'FORBIDDEN',
      'You are not authorized to view the OIC designation registry.',
      403
    );
  }

  const where = [];
  const params = [];
  const statusFilter = String(filters.status || '').trim().toLowerCase();
  if (statusFilter && statusFilter !== 'all') {
    if (statusFilter === 'active') {
      where.push(`d.status = 'approved' AND d.effective_start_at <= now() AND d.effective_end_at > now()`);
    } else if (statusFilter === 'scheduled') {
      where.push(`d.status = 'approved' AND d.effective_start_at > now()`);
    } else if (statusFilter === 'expired') {
      where.push(`d.status = 'approved' AND d.effective_end_at <= now()`);
    } else {
      params.push(statusFilter);
      where.push(`d.status = $${params.length}`);
    }
  }
  const q = String(filters.q || '').trim().toLowerCase();
  const limit = Math.min(Math.max(Number(filters.limit || 50), 1), 100);
  const sql = `${DESIGNATION_SELECT_SQL}
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY d.created_at DESC, d.id DESC`;
  const res = await db.query(sql, params);
  const items = await hydrateDesignations(db, res.rows || [], user, canVerify);
  const filtered = items.filter((row) => !q || [row.primary_user_name, row.alternate_user_name, row.memo_number, row.acting_title]
    .some((value) => String(value || '').toLowerCase().includes(q)));
  return { items: filtered.slice(0, limit), can_manage: canManage, can_verify: canVerify };
}

async function listEligibleMemoranda(db, user, q = '') {
  if (!(await canManageOicDesignations(db, user))) {
    throw serviceError(
      'FORBIDDEN',
      'You are not authorized to manage OIC designations.',
      403
    );
  }
  const workflow = require('./docutrackerWorkflowService');
  const params = [];
  const where = [`d.status = 'approved'`, `d.document_type = 'memo'`];
  const search = String(q || '').trim();
  if (search) {
    params.push(`%${search}%`);
    where.push(
      `(d.title ILIKE $${params.length} OR COALESCE(d.document_number, '') ILIKE $${params.length} OR COALESCE(d.official_document_number, '') ILIKE $${params.length})`
    );
  }
  const res = await db.query(
    `SELECT d.*
     FROM docutracker_documents d
     WHERE ${where.join(' AND ')}
     ORDER BY d.updated_at DESC, d.id DESC`,
    params
  );
  const visible = [];
  for (const row of res.rows || []) {
    const allowed = await workflow.canUserPerformDocumentAction(db, {
      user,
      document: row,
      action: 'view',
    });
    if (allowed) {
      visible.push({
        id: row.id,
        title: row.title,
        document_number: row.document_number || null,
        official_document_number: row.official_document_number || null,
        created_at: row.created_at,
        updated_at: row.updated_at,
      });
      if (visible.length === 40) break;
    }
  }
  return visible;
}

async function createOicDesignation(pool, user, input = {}, uploadedFile = null) {
  const cleanupUploadedFile = () => {
    if (uploadedFile?.path) {
      try {
        if (fs.existsSync(uploadedFile.path)) fs.unlinkSync(uploadedFile.path);
      } catch (_) {}
    }
  };

  try {
    if (!(await hasOicDesignationSchema(pool))) {
      throw serviceError(
        'UNAVAILABLE',
        'OIC designation schema (Migration 44) is not activated yet.',
        503
      );
    }
    if (!(await canManageOicDesignations(pool, user))) {
      throw serviceError(
        'FORBIDDEN',
        'You are not authorized to create OIC designations.',
        403
      );
    }

    const primaryUserId = String(input.primary_user_id || '').trim();
    const alternateUserId = String(input.alternate_user_id || '').trim();
    if (!isUuid(primaryUserId) || !isUuid(alternateUserId)) {
      throw serviceError(
        'VALIDATION',
        'Valid primary and alternate employee accounts are required.',
        400
      );
    }
    if (sameEntityId(primaryUserId, alternateUserId)) {
      throw serviceError(
        'VALIDATION',
        'Primary signatory and alternate signatory must be different employees.',
        400
      );
    }

    // Prevent delegation chains: an active OIC cannot designate another OIC on behalf of their primary
    const actingTitle = String(input.acting_title || '').trim();
    if (actingTitle.length < 3 || actingTitle.length > 160) {
      throw serviceError(
        'VALIDATION',
        'Acting title must be between 3 and 160 characters (e.g., "Officer-in-Charge, Accounting Office").',
        400
      );
    }
    const reason = String(input.reason || '').trim();
    if (reason.length < 3 || reason.length > 1000) {
      throw serviceError(
        'VALIDATION',
        'Reason for designation must be between 3 and 1000 characters.',
        400
      );
    }
    const memoNumber = String(input.memo_number || '').trim();
    if (memoNumber.length < 2 || memoNumber.length > 120) {
      throw serviceError('VALIDATION', 'OIC memorandum number is required.', 400);
    }
    const memoDateStr = String(input.memo_date || '').trim();
    if (!DATE_ONLY_RE.test(memoDateStr)) {
      throw serviceError('VALIDATION', 'OIC memorandum date (YYYY-MM-DD) is required.', 400);
    }

    const primaryAuthorityMode = String(
      input.primary_authority_mode || 'co_sign_allowed'
    )
      .trim()
      .toLowerCase();
    if (!PRIMARY_AUTHORITY_MODES.has(primaryAuthorityMode)) {
      throw serviceError(
        'VALIDATION',
        "primary_authority_mode must be 'co_sign_allowed' or 'suspend_primary'.",
        400
      );
    }

    const { startDate, endDate } = parseEffectiveWindow(
      input.effective_start_at,
      input.effective_end_at
    );
    const allowedActions = normalizeAllowedActions(input.allowed_actions);
    const requestedStepIds = [
      ...new Set(parseStringArrayField(input.workflow_step_ids || input.workflowStepIds)),
    ];
    for (const sid of requestedStepIds) {
      if (!isUuid(sid)) {
        throw serviceError(
          'VALIDATION',
          `Invalid workflow_step_id '${sid}'. Select an actual published workflow step.`,
          400
        );
      }
    }
    let scopes = [];
    if (!requestedStepIds.length) {
      const legacyScopes = normalizeScopeInputs({
        documentTypes: input.document_types,
        signatoryRoles: input.signatory_roles,
      });
      scopes = legacyScopes.scopes.map((s) => ({
        scope_type: 'signatory_role',
        document_type: s.document_type,
        signatory_role: s.signatory_role,
        workflow_version: null,
        workflow_step_id: null,
        step_order_snapshot: null,
        step_label_snapshot: null,
      }));
    }

    const memoSource = String(
      input.memo_source || (uploadedFile ? 'uploaded_file' : 'docutracker_document')
    )
      .trim()
      .toLowerCase();
    if (!MEMO_SOURCES.has(memoSource)) {
      throw serviceError(
        'VALIDATION',
        "memo_source must be 'uploaded_file' or 'docutracker_document'.",
        400
      );
    }

    let memoDocId = null;
    let memoTitleSnapshot = null;
    let memoFilePath = null;
    let memoFileName = null;
    let memoFileMime = null;
    let memoFileSize = null;
    let memoFileSha256 = null;
    const memoExtractionId = isUuid(input.memo_extraction_id)
      ? input.memo_extraction_id.trim()
      : null;

    if (memoSource === 'uploaded_file' && uploadedFile?.path) {
      const checked = validateMemoFileBuffer(uploadedFile.path, uploadedFile.mimetype);
      memoFilePath = uploadedFile.path;
      memoFileName = String(uploadedFile.originalname || 'oic_memorandum.pdf').slice(0, 255);
      memoFileMime = checked.mimeType;
      memoFileSize = checked.sizeBytes;
      memoFileSha256 = checked.sha256;
    } else if (memoSource === 'uploaded_file' && !memoExtractionId) {
      throw serviceError(
        'VALIDATION',
        'A supporting OIC memorandum file (PDF, PNG, or JPEG) must be uploaded.',
        400
      );
    } else if (memoSource === 'docutracker_document') {
      memoDocId = String(input.memo_document_id || '').trim();
      if (!isUuid(memoDocId)) {
        throw serviceError(
          'VALIDATION',
          'Select an existing approved OIC memorandum document.',
          400
        );
      }
    }

    const submitNow = input.submit_for_verification !== false && input.submit_for_verification !== 'false';
    const initialStatus = submitNow ? 'pending_verification' : 'draft';
    const departmentId = isUuid(input.department_id) ? input.department_id.trim() : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await assertActiveUser(client, primaryUserId, 'Primary signatory');
      await assertActiveUser(client, alternateUserId, 'Alternate signatory');

      // Prevent self-delegation and OIC sub-delegation chains
      if (sameEntityId(user.id, primaryUserId)) {
        throw serviceError(
          'FORBIDDEN',
          'You cannot create an OIC designation delegating your own signing authority.',
          403
        );
      }
      const activeSubDelegation = await client.query(
        `SELECT id FROM docutracker_oic_designations
         WHERE alternate_user_id = $1::uuid
           AND primary_user_id = $2::uuid
           AND status = 'approved'
           AND effective_start_at <= now()
           AND effective_end_at > now()
         LIMIT 1`,
        [user.id, primaryUserId]
      );
      if (activeSubDelegation.rowCount > 0) {
        throw serviceError(
          'FORBIDDEN',
          'An Officer-in-Charge cannot sub-delegate the primary signatory\'s authority to another employee.',
          403
        );
      }

      if (requestedStepIds.length) {
        scopes = await validateAndBuildWorkflowStepScopes(client, {
          workflowStepIds: requestedStepIds,
          primaryUserId,
          alternateUserId,
          allowedActions,
        });
      }

      let extractionRow = null;
      if (memoExtractionId) {
        const exRes = await client.query(
          `SELECT * FROM docutracker_oic_memo_extractions WHERE id = $1::uuid FOR UPDATE`,
          [memoExtractionId]
        );
        extractionRow = exRes.rows?.[0] || null;
        if (!extractionRow || !sameEntityId(extractionRow.uploaded_by, user.id)) {
          throw serviceError(
            'FORBIDDEN',
            'Memorandum extraction record is unavailable or does not belong to you.',
            403
          );
        }
        if (extractionRow.designation_id) {
          throw serviceError(
            'CONFLICT',
            'This memorandum extraction record is already attached to another OIC designation.',
            409
          );
        }
        if (BLOCKED_EXTRACTION_STATUSES.has(String(extractionRow.extraction_status || ''))) {
          throw serviceError(
            'VALIDATION',
            'This uploaded memorandum failed content validation (blank, unreadable, or unrelated) and cannot support an OIC designation.',
            400
          );
        }
        if (
          memoSource === 'uploaded_file' &&
          memoFileSha256 &&
          extractionRow.file_sha256 &&
          memoFileSha256 !== extractionRow.file_sha256
        ) {
          throw serviceError(
            'CONFLICT',
            'The uploaded memorandum file does not match the extraction checksum. Re-run memorandum extraction on the replacement file before submitting.',
            409
          );
        }
        if (memoSource === 'uploaded_file' && !memoFilePath && extractionRow.file_path) {
          memoFilePath = extractionRow.file_path;
          memoFileName = extractionRow.file_name;
          memoFileMime = extractionRow.file_mime_type;
          memoFileSize = extractionRow.file_size_bytes;
          memoFileSha256 = extractionRow.file_sha256;
        }
      }
      if (memoSource === 'uploaded_file' && !memoFilePath) {
        throw serviceError(
          'VALIDATION',
          'A supporting OIC memorandum file (PDF, PNG, or JPEG) must be uploaded.',
          400
        );
      }

      if (memoSource === 'docutracker_document') {
        const docRes = await client.query(
          `SELECT * FROM docutracker_documents WHERE id = $1::uuid LIMIT 1`,
          [memoDocId]
        );
        const memoDoc = docRes.rows?.[0];
        if (!memoDoc) {
          throw serviceError(
            'FORBIDDEN',
            'Selected OIC memorandum is unavailable or not accessible.',
            403
          );
        }
        const workflow = require('./docutrackerWorkflowService');
        const canView = await workflow.canUserPerformDocumentAction(client, {
          user,
          document: memoDoc,
          action: 'view',
        });
        if (!canView) {
          throw serviceError(
            'FORBIDDEN',
            'Selected OIC memorandum is unavailable or not accessible.',
            403
          );
        }
        if (String(memoDoc.status || '').toLowerCase() !== 'approved') {
          throw serviceError(
            'VALIDATION',
            'Linked OIC memorandum must already be approved before it can support a designation.',
            400
          );
        }
        if (String(memoDoc.document_type || '') !== 'memo') {
          throw serviceError(
            'VALIDATION',
            'Linked supporting document must be an approved Memorandum.',
            400
          );
        }
        memoTitleSnapshot = memoDoc.title || null;
      }

      const groupId = isUuid(input.designation_group_id)
        ? input.designation_group_id.trim()
        : uuidv4();
      const supersedesId = isUuid(input.supersedes_designation_id)
        ? input.supersedes_designation_id.trim()
        : null;
      let versionNo = 1;
      if (supersedesId) {
        const prevRes = await client.query(
          `SELECT id, designation_group_id, version_no
           FROM docutracker_oic_designations
           WHERE id = $1::uuid
           FOR UPDATE`,
          [supersedesId]
        );
        const prev = prevRes.rows?.[0];
        if (!prev) {
          throw serviceError('NOT_FOUND', 'Original OIC designation to amend was not found.', 404);
        }
        versionNo = Number(prev.version_no || 1) + 1;
      }

      const inserted = await client.query(
        `INSERT INTO docutracker_oic_designations (
           designation_group_id, version_no, supersedes_designation_id,
           primary_user_id, alternate_user_id, department_id,
           acting_title, reason,
           effective_start_at, effective_end_at, effective_timezone,
           primary_authority_mode, allowed_actions,
           memo_source, memo_number, memo_date, memo_document_id, memo_title_snapshot,
           memo_file_path, memo_file_name, memo_file_mime_type, memo_file_size_bytes, memo_file_sha256,
           status, submitted_by, submitted_at
         )
         VALUES (
           $1::uuid, $2, $3::uuid,
           $4::uuid, $5::uuid, $6::uuid,
           $7, $8,
           $9::timestamptz, $10::timestamptz, $11,
           $12, $13::text[],
           $14, $15, $16::date, $17::uuid, $18,
           $19, $20, $21, $22, $23,
           $24, $25::uuid, CASE WHEN $24 = 'pending_verification' THEN now() ELSE NULL END
         )
         RETURNING id`,
        [
          groupId,
          versionNo,
          supersedesId,
          primaryUserId,
          alternateUserId,
          departmentId,
          actingTitle,
          reason,
          startDate.toISOString(),
          endDate.toISOString(),
          DEFAULT_TIMEZONE,
          primaryAuthorityMode,
          allowedActions,
          memoSource,
          memoNumber,
          memoDateStr,
          memoDocId,
          memoTitleSnapshot,
          memoFilePath,
          memoFileName,
          memoFileMime,
          memoFileSize,
          memoFileSha256,
          initialStatus,
          user.id,
        ]
      );
      const designationId = inserted.rows[0].id;

      if (extractionRow) {
        const { compareSubmittedWithExtracted } = require('./docutrackerOicMemoExtractor');
        const { mismatches, manualCorrections } = compareSubmittedWithExtracted(
          {
            memo_number: memoNumber,
            memo_date: memoDateStr,
            effective_start_at: input.effective_start_at,
            effective_end_at: input.effective_end_at,
            primary_user_id: primaryUserId,
            alternate_user_id: alternateUserId,
          },
          extractionRow.extracted_fields || {}
        );
        const mergedFindings = [
          ...(Array.isArray(extractionRow.validation_findings)
            ? extractionRow.validation_findings
            : []),
          ...mismatches,
        ];
        const nextExStatus =
          mismatches.length > 0 && extractionRow.extraction_status === 'content_detected'
            ? 'mismatch_detected'
            : extractionRow.extraction_status;
        await client.query(
          `UPDATE docutracker_oic_memo_extractions
           SET designation_id = $2::uuid,
               extraction_status = $3,
               validation_findings = $4::jsonb,
               manual_corrections = $5::jsonb
           WHERE id = $1::uuid`,
          [
            extractionRow.id,
            designationId,
            nextExStatus,
            JSON.stringify(mergedFindings),
            JSON.stringify(manualCorrections),
          ]
        );
        await client.query(
          `UPDATE docutracker_oic_designations
           SET memo_extraction_id = $2::uuid
           WHERE id = $1::uuid`,
          [designationId, extractionRow.id]
        );
      }

      const stepScopeSchema = await hasOicStepScopeSchema(client);
      for (const scope of scopes) {
        if (stepScopeSchema) {
          await client.query(
            `INSERT INTO docutracker_oic_designation_scopes
               (designation_id, primary_user_id, document_type, signatory_role,
                scope_type, workflow_version, workflow_step_id,
                step_order_snapshot, step_label_snapshot,
                effective_range, is_approved_active)
             VALUES ($1::uuid, $2::uuid, $3, $4,
                     $5, $6, $7::uuid,
                     $8, $9,
                     tstzrange($10::timestamptz, $11::timestamptz, '[)'), false)`,
            [
              designationId,
              primaryUserId,
              scope.document_type,
              scope.signatory_role,
              scope.scope_type || 'signatory_role',
              scope.workflow_version ?? null,
              scope.workflow_step_id || null,
              scope.step_order_snapshot ?? null,
              scope.step_label_snapshot || null,
              startDate.toISOString(),
              endDate.toISOString(),
            ]
          );
        } else {
          await client.query(
            `INSERT INTO docutracker_oic_designation_scopes
               (designation_id, primary_user_id, document_type, signatory_role, effective_range, is_approved_active)
             VALUES ($1::uuid, $2::uuid, $3, $4, tstzrange($5::timestamptz, $6::timestamptz, '[)'), false)`,
            [
              designationId,
              primaryUserId,
              scope.document_type,
              scope.signatory_role,
              startDate.toISOString(),
              endDate.toISOString(),
            ]
          );
        }
      }

      await appendOicEvent(client, {
        designationId,
        eventType: supersedesId ? 'amended' : 'created',
        actorId: user.id,
        remarks: reason,
        metadata: {
          status: initialStatus,
          memo_source: memoSource,
          memo_number: memoNumber,
          version_no: versionNo,
        },
      });
      if (submitNow) {
        await appendOicEvent(client, {
          designationId,
          eventType: 'submitted',
          actorId: user.id,
          metadata: { memo_number: memoNumber },
        });
      }
      await writeGovernanceAudit(client, {
        actorId: user.id,
        eventType: 'oic_designation_created',
        entityType: 'oic_designation',
        entityId: designationId,
        targetUserId: alternateUserId,
        afterState: {
          primary_user_id: primaryUserId,
          alternate_user_id: alternateUserId,
          acting_title: actingTitle,
          memo_number: memoNumber,
          effective_start_at: startDate.toISOString(),
          effective_end_at: endDate.toISOString(),
          status: initialStatus,
        },
        reason,
      });

      const detailRes = await client.query(
        `${DESIGNATION_SELECT_SQL} WHERE d.id = $1::uuid`,
        [designationId]
      );
      await client.query('COMMIT');
      const [hydrated] = await hydrateDesignations(client, detailRes.rows, user, false);
      return hydrated;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (_) {}
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    cleanupUploadedFile();
    throw err;
  }
}

async function verifyOicDesignation(pool, user, designationId, input = {}) {
  if (!isUuid(designationId)) {
    throw serviceError('VALIDATION', 'Invalid OIC designation ID.', 400);
  }
  if (!(await hasOicDesignationSchema(pool))) {
    throw serviceError('UNAVAILABLE', 'OIC designation schema is not activated yet.', 503);
  }
  if (!(await canVerifyOicDesignations(pool, user))) {
    throw serviceError(
      'FORBIDDEN',
      'You are not authorized to verify and activate OIC designations.',
      403
    );
  }

  const remarks = String(input.verification_remarks || '').trim() || null;
  const rawAuthSource = String(input.authenticity_verification_source || '').trim();
  const authenticitySource = rawAuthSource
    ? rawAuthSource.toLowerCase()
    : null;
  if (authenticitySource && !AUTHENTICITY_SOURCES.has(authenticitySource)) {
    throw serviceError(
      'VALIDATION',
      'Invalid authenticity_verification_source.',
      400
    );
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rowRes = await client.query(
      `SELECT * FROM docutracker_oic_designations WHERE id = $1::uuid FOR UPDATE`,
      [designationId]
    );
    const row = rowRes.rows?.[0];
    if (!row) throw serviceError('NOT_FOUND', 'OIC designation not found.', 404);
    if (row.status !== 'pending_verification') {
      throw serviceError(
        'CONFLICT',
        `Only designations pending verification can be verified (current status: ${row.status}).`,
        409
      );
    }
    if (
      sameEntityId(user.id, row.submitted_by) ||
      sameEntityId(user.id, row.primary_user_id) ||
      sameEntityId(user.id, row.alternate_user_id)
    ) {
      throw serviceError(
        'FORBIDDEN',
        'Independent verification is required. The submitter, primary signatory, and alternate signatory cannot verify this designation.',
        403
      );
    }

    // Serialize activation per primary signatory to prevent concurrent overlap races
    await client.query(`SELECT id FROM users WHERE id = $1::uuid FOR UPDATE`, [
      row.primary_user_id,
    ]);
    await assertActiveUser(client, row.alternate_user_id, 'Alternate signatory');

    // Re-verify any workflow-step scopes still match the published step's
    // configured Primary Assignee and Backup Assignee before activation.
    const stepScopeSchema = await hasOicStepScopeSchema(client);
    const existingScopesRes = await client.query(
      stepScopeSchema
        ? `SELECT signatory_role, scope_type, workflow_step_id
           FROM docutracker_oic_designation_scopes
           WHERE designation_id = $1::uuid`
        : `SELECT signatory_role
           FROM docutracker_oic_designation_scopes
           WHERE designation_id = $1::uuid`,
      [designationId]
    );
    const stepIdsToVerify = (existingScopesRes.rows || [])
      .map(
        (s) =>
          s.workflow_step_id || extractWorkflowStepIdFromRole(s.signatory_role)
      )
      .filter(Boolean);
    if (stepIdsToVerify.length) {
      await validateAndBuildWorkflowStepScopes(client, {
        workflowStepIds: stepIdsToVerify,
        primaryUserId: row.primary_user_id,
        alternateUserId: row.alternate_user_id,
        allowedActions: Array.isArray(row.allowed_actions) ? row.allowed_actions : [],
      });
    }

    // If amending a prior version, atomically supersede the superseded version first
    if (row.supersedes_designation_id) {
      await client.query(
        `UPDATE docutracker_oic_designation_scopes
         SET is_approved_active = false
         WHERE designation_id = $1::uuid`,
        [row.supersedes_designation_id]
      );
      await client.query(
        `UPDATE docutracker_oic_designations
         SET status = 'superseded', updated_at = now()
         WHERE id = $1::uuid AND status = 'approved'`,
        [row.supersedes_designation_id]
      );
      await appendOicEvent(client, {
        designationId: row.supersedes_designation_id,
        eventType: 'superseded',
        actorId: user.id,
        remarks: `Superseded by v${row.version_no}`,
        metadata: { superseded_by_id: designationId },
      });
    }

    // Activate scope rows (GiST exclusion constraint enforces zero overlapping active scopes)
    try {
      await client.query(
        `UPDATE docutracker_oic_designation_scopes
         SET is_approved_active = true
         WHERE designation_id = $1::uuid`,
        [designationId]
      );
    } catch (pgErr) {
      if (pgErr?.code === '23P01') {
        throw serviceError(
          'CONFLICT',
          'Another approved OIC designation already covers this primary signatory, document type, and responsibility during an overlapping effective period.',
          409
        );
      }
      throw pgErr;
    }

    await client.query(
      `UPDATE docutracker_oic_designations
       SET status = 'approved',
           verified_by = $2::uuid,
           verified_at = now(),
           verification_remarks = $3,
           authenticity_verification_source = COALESCE($4, authenticity_verification_source),
           updated_at = now()
       WHERE id = $1::uuid`,
      [designationId, user.id, remarks, authenticitySource]
    );

    await appendOicEvent(client, {
      designationId,
      eventType: 'verified',
      actorId: user.id,
      remarks,
      metadata: { version_no: row.version_no, memo_number: row.memo_number },
    });
    await writeGovernanceAudit(client, {
      actorId: user.id,
      eventType: 'oic_designation_verified',
      entityType: 'oic_designation',
      entityId: designationId,
      targetUserId: row.alternate_user_id,
      beforeState: { status: row.status },
      afterState: { status: 'approved', memo_number: row.memo_number },
      reason: remarks,
    });

    await notifyDesignationUpdate(client, {
      userId: row.alternate_user_id,
      designationId,
      outcome: 'approved',
    });
    await notifyDesignationUpdate(client, {
      userId: row.primary_user_id,
      designationId,
      outcome: 'approved',
    });

    const detailRes = await client.query(
      `${DESIGNATION_SELECT_SQL} WHERE d.id = $1::uuid`,
      [designationId]
    );
    await client.query('COMMIT');
    const [hydrated] = await hydrateDesignations(client, detailRes.rows, user, true);
    return hydrated;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

async function rejectOicDesignation(pool, user, designationId, input = {}) {
  if (!isUuid(designationId)) {
    throw serviceError('VALIDATION', 'Invalid OIC designation ID.', 400);
  }
  if (!(await canVerifyOicDesignations(pool, user))) {
    throw serviceError('FORBIDDEN', 'You are not authorized to reject OIC designations.', 403);
  }
  const reason = String(input.rejection_reason || '').trim();
  if (reason.length < 3) {
    throw serviceError('VALIDATION', 'Enter a rejection reason (at least 3 characters).', 400);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rowRes = await client.query(
      `SELECT * FROM docutracker_oic_designations WHERE id = $1::uuid FOR UPDATE`,
      [designationId]
    );
    const row = rowRes.rows?.[0];
    if (!row) throw serviceError('NOT_FOUND', 'OIC designation not found.', 404);
    if (row.status !== 'pending_verification') {
      throw serviceError('CONFLICT', 'Only pending designations can be rejected.', 409);
    }
    await client.query(
      `UPDATE docutracker_oic_designations
       SET status = 'rejected', rejected_by = $2::uuid, rejected_at = now(),
           rejection_reason = $3, updated_at = now()
       WHERE id = $1::uuid`,
      [designationId, user.id, reason]
    );
    await appendOicEvent(client, {
      designationId,
      eventType: 'rejected',
      actorId: user.id,
      remarks: reason,
    });
    await writeGovernanceAudit(client, {
      actorId: user.id,
      eventType: 'oic_designation_rejected',
      entityType: 'oic_designation',
      entityId: designationId,
      targetUserId: row.alternate_user_id,
      beforeState: { status: row.status },
      afterState: { status: 'rejected' },
      reason,
    });
    const detailRes = await client.query(
      `${DESIGNATION_SELECT_SQL} WHERE d.id = $1::uuid`,
      [designationId]
    );
    await client.query('COMMIT');
    const [hydrated] = await hydrateDesignations(client, detailRes.rows, user, true);
    return hydrated;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

async function revokeOicDesignation(pool, user, designationId, input = {}) {
  if (!isUuid(designationId)) {
    throw serviceError('VALIDATION', 'Invalid OIC designation ID.', 400);
  }
  if (!(await canVerifyOicDesignations(pool, user))) {
    throw serviceError('FORBIDDEN', 'You are not authorized to revoke OIC designations.', 403);
  }
  const reason = String(input.revocation_reason || '').trim();
  if (reason.length < 3) {
    throw serviceError('VALIDATION', 'Enter a revocation reason (at least 3 characters).', 400);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rowRes = await client.query(
      `SELECT * FROM docutracker_oic_designations WHERE id = $1::uuid FOR UPDATE`,
      [designationId]
    );
    const row = rowRes.rows?.[0];
    if (!row) throw serviceError('NOT_FOUND', 'OIC designation not found.', 404);
    if (row.status !== 'approved') {
      throw serviceError('CONFLICT', 'Only approved OIC designations can be revoked.', 409);
    }
    await client.query(
      `UPDATE docutracker_oic_designation_scopes
       SET is_approved_active = false
       WHERE designation_id = $1::uuid`,
      [designationId]
    );
    await client.query(
      `UPDATE docutracker_oic_designations
       SET status = 'revoked', revoked_by = $2::uuid, revoked_at = now(),
           revocation_reason = $3, updated_at = now()
       WHERE id = $1::uuid`,
      [designationId, user.id, reason]
    );
    await appendOicEvent(client, {
      designationId,
      eventType: 'revoked',
      actorId: user.id,
      remarks: reason,
    });
    await writeGovernanceAudit(client, {
      actorId: user.id,
      eventType: 'oic_designation_revoked',
      entityType: 'oic_designation',
      entityId: designationId,
      targetUserId: row.alternate_user_id,
      beforeState: { status: row.status },
      afterState: { status: 'revoked' },
      reason,
    });
    await notifyDesignationUpdate(client, {
      userId: row.alternate_user_id,
      designationId,
      outcome: 'revoked',
    });
    const detailRes = await client.query(
      `${DESIGNATION_SELECT_SQL} WHERE d.id = $1::uuid`,
      [designationId]
    );
    await client.query('COMMIT');
    const [hydrated] = await hydrateDesignations(client, detailRes.rows, user, true);
    return hydrated;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

async function cancelOicDesignation(pool, user, designationId, input = {}) {
  if (!isUuid(designationId)) {
    throw serviceError('VALIDATION', 'Invalid OIC designation ID.', 400);
  }
  const canManage = await canManageOicDesignations(pool, user);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const rowRes = await client.query(
      `SELECT * FROM docutracker_oic_designations WHERE id = $1::uuid FOR UPDATE`,
      [designationId]
    );
    const row = rowRes.rows?.[0];
    if (!row) throw serviceError('NOT_FOUND', 'OIC designation not found.', 404);
    if (!canManage || !sameEntityId(row.submitted_by, user.id)) {
      throw serviceError(
        'FORBIDDEN',
        'Only the creator with OIC management permission can cancel an unapproved designation.',
        403
      );
    }
    if (row.status !== 'draft' && row.status !== 'pending_verification') {
      throw serviceError(
        'CONFLICT',
        'Only draft or pending designations can be cancelled.',
        409
      );
    }
    const reason = String(input.reason || '').trim() || 'Cancelled by submitter';
    await client.query(
      `UPDATE docutracker_oic_designations
       SET status = 'cancelled', updated_at = now()
       WHERE id = $1::uuid`,
      [designationId]
    );
    await appendOicEvent(client, {
      designationId,
      eventType: 'cancelled',
      actorId: user.id,
      remarks: reason,
    });
    const detailRes = await client.query(
      `${DESIGNATION_SELECT_SQL} WHERE d.id = $1::uuid`,
      [designationId]
    );
    await client.query('COMMIT');
    const [hydrated] = await hydrateDesignations(client, detailRes.rows, user, false);
    return hydrated;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

async function getAuthorizedMemorandumDownload(db, user, designationId) {
  if (!isUuid(designationId)) {
    throw serviceError('VALIDATION', 'Invalid OIC designation ID.', 400);
  }
  const rowRes = await db.query(
    `SELECT * FROM docutracker_oic_designations WHERE id = $1::uuid LIMIT 1`,
    [designationId]
  );
  const row = rowRes.rows?.[0];
  if (!row) throw serviceError('NOT_FOUND', 'OIC designation not found.', 404);

  const isInvolved =
    sameEntityId(user.id, row.submitted_by) ||
    sameEntityId(user.id, row.primary_user_id) ||
    sameEntityId(user.id, row.alternate_user_id);
  const [canManage, canVerify] = isInvolved
    ? [false, false]
    : await Promise.all([
        canManageOicDesignations(db, user),
        canVerifyOicDesignations(db, user),
      ]);
  if (!isInvolved && !canManage && !canVerify) {
    throw serviceError(
      'FORBIDDEN',
      'You are not authorized to access this confidential OIC memorandum.',
      403
    );
  }
  if (!(await canReadDesignationMemo(db, user, row, canVerify))) {
    throw serviceError('FORBIDDEN', 'You are not authorized to access this confidential OIC memorandum.', 403);
  }

  await appendOicEvent(db, {
    designationId,
    eventType: 'memo_viewed',
    actorId: user.id,
    metadata: { memo_source: row.memo_source },
  });

  if (row.memo_source === 'docutracker_document') {
    return {
      memo_source: 'docutracker_document',
      memo_document_id: row.memo_document_id,
      memo_number: row.memo_number,
      memo_date: row.memo_date,
      memo_title_snapshot: row.memo_title_snapshot,
    };
  }
  if (!row.memo_file_path || !fs.existsSync(row.memo_file_path)) {
    throw serviceError('NOT_FOUND', 'Supporting OIC memorandum file is missing on server.', 404);
  }
  return {
    memo_source: 'uploaded_file',
    file_path: row.memo_file_path,
    file_name: row.memo_file_name || 'oic_memorandum.pdf',
    mime_type: row.memo_file_mime_type || 'application/pdf',
    sha256: row.memo_file_sha256 || null,
  };
}

/**
 * Runtime authorization helper: resolves an active, verified OIC designation
 * authorizing `alternateUserId` to act on behalf of one of `primaryUserIds`
 * for `documentType`, optional `signatoryRole`, and required `action`.
 *
 * Enforces server time `now()` directly inside SQL (never trusts stale flags),
 * active alternate user status, and optional `FOR SHARE` row locking inside
 * signing transactions to block concurrent revocation races.
 */
async function findActiveOicDesignationForAction(
  db,
  {
    alternateUserId,
    primaryUserIds = [],
    documentType,
    signatoryRole = null,
    action,
    lockForShare = false,
    allowWildcard = false,
  }
) {
  if (!isUuid(alternateUserId) || !documentType || !action) return null;
  const cleanPrimaries = [...new Set(primaryUserIds.filter((id) => isUuid(id)))];
  if (!cleanPrimaries.length) return null;
  if (!(await hasOicDesignationSchema(db))) return null;

  const stepScopeSchema = await hasOicStepScopeSchema(db);
  const lockClause = lockForShare ? 'FOR SHARE OF d' : '';
  const wildcardPermitted = allowWildcard === true || !stepScopeSchema;
  const rolesToMatch = [];
  if (signatoryRole && String(signatoryRole).trim() !== '*') {
    rolesToMatch.push(String(signatoryRole).trim());
  }
  if (wildcardPermitted) {
    rolesToMatch.push('*');
  }
  if (!rolesToMatch.length) return null;

  const res = await db.query(
    `SELECT d.*,
            pu.full_name AS primary_user_name,
            au.full_name AS alternate_user_name
     FROM docutracker_oic_designations d
     JOIN users au ON au.id = d.alternate_user_id
     LEFT JOIN users pu ON pu.id = d.primary_user_id
     WHERE d.alternate_user_id = $1::uuid
       AND d.primary_user_id = ANY($2::uuid[])
       AND d.status = 'approved'
       AND d.effective_start_at <= now()
       AND d.effective_end_at > now()
       AND $5 = ANY(d.allowed_actions)
       AND COALESCE(au.is_active, true) = true
       AND COALESCE(au.employment_status, 'active') = 'active'
       AND EXISTS (
         SELECT 1
         FROM docutracker_oic_designation_scopes s
         WHERE s.designation_id = d.id
           AND s.is_approved_active = true
           AND s.document_type = $3
           AND s.signatory_role = ANY($4::text[])
       )
     ${lockClause}`,
    [alternateUserId, cleanPrimaries, documentType, rolesToMatch, action]
  );

  const rows = res.rows || [];
  if (!rows.length) return null;
  if (rows.length > 1) {
    throw serviceError(
      'CONFLICT',
      'Multiple overlapping OIC designations matched this responsibility. Contact an authorized officer to resolve the ambiguity.',
      409
    );
  }
  return rows[0];
}

/**
 * Checks whether a primary signatory's authority is currently suspended by an
 * active `suspend_primary` OIC designation for this document type / exact step
 * or signatory scope.
 */
async function findPrimarySuspensionOic(
  db,
  {
    primaryUserId,
    documentType,
    workflowStepId = null,
    signatoryRole = null,
    lockForShare = false,
  }
) {
  if (!isUuid(primaryUserId) || !documentType) return null;
  if (!(await hasOicDesignationSchema(db))) return null;
  const stepScopeSchema = await hasOicStepScopeSchema(db);
  const lockClause = lockForShare ? 'FOR SHARE OF d' : '';
  const stepRole = isUuid(workflowStepId)
    ? workflowStepRoleKey(workflowStepId)
    : null;
  const rolesToMatch = [];
  if (stepRole) rolesToMatch.push(stepRole);
  if (signatoryRole && String(signatoryRole).trim() !== '*') {
    rolesToMatch.push(String(signatoryRole).trim());
  }
  // Under Migration 45 step-scope enforcement, legacy wildcard '*' scopes
  // fail closed and must never suspend the Primary Assignee (preventing lockout).
  // On pre-Migration-45 databases (`!stepScopeSchema`), preserve legacy behavior.
  if (!stepScopeSchema) rolesToMatch.push('*');
  const uniqueRoles = [...new Set(rolesToMatch)];
  if (!uniqueRoles.length && !stepRole) return null;

  const res = stepScopeSchema && stepRole
    ? await db.query(
        `SELECT d.*, au.full_name AS alternate_user_name
         FROM docutracker_oic_designations d
         LEFT JOIN users au ON au.id = d.alternate_user_id
         WHERE d.primary_user_id = $1::uuid
           AND d.status = 'approved'
           AND d.primary_authority_mode = 'suspend_primary'
           AND d.effective_start_at <= now()
           AND d.effective_end_at > now()
           AND EXISTS (
             SELECT 1
             FROM docutracker_oic_designation_scopes s
             WHERE s.designation_id = d.id
               AND s.is_approved_active = true
               AND s.document_type = $2
               AND (
                 s.workflow_step_id = $4::uuid
                 OR s.signatory_role = ANY($3::text[])
               )
           )
         LIMIT 1
         ${lockClause}`,
        [primaryUserId, documentType, uniqueRoles, workflowStepId]
      )
    : await db.query(
        `SELECT d.*, au.full_name AS alternate_user_name
         FROM docutracker_oic_designations d
         LEFT JOIN users au ON au.id = d.alternate_user_id
         WHERE d.primary_user_id = $1::uuid
           AND d.status = 'approved'
           AND d.primary_authority_mode = 'suspend_primary'
           AND d.effective_start_at <= now()
           AND d.effective_end_at > now()
           AND EXISTS (
             SELECT 1
             FROM docutracker_oic_designation_scopes s
             WHERE s.designation_id = d.id
               AND s.is_approved_active = true
               AND s.document_type = $2
               AND s.signatory_role = ANY($3::text[])
           )
         LIMIT 1
         ${lockClause}`,
        [primaryUserId, documentType, uniqueRoles]
      );
  return res.rows?.[0] || null;
}

/**
 * Validates that every selected published workflow step exists, is enabled,
 * has `primaryUserId` as its configured Primary Assignee, has `alternateUserId`
 * as an enabled Backup Assignee, and permits the requested actions.
 */
async function validateAndBuildWorkflowStepScopes(
  client,
  { workflowStepIds, primaryUserId, alternateUserId, allowedActions = [] }
) {
  const { normalizeStepSignaturePolicy } = require('./docutrackerPhysicalSignatureService');
  const ids = [...new Set(workflowStepIds.map((id) => String(id).trim()).filter(isUuid))];
  if (!ids.length) {
    throw serviceError(
      'VALIDATION',
      'Select at least one published workflow step for this OIC designation.',
      400
    );
  }
  const stepsRes = await client.query(
    `SELECT ws.id, ws.document_type, ws.workflow_version, ws.step_order,
            ws.label, ws.enabled, ws.assignee_source, ws.department_id,
            v.steps AS version_steps
     FROM docutracker_workflow_steps ws
     LEFT JOIN docutracker_routing_config_versions v
       ON v.document_type = ws.document_type
      AND v.version = ws.workflow_version
     WHERE ws.id = ANY($1::uuid[])`,
    [ids]
  );
  const byId = new Map((stepsRes.rows || []).map((r) => [String(r.id), r]));
  if (byId.size !== ids.length) {
    throw serviceError(
      'VALIDATION',
      'One or more selected workflow steps do not exist in published workflows.',
      400
    );
  }

  const assigneesRes = await client.query(
    `SELECT step_id, user_id, is_primary, backup_rank, is_enabled, allowed_actions
     FROM docutracker_workflow_step_assignees
     WHERE step_id = ANY($1::uuid[])`,
    [ids]
  );
  const assigneesByStep = new Map();
  for (const row of assigneesRes.rows || []) {
    const list = assigneesByStep.get(String(row.step_id)) || [];
    list.push(row);
    assigneesByStep.set(String(row.step_id), list);
  }

  const scopes = [];
  for (const sid of ids) {
    const step = byId.get(sid);
    if (step.enabled === false) {
      throw serviceError(
        'VALIDATION',
        `Workflow step "${step.label || `Step ${step.step_order}`}" (${step.document_type} v${step.workflow_version}) is disabled.`,
        400
      );
    }
    const stepAssignees = (assigneesByStep.get(sid) || []).filter(
      (a) => a.is_enabled !== false
    );
    const primaryRow = stepAssignees.find((a) => a.is_primary === true) || null;
    const backupRow =
      stepAssignees.find(
        (a) => a.is_primary === false && sameEntityId(a.user_id, alternateUserId)
      ) || null;

    if (!primaryRow || !sameEntityId(primaryRow.user_id, primaryUserId)) {
      throw serviceError(
        'VALIDATION',
        `Selected primary signatory does not match the configured Primary Assignee for "${step.label || `Step ${step.step_order}`}" (${step.document_type} v${step.workflow_version}).`,
        400
      );
    }
    if (!backupRow) {
      throw serviceError(
        'VALIDATION',
        `Selected alternate employee must be configured as an enabled Backup Assignee on "${step.label || `Step ${step.step_order}`}" (${step.document_type} v${step.workflow_version}) before creating an OIC designation for this step.`,
        400
      );
    }

    const versionSteps = Array.isArray(step.version_steps) ? step.version_steps : [];
    const jsonStep =
      versionSteps.find((s) => Number(s.step_order ?? s.stepOrder) === Number(step.step_order)) ||
      {};
    const sigPolicy = normalizeStepSignaturePolicy(jsonStep);
    const primaryStepActions = new Set(
      Array.isArray(primaryRow.allowed_actions) && primaryRow.allowed_actions.length
        ? primaryRow.allowed_actions.map((a) => String(a).toLowerCase())
        : ['approve', 'forward', 'return', 'reject']
    );

    for (const act of allowedActions) {
      if (['approve', 'forward', 'return', 'reject'].includes(act)) {
        if (!primaryStepActions.has(act)) {
          throw serviceError(
            'VALIDATION',
            `Action "${act}" is not permitted on "${step.label || `Step ${step.step_order}`}" (${step.document_type} v${step.workflow_version}).`,
            400
          );
        }
      } else if (act === 'sign_in_app') {
        if (!['in_app', 'either', 'both'].includes(sigPolicy.signature_policy)) {
          throw serviceError(
            'VALIDATION',
            `In-app signing is not enabled on "${step.label || `Step ${step.step_order}`}" (${step.document_type} v${step.workflow_version}).`,
            400
          );
        }
      } else if (act === 'sign_physical') {
        if (!['physical', 'either', 'both'].includes(sigPolicy.signature_policy)) {
          throw serviceError(
            'VALIDATION',
            `Physical signing is not enabled on "${step.label || `Step ${step.step_order}`}" (${step.document_type} v${step.workflow_version}).`,
            400
          );
        }
      }
    }

    scopes.push({
      scope_type: 'workflow_step',
      document_type: step.document_type,
      signatory_role: workflowStepRoleKey(step.id),
      workflow_version: Number(step.workflow_version),
      workflow_step_id: step.id,
      step_order_snapshot: Number(step.step_order),
      step_label_snapshot: step.label || `Step ${step.step_order}`,
    });
  }
  return scopes;
}

/**
 * Runtime authorization helper for exact workflow-step OIC authority.
 * Strictly requires a match on `workflowStepId` (never accepts wildcard '*').
 */
async function findActiveOicDesignationForStep(
  db,
  {
    alternateUserId,
    primaryUserId,
    documentType,
    workflowVersion = null,
    workflowStepId,
    action,
    lockForShare = false,
    requirePinnedStep = false,
  }
) {
  if (
    !isUuid(alternateUserId) ||
    !isUuid(primaryUserId) ||
    !documentType ||
    !isUuid(workflowStepId) ||
    !action
  ) {
    return null;
  }
  if (!(await hasOicDesignationSchema(db))) return null;

  const lockClause = lockForShare ? 'FOR SHARE OF d' : '';
  const stepRole = workflowStepRoleKey(workflowStepId);
  const stepScopeSchema = await hasOicStepScopeSchema(db);
  if (requirePinnedStep && (!stepScopeSchema || workflowVersion == null)) return null;

  const res = stepScopeSchema
    ? await db.query(
        `SELECT d.*,
                pu.full_name AS primary_user_name,
                au.full_name AS alternate_user_name
         FROM docutracker_oic_designations d
         JOIN users au ON au.id = d.alternate_user_id
         LEFT JOIN users pu ON pu.id = d.primary_user_id
         WHERE d.alternate_user_id = $1::uuid
           AND d.primary_user_id = $2::uuid
           AND d.status = 'approved'
           AND d.effective_start_at <= now()
           AND d.effective_end_at > now()
           AND $5 = ANY(d.allowed_actions)
           AND COALESCE(au.is_active, true) = true
           AND COALESCE(au.employment_status, 'active') = 'active'
           AND EXISTS (
             SELECT 1
             FROM docutracker_oic_designation_scopes s
             WHERE s.designation_id = d.id
               AND s.is_approved_active = true
               AND s.document_type = $3
               ${requirePinnedStep ? `AND s.scope_type = 'workflow_step'
                 AND s.workflow_step_id = $4::uuid AND s.workflow_version = $7::int
                 AND s.signatory_role = $6
                 AND d.verified_at IS NOT NULL AND d.revoked_at IS NULL` : `AND (
                 s.workflow_step_id = $4::uuid
                 OR s.signatory_role = $6
               )
               AND ($7::int IS NULL OR s.workflow_version IS NULL OR s.workflow_version = $7::int)`}
           )
         ${lockClause}`,
        [
          alternateUserId,
          primaryUserId,
          documentType,
          workflowStepId,
          action,
          stepRole,
          workflowVersion != null ? Number(workflowVersion) : null,
        ]
      )
    : await db.query(
        `SELECT d.*,
                pu.full_name AS primary_user_name,
                au.full_name AS alternate_user_name
         FROM docutracker_oic_designations d
         JOIN users au ON au.id = d.alternate_user_id
         LEFT JOIN users pu ON pu.id = d.primary_user_id
         WHERE d.alternate_user_id = $1::uuid
           AND d.primary_user_id = $2::uuid
           AND d.status = 'approved'
           AND d.effective_start_at <= now()
           AND d.effective_end_at > now()
           AND $5 = ANY(d.allowed_actions)
           AND COALESCE(au.is_active, true) = true
           AND COALESCE(au.employment_status, 'active') = 'active'
           AND EXISTS (
             SELECT 1
             FROM docutracker_oic_designation_scopes s
             WHERE s.designation_id = d.id
               AND s.is_approved_active = true
               AND s.document_type = $3
               AND s.signatory_role = $4
           )
         ${lockClause}`,
        [alternateUserId, primaryUserId, documentType, stepRole, action]
      );

  const rows = res.rows || [];
  if (!rows.length) return null;
  if (rows.length > 1) {
    throw serviceError(
      'CONFLICT',
      'Multiple overlapping OIC designations matched this workflow step. Contact an authorized officer to resolve the ambiguity.',
      409
    );
  }
  return rows[0];
}

/**
 * Read-only diagnostic explaining why an alternate/backup employee cannot act
 * on `workflowStepId` for `action` — without exposing confidential memo data.
 */
async function diagnoseOicBlockReason(
  db,
  { alternateUserId, primaryUserId, documentType, workflowStepId, action }
) {
  if (!isUuid(alternateUserId) || !(await hasOicDesignationSchema(db))) {
    return {
      code: 'backup_requires_oic',
      message:
        'An approved and active OIC designation is required to act as the backup assignee for this workflow step.',
    };
  }
  const stepScopeSchema = await hasOicStepScopeSchema(db);
  const stepRole = isUuid(workflowStepId)
    ? workflowStepRoleKey(workflowStepId)
    : null;
  const rowsRes = await db.query(
    stepScopeSchema
      ? `SELECT d.id, d.status, d.primary_user_id, d.effective_start_at, d.effective_end_at,
                d.allowed_actions,
                COALESCE(
                  jsonb_agg(
                    jsonb_build_object(
                      'document_type', s.document_type,
                      'signatory_role', s.signatory_role,
                      'workflow_step_id', s.workflow_step_id
                    )
                  ) FILTER (WHERE s.id IS NOT NULL),
                  '[]'::jsonb
                ) AS scopes
         FROM docutracker_oic_designations d
         LEFT JOIN docutracker_oic_designation_scopes s ON s.designation_id = d.id
         WHERE d.alternate_user_id = $1::uuid
         GROUP BY d.id
         ORDER BY d.updated_at DESC
         LIMIT 25`
      : `SELECT d.id, d.status, d.primary_user_id, d.effective_start_at, d.effective_end_at,
                d.allowed_actions,
                COALESCE(
                  jsonb_agg(
                    jsonb_build_object(
                      'document_type', s.document_type,
                      'signatory_role', s.signatory_role
                    )
                  ) FILTER (WHERE s.id IS NOT NULL),
                  '[]'::jsonb
                ) AS scopes
         FROM docutracker_oic_designations d
         LEFT JOIN docutracker_oic_designation_scopes s ON s.designation_id = d.id
         WHERE d.alternate_user_id = $1::uuid
         GROUP BY d.id
         ORDER BY d.updated_at DESC
         LIMIT 25`,
    [alternateUserId]
  );
  const rows = rowsRes.rows || [];
  if (!rows.length) {
    return {
      code: 'backup_requires_oic',
      message:
        'An approved and active OIC designation is required to act as the backup assignee for this workflow step.',
    };
  }

  const now = new Date();
  const matchesStep = (d) => {
    if (primaryUserId && !sameEntityId(d.primary_user_id, primaryUserId)) return false;
    const list = Array.isArray(d.scopes) ? d.scopes : [];
    return list.some(
      (s) =>
        String(s.document_type) === String(documentType) &&
        ((workflowStepId && sameEntityId(s.workflow_step_id, workflowStepId)) ||
          (stepRole && String(s.signatory_role) === stepRole))
    );
  };

  const stepMatched = rows.filter(matchesStep);
  if (stepMatched.length) {
    for (const d of stepMatched) {
      const eff = computeEffectiveStatus(d, now);
      if (eff === 'active') {
        const acts = Array.isArray(d.allowed_actions) ? d.allowed_actions : [];
        if (action && !acts.includes(action)) {
          return {
            code: 'oic_action_not_allowed',
            message: `Your active OIC designation does not permit "${action}" on this workflow step.`,
          };
        }
      }
    }
    const statuses = stepMatched.map((d) => computeEffectiveStatus(d, now));
    if (statuses.includes('pending_verification')) {
      return {
        code: 'oic_pending_verification',
        message:
          'Your OIC designation for this workflow step is pending verification and is not yet active.',
      };
    }
    if (statuses.includes('scheduled')) {
      return {
        code: 'oic_scheduled',
        message:
          'Your OIC designation for this workflow step is scheduled and has not yet reached its effective start date.',
      };
    }
    if (statuses.includes('expired')) {
      return {
        code: 'oic_expired',
        message: 'Your temporary signing and workflow authority has expired.',
      };
    }
    if (statuses.includes('revoked')) {
      return {
        code: 'oic_revoked',
        message: 'Your temporary OIC authority for this workflow step has been revoked.',
      };
    }
  }

  // Alternate holds an active OIC designation, but for a DIFFERENT workflow step / legacy wildcard scope
  const activeRows = rows.filter((d) => computeEffectiveStatus(d, now) === 'active');
  if (activeRows.length) {
    const hasLegacyWildcardOnly = activeRows.some((d) => {
      const list = Array.isArray(d.scopes) ? d.scopes : [];
      return (
        list.length > 0 &&
        list.every((s) => !s.workflow_step_id && String(s.signatory_role || '') === '*')
      );
    });
    return {
      code: 'oic_scope_mismatch',
      message: hasLegacyWildcardOnly
        ? 'Your OIC designation uses a legacy broad scope without an approved workflow step assignment. Create and verify a step-specific OIC designation for this workflow step.'
        : 'Your OIC designation does not authorize this workflow step.',
    };
  }
  const hasOtherExpired = rows.some((d) => computeEffectiveStatus(d, now) === 'expired');
  if (hasOtherExpired) {
    return {
      code: 'oic_expired',
      message: 'Your temporary signing and workflow authority has expired.',
    };
  }

  return {
    code: 'backup_requires_oic',
    message:
      'An approved and active OIC designation is required to act as the backup assignee for this workflow step.',
  };
}

/**
 * Lists published workflows and their enabled specific-user steps (with
 * configured Primary and Backup Assignees, signature policy, and allowed
 * actions) so the OIC Designation form derives scopes strictly from published
 * workflow definitions.
 */
async function listPublishedWorkflowScopesForOic(
  db,
  user,
  { includeAllVersions = false } = {}
) {
  const [canManage, canVerify] = await Promise.all([
    canManageOicDesignations(db, user),
    canVerifyOicDesignations(db, user),
  ]);
  const isAdmin = String(user?.role || '').toLowerCase() === 'admin';
  if (!canManage && !canVerify && !isAdmin) {
    throw serviceError(
      'FORBIDDEN',
      'You are not authorized to inspect workflow scopes for OIC designations.',
      403
    );
  }
  const { normalizeStepSignaturePolicy } = require('./docutrackerPhysicalSignatureService');

  const versionsRes = await db.query(
    includeAllVersions
      ? `SELECT v.document_type,
                COALESCE(dt.display_name, v.document_type) AS document_type_label,
                v.version AS workflow_version,
                v.steps AS version_steps,
                (v.version = latest.max_version) AS is_latest
         FROM docutracker_routing_config_versions v
         JOIN (
           SELECT document_type, MAX(version) AS max_version
           FROM docutracker_routing_config_versions
           GROUP BY document_type
         ) latest ON latest.document_type = v.document_type
         LEFT JOIN docutracker_document_types dt ON dt.document_type = v.document_type
         ORDER BY v.document_type ASC, v.version DESC`
      : `SELECT v.document_type,
                COALESCE(dt.display_name, v.document_type) AS document_type_label,
                v.version AS workflow_version,
                v.steps AS version_steps,
                true AS is_latest
         FROM docutracker_routing_config_versions v
         JOIN (
           SELECT document_type, MAX(version) AS max_version
           FROM docutracker_routing_config_versions
           GROUP BY document_type
         ) latest ON latest.document_type = v.document_type AND latest.max_version = v.version
         LEFT JOIN docutracker_document_types dt ON dt.document_type = v.document_type
         ORDER BY v.document_type ASC`
  );

  const versions = versionsRes.rows || [];
  if (!versions.length) return [];

  const stepsRes = await db.query(
    `SELECT s.id AS step_id,
            s.document_type,
            s.workflow_version,
            s.step_order,
            s.label,
            s.enabled,
            s.assignee_source,
            s.department_id,
            dep.name AS department_name,
            COALESCE(
              jsonb_agg(
                jsonb_build_object(
                  'user_id', a.user_id,
                  'full_name', u.full_name,
                  'is_primary', a.is_primary,
                  'backup_rank', a.backup_rank,
                  'is_enabled', a.is_enabled,
                  'allowed_actions', a.allowed_actions
                )
                ORDER BY a.is_primary DESC, a.backup_rank ASC NULLS LAST, u.full_name NULLS LAST
              ) FILTER (WHERE a.id IS NOT NULL AND a.is_enabled = true AND COALESCE(u.is_active, true) = true),
              '[]'::jsonb
            ) AS assignees
     FROM docutracker_workflow_steps s
     LEFT JOIN departments dep ON dep.id = s.department_id
     LEFT JOIN docutracker_workflow_step_assignees a ON a.step_id = s.id
     LEFT JOIN users u ON u.id = a.user_id
     WHERE s.enabled = true
     GROUP BY s.id, dep.name
     ORDER BY s.document_type ASC, s.workflow_version DESC, s.step_order ASC`
  );

  const stepsByKey = new Map();
  for (const row of stepsRes.rows || []) {
    const key = `${row.document_type}::${row.workflow_version}`;
    const list = stepsByKey.get(key) || [];
    list.push(row);
    stepsByKey.set(key, list);
  }

  return versions.map((v) => {
    const key = `${v.document_type}::${v.workflow_version}`;
    const versionSteps = Array.isArray(v.version_steps) ? v.version_steps : [];
    const normSteps = (stepsByKey.get(key) || []).map((s) => {
      const jsonStep =
        versionSteps.find(
          (js) => Number(js.step_order ?? js.stepOrder) === Number(s.step_order)
        ) || {};
      const sigPolicy = normalizeStepSignaturePolicy(jsonStep);
      const assignees = Array.isArray(s.assignees) ? s.assignees : [];
      const primary = assignees.find((a) => a.is_primary === true) || null;
      const backups = assignees.filter((a) => a.is_primary === false);
      const stepAllowedActions =
        Array.isArray(primary?.allowed_actions) && primary.allowed_actions.length
          ? primary.allowed_actions
          : Array.isArray(jsonStep.allowed_actions) && jsonStep.allowed_actions.length
            ? jsonStep.allowed_actions
            : ['approve', 'forward', 'return', 'reject'];
      const permittedOicActions = [...stepAllowedActions];
      if (['in_app', 'either', 'both'].includes(sigPolicy.signature_policy)) {
        permittedOicActions.push('sign_in_app');
      }
      if (['physical', 'either', 'both'].includes(sigPolicy.signature_policy)) {
        permittedOicActions.push('sign_physical');
      }
      return {
        workflow_step_id: s.step_id,
        document_type: s.document_type,
        workflow_version: Number(s.workflow_version),
        step_order: Number(s.step_order),
        label: s.label || `Step ${s.step_order}`,
        assignee_source: s.assignee_source || 'specific_users',
        department_id: s.department_id || null,
        department_name: s.department_name || null,
        signature_policy: sigPolicy.signature_policy,
        requires_physical_receipt:
          jsonStep.requires_physical_receipt === true ||
          jsonStep.requiresPhysicalReceipt === true,
        primary_assignee: primary
          ? { user_id: primary.user_id, full_name: primary.full_name || null }
          : null,
        backup_assignees: backups.map((b) => ({
          user_id: b.user_id,
          full_name: b.full_name || null,
          backup_rank: b.backup_rank != null ? Number(b.backup_rank) : null,
        })),
        allowed_actions: stepAllowedActions,
        permitted_oic_actions: [...new Set(permittedOicActions)],
      };
    });
    return {
      document_type: v.document_type,
      document_type_label: v.document_type_label || v.document_type,
      workflow_version: Number(v.workflow_version),
      is_latest: v.is_latest === true,
      steps: normSteps,
    };
  });
}

/**
 * Compact read-only OIC status summary for one published workflow step
 * (displayed informatively inside the Workflow Step Editor).
 */
async function getWorkflowStepOicStatusSummary(db, user, stepId) {
  if (!isUuid(stepId)) {
    throw serviceError('VALIDATION', 'Invalid workflow step ID.', 400);
  }
  const isAdmin = String(user?.role || '').toLowerCase() === 'admin';
  const [canManage, canVerify] = isAdmin
    ? [true, true]
    : await Promise.all([
        canManageOicDesignations(db, user),
        canVerifyOicDesignations(db, user),
      ]);
  if (!isAdmin && !canManage && !canVerify) {
    throw serviceError('FORBIDDEN', 'Not authorized to inspect step OIC status.', 403);
  }
  if (!(await hasOicDesignationSchema(db))) {
    return { status: 'none', step_id: stepId, designation: null };
  }

  const stepRes = await db.query(
    `SELECT s.id, s.document_type, s.workflow_version, s.step_order, s.label
     FROM docutracker_workflow_steps s
     WHERE s.id = $1::uuid
     LIMIT 1`,
    [stepId]
  );
  const step = stepRes.rows?.[0];
  if (!step) throw serviceError('NOT_FOUND', 'Workflow step not found.', 404);

  const assigneesRes = await db.query(
    `SELECT user_id, is_primary, is_enabled
     FROM docutracker_workflow_step_assignees
     WHERE step_id = $1::uuid AND is_enabled = true`,
    [stepId]
  );
  const primary = (assigneesRes.rows || []).find((a) => a.is_primary === true);
  const backupIds = new Set(
    (assigneesRes.rows || [])
      .filter((a) => a.is_primary === false)
      .map((a) => String(a.user_id))
  );
  if (!primary || !backupIds.size) {
    return { status: 'none', step_id: stepId, designation: null };
  }

  const stepRole = workflowStepRoleKey(stepId);
  const stepScopeSchema = await hasOicStepScopeSchema(db);
  const rowsRes = await db.query(
    stepScopeSchema
      ? `SELECT d.id, d.version_no, d.status, d.primary_user_id, d.alternate_user_id,
                d.acting_title, d.memo_number, d.effective_start_at, d.effective_end_at,
                d.allowed_actions, d.primary_authority_mode,
                au.full_name AS alternate_user_name,
                EXISTS (
                  SELECT 1 FROM docutracker_oic_designation_scopes s
                  WHERE s.designation_id = d.id
                    AND (s.workflow_step_id = $3::uuid OR s.signatory_role = $4)
                ) AS matches_this_step
         FROM docutracker_oic_designations d
         LEFT JOIN users au ON au.id = d.alternate_user_id
         WHERE d.primary_user_id = $1::uuid
           AND d.alternate_user_id = ANY($2::uuid[])
         ORDER BY d.updated_at DESC
         LIMIT 15`
      : `SELECT d.id, d.version_no, d.status, d.primary_user_id, d.alternate_user_id,
                d.acting_title, d.memo_number, d.effective_start_at, d.effective_end_at,
                d.allowed_actions, d.primary_authority_mode,
                au.full_name AS alternate_user_name,
                EXISTS (
                  SELECT 1 FROM docutracker_oic_designation_scopes s
                  WHERE s.designation_id = d.id
                    AND s.signatory_role = $3
                ) AS matches_this_step
         FROM docutracker_oic_designations d
         LEFT JOIN users au ON au.id = d.alternate_user_id
         WHERE d.primary_user_id = $1::uuid
           AND d.alternate_user_id = ANY($2::uuid[])
         ORDER BY d.updated_at DESC
         LIMIT 15`,
    stepScopeSchema
      ? [primary.user_id, [...backupIds], stepId, stepRole]
      : [primary.user_id, [...backupIds], stepRole]
  );

  const rows = rowsRes.rows || [];
  if (!rows.length) {
    return { status: 'none', step_id: stepId, designation: null };
  }

  const now = new Date();
  const priority = {
    active: 1,
    scheduled: 2,
    pending_verification: 3,
    expired: 4,
    revoked: 5,
    rejected: 6,
    draft: 7,
  };
  const matched = rows
    .filter((r) => r.matches_this_step === true)
    .map((r) => ({ ...r, effective_status: computeEffectiveStatus(r, now) }))
    .sort(
      (a, b) =>
        (priority[a.effective_status] || 99) - (priority[b.effective_status] || 99)
    );

  if (matched.length) {
    const top = matched[0];
    return {
      status: top.effective_status,
      step_id: stepId,
      step_label: step.label || `Step ${step.step_order}`,
      designation: {
        id: top.id,
        version_no: Number(top.version_no || 1),
        alternate_user_id: top.alternate_user_id,
        alternate_user_name: top.alternate_user_name || null,
        acting_title: top.acting_title,
        memo_number: top.memo_number,
        effective_start_at: top.effective_start_at,
        effective_end_at: top.effective_end_at,
        allowed_actions: Array.isArray(top.allowed_actions) ? top.allowed_actions : [],
        primary_authority_mode: top.primary_authority_mode,
      },
    };
  }

  const otherActive = rows.find((r) => computeEffectiveStatus(r, now) === 'active');
  if (otherActive) {
    return {
      status: 'scope_mismatch',
      step_id: stepId,
      step_label: step.label || `Step ${step.step_order}`,
      designation: null,
    };
  }
  return { status: 'none', step_id: stepId, designation: null };
}

/**
 * Lists active verified OIC scopes for `alternateUserId` (used for inbox
 * visibility and Required Actions). Includes exact `workflow_step_id` when set.
 */
async function listActiveDelegatedScopesForAlternate(db, alternateUserId) {
  if (!isUuid(alternateUserId)) return [];
  if (!(await hasOicDesignationSchema(db))) return [];
  const stepScopeSchema = await hasOicStepScopeSchema(db);
  const res = await db.query(
    stepScopeSchema
      ? `SELECT d.id AS designation_id, d.version_no, d.primary_user_id,
                pu.full_name AS primary_user_name,
                d.acting_title, d.memo_number, d.effective_end_at, d.allowed_actions,
                s.document_type, s.signatory_role,
                s.scope_type, s.workflow_version, s.workflow_step_id,
                s.step_order_snapshot, s.step_label_snapshot
         FROM docutracker_oic_designations d
         JOIN docutracker_oic_designation_scopes s ON s.designation_id = d.id
         JOIN users au ON au.id = d.alternate_user_id
         LEFT JOIN users pu ON pu.id = d.primary_user_id
         WHERE d.alternate_user_id = $1::uuid
           AND d.status = 'approved'
           AND d.effective_start_at <= now()
           AND d.effective_end_at > now()
           AND s.is_approved_active = true
           AND s.signatory_role <> '*'
           AND COALESCE(au.is_active, true) = true
           AND COALESCE(au.employment_status, 'active') = 'active'`
      : `SELECT d.id AS designation_id, d.version_no, d.primary_user_id,
                pu.full_name AS primary_user_name,
                d.acting_title, d.memo_number, d.effective_end_at, d.allowed_actions,
                s.document_type, s.signatory_role
         FROM docutracker_oic_designations d
         JOIN docutracker_oic_designation_scopes s ON s.designation_id = d.id
         JOIN users au ON au.id = d.alternate_user_id
         LEFT JOIN users pu ON pu.id = d.primary_user_id
         WHERE d.alternate_user_id = $1::uuid
           AND d.status = 'approved'
           AND d.effective_start_at <= now()
           AND d.effective_end_at > now()
           AND s.is_approved_active = true
           AND COALESCE(au.is_active, true) = true
           AND COALESCE(au.employment_status, 'active') = 'active'`,
    [alternateUserId]
  );
  return (res.rows || []).map((row) => {
    const parsedStepId =
      row.workflow_step_id || extractWorkflowStepIdFromRole(row.signatory_role);
    return {
      ...row,
      scope_type: row.scope_type || (parsedStepId ? 'workflow_step' : 'signatory_role'),
      workflow_step_id: parsedStepId || null,
      workflow_version:
        row.workflow_version != null ? Number(row.workflow_version) : null,
      step_order_snapshot:
        row.step_order_snapshot != null ? Number(row.step_order_snapshot) : null,
      step_label_snapshot: row.step_label_snapshot || null,
    };
  });
}

module.exports = {
  ALLOWED_OIC_ACTIONS,
  WORKFLOW_STEP_ROLE_PREFIX,
  workflowStepRoleKey,
  extractWorkflowStepIdFromRole,
  buildDocuTrackerSigningBinding,
  hasOicDesignationSchema,
  hasOicStepScopeSchema,
  canManageOicDesignations,
  canVerifyOicDesignations,
  canReadDesignationMemo,
  parseEffectiveWindow,
  computeEffectiveStatus,
  getMyOicState,
  listOicDesignations,
  listEligibleMemoranda,
  listPublishedWorkflowScopesForOic,
  getWorkflowStepOicStatusSummary,
  createOicDesignation,
  verifyOicDesignation,
  rejectOicDesignation,
  revokeOicDesignation,
  cancelOicDesignation,
  getAuthorizedMemorandumDownload,
  findActiveOicDesignationForAction,
  findActiveOicDesignationForStep,
  validateAndBuildWorkflowStepScopes,
  diagnoseOicBlockReason,
  findPrimarySuspensionOic,
  listActiveDelegatedScopesForAlternate,
  appendOicEvent,
};
