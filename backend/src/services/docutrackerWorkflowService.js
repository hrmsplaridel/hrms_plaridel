const crypto = require('crypto');
const { normalizeStatus, mapDocumentRow } = require('./docutrackerDocumentMapper');
const { loadCurrentAttachment, hasOtherFileReferences } = require('./docutrackerAttachmentStorage');
const { sameEntityId } = require('../utils/sameEntityId');
const { todayInHrmsTimezone } = require('../utils/dateRangeParser');
const { resolveActiveMayor } = require('./officialSignatoryService');
const { ensureTrainingDailyReportColumns } = require('../utils/trainingDailyReportSchema');
const {
  GENERAL_PERMISSION_ACTIONS,
  PHYSICAL_CUSTODY_ACTIONS,
  RELEASE_ACTION,
} = require('./docutrackerSystemAccessActions');
const {
  getEmployeeDepartmentForDate,
  resolveDepartmentReviewers,
} = require('./departmentReviewerService');
const { snapshotFromTypeDefault, snapshotFromPublishedWorkflow } = require('./docutrackerPrintSnapshot');
const { LEVELS, classificationOf, isProtectedDocument, canTightenClassification, projectDocumentHistory } =
  require('./docutrackerConfidentiality');
const { writeGovernanceAudit } = require('./docutrackerGovernanceAudit');

const DYNAMIC_DEPARTMENT_ASSIGNEE_SOURCES = new Set([
  'department_reviewers',
  'submitter_department_reviewers',
  'final_hr_reviewers',
  'active_mayor',
]);

function isDynamicDepartmentAssigneeSource(source) {
  return DYNAMIC_DEPARTMENT_ASSIGNEE_SOURCES.has(
    String(source || '').trim().toLowerCase()
  );
}

const VALID_STATUSES = new Set([
  'draft',
  'pending',
  'in_review',
  'approved',
  'rejected',
  'returned',
  'forwarded', // legacy DB values; normalizeStatus maps to in_review
  'overdue',
  'escalated',
  'cancelled',
]);

const TERMINAL_STATUSES = new Set(['approved', 'rejected', 'cancelled']);
const DOC_ACTIONS = new Set([
  'view',
  'create',
  'create_draft',
  'edit_own_draft',
  'delete_own_draft',
  'edit',
  'download',
  'delete',
  'return',
  'forward',
  'approve',
  'reject',
  'submit',
  RELEASE_ACTION,
]);
// Overdue is still "at holder / active review" — same holder actions as in_review / escalated.
const TRANSITION_ALLOWED_FROM = {
  submit: new Set(['draft', 'pending']),
  forward: new Set(['in_review', 'returned', 'escalated', 'overdue']),
  approve: new Set(['in_review', 'returned', 'escalated', 'overdue']),
  reject: new Set(['in_review', 'returned', 'escalated', 'overdue']),
  return: new Set(['in_review', 'returned', 'escalated', 'overdue']),
};

const RECOVERABLE_WORKFLOW_STATUSES = new Set([
  'in_review',
  'returned',
  'escalated',
  'overdue',
]);

let usersOfficeColumnReady = null;
let docutrackerDocumentFilesTableReady = null;

async function hasUsersOfficeIdColumn(client) {
  if (usersOfficeColumnReady !== null) return usersOfficeColumnReady;
  const result = await client.query(
    `SELECT 1
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'users'
       AND column_name = 'office_id'
     LIMIT 1`
  );
  usersOfficeColumnReady = result.rowCount > 0;
  return usersOfficeColumnReady;
}

async function hasDocutrackerDocumentFilesTable(client) {
  if (docutrackerDocumentFilesTableReady !== null) return docutrackerDocumentFilesTableReady;
  const result = await client.query(
    `SELECT 1
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = 'docutracker_document_files'
     LIMIT 1`
  );
  docutrackerDocumentFilesTableReady = result.rowCount > 0;
  return docutrackerDocumentFilesTableReady;
}

async function recordInitialDocumentFile(
  client,
  {
    documentId,
    fileName,
    filePath,
    uploadedBy,
    mimeType = null,
    fileSize = null,
    checksum = null,
    fileKind = 'attachment',
  }
) {
  if (!documentId || !fileName || !filePath) return;
  if (!(await hasDocutrackerDocumentFilesTable(client))) {
    throw Object.assign(new Error('DocuTracker attachment records are unavailable.'), { code: 'UNAVAILABLE' });
  }
  const includeKind = await hasDynamicSignatureSchema(client);
  if (includeKind) {
    await client.query(
      `INSERT INTO docutracker_document_files
         (document_id, file_name, file_path, mime_type, file_size, checksum, version, uploaded_by, is_current, file_kind)
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7, true, $8)
       ON CONFLICT (document_id, file_name, version)
       DO UPDATE SET
         file_path = EXCLUDED.file_path,
         mime_type = COALESCE(EXCLUDED.mime_type, docutracker_document_files.mime_type),
         file_size = COALESCE(EXCLUDED.file_size, docutracker_document_files.file_size),
         checksum = COALESCE(EXCLUDED.checksum, docutracker_document_files.checksum),
         uploaded_by = COALESCE(EXCLUDED.uploaded_by, docutracker_document_files.uploaded_by),
         file_kind = EXCLUDED.file_kind,
         is_current = true`,
      [
        documentId,
        fileName,
        filePath,
        mimeType || null,
        fileSize != null ? Number(fileSize) : null,
        checksum || null,
        uploadedBy || null,
        fileKind,
      ]
    );
    return;
  }
  await client.query(
    `INSERT INTO docutracker_document_files
       (document_id, file_name, file_path, mime_type, file_size, checksum, version, uploaded_by, is_current)
     VALUES ($1, $2, $3, $4, $5, $6, 1, $7, true)
     ON CONFLICT (document_id, file_name, version)
     DO UPDATE SET
       file_path = EXCLUDED.file_path,
       mime_type = COALESCE(EXCLUDED.mime_type, docutracker_document_files.mime_type),
       file_size = COALESCE(EXCLUDED.file_size, docutracker_document_files.file_size),
       checksum = COALESCE(EXCLUDED.checksum, docutracker_document_files.checksum),
       uploaded_by = COALESCE(EXCLUDED.uploaded_by, docutracker_document_files.uploaded_by),
       is_current = true`,
    [
      documentId,
      fileName,
      filePath,
      mimeType || null,
      fileSize != null ? Number(fileSize) : null,
      checksum || null,
      uploadedBy || null,
    ]
  );
}

/**
 * Next step owned by the L&D source module. Only admins act on these records
 * (L&D report review is an admin-only route); DocuTracker links to the module
 * and never transitions the record itself.
 */
function sourceModuleActionForRow(row, user) {
  const role = String(user?.role || '').trim().toLowerCase();
  if (role !== 'admin') return null;
  const status = String(row.source_status || '').trim().toLowerCase();
  if (
    row.source_module === 'ld' &&
    row.source_table === 'training_daily_reports' &&
    status === 'submitted'
  ) {
    return { action: 'review_report_in_ld', label: 'Review training report in L&D' };
  }
  return null;
}

function sourceActionForRow(row, user) {
  if (row.source_module === 'dtr' && row.source_table === 'locator_slips') {
    if (sameEntityId(row.source_owner_id,user?.id)) {
      return row.source_status==='returned_for_correction'
        ? {action:'update_locator_in_dtr',label:'Correct and resubmit in Locator'} : null;
    }
    if (row.viewer_can_review === true && ['pending','pending_hr','pending_department_head','pending_mayor'].includes(row.source_status)) {
      return {action:'review_locator_in_dtr',label:'Review in Locator'};
    }
    return null;
  }
  if (row.source_module === 'ld') {
    return sourceModuleActionForRow(row, user);
  }
  if (row.source_module !== 'dtr' || row.source_table !== 'leave_requests') {
    return null;
  }

  const status = String(row.source_status || '').trim().toLowerCase();
  const viewerId = String(user?.id || '').trim();
  const role = String(user?.role || '').trim().toLowerCase();
  const isOwner = sameEntityId(row.source_owner_id, viewerId);
  const isDepartmentReviewer =
    sameEntityId(row.assigned_department_head_id, viewerId) ||
    row.viewer_is_department_reviewer === true;
  const isHrOrAdmin = role === 'hr' || role === 'admin';

  if (isOwner && status === 'draft') {
    return {
      action: 'complete_in_dtr',
      label: 'Complete and submit in DTR',
    };
  }
  if (isOwner && status === 'returned') {
    return {
      action: 'update_in_dtr',
      label: 'Update and resubmit in DTR',
    };
  }
  if (isDepartmentReviewer && status === 'pending_department_head') {
    return {
      action: 'department_review_in_dtr',
      label: 'Sign here, then review in DTR',
    };
  }
  if (isHrOrAdmin && (status === 'pending_hr' || status === 'pending')) {
    return {
      action: 'hr_review_in_dtr',
      label: 'Sign here, then review in DTR',
    };
  }
  return null;
}

/**
 * An L&D report marked seen/reviewed is complete (mapped to approved) but was
 * never approved, so the Approved filter must not list it.
 */
function isReviewedSourceCompletion(row) {
  if (row?.source_module !== 'ld') return false;
  const status = String(row.source_status || '').toLowerCase().trim();
  return status === 'seen' || status === 'reviewed';
}

function mapSourceStatusToDocuTracker(sourceModule, sourceStatus, sourceTable = null) {
  const status = String(sourceStatus || '').toLowerCase().trim();
  if (!status) return 'pending';
  if (sourceModule === 'dtr' && sourceTable === 'locator_slips') {
    if (status==='revoked') return 'cancelled';
    if (status==='returned_for_correction') return 'returned';
    if (['pending','pending_hr','pending_department_head','pending_mayor'].includes(status)) return 'in_review';
  }

  if (sourceModule === 'ld') {
    // L&D's only review action is the admin "Mark as Seen", which the L&D
    // module shows as "Reviewed" and which ends the report's workflow.
    if (status === 'seen' || status === 'reviewed' || status === 'approved') {
      return 'approved';
    }
    if (status === 'needs_revision') return 'returned';
    return 'pending';
  }

  if (sourceModule === 'dtr') {
    if (status === 'approved') return 'approved';
    if (status === 'returned') return 'returned';
    if (
      status === 'rejected' ||
      status === 'rejected_by_department_head' ||
      status === 'rejected_by_hr'
    ) {
      return 'rejected';
    }
    if (status === 'cancelled') return 'cancelled';
    if (
      status === 'pending_department_head' ||
      status === 'pending_hr'
    ) {
      return 'in_review';
    }
    return 'pending';
  }

  return 'pending';
}

/** Deepest list offset served; bounds the native rows fetched for a merged page. */
const MAX_LIST_OFFSET = 10000;

function parseLimitOffset(filters = {}) {
  const limitVal = Number.isNaN(Number(filters.limit)) ? 50 : Math.min(Number(filters.limit), 200);
  const offsetVal = Number.isNaN(Number(filters.offset)) ? 0 : Math.max(Number(filters.offset), 0);
  return { limitVal, offsetVal };
}

function matchesTextFilter(value, q) {
  if (!q) return true;
  return String(value || '').toLowerCase().includes(q);
}

async function listSourceBackedDocuments(pool, user, filters = {}) {
  const sourceWarnings = [];
  const safeSourceQuery = async (label, sql, params = []) => {
    try {
      const result = await pool.query(sql, params);
      return result.rows || [];
    } catch (error) {
      // Keep DocuTracker usable even when some source-module tables
      // are not yet initialized in a given environment.
      if (error?.code === '42P01') {
        console.warn(`[docutracker source] skipped missing table for ${label}: ${error.message}`);
        sourceWarnings.push(`Source module data unavailable: ${label} table is missing.`);
        return [];
      }
      throw error;
    }
  };

  const sourceModuleFilter = String(filters.sourceModule || '').toLowerCase().trim();
  const typeFilter = String(filters.type || '').toLowerCase().trim();
  const allowedByType = typeFilter && typeFilter !== 'all' ? new Set([typeFilter]) : null;
  const allowedByModule =
    sourceModuleFilter && sourceModuleFilter !== 'all' ? new Set([sourceModuleFilter]) : null;
  const moduleViewPermissionCache = new Map();

  const canViewModule = async (moduleName) => {
    if (user.role === 'admin') return true;
    if (moduleViewPermissionCache.has(moduleName)) {
      return moduleViewPermissionCache.get(moduleName) === true;
    }
    const allowed = await canUserPerformTypeAction(pool, {
      user,
      documentType: moduleName,
      action: 'view',
    });
    moduleViewPermissionCache.set(moduleName, allowed === true);
    return allowed === true;
  };

  const shouldInclude = (moduleName) => {
    if (allowedByType && !allowedByType.has(moduleName)) return false;
    if (allowedByModule && !allowedByModule.has(moduleName)) return false;
    return true;
  };

  const pieces = [];
  if (shouldInclude('ld') && (await canViewModule('ld'))) {
    await ensureTrainingDailyReportColumns(pool);
    const ldParams = [];
    const ldWhere = ['r.deleted_at IS NULL'];
    if (user.role !== 'admin') {
      ldWhere.push(`r.employee_id = $${ldParams.length + 1}`);
      ldParams.push(user.id);
    }
    const ldRows = await safeSourceQuery(
      'ld.training_daily_reports',
      `SELECT
         r.id::text AS source_record_id,
         'ld'::text AS source_module,
         'training_daily_reports'::text AS source_table,
         r.title AS source_title,
         COALESCE(NULLIF(r.description, ''), 'Training daily report submission') AS description,
         r.employee_id::text AS created_by,
         u.full_name AS creator_name,
         r.submitted_at AS created_at,
         r.updated_at AS updated_at,
         r.status AS source_status
       FROM training_daily_reports r
       JOIN users u ON u.id = r.employee_id
       WHERE ${ldWhere.join(' AND ')}`,
      ldParams
    );
    pieces.push(...ldRows);
  }

  if (shouldInclude('dtr') && (await canViewModule('dtr'))) {
    const otParams = [];
    const otWhere = ['1=1'];
    if (user.role !== 'admin') {
      otWhere.push(`o.employee_id = $${otParams.length + 1}`);
      otParams.push(user.id);
    }
    const otRows = await safeSourceQuery(
      'dtr.overtime_requests',
      `SELECT
         o.id::text AS source_record_id,
         'dtr'::text AS source_module,
         'overtime_requests'::text AS source_table,
         ('Overtime ' || to_char(o.ot_date, 'YYYY-MM-DD')) AS source_title,
         COALESCE(NULLIF(o.reason, ''), 'Overtime request') AS description,
         o.employee_id::text AS created_by,
         u.full_name AS creator_name,
         o.created_at AS created_at,
         o.updated_at AS updated_at,
         o.status AS source_status
       FROM overtime_requests o
       JOIN users u ON u.id = o.employee_id
       WHERE ${otWhere.join(' AND ')}`,
      otParams
    );
    pieces.push(...otRows);

    const leaveRows = await safeSourceQuery(
      'dtr.leave_requests',
      `SELECT
         l.id::text AS source_record_id,
         'dtr'::text AS source_module,
         'leave_requests'::text AS source_table,
         (
           'Leave ' ||
           to_char(l.start_date, 'YYYY-MM-DD') ||
           CASE
             WHEN l.end_date IS NOT NULL AND l.end_date <> l.start_date
               THEN ' to ' || to_char(l.end_date, 'YYYY-MM-DD')
             ELSE ''
           END
         ) AS source_title,
         COALESCE(NULLIF(l.reason, ''), 'Leave request') AS description,
         COALESCE(l.user_id::text, l.employee_id::text) AS created_by,
         u.full_name AS creator_name,
         l.created_at AS created_at,
         l.updated_at AS updated_at,
         l.status AS source_status,
         COALESCE(l.user_id, l.employee_id)::text AS source_owner_id,
         l.assigned_department_head_id::text AS assigned_department_head_id,
         EXISTS (
           SELECT 1
           FROM leave_request_department_reviewers current_reviewer
           WHERE current_reviewer.leave_request_id = l.id
             AND current_reviewer.reviewer_id = $1::uuid
         ) AS viewer_is_department_reviewer
       FROM leave_requests l
       JOIN users u ON u.id = COALESCE(l.user_id, l.employee_id)
       WHERE l.discarded_at IS NULL
         AND ${
         user.role === 'admin' || user.role === 'hr'
           ? '1=1'
           : `(
               l.user_id = $1::uuid
               OR l.employee_id = $1::uuid
               OR l.assigned_department_head_id = $1::uuid
               OR EXISTS (
                 SELECT 1
                 FROM leave_request_department_reviewers lrr
                 WHERE lrr.leave_request_id = l.id
                   AND lrr.reviewer_id = $1::uuid
               )
               OR EXISTS (
                 SELECT 1
                 FROM leave_request_history lrh
                 WHERE lrh.leave_request_id = l.id
                   AND lrh.acted_by = $1::uuid
                   AND lrh.action IN (
                     'department_head_approved',
                     'department_head_rejected',
                     'department_head_returned'
                   )
               )
             )`
       }`,
      [user.id]
    );
    pieces.push(...leaveRows);
    if (!filters.sourceTable || filters.sourceTable === 'locator_slips') {
      try {
        pieces.push(...await require('./docutrackerLocatorSourceWorkflowService').listLocatorSourceRows(pool,user));
      } catch (error) {
        if (error?.code !== '42P01') throw error;
        sourceWarnings.push('Source module data unavailable: dtr.locator_slips table is missing.');
      }
    }
  }
  // Recruitment records stay in RSP. RSP forms reach DocuTracker only as
  // signature requests (docutrackerRspSignatureService), never as list rows.

  const q = String(filters.q || '').toLowerCase().trim();
  const statusFilter = normalizeStatus(filters.status);

  const rows = pieces
    .map((row) => {
      const mappedStatus = mapSourceStatusToDocuTracker(row.source_module, row.source_status, row.source_table);
      const sourceAction = sourceActionForRow(row, user);
      const viewerId = String(user?.id || '').trim();
      const role = String(user?.role || '').trim().toLowerCase();
      const isDepartmentReviewer =
        sameEntityId(row.assigned_department_head_id, viewerId) ||
        row.viewer_is_department_reviewer === true;
      const isHrOrAdmin = role === 'hr' || role === 'admin';
      // Keep leave (and similar) visible for reviewers after they sign/act so
      // the card does not vanish from Required actions while admins still see it.
      const viewerParticipatedInSource =
        row.viewer_participated_in_source === true || row.source_table === 'leave_requests' &&
        (isDepartmentReviewer ||
          (isHrOrAdmin &&
            ['pending_hr', 'pending', 'approved', 'rejected', 'returned'].includes(
              String(row.source_status || '').toLowerCase()
            )));
      return {
        id: `source:${row.source_module}:${row.source_record_id}`,
        document_number: null,
        document_type: row.source_module,
        title: row.source_title || 'Source document',
        description: row.description || null,
        source_module: row.source_module,
        source_table: row.source_table,
        source_record_id: row.source_record_id,
        source_title: row.source_title || null,
        source_status: row.source_status || null,
        source_action: sourceAction?.action || null,
        source_action_label: sourceAction?.label || null,
        file_path: null,
        file_name: null,
        created_by: row.created_by,
        creator_name: row.creator_name || null,
        current_holder_id: null,
        current_step: null,
        status: mappedStatus,
        sent_time: null,
        deadline_time: null,
        reviewed_time: null,
        escalation_level: 0,
        needs_admin_intervention: false,
        source_only: true,
        viewer_participated_in_source: viewerParticipatedInSource,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    })
    .filter((row) => {
      if (filters.sourceTable && row.source_table !== filters.sourceTable) return false;
      if (filters.status && filters.status !== 'All' && VALID_STATUSES.has(statusFilter)) {
        if (normalizeStatus(row.status) !== statusFilter) return false;
        if (statusFilter === 'approved' && isReviewedSourceCompletion(row)) return false;
      }
      if (!q) return true;
      return (
        matchesTextFilter(row.title, q) ||
        matchesTextFilter(row.description, q) ||
        matchesTextFilter(row.source_title, q) ||
        matchesTextFilter(row.creator_name, q)
      );
    });
  return {
    rows,
    sourceWarnings: Array.from(new Set(sourceWarnings)),
  };
}

async function hasDynamicSignatureSchema(client) {
  try {
    const res = await client.query(
      `SELECT to_regclass('public.docutracker_physical_signatures') IS NOT NULL AS exists`
    );
    return res.rows?.[0]?.exists === true;
  } catch (_) {
    return false;
  }
}

async function rotateStepOccurrenceIfSupported(client, documentId, routingRecordId = null) {
  if (!(await hasDynamicSignatureSchema(client))) return null;
  const occurrenceId = crypto.randomUUID();
  await client.query(
    `UPDATE docutracker_documents
     SET current_step_occurrence_id = $2::uuid
     WHERE id = $1::uuid`,
    [documentId, occurrenceId]
  );
  if (routingRecordId) {
    await client.query(
      `UPDATE docutracker_routing_records
       SET occurrence_id = $2::uuid
       WHERE id = $1::uuid`,
      [routingRecordId, occurrenceId]
    );
  }
  return occurrenceId;
}

const {
  normalizeStepSignaturePolicy,
  evaluateWorkflowFormatCompatibility,
  evaluateStepSignatureFulfillment,
  hasUserPhysicallySignedStep,
} = require('./docutrackerPhysicalSignatureService');

function parseSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps
    .map((step) => {
      const sigPolicy = normalizeStepSignaturePolicy(step);
      return {
        step_order: Number(step.step_order ?? step.stepOrder ?? 0),
        assignee_type: String(step.assignee_type ?? step.assigneeType ?? '').trim().toLowerCase(),
        assignee_source: String(
          step.assignee_source ?? step.assigneeSource ?? 'specific_users'
        ).trim().toLowerCase(),
        role_id: step.role_id ?? step.roleId ?? null,
        department_id: step.department_id ?? step.departmentId ?? null,
        label: step.label ?? null,
        enabled: step.enabled !== false,
        deadline_hours:
          step.deadline_hours != null
            ? Number(step.deadline_hours)
            : step.deadlineHours != null
              ? Number(step.deadlineHours)
              : null,
        requires_signature: sigPolicy.requires_signature,
        signature_policy: sigPolicy.signature_policy,
        signature_evidence_policy: sigPolicy.signature_evidence_policy,
        requires_physical_receipt:
          step.requires_physical_receipt === true || step.requiresPhysicalReceipt === true,
        user_ids: Array.isArray(step.user_ids)
          ? step.user_ids
          : Array.isArray(step.userIds)
            ? step.userIds
            : [],
        allowed_actions: Array.isArray(step.allowed_actions)
          ? step.allowed_actions.map((action) => String(action).trim().toLowerCase())
          : Array.isArray(step.allowedActions)
            ? step.allowedActions.map((action) => String(action).trim().toLowerCase())
            : ['approve', 'forward', 'return', 'reject'],
      };
    })
    .filter((step) => step.step_order > 0)
    .sort((a, b) => a.step_order - b.step_order);
}

function validationError(message) {
  const err = new Error(message);
  err.code = 'VALIDATION';
  return err;
}

function forbiddenError(message = 'Permission denied') {
  const err = new Error(message);
  err.code = 'FORBIDDEN';
  return err;
}

function notFoundError(message = 'Resource not found') {
  const err = new Error(message);
  err.code = 'NOT_FOUND';
  return err;
}

function conflictError(message = 'Conflict') {
  const err = new Error(message);
  err.code = 'CONFLICT';
  return err;
}

function wrapDatabaseError(error, fallbackMessage) {
  if (!error) {
    const err = new Error(fallbackMessage);
    err.code = 'DB_FAILURE';
    return err;
  }
  if (typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)) {
    const err = new Error(fallbackMessage);
    err.code = 'DB_FAILURE';
    err.dbCode = error.code;
    err.cause = error;
    return err;
  }
  if (error.code) return error;
  const err = new Error(fallbackMessage);
  err.code = 'DB_FAILURE';
  err.cause = error;
  return err;
}

function ensureActionAllowedFromStatus(action, status) {
  const allowedFrom = TRANSITION_ALLOWED_FROM[action];
  if (!allowedFrom) return;
  if (!allowedFrom.has(status)) {
    throw validationError(
      userFacingValidationMessage(`${action} is not valid from status ${status}`)
    );
  }
}

function isDraftOrWipDocument(document, normalizedStatus = null) {
  if (!document) return false;
  const status = normalizedStatus || normalizeStatus(document.status);
  if (status === 'draft') return true;
  // Pending with no active assignment behaves as a WIP/draft.
  return (
    status === 'pending' &&
    !document.current_holder_id &&
    (document.current_step == null || Number(document.current_step) <= 0) &&
    !document.sent_time
  );
}

function isNativeDocuTrackerDocument(document) {
  const source = String(document?.source_module || document?.sourceModule || '').trim();
  return source.length === 0;
}

/** Native documents leave the editable draft once routing, a decision, or release begins. */
function nativeDocumentContentIsLocked(document) {
  if (!document || !isNativeDocuTrackerDocument(document)) return false;
  return !isDraftOrWipDocument(document);
}

function nativeDocumentContentLockMessage(document) {
  if (!nativeDocumentContentIsLocked(document)) return null;
  if (document.released_at || document.releasedAt) {
    return 'This released document is finalized and read-only.';
  }
  return 'This document is no longer a draft, so its content is read-only.';
}

function userFacingValidationMessage(message) {
  if (!message) return message;
  const noSteps = message.match(/Workflow config for '([^']+)' has no steps/);
  if (noSteps) {
    const typeLabel = noSteps[1];
    return (
      `The "${typeLabel}" workflow has no routing steps configured. ` +
      'An admin must open DocuTracker → Admin → Workflows, add at least one step with assignees, and save before documents can be forwarded, approved, rejected, or returned.'
    );
  }
  const badAction = message.match(/^(\w+) is not valid from status (\w+)$/);
  if (badAction) {
    const [, action, status] = badAction;
    if (action === 'submit' && status === 'overdue') {
      return (
        'Submit is not available while this document is overdue. ' +
        'Use Forward, Approve, Reject, or Return if you are the current reviewer, or ask an admin to reassign.'
      );
    }
    return `${action} is not allowed while the document is ${status.replaceAll('_', ' ')}.`;
  }
  return message;
}

function ensureValidWorkflowConfig(config, documentType) {
  if (!config) {
    throw validationError(
      userFacingValidationMessage(
        `Missing workflow config for document_type '${documentType}'`
      )
    );
  }
  const steps = parseSteps(config.steps || []);
  if (!steps.length) {
    throw validationError(
      userFacingValidationMessage(`Workflow config for '${documentType}' has no steps`)
    );
  }
  if (steps[0].step_order !== 1) {
    throw validationError(`Workflow config for '${documentType}' must start at step 1`);
  }
  for (let i = 1; i < steps.length; i += 1) {
    if (steps[i].step_order !== steps[i - 1].step_order + 1) {
      throw validationError(`Workflow config for '${documentType}' has incorrect step order`);
    }
  }
  if (!steps.some((s) => s.enabled !== false)) {
    throw validationError(`Workflow config for '${documentType}' must have at least one enabled step`);
  }
  return steps;
}

function getStepByOrder(steps, order) {
  return steps.find((s) => s.step_order === order) || null;
}

async function validateAssignee(client, assigneeId) {
  if (!assigneeId) return false;
  const result = await client.query(
    `SELECT id
     FROM users
     WHERE id = $1
       AND (is_active IS NULL OR is_active = true)`,
    [assigneeId]
  );
  return result.rowCount > 0;
}

/**
 * Validates an optional explicit assignee override from the client.
 * Admins may pick any active user; non-admins may only pick a user that would be
 * allowed for this step when no explicit override is used (same set as resolveStepAssignees without explicit).
 */
async function sanitizeExplicitAssigneeId(client, user, rawExplicit, ctx) {
  const {
    stepConfig,
    currentHolderId,
    documentType,
    workflowVersion,
    submitterUserId,
  } = ctx;
  if (rawExplicit == null || rawExplicit === '') return null;
  const id = String(rawExplicit).trim();
  if (!id) return null;

  if (user?.role === 'admin') {
    const valid = await validateAssignee(client, id);
    if (!valid) throw validationError(`Invalid assignee '${id}'`);
    return id;
  }

  const allowed = await resolveStepAssignees(client, {
    explicitAssigneeId: null,
    stepConfig,
    currentHolderId,
    documentType,
    workflowVersion,
    submitterUserId,
  });
  const allowedSet = new Set(allowed.map((x) => String(x)));
  if (!allowedSet.has(String(id))) {
    throw validationError('Target assignee is not allowed for this workflow step');
  }
  return id;
}

async function resolveStepAssignee(client, { explicitAssigneeId, stepConfig, currentHolderId }) {
  const type = String(stepConfig?.assignee_type || '').trim().toLowerCase();

  // Explicit assignee (must be pre-sanitized at workflow entry points for non-admins).
  if (explicitAssigneeId) {
    const valid = await validateAssignee(client, explicitAssigneeId);
    if (!valid) throw validationError(`Invalid assignee '${explicitAssigneeId}'`);
    return explicitAssigneeId;
  }

  if (type === 'user' || !type) {
    const configured = Array.isArray(stepConfig?.user_ids) ? stepConfig.user_ids.filter(Boolean) : [];
    const candidate = configured[0] || currentHolderId || null;
    if (!candidate) {
      throw validationError(`No valid assignee configured for step ${stepConfig?.step_order ?? 'unknown'}`);
    }
    const valid = await validateAssignee(client, candidate);
    if (!valid) throw validationError(`Invalid assignee '${candidate}'`);
    return candidate;
  }

  if (type === 'role') {
    const roleId = String(stepConfig?.role_id || '').trim();
    if (!roleId) throw validationError(`No role_id configured for step ${stepConfig?.step_order ?? 'unknown'}`);
    const roleIds = getRoleVariants(roleId);
    const r = await client.query(
      `SELECT id
       FROM users
       WHERE role = ANY($1::text[])
         AND (is_active IS NULL OR is_active = true)
       ORDER BY full_name NULLS LAST, email NULLS LAST
       LIMIT 1`,
      [roleIds]
    );
    const candidate = r.rows?.[0]?.id || null;
    if (!candidate) throw validationError(`No active user found for role '${roleId}'`);
    return candidate;
  }

  if (type === 'department') {
    const deptId = stepConfig?.department_id;
    if (!deptId) throw validationError(`No department_id configured for step ${stepConfig?.step_order ?? 'unknown'}`);
    const r = await client.query(
      `SELECT u.id
       FROM assignments a
       JOIN users u
         ON u.id = a.employee_id
       WHERE a.department_id = $1
         AND (a.is_active IS NULL OR a.is_active = true)
         AND a.effective_from <= CURRENT_DATE
         AND (a.effective_to IS NULL OR a.effective_to >= CURRENT_DATE)
         AND (u.is_active IS NULL OR u.is_active = true)
       ORDER BY a.effective_from DESC, u.full_name NULLS LAST, u.email NULLS LAST
       LIMIT 1`,
      [deptId]
    );
    const candidate = r.rows?.[0]?.id || null;
    if (!candidate) throw validationError(`No active user assignment found for department '${deptId}'`);
    const valid = await validateAssignee(client, candidate);
    if (!valid) throw validationError(`Invalid assignee '${candidate}'`);
    return candidate;
  }

  if (type === 'office') {
    const officeId = String(stepConfig?.office_id || '').trim();
    if (!officeId) {
      throw validationError(`No office_id configured for step ${stepConfig?.step_order ?? 'unknown'}`);
    }
    const canUseOfficeId = await hasUsersOfficeIdColumn(client);
    if (!canUseOfficeId) {
      throw validationError(
        'Office-based DocuTracker routing is not installed on this database. Use role, department, or user routing instead.'
      );
    }
    const r = await client.query(
      `SELECT u.id
       FROM users u
       WHERE u.office_id = $1::uuid
         AND (u.is_active IS NULL OR u.is_active = true)
       ORDER BY u.full_name NULLS LAST, u.email NULLS LAST
       LIMIT 1`,
      [officeId]
    );
    const candidate = r.rows?.[0]?.id || null;
    if (!candidate) {
      throw validationError(
        `No active user found for office '${officeId}'. Assign employees to this office (users.office_id).`
      );
    }
    const valid = await validateAssignee(client, candidate);
    if (!valid) throw validationError(`Invalid assignee '${candidate}'`);
    return candidate;
  }

  if (currentHolderId) {
    const valid = await validateAssignee(client, currentHolderId);
    if (valid) return currentHolderId;
  }

  throw validationError(`No valid assignee configured for step ${stepConfig?.step_order ?? 'unknown'}`);
}

async function loadStepsFromNormalizedTables(client, documentType, workflowVersion) {
  const stepsRes = await client.query(
    `SELECT id, step_order, department_id, assignee_source, label, enabled
     FROM docutracker_workflow_steps
     WHERE document_type = $1
       AND workflow_version = $2
     ORDER BY step_order ASC`,
    [documentType, workflowVersion]
  );
  if (stepsRes.rowCount === 0) return [];

  const assigneeRes = await client.query(
    `SELECT ws.step_order, wsa.user_id::text AS user_id
     FROM docutracker_workflow_step_assignees wsa
     JOIN docutracker_workflow_steps ws ON ws.id = wsa.step_id
     WHERE ws.document_type = $1
       AND ws.workflow_version = $2
       AND (wsa.is_enabled IS NULL OR wsa.is_enabled = true)
     ORDER BY ws.step_order ASC,
              wsa.is_primary DESC,
              wsa.backup_rank ASC NULLS LAST`,
    [documentType, workflowVersion]
  );
  const userIdsByStep = new Map();
  for (const row of assigneeRes.rows || []) {
    const order = Number(row.step_order);
    if (!userIdsByStep.has(order)) userIdsByStep.set(order, []);
    const uid = row.user_id;
    if (uid && !userIdsByStep.get(order).includes(uid)) {
      userIdsByStep.get(order).push(uid);
    }
  }

  return stepsRes.rows
    .map((row) => ({
      step_order: Number(row.step_order),
      assignee_type: 'user',
      assignee_source: row.assignee_source || 'specific_users',
      department_id: row.department_id ?? null,
      label: row.label ?? null,
      enabled: row.enabled !== false,
      user_ids: userIdsByStep.get(Number(row.step_order)) || [],
    }))
    .filter((s) => s.step_order > 0 && s.enabled !== false);
}

async function enrichRoutingConfigRow(client, documentType, row) {
  if (!row) return null;
  let steps = parseSteps(row.steps || []);
  if (!steps.length && row.version != null) {
    const rebuilt = await loadStepsFromNormalizedTables(
      client,
      documentType,
      row.version
    );
    if (rebuilt.length) {
      return { ...row, steps: rebuilt };
    }
  }
  return row;
}

async function getRoutingConfig(client, documentType, workflowVersion = null) {
  async function fetchVersionRow(version) {
    const r = await client.query(
      `SELECT document_type, steps, review_deadline_hours, version
       FROM docutracker_routing_config_versions
       WHERE document_type = $1
         AND version = $2
       LIMIT 1`,
      [documentType, version]
    );
    return r.rows[0] || null;
  }

  async function fetchLatestRow() {
    const configRes = await client.query(
      `SELECT v.document_type, v.steps, v.review_deadline_hours, v.version
       FROM docutracker_routing_config_versions v
       JOIN (
         SELECT document_type, MAX(version) AS version
         FROM docutracker_routing_config_versions
         GROUP BY document_type
       ) latest
         ON latest.document_type = v.document_type
        AND latest.version = v.version
       WHERE v.document_type = $1
       LIMIT 1`,
      [documentType]
    );
    return configRes.rows[0] || null;
  }

  const hasRunnableSteps = (row) => row && parseSteps(row.steps || []).length > 0;

  if (workflowVersion != null) {
    const pinned = await enrichRoutingConfigRow(
      client,
      documentType,
      await fetchVersionRow(workflowVersion)
    );
    if (hasRunnableSteps(pinned)) return pinned;

    const latest = await enrichRoutingConfigRow(
      client,
      documentType,
      await fetchLatestRow()
    );
    if (hasRunnableSteps(latest)) return latest;

    return pinned || latest;
  }

  return enrichRoutingConfigRow(client, documentType, await fetchLatestRow());
}

function getRoleVariants(role) {
  const normalized = String(role || '').trim();
  if (!normalized) return [];
  const aliases = {
    hr: ['hr_staff'],
    supervisor: ['dept_head'],
    hr_staff: ['hr'],
    dept_head: ['supervisor'],
  };
  return Array.from(new Set([normalized, ...(aliases[normalized] || [])]));
}

async function fetchPermissionRows(client, { role, userId, documentType, action }) {
  const roleIds = getRoleVariants(role);
  const actionVariants = canonicalPermissionAction(action) === 'create_draft'
    ? ['create_draft', 'create']
    : [canonicalPermissionAction(action)];
  const permRes = await client.query(
    `SELECT user_id::text AS user_id,
            role_id,
            document_type,
            granted
     FROM docutracker_permissions
     WHERE action = ANY($1::text[])
       AND (document_type = $2 OR document_type = '*')
       AND (
         user_id = $3
        OR role_id = ANY($4::text[])
       )`,
    [actionVariants, documentType, userId, roleIds]
  );
  return permRes.rows;
}

/** All permission rows for an action for this user (any document_type). Used to batch list visibility. */
async function fetchAllPermissionRowsForAction(client, { role, userId, action }) {
  const roleIds = getRoleVariants(role);
  const actionVariants = canonicalPermissionAction(action) === 'create_draft'
    ? ['create_draft', 'create']
    : [canonicalPermissionAction(action)];
  const permRes = await client.query(
    `SELECT user_id::text AS user_id,
            role_id,
            document_type,
            granted
     FROM docutracker_permissions
     WHERE action = ANY($1::text[])
       AND (
         user_id = $2
        OR role_id = ANY($3::text[])
       )`,
    [actionVariants, userId, roleIds]
  );
  return permRes.rows;
}

/**
 * Departments the user reviews on [effectiveDate]: as the official Department
 * Head (a dated employee designation) or as an active backup reviewer.
 */
async function listReviewedDepartments(client, userId, effectiveDate = todayInHrmsTimezone()) {
  if (!userId) return [];
  const result = await client.query(
    `SELECT DISTINCT d.id, d.name
     FROM departments d
     WHERE d.id IN (
       SELECT hp.department_id FROM primary_reviewer_designations hp
       WHERE hp.employee_id = $1::uuid AND hp.department_id IS NOT NULL
         AND hp.is_active = true AND hp.effective_from <= $2::date
         AND (hp.effective_to IS NULL OR hp.effective_to >= $2::date)
       UNION
       SELECT b.department_id
       FROM department_reviewer_backups b
       WHERE b.employee_id = $1::uuid
         AND b.is_active = true
         AND b.effective_from <= $2::date
         AND (b.effective_to IS NULL OR b.effective_to >= $2::date)
     )
     ORDER BY d.name`,
    [userId, effectiveDate]
  );
  return result.rows.map((row) => ({ id: row.id, name: row.name }));
}

/** Submitted documents from a department the user reviews are visible read-only; drafts stay private. */
function isDepartmentQueueDocument(document, reviewedDepartmentIds) {
  if (!document?.originating_department_id || !reviewedDepartmentIds?.size) return false;
  if (isDraftOrWipDocument(document)) return false;
  return reviewedDepartmentIds.has(String(document.originating_department_id));
}

/**
 * Filters document rows the same way canUserPerformDocumentAction(..., 'view') would.
 * Relationship-scoped only — role-level `view` on '*' must NOT grant org-wide list access.
 */
async function filterDocumentsViewableByUser(pool, user, rows, options = {}) {
  if (!rows?.length) return [];
  const legacyRows = rows.filter((row) => user.role !== 'admin' && !isProtectedDocument(row));
  const legacyVisible = new Map((await filterLegacyDocumentsViewableByUser(pool, user, legacyRows, options))
    .map((row) => [row.id, row]));
  const batch = options.viewBatch || createDocumentViewBatch(pool, user);
  const relationships = await batch(rows);
  const visible = rows.map((row) => {
    if (row.deleted_at) return null;
    if (user.role !== 'admin' && !isProtectedDocument(row)) return legacyVisible.get(row.id);
    const relationship = relationships.get(row.id);
    if (!relationship) return null;
    return {
      ...row,
      viewer_is_routing_assignee: relationship === 'workflow',
      viewer_release_access: relationship === 'release',
    };
  });
  return visible.filter(Boolean);
}

async function filterLegacyDocumentsViewableByUser(pool, user, rows, { includeDepartmentQueue = false } = {}) {
  if (!rows.length) return [];
  const uid = user.id;
  const ids = rows.map((r) => r.id).filter(Boolean);
  const viewPermissionRows = await fetchAllPermissionRowsForAction(pool, {
    role: user.role,
    userId: uid,
    action: 'view',
  });

  let currentStepAssigneeIds = new Set();
  let anyStepAssigneeIds = new Set();
  let historyActorDocIds = new Set();
  let signatureSignerDocIds = new Set();
  let activeOicDocIds = new Set();
  let unauthorizedCurrentBackupDocIds = new Set();

  if (ids.length) {
    const oic = require('./docutrackerOicDesignationService');
    const [currentStepRes, anyStepRes, historyRes, signatureRes, delegatedScopes] =
      await Promise.all([
        pool.query(
          `SELECT DISTINCT d.id
           FROM docutracker_documents d
           INNER JOIN docutracker_routing_records rr
             ON rr.document_id = d.id AND rr.step_order = d.current_step
           INNER JOIN docutracker_routing_record_assignees a
             ON a.routing_record_id = rr.id AND a.user_id = $1::uuid
           WHERE d.id = ANY($2::uuid[])`,
          [uid, ids]
        ),
        pool.query(
          `SELECT DISTINCT d.id
           FROM docutracker_documents d
           INNER JOIN docutracker_routing_records rr
             ON rr.document_id = d.id
           INNER JOIN docutracker_routing_record_assignees a
             ON a.routing_record_id = rr.id AND a.user_id = $1::uuid
           WHERE d.id = ANY($2::uuid[])`,
          [uid, ids]
        ),
        pool.query(
          `SELECT DISTINCT document_id AS id
           FROM docutracker_document_history
           WHERE actor_id = $1::uuid
             AND document_id = ANY($2::uuid[])`,
          [uid, ids]
        ),
        pool.query(
          `SELECT DISTINCT document_id AS id
           FROM docutracker_signature_fields
           WHERE assigned_signer_id = $1::uuid
             AND document_id = ANY($2::uuid[])`,
          [uid, ids]
        ),
        oic.listActiveDelegatedScopesForAlternate(pool, uid).catch(() => []),
      ]);
    currentStepAssigneeIds = new Set(currentStepRes.rows.map((x) => x.id));
    anyStepAssigneeIds = new Set(anyStepRes.rows.map((x) => x.id));
    historyActorDocIds = new Set(historyRes.rows.map((x) => x.id));
    signatureSignerDocIds = new Set(signatureRes.rows.map((x) => x.id));

    const delegatedStepPrimaryPairs = new Set(
      delegatedScopes
        .filter((s) => s.workflow_step_id && s.primary_user_id)
        .map((s) => `${String(s.workflow_step_id).toLowerCase()}:${String(s.primary_user_id).toLowerCase()}`)
    );

    try {
      const backupStepRes = await pool.query(
        `SELECT d.id, ws.id::text AS step_id, pa.user_id::text AS primary_user_id
         FROM docutracker_documents d
         JOIN docutracker_workflow_steps ws
           ON ws.document_type = d.document_type
          AND ws.workflow_version = d.workflow_version
          AND ws.step_order = d.current_step
          AND ws.enabled = true
         JOIN docutracker_workflow_step_assignees ba
           ON ba.step_id = ws.id
          AND ba.user_id = $1::uuid
          AND ba.is_primary = false
          AND ba.is_enabled = true
         LEFT JOIN docutracker_workflow_step_assignees pa
           ON pa.step_id = ws.id
          AND pa.is_primary = true
          AND pa.is_enabled = true
         WHERE d.id = ANY($2::uuid[])
           AND lower(btrim(COALESCE(d.status, ''))) IN ('in_review', 'returned', 'escalated', 'overdue')`,
        [uid, ids]
      );
      for (const r of backupStepRes.rows || []) {
        const pair =
          r.step_id && r.primary_user_id
            ? `${String(r.step_id).toLowerCase()}:${String(r.primary_user_id).toLowerCase()}`
            : null;
        if (pair && delegatedStepPrimaryPairs.has(pair)) {
          activeOicDocIds.add(r.id);
        } else {
          unauthorizedCurrentBackupDocIds.add(r.id);
        }
      }
    } catch (_) {
      // Compatibility fallback if normalized workflow step tables are absent in mocks.
    }
  }
  const reviewedDepartmentIds = includeDepartmentQueue && rows.some((r) => r.originating_department_id)
    ? new Set((await listReviewedDepartments(pool, uid)).map((d) => String(d.id)))
    : new Set();

  const releaseRows = rows.filter(isReleaseTrackedDocument);
  const releasePermissionRows = releaseRows.length
    ? await fetchAllPermissionRowsForAction(pool, { role: user.role, userId: uid, action: RELEASE_ACTION })
    : [];
  const userDepartmentIds = releaseRows.some((r) => r.released_at && r.released_to_department_id)
    ? new Set(await listUserDepartmentIds(pool, uid))
    : new Set();
  const hasReleaseAccess = (row) => {
    if (!isReleaseTrackedDocument(row)) return false;
    const context = permissionContext(user, row.document_type);
    if (resolvePermissionDecisionFromRows(releasePermissionRows, context) === true) return true;
    return Boolean(
      row.released_at &&
      row.released_to_department_id &&
      userDepartmentIds.has(String(row.released_to_department_id))
    );
  };

  const out = [];
  for (const row of rows) {
    const userSpecificView = resolveUserSpecificPermissionFromRows(
      viewPermissionRows,
      { userId: uid, documentType: row.document_type }
    );
    if (userSpecificView === false) continue;
    const rel = getRelationshipFlags(row, user);
    if (rel.isCreator || rel.isReviewer) {
      out.push(row);
      continue;
    }
    if (activeOicDocIds.has(row.id)) {
      out.push({
        ...row,
        viewer_is_routing_assignee: true,
        viewer_acting_as_oic: true,
      });
      continue;
    }
    const isUnauthCurrentBackup = unauthorizedCurrentBackupDocIds.has(row.id);
    if (currentStepAssigneeIds.has(row.id)) {
      out.push({
        ...row,
        viewer_is_routing_assignee: !isUnauthCurrentBackup,
      });
      continue;
    }
    if (
      anyStepAssigneeIds.has(row.id) ||
      historyActorDocIds.has(row.id) ||
      signatureSignerDocIds.has(row.id)
    ) {
      out.push({
        ...row,
        viewer_is_routing_assignee:
          !isUnauthCurrentBackup &&
          (anyStepAssigneeIds.has(row.id) || historyActorDocIds.has(row.id)),
      });
      continue;
    }
    if (hasReleaseAccess(row)) {
      out.push({ ...row, viewer_release_access: true });
      continue;
    }
    if (isDepartmentQueueDocument(row, reviewedDepartmentIds)) {
      out.push(row);
    }
  }

  return out;
}

/** SQL twin of isDraftOrWipDocument for alias `d`. */
const DRAFT_OR_WIP_SQL = `(
  lower(btrim(COALESCE(d.status, ''))) = 'draft'
  OR (
    lower(btrim(COALESCE(d.status, ''))) = 'pending'
    AND d.current_holder_id IS NULL
    AND (d.current_step IS NULL OR d.current_step <= 0)
    AND d.sent_time IS NULL
  )
)`;

/** Stands in for "any document type without its own permission row". */
const UNLISTED_DOCUMENT_TYPE = '\u0000unlisted';

/**
 * Per-type outcome of a permission resolver: the explicitly configured types
 * it allows, and whether every other type (resolved via '*' rows) is allowed.
 */
function resolveTypeSet(explicitTypes, decide) {
  return {
    allowed: explicitTypes.filter((type) => decide(type)),
    unlisted: decide(UNLISTED_DOCUMENT_TYPE),
  };
}

/**
 * WHERE predicate (alias `d`) selecting the native documents
 * filterDocumentsViewableByUser keeps, so LIMIT/OFFSET page through visible
 * rows only. Permission precedence is resolved here with the same resolvers
 * and passed in as per-type sets; the JS filter still runs on the page.
 */
async function buildNativeVisibilityPredicate(pool, user, startIndex, { includeDepartmentQueue = false } = {}) {
  const uid = user.id;
  const oic = require('./docutrackerOicDesignationService');
  const [viewRows, releaseRows, userDepartmentIds, reviewedDepartments, delegatedScopes] =
    await Promise.all([
      fetchAllPermissionRowsForAction(pool, { role: user.role, userId: uid, action: 'view' }),
      fetchAllPermissionRowsForAction(pool, { role: user.role, userId: uid, action: RELEASE_ACTION }),
      listUserDepartmentIds(pool, uid),
      includeDepartmentQueue ? listReviewedDepartments(pool, uid) : Promise.resolve([]),
      oic.listActiveDelegatedScopesForAlternate(pool, uid).catch(() => []),
    ]);
  const activeOicStepPrimaryPairs = [
    ...new Set(
      delegatedScopes
        .filter((s) => s.workflow_step_id && s.primary_user_id)
        .map((s) => `${String(s.workflow_step_id).toLowerCase()}:${String(s.primary_user_id).toLowerCase()}`)
    ),
  ];
  const explicitTypes = [
    ...new Set(
      [...viewRows, ...releaseRows]
        .map((row) => String(row.document_type || ''))
        .filter((type) => type && type !== '*')
    ),
  ];
  const denied = resolveTypeSet(explicitTypes, (type) =>
    resolveUserSpecificPermissionFromRows(viewRows, { userId: uid, documentType: type }) === false
  );
  const releasable = resolveTypeSet(explicitTypes, (type) =>
    resolvePermissionDecisionFromRows(releaseRows, permissionContext(user, type)) === true
  );

  const params = [
    uid,
    explicitTypes,
    denied.allowed,
    denied.unlisted,
    releasable.allowed,
    releasable.unlisted,
    userDepartmentIds,
    reviewedDepartments.map((department) => String(department.id)),
    activeOicStepPrimaryPairs,
  ];
  const p = (offset) => `$${startIndex + offset}`;
  const typeIn = (allowedIndex, unlistedIndex) =>
    `(d.document_type = ANY(${p(allowedIndex)}::text[])
      OR (${p(unlistedIndex)}::boolean AND d.document_type <> ALL(${p(1)}::text[])))`;

  const sql = `(
    NOT ${typeIn(2, 3)}
    AND (
      d.created_by = ${p(0)}::uuid
      OR d.current_holder_id = ${p(0)}::uuid
      OR EXISTS (
        SELECT 1
        FROM docutracker_routing_records rr
        INNER JOIN docutracker_routing_record_assignees ra ON ra.routing_record_id = rr.id
        WHERE rr.document_id = d.id AND ra.user_id = ${p(0)}::uuid
      )
      OR (
        cardinality(${p(8)}::text[]) > 0
        AND EXISTS (
          SELECT 1
          FROM docutracker_workflow_steps ws
          JOIN docutracker_workflow_step_assignees ba
            ON ba.step_id = ws.id
           AND ba.user_id = ${p(0)}::uuid
           AND ba.is_primary = false
           AND ba.is_enabled = true
          JOIN docutracker_workflow_step_assignees pa
            ON pa.step_id = ws.id
           AND pa.is_primary = true
           AND pa.is_enabled = true
          WHERE ws.document_type = d.document_type
            AND ws.workflow_version = d.workflow_version
            AND ws.step_order = d.current_step
            AND ws.enabled = true
            AND (lower(ws.id::text) || ':' || lower(pa.user_id::text)) = ANY(${p(8)}::text[])
            AND lower(btrim(COALESCE(d.status, ''))) IN ('in_review', 'returned', 'escalated', 'overdue')
        )
      )
      OR EXISTS (
        SELECT 1 FROM docutracker_document_history h
        WHERE h.document_id = d.id AND h.actor_id = ${p(0)}::uuid
      )
      OR EXISTS (
        SELECT 1 FROM docutracker_signature_fields sf
        WHERE sf.document_id = d.id AND sf.assigned_signer_id = ${p(0)}::uuid
      )
      OR (
        d.release_required = true
        AND NULLIF(btrim(COALESCE(d.source_module, '')), '') IS NULL
        AND lower(btrim(COALESCE(d.status, ''))) = 'approved'
        AND (
          ${typeIn(4, 5)}
          OR (
            d.released_at IS NOT NULL
            AND d.released_to_department_id::text = ANY(${p(6)}::text[])
          )
        )
      )
      OR (
        d.originating_department_id::text = ANY(${p(7)}::text[])
        AND NOT ${DRAFT_OR_WIP_SQL}
      )
    )
  )`;
  return { sql, params };
}

function permissionPriority(row, { userId, roleIds, documentType }) {
  const isUser = row.user_id && row.user_id === userId;
  const roleSet = new Set((roleIds || []).map((r) => String(r)));
  const isRole = row.role_id && roleSet.has(String(row.role_id));
  const isSpecificType = row.document_type === documentType;
  const isWildcardType = row.document_type === '*';
  if (!isSpecificType && !isWildcardType) return -1;
  if (!isUser && !isRole) return -1;
  if (isUser && isSpecificType) return 400;
  if (isUser && isWildcardType) return 300;
  if (isRole && isSpecificType) return 200;
  if (isRole && isWildcardType) return 100;
  return -1;
}

function resolvePermissionDecisionFromRows(rows, context) {
  const ranked = rows
    .map((row) => ({ row, score: permissionPriority(row, context) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) return null;
  return ranked[0].row.granted === true;
}

/** User-specific rows only (user_id set). Ignores role-wide grants. */
function resolveUserSpecificPermissionFromRows(rows, { userId, documentType }) {
  const userRows = rows.filter((r) => r.user_id && String(r.user_id) === String(userId));
  if (!userRows.length) return null;
  const ranked = userRows
    .map((row) => ({
      row,
      score: permissionPriority(row, { userId, roleIds: [], documentType }),
    }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) return null;
  return ranked[0].row.granted === true;
}

async function hasPermission(client, { role, userId, documentType, action }) {
  if (role === 'admin') return true;
  const canonicalAction = canonicalPermissionAction(action);
  if (!DOC_ACTIONS.has(canonicalAction)) return false;
  const rows = await fetchPermissionRows(client, {
    role,
    userId,
    documentType,
    action: canonicalAction,
  });
  return resolvePermissionDecisionFromRows(rows, {
    userId,
    roleIds: getRoleVariants(role),
    documentType,
  });
}

/** Approved native document whose type required a release at final approval. */
function isReleaseTrackedDocument(document) {
  return (
    document?.release_required === true &&
    !document?.source_module &&
    normalizeStatus(document?.status) === 'approved'
  );
}

/** Departments of the user's active assignments on [effectiveDate]. */
async function listUserDepartmentIds(client, userId, effectiveDate = todayInHrmsTimezone()) {
  if (!userId) return [];
  const result = await client.query(
    `SELECT DISTINCT a.department_id::text AS department_id
     FROM assignments a
     WHERE a.employee_id = $1::uuid
       AND a.department_id IS NOT NULL
       AND COALESCE(a.is_active, true) = true
       AND a.effective_from <= $2::date
       AND (a.effective_to IS NULL OR a.effective_to >= $2::date)`,
    [userId, effectiveDate]
  );
  return result.rows.map((row) => String(row.department_id));
}

function permissionContext(user, documentType) {
  return { userId: user.id, roleIds: getRoleVariants(user.role), documentType };
}

/** Release authority from permission rows only: administrators get no bypass. */
async function hasReleasePermission(client, { user, documentType }) {
  if (!user?.id || !documentType) return false;
  const rows = await fetchPermissionRows(client, {
    role: user.role,
    userId: user.id,
    documentType,
    action: RELEASE_ACTION,
  });
  return resolvePermissionDecisionFromRows(rows, permissionContext(user, documentType)) === true;
}

/**
 * View granted by the release stage (never any other authority): authorized
 * releasers of the type, and — once released — members of the receiving
 * department. Like every other document relationship, receiving the document
 * is not gated by role-level `view` rows; a user-specific view deny blocks it.
 */
async function getReleaseViewAccess(client, { user, document, viewRows }) {
  const none = { releaser: false, recipient: false };
  if (!user?.id || !isReleaseTrackedDocument(document)) return none;
  const documentType = document.document_type;
  const releaser = await hasReleasePermission(client, { user, documentType });
  let recipient = false;
  if (document.released_at && document.released_to_department_id) {
    const userDenied =
      resolveUserSpecificPermissionFromRows(viewRows || [], { userId: user.id, documentType }) === false;
    if (!userDenied) {
      const departmentIds = await listUserDepartmentIds(client, user.id);
      recipient = departmentIds.includes(String(document.released_to_department_id));
    }
  }
  return { releaser, recipient };
}

/** Whether [user] may release [document] now (before any release exists). */
async function canReleaseDocument(client, { user, document }) {
  if (!isReleaseTrackedDocument(document) || document.released_at) return false;
  const viewRows = await fetchPermissionRows(client, {
    role: user.role,
    userId: user.id,
    documentType: document.document_type,
    action: 'view',
  });
  const userSpecificView = resolveUserSpecificPermissionFromRows(viewRows, {
    userId: user.id,
    documentType: document.document_type,
  });
  if (userSpecificView === false) return false;
  return hasReleasePermission(client, { user, documentType: document.document_type });
}

/** Viewer flags for an already-authorized document response. */
async function describeViewerReleaseAccess(client, { user, document }) {
  if (!user?.id || !isReleaseTrackedDocument(document)) {
    return { viewer_release_access: false, viewer_can_release: false };
  }
  const viewRows = await fetchPermissionRows(client, {
    role: user.role,
    userId: user.id,
    documentType: document.document_type,
    action: 'view',
  });
  const access = await getReleaseViewAccess(client, { user, document, viewRows });
  return {
    viewer_release_access: access.releaser || access.recipient,
    viewer_can_release: await canReleaseDocument(client, { user, document }),
  };
}

/** Per-type policy; native documents only. Missing type rows mean no release. */
async function typeRequiresRelease(client, documentType) {
  const result = await client.query(
    `SELECT requires_release
     FROM docutracker_document_types
     WHERE document_type = $1
     LIMIT 1`,
    [documentType]
  );
  return result.rows?.[0]?.requires_release === true;
}

function getRelationshipFlags(document, user) {
  if (!user || !document) {
    return { isAdmin: false, isCreator: false, isReviewer: false };
  }
  return {
    isAdmin: user.role === 'admin',
    isCreator: sameEntityId(document.created_by, user.id),
    // Kept for backward compatibility (single-holder flows). For multi-assignee steps,
    // view/action checks should use isUserAssignedToCurrentStep().
    isReviewer: sameEntityId(document.current_holder_id, user.id),
  };
}

const WORKFLOW_STEP_ACTIONS = new Set(['forward', 'approve', 'reject', 'return']);

function canonicalPermissionAction(action) {
  const a = String(action || '').trim().toLowerCase();
  if (!a) return '';
  if (a === 'create' || a === 'create_draft' || a === 'createdraft') {
    return 'create_draft';
  }
  if (a === 'return_doc' || a === 'returndoc') return 'return';
  return a;
}

function isCurrentHolder(document, userId) {
  return !!document && !!userId && sameEntityId(document.current_holder_id, userId);
}

async function resolveEligibleDepartmentReviewers(client, { document, stepConfig, workflowVersion }) {
  return (await resolveStepAssignees(client, {
    explicitAssigneeId: null,
    stepConfig,
    currentHolderId: document.current_holder_id || null,
    documentType: document.document_type,
    workflowVersion,
    submitterUserId: document.created_by || null,
  })).map(String);
}

/**
 * Department review steps have one active reviewer: the persisted current holder,
 * and only while they are still an eligible reviewer. Authority never moves to
 * another reviewer here; that requires a persisted Admin Recovery reassignment.
 * The creator is never eligible. With activeOnly=false any eligible reviewer
 * matches (used to validate an admin recovery target).
 */
async function getDepartmentReviewAssigneeRecord(client, { document, userId, stepConfig, workflowVersion, activeOnly }) {
  if (document.created_by && sameEntityId(document.created_by, userId)) return null;
  if (activeOnly && !sameEntityId(document.current_holder_id, userId)) return null;
  let eligible;
  try {
    eligible = await resolveEligibleDepartmentReviewers(client, { document, stepConfig, workflowVersion });
  } catch (error) {
    if (activeOnly && error?.code === 'VALIDATION') return null;
    throw error;
  }
  const index = eligible.indexOf(String(userId));
  if (index < 0) return null;
  return {
    is_enabled: true,
    is_primary: index === 0,
    backup_rank: index === 0 ? null : index,
    allowed_actions: Array.isArray(stepConfig.allowed_actions)
      ? stepConfig.allowed_actions
      : ['approve', 'forward', 'return', 'reject'],
  };
}

const DEPARTMENT_REVIEW_REASSIGNMENT_MESSAGE =
  'The assigned reviewer for this department review step is no longer an eligible reviewer. An administrator must reassign this document through Admin Recovery before any workflow action can be taken.';

/** Null for non-department steps; otherwise whether the persisted holder may still review. */
async function getDepartmentReviewHolderStatus(client, document, routingConfig = null) {
  if (!document) return null;
  const config = routingConfig || await getRoutingConfig(client, document.document_type, document.workflow_version || null);
  const stepConfig = getStepByOrder(parseSteps(config?.steps || []), Number(document.current_step || 1));
  if (!stepConfig || !isDynamicDepartmentAssigneeSource(stepConfig.assignee_source)) return null;
  let eligible = [];
  try {
    eligible = await resolveEligibleDepartmentReviewers(client, {
      document,
      stepConfig,
      workflowVersion: document.workflow_version || config?.version || null,
    });
  } catch (error) {
    if (error?.code !== 'VALIDATION') throw error;
  }
  const holder = document.current_holder_id ? String(document.current_holder_id) : null;
  return {
    eligible,
    holderEligible: Boolean(
      holder && eligible.includes(holder) && !sameEntityId(holder, document.created_by)
    ),
  };
}

/**
 * Escalation target for an overdue department review step, or null for other steps.
 * Escalation only moves to the next eligible reviewer after the persisted holder
 * (primary, then backups by rank). An ineligible holder or an exhausted reviewer
 * chain yields no target so the document goes to Admin Recovery instead.
 */
async function resolveDepartmentReviewEscalation(client, document) {
  const status = await getDepartmentReviewHolderStatus(client, document);
  if (!status) return null;
  if (!status.holderEligible) {
    return { nextReviewerId: null, backupRank: null, reason: 'HOLDER_NOT_ELIGIBLE_REVIEWER' };
  }
  const candidates = status.eligible.filter((id) => !sameEntityId(id, document.created_by));
  const nextIndex = candidates.indexOf(String(document.current_holder_id)) + 1;
  const nextReviewerId = candidates[nextIndex] || null;
  if (!nextReviewerId) {
    return { nextReviewerId: null, backupRank: null, reason: 'NO_OTHER_ELIGIBLE_REVIEWER' };
  }
  return {
    nextReviewerId,
    backupRank: status.eligible.indexOf(nextReviewerId) || null,
    reason: null,
  };
}

async function getWorkflowStepAssigneeRecord(client, { document, userId, activeOnly = true }) {
  if (!document || !userId) return null;
  const step = Number(document.current_step || 1);
  const docType = document.document_type;

  const config = await getRoutingConfig(client, docType, document.workflow_version || null);
  const configuredStep = getStepByOrder(parseSteps(config?.steps || []), step);
  if (configuredStep && isDynamicDepartmentAssigneeSource(configuredStep.assignee_source)) {
    if (configuredStep.enabled === false) return null;
    // Stored step-assignee rows are ignored here: department review is always dynamic.
    return getDepartmentReviewAssigneeRecord(client, {
      document,
      userId,
      stepConfig: configuredStep,
      workflowVersion: document.workflow_version || config?.version || null,
      activeOnly,
    });
  }

  let r;
  if (document.workflow_version != null) {
    // Fast path: known version.
    r = await client.query(
      `SELECT a.is_enabled,
              a.allowed_actions,
              a.is_primary,
              a.backup_rank
       FROM docutracker_workflow_steps s
       JOIN docutracker_workflow_step_assignees a
         ON a.step_id = s.id
       WHERE s.document_type = $1
         AND s.workflow_version = $2
         AND s.step_order = $3
         AND (s.enabled IS NULL OR s.enabled = true)
         AND a.user_id = $4::uuid
       LIMIT 1`,
      [docType, document.workflow_version, step, userId]
    );
  } else {
    // Legacy fallback: query against the latest version for this document type.
    r = await client.query(
      `SELECT a.is_enabled,
              a.allowed_actions,
              a.is_primary,
              a.backup_rank
       FROM docutracker_workflow_steps s
       JOIN docutracker_workflow_step_assignees a
         ON a.step_id = s.id
       WHERE s.document_type = $1
         AND s.workflow_version = (
           SELECT MAX(version)
           FROM docutracker_routing_config_versions
           WHERE document_type = $1
         )
         AND s.step_order = $2
         AND (s.enabled IS NULL OR s.enabled = true)
         AND a.user_id = $3::uuid
       LIMIT 1`,
      [docType, step, userId]
    );
  }
  const stored = r.rows?.[0] || null;
  if (stored) return stored;

  // Compatibility path for legacy JSON steps.
  const stepConfig = configuredStep;
  if (!stepConfig || stepConfig.enabled === false) return null;
  const normalizedStep = await client.query(
    `SELECT id FROM docutracker_workflow_steps
     WHERE document_type = $1 AND workflow_version = $2 AND step_order = $3
     LIMIT 1`,
    [docType, document.workflow_version || config?.version || null, step]
  );
  // A removed assignment must not be resurrected from stale legacy JSON.
  if (normalizedStep.rows?.length) return null;
  const assignees = await resolveStepAssignees(client, {
    explicitAssigneeId: null,
    stepConfig,
    currentHolderId: document.current_holder_id || null,
    documentType: docType,
    workflowVersion: document.workflow_version || config?.version || null,
    submitterUserId: document.created_by || null,
  });
  const index = assignees.map(String).indexOf(String(userId));
  if (index < 0) return null;
  return {
    is_enabled: true,
    is_primary: index === 0,
    backup_rank: index === 0 ? null : index,
    allowed_actions:
      Array.isArray(stepConfig.allowed_actions)
        ? stepConfig.allowed_actions
        : ['approve', 'forward', 'return', 'reject'],
  };
}



function assigneeAllowsAction(assigneeRow, action) {
  if (!assigneeRow) return false;
  if (assigneeRow.is_enabled === false) return false;
  const allowed = Array.isArray(assigneeRow.allowed_actions) ? assigneeRow.allowed_actions : [];
  // The strict-actions migration backfills legacy empty rows. Empty is deny-all.
  if (allowed.length === 0) return false;
  return allowed.includes(action);
}

/**
 * Resolves the authoritative published `docutracker_workflow_steps` record and
 * its configured primary/backup assignee rows for `document`'s current step.
 */
async function resolveCurrentWorkflowStepContext(client, { document, config = null }) {
  if (!document) return null;
  const stepOrder = Number(document.current_step || 1);
  const docType = document.document_type;
  const resolvedConfig =
    config ||
    (await getRoutingConfig(client, docType, document.workflow_version || null));
  const workflowVersion =
    document.workflow_version != null
      ? Number(document.workflow_version)
      : resolvedConfig?.version != null
        ? Number(resolvedConfig.version)
        : null;
  const steps = parseSteps(resolvedConfig?.steps || []);
  const configuredStep = getStepByOrder(steps, stepOrder);
  const assigneeSource = String(
    configuredStep?.assignee_source || 'specific_users'
  )
    .trim()
    .toLowerCase();
  const isDynamic = isDynamicDepartmentAssigneeSource(assigneeSource);

  let stepRow = null;
  let assigneeRows = [];
  if (docType && workflowVersion != null) {
    try {
      const sRes = await client.query(
        `SELECT id, document_type, workflow_version, step_order, label, enabled, assignee_source
         FROM docutracker_workflow_steps
         WHERE document_type = $1
           AND workflow_version = $2
           AND step_order = $3
         LIMIT 1`,
        [docType, workflowVersion, stepOrder]
      );
      stepRow = sRes.rows?.[0] || null;
      if (stepRow?.id) {
        const aRes = await client.query(
          `SELECT a.user_id::text AS user_id,
                  a.is_primary,
                  a.backup_rank,
                  a.is_enabled,
                  a.allowed_actions
           FROM docutracker_workflow_step_assignees a
           WHERE a.step_id = $1::uuid
           ORDER BY a.is_primary DESC, a.backup_rank ASC NULLS LAST`,
          [stepRow.id]
        );
        assigneeRows = (aRes.rows || []).map((row) => ({
          ...row,
          user_id:
            row.user_id ||
            (row.is_primary === true && configuredStep?.user_ids?.[0]
              ? String(configuredStep.user_ids[0])
              : null),
        }));
      }
    } catch (_) {
      stepRow = null;
      assigneeRows = [];
    }
  }

  const enabledAssignees = assigneeRows.filter((a) => a.is_enabled !== false);
  let primaryRow = enabledAssignees.find((a) => a.is_primary === true) || null;
  let backupRows = enabledAssignees.filter((a) => a.is_primary === false);

  // Legacy JSON-only compatibility (only when no normalized workflow_steps row exists)
  if (!stepRow && !isDynamic && configuredStep && configuredStep.enabled !== false) {
    let normalizedExists = false;
    if (docType && workflowVersion != null) {
      try {
        const normCheck = await client.query(
          `SELECT id FROM docutracker_workflow_steps
           WHERE document_type = $1 AND workflow_version = $2 AND step_order = $3
           LIMIT 1`,
          [docType, workflowVersion, stepOrder]
        );
        normalizedExists = normCheck.rows?.length > 0;
      } catch (_) {
        normalizedExists = false;
      }
    }
    if (!normalizedExists) {
      const jsonIds = Array.isArray(configuredStep.user_ids)
        ? configuredStep.user_ids.map(String).filter(Boolean)
        : [];
      const defaultActions =
        Array.isArray(configuredStep.allowed_actions) && configuredStep.allowed_actions.length
          ? configuredStep.allowed_actions
          : ['approve', 'forward', 'return', 'reject'];
      if (jsonIds.length) {
        primaryRow = {
          user_id: jsonIds[0],
          is_primary: true,
          backup_rank: null,
          is_enabled: true,
          allowed_actions: defaultActions,
        };
        backupRows = jsonIds.slice(1).map((uid, idx) => ({
          user_id: uid,
          is_primary: false,
          backup_rank: idx + 1,
          is_enabled: true,
          allowed_actions: defaultActions,
        }));
      }
    }
  }

  return {
    workflowStepId: stepRow?.id || null,
    workflowVersion,
    stepOrder,
    stepLabel: stepRow?.label || configuredStep?.label || `Step ${stepOrder}`,
    enabled: stepRow ? stepRow.enabled !== false : configuredStep?.enabled !== false,
    assigneeSource: stepRow?.assignee_source || assigneeSource,
    isDynamic,
    configuredStep,
    primaryRow,
    backupRows,
    allAssigneeRows: assigneeRows,
  };
}

/**
 * Single authoritative step-level workflow authorization engine.
 *
 * Rules enforced:
 * 1. Primary Assignee acts directly without OIC unless suspended by an active
 *    step-scoped `suspend_primary` OIC designation.
 * 2. Backup Assignee NEVER inherits Primary Assignee workflow authority
 *    automatically — even on `No Signature Required` steps. A verified, active,
 *    step-scoped OIC designation matching the exact `workflow_step_id`,
 *    Primary Assignee, Backup Assignee, and requested action is mandatory.
 * 3. Administrator role never bypasses step assignment or OIC authority.
 */
async function authorizeStepWorkflowAction(
  client,
  {
    user,
    document,
    action,
    lockForShare = false,
    ignorePhysicalReceiptGate = false,
    oicActionOverride = null,
    config = null,
    stepContext = null,
    exactOicOnly = false,
  }
) {
  const deny = (blockCode, blockMessage, extra = {}) => ({
    allowed: false,
    acting_as: null,
    oic_designation: null,
    workflow_step_id: extra.workflow_step_id || null,
    workflow_version: extra.workflow_version ?? null,
    step_label: extra.step_label || null,
    primary_user_id: extra.primary_user_id || null,
    is_configured_backup: extra.is_configured_backup === true,
    block_code: blockCode,
    block_message: blockMessage,
  });

  if (!user?.id || !document) {
    return deny('not_assigned_to_step', 'Only an assigned reviewer for the current workflow step can perform this action.');
  }
  if (!WORKFLOW_STEP_ACTIONS.has(action)) {
    return deny('blocked_by_workflow_rule', `Unsupported workflow action '${action}'.`);
  }
  if (!ignorePhysicalReceiptGate && document?.physical_receipt_gate_handoff_id) {
    return deny(
      'physical_receipt_required',
      'This step is waiting for physical receipt. Confirm the original document is in hand before continuing the workflow.'
    );
  }

  const ctx = stepContext || await resolveCurrentWorkflowStepContext(client, { document, config });
  if (!ctx || !ctx.enabled) {
    return deny('blocked_by_workflow_rule', 'Current workflow step configuration is disabled or unavailable.');
  }
  const oic = require('./docutrackerOicDesignationService');
  const requiredOicAction = oicActionOverride || action;
  const baseMeta = {
    workflow_step_id: ctx.workflowStepId,
    workflow_version: ctx.workflowVersion,
    step_label: ctx.stepLabel,
    primary_user_id: ctx.primaryRow?.user_id || null,
  };

  // Dynamic department / HR / active_mayor reviewer steps
  if (ctx.isDynamic) {
    const dynRow = await getDepartmentReviewAssigneeRecord(client, {
      document,
      userId: user.id,
      stepConfig: ctx.configuredStep,
      workflowVersion: ctx.workflowVersion,
      activeOnly: true,
    });
    if (assigneeAllowsAction(dynRow, action)) {
      const suspended = await oic.findPrimarySuspensionOic(client, {
        primaryUserId: user.id,
        documentType: document.document_type,
        workflowStepId: ctx.workflowStepId,
        lockForShare,
      });
      if (suspended) {
        return deny(
          'primary_suspended_by_oic',
          `Your authority for this workflow step is temporarily delegated to ${suspended.alternate_user_name || 'your Officer-in-Charge'} (OIC Memo ${suspended.memo_number}).`,
          baseMeta
        );
      }
      return {
        allowed: true,
        acting_as: 'department_reviewer',
        oic_designation: null,
        ...baseMeta,
        is_configured_backup: false,
        block_code: null,
        block_message: null,
      };
    }
    if (ctx.assigneeSource === 'active_mayor') {
      const mayor = await resolveActiveMayor(client, todayInHrmsTimezone()).catch(() => null);
      if (mayor?.employee_id) {
        const mayorOic = ctx.workflowStepId && document.workflow_version != null
          ? await oic.findActiveOicDesignationForStep(client, {
              alternateUserId: user.id,
              primaryUserId: mayor.employee_id,
              documentType: document.document_type,
              workflowVersion: ctx.workflowVersion,
              workflowStepId: ctx.workflowStepId,
              action: requiredOicAction,
              lockForShare,
              requirePinnedStep: true,
            })
          : null;
        if (mayorOic) {
          return {
            allowed: true,
            acting_as: 'oic',
            oic_designation: mayorOic,
            ...baseMeta,
            primary_user_id: mayor.employee_id,
            is_configured_backup: false,
            block_code: null,
            block_message: null,
          };
        }
      }
    }
    return deny(
      'not_assigned_to_step',
      'Only the assigned reviewer for the current workflow step can perform this action.',
      baseMeta
    );
  }

  // Specific-users steps (Primary Assignee + optional Backup Assignees)
  let primaryRow = ctx.primaryRow;
  let backupRow =
    ctx.backupRows.find((b) => sameEntityId(b.user_id, user.id)) || null;

  // Compatibility fallback for unit-test mocks that only intercept the legacy
  // joined `getWorkflowStepAssigneeRecord` query (in real PostgreSQL, stepRow
  // and its assignees are always populated above).
  if (!primaryRow && !backupRow && ctx.allAssigneeRows.length === 0) {
    const legacyRow = await getWorkflowStepAssigneeRecord(client, {
      document,
      userId: user.id,
    });
    if (legacyRow && legacyRow.is_enabled !== false) {
      if (legacyRow.is_primary === false) {
        backupRow = { ...legacyRow, user_id: user.id };
      } else {
        primaryRow = { ...legacyRow, user_id: user.id };
      }
    }
  }

  const isPrimary = Boolean(primaryRow && sameEntityId(primaryRow.user_id, user.id));
  const isConfiguredBackup = Boolean(backupRow);

  if (isPrimary) {
    if (!assigneeAllowsAction(primaryRow, action)) {
      return deny(
        'assigned_but_action_not_allowed',
        `Your role on this step is not permitted to ${action} this document.`,
        baseMeta
      );
    }
    const suspended = await oic.findPrimarySuspensionOic(client, {
      primaryUserId: user.id,
      documentType: document.document_type,
      workflowStepId: ctx.workflowStepId,
      lockForShare,
    });
    if (suspended) {
      return deny(
        'primary_suspended_by_oic',
        `Your authority for this workflow step is temporarily delegated to ${suspended.alternate_user_name || 'your Officer-in-Charge'} (OIC Memo ${suspended.memo_number}).`,
        baseMeta
      );
    }
    return {
      allowed: true,
      acting_as: 'primary',
      oic_designation: null,
      ...baseMeta,
      is_configured_backup: false,
      block_code: null,
      block_message: null,
    };
  }

  // Backup Assignee or any non-primary employee: MANDATORY step-scoped OIC required
  if (isConfiguredBackup) {
    if (!primaryRow || !assigneeAllowsAction(primaryRow, action)) {
      return deny(
        'assigned_but_action_not_allowed',
        `Action "${action}" is not allowed on this workflow step.`,
        { ...baseMeta, is_configured_backup: true }
      );
    }
    if (ctx.workflowStepId && document.workflow_version != null) {
      const designation = await oic.findActiveOicDesignationForStep(client, {
        alternateUserId: user.id,
        primaryUserId: primaryRow.user_id,
        documentType: document.document_type,
        workflowVersion: ctx.workflowVersion,
        workflowStepId: ctx.workflowStepId,
        action: requiredOicAction,
        lockForShare,
        requirePinnedStep: true,
      });
      if (designation) {
        return {
          allowed: true,
          acting_as: 'oic',
          oic_designation: designation,
          ...baseMeta,
          is_configured_backup: true,
          block_code: null,
          block_message: null,
        };
      }
    }
    if (exactOicOnly) return deny('not_assigned_to_step', null, baseMeta);
    const diag = await oic.diagnoseOicBlockReason(client, {
      alternateUserId: user.id,
      primaryUserId: primaryRow.user_id,
      documentType: document.document_type,
      workflowStepId: ctx.workflowStepId,
      action: requiredOicAction,
    });
    return deny(diag.code, diag.message, { ...baseMeta, is_configured_backup: true });
  }

  // Report an applicable diagnostic for an alternate outside the configured backup list.
  if (primaryRow && !exactOicOnly) {
    const diag = await oic.diagnoseOicBlockReason(client, {
      alternateUserId: user.id,
      primaryUserId: primaryRow.user_id,
      documentType: document.document_type,
      workflowStepId: ctx.workflowStepId,
      action: requiredOicAction,
    });
    if (
      diag.code === 'oic_scope_mismatch' ||
      diag.code === 'oic_expired' ||
      diag.code === 'oic_revoked'
    ) {
      return deny(diag.code, diag.message, baseMeta);
    }
  }
  return deny(
    'not_assigned_to_step',
    'Only an assigned primary reviewer or authorized Officer-in-Charge for the current workflow step can perform this action.',
    baseMeta
  );
}

async function resolvePrimaryStepAssigneeIdsForOic(client, { document }) {
  const ctx = await resolveCurrentWorkflowStepContext(client, { document });
  const ids = [];
  if (ctx?.primaryRow?.user_id) ids.push(String(ctx.primaryRow.user_id));
  if (!ids.length && document?.current_holder_id) {
    ids.push(String(document.current_holder_id));
  }
  return [...new Set(ids)];
}

async function resolveOicWorkflowAuthority(
  client,
  { document, userId, action, lockForShare = false }
) {
  const res = await authorizeStepWorkflowAction(client, {
    user: { id: userId },
    document,
    action,
    lockForShare,
  });
  return res.allowed && res.acting_as === 'oic' ? res.oic_designation : null;
}

async function isAuthorizedMayorOrOic(
  client,
  { document, userId, action = 'approve', lockForShare = false, oicDesignation }
) {
  const ctx = await resolveCurrentWorkflowStepContext(client, { document });
  if (!oicDesignation && await isActiveMayor(client, userId)) {
    const oic = require('./docutrackerOicDesignationService');
    const suspended = await oic.findPrimarySuspensionOic(client, {
      primaryUserId: userId,
      documentType: document?.document_type || 'memo',
      workflowStepId: ctx?.workflowStepId || null,
      lockForShare,
    });
    return !suspended;
  }
  const oic = require('./docutrackerOicDesignationService');
  const mayor = await resolveActiveMayor(client, todayInHrmsTimezone()).catch(() => null);
  const mayorId = mayor?.employee_id || mayor?.id || null;
  if (!mayorId || oicDesignation === null || !ctx?.enabled || !ctx.workflowStepId ||
      document.workflow_version == null) return false;
  const designation = await oic.findActiveOicDesignationForStep(client, {
    alternateUserId: userId,
    primaryUserId: mayorId,
    documentType: document.document_type,
    workflowVersion: ctx.workflowVersion,
    workflowStepId: ctx.workflowStepId,
    action,
    lockForShare,
    requirePinnedStep: true,
  });
  return Boolean(designation && (!oicDesignation || designation.id === oicDesignation.id));
}

async function canUserPerformWorkflowAction(
  client,
  { user, document, action, lockForShare = false }
) {
  const decision = await authorizeStepWorkflowAction(client, {
    user,
    document,
    action,
    lockForShare,
  });
  return decision.allowed === true;
}

async function canUserPerformGeneralAction(client, { user, documentType, action }) {
  const canonicalAction = canonicalPermissionAction(action);
  if (canonicalAction === RELEASE_ACTION) {
    return hasReleasePermission(client, { user, documentType });
  }
  if (user?.role === 'admin') return true;
  if (!GENERAL_PERMISSION_ACTIONS.has(canonicalAction)) return false;
  const explicit = await hasPermission(client, {
    role: user.role,
    userId: user.id,
    documentType,
    action: canonicalAction,
  });
  return explicit === true;
}

async function getDepartmentName(client, departmentId) {
  const result = await client.query(
    'SELECT name FROM departments WHERE id = $1::uuid LIMIT 1',
    [departmentId]
  );
  return result.rows?.[0]?.name || null;
}

/**
 * Department review: primary reviewer first, then backups by rank. The
 * submitter is never eligible; when nobody else remains the step is blocked.
 */
async function resolveDepartmentReviewStepAssignees(client, { stepConfig, source, submitterUserId }) {
  const stepLabel = stepConfig?.step_order ?? 'unknown';
  const effectiveDate = todayInHrmsTimezone();
  let departmentId = null;
  let departmentName = null;

  if (source === 'submitter_department_reviewers') {
    if (!submitterUserId) {
      throw validationError(
        `Submitter department reviewer step ${stepLabel} has no document creator`
      );
    }
    const department = await getEmployeeDepartmentForDate(client, submitterUserId, effectiveDate);
    if (!department?.departmentId) {
      throw validationError(
        'The submitter has no active department assignment, so no department reviewer can be resolved. Assign the submitter to a department before submitting.'
      );
    }
    departmentId = department.departmentId;
    departmentName = department.departmentName;
  } else {
    if (!stepConfig?.department_id) {
      throw validationError(`Department reviewer step ${stepLabel} has no department`);
    }
    departmentId = stepConfig.department_id;
  }

  const resolved = await resolveDepartmentReviewers(client, {
    departmentId,
    effectiveDate,
    excludeUserId: submitterUserId || null,
  });
  const reviewerIds = resolved.reviewers
    .map((reviewer) => String(reviewer.reviewerId))
    .filter((id) => id && !(submitterUserId && sameEntityId(id, submitterUserId)));
  if (reviewerIds.length) return reviewerIds;

  const name = departmentName || (await getDepartmentName(client, departmentId)) || 'this department';
  const configured = submitterUserId
    ? await resolveDepartmentReviewers(client, { departmentId, effectiveDate })
    : { primary: null, reviewers: [] };
  if (configured.primary && sameEntityId(configured.primary.reviewerId, submitterUserId)) {
    throw validationError(
      `No eligible reviewer is configured for ${name}. The primary reviewer cannot review their own document. Assign a backup reviewer before submitting.`
    );
  }
  if (configured.reviewers.length) {
    throw validationError(
      `No eligible reviewer is configured for ${name}. The submitter is the only configured reviewer and cannot review their own document. Assign another reviewer before submitting.`
    );
  }
  throw validationError(
    `No reviewer is configured for ${name}. Assign a primary reviewer (Department Head) or a backup reviewer before submitting.`
  );
}

async function resolveStepAssignees(client, {
  explicitAssigneeId,
  stepConfig,
  currentHolderId,
  documentType,
  workflowVersion,
  submitterUserId = null,
}) {
  const type = String(stepConfig?.assignee_type || '').trim().toLowerCase();
  const source = String(
    stepConfig?.assignee_source || stepConfig?.assigneeSource || 'specific_users'
  ).trim().toLowerCase();

  // Explicit assignee (must be pre-sanitized at workflow entry points for non-admins).
  if (explicitAssigneeId) {
    if (
      isDynamicDepartmentAssigneeSource(source) &&
      submitterUserId &&
      sameEntityId(explicitAssigneeId, submitterUserId)
    ) {
      throw validationError(
        'The document creator cannot review their own document at a department review step.'
      );
    }
    const valid = await validateAssignee(client, explicitAssigneeId);
    if (!valid) throw validationError(`Invalid assignee '${explicitAssigneeId}'`);
    return [explicitAssigneeId];
  }

  if (isDynamicDepartmentAssigneeSource(source)) {
    if(source==='active_mayor' || source==='final_hr_reviewers') {
      const reviewers=source==='active_mayor'
        ? await resolveActiveMayor(client,todayInHrmsTimezone()).then(m=>m?[m.employee_id]:[])
        : await require('./leaveFinalReviewerService').resolveFinalLeaveReviewerConfiguration(client).then(c=>c.reviewers.map(r=>r.id));
      const ids=reviewers.filter(id=>!submitterUserId || !sameEntityId(id,submitterUserId));
      if(!ids.length)throw validationError('No eligible active authority is available for this workflow step. Configure another reviewer or backup.');
      return ids;
    }
    return resolveDepartmentReviewStepAssignees(client, { stepConfig, source, submitterUserId });
  }

  if (type === 'user' || !type) {
    // ALWAYS try to pull primary + backup assignees from the normalized table first.
    // This is the correct source of truth for both department-scoped and plain user steps.
    if (stepConfig?.step_order && documentType && workflowVersion) {
      const versionToUse = workflowVersion ?? null;
      const r = await client.query(
        `SELECT a.user_id::text AS user_id
         FROM docutracker_workflow_steps s
         JOIN docutracker_workflow_step_assignees a
           ON a.step_id = s.id
         JOIN users u ON u.id = a.user_id
         WHERE s.document_type = $1
           AND s.workflow_version = $2
           AND s.step_order = $3
           AND (s.enabled IS NULL OR s.enabled = true)
           AND a.is_enabled = true
           AND (u.is_active IS NULL OR u.is_active = true)
           AND COALESCE(u.employment_status, 'active') = 'active'
         ORDER BY a.is_primary DESC, a.backup_rank ASC NULLS LAST, a.created_at ASC`,
        [documentType, versionToUse, stepConfig.step_order]
      );
      const fromDb = (r.rows || []).map((x) => x.user_id).filter(Boolean);
      if (fromDb.length) return fromDb;
      const normalized = await client.query(
        `SELECT id FROM docutracker_workflow_steps
         WHERE document_type = $1 AND workflow_version = $2 AND step_order = $3
         LIMIT 1`,
        [documentType, versionToUse, stepConfig.step_order]
      );
      if (normalized.rows?.length) {
        throw validationError(`No active assignee found for step ${stepConfig.step_order}. Configure an eligible primary or backup reviewer.`);
      }
    }

    // Fallback: legacy JSON-configured user_ids from routing config.
    const configured =
      Array.isArray(stepConfig?.user_ids) ? stepConfig.user_ids.filter(Boolean) : [];
    const candidate = currentHolderId ? [currentHolderId] : [];
    const ids = configured.length ? configured : candidate;

    if (!ids.length) {
      throw validationError(
        `No valid assignee configured for step ${stepConfig?.step_order ?? 'unknown'}`
      );
    }
    // Filter to active users.
    const active = [];
    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      const ok = await validateAssignee(client, id);
      if (ok) active.push(id);
    }
    if (!active.length) {
      throw validationError(
        `No active assignee found for step ${stepConfig?.step_order ?? 'unknown'}`
      );
    }
    return active;
  }


  // For legacy step types, keep single-resolve behavior but return as a 1-element array.
  const single = await resolveStepAssignee(client, { explicitAssigneeId: null, stepConfig, currentHolderId });
  return single ? [single] : [];
}

async function isUserAssignedToCurrentStep(client, { document, userId }) {
  if (!document || !userId) return false;
  try {
    // PRIMARY PATH: read from the committed routing-record-assignees snapshot.
    // This is more reliable than re-resolving from config (config may have changed)
    // and correctly includes both primary and backup assignees.
    const step = Number(document.current_step || 1);
    const snapRes = await client.query(
      `SELECT 1
       FROM docutracker_routing_records rr
       JOIN docutracker_routing_record_assignees a
         ON a.routing_record_id = rr.id
       WHERE rr.document_id = $1
         AND rr.step_order = $2
         AND a.user_id = $3::uuid
       LIMIT 1`,
      [document.id, step, userId]
    );
    if (snapRes.rowCount > 0) return true;

    // FALLBACK: snapshot table is empty (document just created, or legacy).
    // Re-resolve from workflow config.
    const config = await getRoutingConfig(
      client,
      document.document_type,
      document.workflow_version || null
    );
    const steps = ensureValidWorkflowConfig(config, document.document_type);
    const stepCfg = getStepByOrder(steps, step);
    if (!stepCfg) return false;

    const assignees = await resolveStepAssignees(client, {
      explicitAssigneeId: null,
      stepConfig: stepCfg,
      currentHolderId: document.current_holder_id || null,
      documentType: document.document_type,
      workflowVersion: document.workflow_version || (config?.version ?? null),
      submitterUserId: document.created_by || null,
    });
    return assignees.includes(userId);
  } catch (_) {
    return false;
  }
}

async function isUserAssignedToAnyStep(client, { document, userId }) {
  if (!document || !userId) return false;
  try {
    // Routing snapshots are created when a document reaches a step. Preserve
    // their visibility even when the document is returned to an earlier step.
    const snapRes = await client.query(
      `SELECT 1
       FROM docutracker_routing_records rr
       JOIN docutracker_routing_record_assignees a
         ON a.routing_record_id = rr.id
       WHERE rr.document_id = $1
         AND a.user_id = $2::uuid
       LIMIT 1`,
      [document.id, userId]
    );
    if (snapRes.rowCount > 0) return true;

    // Check if the user has any historical actions on the document.
    const histRes = await client.query(
      `SELECT 1
       FROM docutracker_document_history
       WHERE document_id = $1
         AND actor_id = $2::uuid
       LIMIT 1`,
      [document.id, userId]
    );
    if (histRes.rowCount > 0) return true;

    return false;
  } catch (_) {
    return false;
  }
}

async function isUserAssignedSignature(client, { document, userId, unsignedOnly = false }) {
  if (!document?.id || !userId) return false;
  try {
    const result = await client.query(
      `SELECT 1 FROM docutracker_signature_fields
       WHERE document_id = $1 AND assigned_signer_id = $2::uuid
         ${unsignedOnly ? 'AND signed_at IS NULL AND locked_at IS NULL' : ''}
       LIMIT 1`,
      [document.id, userId]
    );
    return result.rowCount > 0;
  } catch (error) {
    if (error?.code === '42P01') return false;
    throw error;
  }
}

const PROTECTED_PARTICIPATION_SQL = `
    h.action IN ('approved', 'forwarded', 'rejected', 'returned')
    AND h.oic_designation_id IS NULL
    AND h.on_behalf_of_user_id IS NULL
    AND NULLIF(h.metadata->>'oic_designation_id', '') IS NULL`;

async function hasProtectedStepAuthority(client, user, document, stepContext) {
  for (const action of WORKFLOW_STEP_ACTIONS) {
    const authority = await authorizeStepWorkflowAction(client, {
      user, document, action, stepContext, exactOicOnly: true, ignorePhysicalReceiptGate: true,
    });
    if (authority.allowed) return true;
  }
  return false;
}

// Shared only within one list, report or notification request. The live workflow
// authorizer remains responsible for both single-document reads and actions.
function createDocumentViewBatch(client, user) {
  let viewRows;
  let departments;
  const stepContexts = new Map();
  const stepAuthorities = new Map();
  const signingAuthorities = new Map();
  const keyFor = (document) => JSON.stringify([document.document_type, document.workflow_version, document.current_step]);
  const cache = (map, key, loadValue) => {
    if (!map.has(key)) map.set(key, loadValue());
    return map.get(key);
  };
  const stepAuthority = async (document) => {
    const key = keyFor(document);
    const step = await cache(stepContexts, key, () => resolveCurrentWorkflowStepContext(client, { document }));
    if (!step.enabled) return { step, allowed: false };
    const authorize = () => hasProtectedStepAuthority(client, user, document, step);
    // Department and named-role decisions can depend on the document.
    const allowed = !step.isDynamic && step.workflowStepId && step.primaryRow && document.workflow_version != null
      ? await cache(stepAuthorities, key, authorize)
      : await authorize();
    return { step, allowed };
  };
  return async (rows) => {
    const documents = rows.filter((doc) => doc && !doc.deleted_at &&
      (user.role === 'admin' || isProtectedDocument(doc)));
    if (!documents.length) return new Map();
    viewRows ||= fetchAllPermissionRowsForAction(client, { role: user.role, userId: user.id, action: 'view' });
    const permissions = await viewRows;
    const decisions = new Map(documents.map((doc) => [doc.id, resolveUserSpecificPermissionFromRows(permissions, {
      userId: user.id, documentType: doc.document_type,
    })]));
    const protectedRows = documents.filter((doc) => isProtectedDocument(doc) &&
      decisions.get(doc.id) !== false && !sameEntityId(doc.created_by, user.id));
    const protectedIds = protectedRows.map((doc) => doc.id);
    const confidentialIds = protectedRows.filter((doc) => classificationOf(doc) === 'confidential').map((doc) => doc.id);
    const [signatures, history] = await Promise.all([
      protectedIds.length ? client.query(
        `SELECT document_id AS id, bool_or(signed_at IS NULL AND locked_at IS NULL) AS unsigned
         FROM docutracker_signature_fields WHERE assigned_signer_id = $1 AND document_id = ANY($2::uuid[])
         GROUP BY document_id`, [user.id, protectedIds],
      ) : { rows: [] },
      confidentialIds.length ? client.query(
        `SELECT DISTINCT h.document_id AS id FROM docutracker_document_history h
         WHERE h.actor_id = $1 AND h.document_id = ANY($2::uuid[]) AND ${PROTECTED_PARTICIPATION_SQL}`,
        [user.id, confidentialIds],
      ) : { rows: [] },
    ]);
    const signers = new Map(signatures.rows.map((row) => [row.id, row.unsigned]));
    const participants = new Set(history.rows.map((row) => row.id));
    const facts = {
      signers, participants, stepAuthority,
      signingAuthority: (document, query) => cache(signingAuthorities, keyFor(document), query),
      departments: () => (departments ||= listUserDepartmentIds(client, user.id)),
    };
    return new Map(await Promise.all(documents.map(async (doc) => {
      const granted = decisions.get(doc.id);
      const relationship = granted === false ? null : isProtectedDocument(doc)
        ? await getProtectedViewRelationship(client, user, doc, granted, facts)
        : 'administrator';
      return [doc.id, relationship];
    })));
  };
}

async function getProtectedViewRelationship(client, user, document, employeeView, facts = null) {
  if (sameEntityId(document.created_by, user.id)) return 'creator';
  const restricted = classificationOf(document) === 'restricted';
  const status = normalizeStatus(document.status);
  const active = !TERMINAL_STATUSES.has(status) && !document.released_at;
  if ((!restricted || active) && (facts
    ? (restricted ? facts.signers.get(document.id) === true : facts.signers.has(document.id))
    : await isUserAssignedSignature(client, { document, userId: user.id, unsignedOnly: restricted }))) {
    return 'signatory';
  }
  if (active && document.current_step && !isDraftOrWipDocument(document, status)) {
    const cached = facts && await facts.stepAuthority(document);
    const stepContext = cached?.step || await resolveCurrentWorkflowStepContext(client, { document });
    if (stepContext.enabled) {
      // Use the action authority behind the live step. Routing snapshots include backups.
      if (cached ? cached.allowed : await hasProtectedStepAuthority(client, user, document, stepContext)) return 'workflow';
      const primary = stepContext.primaryRow?.user_id;
      if (primary && document.workflow_version != null && stepContext.workflowStepId &&
          stepContext.backupRows.some((backup) => sameEntityId(backup.user_id, user.id))) {
        const { findActiveOicDesignationForStep } = require('./docutrackerOicDesignationService');
        const findDesignation = () => findActiveOicDesignationForStep(client, {
          alternateUserId: user.id,
          primaryUserId: primary,
          documentType: document.document_type,
          workflowVersion: stepContext.workflowVersion,
          workflowStepId: stepContext.workflowStepId,
          action: 'sign_in_app',
          requirePinnedStep: true,
        });
        const designation = await (facts ? facts.signingAuthority(document, findDesignation) : findDesignation());
        if (designation && await isUserAssignedSignature(client, { document, userId: primary, unsignedOnly: true })) {
          return 'workflow';
        }
      }
    }
  }
  if (!restricted) {
    if (facts ? facts.participants.has(document.id) : (await client.query(
      `SELECT 1 FROM docutracker_document_history h
       WHERE h.document_id = $1 AND h.actor_id = $2
         AND ${PROTECTED_PARTICIPATION_SQL}
       LIMIT 1`,
      [document.id, user.id],
    )).rowCount > 0) return 'former_participant';
  }
  // Existing releases identify a department rather than individual recipients.
  // A named employee View grant plus current membership establishes this relationship.
  if (employeeView === true && isReleaseTrackedDocument(document) &&
      document.released_at && document.released_to_department_id && !document.archived_at) {
    const departments = await (facts ? facts.departments() : listUserDepartmentIds(client, user.id));
    if (departments.includes(String(document.released_to_department_id))) return 'release';
  }
  return null;
}

async function protectedOrAdminViewRelationship(client, user, document, prefetched = null) {
  const viewRows = prefetched || await fetchPermissionRows(client, {
    role: user.role, userId: user.id, documentType: document.document_type, action: 'view',
  });
  const employeeView = resolveUserSpecificPermissionFromRows(viewRows, {
    userId: user.id, documentType: document.document_type,
  });
  if (employeeView === false) return null;
  return isProtectedDocument(document)
    ? getProtectedViewRelationship(client, user, document, employeeView)
    : 'administrator';
}

async function canUserPerformDocumentAction(client, { user, document, action }) {
  if (!user?.id || !document || document.deleted_at) return false;
  if (action === 'download') {
    if (!(await canUserPerformDocumentAction(client, { user, document, action: 'view' }))) return false;
    const context = permissionContext(user, document.document_type);
    const rows = await fetchPermissionRows(client, { ...context, role: user.role, action });
    return resolvePermissionDecisionFromRows(rows, context) !== false;
  }
  if (action === 'view' && (isProtectedDocument(document) || user.role === 'admin')) {
    return Boolean(await protectedOrAdminViewRelationship(client, user, document));
  }
  if (isProtectedDocument(document) && (action === 'edit' || action === 'delete') &&
      !(await canUserPerformDocumentAction(client, { user, document, action: 'view' }))) {
    return false;
  }
  if (action === RELEASE_ACTION) return canReleaseDocument(client, { user, document });
  if (
    (action === 'edit' || action === 'delete') &&
    nativeDocumentContentIsLocked(document)
  ) {
    return false;
  }
  if (PHYSICAL_CUSTODY_ACTIONS.includes(action)) return false;
  const relationship = getRelationshipFlags(document, user);
  if (relationship.isAdmin && !WORKFLOW_STEP_ACTIONS.has(action) && action !== RELEASE_ACTION) {
    return true;
  }

  const status = normalizeStatus(document.status);
  const isWip = isDraftOrWipDocument(document, status);

  // WIP (Draft) logic:
  if (isWip) {
    if (action === 'view') {
      const viewRows = await fetchPermissionRows(client, {
        role: user.role,
        userId: user.id,
        documentType: document.document_type,
        action: 'view',
      });
      const userSpecific = resolveUserSpecificPermissionFromRows(viewRows, {
        userId: user.id,
        documentType: document.document_type,
      });
      if (userSpecific === false) return false;
      if (relationship.isCreator) return true;
      return isUserAssignedSignature(client, { document, userId: user.id });
    }
    // Creator can edit or delete their own draft.
    if (action === 'edit' || action === 'delete') {
      return relationship.isCreator;
    }
    // Only authorized users (e.g. HR, Supervisors) can submit.
    if (action === 'submit') {
      return hasPermission(client, {
        role: user.role,
        userId: user.id,
        documentType: document.document_type,
        action: 'submit',
      });
    }
    return false; // No workflow actions (approve/forward) allowed for drafts.
  }

  // Once submitted (not a draft):
  if (action === 'edit' || action === 'delete') {
    // Lock document from creator once it enters workflow.
    return false;
  }

  // Workflow actions: only an assignee of the active step may act.
  if (WORKFLOW_STEP_ACTIONS.has(action)) {
    const allowedFrom = TRANSITION_ALLOWED_FROM[action];
    if (!allowedFrom?.has(status)) return false;
    if (action === 'return' && Number(document.current_step || 1) <= 1) {
      return false;
    }
    if (action === 'forward') {
      try {
        const config = await getRoutingConfig(
          client,
          document.document_type,
          document.workflow_version || null
        );
        if (!nextStepFromConfig(config, Number(document.current_step || 1))) {
          return false;
        }
      } catch (_) {
        return false;
      }
    }
    const allowedByWorkflow = await canUserPerformWorkflowAction(client, {
      user,
      document,
      action,
    });
    if (!allowedByWorkflow || action !== 'approve') return allowedByWorkflow;
    try {
      if (!(await isMayorFinalApproval(client, { document }))) return true;
    } catch (_) {
      return false;
    }
    return isAuthorizedMayorOrOic(client, {
      document,
      userId: user.id,
      action: 'approve',
    });
  }

  // View is relationship-scoped (not role-wide browse). User-specific deny still wins.
  if (action === 'view') {
    const viewRows = await fetchPermissionRows(client, {
      role: user.role,
      userId: user.id,
      documentType: document.document_type,
      action: 'view',
    });
    const userSpecific = resolveUserSpecificPermissionFromRows(viewRows, {
      userId: user.id,
      documentType: document.document_type,
    });
    if (userSpecific === false) return false;

    if (relationship.isCreator || relationship.isReviewer) return true;
    if (await isUserAssignedSignature(client, { document, userId: user.id })) return true;
    if (await isUserAssignedToCurrentStep(client, { document, userId: user.id })) return true;
    if (await isUserAssignedToAnyStep(client, { document, userId: user.id })) return true;
    // Active verified step-scoped OIC for the current responsible primary officer
    try {
      const oic = require('./docutrackerOicDesignationService');
      const hasStepScope = await oic.hasOicStepScopeSchema(client);
      const stepCtx = await resolveCurrentWorkflowStepContext(client, { document });
      const scopes = await oic.listActiveDelegatedScopesForAlternate(client, user.id);
      if (hasStepScope) {
        if (stepCtx?.workflowStepId && stepCtx?.primaryRow?.user_id) {
          const matchesStepOic = scopes.some(
            (s) =>
              String(s.document_type) === String(document.document_type) &&
              sameEntityId(s.primary_user_id, stepCtx.primaryRow.user_id) &&
              sameEntityId(s.workflow_step_id, stepCtx.workflowStepId)
          );
          if (matchesStepOic) return true;
        }
      } else {
        const primaryId = stepCtx?.primaryRow?.user_id || document.current_holder_id || null;
        if (primaryId) {
          const matchesLegacyOic = scopes.some(
            (s) =>
              String(s.document_type) === String(document.document_type) &&
              sameEntityId(s.primary_user_id, primaryId)
          );
          if (matchesLegacyOic) return true;
        }
      }
    } catch (_) {}
    if (document.originating_department_id) {
      const reviewed = await listReviewedDepartments(client, user.id);
      if (isDepartmentQueueDocument(document, new Set(reviewed.map((d) => String(d.id))))) {
        return true;
      }
    }
    const releaseAccess = await getReleaseViewAccess(client, { user, document, viewRows });
    return releaseAccess.releaser || releaseAccess.recipient;
  }

  // Other general type-level actions use permission rows.
  if (GENERAL_PERMISSION_ACTIONS.has(action)) {
    return canUserPerformGeneralAction(client, {
      user,
      documentType: document.document_type,
      action,
    });
  }

  const explicit = await hasPermission(client, {
    role: user.role,
    userId: user.id,
    documentType: document.document_type,
    action,
  });
  if (explicit !== null) return explicit;
  return false; // default deny
}

async function canUserPerformTypeAction(client, { user, documentType, action }) {
  return canUserPerformGeneralAction(client, { user, documentType, action });
}

async function getEffectivePermissionExplanation(client, { user, action, documentType, document = null }) {
  const canonicalAction = canonicalPermissionAction(action);
  if (document && canonicalAction === 'download') documentType = document.document_type;
  const relationship = getRelationshipFlags(document, user);
  const scopeType = document ? 'document' : 'type';
  if (
    document &&
    (canonicalAction === 'edit' || canonicalAction === 'delete') &&
    nativeDocumentContentIsLocked(document)
  ) {
    const released = Boolean(document.released_at || document.releasedAt);
    return {
      scope: scopeType,
      action: canonicalAction,
      document_type: documentType,
      explicit_matches: [],
      explicit_decision: false,
      fallback_decision: false,
      final_decision: false,
      relationship,
      reason: released ? 'released_content_locked' : 'content_locked',
    };
  }
  if (
    relationship.isAdmin &&
    !WORKFLOW_STEP_ACTIONS.has(canonicalAction) &&
    canonicalAction !== RELEASE_ACTION &&
    !PHYSICAL_CUSTODY_ACTIONS.includes(canonicalAction) &&
    !(document && canonicalAction === 'download')
  ) {
    return {
      scope: scopeType,
      action: canonicalAction,
      document_type: documentType,
      explicit_matches: [],
      explicit_decision: true,
      fallback_decision: true,
      final_decision: true,
      reason: 'admin_override',
    };
  }

  // Workflow actions: explained via selected-person workflow rules.
  if (WORKFLOW_STEP_ACTIONS.has(canonicalAction)) {
    if (!document) {
      return {
        scope: scopeType,
        action: canonicalAction,
        document_type: documentType,
        explicit_matches: [],
        explicit_decision: null,
        fallback_decision: false,
        final_decision: false,
        relationship,
        reason: 'workflow_action_requires_document',
      };
    }
    const isHolder = isCurrentHolder(document, user.id);
    const isAssigned = await isUserAssignedToCurrentStep(client, { document, userId: user.id });
    const stepAuth = await authorizeStepWorkflowAction(client, {
      user,
      document,
      action: canonicalAction,
    });
    const allowed = await canUserPerformDocumentAction(client, {
      user,
      document,
      action: canonicalAction,
    });
    const holderStatus = allowed ? null : await getDepartmentReviewHolderStatus(client, document);
    const reason = allowed
      ? (stepAuth.acting_as === 'oic'
          ? 'active_oic_designation'
          : isHolder
            ? 'current_holder'
            : 'step_assignee')
      : holderStatus && !holderStatus.holderEligible && !isDraftOrWipDocument(document)
          ? 'reassignment_required'
      : document.physical_receipt_gate_handoff_id &&
            TRANSITION_ALLOWED_FROM[canonicalAction]?.has(normalizeStatus(document.status))
          ? 'physical_receipt_required'
      : stepAuth.block_code || 'blocked_by_workflow_rule';
    return {
      scope: scopeType,
      action: canonicalAction,
      document_type: documentType,
      explicit_matches: [],
      explicit_decision: null,
      fallback_decision: allowed,
      final_decision: allowed,
      relationship: {
        ...relationship,
        isCurrentHolder: isHolder,
        isStepAssignee: isAssigned,
        actingAsOic: stepAuth.acting_as === 'oic',
        isConfiguredBackup: stepAuth.is_configured_backup === true,
      },
      reason,
      reason_message: allowed ? null : stepAuth.block_message || null,
      oic_context:
        stepAuth.acting_as === 'oic' && stepAuth.oic_designation
          ? {
              designation_id: stepAuth.oic_designation.id,
              version_no: Number(stepAuth.oic_designation.version_no || 1),
              acting_title: stepAuth.oic_designation.acting_title,
              memo_number: stepAuth.oic_designation.memo_number,
              effective_end_at: stepAuth.oic_designation.effective_end_at,
              step_label: stepAuth.step_label,
              workflow_step_id: stepAuth.workflow_step_id,
              allowed_actions: stepAuth.oic_designation.allowed_actions || [],
            }
          : null,
    };
  }

  const rows = await fetchPermissionRows(client, {
    role: user.role,
    userId: user.id,
    documentType,
    action: canonicalAction,
  });
  const ranked = rows
    .map((row) => ({
      row,
      score: permissionPriority(row, {
        userId: user.id,
        roleIds: getRoleVariants(user.role),
        documentType,
      }),
    }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score);
  const explicitMatches = ranked.map((entry) => ({
    score: entry.score,
    user_id: entry.row.user_id,
    role_id: entry.row.role_id,
    document_type: entry.row.document_type,
    granted: entry.row.granted === true,
  }));

  if (document && canonicalAction === 'download') {
    const canView = !document.deleted_at && await canUserPerformDocumentAction(client, {
      user, document, action: 'view',
    });
    const explicitDecision = ranked.length ? ranked[0].row.granted === true : null;
    return {
      scope: scopeType,
      action: canonicalAction,
      document_type: documentType,
      explicit_matches: explicitMatches,
      explicit_decision: explicitDecision,
      fallback_decision: canView && explicitDecision === null,
      final_decision: canView && explicitDecision !== false,
      relationship,
      reason: !canView ? 'view_blocked' : explicitDecision === null ? 'fallback_rule' : 'explicit_permission',
    };
  }

  if (canonicalAction === RELEASE_ACTION && document) {
    const explicitDecision = ranked.length ? ranked[0].row.granted === true : null;
    const allowed = await canReleaseDocument(client, { user, document });
    const reason = allowed
      ? 'explicit_permission'
      : !document.release_required || document.source_module
        ? 'release_not_required'
        : normalizeStatus(document.status) !== 'approved'
          ? 'awaiting_final_approval'
          : document.released_at
            ? 'already_released'
            : explicitDecision === true
              ? 'view_blocked'
              : 'release_permission_required';
    return {
      scope: scopeType,
      action: canonicalAction,
      document_type: documentType,
      explicit_matches: explicitMatches,
      explicit_decision: explicitDecision,
      fallback_decision: false,
      final_decision: allowed,
      relationship,
      reason,
    };
  }

  if (canonicalAction === 'view' && document) {
    const userSpecificDecision = resolveUserSpecificPermissionFromRows(rows, {
      userId: user.id,
      documentType,
    });
    const isHolder = isCurrentHolder(document, user.id);
    const isAssigned = await isUserAssignedToCurrentStep(client, {
      document,
      userId: user.id,
    });
    const isSignatureSigner = await isUserAssignedSignature(client, {
      document,
      userId: user.id,
    });
    const directRelationship =
      relationship.isCreator ||
      isHolder ||
      isAssigned ||
      isSignatureSigner ||
      (await isUserAssignedToAnyStep(client, { document, userId: user.id }));
    const releaseAccess = directRelationship
      ? { releaser: false, recipient: false }
      : await getReleaseViewAccess(client, { user, document, viewRows: rows });
    const relationshipAllowed =
      directRelationship || releaseAccess.releaser || releaseAccess.recipient;

    if (userSpecificDecision === false) {
      return {
        scope: scopeType,
        action: canonicalAction,
        document_type: documentType,
        explicit_matches: ranked.map((entry) => ({
          score: entry.score,
          user_id: entry.row.user_id,
          role_id: entry.row.role_id,
          document_type: entry.row.document_type,
          granted: entry.row.granted === true,
        })),
        explicit_decision: false,
        fallback_decision: relationshipAllowed,
        final_decision: false,
        relationship: {
          ...relationship,
          isCurrentHolder: isHolder,
          isStepAssignee: isAssigned,
          isSignatureSigner,
        },
        reason: 'explicit_permission',
      };
    }

    const allowed =
      userSpecificDecision === true ? true : relationshipAllowed;
    const reason = allowed
      ? userSpecificDecision === true
        ? 'explicit_permission'
        : relationship.isCreator
          ? 'creator'
          : isHolder
            ? 'current_holder'
            : isAssigned
              ? 'step_assignee'
              : isSignatureSigner
                ? 'signature_signer'
              : releaseAccess.recipient
                ? 'release_recipient'
              : releaseAccess.releaser
                ? 'authorized_releaser'
              : 'past_participant'
      : 'relationship_required';

    return {
      scope: scopeType,
      action: canonicalAction,
      document_type: documentType,
      explicit_matches: ranked.map((entry) => ({
        score: entry.score,
        user_id: entry.row.user_id,
        role_id: entry.row.role_id,
        document_type: entry.row.document_type,
        granted: entry.row.granted === true,
      })),
      explicit_decision: userSpecificDecision,
      fallback_decision: relationshipAllowed,
      final_decision: allowed,
      relationship: {
        ...relationship,
        isCurrentHolder: isHolder,
        isStepAssignee: isAssigned,
        isSignatureSigner,
      },
      reason,
    };
  }

  const explicitDecision = ranked.length ? ranked[0].row.granted === true : null;
  const fallbackDecision = false;
  const finalDecision = explicitDecision !== null ? explicitDecision : fallbackDecision;

  return {
    scope: scopeType,
    action: canonicalAction,
    document_type: documentType,
    explicit_matches: ranked.map((entry) => ({
      score: entry.score,
      user_id: entry.row.user_id,
      role_id: entry.row.role_id,
      document_type: entry.row.document_type,
      granted: entry.row.granted === true,
    })),
    explicit_decision: explicitDecision,
    fallback_decision: fallbackDecision,
    final_decision: finalDecision,
    relationship,
    reason: explicitDecision !== null ? 'explicit_permission' : 'fallback_rule',
  };
}

async function ensureDocumentViewAccess(client, document, user) {
  return canUserPerformDocumentAction(client, {
    user,
    document,
    action: 'view',
  });
}

async function filterUnpersistedSourceRows(db, rows) {
  if (!rows.length) return rows;
  const canonical = (value) => String(value || '').trim().toLowerCase();
  const key = (sourceModule, sourceTable, sourceId) =>
    JSON.stringify([sourceModule, sourceTable, sourceId].map(canonical));
  const result = await db.query(
    `SELECT s.module, s.table_name, s.record_id
     FROM unnest($1::text[], $2::text[], $3::text[]) AS s(module, table_name, record_id)
     WHERE EXISTS (
       SELECT 1 FROM docutracker_documents d
       WHERE lower(btrim(d.source_module)) = s.module
         AND (lower(btrim(d.source_table)) = s.table_name OR (
           NULLIF(btrim(d.source_table), '') IS NULL
           AND d.confidentiality_level IN ('confidential', 'restricted')
         ))
         AND lower(btrim(d.source_record_id::text)) = s.record_id AND d.deleted_at IS NULL
     )`,
    [
      rows.map((row) => canonical(row.source_module)),
      rows.map((row) => canonical(row.source_table)),
      rows.map((row) => canonical(row.source_record_id)),
    ],
  );
  const persisted = new Set(result.rows.map((row) => key(row.module, row.table_name, row.record_id)));
  return rows.filter((row) => !persisted.has(key(row.source_module, row.source_table, row.source_record_id)));
}

async function canReadPersistedSourceCounterpart(db, user, sourceModule, sourceTable, sourceId, action = 'view') {
  const result = await db.query(
    `SELECT * FROM docutracker_documents
     WHERE lower(btrim(source_module)) = $1
       AND (lower(btrim(source_table)) = $2 OR NULLIF(btrim(source_table), '') IS NULL)
       AND lower(btrim(source_record_id::text)) = $3
       AND deleted_at IS NULL AND confidentiality_level IN ('confidential', 'restricted')`,
    [sourceModule, sourceTable, sourceId].map((value) => String(value || '').trim().toLowerCase()),
  );
  const allowed = await Promise.all(result.rows.map((document) =>
    canUserPerformDocumentAction(db, { user, document, action })));
  return allowed.every(Boolean);
}

async function listDocuments(pool, user, filters = {}) {
  if (parseLimitOffset(filters).offsetVal > MAX_LIST_OFFSET) {
    throw validationError(`offset must be at most ${MAX_LIST_OFFSET}.`);
  }
  const where = ['d.deleted_at IS NULL'];
  const params = [];
  let i = 1;

  if (filters.type && filters.type !== 'All') {
    where.push(`d.document_type = $${i++}`);
    params.push(filters.type);
  }

  const status = normalizeStatus(filters.status);
  if (filters.status && filters.status !== 'All' && VALID_STATUSES.has(status)) {
    where.push(`d.status = $${i++}`);
    params.push(status);
  }

  if (filters.holderId) {
    where.push(`d.current_holder_id = $${i++}`);
    params.push(filters.holderId);
  }
  if (filters.createdBy) {
    where.push(`d.created_by = $${i++}`);
    params.push(filters.createdBy);
  }
  if (filters.sourceModule) {
    where.push(`d.source_module = $${i++}`);
    params.push(filters.sourceModule);
  }
  if (filters.sourceTable) {
    where.push(`d.source_table = $${i++}`);
    params.push(filters.sourceTable);
  }
  const search = String(filters.q || '').trim().toLowerCase();
  const departmentScope = filters.scope === 'department';
  if (departmentScope) {
    const reviewed = await listReviewedDepartments(pool, user.id);
    if (!reviewed.length) return { documents: [], source_warnings: [] };
    where.push(`d.originating_department_id = ANY($${i++}::uuid[])`);
    params.push(reviewed.map((d) => d.id));
    where.push(`NOT ${DRAFT_OR_WIP_SQL}`);
  }

  if (user.role !== 'admin') {
    const visibility = await buildNativeVisibilityPredicate(pool, user, i, {
      includeDepartmentQueue: departmentScope,
    });
    where.push(`(${visibility.sql} OR d.confidentiality_level IN ('confidential', 'restricted'))`);
    params.push(...visibility.params);
    i += visibility.params.length;
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { limitVal, offsetVal } = parseLimitOffset(filters);
  // Scan ordered candidates in bounded batches. Only authorized rows consume page slots.
  const pageEnd = offsetVal + limitVal;
  const batchSize = Math.max(50, limitVal);
  const baseRows = [];
  const viewBatch = createDocumentViewBatch(pool, user);
  for (let candidateOffset = 0; baseRows.length < pageEnd; candidateOffset += batchSize) {
    const result = await pool.query(
      `SELECT d.*,
            creator.full_name AS creator_name,
            holder.full_name AS assignee_name,
            orig_dept.name AS originating_department_name,
            COALESCE(
              ARRAY(
                SELECT DISTINCT sf.assigned_signer_id::text
                FROM docutracker_signature_fields sf
                WHERE sf.document_id = d.id
              ),
              '{}'::text[]
            ) AS signature_signer_ids
     FROM docutracker_documents d
     LEFT JOIN users creator ON creator.id = d.created_by
     LEFT JOIN users holder ON holder.id = d.current_holder_id
     LEFT JOIN departments orig_dept ON orig_dept.id = d.originating_department_id
     ${whereSql}
     ORDER BY d.created_at DESC, d.id DESC
     LIMIT $${i} OFFSET $${i + 1}`,
      [...params, batchSize, candidateOffset],
    );
    const visible = await filterDocumentsViewableByUser(pool, user, result.rows, {
      includeDepartmentQueue: departmentScope,
      viewBatch,
    });
    baseRows.push(...visible.filter((row) => !search || [
      row.title, row.description, row.source_title, row.document_number,
      row.official_document_number, row.originating_department_name,
    ].some((value) => matchesTextFilter(value, search))));
    if (result.rows.length < batchSize) break;
  }

  if (departmentScope) {
    return {
      documents: baseRows
        .filter((row) => !isDraftOrWipDocument(row))
        .slice(offsetVal, pageEnd)
        .map(mapDocumentRow),
      source_warnings: [],
    };
  }

  const baseMapped = baseRows.map(mapDocumentRow);
  const { rows: sourceMapped, sourceWarnings } = await listSourceBackedDocuments(pool, user, filters);
  const merged = [
    ...baseMapped,
    ...await filterUnpersistedSourceRows(pool, sourceMapped),
  ].sort((a, b) => {
    const aTime = new Date(a.created_at || 0).getTime();
    const bTime = new Date(b.created_at || 0).getTime();
    return bTime - aTime || String(b.id).localeCompare(String(a.id));
  });

  return {
    documents: merged.slice(offsetVal, offsetVal + limitVal),
    source_warnings: sourceWarnings,
  };
}

async function getDocumentBundle(pool, id, user) {
  const docResult = await pool.query('SELECT * FROM docutracker_documents WHERE id = $1', [id]);
  if (!docResult.rowCount) return null;
  const docRow = docResult.rows[0];
  const canView = await ensureDocumentViewAccess(pool, docRow, user);
  if (!canView) return { forbidden: true };
  docRow.viewer_is_routing_assignee =
    await isUserAssignedToCurrentStep(pool, { document: docRow, userId: user.id }) ||
    await isUserAssignedToAnyStep(pool, { document: docRow, userId: user.id });
  Object.assign(docRow, await describeViewerReleaseAccess(pool, { user, document: docRow }));

  const [routingResult, historyResult] = await Promise.all([
    pool.query(
      `SELECT *
       FROM docutracker_routing_records
       WHERE document_id = $1
       ORDER BY step_order ASC`,
      [id]
    ),
    pool.query(
      `SELECT h.*,
              COALESCE(NULLIF(h.actor_name, ''), u.full_name) AS actor_name
       FROM docutracker_document_history h
       LEFT JOIN users u ON u.id = h.actor_id
       WHERE document_id = $1
       ORDER BY h.created_at ASC`,
      [id]
    ),
  ]);

  return {
    document: mapDocumentRow(docRow),
    routing: routingResult.rows,
    history: historyResult.rows.map(projectDocumentHistory),
  };
}

async function insertHistory(client, payload) {
  const oicDesignation = payload.oic_designation || null;
  const metadata = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : null;
  if (oicDesignation || metadata) {
    const oic = require('./docutrackerOicDesignationService');
    const hasOicCols = oicDesignation
      ? await oic.hasOicDesignationSchema(client)
      : false;
    if (hasOicCols && oicDesignation) {
      await client.query(
        `INSERT INTO docutracker_document_history
         (document_id, action, actor_id, from_step, to_step, from_status, to_status,
          remarks, is_overdue_log, is_escalation_log, escalation_level,
          oic_designation_id, on_behalf_of_user_id, acting_capacity_label, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, false), COALESCE($10, false), $11,
                 $12::uuid, $13::uuid, $14, $15::jsonb)`,
        [
          payload.document_id,
          payload.action,
          payload.actor_id || null,
          payload.from_step || null,
          payload.to_step || null,
          payload.from_status || null,
          payload.to_status || null,
          payload.remarks || null,
          payload.is_overdue_log || false,
          payload.is_escalation_log || false,
          payload.escalation_level || null,
          oicDesignation.id,
          oicDesignation.primary_user_id,
          oicDesignation.acting_title || null,
          JSON.stringify(metadata || {}),
        ]
      );
      return;
    }
  }
  await client.query(
    `INSERT INTO docutracker_document_history
     (document_id, action, actor_id, from_step, to_step, from_status, to_status, remarks, is_overdue_log, is_escalation_log, escalation_level)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, false), COALESCE($10, false), $11)`,
    [
      payload.document_id,
      payload.action,
      payload.actor_id || null,
      payload.from_step || null,
      payload.to_step || null,
      payload.from_status || null,
      payload.to_status || null,
      payload.remarks || null,
      payload.is_overdue_log || false,
      payload.is_escalation_log || false,
      payload.escalation_level || null,
    ]
  );
}

function documentNotificationName(title) {
  const name = String(title || '').trim();
  return name || 'This document';
}

/** Wording for the next reviewer. Recipients stay the resolved assignees. */
function assignmentNotificationCopy(action, title) {
  const name = documentNotificationName(title);
  if (action === 'submit') {
    return {
      title: 'Document submitted for your review',
      body: `${name} was submitted and requires your review.`,
    };
  }
  if (action === 'forward') {
    return {
      title: 'Document forwarded to you',
      body: `${name} was forwarded to the next workflow step and requires your review.`,
    };
  }
  if (action === 'approve') {
    return {
      title: 'Previous step approved',
      body: `${name} was approved at the previous step and now requires your review.`,
    };
  }
  return {
    title: 'Document requires your review',
    body: `${name} requires your review.`,
  };
}

function returnedNotificationCopy(title) {
  const name = documentNotificationName(title);
  return {
    title: 'Document returned for your review',
    body: `${name} was returned for your review.`,
  };
}

async function insertNotification(client, payload) {
  if (!payload.user_id) return;
  await client.query(
    `INSERT INTO docutracker_notifications
     (document_id, user_id, type, event_key, title, body)
     SELECT d.id, $2::uuid, $3::text, $4::text,
            CASE WHEN d.confidentiality_level IN ('confidential', 'restricted') THEN 'Document update' ELSE $5 END,
            CASE WHEN d.confidentiality_level IN ('confidential', 'restricted') THEN 'A document requires your authorized attention.' ELSE $6 END
     FROM docutracker_documents d WHERE d.id = $1
     ON CONFLICT (document_id, user_id, type, event_key)
     WHERE event_key IS NOT NULL
     DO NOTHING`,
    [
      payload.document_id,
      payload.user_id,
      payload.type,
      payload.event_key || null,
      payload.title || null,
      payload.body || null,
    ]
  );
}

async function insertNotificationIfNotRecent(client, payload, dedupeMinutes = 15) {
  if (!payload.user_id) return false;
  const explicitEventKey = String(payload.event_key || '').trim() || null;
  if (explicitEventKey) {
    const byKey = await client.query(
      `SELECT id
       FROM docutracker_notifications
       WHERE document_id = $1
         AND user_id = $2
         AND type = $3
         AND event_key = $4
       LIMIT 1`,
      [payload.document_id, payload.user_id, payload.type, explicitEventKey]
    );
    if (byKey.rowCount > 0) return false;

    // A caller-supplied event key identifies one logical workflow event.
    // Different keys must remain distinct even when their title/body match,
    // such as assignment to the same step after a return/resume cycle.
    await insertNotification(client, {
      ...payload,
      event_key: explicitEventKey,
    });
    return true;
  }
  const existing = await client.query(
    `SELECT id
     FROM docutracker_notifications
     WHERE document_id = $1
       AND user_id = $2
       AND type = $3
       AND COALESCE(title, '') = COALESCE($4, '')
       AND COALESCE(body, '') = COALESCE($5, '')
       AND created_at >= now() - make_interval(mins => $6::int)
     LIMIT 1`,
    [
      payload.document_id,
      payload.user_id,
      payload.type,
      payload.title || null,
      payload.body || null,
      dedupeMinutes,
    ]
  );
  if (existing.rowCount > 0) return false;
  await insertNotification(client, { ...payload, event_key: null });
  return true;
}

async function deleteOwnDraft(pool, user, documentId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      `SELECT * FROM docutracker_documents WHERE id = $1::uuid FOR UPDATE`,
      [documentId],
    );
    const document = locked.rows[0];
    if (!document || document.deleted_at) throw notFoundError('Document not found');
    const access = { user, document };
    if (!(await canUserPerformDocumentAction(client, { ...access, action: 'view' }))) {
      throw forbiddenError('You do not have permission to delete this document');
    }
    if (!isNativeDocuTrackerDocument(document)) {
      throw validationError('Only a DocuTracker draft can be deleted here');
    }
    const external = document.registration_mode === 'external';
    if (!isDraftOrWipDocument(document) ||
        document.submitted_at || document.sent_time || document.current_step_occurrence_id ||
        document.current_holder_id || Number(document.current_step) > 0 ||
        document.reviewed_time || document.completed_at || document.cancelled_at ||
        document.archived_at || document.released_at || document.physical_receipt_gate_handoff_id ||
        (!external && document.last_confirmed_physical_custodian_id)) {
      throw validationError('Only an unsubmitted draft can be deleted');
    }
    if (!(await canUserPerformDocumentAction(client, { ...access, action: 'delete' }))) {
      throw forbiddenError('You do not have permission to delete this draft');
    }
    const permissions = permissionContext(user, document.document_type);
    const deleteRows = await fetchPermissionRows(client, { ...permissions, role: user.role, action: 'delete' });
    if (resolvePermissionDecisionFromRows(deleteRows, permissions) === false) {
      throw forbiddenError('You do not have permission to delete this draft');
    }
    // Check durable evidence under the same document lock used by workflow,
    // signing and custody writers. A legacy draft status alone is insufficient.
    const evidence = await client.query(
      `SELECT EXISTS (
        SELECT 1 FROM docutracker_document_history WHERE document_id = $1::uuid
          AND (action IS NULL OR action NOT IN ('created', 'metadata_updated', 'remark')
            OR oic_designation_id IS NOT NULL OR on_behalf_of_user_id IS NOT NULL
            OR NULLIF(metadata->>'oic_designation_id', '') IS NOT NULL)
        UNION ALL SELECT 1 FROM docutracker_routing_records WHERE document_id = $1::uuid
        UNION ALL SELECT 1 FROM docutracker_transition_requests WHERE document_id = $1::uuid
        UNION ALL SELECT 1 FROM docutracker_physical_handoffs
          WHERE document_id = $1::uuid OR replacement_document_id = $1::uuid
        UNION ALL SELECT 1 FROM docutracker_custody_events WHERE document_id = $1::uuid
          AND (NOT $2::boolean OR event_type <> 'custody_registered' OR handoff_id IS NOT NULL)
        UNION ALL SELECT 1 FROM docutracker_signature_fields WHERE document_id = $1::uuid
          AND (signed_at IS NOT NULL OR signed_by IS NOT NULL OR signature_asset_id IS NOT NULL OR locked_at IS NOT NULL)
        UNION ALL SELECT 1 FROM docutracker_physical_signatures WHERE document_id = $1::uuid
        UNION ALL SELECT 1 FROM docutracker_signature_enrollment_events WHERE document_id = $1::uuid
        UNION ALL SELECT 1 FROM signature_integrity_receipts
          WHERE sealed_manifest #>> '{payload,scope}' = 'native_document'
            AND sealed_manifest #>> '{payload,record_id}' = $1::uuid::text
        UNION ALL SELECT 1 FROM docutracker_oic_designations WHERE memo_document_id = $1::uuid
        UNION ALL SELECT 1 FROM docutracker_oic_memo_extractions WHERE memo_document_id = $1::uuid
      ) AS protected`,
      [documentId, external],
    );
    if (evidence.rows[0].protected) {
      throw conflictError('This draft has workflow, custody, signing, or OIC records and cannot be deleted');
    }
    if (external) {
      // Keep the registered original and its custody audit when discarding a draft.
      await client.query(
        `UPDATE docutracker_documents SET deleted_at = now(), updated_at = now() WHERE id = $1::uuid`,
        [documentId],
      );
      await client.query('COMMIT');
      return null;
    }
    const file = await loadCurrentAttachment(client, document);
    const canRemoveFile = file && !(await hasOtherFileReferences(client, file.file_path, {
      documentId, fileId: file.id,
    }));
    await client.query(
      `DELETE FROM docutracker_documents WHERE id = $1::uuid`,
      [documentId],
    );
    await client.query('COMMIT');
    return canRemoveFile ? { relPath: file.file_path, size: file.file_size, checksum: file.checksum } : null;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const VALID_DOCUMENT_FORMATS = new Set([
  'physical_only',
  'digital_only',
  'physical_and_digital',
]);
const VALID_PHYSICAL_CONDITIONS = new Set([
  'intact',
  'worn',
  'damaged',
  'incomplete',
  'sealed',
]);
const CONDITION_NOTES_REQUIRED = new Set(['damaged', 'incomplete']);
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeOptionalText(value, maxLength, fieldLabel) {
  if (value == null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw validationError(`${fieldLabel} must be at most ${maxLength} characters`);
  }
  return trimmed;
}

function parseOptionalDateOnly(value) {
  if (value == null || String(value).trim() === '') return null;
  const raw = String(value).trim();
  if (!ISO_DATE_ONLY_RE.test(raw)) {
    throw validationError('Original document date must use YYYY-MM-DD format');
  }
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
    throw validationError('Original document date is invalid');
  }
  return raw;
}

function validateExternalRegistrationInput(input) {
  const b = input && typeof input === 'object' ? input : {};
  const documentType = String(b.document_type || '').trim();
  if (!documentType) {
    throw validationError('Choose a document type');
  }

  const title = String(b.title || '').trim();
  if (!title) {
    throw validationError('Document title is required');
  }
  if (title.length > 200) {
    throw validationError('Document title must be at most 200 characters');
  }

  const documentFormat = String(b.document_format || '').trim().toLowerCase();
  if (!VALID_DOCUMENT_FORMATS.has(documentFormat)) {
    throw validationError('Choose a valid document format (physical, digital, or both)');
  }

  const officialDocumentNumber = normalizeOptionalText(
    b.official_document_number,
    120,
    'Official document number'
  );
  const description = normalizeOptionalText(b.description, 1000, 'Subject or notes');
  const originalDocumentDate = parseOptionalDateOnly(b.original_document_date);

  const acknowledged =
    b.registration_acknowledged === true ||
    String(b.registration_acknowledged || '').trim().toLowerCase() === 'true';
  if (!acknowledged) {
    throw validationError('Confirm the registration acknowledgment before submitting');
  }

  const hasPhysical =
    documentFormat === 'physical_only' || documentFormat === 'physical_and_digital';
  let physicalPageCount = null;
  let physicalCondition = null;
  let physicalConditionNotes = null;
  let supportingAttachmentsSummary = null;

  if (hasPhysical) {
    const rawPages = b.physical_page_count;
    const parsedPages = Number(rawPages);
    if (
      rawPages == null ||
      String(rawPages).trim() === '' ||
      !Number.isInteger(parsedPages) ||
      parsedPages < 1 ||
      parsedPages > 5000
    ) {
      throw validationError('Enter a valid page count between 1 and 5000');
    }
    physicalPageCount = parsedPages;

    const condition = String(b.physical_condition || '').trim().toLowerCase();
    if (!VALID_PHYSICAL_CONDITIONS.has(condition)) {
      throw validationError('Select the physical condition of the document');
    }
    physicalCondition = condition;

    physicalConditionNotes = normalizeOptionalText(
      b.physical_condition_notes,
      300,
      'Physical condition notes'
    );
    if (CONDITION_NOTES_REQUIRED.has(condition) && !physicalConditionNotes) {
      throw validationError(
        'Provide a brief note describing the damaged or incomplete condition'
      );
    }

    supportingAttachmentsSummary = normalizeOptionalText(
      b.supporting_attachments_summary,
      300,
      'Supporting physical attachments'
    );
  }

  const filePath = normalizeOptionalText(b.file_path, 500, 'Reference file path');
  const fileName = normalizeOptionalText(b.file_name, 255, 'Reference file name');
  if (documentFormat === 'digital_only' && (!filePath || !fileName)) {
    throw validationError('Attach the reference file when registering a digital document');
  }
  if (documentFormat === 'physical_only' && (filePath || fileName)) {
    throw validationError('Switch format to Digital or Both to include a reference file');
  }

  const idempotencyKey = normalizeOptionalText(
    b.idempotency_key || b.registration_idempotency_key,
    120,
    'Registration request key'
  );

  return {
    document_type: documentType,
    confidentiality_level: validateClassification(b.confidentiality_level),
    title,
    description,
    official_document_number: officialDocumentNumber,
    document_format: documentFormat,
    original_document_date: originalDocumentDate,
    physical_page_count: physicalPageCount,
    physical_condition: physicalCondition,
    physical_condition_notes: physicalConditionNotes,
    supporting_attachments_summary: supportingAttachmentsSummary,
    file_path: filePath,
    file_name: fileName,
    file_mime_type: b.file_mime_type || null,
    file_size: b.file_size != null ? Number(b.file_size) : null,
    file_checksum: b.file_checksum || null,
    idempotency_key: idempotencyKey,
  };
}

async function getWorkflowCompatibility(
  pool,
  { documentType, registrationMode = 'external', documentFormat = 'physical_only' } = {}
) {
  const type = String(documentType || '').trim();
  if (!type) {
    throw validationError('document_type is required');
  }
  const config = await getRoutingConfig(pool, type);
  if (!config) {
    return {
      document_type: type,
      workflow_version: null,
      compatible: false,
      issues: [
        {
          code: 'WORKFLOW_NOT_CONFIGURED',
          step_order: null,
          message: `No published workflow configuration was found for '${type}'.`,
        },
      ],
      summary: {
        step_count: 0,
        requires_physical_receipt: false,
        requires_any_signature: false,
        requires_in_app_signature: false,
        allows_physical_signature: false,
        signature_policies: [],
      },
    };
  }
  const steps = parseSteps(config.steps || []);
  const result = evaluateWorkflowFormatCompatibility({
    steps,
    documentType: type,
    registrationMode,
    documentFormat,
  });
  return {
    document_type: type,
    workflow_version: config.version || 1,
    ...result,
  };
}

async function getRegistrationContext(pool, user) {
  const dept = await getEmployeeDepartmentForDate(
    pool,
    user.id,
    todayInHrmsTimezone()
  );
  const departmentId = dept?.departmentId ? String(dept.departmentId) : null;
  let departmentName = dept?.departmentName ? String(dept.departmentName).trim() : null;
  if (departmentId && !departmentName) {
    const res = await pool.query(
      'SELECT name FROM departments WHERE id = $1::uuid LIMIT 1',
      [departmentId]
    );
    departmentName = res.rows[0]?.name ? String(res.rows[0].name).trim() : null;
  }
  return {
    originating_department_id: departmentId,
    originating_department_name: departmentName,
  };
}

async function checkDuplicateOfficialNumber(
  pool,
  user,
  { officialDocumentNumber, documentType, title } = {}
) {
  const reference = typeof officialDocumentNumber === 'string' ? officialDocumentNumber.trim() : '';
  const exactTitle = typeof title === 'string' ? title.trim() : '';
  const normalized = reference || (exactTitle.length >= 3 ? exactTitle : '');
  if (!normalized) {
    return { has_matches: false, match_count: 0, visible_matches: [] };
  }
  const params = [normalized];
  const where = [
    'd.deleted_at IS NULL',
    reference
      ? 'lower(btrim(d.official_document_number)) = lower(btrim($1))'
      : "d.registration_mode = 'external' AND lower(btrim(d.title)) = lower(btrim($1))",
  ];
  const trimmedType = String(documentType || '').trim();
  if (trimmedType) {
    params.push(trimmedType);
    where.push(`d.document_type = $${params.length}`);
  }
  const res = await pool.query(
    `SELECT d.*
     FROM docutracker_documents d
     WHERE ${where.join(' AND ')}
     ORDER BY d.created_at DESC, d.id DESC`,
    params
  );
  const totalCount = res.rowCount || 0;
  if (totalCount === 0) {
    return { has_matches: false, match_count: 0, visible_matches: [] };
  }
  const viewable = await filterDocumentsViewableByUser(pool, user, res.rows);
  return {
    has_matches: viewable.length > 0,
    match_count: viewable.length,
    visible_matches: viewable.slice(0, 5).map((row) => ({
      id: row.id,
      document_number: row.document_number,
      official_document_number: row.official_document_number,
      document_type: row.document_type,
      title: row.title,
      status: normalizeStatus(row.status),
      created_at: row.created_at,
    })),
  };
}

function normalizeDateString(value) {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  return s ? s.slice(0, 10) : null;
}

function validateClassification(value) {
  if (value === undefined) return 'internal';
  if (!LEVELS.includes(value)) {
    throw validationError('confidentiality_level must be public, internal, confidential, or restricted');
  }
  return value;
}

function operationalDocumentMetadata(document) {
  return {
    id: document.id,
    document_number: document.document_number ?? null,
    status: normalizeStatus(document.status),
    deadline_time: document.deadline_time ?? null,
    originating_department_name: document.originating_department_name ?? null,
    needs_admin_intervention: document.needs_admin_intervention === true,
    content_redacted: true,
  };
}

function needsAdministrativeOversight(document) {
  return RECOVERABLE_WORKFLOW_STATUSES.has(normalizeStatus(document.status)) &&
    (document.needs_admin_intervention === true ||
      ['overdue', 'escalated'].includes(normalizeStatus(document.status)) ||
      Boolean(document.deadline_time && new Date(document.deadline_time).getTime() < Date.now()));
}

async function documentMutationResponse(client, user, document) {
  if (await ensureDocumentViewAccess(client, document, user)) return mapDocumentRow(document);
  return operationalDocumentMetadata(document);
}

function externalRegistrationMatches(existingRow, normalizedInput) {
  const existingOfficial = String(existingRow.official_document_number || '').trim().toLowerCase();
  const nextOfficial = String(normalizedInput.official_document_number || '').trim().toLowerCase();
  const existingDesc = String(existingRow.description || '').trim();
  const nextDesc = String(normalizedInput.description || '').trim();
  const existingNotes = String(existingRow.physical_condition_notes || '').trim();
  const nextNotes = String(normalizedInput.physical_condition_notes || '').trim();
  const existingSupport = String(existingRow.supporting_attachments_summary || '').trim();
  const nextSupport = String(normalizedInput.supporting_attachments_summary || '').trim();
  const existingFileName = String(existingRow.file_name || '').trim();
  const nextFileName = String(normalizedInput.file_name || '').trim();
  const existingChecksum = String(existingRow.current_file_checksum || '').trim().toLowerCase();
  const nextChecksum = String(normalizedInput.file_checksum || '').trim().toLowerCase();
  const existingPages = existingRow.physical_page_count == null ? null : Number(existingRow.physical_page_count);
  const nextPages = normalizedInput.physical_page_count == null ? null : Number(normalizedInput.physical_page_count);
  const existingCond = String(existingRow.physical_condition || '').trim().toLowerCase();
  const nextCond = String(normalizedInput.physical_condition || '').trim().toLowerCase();
  const checksumMatches = !existingChecksum && !nextChecksum
    ? true
    : existingChecksum === nextChecksum;
  return (
    String(existingRow.document_type || '') === normalizedInput.document_type &&
    classificationOf(existingRow) === normalizedInput.confidentiality_level &&
    String(existingRow.title || '').trim() === normalizedInput.title &&
    existingDesc === nextDesc &&
    String(existingRow.document_format || '') === normalizedInput.document_format &&
    existingOfficial === nextOfficial &&
    normalizeDateString(existingRow.original_document_date) === normalizeDateString(normalizedInput.original_document_date) &&
    existingPages === nextPages &&
    existingCond === nextCond &&
    existingNotes === nextNotes &&
    existingSupport === nextSupport &&
    existingFileName === nextFileName &&
    checksumMatches
  );
}

async function loadExistingRegistrationByIdemKey(client, userId, idempotencyKey) {
  const existing = await client.query(
    `SELECT d.*,
            orig_dept.name AS originating_department_name,
            df.checksum AS current_file_checksum
     FROM docutracker_documents d
     LEFT JOIN departments orig_dept ON orig_dept.id = d.originating_department_id
     LEFT JOIN docutracker_document_files df
       ON df.document_id = d.id AND df.is_current = true
     WHERE d.created_by = $1::uuid
       AND d.registration_idempotency_key = $2
     LIMIT 1`,
    [userId, idempotencyKey]
  );
  return existing.rowCount > 0 ? existing.rows[0] : null;
}

async function registerExternalDocument(pool, user, input) {
  const normalized = validateExternalRegistrationInput(input);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (normalized.idempotency_key) {
      const existingRow = await loadExistingRegistrationByIdemKey(
        client,
        user.id,
        normalized.idempotency_key
      );
      if (existingRow) {
        if (!(await ensureDocumentViewAccess(client, existingRow, user))) {
          throw forbiddenError('You do not have access to this document');
        }
        if (!externalRegistrationMatches(existingRow, normalized)) {
          throw conflictError(
            'This registration request key was already used with different document details'
          );
        }
        await client.query('COMMIT');
        return { document: mapDocumentRow(existingRow), idempotent_replay: true };
      }
    }

    const canCreate = await canUserPerformTypeAction(client, {
      user,
      documentType: normalized.document_type,
      action: 'create_draft',
    });
    if (!canCreate) {
      throw forbiddenError('You do not have permission to register this document type');
    }

    const routingConfig = await getRoutingConfig(client, normalized.document_type);
    const steps = ensureValidWorkflowConfig(routingConfig, normalized.document_type);
    const workflowVersion = routingConfig?.version || 1;
    const stepOne = getStepByOrder(steps, 1);
    if (!stepOne) {
      throw validationError(
        `Workflow config for '${normalized.document_type}' must include step 1`
      );
    }

    const creatorDepartment = await getEmployeeDepartmentForDate(
      client,
      user.id,
      todayInHrmsTimezone()
    );
    const originatingDepartmentId = creatorDepartment?.departmentId || null;

    if (normalized.document_format !== 'digital_only' &&
        (normalized.official_document_number || normalized.original_document_date)) {
      const reference = normalized.official_document_number;
      const identity = reference || normalized.title;
      // Reference reuse across dates is allowed. Serialize all dates for the
      // reference because a registration without an original date can match any.
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
           'docutracker.physical-registration', $1::text, $2::text, $3::boolean,
           lower(btrim($4::text)))::text, 0))`,
        [normalized.document_type, originatingDepartmentId, Boolean(reference), identity],
      );
      if (normalized.idempotency_key) {
        const existing = await loadExistingRegistrationByIdemKey(client, user.id, normalized.idempotency_key);
        if (existing && await ensureDocumentViewAccess(client, existing, user) &&
            externalRegistrationMatches(existing, normalized)) {
          await client.query('COMMIT');
          return { document: mapDocumentRow(existing), idempotent_replay: true };
        }
      }
      const { rows } = await client.query(
        `SELECT * FROM docutracker_documents
          WHERE deleted_at IS NULL AND registration_mode = 'external'
            AND document_format IN ('physical_only', 'physical_and_digital')
            AND document_type = $1 AND originating_department_id IS NOT DISTINCT FROM $2::uuid
            AND ${reference
              ? 'lower(btrim(official_document_number)) = lower(btrim($3))'
              : 'official_document_number IS NULL AND lower(btrim(title)) = lower(btrim($3))'}
            AND (original_document_date = $4::date OR
                 ($5::boolean AND (original_document_date IS NULL OR $4::date IS NULL)))`,
        [normalized.document_type, originatingDepartmentId, identity, normalized.original_document_date, Boolean(reference)],
      );
      // Hidden records have no effect on the caller's duplicate response.
      if ((await filterDocumentsViewableByUser(client, user, rows)).length) {
        throw conflictError('A matching physical registration already exists. Review the existing match before registering.');
      }
    }

    const printSnapshot = await snapshotFromTypeDefault(
      client,
      normalized.document_type
    );

    const initialCustodianId =
      normalized.document_format === 'digital_only' ? null : user.id;

    const docRes = await client.query(
      `INSERT INTO docutracker_documents
       (document_number, document_type, title, description,
        file_path, file_name, created_by, originating_department_id,
        current_holder_id, current_step,
        status, sent_time, deadline_time, workflow_version,
        print_form_selection, print_template_version_id,
        registration_mode, official_document_number, document_format,
        original_document_date, physical_page_count, physical_condition,
        physical_condition_notes, supporting_attachments_summary,
        registration_acknowledged_at, registration_acknowledged_by,
        registration_idempotency_key, last_confirmed_physical_custodian_id, confidentiality_level)
       VALUES (NULL, $1, $2, $3,
               $4, $5, $6, $7,
               NULL, NULL,
               'pending', NULL, NULL, $8,
               $9, $10,
               'external', $11, $12,
               $13, $14, $15,
               $16, $17,
               NOW(), $6,
                $18, $19::uuid, $20)
       RETURNING *`,
      [
        normalized.document_type,
        normalized.title,
        normalized.description,
        normalized.file_path,
        normalized.file_name,
        user.id,
        originatingDepartmentId,
        workflowVersion,
        printSnapshot.print_form_selection,
        printSnapshot.print_template_version_id,
        normalized.official_document_number,
        normalized.document_format,
        normalized.original_document_date,
        normalized.physical_page_count,
        normalized.physical_condition,
        normalized.physical_condition_notes,
        normalized.supporting_attachments_summary,
        normalized.idempotency_key,
        initialCustodianId,
        normalized.confidentiality_level,
      ]
    );

    const doc = docRes.rows[0];
    if (originatingDepartmentId) {
      const deptRes = await client.query(
        'SELECT name FROM departments WHERE id = $1::uuid LIMIT 1',
        [originatingDepartmentId]
      );
      doc.originating_department_name = deptRes.rows[0]?.name || null;
    }

    await recordInitialDocumentFile(client, {
      documentId: doc.id,
      fileName: normalized.file_name,
      filePath: normalized.file_path,
      mimeType: normalized.file_mime_type,
      fileSize: normalized.file_size,
      checksum: normalized.file_checksum,
      uploadedBy: user.id,
      fileKind: 'registration_reference',
    });

    const refSummary = normalized.official_document_number
      ? `, Ref: ${normalized.official_document_number}`
      : '';
    const registrationRemarks = `Registered existing document (${normalized.document_format}${refSummary})`;

    await insertHistory(client, {
      document_id: doc.id,
      action: 'created',
      actor_id: user.id,
      to_step: null,
      to_status: 'pending',
      remarks: registrationRemarks,
    });

    if (initialCustodianId && (await hasDynamicSignatureSchema(client))) {
      const { appendEvent } = require('./docutrackerPhysicalCustodyService');
      await appendEvent(client, {
        documentId: doc.id,
        eventType: 'custody_registered',
        actorId: user.id,
        metadata: {
          document_format: normalized.document_format,
          physical_page_count: normalized.physical_page_count,
          physical_condition: normalized.physical_condition,
        },
      });
    }

    const response = await documentMutationResponse(client, user, doc);
    await client.query('COMMIT');
    return { document: response, idempotent_replay: false };
  } catch (error) {
    await client.query('ROLLBACK');
    if (
      error?.code === '23505' &&
      String(error?.constraint || '').includes('reg_idem') &&
      normalized.idempotency_key
    ) {
      const winner = await loadExistingRegistrationByIdemKey(
        client,
        user.id,
        normalized.idempotency_key
      );
      if (winner) {
        if (!(await ensureDocumentViewAccess(client, winner, user))) {
          throw forbiddenError('You do not have access to this document');
        }
        if (externalRegistrationMatches(winner, normalized)) {
          return { document: mapDocumentRow(winner), idempotent_replay: true };
        }
      }
      throw conflictError(
        'This registration request key was already used with different document details'
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

async function createDocument(pool, user, input) {
  const classification = validateClassification(input.confidentiality_level);
  if (input.file_path != null || input.file_name != null) {
    throw validationError('Upload an attachment after creating the draft.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (!input.document_type || !input.title) {
      throw new Error('document_type and title are required');
    }

    const canCreate = await canUserPerformTypeAction(client, {
      user,
      documentType: input.document_type,
      action: 'create_draft',
    });
    if (!canCreate) {
      throw forbiddenError('You do not have permission to create this document type');
    }

    const routingConfig = await getRoutingConfig(client, input.document_type);
    const steps = ensureValidWorkflowConfig(routingConfig, input.document_type);
    const workflowVersion = routingConfig?.version || 1;
    if (input.document_number) {
      const duplicateCheck = await client.query(
        `SELECT id
         FROM docutracker_documents
         WHERE document_number = $1
         LIMIT 1`,
        [input.document_number]
      );
      if (duplicateCheck.rowCount > 0) {
        throw validationError(`Document number '${input.document_number}' already exists`);
      }
    }

    // WIP/draft is represented as status='pending' with no active holder or step.
    // Workflow starts only after an explicit submit transition.
    const stepOne = getStepByOrder(steps, 1);
    if (!stepOne) {
      throw validationError(`Workflow config for '${input.document_type}' must include step 1`);
    }
    const rawStatus = normalizeStatus(input.status || 'pending');
    if (rawStatus !== 'draft' && rawStatus !== 'pending') {
      throw validationError('Only draft/WIP creation is allowed');
    }
    const initialStatus = rawStatus === 'draft' ? 'pending' : rawStatus;
    if (initialStatus !== 'pending' || !VALID_STATUSES.has(initialStatus)) {
      throw validationError(
        'New documents are created as WIP (pending) and must be submitted to start workflow'
      );
    }

    const creatorDepartment = await getEmployeeDepartmentForDate(
      client,
      user.id,
      todayInHrmsTimezone()
    );
    const originatingDepartmentId = creatorDepartment?.departmentId || null;

    const printSnapshot = input.source_module
      ? await snapshotFromTypeDefault(client, input.document_type)
      : await snapshotFromPublishedWorkflow(client, input.document_type, routingConfig);

    const docRes = await client.query(
      `INSERT INTO docutracker_documents
       (document_number, document_type, title, description,
        source_module, source_table, source_record_id, source_title,
        created_by, originating_department_id,
        current_holder_id, current_step,
        status, sent_time, deadline_time, workflow_version,
        print_form_selection, print_template_version_id, confidentiality_level)
       VALUES ($1, $2, $3, $4,
               $5, $6, $7, $8,
               $9, $10,
               NULL, NULL,
               $11, NULL, NULL, $12,
                $13, $14, $15)
       RETURNING *`,
      [
        input.document_number || null,
        input.document_type,
        input.title,
        input.description || null,
        input.source_module || null,
        input.source_table || null,
        input.source_record_id || null,
        input.source_title || null,
        user.id,
        originatingDepartmentId,
        initialStatus,
        workflowVersion,
        printSnapshot.print_form_selection,
        printSnapshot.print_template_version_id,
        classification,
      ]
    );

    const doc = docRes.rows[0];

    await insertHistory(client, {
      document_id: doc.id,
      action: 'created',
      actor_id: user.id,
      to_step: null,
      to_status: initialStatus,
      remarks: input.description || null,
    });

    const response = await documentMutationResponse(client, user, doc);
    await client.query('COMMIT');
    return response;
  } catch (error) {
    await client.query('ROLLBACK');
    if (error?.code === '23505' && String(error?.constraint || '').includes('document_number')) {
      throw validationError('Document number already exists');
    }
    throw error;
  } finally {
    client.release();
  }
}

const STEP_SIGNATURE_GATED_ACTIONS = new Set(['approve', 'forward']);

async function resolveAddOwnSignatureAuth(client, { document, user, lockForShare = false }) {
  if (!document || !user?.id) return { allowed: false, oic_designation: null, block_code: 'not_assigned_to_step' };
  const status = normalizeStatus(document.status);
  if (TERMINAL_STATUSES.has(status)) return { allowed: false, oic_designation: null, block_code: 'blocked_by_workflow_rule' };
  if (isDraftOrWipDocument(document, status)) return { allowed: false, oic_designation: null, block_code: 'blocked_by_workflow_rule' };
  const config = await getRoutingConfig(client, document.document_type, document.workflow_version);
  const stepContext = await resolveCurrentWorkflowStepContext(client, { document, config });
  const mayorFinal = await isMayorFinalApproval(client, { document, config });
  const args = { user, document, lockForShare, ignorePhysicalReceiptGate: true, config, stepContext };
  let denied;
  for (const action of mayorFinal ? ['approve'] : ['approve', 'forward']) {
    const authority = await authorizeStepWorkflowAction(client, { ...args, action });
    if (!authority.allowed) {
      denied ||= authority;
      continue;
    }
    const designation = authority.oic_designation;
    if (designation) {
      const signing = await authorizeStepWorkflowAction(client, { ...args, action, oicActionOverride: 'sign_in_app' });
      if (!signing.allowed || signing.oic_designation?.id !== designation.id) continue;
    }
    if (mayorFinal && (!document.workflow_version || !stepContext?.workflowStepId ||
        !(await isAuthorizedMayorOrOic(client, {
          document, userId: user.id, lockForShare, oicDesignation: designation ?? null,
        })))) {
      return { allowed: false, oic_designation: null, block_code: 'mayor_final_authority_required',
        block_message: 'Only the Mayor or an authorized Officer-in-Charge can sign for final Memorandum approval.' };
    }
    return authority;
  }
  return denied || { allowed: false, oic_designation: null, block_code: 'sign_in_app_authority_required' };
}

async function canAddOwnSignatureToDocument(client, { document, user }) {
  const auth = await resolveAddOwnSignatureAuth(client, { document, user });
  return auth.allowed === true;
}

async function getCurrentInAppSignature(client, { document, userId, oicDesignation }) {
  if (!document?.current_step_occurrence_id) return null;
  const workflowVersion = document.workflow_version ??
    (await getRoutingConfig(client, document.document_type))?.version;
  if (!workflowVersion) return null;
  const result = await client.query(
    `SELECT f.id, f.signature_asset_id, f.signature_enrollment_id, f.signed_at,
            f.assigned_signer_id, f.oic_designation_id, f.oic_designation_version
     FROM docutracker_signature_enrollment_events e
     JOIN docutracker_signature_fields f ON f.document_id = e.document_id
       AND f.id::text = e.metadata #>> '{fulfillment,placement,field_id}'
       AND f.signature_asset_id::text = e.metadata #>> '{fulfillment,asset,id}'
     JOIN docutracker_workflow_steps s ON s.id::text = e.metadata #>> '{fulfillment,workflow_step_id}'
     WHERE e.document_id = $1::uuid AND e.actor_id = $2::uuid AND f.signed_by = $2::uuid
       AND e.event_type IN ('signing_applied', 'signing_warn_legacy')
       AND f.signed_at IS NOT NULL AND f.locked_at IS NOT NULL
       AND s.document_type = $3 AND s.workflow_version = $4 AND s.step_order = $5
       AND e.metadata #>> '{fulfillment,step_occurrence_id}' = $6::text
       AND e.metadata #>> '{fulfillment,method}' = 'in_app'
       AND (e.metadata #> '{fulfillment,supplemental}' IS NULL OR EXISTS (
         SELECT 1 FROM docutracker_signature_fields original
         JOIN signature_integrity_receipts receipt
           ON receipt.subject_key = e.metadata #>> '{fulfillment,receipt_key}'
         JOIN signature_integrity_receipts original_receipt
           ON original_receipt.subject_key = e.metadata #>> '{fulfillment,supplemental,original_receipt_key}'
           AND original_receipt.sealed_manifest #>> '{payload,slot}' = original.id::text
         WHERE original.document_id = f.document_id AND original.signed_at IS NOT NULL
           AND original.id::text = e.metadata #>> '{fulfillment,supplemental,original_field_id}'
           AND original.label = e.metadata #>> '{fulfillment,supplemental,responsibility}'
           AND f.id::text = e.metadata #>> '{fulfillment,supplemental,field_id}'
           AND receipt.sealed_manifest #>> '{payload,content_digest}' = e.metadata #>> '{fulfillment,content_digest}'
       ))
       AND ($7::boolean = false OR (f.oic_designation_id IS NOT DISTINCT FROM $8::uuid
         AND f.oic_designation_version IS NOT DISTINCT FROM $9::int))
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT 1`,
    [document.id, userId, document.document_type, workflowVersion,
      Number(document.current_step || 1), document.current_step_occurrence_id,
      oicDesignation !== undefined, oicDesignation?.id ?? null, oicDesignation?.version_no ?? null]
  );
  return result.rows[0] ?? null;
}

async function hasUserSignedDocument(client, args) {
  return Boolean(await getCurrentInAppSignature(client, args));
}

// Document types whose final approval (issuing the document) belongs to the
// active Mayor only, regardless of who is assigned to the last step.
const MAYOR_FINAL_AUTHORITY_TYPES = new Set(['memo']);

async function validateDocumentWorkflowFinalAuthority(client, documentType, steps) {
  if (!MAYOR_FINAL_AUTHORITY_TYPES.has(documentType)) return;
  const finalStep = steps.filter(step => step.enabled !== false)
    .sort((a, b) => a.step_order - b.step_order).at(-1);
  const source = finalStep?.assignee_source || 'specific_users';
  const allowsApproval = !Array.isArray(finalStep?.allowed_actions) ||
    finalStep.allowed_actions.includes('approve');
  if (allowsApproval && source === 'active_mayor') return;
  if (allowsApproval && source === 'specific_users') {
    const mayor = await require('./officialSignatoryService').resolveActiveMayor(client, todayInHrmsTimezone());
    if (mayor && finalStep.user_ids?.some(id => sameEntityId(id, mayor.employee_id))) return;
  }
  throw Object.assign(new Error(
    'Memo workflows must end with approval by the Mayor. Choose Current Mayor, or selected people including the active Mayor, for the final step.'
  ), {statusCode: 400});
}

async function isMayorFinalApproval(client, { document, config }) {
  if (!MAYOR_FINAL_AUTHORITY_TYPES.has(String(document?.document_type || ''))) {
    return false;
  }
  const routing = config || await getRoutingConfig(
    client,
    document.document_type,
    document.workflow_version || null
  );
  if (!routing) return false;
  return !nextStepFromConfig(routing, Number(document.current_step || 1));
}

async function isActiveMayor(client, userId) {
  const mayor = await resolveActiveMayor(client, todayInHrmsTimezone());
  return Boolean(mayor && sameEntityId(mayor.employee_id, userId));
}

function nextStepFromConfig(config, currentStep) {
  const steps = parseSteps(config?.steps || []);
  for (let order = currentStep + 1; order <= steps.length; order += 1) {
    const s = steps.find((step) => step.step_order === order) || null;
    if (!s) continue;
    if (s.enabled === false) continue;
    return s;
  }
  return null;
}

function previousStepFromConfig(config, currentStep) {
  const steps = parseSteps(config?.steps || []);
  for (let order = currentStep - 1; order >= 1; order -= 1) {
    const s = steps.find((step) => step.step_order === order) || null;
    if (!s) continue;
    if (s.enabled === false) continue;
    return s;
  }
  return null;
}

/**
 * Whether this user may approve the document's stored workflow step.
 * Final-step eligibility comes from that version's next enabled step.
 * A physical-receipt gate is ignored here so a combined receipt can decide
 * before it clears the gate. This does not grant approval.
 */
async function describePhysicalApproval(client, user, document) {
  const blocked = {
    final_step: false,
    can_approve: false,
    approval_block: 'not_reviewer',
    signature_required: false,
    signature_complete: true,
    release_follows_approval: false,
  };
  if (!document?.id || !user?.id || document.source_module) return blocked;
  const config = await getRoutingConfig(
    client,
    document.document_type,
    document.workflow_version || null,
  );
  const steps = parseSteps(config?.steps || []);
  const stepOrder = Number(document.current_step || 1);
  const current = getStepByOrder(steps, stepOrder);
  const next = nextStepFromConfig(config, stepOrder);
  const finalStep = Boolean(current) && !next;
  let mayorFinal = false;
  if (
    finalStep
    && MAYOR_FINAL_AUTHORITY_TYPES.has(String(document.document_type || ''))
  ) {
    mayorFinal = await isMayorFinalApproval(client, { document, config });
  }
  const stepAuth = await authorizeStepWorkflowAction(client, {
    user,
    document,
    action: 'approve',
    ignorePhysicalReceiptGate: true,
    config,
  });
  const fulfillment = await evaluateStepSignatureFulfillment(client, {
    document,
    stepConfig: current,
    userId: user.id,
    isMayorFinal: mayorFinal,
    hasInAppSignedFn: hasUserSignedDocument,
    oicDesignation: stepAuth.oic_designation ?? null,
  });
  const signatureRequired = fulfillment.requires_signature;
  const signatureComplete = !signatureRequired || fulfillment.satisfied;
  const actionAllowed = stepAuth.allowed === true;
  const status = normalizeStatus(document.status);
  const statusOk = TRANSITION_ALLOWED_FROM.approve.has(status);
  const mayorBlocked = mayorFinal
    ? !(await isAuthorizedMayorOrOic(client, {
        document,
        userId: user.id,
        action: 'approve',
      }))
    : false;
  let approvalBlock = null;
  if (!statusOk) approvalBlock = 'status';
  else if (!actionAllowed) {
    approvalBlock =
      stepAuth.block_code &&
      stepAuth.block_code !== 'not_assigned_to_step' &&
      stepAuth.block_code !== 'assigned_but_action_not_allowed'
        ? stepAuth.block_code
        : 'not_reviewer';
  } else if (!signatureComplete) approvalBlock = 'signature';
  else if (mayorBlocked) approvalBlock = 'mayor';
  const releaseFollows = finalStep
    ? await typeRequiresRelease(client, document.document_type)
    : false;
  return {
    final_step: finalStep,
    can_approve: approvalBlock == null,
    approval_block: approvalBlock,
    approval_block_message: approvalBlock != null ? stepAuth.block_message || null : null,
    acting_as: stepAuth.acting_as || null,
    oic_designation_id: stepAuth.oic_designation?.id || null,
    signature_required: signatureRequired,
    signature_complete: signatureComplete,
    signature_policy: fulfillment.signature_policy,
    signature_evidence_policy: fulfillment.signature_evidence_policy,
    release_follows_approval: releaseFollows,
  };
}

function workflowActionState(document, user) {
  return crypto.createHash('sha256').update(JSON.stringify([
    user.id, document.id, document.status, document.workflow_version, document.current_step,
    document.current_step_occurrence_id, document.current_holder_id,
    document.physical_receipt_gate_handoff_id, document.sent_time, document.updated_at,
  ])).digest('hex');
}

function assertWorkflowActionState(document, user, expectedState) {
  if (expectedState !== undefined && expectedState !== workflowActionState(document, user)) {
    throw conflictError('The document workflow changed. Review the available actions again.');
  }
}

async function getReceiptWorkflowActions(client, { user, document, config, isMayorFinal }) {
  const holderStatus = await getDepartmentReviewHolderStatus(client, document, config);
  if (holderStatus && !holderStatus.holderEligible) return [];
  const step = Number(document.current_step || 1);
  const actions = [];
  for (const action of ['approve', 'forward']) {
    if (!TRANSITION_ALLOWED_FROM[action].has(normalizeStatus(document.status))) continue;
    if (action === 'forward' && !nextStepFromConfig(config, step)) continue;
    const args = { user, document, action, config, exactOicOnly: true };
    const authority = await authorizeStepWorkflowAction(client, args);
    if (!authority.allowed) continue;
    if (action === 'approve' && isMayorFinal && !(await isAuthorizedMayorOrOic(client, {
      document, userId: user.id, oicDesignation: authority.oic_designation || null,
    }))) continue;
    const signing = authority.oic_designation
      ? await authorizeStepWorkflowAction(client, { ...args, oicActionOverride: 'sign_in_app' })
      : null;
    const canSignInApp = !authority.oic_designation ||
      (signing?.allowed === true && signing.oic_designation?.id === authority.oic_designation.id);
    actions.push({
      action,
      can_sign_in_app: canSignInApp,
      acting_as_oic: Boolean(authority.oic_designation),
    });
  }
  return actions;
}

async function transitionDocument(pool, user, documentId, action, payload = {}, options = {}) {
  const joined = options.joinTransaction === true;
  if (joined && !options.client) {
    throw validationError('A joined workflow transition requires the current database client.');
  }
  const client = joined ? options.client : await pool.connect();
  try {
    if (!joined) await client.query('BEGIN');
    const docRes = await client.query(
      'SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE',
      [documentId]
    );
    if (!docRes.rowCount) {
      throw notFoundError('Document not found');
    }

    const doc = docRes.rows[0];
    const status = normalizeStatus(doc.status);
    const step = Number(doc.current_step || 1);
    const idempotencyKey =
      typeof payload.idempotency_key === 'string' && payload.idempotency_key.trim()
        ? payload.idempotency_key.trim()
        : null;
    const canView = await ensureDocumentViewAccess(client, doc, user);
    if (!canView) {
      throw forbiddenError('You do not have access to this document');
    }

    if (idempotencyKey) {
      const previousRequest = await client.query(
        `SELECT actor_id, response_payload
         FROM docutracker_transition_requests
         WHERE document_id = $1
           AND action = $2
           AND idempotency_key = $3
         LIMIT 1`,
        [documentId, action, idempotencyKey]
      );
      if (previousRequest.rowCount > 0) {
        const previous = previousRequest.rows[0];
        if (previous.actor_id && previous.actor_id !== user.id) {
          throw forbiddenError('Idempotency key already used by a different actor');
        }
        if (!joined) await client.query('COMMIT');
        return previous.response_payload || mapDocumentRow(doc);
      }
    }

    assertWorkflowActionState(doc, user, payload.expected_workflow_state);
    if (TERMINAL_STATUSES.has(status)) {
      throw validationError(`Cannot ${action} document in ${status} status`);
    }
    ensureActionAllowedFromStatus(action, status);

    if (WORKFLOW_STEP_ACTIONS.has(action)) {
      const holderStatus = await getDepartmentReviewHolderStatus(client, doc);
      if (holderStatus && !holderStatus.holderEligible) {
        throw validationError(DEPARTMENT_REVIEW_REASSIGNMENT_MESSAGE);
      }
    }

    const config = await getRoutingConfig(
      client,
      doc.document_type,
      doc.workflow_version || null
    );

    let stepAuth = null;
    let activeOicDesignation = null;
    let memoFinalApproval = false;

    if (WORKFLOW_STEP_ACTIONS.has(action)) {
      stepAuth = await authorizeStepWorkflowAction(client, {
        user,
        document: doc,
        action,
        lockForShare: true,
        exactOicOnly: options.exactOicOnly === true || payload.expected_workflow_state !== undefined,
        config,
      });
      if (!stepAuth.allowed) {
        if (stepAuth.block_code === 'physical_receipt_required') {
          throw validationError(stepAuth.block_message);
        }
        throw forbiddenError(
          stepAuth.block_message ||
            'Only an assigned reviewer for the current workflow step can perform this action'
        );
      }
      activeOicDesignation = stepAuth.oic_designation || null;

      if (action === 'approve' && MAYOR_FINAL_AUTHORITY_TYPES.has(String(doc.document_type || ''))) {
        memoFinalApproval = await isMayorFinalApproval(client, { document: doc, config });
        if (
          memoFinalApproval &&
          !(await isAuthorizedMayorOrOic(client, {
            document: doc,
            userId: user.id,
            oicDesignation: activeOicDesignation,
            action: 'approve',
            lockForShare: true,
          }))
        ) {
          throw forbiddenError('Only the Mayor or an authorized Officer-in-Charge can give final approval and issue this Memo.');
        }
      }
    } else {
      const allowed = await canUserPerformDocumentAction(client, {
        user,
        document: doc,
        action,
      });
      if (!allowed) {
        throw forbiddenError(`You do not have permission to ${action} this document`);
      }

      if (action === 'submit' && user.role !== 'admin') {
        if (doc.created_by !== user.id) {
          throw forbiddenError('Only the document creator can submit this document');
        }
        if (!isDraftOrWipDocument(doc, status)) {
          throw validationError('Only an unassigned draft can be submitted');
        }
      }
    }

    const steps = ensureValidWorkflowConfig(config, doc.document_type);
    const currentConfigStep = getStepByOrder(steps, step);
    if (!currentConfigStep) {
      throw validationError(
        `Document step ${step} is not valid for configured workflow '${doc.document_type}'`
      );
    }

    let signatureFulfillment = null;
    if (WORKFLOW_STEP_ACTIONS.has(action)) {
      if (STEP_SIGNATURE_GATED_ACTIONS.has(action)) {
        let fulfillment = await evaluateStepSignatureFulfillment(client, {
          document: doc,
          stepConfig: currentConfigStep,
          userId: user.id,
          isMayorFinal: memoFinalApproval,
          hasInAppSignedFn: hasUserSignedDocument,
          oicDesignation: activeOicDesignation,
        });
        if (payload.signature?.supplemental_original_field_id !== undefined &&
            (fulfillment.satisfied || fulfillment.in_app_completed || !fulfillment.available_methods.includes('in_app'))) {
          throw conflictError('This workflow occurrence no longer needs a supplemental sign-off. Reload the document.');
        }
        if (fulfillment.requires_signature && !fulfillment.satisfied) {
          const signature = payload.signature;
          if (
            fulfillment.available_methods.includes('in_app') &&
            !fulfillment.in_app_completed &&
            signature &&
            typeof signature === 'object' &&
            !Array.isArray(signature)
          ) {
            // Loaded lazily so this service and the builder service can call each other.
            const { applyTransitionSignature } = require('./docutrackerDocumentBuilderService');
            await applyTransitionSignature(client, user, doc, signature, {
              oicDesignation: activeOicDesignation,
              step: await resolveCurrentWorkflowStepContext(client, { document: doc, config }),
              intendedAction: `sign_and_${action}`,
              requiresMayorSignature: memoFinalApproval,
            });
            fulfillment = await evaluateStepSignatureFulfillment(client, {
              document: doc,
              stepConfig: currentConfigStep,
              userId: user.id,
              isMayorFinal: memoFinalApproval,
              hasInAppSignedFn: hasUserSignedDocument,
              oicDesignation: activeOicDesignation,
            });
          }
          if (!fulfillment.satisfied) {
            if (memoFinalApproval && fulfillment.signature_policy === 'in_app') {
              throw validationError('Sign the Memo before giving final approval.');
            }
            if (fulfillment.signature_policy === 'physical') {
              throw validationError(
                `This step requires confirming your physical signature on the original document before you ${action}.`
              );
            }
            if (fulfillment.signature_policy === 'both') {
              if (!fulfillment.physical_completed && !fulfillment.in_app_completed) {
                throw validationError(
                  `This step requires both an in-app signature and a physical signature before you ${action}.`
                );
              }
              if (!fulfillment.physical_completed) {
                throw validationError(
                  `Your in-app signature is recorded, but this step also requires confirming your physical signature before you ${action}.`
                );
              }
              throw validationError(
                `Your physical signature is recorded, but this step also requires your in-app signature before you ${action}.`
              );
            }
            if (fulfillment.signature_policy === 'either') {
              const externalOnly =
                String(doc.registration_mode || 'native').toLowerCase() === 'external';
              throw validationError(
                externalOnly
                  ? `This step requires confirming your physical signature on the original document before you ${action}.`
                  : `This step requires your signature (in-app or physical) before you ${action}.`
              );
            }
            throw validationError(
              `This step requires your signature. Open the document and sign it before you ${action}.`
            );
          }
        }
        signatureFulfillment = fulfillment;
      }
    }

    if (STEP_SIGNATURE_GATED_ACTIONS.has(action)) {
      await require('./signatureIntegrity').assertNativeDocumentSignatures(client, documentId);
      const { authorizeDocuTrackerSigning, signingContext } = require('./docutrackerSigningContext');
      const inAppSignature = signatureFulfillment.in_app_completed
        ? await getCurrentInAppSignature(client, { document: doc, userId: user.id, oicDesignation: activeOicDesignation })
        : null;
      const physicalSignatures = signatureFulfillment.physical_completed
        ? (await client.query(
          `SELECT id, signed_at FROM docutracker_physical_signatures
           WHERE document_id = $1::uuid AND signed_by = $2::uuid AND step_occurrence_id = $3::uuid
           ORDER BY id`,
          [documentId, user.id, doc.current_step_occurrence_id]
        )).rows.filter((row) => row.id !== options.newPhysicalSignature?.id)
        : [];
      // A joined paper-signing request rolls its new record back for the
      // password challenge. Bind the attestation and evidence rather than its
      // regenerated database identity and timestamp.
      const newPhysicalSignature = joined && options.newPhysicalSignature;
      const attestation = newPhysicalSignature ? {
        request_fingerprint: newPhysicalSignature.request_fingerprint,
        custody_handoff_id: newPhysicalSignature.confirmed_custody_handoff_id,
        evidence_checksum: newPhysicalSignature.evidence_checksum,
        oic_designation_id: newPhysicalSignature.oic_designation_id,
        oic_designation_version: newPhysicalSignature.oic_designation_version,
      } : null;
      const context = await signingContext(client, {
        document: doc, action,
        userId: user.id,
        step: await resolveCurrentWorkflowStepContext(client, { document: doc, config }),
        oic: activeOicDesignation,
        fulfillment: {
          ...signatureFulfillment, in_app_signature: inAppSignature,
          physical_signatures: physicalSignatures, new_physical_attestation: attestation,
        },
      });
      await authorizeDocuTrackerSigning(client, user.id, context);
    }

    if (action !== 'submit' && !doc.current_holder_id) {
      // current_holder_id is still used for UI and legacy flows; keep this guard for now.
      throw validationError('Document has no current holder. Reassign before performing this action');
    }

    const reviewHours = config?.review_deadline_hours || 1;
    const now = new Date();
    // Use per-step deadline when moving to a step; fallback to config default.
    const computeDeadline = (stepConfig) => {
      const hrs = Number(stepConfig?.deadline_hours ?? reviewHours);
      const safe = Number.isFinite(hrs) && hrs > 0 ? hrs : reviewHours;
      return new Date(now.getTime() + safe * 60 * 60 * 1000);
    };
    let nextDeadline = new Date(now.getTime() + reviewHours * 60 * 60 * 1000);

    let nextStatus = status;
    let nextStep = step;
    let nextHolder = doc.current_holder_id;
    let nextStepAssignees = [];
    let historyAction = action;
    let notificationType = null;
    let transitionExplicitSanitized = null;

    if (action === 'submit') {
      const compatibility = evaluateWorkflowFormatCompatibility({
        steps,
        documentType: doc.document_type,
        registrationMode: doc.registration_mode || 'native',
        documentFormat: doc.document_format || 'digital_only',
        hasConfirmedPhysicalCustody: Boolean(doc.last_confirmed_physical_custodian_id),
      });
      if (!compatibility.compatible) {
        throw validationError(compatibility.issues[0].message);
      }
      nextStatus = 'in_review';
      nextStep = 1;
      const stepOne = getStepByOrder(steps, 1);
      nextDeadline = computeDeadline(stepOne);
      transitionExplicitSanitized = await sanitizeExplicitAssigneeId(
        client,
        user,
        payload.current_holder_id || payload.target_holder_id,
        {
          stepConfig: stepOne,
          currentHolderId: doc.current_holder_id || user.id,
          documentType: doc.document_type,
          workflowVersion: doc.workflow_version || (config?.version ?? null),
          submitterUserId: doc.created_by || null,
        }
      );
      const stepOneAssignees = await resolveStepAssignees(client, {
        explicitAssigneeId: transitionExplicitSanitized,
        stepConfig: stepOne,
        currentHolderId: doc.current_holder_id || user.id,
        documentType: doc.document_type,
        workflowVersion: doc.workflow_version || (config?.version ?? null),
        submitterUserId: doc.created_by || null,
      });
      nextHolder = stepOneAssignees[0] || null;
      nextStepAssignees = stepOneAssignees;
      if (!nextHolder) {
        throw validationError('No valid next assignee exists for step 1');
      }
      historyAction = 'submitted';
      notificationType = 'assigned';
    } else if (action === 'forward') {
      const nextCfgStep = nextStepFromConfig(config, step);
      if (!nextCfgStep) {
        throw validationError('Cannot forward from last workflow step');
      }
      nextStep = nextCfgStep.step_order;
      nextDeadline = computeDeadline(nextCfgStep);
      transitionExplicitSanitized = await sanitizeExplicitAssigneeId(
        client,
        user,
        payload.current_holder_id || payload.target_holder_id,
        {
          stepConfig: nextCfgStep,
          currentHolderId: doc.current_holder_id,
          documentType: doc.document_type,
          workflowVersion: doc.workflow_version || (config?.version ?? null),
          submitterUserId: doc.created_by || null,
        }
      );
      const nextAssignees = await resolveStepAssignees(client, {
        explicitAssigneeId: transitionExplicitSanitized,
        stepConfig: nextCfgStep,
        currentHolderId: doc.current_holder_id,
        documentType: doc.document_type,
        workflowVersion: doc.workflow_version || (config?.version ?? null),
        submitterUserId: doc.created_by || null,
      });
      nextHolder = nextAssignees[0] || null;
      nextStepAssignees = nextAssignees;
      if (!nextHolder) {
        throw validationError(`No valid next assignee exists for step ${nextStep}`);
      }
      // Keep document in a consistent "active" state while routing.
      nextStatus = 'in_review';
      historyAction = 'forwarded';
      notificationType = 'assigned';
    } else if (action === 'approve') {
      const nextCfgStep = nextStepFromConfig(config, step);
      if (!nextCfgStep) {
        nextStatus = 'approved';
        nextStep = step;
        nextHolder = null;
      } else {
        nextStatus = 'in_review';
        nextStep = nextCfgStep.step_order;
        nextDeadline = computeDeadline(nextCfgStep);
        transitionExplicitSanitized = await sanitizeExplicitAssigneeId(
          client,
          user,
          payload.current_holder_id || payload.target_holder_id,
          {
            stepConfig: nextCfgStep,
            currentHolderId: doc.current_holder_id,
            documentType: doc.document_type,
            workflowVersion: doc.workflow_version || (config?.version ?? null),
            submitterUserId: doc.created_by || null,
          }
        );
        const nextAssignees = await resolveStepAssignees(client, {
          explicitAssigneeId: transitionExplicitSanitized,
          stepConfig: nextCfgStep,
          currentHolderId: doc.current_holder_id,
          documentType: doc.document_type,
          workflowVersion: doc.workflow_version || (config?.version ?? null),
          submitterUserId: doc.created_by || null,
        });
        nextHolder = nextAssignees[0] || null;
        nextStepAssignees = nextAssignees;
        if (!nextHolder) {
          throw validationError(`No valid next assignee exists for step ${nextStep}`);
        }
        notificationType = 'assigned';
      }
      historyAction = 'approved';
    } else if (action === 'reject') {
      nextStatus = 'rejected';
      nextHolder = null;
      historyAction = 'rejected';
      notificationType = 'rejected';
    } else if (action === 'return') {
      if (step <= 1) {
        throw validationError('Cannot return document from first step');
      }
      const previousCfgStep = previousStepFromConfig(config, step);
      if (!previousCfgStep) {
        throw validationError('Cannot return: no previous enabled step found');
      }
      const previousStep = previousCfgStep.step_order;
      const previousRecordRes = await client.query(
        `SELECT assignee_id
         FROM docutracker_routing_records
         WHERE document_id = $1
           AND step_order = $2
         ORDER BY updated_at DESC NULLS LAST, created_at DESC
         LIMIT 1`,
        [documentId, previousStep]
      );
      let previousAssignee = previousRecordRes.rows[0]?.assignee_id || null;
      if (!previousAssignee) {
        transitionExplicitSanitized = await sanitizeExplicitAssigneeId(
          client,
          user,
          payload.current_holder_id || payload.target_holder_id,
          {
            stepConfig: previousCfgStep,
            currentHolderId: doc.created_by,
            documentType: doc.document_type,
            workflowVersion: doc.workflow_version || (config?.version ?? null),
            submitterUserId: doc.created_by || null,
          }
        );
        const previousAssignees = await resolveStepAssignees(client, {
          explicitAssigneeId: transitionExplicitSanitized,
          stepConfig: previousCfgStep,
          currentHolderId: doc.created_by,
          documentType: doc.document_type,
          workflowVersion: doc.workflow_version || (config?.version ?? null),
          submitterUserId: doc.created_by || null,
        });
        previousAssignee = previousAssignees[0] || null;
        nextStepAssignees = previousAssignees;
        if (!previousAssignee) {
          throw validationError(`No valid previous assignee exists for return step ${previousStep}`);
        }
      } else {
        transitionExplicitSanitized = null;
        const validPrevAssignee = await validateAssignee(client, previousAssignee);
        if (!validPrevAssignee) {
          throw validationError(`Invalid assignee '${previousAssignee}' for return step`);
        }
      }

      nextStatus = 'returned';
      nextStep = previousStep;
      nextHolder = previousAssignee;
      nextDeadline = computeDeadline(previousCfgStep);
      historyAction = 'returned';
      notificationType = 'returned';
    } else {
      throw new Error(`Unsupported action ${action}`);
    }

    const docUpdate = await client.query(
      `UPDATE docutracker_documents
       SET status = $1,
           current_step = $2,
           current_holder_id = $3,
           sent_time = $4,
           reviewed_time = CASE WHEN $5 THEN now() ELSE reviewed_time END,
           deadline_time = $6,
           escalation_level = CASE WHEN $7 THEN 0 ELSE escalation_level END,
           needs_admin_intervention = CASE WHEN $8 THEN false ELSE needs_admin_intervention END,
           updated_at = now()
       WHERE id = $9
       RETURNING *`,
      [
        nextStatus,
        nextStep,
        nextHolder,
        now,
        action !== 'submit',
        nextStatus === 'approved' || nextStatus === 'rejected' ? null : nextDeadline,
        nextStatus === 'approved' || nextStatus === 'rejected',
        nextStatus !== 'overdue',
        documentId,
      ]
    );

    let updated = docUpdate.rows[0];

    // The type policy is snapshotted at final approval so later policy edits
    // never move existing approved documents into or out of "awaiting release".
    if (
      action === 'approve' &&
      nextStatus === 'approved' &&
      !doc.source_module &&
      (await typeRequiresRelease(client, doc.document_type))
    ) {
      const releaseUpdate = await client.query(
        `UPDATE docutracker_documents
         SET release_required = true
         WHERE id = $1
         RETURNING *`,
        [documentId]
      );
      updated = releaseUpdate.rows[0] || { ...updated, release_required: true };
    }

    // Mark the CURRENT step as reviewed/closed when moving away or ending.
    // (Submit is opening step 1, so it should not mark anything reviewed.)
    //
    // Routing row `status` participates in idx_docutracker_routing_records_one_active_per_doc
    // (active = pending|in_review|escalated|overdue). The document's nextStatus is often still
    // `in_review` when handing off to the next step — never write that onto the outgoing step row
    // or we violate one-active-per-document alongside the new step's row.
    if (action !== 'submit') {
      const outgoingRoutingStatus =
        action === 'approve' || action === 'forward' ? 'approved' : nextStatus;
      await client.query(
        `UPDATE docutracker_routing_records
         SET reviewed_time = $3,
             status = $4,
             remarks = COALESCE($5, remarks),
             updated_at = now()
         WHERE document_id = $1
           AND step_order = $2`,
        [documentId, step, now, outgoingRoutingStatus, payload.remarks || null]
      );
    }

    let nextStepActiveOicIds = [];
    if (nextHolder) {
      // Snapshot the assignee list for this step.
      // For specific_users steps, snapshot ONLY the Primary Assignee (nextHolder) so
      // unauthorized backups never appear in Required Actions or bypass OIC visibility.
      // Active step-scoped OICs gain live visibility dynamically and expire/revoke instantly.
      const nextStepCfg = getStepByOrder(steps, nextStep);
      const isSpecificUsersNext =
        !nextStepCfg || !isDynamicDepartmentAssigneeSource(nextStepCfg.assignee_source);
      const resolvedAssignees = nextStepCfg && isDynamicDepartmentAssigneeSource(nextStepCfg.assignee_source)
        ? [nextHolder]
        : nextStepCfg
        ? await resolveStepAssignees(client, {
            explicitAssigneeId: transitionExplicitSanitized,
            stepConfig: nextStepCfg,
            currentHolderId: nextHolder,
            documentType: doc.document_type,
            workflowVersion: doc.workflow_version || (config?.version ?? null),
            submitterUserId: doc.created_by || null,
          })
        : [nextHolder];
      nextStepAssignees = resolvedAssignees;

      // A caught SQL error still aborts a PostgreSQL transaction. Check the
      // optional step-scope schema before using it on older installations.
      if (isSpecificUsersNext && nextStepCfg && (doc.workflow_version || config?.version) &&
          await require('./docutrackerOicDesignationService').hasOicStepScopeSchema(client)) {
        const oicNextRes = await client.query(
            `SELECT DISTINCT d.alternate_user_id::text AS user_id
             FROM docutracker_oic_designations d
             JOIN docutracker_oic_designation_scopes s ON s.designation_id = d.id
             JOIN docutracker_workflow_steps ws ON ws.id = s.workflow_step_id
             WHERE ws.document_type = $1
               AND ws.workflow_version = $2
               AND ws.step_order = $3
               AND (ws.enabled IS NULL OR ws.enabled = true)
               AND s.is_approved_active = true
               AND d.status = 'approved'
               AND d.revoked_at IS NULL
               AND d.effective_start_at <= now()
               AND d.effective_end_at > now()`,
            [doc.document_type, doc.workflow_version || config?.version, nextStep]
        );
        nextStepActiveOicIds = (oicNextRes.rows || []).map((r) => r.user_id).filter(Boolean);
      }

      const routingSnapshotAssignees = isSpecificUsersNext
        ? [nextHolder]
        : resolvedAssignees;

      const routingUpsert = await client.query(
        `INSERT INTO docutracker_routing_records
         (document_id, step_order, assignee_id, sent_time, deadline_time, reviewed_time, status, remarks)
         VALUES ($1, $2, $3, now(), $4, $5, $6, $7)
         ON CONFLICT (document_id, step_order)
         DO UPDATE SET assignee_id = EXCLUDED.assignee_id,
                       reviewed_time = EXCLUDED.reviewed_time,
                       sent_time = EXCLUDED.sent_time,
                       deadline_time = EXCLUDED.deadline_time,
                       status = EXCLUDED.status,
                       remarks = EXCLUDED.remarks,
                       updated_at = now()
         RETURNING id`,
        [
          documentId,
          nextStep,
          nextHolder,
          updated.deadline_time,
          null,
          nextStatus,
          payload.remarks || null,
        ]
      );

      const routingRecordId = routingUpsert.rows?.[0]?.id || null;
      if (!['approved', 'rejected', 'cancelled'].includes(nextStatus)) {
        const occId = await rotateStepOccurrenceIfSupported(
          client,
          documentId,
          routingRecordId
        );
        if (occId) updated.current_step_occurrence_id = occId;
      }
      if (routingRecordId) {
        await client.query(`DELETE FROM docutracker_routing_record_assignees WHERE routing_record_id = $1`, [
          routingRecordId,
        ]);
        for (const uid of Array.from(new Set(routingSnapshotAssignees)).filter(Boolean)) {
          // eslint-disable-next-line no-await-in-loop
          await client.query(
            `INSERT INTO docutracker_routing_record_assignees (routing_record_id, user_id)
             VALUES ($1, $2)
             ON CONFLICT DO NOTHING`,
            [routingRecordId, uid]
          );
        }
      }
    }

    const oicHistoryMeta = activeOicDesignation
      ? {
          oic_designation_id: activeOicDesignation.id,
          oic_designation_version: Number(activeOicDesignation.version_no || 1),
          oic_memo_number: activeOicDesignation.memo_number || null,
          workflow_version: stepAuth?.workflow_version ?? doc.workflow_version ?? config?.version ?? null,
          workflow_step_id: stepAuth?.workflow_step_id || null,
          step_order: step,
          step_occurrence_id: doc.current_step_occurrence_id || null,
          configured_primary_user_id: stepAuth?.primary_user_id || activeOicDesignation.primary_user_id || null,
          configured_backup_user_id: user.id,
          action: historyAction,
        }
      : null;

    await insertHistory(client, {
      document_id: documentId,
      action: historyAction,
      actor_id: user.id,
      from_step: step,
      to_step: nextStep,
      from_status: status,
      to_status: nextStatus,
      remarks: payload.remarks || null,
      oic_designation: activeOicDesignation,
      metadata: oicHistoryMeta,
    });

    if (activeOicDesignation) {
      const oic = require('./docutrackerOicDesignationService');
      if (await oic.hasOicDesignationSchema(client)) {
        await oic.appendOicEvent(client, {
          designationId: activeOicDesignation.id,
          eventType: 'delegated_action_used',
          actorId: user.id,
          remarks: `Performed "${historyAction}" on document step ${step} as ${activeOicDesignation.acting_title} (Memo ${activeOicDesignation.memo_number})`,
          metadata: {
            document_id: documentId,
            ...oicHistoryMeta,
          },
        });
      }
    }

    const physicalStep = getStepByOrder(steps, nextStep);
    if (
      !doc.source_module &&
      physicalStep?.requires_physical_receipt === true &&
      nextHolder &&
      !['approved', 'rejected', 'cancelled'].includes(nextStatus)
    ) {
      const receiverIds = Array.from(
        new Set([...(nextStepAssignees || []), nextHolder].filter(Boolean))
      );
      let hasUnresolvedHandoff = false;
      if (
        receiverIds.length === 1 &&
        updated.last_confirmed_physical_custodian_id &&
        sameEntityId(updated.last_confirmed_physical_custodian_id, receiverIds[0]) &&
        !updated.physical_receipt_gate_handoff_id
      ) {
        const activeH = await client.query(
          `SELECT 1
           FROM docutracker_physical_handoffs
           WHERE document_id = $1::uuid
             AND status = ANY($2::text[])
           LIMIT 1`,
          [documentId, ['awaiting_receipt', 'disputed', 'missing']]
        );
        hasUnresolvedHandoff = activeH.rowCount > 0;
      }
      const soleRetainedCustodian =
        receiverIds.length === 1 &&
        updated.last_confirmed_physical_custodian_id &&
        sameEntityId(updated.last_confirmed_physical_custodian_id, receiverIds[0]) &&
        !updated.physical_receipt_gate_handoff_id &&
        !hasUnresolvedHandoff;
      if (!soleRetainedCustodian) {
        const { openPhysicalHandoffForTransition } = require('./docutrackerPhysicalCustodyService');
        const handoff = await openPhysicalHandoffForTransition(client, {
          document: updated,
          actorId: user.id,
          receiverIds,
          destinationDepartmentId: physicalStep.department_id || null,
          expectedReceiptAt: updated.deadline_time,
          workflowTransitionAction: historyAction,
        });
        if (handoff?.id) {
          const gated = await client.query(
            `UPDATE docutracker_documents
             SET physical_receipt_gate_handoff_id = $2::uuid, updated_at = now()
             WHERE id = $1::uuid
             RETURNING *`,
            [documentId, handoff.id],
          );
          updated = gated.rows[0] || updated;
          updated.physical_qr_token = handoff.qr_token;
        }
      } else if (await hasDynamicSignatureSchema(client)) {
        const { appendEvent } = require('./docutrackerPhysicalCustodyService');
        await appendEvent(client, {
          documentId,
          eventType: 'custody_retained',
          actorId: user.id,
          metadata: {
            step_order: nextStep,
            custodian_id: updated.last_confirmed_physical_custodian_id,
            workflow_action: historyAction,
          },
        });
      }
    }

    if (idempotencyKey) {
      const persisted = mapDocumentRow(updated);
      delete persisted.physical_qr_token;
      await client.query(
        `INSERT INTO docutracker_transition_requests
         (document_id, action, idempotency_key, actor_id, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (document_id, action, idempotency_key)
         DO NOTHING`,
        [documentId, action, idempotencyKey, user.id, JSON.stringify(persisted)]
      );
    }

    if (notificationType) {
      const notificationEventKey = idempotencyKey
        ? `${notificationType}:doc:${documentId}:step:${nextStep}:req:${idempotencyKey}`
        : null;

      if (notificationType === 'assigned') {
        // Notify Primary Assignee plus any currently active step-scoped OIC.
        // Never notify unauthorized Backup Assignees without an active OIC.
        const allNextAssignees = Array.from(new Set(
          [nextHolder, ...nextStepActiveOicIds].filter(Boolean)
        ));
        const assignedCopy = assignmentNotificationCopy(action, doc.title);
        for (const uid of allNextAssignees) {
          // eslint-disable-next-line no-await-in-loop
          await insertNotificationIfNotRecent(client, {
            document_id: documentId,
            user_id: uid,
            type: 'assigned',
            event_key: notificationEventKey,
            step_order: nextStep,
            escalation_level: updated.escalation_level,
            title: assignedCopy.title,
            body: assignedCopy.body,
          });
        }
      } else if (notificationType === 'returned') {
        // Notify the person the document was returned to. The creator is not
        // asked to edit or resubmit.
        const returnedCopy = returnedNotificationCopy(doc.title);
        await insertNotificationIfNotRecent(client, {
          document_id: documentId,
          user_id: nextHolder,
          type: 'returned',
          event_key: notificationEventKey,
          step_order: nextStep,
          escalation_level: updated.escalation_level,
          title: returnedCopy.title,
          body: returnedCopy.body,
        });
      } else if (notificationType === 'rejected') {
        await insertNotificationIfNotRecent(client, {
          document_id: documentId,
          user_id: doc.created_by,
          type: 'rejected',
          event_key: notificationEventKey,
          step_order: nextStep,
          escalation_level: updated.escalation_level,
          title: 'Document rejected',
          body: `${doc.title} was rejected.`,
        });
      }
    }


    const response = isProtectedDocument(updated)
      ? await documentMutationResponse(client, user, updated)
      : mapDocumentRow(updated);
    if (!joined) await client.query('COMMIT');
    return response;
  } catch (error) {
    if (joined) throw error;
    await client.query('ROLLBACK');
    throw wrapDatabaseError(error, 'Unable to process workflow transition due to a database error');
  } finally {
    if (!joined) client.release();
  }
}

async function updateDocumentMetadata(pool, user, documentId, payload = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const docRes = await client.query('SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE', [
      documentId,
    ]);
    if (!docRes.rowCount) {
      throw notFoundError('Document not found');
    }
    const doc = docRes.rows[0];
    const canView = await ensureDocumentViewAccess(client, doc, user);
    if (!canView) {
      throw forbiddenError('You do not have access to this document');
    }
    const lockMessage = nativeDocumentContentLockMessage(doc);
    if (lockMessage) {
      throw forbiddenError(lockMessage);
    }

    const canEdit = await canUserPerformDocumentAction(client, {
      user,
      document: doc,
      action: 'edit',
    });
    if (!canEdit) {
      throw forbiddenError('You do not have permission to edit this document');
    }

    const isExternal = String(doc.registration_mode || 'native').toLowerCase() === 'external';
    if (isNativeDocuTrackerDocument(doc) && ['title', 'description'].some(
      (field) => payload[field] !== undefined && payload[field] !== doc[field]
    )) {
      const signed = await client.query(
        `SELECT 1 FROM docutracker_signature_fields
         WHERE document_id = $1 AND signed_at IS NOT NULL LIMIT 1`,
        [documentId]
      );
      if (signed.rowCount) {
        throw conflictError('This draft has a completed signature. Its signed title and description cannot be changed.');
      }
    }
    if (isExternal && (payload.file_path !== undefined || payload.file_name !== undefined)) {
      throw forbiddenError(
        'Registered existing documents preserve their original reference file and cannot replace it.'
      );
    }

    const allowedFields = isExternal
      ? ['title', 'description', 'deadline_time', 'needs_admin_intervention']
      : ['title', 'description', 'file_path', 'file_name', 'deadline_time', 'needs_admin_intervention'];
    const updates = [];
    const values = [];
    let i = 1;

    if (payload.confidentiality_level !== undefined) {
      const next = validateClassification(payload.confidentiality_level);
      const previous = classificationOf(doc);
      if (next !== previous) {
        if (!(await canEditClassification(client, user, doc))) {
          throw forbiddenError('Classification can only be tightened by the creator before first submission');
        }
        if (LEVELS.indexOf(next) <= LEVELS.indexOf(previous)) {
          throw validationError('Classification cannot be downgraded');
        }
        const reason = normalizeOptionalText(payload.classification_reason, 300, 'Classification reason');
        if (!reason) throw validationError('A classification change reason is required');
        updates.push(`confidentiality_level = $${i++}`);
        values.push(next);
        await writeGovernanceAudit(client, {
          actorId: user.id,
          eventType: 'document_classification_changed',
          entityType: 'document',
          entityId: documentId,
          documentType: doc.document_type,
          beforeState: { confidentiality_level: previous },
          afterState: { confidentiality_level: next },
          reason,
        });
      }
    }
    for (const field of allowedFields) {
      if (payload[field] !== undefined) {
        updates.push(`${field} = $${i++}`);
        values.push(payload[field]);
      }
    }
    if (!updates.length) {
      throw validationError('No editable metadata fields provided');
    }
    updates.push('updated_at = now()');
    values.push(documentId);
    const result = await client.query(
      `UPDATE docutracker_documents
       SET ${updates.join(', ')}
       WHERE id = $${i}
       RETURNING *`,
      values
    );
    const updated = result.rows[0];

    await insertHistory(client, {
      document_id: documentId,
      action: 'metadata_updated',
      actor_id: user.id,
      from_step: doc.current_step,
      to_step: updated.current_step,
      from_status: normalizeStatus(doc.status),
      to_status: normalizeStatus(updated.status),
      remarks: payload.remarks || null,
    });

    const response = await documentMutationResponse(client, user, updated);
    await client.query('COMMIT');
    return response;
  } catch (error) {
    await client.query('ROLLBACK');
    throw wrapDatabaseError(error, 'Unable to update document due to a database error');
  } finally {
    client.release();
  }
}

const NO_REPLACEMENT_REVIEWER_MESSAGE =
  'No eligible replacement reviewer is configured for this step.';

async function canEditClassification(client, user, document) {
  if (!canTightenClassification(document, user) ||
      !(await canUserPerformDocumentAction(client, { user, document, action: 'edit' }))) return false;
  const priorSubmission = await client.query(
    `SELECT 1 FROM docutracker_document_history
     WHERE document_id = $1 AND action = 'submitted' LIMIT 1`,
    [document.id],
  );
  return priorSubmission.rowCount === 0;
}

/**
 * Read-only eligible replacements for the document's current step.
 * Uses the same assignee resolution as Admin Recovery, then drops the
 * current holder. The recovery PATCH rechecks eligibility and does not
 * trust this list.
 */
async function listRecoveryCandidates(pool, user, documentId) {
  if (user?.role !== 'admin') {
    throw forbiddenError('Only administrators can recover a document assignment');
  }
  const client = await pool.connect();
  try {
    const docRes = await client.query(
      'SELECT * FROM docutracker_documents WHERE id = $1',
      [documentId]
    );
    if (!docRes.rowCount) {
      throw notFoundError('Document not found');
    }
    const doc = docRes.rows[0];
    if (doc.deleted_at || (isProtectedDocument(doc) && !needsAdministrativeOversight(doc) &&
        !(await ensureDocumentViewAccess(client, doc, user)))) throw notFoundError('Document not found');
    const status = normalizeStatus(doc.status);
    if (!RECOVERABLE_WORKFLOW_STATUSES.has(status)) {
      throw validationError('Only an active workflow document can be reassigned');
    }

    const config = await getRoutingConfig(
      client,
      doc.document_type,
      doc.workflow_version || null
    );
    const steps = ensureValidWorkflowConfig(config, doc.document_type);
    const currentStep = Number(doc.current_step || 0);
    const stepConfig = getStepByOrder(steps, currentStep);
    if (!stepConfig || stepConfig.enabled === false) {
      throw validationError(`Document step ${currentStep} is not enabled in its workflow`);
    }

    const source = String(stepConfig.assignee_source || 'specific_users').trim().toLowerCase();
    const department = await recoveryDepartment(client, doc, stepConfig, source);
    let eligible = [];
    let resolutionMessage = null;
    try {
      eligible = (await resolveStepAssignees(client, {
        explicitAssigneeId: null,
        stepConfig,
        currentHolderId: doc.current_holder_id || null,
        documentType: doc.document_type,
        workflowVersion: doc.workflow_version || config?.version || null,
        submitterUserId: doc.created_by || null,
      })).map(String);
    } catch (error) {
      if (error?.code !== 'VALIDATION') throw error;
      resolutionMessage = error.message;
      eligible = [];
    }

    const replacements = eligible
      .map((id, index) => ({ id, index }))
      .filter((row) => !sameEntityId(row.id, doc.current_holder_id));
    const names = await recoveryCandidateNames(client, [
      ...replacements.map((row) => row.id),
      ...(doc.current_holder_id ? [String(doc.current_holder_id)] : []),
    ]);
    const candidates = replacements.map((row) => ({
      user_id: row.id,
      name: names.get(row.id) || null,
      role_label: row.index === 0 ? 'Primary' : `Backup ${row.index}`,
    }));

    return {
      document_id: doc.id,
      current_step: currentStep,
      step_label: stepConfig.label || null,
      assignee_source: source,
      status,
      current_holder_id: doc.current_holder_id || null,
      current_holder_name: doc.current_holder_id
        ? names.get(String(doc.current_holder_id)) || null
        : null,
      department_id: department?.departmentId || null,
      department_name: department?.departmentName || null,
      candidates,
      message: candidates.length ? null : (resolutionMessage || NO_REPLACEMENT_REVIEWER_MESSAGE),
    };
  } finally {
    client.release();
  }
}

async function recoveryDepartment(client, doc, stepConfig, source) {
  if (source === 'submitter_department_reviewers') {
    if (!doc.created_by) return null;
    return getEmployeeDepartmentForDate(client, doc.created_by, todayInHrmsTimezone());
  }
  if (source === 'department_reviewers' && stepConfig.department_id) {
    return {
      departmentId: stepConfig.department_id,
      departmentName: await getDepartmentName(client, stepConfig.department_id),
    };
  }
  return null;
}

async function recoveryCandidateNames(client, userIds) {
  const names = new Map();
  if (!userIds.length) return names;
  const result = await client.query(
    `SELECT id::text AS id,
            COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), '')) AS name
     FROM users
     WHERE id::text = ANY($1::text[])`,
    [userIds]
  );
  for (const row of result.rows || []) {
    const name = String(row.name || '').trim();
    if (row.id && name) names.set(String(row.id), name);
  }
  return names;
}

async function recoverDocumentAssignment(pool, user, documentId, payload = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (user?.role !== 'admin') {
      throw forbiddenError('Only administrators can recover a document assignment');
    }
    const docRes = await client.query(
      'SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE',
      [documentId]
    );
    if (!docRes.rowCount) {
      throw notFoundError('Document not found');
    }

    const doc = docRes.rows[0];
    if (doc.deleted_at || (isProtectedDocument(doc) && !needsAdministrativeOversight(doc) &&
        !(await ensureDocumentViewAccess(client, doc, user)))) throw notFoundError('Document not found');
    const status = normalizeStatus(doc.status);
    if (!RECOVERABLE_WORKFLOW_STATUSES.has(status)) {
      throw validationError('Only an active workflow document can be reassigned');
    }

    const assigneeId = String(payload.current_holder_id || '').trim();
    const remarks = String(payload.remarks || '').trim();
    if (!assigneeId) {
      throw validationError('current_holder_id is required');
    }
    if (!remarks) {
      throw validationError('Remarks are required for an administrative reassignment');
    }
    if (!(await validateAssignee(client, assigneeId))) {
      throw validationError('The recovery assignee must be an active user');
    }

    const config = await getRoutingConfig(
      client,
      doc.document_type,
      doc.workflow_version || null
    );
    const steps = ensureValidWorkflowConfig(config, doc.document_type);
    const currentStep = Number(doc.current_step || 0);
    const stepConfig = getStepByOrder(steps, currentStep);
    if (!stepConfig || stepConfig.enabled === false) {
      throw validationError(`Document step ${currentStep} is not enabled in its workflow`);
    }

    const configuredAssignee = await getWorkflowStepAssigneeRecord(client, {
      document: doc,
      userId: assigneeId,
      activeOnly: false,
    });
    if (!configuredAssignee || configuredAssignee.is_enabled === false) {
      throw validationError('The recovery assignee is not configured for the current workflow step');
    }

    const routingRes = await client.query(
      `SELECT id
       FROM docutracker_routing_records
       WHERE document_id = $1 AND step_order = $2
       FOR UPDATE`,
      [documentId, currentStep]
    );
    if (!routingRes.rowCount) {
      throw validationError('The current workflow step has no routing record to recover');
    }

    const defaultHours = Number(config?.review_deadline_hours || 1);
    const configuredHours = Number(stepConfig.deadline_hours ?? defaultHours);
    const reviewHours = Number.isFinite(configuredHours) && configuredHours > 0
      ? configuredHours
      : defaultHours;
    const deadline = new Date(Date.now() + reviewHours * 60 * 60 * 1000);

    const updateRes = await client.query(
      `UPDATE docutracker_documents
       SET current_holder_id = $1,
           deadline_time = $2,
           needs_admin_intervention = false,
           updated_at = now()
       WHERE id = $3
       RETURNING *`,
      [assigneeId, deadline, documentId]
    );
    const updated = updateRes.rows[0];
    const routingRecordId = routingRes.rows[0].id;

    await client.query(
      `UPDATE docutracker_routing_records
       SET assignee_id = $1,
           sent_time = now(),
           deadline_time = $2,
           reviewed_time = NULL,
           status = $3,
           remarks = $4,
           updated_at = now()
       WHERE id = $5`,
      [assigneeId, deadline, status, remarks, routingRecordId]
    );
    const rotatedOccurrence = await rotateStepOccurrenceIfSupported(
      client,
      documentId,
      routingRecordId
    );
    if (rotatedOccurrence) updated.current_step_occurrence_id = rotatedOccurrence;

    const resolvedAssignees = isDynamicDepartmentAssigneeSource(stepConfig.assignee_source)
      ? [assigneeId]
      : await resolveStepAssignees(client, {
          explicitAssigneeId: null,
          stepConfig,
          currentHolderId: assigneeId,
          documentType: doc.document_type,
          workflowVersion: doc.workflow_version || config?.version || null,
          submitterUserId: doc.created_by || null,
        });
    const snapshotAssignees = Array.from(
      new Set([...resolvedAssignees, assigneeId].map(String).filter(Boolean))
    );
    await client.query(
      'DELETE FROM docutracker_routing_record_assignees WHERE routing_record_id = $1',
      [routingRecordId]
    );
    for (const snapshotUserId of snapshotAssignees) {
      // eslint-disable-next-line no-await-in-loop
      await client.query(
        `INSERT INTO docutracker_routing_record_assignees (routing_record_id, user_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [routingRecordId, snapshotUserId]
      );
    }

    await insertHistory(client, {
      document_id: documentId,
      action: 'assigned',
      actor_id: user.id,
      from_step: currentStep,
      to_step: currentStep,
      from_status: status,
      to_status: status,
      remarks,
    });
    await insertNotification(client, {
      document_id: documentId,
      user_id: assigneeId,
      type: 'assigned',
      event_key: `assigned:recovery:${documentId}:${currentStep}:${Date.now()}`,
      title: 'Document reassigned to you',
      body: `${doc.title || 'A document'} requires your review.`,
    });

    const response = await documentMutationResponse(client, user, updated);
    await client.query('COMMIT');
    return response;
  } catch (error) {
    await client.query('ROLLBACK');
    throw wrapDatabaseError(error, 'Unable to recover document assignment due to a database error');
  } finally {
    client.release();
  }
}

async function addDocumentRemark(pool, user, documentId, payload = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const docRes = await client.query('SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE', [
      documentId,
    ]);
    if (!docRes.rowCount) {
      throw notFoundError('Document not found');
    }
    const doc = docRes.rows[0];
    const canView = await ensureDocumentViewAccess(client, doc, user);
    if (!canView) {
      throw forbiddenError('You do not have access to this document');
    }

    const remarks = String(payload.remarks || '').trim();
    if (!remarks) {
      throw new Error('remarks are required');
    }

    await insertHistory(client, {
      document_id: documentId,
      action: 'remark',
      actor_id: user.id,
      from_step: doc.current_step,
      to_step: doc.current_step,
      from_status: normalizeStatus(doc.status),
      to_status: normalizeStatus(doc.status),
      remarks,
    });

    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw wrapDatabaseError(error, 'Unable to add remark due to a database error');
  } finally {
    client.release();
  }
}

module.exports = {
  DOC_ACTIONS,
  VALID_STATUSES,
  mapDocumentRow,
  sourceActionForRow,
  mapSourceStatusToDocuTracker,
  isReviewedSourceCompletion,
  getRoleVariants,
  fetchPermissionRows,
  permissionPriority,
  resolvePermissionDecisionFromRows,
  resolveUserSpecificPermissionFromRows,
  ensureValidWorkflowConfig,
  hasPermission,
  canUserPerformDocumentAction,
  canAddOwnSignatureToDocument,
  resolveAddOwnSignatureAuth,
  resolveCurrentWorkflowStepContext,
  authorizeStepWorkflowAction,
  isAuthorizedMayorOrOic,
  hasUserSignedDocument,
  canUserPerformTypeAction,
  filterDocumentsViewableByUser,
  createDocumentViewBatch,
  canReadPersistedSourceCounterpart,
  canEditClassification,
  operationalDocumentMetadata,
  listReviewedDepartments,
  getEffectivePermissionExplanation,
  parseSteps,
  getRoutingConfig,
  resolveStepAssignees,
  resolveDepartmentReviewEscalation,
  isDraftOrWipDocument,
  nativeDocumentContentIsLocked,
  nativeDocumentContentLockMessage,
  listDocuments,
  getDocumentBundle,
  createDocument,
  getRegistrationContext,
  getWorkflowCompatibility,
  checkDuplicateOfficialNumber,
  registerExternalDocument,
  validateExternalRegistrationInput,
  deleteOwnDraft,
  describePhysicalApproval,
  transitionDocument,
  getStepByOrder,
  nextStepFromConfig,
  isMayorFinalApproval,
  isActiveMayor,
  getWorkflowStepAssigneeRecord,
  assigneeAllowsAction,
  hasUserPhysicallySignedStep,
  rotateStepOccurrenceIfSupported,
  insertNotificationIfNotRecent,
  updateDocumentMetadata,
  listRecoveryCandidates,
  recoverDocumentAssignment,
  addDocumentRemark,
  isReleaseTrackedDocument,
  hasReleasePermission,
  canReleaseDocument,
  describeViewerReleaseAccess,
  typeRequiresRelease,
  validateDocumentWorkflowFinalAuthority,
  workflowActionState,
  assertWorkflowActionState,
  getReceiptWorkflowActions,
};
