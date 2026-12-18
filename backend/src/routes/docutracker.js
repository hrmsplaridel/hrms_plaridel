const express = require('express');
const path = require('path');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/db');
const { authMiddleware } = require('../middleware/auth');
const { requireAdmin } = require('../middleware/rbac');
const {
  transitionDocument,
  addDocumentRemark,
  createDocument: createDocumentEngine,
  getRegistrationContext,
  getWorkflowCompatibility,
  checkDuplicateOfficialNumber,
  registerExternalDocument,
  deleteOwnDraft,
  getEffectivePermissionExplanation,
  listDocuments,
  listReviewedDepartments,
  canUserPerformDocumentAction,
  canUserPerformTypeAction,
  createDocumentViewBatch,
  canReadPersistedSourceCounterpart,
  canEditClassification,
  operationalDocumentMetadata,
  canReleaseDocument,
  authorizeStepWorkflowAction,
  isDraftOrWipDocument,
  nativeDocumentContentIsLocked,
  nativeDocumentContentLockMessage,
  updateDocumentMetadata,
  listRecoveryCandidates,
  recoverDocumentAssignment,
  describeViewerReleaseAccess,
  typeRequiresRelease,
  validateDocumentWorkflowFinalAuthority,
} = require('../services/docutrackerWorkflowService');
const {
  getReleaseOptions,
  listReleasePolicies,
  releaseDocument,
  setReleasePolicy,
} = require('../services/docutrackerReleaseService');
const { mapDocumentRow } = require('../services/docutrackerDocumentMapper');
const { isProtectedDocument, projectDocumentHistory } = require('../services/docutrackerConfidentiality');
const { ATTENTION_COPY, listVisibleNotifications } = require('../services/docutrackerNotifications');
const {
  EXTENSIONS,
  MAX_ATTACHMENT_BYTES,
  storeUploadedAttachment,
  managedAttachmentPath,
  readManagedAttachment,
  readStoredMemorandum,
  cleanupUnreferencedAttachment,
  loadCurrentAttachment,
  hasOtherFileReferences,
} = require('../services/docutrackerAttachmentStorage');
const {
  ACTIVE_WORKFLOW_STATUSES_FOR_OVERDUE,
} = require('../services/docutrackerStatusSemantics');
const { GENERAL_PERMISSION_ACTIONS } = require('../services/docutrackerSystemAccessActions');
const { sameEntityId } = require('../utils/sameEntityId');
const { writeGovernanceAudit } = require('../services/docutrackerGovernanceAudit');
const {
  OfficialSignatoryError,
  configureOfficialSignatory,
  listOfficialSignatories,
  resolveActiveMayor,
} = require('../services/officialSignatoryService');
const { todayInHrmsTimezone } = require('../utils/dateRangeParser');
const {
  getDocumentBuilder,
  saveDocumentBuilder,
  resolveMemoSignatories,
  createSignatureAsset,
  listSavedSignatureAssets,
  renameSavedSignatureAsset,
  removeSavedSignatureAsset,
  signDocumentField,
  addOwnSignatureField,
} = require('../services/docutrackerDocumentBuilderService');
const {
  getLeaveSourceSignatures,
  signLeaveSourceApplicant,
  signLeaveSourceDepartmentHead,
  signLeaveSourceHrApprover,
} = require('../services/docutrackerLeaveSignatureService');
const { getLeaveSourceWorkflow } = require('../services/docutrackerLeaveSourceWorkflowService');
const { getLocatorSourceWorkflow } = require('../services/docutrackerLocatorSourceWorkflowService');
const { getLocatorSourceSignatures, signLocatorSourceSlot } = require('../services/locatorSignatureService');
const {
  getSourceSignatures,
  listRspSignatureRequests,
  listLdSignatureRequests,
  assignSourceSigner,
  signSourceSlot,
  reResolveAutomaticSourceSignatures,
} = require('../services/docutrackerRspSignatureService');
const {
  getLinkedSourceDocument,
} = require('../services/docutrackerSourceDocumentService');
const {
  PermissionAdminError,
  getPermissionPolicy,
  previewEffectiveAccess,
  listPermissionRecords,
  resetPermissionRules,
  savePermissionChanges,
  saveSinglePermission,
  validateDocumentType,
} = require('../services/docutrackerPermissionAdminService');
const {
  listHrWorkflowMirrors,
} = require('../services/docutrackerHrWorkflowMirrorService');
const {
  normalizeStepSignaturePolicy,
  validateStepSignaturePolicyInput,
  getDocumentSignatureStatus,
  recordPhysicalSignature,
  getPhysicalSignatureEvidence,
} = require('../services/docutrackerPhysicalSignatureService');
const signatureEnrollment = require('../services/docutrackerSignatureEnrollmentService');
const oicDesignations = require('../services/docutrackerOicDesignationService');
const oicMemoOcr = require('../services/docutrackerOicMemoOcrService');
const { PREFIX: TRACKING_QR_PREFIX, lookupPhysicalTracking, scanPhysicalRegistration } =
  require('../services/docutrackerPhysicalRegistration');

const router = express.Router();
const protect = [authMiddleware];

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '../../uploads');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return UUID_RE.test(String(value || '').trim());
}

function isSourceOnlyDocumentId(value) {
  return String(value || '').trim().startsWith('source:');
}

function sourceOnlyDocumentResponse(res) {
  return res.status(400).json({
    error:
      'This is a source-module record, not a DocuTracker draft. Create or open the linked DocuTracker document before attaching files.',
  });
}

const uploadDocutrackerAttachment = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!EXTENSIONS.has(ext)) cb(new Error('Allowed file types: PDF, JPG, JPEG, PNG'), false);
    else cb(null, true);
  },
});

function uploadDocutrackerAttachmentMw(req, res, next) {
  uploadDocutrackerAttachment.single('file')(req, res, (err) => {
    if (err) {
      if (err.message === 'Allowed file types: PDF, JPG, JPEG, PNG') {
        return res.status(400).json({ error: err.message });
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File too large. Max 10MB.' });
      }
      return next(err);
    }
    if (!req.file) return next();
    storeUploadedAttachment(UPLOAD_DIR, req.file).then((file) => {
      req.file = file;
      next();
    }, (error) => {
      if (error.code === 'VALIDATION') return res.status(400).json({ error: error.message });
      console.error('[docutracker attachment upload]', error.code || 'storage error');
      return res.status(500).json({ error: 'Could not store the attachment.' });
    });
  });
}

async function loadDocumentRowForAccess(documentId) {
  if (!isUuid(documentId)) return null;
  const r = await pool.query('SELECT * FROM docutracker_documents WHERE id = $1 AND deleted_at IS NULL', [documentId]);
  return r.rows[0] || null;
}

async function canModifyDocumentAttachment(client, docRow, user) {
  if (!docRow || !user?.id) return false;
  if (nativeDocumentContentIsLocked(docRow)) return false;
  if (user.role === 'admin') return true;
  if (isDraftOrWipDocument(docRow) && sameEntityId(docRow.created_by, user.id)) return true;
  return canUserPerformDocumentAction(client, { user, document: docRow, action: 'edit' });
}

function codedRouteError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function lockDocumentForAttachmentChange(client, documentId, user) {
  const result = await client.query(
    'SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE',
    [documentId]
  );
  if (!result.rowCount) throw codedRouteError('NOT_FOUND', 'Document not found');
  const document = result.rows[0];
  if (document.deleted_at) throw codedRouteError('NOT_FOUND', 'Document not found');
  if (!(await canUserPerformDocumentAction(client, { user, document, action: 'view' }))) {
    throw codedRouteError('FORBIDDEN', 'You do not have permission to change this file.');
  }
  if (document.registration_mode === 'external') {
    throw codedRouteError('FORBIDDEN', 'Registered existing documents preserve their original reference file.');
  }
  const lockMessage = nativeDocumentContentLockMessage(document);
  if (lockMessage) throw codedRouteError('FORBIDDEN', lockMessage);
  if (!(await canModifyDocumentAttachment(client, document, user))) {
    throw codedRouteError('FORBIDDEN', 'You do not have permission to change this file.');
  }
  return document;
}

async function recordCurrentDocumentFile(client, {
  documentId,
  fileName,
  filePath,
  mimeType,
  fileSize,
  checksum,
  uploadedBy,
}) {
  await clearCurrentDocumentFiles(client, documentId);

  const nextVersion = await client.query(
    `SELECT COALESCE(MAX(version), 0) + 1 AS version
     FROM docutracker_document_files
     WHERE document_id = $1`,
    [documentId]
  );
  const version = Number(nextVersion.rows[0]?.version || 1);

  await client.query(
    `INSERT INTO docutracker_document_files
       (document_id, file_name, file_path, mime_type, file_size, checksum, version, uploaded_by, is_current)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)`,
    [
      documentId,
      fileName,
      filePath,
      mimeType,
      fileSize,
      checksum,
      version,
      uploadedBy,
    ]
  );
}

async function clearCurrentDocumentFiles(client, documentId) {
  await client.query(
    `UPDATE docutracker_document_files
     SET is_current = false
     WHERE document_id = $1
       AND is_current = true AND file_kind = 'attachment'`,
    [documentId]
  );
}

function normalizeGeneralPermissionAction(action) {
  const a = String(action || '').trim().toLowerCase();
  if (!a) return a;
  if (a === 'create' || a === 'createdraft') return 'create_draft';
  return a;
}

function generalPermissionActionVariants(action) {
  const normalized = normalizeGeneralPermissionAction(action);
  if (!normalized) return [];
  if (normalized === 'create_draft') return ['create_draft', 'create'];
  return [normalized];
}

function permissionAdminErrorResponse(res, error, fallback) {
  if (error instanceof PermissionAdminError || Number.isInteger(error?.status)) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  return res.status(500).json({ error: fallback });
}

/** Fields that must not be changed via PUT by non-admins (use transitions or admin tools). */
const DOCUTRACKER_PUT_WORKFLOW_FIELDS = [
  'document_type',
  'current_holder_id',
  'current_step',
  'status',
  'sent_time',
  'deadline_time',
  'reviewed_time',
  'escalation_level',
  'needs_admin_intervention',
];

function putBodyTouchesWorkflowFields(body) {
  if (!body || typeof body !== 'object') return false;
  return DOCUTRACKER_PUT_WORKFLOW_FIELDS.some((k) => body[k] !== undefined);
}

/** Legacy DBs may have unused NOT NULL flow_id on docutracker_routing_configs. */
async function routingConfigCacheFlowIdColumn(client) {
  const r = await client.query(
    `SELECT data_type
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'docutracker_routing_configs'
       AND column_name = 'flow_id'`
  );
  return r.rows[0]?.data_type ?? null;
}

function flowIdValueForRoutingConfig(documentType, dataType) {
  if (dataType === 'uuid') return uuidv4();
  return String(documentType || '').trim() || 'default';
}

/**
 * Upsert latest routing config cache row (schema-tolerant: optional flow_id column).
 */
async function upsertLatestRoutingConfigCache(
  client,
  { documentType, stepsJson, reviewDeadlineHours }
) {
  const flowIdType = await routingConfigCacheFlowIdColumn(client);
  const cacheHit = await client.query(
    `SELECT id FROM docutracker_routing_configs WHERE document_type = $1 LIMIT 1`,
    [documentType]
  );
  if (cacheHit.rows.length > 0) {
    await client.query(
      `UPDATE docutracker_routing_configs
       SET steps = $2::jsonb,
           review_deadline_hours = COALESCE($3, review_deadline_hours),
           updated_at = now()
       WHERE document_type = $1`,
      [documentType, stepsJson, reviewDeadlineHours ?? null]
    );
    return;
  }

  if (flowIdType) {
    const flowId = flowIdValueForRoutingConfig(documentType, flowIdType);
    await client.query(
      `INSERT INTO docutracker_routing_configs
       (document_type, steps, review_deadline_hours, flow_id)
       VALUES ($1, $2::jsonb, COALESCE($3, 1), $4)`,
      [documentType, stepsJson, reviewDeadlineHours ?? null, flowId]
    );
    return;
  }

  await client.query(
    `INSERT INTO docutracker_routing_configs
     (document_type, steps, review_deadline_hours)
     VALUES ($1, $2::jsonb, COALESCE($3, 1))`,
    [documentType, stepsJson, reviewDeadlineHours ?? null]
  );
}

/** Map Flutter/camelCase status names to DB-friendly values (legacy + snake). */
function normalizeDocStatus(s) {
  if (s == null || s === '') return s;
  const x = String(s).trim();
  const map = {
    inReview: 'in_review',
    inreview: 'in_review',
    in_review: 'in_review',
  };
  return map[x] || x;
}

async function assertDocumentReadable(req, documentId) {
  if (!isUuid(documentId)) return false;

  const r = await pool.query(`SELECT * FROM docutracker_documents WHERE id = $1`, [documentId]);
  const docRow = r.rows[0];
  if (!docRow) return false;

  return canUserPerformDocumentAction(pool, { user: req.user, document: docRow, action: 'view' });
}

/**
 * GET /api/docutracker/documents
 * Query params:
 * - type (document_type, optional)
 * - status (optional)
 * - holderId (current_holder_id, optional)
 * - createdBy (optional)
 * - q (search in title/description, optional)
 * - sourceModule (optional)
 * - sourceTable (optional)
 * - limit (default 50)
 * - offset (default 0)
 */
router.get('/documents', protect, async (req, res) => {
  try {
    const {
      type,
      status,
      holderId,
      createdBy,
      q,
      sourceModule,
      sourceTable,
      scope,
      limit = 50,
      offset = 0,
    } = req.query;

    const limitVal = Number.isNaN(Number(limit)) ? 50 : Math.min(Number(limit), 200);
    const offsetVal = Number.isNaN(Number(offset)) ? 0 : Math.max(Number(offset), 0);

    const { documents } = await listDocuments(pool, req.user, {
      type: type && type !== 'All' ? String(type) : undefined,
      status: status && status !== 'All' ? String(status) : undefined,
      holderId: holderId ? String(holderId) : undefined,
      createdBy: createdBy ? String(createdBy) : undefined,
      q: q ? String(q) : undefined,
      sourceModule: sourceModule ? String(sourceModule) : undefined,
      sourceTable: sourceTable ? String(sourceTable) : undefined,
      scope: scope === 'department' ? 'department' : undefined,
      limit: limitVal,
      offset: offsetVal,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.json(documents.map((row) => mapDocumentRow(row)));
  } catch (err) {
    if (err?.code === 'VALIDATION') return res.status(400).json({ error: err.message });
    console.error('[docutracker GET /documents]', err);
    res.status(500).json({ error: 'Failed to fetch documents' });
  }
});

/** GET /api/docutracker/reviewed-departments - departments whose submitted documents the caller can see. */
router.get('/reviewed-departments', protect, async (req, res) => {
  try {
    res.json(await listReviewedDepartments(pool, req.user.id));
  } catch (err) {
    console.error('[docutracker GET /reviewed-departments]', err);
    res.status(500).json({ error: 'Failed to load reviewed departments' });
  }
});

/** GET /api/docutracker/registration-context - authenticated user's read-only originating office. */
router.get('/registration-context', protect, async (req, res) => {
  try {
    res.json(await getRegistrationContext(pool, req.user));
  } catch (err) {
    console.error('[docutracker GET /registration-context]', err);
    res.status(500).json({ error: 'Failed to load registration context' });
  }
});

/**
 * GET /api/docutracker/workflow-compatibility
 * Read-only compatibility preview for document registration and draft submission.
 * Query: ?document_type=&registration_mode=external&document_format=physical_only
 */
router.get('/workflow-compatibility', protect, async (req, res) => {
  try {
    const documentType = String(req.query.document_type || '').trim();
    if (!documentType) {
      return res.status(400).json({ error: 'document_type is required' });
    }
    const registrationMode = String(req.query.registration_mode || 'external').trim();
    const documentFormat = String(req.query.document_format || 'physical_only').trim();
    const result = await getWorkflowCompatibility(pool, {
      documentType,
      registrationMode,
      documentFormat,
    });
    return res.json(result);
  } catch (err) {
    const mapped = mapWorkflowServiceError(err);
    if (err?.code === 'VALIDATION') {
      return res.status(mapped.status).json({ error: mapped.error });
    }
    console.error('[docutracker GET /workflow-compatibility]', err);
    return res.status(500).json({ error: 'Failed to inspect workflow compatibility' });
  }
});

/**
 * GET /api/docutracker/documents/check-duplicate
 * Read-only, non-disclosing duplicate official reference check.
 */
router.get('/documents/check-duplicate', protect, async (req, res) => {
  try {
    const result = await checkDuplicateOfficialNumber(pool, req.user, {
      officialDocumentNumber: req.query.official_document_number,
      documentType: req.query.document_type,
    });
    res.json(result);
  } catch (err) {
    console.error('[docutracker GET /documents/check-duplicate]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

router.post('/documents/physical-registration/matches', protect, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const result = await checkDuplicateOfficialNumber(pool, req.user, {
      officialDocumentNumber: req.body?.official_document_number,
      documentType: req.body?.document_type,
      title: req.body?.title,
    });
    return res.json(result);
  } catch (err) {
    console.error('[docutracker registration matches]', err.code || 'lookup error');
    return res.status(500).json({ error: 'Could not check for matching registrations.' });
  }
});

router.post('/documents/physical-tracking/lookup', protect, async (req, res) => {
  try {
    const result = await lookupPhysicalTracking(pool, req.user, req.body?.tracking);
    res.set('Cache-Control', 'no-store');
    return result ? res.json(result) : res.status(404).json({ error: 'No accessible physical registration found.' });
  } catch (err) {
    console.error('[docutracker tracking lookup]', err.code || 'lookup error');
    return res.status(500).json({ error: 'Could not look up the tracking code.' });
  }
});

router.get('/documents/:id/physical-tracking/label', protect, async (req, res) => {
  try {
    const result = await lookupPhysicalTracking(pool, req.user, TRACKING_QR_PREFIX + req.params.id, { print: true });
    res.set('Cache-Control', 'no-store');
    return result ? res.json(result) : res.status(404).json({ error: 'The tracking label is unavailable.' });
  } catch (err) {
    console.error('[docutracker tracking label]', err.code || 'lookup error');
    return res.status(500).json({ error: 'Could not load the tracking label.' });
  }
});

router.post('/documents/physical-registration/scan', protect, async (req, res, next) => {
  try {
    const documentType = typeof req.query.document_type === 'string' ? req.query.document_type.trim() : '';
    if (!documentType || documentType.length > 100 || !(await canUserPerformTypeAction(pool, {
      user: req.user, documentType, action: 'create_draft',
    }))) return res.status(403).json({ error: 'You do not have permission to register this document type.' });
    return next();
  } catch (err) {
    console.error('[docutracker registration scan access]', err.code || 'authorization error');
    return res.status(500).json({ error: 'Could not authorize the document scan.' });
  }
}, (req, res, next) => {
  uploadDocutrackerAttachment.single('file')(req, res, (err) => {
    if (err || !req.file?.buffer?.length) {
      return res.status(400).json({ error: 'Choose one PNG, JPEG, or PDF file up to 10 MB.' });
    }
    return next();
  });
}, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const suggestions = await scanPhysicalRegistration(req.file.buffer);
    return res.json({ suggestions });
  } catch (err) {
    if (err.code === 'VALIDATION') {
      return res.status(400).json({ error: 'Use a readable PNG, JPEG, or PDF of up to 10 pages, or continue manually.' });
    }
    console.error('[docutracker registration scan]', err.code || 'OCR error');
    return res.status(503).json({ error: 'Text extraction is unavailable. Continue with Manual Registration.' });
  }
});

function optionalRegistrationUploadMw(req, res, next) {
  if (req.is('multipart/form-data')) {
    return uploadDocutrackerAttachmentMw(req, res, next);
  }
  return next();
}

/**
 * POST /api/docutracker/documents/register
 * Registers an externally created document (physical, digital, or both).
 * Supports multipart/form-data (with optional/required file) or JSON (physical_only).
 */
router.post(
  '/documents/register',
  protect,
  optionalRegistrationUploadMw,
  async (req, res) => {
    const file = req.file;
    let keepFile = false;
    try {
      const b = req.body || {};
      if (b.file_path != null) {
        return res.status(400).json({ error: 'Upload the original file with the registration.' });
      }

      const result = await registerExternalDocument(pool, req.user, {
        document_type: b.document_type,
        confidentiality_level: b.confidentiality_level,
        title: b.title,
        description: b.description,
        official_document_number: b.official_document_number,
        document_format: b.document_format,
        original_document_date: b.original_document_date,
        physical_page_count: b.physical_page_count,
        physical_condition: b.physical_condition,
        physical_condition_notes: b.physical_condition_notes,
        supporting_attachments_summary: b.supporting_attachments_summary,
        registration_acknowledged: b.registration_acknowledged,
        idempotency_key: b.idempotency_key || b.registration_idempotency_key,
        file_path: file?.relPath,
        file_name: file?.originalname,
        file_mime_type: file?.mimetype,
        file_size: file?.size,
        file_checksum: file?.checksum,
      });

      keepFile = !result.idempotent_replay;
      return res.status(result.idempotent_replay ? 200 : 201).json(result.document);
    } catch (err) {
      console.error('[docutracker POST /documents/register]', err);
      const mapped = mapWorkflowServiceError(err);
      return res.status(mapped.status).json({ error: mapped.error });
    } finally {
      if (!keepFile && file) await cleanupAttachment(file);
    }
  }
);

/**
 * POST /api/docutracker/documents
 * Body:
 * {
 *   document_type,
 *   title,
 *   description?,
 *   current_holder_id?,
 *   deadline_time?,
 *   // Optional link to existing module form:
 *   source_module?,      // 'ld' | 'rsp' | 'dtr' | etc.
 *   source_table?,       // e.g. 'bi_form_entries'
 *   source_record_id?,   // UUID of the form row
 *   source_title?        // label from that form (for display)
 * }
 * Uses req.user.id as created_by.
 */
router.post('/documents', protect, async (req, res) => {
  try {
    const b = req.body || {};
    const created = await createDocumentEngine(pool, req.user, {
      document_type: b.document_type,
      confidentiality_level: b.confidentiality_level,
      title: b.title,
      description: b.description,
      file_path: b.file_path,
      file_name: b.file_name,
      current_holder_id: b.current_holder_id,
      deadline_time: b.deadline_time,
      source_module: b.source_module,
      source_table: b.source_table,
      source_record_id: b.source_record_id,
      source_title: b.source_title,
      document_number: b.document_number,
      status: b.status != null ? normalizeDocStatus(b.status) : undefined,
    });
    res.status(201).json(created);
  } catch (err) {
    console.error('[docutracker POST /documents]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/signature-assets - current user's saved signatures. */
router.get('/signature-assets', protect, async (req, res) => {
  try {
    res.json(await listSavedSignatureAssets(pool, req.user));
  } catch (err) {
    console.error('[docutracker GET /signature-assets]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/signature-assets - draw/upload a signature owned by current user. */
router.post('/signature-assets', protect, async (req, res) => {
  try {
    const settings = await signatureEnrollment.getEnrollmentSettings(pool);
    if (settings.enforcement_mode === 'enforce') {
      return res.status(403).json({
        error:
          'Creating legacy saved signatures is disabled while personal signature enrollment is enforced. Use My Signature instead.',
      });
    }
    const created = await createSignatureAsset(pool, req.user, req.body || {});
    res.status(201).json(created);
  } catch (err) {
    console.error('[docutracker POST /signature-assets]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** Rename a saved signature owned by the current user. */
router.patch('/signature-assets/:assetId', protect, async (req, res) => {
  try {
    const settings = await signatureEnrollment.getEnrollmentSettings(pool);
    if (settings.enforcement_mode === 'enforce') {
      return res.status(403).json({
        error:
          'Managing legacy saved signatures is disabled while personal signature enrollment is enforced.',
      });
    }
    res.json(
      await renameSavedSignatureAsset(
        pool,
        req.user,
        req.params.assetId,
        req.body?.display_name
      )
    );
  } catch (err) {
    console.error('[docutracker PATCH /signature-assets/:assetId]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** Remove a signature from the current user's library without altering signed documents. */
router.delete('/signature-assets/:assetId', protect, async (req, res) => {
  try {
    const settings = await signatureEnrollment.getEnrollmentSettings(pool);
    if (settings.enforcement_mode === 'enforce') {
      return res.status(403).json({
        error:
          'Managing legacy saved signatures is disabled while personal signature enrollment is enforced.',
      });
    }
    await removeSavedSignatureAsset(pool, req.user, req.params.assetId);
    res.status(204).send();
  } catch (err) {
    console.error('[docutracker DELETE /signature-assets/:assetId]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/signature-enrollment/me - authenticated employee's personal signature status. */
router.get('/signature-enrollment/me', protect, async (req, res) => {
  try {
    res.json(await signatureEnrollment.getMyEnrollmentState(pool, req.user));
  } catch (err) {
    console.error('[docutracker GET /signature-enrollment/me]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/signature-enrollment - enroll or request replacement of personal signature. */
router.post('/signature-enrollment', protect, async (req, res) => {
  try {
    const created = await signatureEnrollment.submitEnrollment(pool, req.user, req.body || {});
    res.status(201).json(created);
  } catch (err) {
    if (err?.statusCode !== 428) {
      console.error('[docutracker POST /signature-enrollment]', err);
    }
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/signature-enrollment/revoke - self-revoke own active/pending signature. */
router.post('/signature-enrollment/revoke', protect, async (req, res) => {
  try {
    const revoked = await signatureEnrollment.revokeEnrollment(pool, req.user, null, req.body || {});
    res.json(revoked);
  } catch (err) {
    if (err?.statusCode !== 428) {
      console.error('[docutracker POST /signature-enrollment/revoke]', err);
    }
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/signature-enrollment/queue - authorized verifier queue. */
router.get('/signature-enrollment/queue', protect, async (req, res) => {
  try {
    const rows = await signatureEnrollment.listVerificationQueue(pool, req.user, {
      status: req.query.status || 'pending_verification',
      limit: req.query.limit,
    });
    res.json({ items: rows });
  } catch (err) {
    console.error('[docutracker GET /signature-enrollment/queue]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/signature-enrollment/:id/verify - independently verify & activate. */
router.post('/signature-enrollment/:id/verify', protect, async (req, res) => {
  try {
    const verified = await signatureEnrollment.verifyEnrollment(
      pool,
      req.user,
      req.params.id,
      req.body || {}
    );
    res.json(verified);
  } catch (err) {
    console.error('[docutracker POST /signature-enrollment/:id/verify]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/signature-enrollment/:id/reject - reject pending enrollment. */
router.post('/signature-enrollment/:id/reject', protect, async (req, res) => {
  try {
    const rejected = await signatureEnrollment.rejectEnrollment(
      pool,
      req.user,
      req.params.id,
      req.body || {}
    );
    res.json(rejected);
  } catch (err) {
    console.error('[docutracker POST /signature-enrollment/:id/reject]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/signature-enrollment/:id/revoke - verifier-initiated revocation. */
router.post('/signature-enrollment/:id/revoke', protect, async (req, res) => {
  try {
    const revoked = await signatureEnrollment.revokeEnrollment(
      pool,
      req.user,
      req.params.id,
      req.body || {}
    );
    res.json(revoked);
  } catch (err) {
    if (err?.statusCode !== 428) {
      console.error('[docutracker POST /signature-enrollment/:id/revoke]', err);
    }
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/oic-designations/me - current employee's OIC summary & capabilities. */
router.get('/oic-designations/me', protect, async (req, res) => {
  try {
    const state = await oicDesignations.getMyOicState(pool, req.user);
    res.json(state);
  } catch (err) {
    console.error('[docutracker GET /oic-designations/me]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/oic-designations/workflow-scopes - published workflow steps eligible for OIC scoping. */
router.get('/oic-designations/workflow-scopes', protect, async (req, res) => {
  try {
    const data = await oicDesignations.listPublishedWorkflowScopesForOic(pool, req.user, {
      includeAllVersions: String(req.query.include_all_versions || '').toLowerCase() === 'true',
    });
    res.json(data);
  } catch (err) {
    console.error('[docutracker GET /oic-designations/workflow-scopes]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/oic-designations/eligible-memoranda - approved memos visible to manager. */
router.get('/oic-designations/eligible-memoranda', protect, async (req, res) => {
  try {
    const items = await oicDesignations.listEligibleMemoranda(pool, req.user, req.query.q || '');
    res.json({ items });
  } catch (err) {
    console.error('[docutracker GET /oic-designations/eligible-memoranda]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/oic-designations/memorandum-extractions - upload/link memo and run local OCR/text extraction. */
router.post('/oic-designations/memorandum-extractions', protect, (req, res, next) => {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('multipart/form-data')) {
    return uploadDocutrackerAttachmentMw(req, res, next);
  }
  return next();
}, async (req, res) => {
  try {
    const extraction = await oicMemoOcr.startMemorandumExtraction(
      pool,
      req.user,
      req.body || {},
      req.file || null
    );
    res.status(201).json(extraction);
  } catch (err) {
    console.error('[docutracker POST /oic-designations/memorandum-extractions]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/oic-designations/memorandum-extractions/:extractionId - read-only extraction status & fields. */
router.get('/oic-designations/memorandum-extractions/:extractionId', protect, async (req, res) => {
  try {
    const extraction = await oicMemoOcr.getMemorandumExtraction(
      pool,
      req.user,
      req.params.extractionId
    );
    res.json(extraction);
  } catch (err) {
    console.error('[docutracker GET /oic-designations/memorandum-extractions/:id]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/oic-designations - list OIC designations (managers & verifiers). */
router.get('/oic-designations', protect, async (req, res) => {
  try {
    const result = await oicDesignations.listOicDesignations(pool, req.user, {
      status: req.query.status || 'all',
      q: req.query.q || '',
      limit: req.query.limit,
    });
    res.json(result);
  } catch (err) {
    console.error('[docutracker GET /oic-designations]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/oic-designations - create & optionally submit OIC designation (JSON or multipart). */
router.post('/oic-designations', protect, (req, res, next) => {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('multipart/form-data')) {
    return uploadDocutrackerAttachmentMw(req, res, next);
  }
  return next();
}, async (req, res) => {
  try {
    const created = await oicDesignations.createOicDesignation(
      pool,
      req.user,
      req.body || {},
      req.file || null
    );
    res.status(201).json(created);
  } catch (err) {
    console.error('[docutracker POST /oic-designations]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/oic-designations/:id/memorandum - download/inspect supporting OIC memo. */
router.get('/oic-designations/:id/memorandum', protect, async (req, res) => {
  try {
    const info = await oicDesignations.getAuthorizedMemorandumDownload(
      pool,
      req.user,
      req.params.id
    );
    if (info.memo_source === 'docutracker_document') {
      return res.json(info);
    }
    const file = await readStoredMemorandum(UPLOAD_DIR, info.file_path, info.sha256);
    if (!file) return res.status(404).json({ error: 'Supporting memorandum file is unavailable.' });
    return sendAttachmentBytes(req, res, file, info.file_name);
  } catch (err) {
    console.error('[docutracker GET /oic-designations/:id/memorandum]', err);
    const mapped = mapWorkflowServiceError(err);
    const status = err.status || mapped.status;
    res.status(status).json({ error: status >= 500 ? 'Could not open the supporting memorandum.' : mapped.error });
  }
});

/** POST /api/docutracker/oic-designations/:id/verify - independently verify & activate. */
router.post('/oic-designations/:id/verify', protect, async (req, res) => {
  try {
    const updated = await oicDesignations.verifyOicDesignation(
      pool,
      req.user,
      req.params.id,
      req.body || {}
    );
    res.json(updated);
  } catch (err) {
    console.error('[docutracker POST /oic-designations/:id/verify]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/oic-designations/:id/reject - reject pending OIC designation. */
router.post('/oic-designations/:id/reject', protect, async (req, res) => {
  try {
    const updated = await oicDesignations.rejectOicDesignation(
      pool,
      req.user,
      req.params.id,
      req.body || {}
    );
    res.json(updated);
  } catch (err) {
    console.error('[docutracker POST /oic-designations/:id/reject]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/oic-designations/:id/revoke - revoke approved OIC designation. */
router.post('/oic-designations/:id/revoke', protect, async (req, res) => {
  try {
    const updated = await oicDesignations.revokeOicDesignation(
      pool,
      req.user,
      req.params.id,
      req.body || {}
    );
    res.json(updated);
  } catch (err) {
    console.error('[docutracker POST /oic-designations/:id/revoke]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/oic-designations/:id/cancel - cancel unapproved OIC designation. */
router.post('/oic-designations/:id/cancel', protect, async (req, res) => {
  try {
    const updated = await oicDesignations.cancelOicDesignation(
      pool,
      req.user,
      req.params.id,
      req.body || {}
    );
    res.json(updated);
  } catch (err) {
    console.error('[docutracker POST /oic-designations/:id/cancel]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** GET /api/docutracker/signature-enrollment/settings - admin rollout mode inspection. */
router.get('/signature-enrollment/settings', protect, requireAdmin, async (req, res) => {
  try {
    res.json(await signatureEnrollment.getEnrollmentSettings(pool));
  } catch (err) {
    console.error('[docutracker GET /signature-enrollment/settings]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/** PUT /api/docutracker/signature-enrollment/settings - admin rollout mode update (off|warn|enforce). */
router.put('/signature-enrollment/settings', protect, requireAdmin, async (req, res) => {
  try {
    res.json(await signatureEnrollment.updateEnrollmentSettings(pool, req.user, req.body || {}));
  } catch (err) {
    console.error('[docutracker PUT /signature-enrollment/settings]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

// Source-owned authorization still applies in each handler.
router.use('/sources/:sourceModule/:sourceTable/:sourceRecordId', protect, async (req, res, next) => {
  try {
    const { sourceModule, sourceTable, sourceRecordId } = req.params;
    if (!(await canReadPersistedSourceCounterpart(pool, req.user, sourceModule, sourceTable, sourceRecordId))) {
      return res.status(404).json({ error: 'Source document not found' });
    }
    return next();
  } catch (error) {
    return next(error);
  }
});

async function visibleSourceSignatureRequests(user, requests) {
  const visible = await Promise.all(requests.map(async (row) =>
    await canReadPersistedSourceCounterpart(pool, user, row.source_module, row.source_table, row.source_record_id) ? row : null));
  return visible.filter(Boolean);
}

/** Load a server-authorized view of an L&D or RSP source document. */
router.get(
  '/sources/:sourceModule/:sourceTable/:sourceRecordId',
  protect,
  async (req, res) => {
    try {
      const { sourceModule, sourceTable, sourceRecordId } = req.params;
      res.json(
        await getLinkedSourceDocument(
          pool,
          req.user,
          sourceModule,
          sourceTable,
          sourceRecordId
        )
      );
    } catch (err) {
      console.error('[docutracker GET linked source document]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** List RSP forms needing admin signer setup or a signature from this user. */
router.get('/sources/rsp/signature-requests', protect, async (req, res) => {
  try {
    res.json(await visibleSourceSignatureRequests(req.user, await listRspSignatureRequests(pool, req.user)));
  } catch (err) {
    console.error('[docutracker GET RSP signature requests]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** List L&D forms requiring signer setup or a signature from this user. */
router.get('/sources/ld/signature-requests', protect, async (req, res) => {
  try {
    res.json(await visibleSourceSignatureRequests(req.user, await listLdSignatureRequests(pool, req.user)));
  } catch (err) {
    console.error('[docutracker GET L&D signature requests]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/**
 * Admin backfill: re-resolve automatic RSP/L&D signers on existing forms.
 * Only fills empty slots; does not override assigned or signed rows.
 * Optional :sourceModule = rsp | ld (omit via /sources/signature-assignments/re-resolve for both).
 */
router.post(
  '/sources/signature-assignments/re-resolve',
  protect,
  requireAdmin,
  async (req, res) => {
    try {
      res.json(await reResolveAutomaticSourceSignatures(pool, req.user, null));
    } catch (err) {
      console.error('[docutracker POST signature-assignments/re-resolve]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

router.post(
  '/sources/:sourceModule/signature-assignments/re-resolve',
  protect,
  requireAdmin,
  async (req, res) => {
    try {
      res.json(
        await reResolveAutomaticSourceSignatures(
          pool,
          req.user,
          req.params.sourceModule
        )
      );
    } catch (err) {
      console.error(
        '[docutracker POST /sources/:sourceModule/signature-assignments/re-resolve]',
        err
      );
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** GET read-only DTR workflow stages + history for a linked leave request. */
router.get(
  '/sources/dtr/leave_requests/:sourceRecordId/workflow',
  protect,
  async (req, res) => {
    try {
      const id = String(req.params.sourceRecordId || '').trim();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        return res.status(404).json({ error: 'Leave request not found' });
      }
      const workflow = await getLeaveSourceWorkflow(pool, req.user, id);
      if (!workflow) {
        return res.status(404).json({ error: 'Leave request not found' });
      }
      res.json(workflow);
    } catch (err) {
      console.error('[docutracker GET /sources/dtr/leave_requests/:id/workflow]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** GET the source-owned Locator workflow and history; never creates a second routing cycle. */
router.get('/sources/dtr/locator_slips/:sourceRecordId/workflow', protect, async (req,res) => {
  try {
    const id=String(req.params.sourceRecordId || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return res.status(404).json({error:'Locator request not found'});
    const workflow=await getLocatorSourceWorkflow(pool,req.user,id);
    if (!workflow) return res.status(404).json({error:'Locator request not found'});
    res.json(workflow);
  } catch (error) {
    const mapped=mapWorkflowServiceError(error);
    res.status(mapped.status).json({error:mapped.error});
  }
});

/** GET fixed signature slots for an authorized linked source form. */
router.get(
  '/sources/:sourceModule/:sourceTable/:sourceRecordId/signatures',
  protect,
  async (req, res) => {
    try {
      const load = ['rsp', 'ld'].includes(req.params.sourceModule)
        ? getSourceSignatures
        : req.params.sourceModule === 'dtr' && req.params.sourceTable === 'locator_slips'
          ? getLocatorSourceSignatures : getLeaveSourceSignatures;
      res.json(
        await load(
          pool,
          req.user,
          req.params.sourceModule,
          req.params.sourceTable,
          req.params.sourceRecordId
        )
      );
    } catch (err) {
      console.error('[docutracker GET /sources/:source/signatures]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** Assign an active HRMS user to an RSP form signature slot. */
router.put(
  '/sources/rsp/:sourceTable/:sourceRecordId/signatures/:slotKey/assignment',
  protect,
  requireAdmin,
  async (req, res) => {
    try {
      res.json(await assignSourceSigner(
        pool,
        req.user,
        'rsp',
        req.params.sourceTable,
        req.params.sourceRecordId,
        req.params.slotKey,
        req.body || {}
      ));
    } catch (err) {
      console.error('[docutracker PUT RSP source signature assignment]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** Sign or replace an RSP field as its assigned HRMS user. */
router.post(
  '/sources/rsp/:sourceTable/:sourceRecordId/signatures/:slotKey/sign',
  protect,
  async (req, res) => {
    try {
      res.json(await signSourceSlot(
        pool,
        req.user,
        'rsp',
        req.params.sourceTable,
        req.params.sourceRecordId,
        req.params.slotKey,
        req.body || {}
      ));
    } catch (err) {
      console.error('[docutracker POST RSP source signature]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** Assign an active HRMS user to an L&D form signature slot. */
router.put(
  '/sources/ld/:sourceTable/:sourceRecordId/signatures/:slotKey/assignment',
  protect,
  requireAdmin,
  async (req, res) => {
    try {
      res.json(await assignSourceSigner(
        pool,
        req.user,
        'ld',
        req.params.sourceTable,
        req.params.sourceRecordId,
        req.params.slotKey,
        req.body || {}
      ));
    } catch (err) {
      console.error('[docutracker PUT L&D source signature assignment]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** Sign or replace an L&D field as its assigned HRMS user. */
router.post(
  '/sources/ld/:sourceTable/:sourceRecordId/signatures/:slotKey/sign',
  protect,
  async (req, res) => {
    try {
      res.json(await signSourceSlot(
        pool,
        req.user,
        'ld',
        req.params.sourceTable,
        req.params.sourceRecordId,
        req.params.slotKey,
        req.body || {}
      ));
    } catch (err) {
      console.error('[docutracker POST L&D source signature]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

router.post(
  '/sources/dtr/locator_slips/:sourceRecordId/signatures/:slotKey/sign',
  protect,
  async (req, res) => {
    try {
      res.json(await signLocatorSourceSlot(pool, req.user, 'dtr', 'locator_slips',
        req.params.sourceRecordId, req.params.slotKey, req.body || {}));
    } catch (err) {
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** Sign or replace the authenticated applicant's linked leave-form signature. */
router.post(
  '/sources/:sourceModule/:sourceTable/:sourceRecordId/signatures/applicant/sign',
  protect,
  async (req, res) => {
    try {
      res.json(
        await signLeaveSourceApplicant(
          pool,
          req.user,
          req.params.sourceModule,
          req.params.sourceTable,
          req.params.sourceRecordId,
          req.body || {}
        )
      );
    } catch (err) {
      console.error('[docutracker POST /sources/:source/signatures/applicant/sign]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** Sign or replace the authenticated department head's leave endorsement. */
router.post(
  '/sources/:sourceModule/:sourceTable/:sourceRecordId/signatures/department_head/sign',
  protect,
  async (req, res) => {
    try {
      res.json(
        await signLeaveSourceDepartmentHead(
          pool,
          req.user,
          req.params.sourceModule,
          req.params.sourceTable,
          req.params.sourceRecordId,
          req.body || {}
        )
      );
    } catch (err) {
      console.error('[docutracker POST /sources/:source/signatures/department_head/sign]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** Sign or replace the authenticated HR reviewer's final approval signature. */
router.post(
  '/sources/:sourceModule/:sourceTable/:sourceRecordId/signatures/hr_approver/sign',
  protect,
  async (req, res) => {
    try {
      res.json(
        await signLeaveSourceHrApprover(
          pool,
          req.user,
          req.params.sourceModule,
          req.params.sourceTable,
          req.params.sourceRecordId,
          req.body || {}
        )
      );
    } catch (err) {
      console.error('[docutracker POST /sources/:source/signatures/hr_approver/sign]', err);
      const mapped = mapWorkflowServiceError(err);
      res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

/** GET /api/docutracker/documents/:id/builder - A4 content and signature fields. */
router.get('/documents/:id/builder', protect, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await getDocumentBuilder(pool, req.user, req.params.id));
  } catch (err) {
    console.error('[docutracker GET /documents/:id/builder]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** PUT /api/docutracker/documents/:id/builder - save pages and unsigned field layout. */
router.put('/documents/:id/builder', protect, async (req, res) => {
  try {
    res.json(await saveDocumentBuilder(pool, req.user, req.params.id, req.body || {}));
  } catch (err) {
    console.error('[docutracker PUT /documents/:id/builder]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/documents/:id/signature-fields/:fieldId/sign. */
router.post('/documents/:id/signature-fields/:fieldId/sign', protect, async (req, res) => {
  try {
    res.json(
      await signDocumentField(
        pool,
        req.user,
        req.params.id,
        req.params.fieldId,
        req.body || {}
      )
    );
  } catch (err) {
    console.error('[docutracker POST /documents/:id/signature-fields/:fieldId/sign]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** POST /api/docutracker/documents/:id/signature-fields/own. Active-step reviewer only. */
router.post('/documents/:id/signature-fields/own', protect, async (req, res) => {
  try {
    res.json(
      await addOwnSignatureField(pool, req.user, req.params.id, req.body || {})
    );
  } catch (err) {
    console.error('[docutracker POST /documents/:id/signature-fields/own]', err);
    const mapped = mapWorkflowServiceError(err);
    res.status(mapped.status).json({ error: mapped.error });
  }
});

/** PATCH /api/docutracker/documents/:id/signature-fields/:fieldId/position. */
router.patch('/documents/:id/signature-fields/:fieldId/position', protect, (_req, res) => {
  res.status(409).json({ error: 'Signed signature fields cannot be moved. Edit unsigned fields in the document builder.' });
});

/**
 * GET /api/docutracker/next-document-number
 */
router.get('/next-document-number', protect, async (_req, res) => {
  try {
    const year = new Date().getFullYear();
    const prefix = `DOC-${year}-`;
    const result = await pool.query(
      `SELECT document_number FROM docutracker_documents
       WHERE document_number LIKE $1
       ORDER BY document_number DESC
       LIMIT 1`,
      [`${prefix}%`]
    );
    if (result.rows.length > 0) {
      const last = String(result.rows[0].document_number || '');
      const numStr = last.replace(prefix, '');
      const num = parseInt(numStr, 10) || 0;
      return res.json({ document_number: `${prefix}${String(num + 1).padStart(4, '0')}` });
    }
    return res.json({ document_number: `${prefix}0001` });
  } catch (err) {
    console.error('[docutracker GET /next-document-number]', err);
    res.status(500).json({ error: 'Failed to allocate number' });
  }
});

/**
 * GET /api/docutracker/documents-overdue (admin Ã¢â‚¬â€ escalation worker)
 */
router.get('/documents-overdue', protect, requireAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT d.*, creator.full_name AS creator_name
       FROM docutracker_documents d
       LEFT JOIN users creator ON creator.id = d.created_by
       WHERE d.deadline_time IS NOT NULL
         AND d.deleted_at IS NULL
         AND d.deadline_time < now()
         AND d.status = ANY($1::text[])
       ORDER BY d.deadline_time ASC`,
      [ACTIVE_WORKFLOW_STATUSES_FOR_OVERDUE]
    );
    const relationships = await createDocumentViewBatch(pool, req.user)(result.rows);
    res.set('Cache-Control', 'no-store');
    res.json(result.rows.map((document) => relationships.get(document.id)
      ? mapDocumentRow(document) : operationalDocumentMetadata(document)));
  } catch (err) {
    console.error('[docutracker GET /documents-overdue]', err);
    res.status(500).json({ error: 'Failed to list overdue documents' });
  }
});

// An operational queue for independently authorized actions on protected records.
router.get('/document-operations', protect, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT d.*, dep.name AS originating_department_name
       FROM docutracker_documents d
       LEFT JOIN departments dep ON dep.id = d.originating_department_id
       WHERE d.deleted_at IS NULL AND d.confidentiality_level IN ('confidential', 'restricted')
         AND ((d.status = 'approved' AND d.source_module IS NULL
                 AND d.release_required AND d.released_at IS NULL)
           OR ($1::boolean AND d.current_step > 0 AND d.status = ANY($2::text[])
             AND (d.needs_admin_intervention OR d.status IN ('escalated', 'overdue') OR d.deadline_time < now())))
       ORDER BY d.deadline_time ASC NULLS LAST, d.id`,
      [req.user.role === 'admin', ACTIVE_WORKFLOW_STATUSES_FOR_OVERDUE],
    );
    const items = [];
    const relationships = await createDocumentViewBatch(pool, req.user)(result.rows);
    const releaseByType = new Map();
    for (const document of result.rows) {
      if (relationships.get(document.id)) continue;
      let canRelease = false;
      if (document.status === 'approved') {
        if (!releaseByType.has(document.document_type)) {
          releaseByType.set(document.document_type, canReleaseDocument(pool, { user: req.user, document }));
        }
        canRelease = await releaseByType.get(document.document_type);
      }
      const canRecover = req.user.role === 'admin' && document.status !== 'approved';
      if (!canRelease && !canRecover) continue;
      items.push({ ...operationalDocumentMetadata(document), viewer_can_release: canRelease, can_recover: canRecover });
      if (items.length === 50) break;
    }
    res.set('Cache-Control', 'no-store');
    res.json(items);
  } catch (error) {
    console.error('[docutracker GET /document-operations]', error?.code);
    res.status(500).json({ error: 'Failed to load document operations' });
  }
});

/**
 * GET /api/docutracker/notifications
 */
router.get('/notifications', protect, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    res.set('Cache-Control', 'no-store');
    res.json(await listVisibleNotifications(pool, req.user, { limit }));
  } catch (err) {
    console.error('[docutracker GET /notifications]', err);
    res.status(500).json({ error: 'Failed to list notifications' });
  }
});

/**
 * POST /api/docutracker/notifications/mark-all-read
 * Marks every notification read for the authenticated user.
 */
router.post('/notifications/mark-all-read', protect, async (req, res) => {
  try {
    const unread = await listVisibleNotifications(pool, req.user, { onlyUnread: true, limit: Infinity });
    if (!unread.length) return res.json({ updated: 0 });
    const result = await pool.query(
      `UPDATE docutracker_notifications
       SET read = true,
           read_at = COALESCE(read_at, now())
       WHERE user_id = $1 AND read IS NOT TRUE AND id = ANY($2::uuid[])`,
      [req.user.id, unread.map((notice) => notice.id)],
    );
    res.json({ updated: result.rowCount });
  } catch (err) {
    console.error('[docutracker POST /notifications/mark-all-read]', err);
    res.status(500).json({ error: 'Failed to mark notifications read' });
  }
});

/**
 * POST /api/docutracker/notifications
 * Admin-only: prevents forging notifications for arbitrary users.
 */
router.post('/notifications', protect, requireAdmin, async (req, res) => {
  try {
    const { document_id, user_id, type, title, body, read } = req.body || {};
    if (!document_id || !user_id || !type) {
      return res.status(400).json({ error: 'document_id, user_id, and type are required' });
    }
    const documentRes = await pool.query('SELECT * FROM docutracker_documents WHERE id = $1', [document_id]);
    const document = documentRes.rows[0];
    if (!document || !(await canUserPerformDocumentAction(pool, { user: req.user, document, action: 'view' }))) {
      return res.status(404).json({ error: 'Document not found' });
    }
    const copy = isProtectedDocument(document) ? ATTENTION_COPY : { title, body };
    const result = await pool.query(
      `INSERT INTO docutracker_notifications
       (document_id, user_id, type, title, body, read)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, false))
       RETURNING *`,
      [document_id, user_id, type, copy.title || null, copy.body || null, read]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('[docutracker POST /notifications]', err);
    res.status(500).json({ error: 'Failed to create notification' });
  }
});

/**
 * PATCH /api/docutracker/notifications/:id/read
 * Marks a single notification read for the authenticated user.
 */
router.patch('/notifications/:id/read', protect, async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) return res.status(404).json({ error: 'Notification not found' });
    const [visible] = await listVisibleNotifications(pool, req.user, { id, limit: 1 });
    if (!visible) return res.status(404).json({ error: 'Notification not found' });
    const result = await pool.query(
      `UPDATE docutracker_notifications
       SET read = true,
           read_at = COALESCE(read_at, now())
       WHERE id = $1 AND user_id = $2
       RETURNING id, read, read_at`,
      [id, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Notification not found' });
    }
    res.json({ ...visible, ...result.rows[0] });
  } catch (err) {
    console.error('[docutracker PATCH /notifications/:id/read]', err);
    res.status(500).json({ error: 'Failed to update notification' });
  }
});

/**
 * GET /api/docutracker/escalation-configs
 * Admin-only.
 */
router.get('/escalation-configs', protect, requireAdmin, async (req, res) => {
  try {
    const { document_type, department_id } = req.query;
    const params = [];
    const where = [];
    let i = 1;
    if (document_type) {
      where.push(`document_type = $${i++}`);
      params.push(document_type);
    }
    if (department_id) {
      where.push(`(department_id = $${i}::uuid OR department_id IS NULL)`);
      params.push(department_id);
      i += 1;
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT * FROM docutracker_escalation_configs ${whereSql} ORDER BY document_type, department_id NULLS LAST LIMIT 100`,
      params
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[docutracker GET /escalation-configs]', err);
    res.status(500).json({ error: 'Failed to fetch escalation configs' });
  }
});

function collectAuditLookupIds(rows) {
  const userIds = new Set();
  const departmentIds = new Set();
  const addUser = (v) => {
    const s = String(v || '').trim();
    if (isUuid(s)) userIds.add(s);
  };
  const addDept = (v) => {
    const s = String(v || '').trim();
    if (isUuid(s)) departmentIds.add(s);
  };
  const walk = (state) => {
    if (!state || typeof state !== 'object') return;
    addUser(state.user_id);
    addUser(state.employee_id);
    addUser(state.assigned_signer_id);
    addDept(state.department_id);
    if (Array.isArray(state.user_ids)) state.user_ids.forEach(addUser);
    if (Array.isArray(state.steps)) {
      for (const step of state.steps) {
        if (!step || typeof step !== 'object') continue;
        addDept(step.department_id);
        addUser(step.user_id);
        if (Array.isArray(step.user_ids)) step.user_ids.forEach(addUser);
      }
    }
    if (Array.isArray(state.assignees)) {
      for (const a of state.assignees) {
        if (a && typeof a === 'object') addUser(a.user_id);
      }
    }
  };
  for (const row of rows) {
    walk(row.before_state);
    walk(row.after_state);
  }
  return {
    userIds: Array.from(userIds),
    departmentIds: Array.from(departmentIds),
  };
}

/**
 * GET /api/docutracker/governance-audit
 * Admin-only immutable configuration audit trail (read-only enrichment).
 */
router.get('/governance-audit', protect, requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const params = [];
    const where = [];
    const add = (sql, value) => {
      params.push(value);
      where.push(sql.replace(/\?/g, `$${params.length}`));
    };
    if (req.query.document_type) add('a.document_type = ?', String(req.query.document_type));
    if (req.query.event_type) {
      const eventTypes = String(req.query.event_type)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      if (eventTypes.length) add('a.event_type = ANY(?::text[])', eventTypes);
    }
    if (req.query.actor_id) {
      if (!isUuid(String(req.query.actor_id))) {
        return res.status(400).json({ error: 'actor_id must be a valid UUID' });
      }
      add('a.actor_id = ?::uuid', String(req.query.actor_id));
    }
    if (req.query.target_user_id) {
      if (!isUuid(String(req.query.target_user_id))) {
        return res.status(400).json({ error: 'target_user_id must be a valid UUID' });
      }
      add('a.target_user_id = ?::uuid', String(req.query.target_user_id));
    }
    if (req.query.target_role_id) {
      add('a.target_role_id = ?', String(req.query.target_role_id).trim().toLowerCase());
    }
    const search = String(req.query.q || '').trim().toLowerCase();
    if (req.query.from) {
      const fromDate = new Date(String(req.query.from));
      if (!Number.isNaN(fromDate.getTime())) {
        add('a.created_at >= ?::timestamptz', fromDate.toISOString());
      }
    }
    if (req.query.to) {
      const toDate = new Date(String(req.query.to));
      if (!Number.isNaN(toDate.getTime())) {
        add('a.created_at <= ?::timestamptz', toDate.toISOString());
      }
    }
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = [];
    const batchSize = Math.max(limit, 50);
    const viewBatch = createDocumentViewBatch(pool, req.user);
    let matchingCount = 0;
    for (let candidateOffset = 0; rows.length < limit; candidateOffset += batchSize) {
      const result = await pool.query(
        `SELECT a.*, u.full_name AS actor_name, t.full_name AS target_user_name,
              row_to_json(d) AS access_document,
              CASE
                WHEN a.event_type = 'workflow_published'
                     AND a.before_state IS NULL
                     AND a.workflow_version IS NOT NULL
                     AND a.workflow_version > 1
                     AND prev_v.version IS NOT NULL
                THEN jsonb_build_object(
                  'document_type', prev_v.document_type,
                  'version', prev_v.version,
                  'review_deadline_hours', prev_v.review_deadline_hours,
                  'steps', prev_v.steps
                )
                ELSE a.before_state
              END AS effective_before_state
       FROM docutracker_governance_audit a
       LEFT JOIN docutracker_documents d
         ON a.entity_type = 'document' AND d.id::text = a.entity_id
       LEFT JOIN users u ON u.id = a.actor_id
       LEFT JOIN users t ON t.id = a.target_user_id
       LEFT JOIN docutracker_routing_config_versions prev_v
         ON a.event_type = 'workflow_published'
        AND a.before_state IS NULL
        AND a.workflow_version IS NOT NULL
        AND a.workflow_version > 1
        AND prev_v.document_type = a.document_type
        AND prev_v.version = a.workflow_version - 1
       ${filter}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, batchSize, candidateOffset],
      );
      const relationships = await viewBatch(result.rows.map((row) => row.access_document));
      for (const entry of result.rows) {
        const { effective_before_state, access_document, ...row } = entry;
        row.before_state = effective_before_state ?? row.before_state;
        if (row.entity_type === 'oic_designation' || (row.entity_type === 'document' && (
          !access_document ||
          !relationships.get(access_document.id)
        ))) {
          row.reason = null;
          row.before_state = null;
          row.after_state = null;
          row.entity_id = null;
        }
        if (search && ![row.actor_name, row.target_user_name, row.target_role_id, row.document_type,
          row.event_type, row.reason, JSON.stringify(row.before_state), JSON.stringify(row.after_state)]
          .some((value) => value?.toLowerCase().includes(search))) continue;
        if (matchingCount++ < offset) continue;
        rows.push(row);
        if (rows.length === limit) break;
      }
      if (result.rows.length < batchSize) break;
    }

    const { userIds, departmentIds } = collectAuditLookupIds(rows);
    const resolvedNames = {};
    const resolvedDepartments = {};
    if (userIds.length) {
      const uRes = await pool.query(
        'SELECT id::text AS id, full_name FROM users WHERE id = ANY($1::uuid[])',
        [userIds]
      );
      for (const r of uRes.rows) {
        if (r.full_name) resolvedNames[r.id] = r.full_name;
      }
    }
    if (departmentIds.length) {
      const dRes = await pool.query(
        'SELECT id::text AS id, name FROM departments WHERE id = ANY($1::uuid[])',
        [departmentIds]
      );
      for (const r of dRes.rows) {
        if (r.name) resolvedDepartments[r.id] = r.name;
      }
    }

    const enriched = rows.map((row) => ({
      ...row,
      resolved_names: resolvedNames,
      resolved_departments: resolvedDepartments,
    }));
    res.set('Cache-Control', 'no-store');
    res.json(enriched);
  } catch (err) {
    console.error('[docutracker GET /governance-audit]', err);
    res.status(500).json({ error: 'Failed to fetch governance audit log' });
  }
});

/**
 * POST /api/docutracker/escalation-configs
 * Admin-only. Body: document_type, escalation_target_role, escalation_delay_minutes?,
 * max_escalation_level?, notify_original_sender?, department_id?
 */
router.post('/escalation-configs', protect, requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const documentType = String(b.document_type || '').trim();
    if (!documentType) {
      return res.status(400).json({ error: 'document_type is required' });
    }
    const targetRole = String(b.escalation_target_role || b.escalationTargetRole || '').trim();
    if (!targetRole) {
      return res.status(400).json({ error: 'escalation_target_role is required' });
    }
    const delayMinutes = Number(b.escalation_delay_minutes ?? b.escalationDelayMinutes ?? 60);
    const maxLevel = Number(b.max_escalation_level ?? b.maxEscalationLevel ?? 3);
    if (!Number.isFinite(delayMinutes) || delayMinutes < 1) {
      return res.status(400).json({ error: 'escalation_delay_minutes must be at least 1' });
    }
    if (!Number.isFinite(maxLevel) || maxLevel < 1) {
      return res.status(400).json({ error: 'max_escalation_level must be at least 1' });
    }
    const departmentId = b.department_id ?? b.departmentId ?? null;
    const notifyOriginal =
      b.notify_original_sender !== false && b.notifyOriginalSender !== false;

    const result = await pool.query(
      `INSERT INTO docutracker_escalation_configs
       (document_type, department_id, escalation_target_role, escalation_delay_minutes,
        max_escalation_level, notify_original_sender)
       VALUES ($1, $2::uuid, $3, $4, $5, $6)
       RETURNING *`,
      [
        documentType,
        departmentId || null,
        targetRole,
        Math.round(delayMinutes),
        Math.round(maxLevel),
        notifyOriginal,
      ]
    );
    await writeGovernanceAudit(pool, {
      actorId: req.user.id,
      eventType: 'escalation_created',
      entityType: 'escalation_config',
      entityId: result.rows[0].id,
      documentType: result.rows[0].document_type,
      afterState: result.rows[0],
    });
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('[docutracker POST /escalation-configs]', err);
    res.status(500).json({ error: 'Failed to create escalation config' });
  }
});

/**
 * PATCH /api/docutracker/escalation-configs/:id
 * Admin-only.
 */
router.patch('/escalation-configs/:id', protect, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const b = req.body || {};
    const fields = [];
    const params = [];
    let i = 1;

    const setField = (col, val) => {
      fields.push(`${col} = $${i++}`);
      params.push(val);
    };

    if (b.document_type != null || b.documentType != null) {
      setField('document_type', String(b.document_type ?? b.documentType).trim());
    }
    if (b.department_id !== undefined || b.departmentId !== undefined) {
      const dept = b.department_id ?? b.departmentId;
      setField('department_id', dept || null);
    }
    if (b.escalation_target_role != null || b.escalationTargetRole != null) {
      setField(
        'escalation_target_role',
        String(b.escalation_target_role ?? b.escalationTargetRole).trim()
      );
    }
    if (b.escalation_delay_minutes != null || b.escalationDelayMinutes != null) {
      const n = Number(b.escalation_delay_minutes ?? b.escalationDelayMinutes);
      if (!Number.isFinite(n) || n < 1) {
        return res.status(400).json({ error: 'escalation_delay_minutes must be at least 1' });
      }
      setField('escalation_delay_minutes', Math.round(n));
    }
    if (b.max_escalation_level != null || b.maxEscalationLevel != null) {
      const n = Number(b.max_escalation_level ?? b.maxEscalationLevel);
      if (!Number.isFinite(n) || n < 1) {
        return res.status(400).json({ error: 'max_escalation_level must be at least 1' });
      }
      setField('max_escalation_level', Math.round(n));
    }
    if (b.notify_original_sender !== undefined || b.notifyOriginalSender !== undefined) {
      setField(
        'notify_original_sender',
        b.notify_original_sender !== false && b.notifyOriginalSender !== false
      );
    }

    if (fields.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    const beforeRes = await pool.query(
      `SELECT * FROM docutracker_escalation_configs WHERE id = $1::uuid LIMIT 1`,
      [id]
    );
    if (!beforeRes.rows.length) {
      return res.status(404).json({ error: 'Escalation config not found' });
    }
    const beforeEscalation = beforeRes.rows[0];

    params.push(id);
    const result = await pool.query(
      `UPDATE docutracker_escalation_configs
       SET ${fields.join(', ')}, updated_at = now()
       WHERE id = $${i}::uuid
       RETURNING *`,
      params
    );
    if (!result.rows.length) {
      return res.status(404).json({ error: 'Escalation config not found' });
    }
    await writeGovernanceAudit(pool, {
      actorId: req.user.id,
      eventType: 'escalation_updated',
      entityType: 'escalation_config',
      entityId: result.rows[0].id,
      documentType: result.rows[0].document_type,
      beforeState: beforeEscalation,
      afterState: result.rows[0],
    });
    return res.json(result.rows[0]);
  } catch (err) {
    console.error('[docutracker PATCH /escalation-configs/:id]', err);
    res.status(500).json({ error: 'Failed to update escalation config' });
  }
});

/**
 * GET /api/docutracker/permission-records (raw rows for DocuTracker setup UI)
 */
router.get('/permission-records', protect, requireAdmin, async (req, res) => {
  try {
    const rows = await listPermissionRecords(pool, {
      roleId: req.query.role_id,
      userId: req.query.user_id,
      documentType: req.query.document_type,
    });
    return res.json(rows);
  } catch (err) {
    console.error('[docutracker GET /permission-records]', err);
    return permissionAdminErrorResponse(res, err, 'Failed to list permission records');
  }
});

/**
 * GET /api/docutracker/permission-policy
 * Returns role defaults and, when user_id is supplied, employee exceptions and
 * server-calculated effective decisions in one response.
 */
router.get('/permission-policy', protect, requireAdmin, async (req, res) => {
  try {
    const policy = await getPermissionPolicy(pool, {
      documentType: req.query.document_type,
      userId: req.query.user_id,
    });
    return res.json(policy);
  } catch (err) {
    console.error('[docutracker GET /permission-policy]', err);
    return permissionAdminErrorResponse(res, err, 'Failed to load system access settings');
  }
});

/**
 * GET /api/docutracker/permission-policy/preview
 * Read-only effective access for one employee and document type.
 * Administrators only. Does not apply unsaved edits and does not write.
 */
router.get('/permission-policy/preview', protect, requireAdmin, async (req, res) => {
  try {
    const userId = String(req.query.user_id || '').trim();
    const documentType = String(req.query.document_type || '').trim();
    if (!userId || !documentType) {
      return res.status(400).json({ error: 'user_id and document_type are required' });
    }
    const preview = await previewEffectiveAccess(pool, { userId, documentType });
    return res.json(preview);
  } catch (err) {
    console.error('[docutracker GET /permission-policy/preview]', err);
    return permissionAdminErrorResponse(res, err, 'Failed to preview effective access');
  }
});

/**
 * PUT /api/docutracker/permission-policy
 * Atomically applies up to 100 role defaults and employee exceptions. A null
 * granted value removes the explicit rule so the employee inherits again.
 */
router.put('/permission-policy', protect, requireAdmin, async (req, res) => {
  try {
    const result = await savePermissionChanges(pool, {
      actorId: req.user.id,
      documentType: req.body?.document_type,
      changes: req.body?.changes,
    });
    return res.json(result);
  } catch (err) {
    console.error('[docutracker PUT /permission-policy]', err);
    return permissionAdminErrorResponse(res, err, 'Failed to save system access settings');
  }
});

function officialSignatoryErrorResponse(res, error, fallback) {
  if (error instanceof OfficialSignatoryError) {
    return res.status(error.status).json({ error: error.message });
  }
  if (error?.code === '42P01') {
    console.error(`[docutracker official signatories] ${fallback}`, error);
    return res.status(503).json({
      error: 'A required DocuTracker table is not initialized. Apply all DocuTracker migrations.',
    });
  }
  console.error(`[docutracker official signatories] ${fallback}`, error);
  return res.status(500).json({ error: fallback });
}

router.get('/official-signatories', protect, requireAdmin, async (req, res) => {
  try {
    const effectiveDate =
      String(req.query?.effective_date || '').trim() || todayInHrmsTimezone();
    const items = await listOfficialSignatories(pool, { effectiveDate });
    return res.json({ effective_date: effectiveDate, items });
  } catch (error) {
    return officialSignatoryErrorResponse(
      res,
      error,
      'Failed to load official signatories.'
    );
  }
});

router.get('/official-signatories/memorandum', protect, requireAdmin, async (req, res) => {
  try {
    const signatories = await resolveMemoSignatories(pool, { document_type: 'memo' });
    if (!signatories) {
      return res.status(503).json({
        error: 'Memorandum signatories could not be resolved.',
      });
    }
    return res.json(signatories);
  } catch (error) {
    return officialSignatoryErrorResponse(
      res,
      error,
      'Failed to resolve memorandum signatories.'
    );
  }
});

router.get('/official-signatories/automatic-mayor', protect, requireAdmin, async (req, res) => {
  try {
    const effectiveDate =
      String(req.query?.effective_date || '').trim() || todayInHrmsTimezone();
    const mayor = await resolveActiveMayor(pool, effectiveDate);
    return res.json({ effective_date: effectiveDate, mayor });
  } catch (error) {
    return officialSignatoryErrorResponse(
      res,
      error,
      'Failed to load the active Mayor.'
    );
  }
});

router.put(
  '/official-signatories/:roleKey',
  protect,
  requireAdmin,
  async (req, res) => {
    try {
      const saved = await configureOfficialSignatory(pool, {
        roleKey: req.params.roleKey,
        employeeId: req.body?.employee_id,
        effectiveFrom: req.body?.effective_from,
        effectiveTo: req.body?.effective_to,
        remarks: req.body?.remarks,
        actorId: req.user.id,
      });
      return res.json(saved);
    } catch (error) {
      if (error?.code === 'VALIDATION') {
        return res.status(400).json({ error: error.message });
      }
      return officialSignatoryErrorResponse(
        res,
        error,
        'Failed to configure official signatory.'
      );
    }
  }
);

const historySelectSql = `SELECT h.*,
              COALESCE(NULLIF(h.actor_name, ''), u.full_name) AS actor_name
       FROM docutracker_document_history h
       LEFT JOIN users u ON u.id = h.actor_id`;

function parseBoundedInteger(value, { min, max }) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < min || number > max) return null;
  return number;
}

/**
 * GET /api/docutracker/documents/:id/history
 *
 * Without `limit`, returns the full history array (existing clients).
 * With `limit` and optional `offset` / `action`, returns
 * `{ items, total, limit, offset }`. Access checks are unchanged.
 */
router.get('/documents/:id/history', protect, async (req, res) => {
  const { id } = req.params;
  try {
    if (!(await assertDocumentReadable(req, id))) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const paginate = req.query.limit !== undefined;
    res.setHeader('Cache-Control', 'no-store');
    if (!paginate) {
      const result = await pool.query(
        `${historySelectSql}
       WHERE document_id = $1
       ORDER BY h.created_at DESC`,
        [id]
      );
      return res.json(result.rows.map(projectDocumentHistory));
    }

    const limit = parseBoundedInteger(req.query.limit, { min: 1, max: 100 });
    const offset = parseBoundedInteger(req.query.offset ?? '0', {
      min: 0,
      max: 1000000,
    });
    if (limit == null) {
      return res.status(400).json({ error: 'limit must be an integer from 1 to 100' });
    }
    if (offset == null) {
      return res.status(400).json({ error: 'offset must be a non-negative integer' });
    }
    const action = String(req.query.action || '').trim();
    if (action && !/^[a-z0-9_]{1,64}$/.test(action)) {
      return res.status(400).json({ error: 'action filter is not valid' });
    }

    const where = ['h.document_id = $1'];
    const params = [id];
    if (action) {
      params.push(action);
      where.push(`h.action = $${params.length}`);
    }
    const whereSql = where.join(' AND ');
    const count = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM docutracker_document_history h
       WHERE ${whereSql}`,
      params
    );
    const rows = await pool.query(
      `${historySelectSql}
       WHERE ${whereSql}
       ORDER BY h.created_at DESC, h.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    return res.json({
      items: rows.rows.map(projectDocumentHistory),
      total: count.rows[0]?.total ?? 0,
      limit,
      offset,
    });
  } catch (err) {
    console.error('[docutracker GET /documents/:id/history]', err);
    res.status(500).json({ error: 'Failed to fetch history' });
  }
});

/**
 * POST /api/docutracker/documents/:id/history
 */
router.post('/documents/:id/history', protect, async (_req, res) => {
  return res.status(405).json({
    error: 'Document history is generated by server-side workflow operations.',
  });
});

/**
 * PUT /api/docutracker/documents/:id Ã¢â‚¬â€ full update (Flutter client)
 */
router.put('/documents/:id', protect, async (req, res) => {
  const { id } = req.params;
  const b = req.body || {};
  try {
    if (putBodyTouchesWorkflowFields(b)) {
      return res.status(400).json({
        error: 'Workflow fields cannot be changed here; use the workflow transition or recovery operation.',
      });
    }
    const updated = await updateDocumentMetadata(pool, req.user, id, b);
    return res.json(updated);
  } catch (err) {
    console.error('[docutracker PUT /documents/:id]', err);
    const mapped = mapWorkflowServiceError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

/**
 * GET /api/docutracker/documents/:id
 * Returns document + routing records + history.
 */
router.get('/documents/:id', protect, async (req, res) => {
  const { id } = req.params;
  try {
    if (!isUuid(id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const docResult = await pool.query(
      `SELECT d.*,
              creator.full_name AS creator_name,
              holder.full_name AS assignee_name,
              orig_dept.name AS originating_department_name
       FROM docutracker_documents d
       LEFT JOIN users creator ON creator.id = d.created_by
       LEFT JOIN users holder ON holder.id = d.current_holder_id
       LEFT JOIN departments orig_dept ON orig_dept.id = d.originating_department_id
       WHERE d.id = $1`,
      [id]
    );
    const docRow = docResult.rows[0];
    if (!docRow) {
      return res.status(404).json({ error: 'Document not found' });
    }
    if (!(await canUserPerformDocumentAction(pool, { user: req.user, document: docRow, action: 'view' }))) {
      return res.status(404).json({ error: 'Document not found' });
    }
    const [canExport, canChangeClassification] = await Promise.all([
      canUserPerformDocumentAction(pool, { user: req.user, document: docRow, action: 'download' }),
      canEditClassification(pool, req.user, docRow),
    ]);
    res.set('Cache-Control', 'no-store');

    const [routingResult, historyResult] = await Promise.all([
      pool.query(
        `SELECT rr.*,
                COALESCE(
                  ARRAY_AGG(a.user_id) FILTER (WHERE a.user_id IS NOT NULL),
                  '{}'::uuid[]
                ) AS assignee_ids,
                COALESCE(
                  ARRAY_AGG(u.full_name) FILTER (WHERE u.full_name IS NOT NULL),
                  '{}'::text[]
                ) AS assignee_names
         FROM docutracker_routing_records rr
         LEFT JOIN docutracker_routing_record_assignees a
           ON a.routing_record_id = rr.id
         LEFT JOIN users u
           ON u.id = a.user_id
         WHERE rr.document_id = $1
         GROUP BY rr.id
         ORDER BY rr.step_order ASC`,
        [id]
      ),
      pool.query(
        `SELECT h.*,
                COALESCE(NULLIF(h.actor_name, ''), u.full_name) AS actor_name,
                ob.full_name AS on_behalf_of_name
         FROM docutracker_document_history h
         LEFT JOIN users u ON u.id = h.actor_id
         LEFT JOIN users ob ON ob.id = h.on_behalf_of_user_id
         WHERE document_id = $1
         ORDER BY h.created_at ASC`,
        [id]
      ),
    ]);

    const releaseFlags = await describeViewerReleaseAccess(pool, {
      user: req.user,
      document: docRow,
    });
    const typeRequiresReleaseFlag = docRow.source_module
      ? false
      : await typeRequiresRelease(pool, docRow.document_type);

    let viewerOicContext = null;
    if (
      !docRow.source_module &&
      typeof isDraftOrWipDocument === 'function' &&
      typeof authorizeStepWorkflowAction === 'function' &&
      !isDraftOrWipDocument(docRow)
    ) {
      const normalizedSt = String(docRow.status || '').trim().toLowerCase();
      if (['in_review', 'overdue', 'escalated', 'returned'].includes(normalizedSt)) {
        try {
          let stepAuth = await authorizeStepWorkflowAction(pool, {
            user: req.user,
            document: docRow,
            action: 'approve',
            ignorePhysicalReceiptGate: true,
          });
          if (
            !stepAuth.allowed &&
            (stepAuth.block_code === 'assigned_but_action_not_allowed' ||
              stepAuth.block_code === 'oic_action_not_allowed')
          ) {
            const forwardAuth = await authorizeStepWorkflowAction(pool, {
              user: req.user,
              document: docRow,
              action: 'forward',
              ignorePhysicalReceiptGate: true,
            });
            if (forwardAuth.allowed) stepAuth = forwardAuth;
          }
          if (stepAuth.acting_as === 'oic' && stepAuth.oic_designation) {
            const d = stepAuth.oic_designation;
            viewerOicContext = {
              acting_as: 'oic',
              designation_id: d.id,
              acting_title: d.acting_title,
              effective_from: d.effective_start_at || d.effective_from || null,
              effective_to: d.effective_end_at || d.effective_to || null,
              primary_user_id: d.primary_user_id,
              primary_user_name: d.primary_user_name || null,
              workflow_step_id: stepAuth.workflow_step_id,
              workflow_version: stepAuth.workflow_version,
              step_order: Number(docRow.current_step || 1),
              step_label: stepAuth.step_label,
              allowed_actions: Array.isArray(d.allowed_actions) ? d.allowed_actions : [],
            };
          } else if (
            !stepAuth.allowed &&
            (stepAuth.is_configured_backup ||
              stepAuth.block_code === 'primary_suspended_by_oic')
          ) {
            viewerOicContext = {
              acting_as: null,
              is_configured_backup: stepAuth.is_configured_backup === true,
              block_code: stepAuth.block_code,
              block_message: stepAuth.block_code === 'primary_suspended_by_oic'
                ? 'Your authority for this step is temporarily delegated.' : stepAuth.block_message,
              workflow_step_id: stepAuth.workflow_step_id,
              workflow_version: stepAuth.workflow_version,
              step_order: Number(docRow.current_step || 1),
              step_label: stepAuth.step_label,
            };
          }
        } catch (_) {
          viewerOicContext = null;
        }
      }
    }

    res.json({
      document: mapDocumentRow({
        ...docRow,
        ...releaseFlags,
        type_requires_release: typeRequiresReleaseFlag,
        viewer_can_export: canExport,
        viewer_can_edit_classification: canChangeClassification,
      }),
      routing: routingResult.rows,
      history: historyResult.rows.map(projectDocumentHistory),
      viewer_oic_context: viewerOicContext,
    });
  } catch (err) {
    console.error('[docutracker GET /documents/:id]', err);
    res.status(500).json({ error: 'Failed to fetch document' });
  }
});

/**
 * GET /api/docutracker/permission-explain
 *
 * Query:
 * - document_type (required)
 * - action (required)
 * - document_id (optional) -> enables workflow checks + relationship checks
 *
 * Returns an explanation of the effective decision for the CURRENT user.
 */
router.get('/permission-explain', protect, async (req, res) => {
  try {
    const document_type = String(req.query.document_type || '').trim();
    const action = String(req.query.action || '').trim();
    const document_id = String(req.query.document_id || '').trim();
    if (!document_type || !action) {
      return res.status(400).json({ error: 'document_type and action are required' });
    }

    let document = null;
    if (document_id) {
      if (!(await assertDocumentReadable(req, document_id))) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const docRes = await pool.query(`SELECT * FROM docutracker_documents WHERE id = $1`, [document_id]);
      document = docRes.rows?.[0] || null;
      if (!document) return res.status(404).json({ error: 'Document not found' });
    }

    const exp = await getEffectivePermissionExplanation(pool, {
      user: req.user,
      action,
      documentType: document_type,
      document,
    });
    return res.json(exp);
  } catch (err) {
    console.error('[docutracker GET /permission-explain]', err);
    return res.status(500).json({ error: 'Failed to explain permission' });
  }
});

/**
 * GET /api/docutracker/documents/:id/recovery-candidates
 * Admin-only read of the reviewers the current step can be reassigned to.
 */
router.get('/documents/:id/recovery-candidates', protect, requireAdmin, async (req, res) => {
  try {
    const candidates = await listRecoveryCandidates(pool, req.user, req.params.id);
    return res.json(candidates);
  } catch (err) {
    console.error('[docutracker GET /documents/:id/recovery-candidates]', err);
    const mapped = mapWorkflowServiceError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

/**
 * PATCH /api/docutracker/documents/:id
 * Admin-only recovery reassignment for the document's current workflow step.
 * Body: { current_holder_id, remarks }
 */
router.patch('/documents/:id', protect, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const b = req.body || {};
  const allowedFields = new Set(['current_holder_id', 'remarks']);
  const unsupportedFields = Object.keys(b).filter((field) => !allowedFields.has(field));
  if (unsupportedFields.length) {
    return res.status(400).json({
      error: 'Recovery accepts only current_holder_id and remarks.',
    });
  }

  try {
    const updated = await recoverDocumentAssignment(pool, req.user, id, b);
    return res.json(updated);
  } catch (err) {
    console.error('[docutracker PATCH /documents/:id]', err);
    const mapped = mapWorkflowServiceError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

async function attachStepIdsToRoutingConfigs(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows || [];
  try {
    const docTypes = Array.from(new Set(rows.map((r) => r.document_type).filter(Boolean)));
    if (!docTypes.length) return rows;
    const stepRes = await pool.query(
      `SELECT id::text AS step_id, document_type, workflow_version, step_order
       FROM docutracker_workflow_steps
       WHERE document_type = ANY($1::text[])`,
      [docTypes]
    );
    const idMap = new Map();
    for (const s of stepRes.rows || []) {
      idMap.set(`${s.document_type}:${Number(s.workflow_version)}:${Number(s.step_order)}`, s.step_id);
    }
    return rows.map((row) => {
      if (!Array.isArray(row.steps)) return row;
      const ver = Number(row.version || 0);
      const enrichedSteps = row.steps.map((step) => {
        if (!step || typeof step !== 'object') return step;
        const order = Number(step.step_order ?? step.stepOrder ?? 0);
        const stepId = idMap.get(`${row.document_type}:${ver}:${order}`) || step.step_id || null;
        return stepId ? { ...step, step_id: stepId } : step;
      });
      return { ...row, steps: enrichedSteps };
    });
  } catch (_) {
    return rows;
  }
}

/**
 * GET /api/docutracker/routing-configs
 * Optional query: document_type
 */
router.get('/routing-configs', protect, async (req, res) => {
  try {
    const { document_type } = req.query;
    const versionRaw = req.query.version;
    if (versionRaw != null && String(versionRaw).trim() !== '') {
      const version = Number(versionRaw);
      if (!document_type || !Number.isInteger(version) || version < 1) {
        return res.status(400).json({ error: 'document_type and a workflow version are required' });
      }
      const pinned = await pool.query(
        `SELECT v.document_type,
                v.steps,
                v.review_deadline_hours,
                v.version,
                v.shared_workflow_id
         FROM docutracker_routing_config_versions v
         WHERE v.document_type = $1
           AND v.version = $2`,
        [document_type, version]
      );
      return res.json(await attachStepIdsToRoutingConfigs(pinned.rows));
    }
    const params = [];
    let where = '';
    if (document_type) {
      where = 'WHERE v.document_type = $1';
      params.push(document_type);
    }

    // Return the latest (highest) version per document_type.
    const result = await pool.query(
      `SELECT v.document_type,
              v.steps,
              v.review_deadline_hours,
              v.version,
              v.shared_workflow_id
       FROM docutracker_routing_config_versions v
       JOIN (
         SELECT document_type, MAX(version) AS version
         FROM docutracker_routing_config_versions
         GROUP BY document_type
       ) latest
         ON latest.document_type = v.document_type
        AND latest.version = v.version
       ${where}
       ORDER BY v.document_type`,
      params
    );
    res.json(await attachStepIdsToRoutingConfigs(result.rows));
  } catch (err) {
    console.error('[docutracker GET /routing-configs]', err);
    res.status(500).json({ error: 'Failed to fetch routing configs' });
  }
});

/**
 * GET /api/docutracker/hr-workflow-mirrors
 * Read-only DTR reviewer configuration shown alongside DocuTracker workflows.
 * These rows never participate in the DocuTracker routing engine.
 */
router.get('/hr-workflow-mirrors', protect, requireAdmin, async (req, res) => {
  try {
    const payload = await listHrWorkflowMirrors(pool, {
      effectiveDate: req.query?.effective_date,
    });
    return res.json(payload);
  } catch (error) {
    const status = Number(error?.statusCode) || 500;
    console.error('[docutracker GET /hr-workflow-mirrors]', error);
    return res.status(status).json({
      error:
        status === 400
          ? error.message
          : 'Failed to load mirrored HR workflows',
    });
  }
});

/**
 * POST /api/docutracker/routing-configs
 * Admin-only.
 * Body: { document_type, steps, review_deadline_hours? }
 */
router.post('/routing-configs', protect, requireAdmin, async (req, res) => {
  try {
    const { document_type, steps, review_deadline_hours } = req.body || {};
    if (!document_type || !Array.isArray(steps)) {
      return res.status(400).json({ error: 'document_type and steps[] are required' });
    }
    // Validate step structure before saving (basic guards).
    for (let idx = 0; idx < steps.length; idx += 1) {
      const rawStep = steps[idx] || {};
      const order = Number(rawStep.step_order ?? rawStep.stepOrder ?? idx + 1);
      const sigErr = validateStepSignaturePolicyInput(rawStep, order);
      if (sigErr) {
        return res.status(400).json({ error: sigErr });
      }
    }
    const normalizedSteps = steps
      .map((s) => {
        const sigPolicy = normalizeStepSignaturePolicy(s);
        return {
          step_order: Number(s.step_order ?? s.stepOrder ?? 0),
          assignee_type: String(s.assignee_type ?? s.assigneeType ?? '').trim().toLowerCase(),
          assignee_source: String(
            s.assignee_source ?? s.assigneeSource ?? 'specific_users'
          ).trim().toLowerCase(),
          role_id: s.role_id ?? s.roleId ?? null,
          department_id: s.department_id ?? s.departmentId ?? null,
          user_ids: (Array.isArray(s.user_ids)
            ? s.user_ids
            : Array.isArray(s.userIds)
              ? s.userIds
              : null
          )?.map((id) => String(id).trim()).filter(Boolean) ?? null,
          label: s.label ?? null,
          enabled: s.enabled !== false,
          deadline_hours:
            s.deadline_hours != null
              ? Number(s.deadline_hours)
              : s.deadlineHours != null
                ? Number(s.deadlineHours)
                : null,
          requires_signature: sigPolicy.requires_signature,
          signature_policy: sigPolicy.signature_policy,
          signature_evidence_policy: sigPolicy.signature_evidence_policy,
          requires_physical_receipt:
            s.requires_physical_receipt === true || s.requiresPhysicalReceipt === true,
          allowed_actions: Array.isArray(s.allowed_actions)
            ? s.allowed_actions.map((action) => String(action).trim().toLowerCase())
            : Array.isArray(s.allowedActions)
              ? s.allowedActions.map((action) => String(action).trim().toLowerCase())
              : null,
        };
      })
      .filter((s) => Number.isFinite(s.step_order) && s.step_order > 0)
      .sort((a, b) => a.step_order - b.step_order);

    if (normalizedSteps.length === 0) {
      return res.status(400).json({ error: 'Workflow must have at least 1 step.' });
    }
    if (normalizedSteps[0].step_order !== 1) {
      return res.status(400).json({ error: 'Workflow must start at step 1.' });
    }
    for (let i = 1; i < normalizedSteps.length; i += 1) {
      if (normalizedSteps[i].step_order !== normalizedSteps[i - 1].step_order + 1) {
        return res.status(400).json({ error: 'Step numbers must be contiguous (no gaps).' });
      }
    }
    // Validate enabled + assignee config for enabled steps.
    if (!normalizedSteps.some((s) => s.enabled)) {
      return res.status(400).json({ error: 'At least one step must be enabled.' });
    }
    for (const s of normalizedSteps) {
      if (!s.enabled) continue;
      if (![
        'specific_users',
        'department_reviewers',
        'submitter_department_reviewers',
        'final_hr_reviewers',
        'active_mayor',
      ].includes(s.assignee_source)) {
        return res.status(400).json({ error: `Invalid assignee_source for step ${s.step_order}.` });
      }
      if (!['user', 'role', 'department', 'office'].includes(s.assignee_type)) {
        return res.status(400).json({ error: `Invalid assignee_type for step ${s.step_order}.` });
      }
      // Selected-person workflow enforcement: enabled steps must be explicit user assignments.
      if (s.assignee_type !== 'user') {
        return res.status(400).json({
          error: `Step ${s.step_order} must route to specific user(s) (assignee_type='user') for workflow actions.`,
        });
      }
      if (s.assignee_source === 'department_reviewers' && !s.department_id) {
        return res.status(400).json({
          error: `Department reviewer step ${s.step_order} must include department_id.`,
        });
      }
      if (s.assignee_source === 'submitter_department_reviewers') {
        s.department_id = null;
        s.user_ids = [];
      }
      if (s.deadline_hours != null && (!Number.isFinite(s.deadline_hours) || s.deadline_hours <= 0)) {
        return res.status(400).json({ error: `Invalid deadline_hours for step ${s.step_order}.` });
      }
      const allowedActionSet = new Set(['approve', 'forward', 'return', 'reject']);
      if (s.allowed_actions != null) {
        const deduped = Array.from(new Set(s.allowed_actions.filter(Boolean)));
        if (!deduped.length || deduped.some((action) => !allowedActionSet.has(action))) {
          return res.status(400).json({
            error: `Step ${s.step_order} must include one or more valid allowed actions.`,
          });
        }
        s.allowed_actions = deduped;
      }
      if (s.assignee_type === 'user' && s.assignee_source === 'specific_users') {
        const ids = Array.isArray(s.user_ids) ? s.user_ids.filter(Boolean) : [];
        if (ids.length === 0) {
          return res.status(400).json({ error: `User step ${s.step_order} must include user_ids.` });
        }
        if (new Set(ids).size !== ids.length) {
          return res.status(400).json({
            error: `Step ${s.step_order} cannot use the same user as both primary and backup assignee.`,
          });
        }
      }
      if (s.assignee_type === 'role' && !s.role_id) {
        return res.status(400).json({ error: `Role step ${s.step_order} must include role_id.` });
      }
      if (s.assignee_type === 'department' && !s.department_id) {
        return res.status(400).json({ error: `Department step ${s.step_order} must include department_id.` });
      }
      const physicalIssue = physicalCustody.physicalReceiptConfigurationError(s);
      if (physicalIssue) {
        return res.status(400).json({ error: physicalIssue });
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('document-workflow:' || $1::text))",[document_type]);
      const shared=(await client.query('SELECT workflow_id FROM approval_workflow_document_types WHERE document_type=$1',[document_type])).rows[0];
      if(shared) {
        await client.query('ROLLBACK');
        return res.status(409).json({error:'This document type uses a shared approval workflow. Edit it in Shared approval workflows so Leave, Locator and DocuTracker keep the same configuration.'});
      }

      // If a "user" step provides a department_id, enforce that the PRIMARY user
      // currently belongs to that department (active assignment).
      // Backup users are admin-curated selections and bypass the department constraint.
      for (const s of normalizedSteps) {
        if (!s.enabled) continue;
        if (s.assignee_source === 'department_reviewers') continue;
        if (s.assignee_source === 'submitter_department_reviewers') continue;
        const ids = Array.isArray(s.user_ids) ? s.user_ids.filter(Boolean) : [];
        if (!ids.length) continue;

        // Inactive users cannot be assigned (check ALL users: primary + backups).
        const activeRes = await client.query(
          `SELECT id::text AS id
           FROM users
           WHERE id = ANY($1::uuid[])
             AND (is_active IS NULL OR is_active = true)`,
          [ids]
        );
        const active = new Set((activeRes.rows || []).map((r) => r.id));
        const inactive = ids.filter((id) => !active.has(String(id)));
        if (inactive.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: `Step ${s.step_order} contains inactive users.`,
            inactive_user_ids: inactive,
          });
        }

        // Department membership: only validate the PRIMARY user (first in list).
        if (s.assignee_type !== 'user') continue;
        const deptId = s.department_id;
        if (!deptId) continue;
        const primaryId = ids[0]; // Only the primary user is department-scoped.
        const r = await client.query(
          `SELECT u.id::text AS id
           FROM users u
           JOIN assignments a
             ON a.employee_id = u.id
           WHERE a.department_id = $1::uuid
             AND u.id = $2::uuid
             AND (a.is_active IS NULL OR a.is_active = true)
             AND a.effective_from <= CURRENT_DATE
             AND (a.effective_to IS NULL OR a.effective_to >= CURRENT_DATE)
             AND (u.is_active IS NULL OR u.is_active = true)`,
          [deptId, primaryId]
        );
        if (r.rowCount === 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: `The primary user for step ${s.step_order} is not assigned to the selected department.`,
            invalid_user_ids: [primaryId],
            department_id: deptId,
          });
        }
      }

      const physicalReceiptError = await physicalCustody.assertPublishablePhysicalReceipt(
        client,
        normalizedSteps,
        document_type,
      );
      if (physicalReceiptError) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: physicalReceiptError });
      }
      await validateDocumentWorkflowFinalAuthority(client, document_type, normalizedSteps);

      const nextVersionRes = await client.query(
        `SELECT COALESCE(MAX(version), 0)::int + 1 AS next_version
         FROM docutracker_routing_config_versions
         WHERE document_type = $1`,
        [document_type]
      );
      const nextVersion = nextVersionRes.rows?.[0]?.next_version ?? 1;
      const prevVersion = nextVersion > 1 ? nextVersion - 1 : null;
      let prevVersionRow = null;
      if (prevVersion != null) {
        const prevRowRes = await client.query(
          `SELECT document_type, steps, review_deadline_hours, version
           FROM docutracker_routing_config_versions
           WHERE document_type = $1 AND version = $2
           LIMIT 1`,
          [document_type, prevVersion]
        );
        prevVersionRow = prevRowRes.rows?.[0] || null;
      }

      /** Preserve per-user allowed_actions from the previous workflow version. */
      const preservedActionsByStepUser = new Map();
      if (prevVersion != null) {
        const prevAssigneesRes = await client.query(
          `SELECT ws.step_order,
                  wsa.user_id::text AS user_id,
                  wsa.allowed_actions
           FROM docutracker_workflow_step_assignees wsa
           JOIN docutracker_workflow_steps ws ON ws.id = wsa.step_id
           WHERE ws.document_type = $1
             AND ws.workflow_version = $2`,
          [document_type, prevVersion]
        );
        for (const row of prevAssigneesRes.rows || []) {
          const key = `${row.step_order}:${row.user_id}`;
          if (Array.isArray(row.allowed_actions) && row.allowed_actions.length) {
            preservedActionsByStepUser.set(key, row.allowed_actions);
          }
        }
      }

      const { snapshotFromTypeDefault } = require('../services/docutrackerPrintSnapshot');
      const printedForm = await snapshotFromTypeDefault(client, document_type, { strict: true });
      // Store the form assignment in the immutable workflow version's existing
      // step JSON, without changing routing semantics or the shared schema.
      const versionSteps = normalizedSteps.map((step, index) =>
        index === 0 ? { ...step, print_form_snapshot: printedForm } : step
      );
      const vRes = await client.query(
        `INSERT INTO docutracker_routing_config_versions
         (document_type, version, steps, review_deadline_hours, created_by)
         VALUES ($1, $2, $3::jsonb, COALESCE($4, 1), $5)
         RETURNING document_type, steps, review_deadline_hours, version`,
        [
          document_type,
          nextVersion,
          JSON.stringify(versionSteps),
          review_deadline_hours ?? null,
          req.user?.id ?? null,
        ]
      );

      await upsertLatestRoutingConfigCache(client, {
        documentType: document_type,
        stepsJson: JSON.stringify(normalizedSteps),
        reviewDeadlineHours: review_deadline_hours ?? null,
      });

      // Write normalized workflow steps + assignees for this new version.
      // This makes step-level "selected persons per department" the durable source of truth.
      // Safe to rerun: we clear previous rows for (document_type, version) then reinsert.
      await client.query(
        `DELETE FROM docutracker_workflow_steps
         WHERE document_type = $1
           AND workflow_version = $2`,
        [document_type, nextVersion]
      );

      const hasStepPolicyColsRes = await client.query(
        `SELECT COUNT(*)::int AS cnt
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'docutracker_workflow_steps'
           AND column_name IN ('signature_policy', 'signature_evidence_policy')`
      );
      const hasStepPolicyCols = (hasStepPolicyColsRes.rows?.[0]?.cnt || 0) === 2;

      const stepIdByOrder = new Map();
      for (const s of normalizedSteps) {
        const ins = hasStepPolicyCols
          ? await client.query(
              `INSERT INTO docutracker_workflow_steps
               (document_type, workflow_version, step_order, department_id,
                assignee_source, label, enabled, signature_policy, signature_evidence_policy)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               RETURNING id`,
              [
                document_type,
                nextVersion,
                s.step_order,
                s.department_id || null,
                s.assignee_source,
                s.label || null,
                s.enabled !== false,
                s.signature_policy,
                s.signature_evidence_policy,
              ]
            )
          : await client.query(
              `INSERT INTO docutracker_workflow_steps
               (document_type, workflow_version, step_order, department_id,
                assignee_source, label, enabled)
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               RETURNING id`,
              [
                document_type,
                nextVersion,
                s.step_order,
                s.department_id || null, // null is fine; no ::uuid cast needed for null
                s.assignee_source,
                s.label || null,
                s.enabled !== false,
              ]
            );
        stepIdByOrder.set(s.step_order, ins.rows?.[0]?.id);
      }

      for (const s of normalizedSteps) {
        if (s.assignee_source === 'department_reviewers') continue;
        if (s.assignee_source === 'submitter_department_reviewers') continue;
        if (s.assignee_type !== 'user') continue;
        const stepId = stepIdByOrder.get(s.step_order);
        if (!stepId) continue;
        const ids = Array.isArray(s.user_ids) ? s.user_ids.map(String).map((x) => x.trim()).filter(Boolean) : [];
        if (!ids.length) continue;

        for (let i = 0; i < ids.length; i += 1) {
          const uid = ids[i];
          const isPrimary = i === 0;
          const backupRank = isPrimary ? null : i; // 1..N for backups
          const preserveKey = `${s.step_order}:${uid}`;
          const preserved = preservedActionsByStepUser.get(preserveKey);
          const allowedActions =
            Array.isArray(s.allowed_actions) && s.allowed_actions.length
              ? s.allowed_actions
              : Array.isArray(preserved) && preserved.length
                ? preserved
                : ['approve', 'forward', 'return', 'reject'];
          await client.query(
            `INSERT INTO docutracker_workflow_step_assignees
             (step_id, user_id, is_primary, backup_rank, is_enabled, allowed_actions)
             VALUES ($1, $2::uuid, $3, $4, true, $5::text[])`,
            [stepId, uid, isPrimary, backupRank, allowedActions]
          );
        }
      }

      await writeGovernanceAudit(client, {
        actorId: req.user.id,
        eventType: 'workflow_published',
        entityType: 'workflow_version',
        entityId: `${document_type}:${nextVersion}`,
        documentType: document_type,
        workflowVersion: nextVersion,
        beforeState: prevVersionRow,
        afterState: vRes.rows[0],
      });
      await client.query('COMMIT');
      res.status(201).json(vRes.rows[0]);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[docutracker POST /routing-configs] error:', err?.message || err);
    console.error('[docutracker POST /routing-configs] stack:', err?.stack);
    res.status(err.statusCode || 500).json({ error: err?.message || 'Failed to save routing config' });
  }
});

/**
 * GET /api/docutracker/workflow-steps
 * Admin-only.
 *
 * Query:
 * - document_type (required)
 * - workflow_version (required)
 *
 * Returns steps + assignees from normalized tables.
 */
router.get('/workflow-steps', protect, requireAdmin, async (req, res) => {
  try {
    const document_type = String(req.query.document_type || '').trim();
    const workflow_version = Number(req.query.workflow_version);
    if (!document_type || !Number.isFinite(workflow_version) || workflow_version < 1) {
      return res.status(400).json({ error: 'document_type and workflow_version are required' });
    }

    const r = await pool.query(
      `SELECT
         s.id AS step_id,
         s.document_type,
         s.workflow_version,
         s.step_order,
         s.department_id,
         s.assignee_source,
         s.label,
         s.enabled,
         COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'id', a.id,
               'user_id', a.user_id,
               'full_name', u.full_name,
               'department_name', cur.current_department_name,
               'is_primary', a.is_primary,
               'backup_rank', a.backup_rank,
               'is_enabled', a.is_enabled,
               'allowed_actions', a.allowed_actions
             )
             ORDER BY a.is_primary DESC, a.backup_rank ASC NULLS LAST, u.full_name NULLS LAST
           ) FILTER (WHERE a.id IS NOT NULL),
           '[]'::jsonb
         ) AS assignees
       FROM docutracker_workflow_steps s
       LEFT JOIN docutracker_workflow_step_assignees a
         ON a.step_id = s.id
       LEFT JOIN users u
         ON u.id = a.user_id
       LEFT JOIN LATERAL (
         SELECT d.name AS current_department_name
         FROM assignments asn
         LEFT JOIN departments d ON d.id = asn.department_id
         WHERE asn.employee_id = u.id
           AND (asn.is_active IS NULL OR asn.is_active = true)
           AND asn.effective_from <= CURRENT_DATE
           AND (asn.effective_to IS NULL OR asn.effective_to >= CURRENT_DATE)
         ORDER BY asn.effective_from DESC
         LIMIT 1
       ) cur ON true
       WHERE s.document_type = $1
         AND s.workflow_version = $2
       GROUP BY s.id
       ORDER BY s.step_order ASC`,
      [document_type, workflow_version]
    );

    return res.json(r.rows);
  } catch (err) {
    console.error('[docutracker GET /workflow-steps]', err);
    return res.status(500).json({ error: 'Failed to fetch workflow steps' });
  }
});

/**
 * GET /api/docutracker/workflow-steps/:stepId/oic-status
 * Read-only summary of step-scoped OIC designation status for the Workflow Editor.
 */
router.get('/workflow-steps/:stepId/oic-status', protect, async (req, res) => {
  try {
    const status = await oicDesignations.getWorkflowStepOicStatusSummary(
      pool,
      req.user,
      req.params.stepId
    );
    return res.json(status);
  } catch (err) {
    console.error('[docutracker GET /workflow-steps/:stepId/oic-status]', err);
    const mapped = mapWorkflowServiceError(err);
    return res.status(err.status || mapped.status).json({ error: mapped.error });
  }
});

/**
 * PUT /api/docutracker/workflow-steps/:stepId/assignees
 * Admin-only.
 *
 * Body:
 * {
 *   assignees: [
 *     {
 *       user_id: uuid,
 *       is_primary: boolean,
 *       backup_rank: int|null,
 *       is_enabled: boolean,
 *       allowed_actions: string[]
 *     }
 *   ]
 * }
 *
 * Replaces the assignee set for the step. An empty list leaves the step
 * unassigned; workflow execution remains blocked until an assignee is added.
 */
router.put('/workflow-steps/:stepId/assignees', protect, requireAdmin, async (req, res) => {
  const stepId = String(req.params.stepId || '').trim();
  try {
    if (!stepId) return res.status(400).json({ error: 'stepId is required' });
    const body = req.body || {};
    const input = Array.isArray(body.assignees) ? body.assignees : null;
    if (!input) return res.status(400).json({ error: 'assignees[] is required' });

    const allowedActionSet = new Set(['approve', 'forward', 'reject', 'return']);
    const normalized = input
      .map((a) => ({
        user_id: a.user_id ?? a.userId ?? null,
        is_primary: a.is_primary === true || a.isPrimary === true,
        backup_rank:
          a.backup_rank != null
            ? Number(a.backup_rank)
            : a.backupRank != null
              ? Number(a.backupRank)
              : null,
        is_enabled: a.is_enabled !== false && a.isEnabled !== false,
        allowed_actions: Array.isArray(a.allowed_actions)
          ? a.allowed_actions
          : Array.isArray(a.allowedActions)
            ? a.allowedActions
            : [],
      }))
      .filter((a) => typeof a.user_id === 'string' && a.user_id.trim().length > 0);

    // Basic validation: assigned steps have one primary; ranks are unique;
    // actions are whitelisted. An empty list intentionally leaves the step unassigned.
    const primaries = normalized.filter((a) => a.is_primary);
    if (normalized.length > 0 && primaries.length !== 1) {
      return res.status(400).json({ error: 'Each step must have exactly one primary assignee.' });
    }
    const seenRanks = new Set();
    const seenUsers = new Set();
    for (const a of normalized) {
      const uid = String(a.user_id).trim();
      if (seenUsers.has(uid)) {
        return res.status(400).json({ error: 'Duplicate user_id in assignees.' });
      }
      seenUsers.add(uid);
      if (a.is_primary && a.backup_rank != null) {
        return res.status(400).json({ error: 'Primary assignee must not have backup_rank.' });
      }
      if (!a.is_primary) {
        if (!Number.isFinite(a.backup_rank) || a.backup_rank <= 0) {
          return res.status(400).json({ error: 'Backup assignees require backup_rank >= 1.' });
        }
        if (seenRanks.has(a.backup_rank)) {
          return res.status(400).json({ error: 'Duplicate backup_rank in assignees.' });
        }
        seenRanks.add(a.backup_rank);
      }
      const deduped = Array.from(new Set(a.allowed_actions.map((x) => String(x).trim()).filter(Boolean)));
      for (const act of deduped) {
        if (!allowedActionSet.has(act)) {
          return res.status(400).json({ error: `Invalid allowed action '${act}'.` });
        }
      }
      a.allowed_actions = deduped;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const stepExists = await client.query(
        `SELECT id, department_id, assignee_source, document_type, workflow_version, step_order, step_label,
            EXISTS(SELECT 1 FROM docutracker_routing_config_versions v
              WHERE v.document_type=s.document_type AND v.version=s.workflow_version
                AND v.shared_workflow_id IS NOT NULL) AS shared_version
         FROM docutracker_workflow_steps s
         WHERE s.id = $1::uuid
         LIMIT 1`,
        [stepId]
      );
      if (!stepExists.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Workflow step not found' });
      }
      if(stepExists.rows[0]?.shared_version) {
        await client.query('ROLLBACK');
        return res.status(409).json({error:'Publish changes through Shared approval workflows. A shared workflow version cannot be edited in place.'});
      }
      if (
        stepExists.rows[0]?.assignee_source === 'department_reviewers' ||
        stepExists.rows[0]?.assignee_source === 'submitter_department_reviewers' ||
        ['final_hr_reviewers','active_mayor'].includes(stepExists.rows[0]?.assignee_source)
      ) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error:
            stepExists.rows[0]?.assignee_source === 'submitter_department_reviewers'
              ? 'This step uses the submitter department head. Assignees are resolved at routing time.'
              : 'This step uses automatic department reviewers. Manage them from Department Management.',
        });
      }
      const deptId = stepExists.rows[0]?.department_id || null;

      // Ensure assigned users are active.
      const ids = normalized.map((a) => String(a.user_id).trim());
      const activeRes = await client.query(
        `SELECT id::text AS id
         FROM users
         WHERE id = ANY($1::uuid[])
           AND (is_active IS NULL OR is_active = true)`,
        [ids]
      );
      const active = new Set((activeRes.rows || []).map((r) => r.id));
      const inactive = ids.filter((id) => !active.has(String(id)));
      if (inactive.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: 'Inactive users cannot be assigned.',
          inactive_user_ids: inactive,
        });
      }

      // If the step is department-scoped, ensure every assigned user currently belongs to that department.
      if (deptId) {
        const deptRes = await client.query(
          `SELECT u.id::text AS id
           FROM users u
           JOIN assignments a
             ON a.employee_id = u.id
           WHERE a.department_id = $1::uuid
             AND u.id = ANY($2::uuid[])
             AND (a.is_active IS NULL OR a.is_active = true)
             AND a.effective_from <= CURRENT_DATE
             AND (a.effective_to IS NULL OR a.effective_to >= CURRENT_DATE)
             AND (u.is_active IS NULL OR u.is_active = true)`,
          [deptId, ids]
        );
        const allowed = new Set((deptRes.rows || []).map((x) => x.id));
        const invalid = ids.filter((id) => !allowed.has(String(id)));
        if (invalid.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: 'Assigned users must belong to the step department.',
            invalid_user_ids: invalid,
            department_id: deptId,
          });
        }
      }

      const prevAssigneesRes = await client.query(
        `SELECT user_id::text AS user_id, is_primary, backup_rank, is_enabled, allowed_actions
         FROM docutracker_workflow_step_assignees
         WHERE step_id = $1::uuid
         ORDER BY is_primary DESC, backup_rank ASC NULLS LAST`,
        [stepId]
      );
      const prevAssignees = prevAssigneesRes.rows || [];

      await client.query(
        `DELETE FROM docutracker_workflow_step_assignees WHERE step_id = $1::uuid`,
        [stepId]
      );

      for (const a of normalized) {
        await client.query(
          `INSERT INTO docutracker_workflow_step_assignees
             (step_id, user_id, is_primary, backup_rank, is_enabled, allowed_actions)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::text[])`,
          [stepId, a.user_id, a.is_primary, a.backup_rank, a.is_enabled, a.allowed_actions]
        );
      }

      const stepMeta = stepExists.rows[0] || {};
      let impactedOicIds = [];
      try {
        if (await oicDesignations.hasOicStepScopeSchema(client)) {
          const impRes = await client.query(
            `SELECT DISTINCT d.id::text AS id
             FROM docutracker_oic_designations d
             JOIN docutracker_oic_designation_scopes s ON s.designation_id = d.id
             WHERE s.workflow_step_id = $1::uuid
               AND d.status IN ('approved', 'pending_verification')
               AND d.revoked_at IS NULL`,
            [stepId]
          );
          impactedOicIds = (impRes.rows || []).map((r) => r.id).filter(Boolean);
        }
      } catch (_) {
        impactedOicIds = [];
      }
      await writeGovernanceAudit(client, {
        actorId: req.user.id,
        eventType: 'step_assignees_updated',
        entityType: 'workflow_step',
        entityId: stepId,
        documentType: stepMeta.document_type || null,
        workflowVersion: stepMeta.workflow_version ?? null,
        beforeState: {
          step_order: stepMeta.step_order ?? null,
          step_label: stepMeta.step_label || null,
          assignees: prevAssignees,
        },
        afterState: {
          step_order: stepMeta.step_order ?? null,
          step_label: stepMeta.step_label || null,
          assignees: normalized,
          ...(impactedOicIds.length
            ? {
                oic_impact: {
                  referenced_designation_ids: impactedOicIds,
                  note: 'Active or pending step-scoped OIC designations reference this step; authorization checks require exact primary and backup assignee matching.',
                },
              }
            : {}),
        },
      });
      await client.query('COMMIT');
      return res.json({ ok: true, step_id: stepId, updated: normalized.length });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[docutracker PUT /workflow-steps/:stepId/assignees]', err);
    return res.status(500).json({ error: 'Failed to update step assignees' });
  }
});

/**
 * GET /api/docutracker/permissions
 * Admin-only.
 *
 * Query:
 * - document_type (required)
 * - action (optional, default: 'view')
 * - search (optional, matches employee name or email)
 *
 * Returns a list of employees, each with a boolean "granted" for the given
 * document_type + action, so the frontend can render checkboxes.
 */
router.get('/permissions', protect, requireAdmin, async (req, res) => {
  try {
    const { document_type, action = 'view', search } = req.query;
    const normalizedAction = normalizeGeneralPermissionAction(action);
    const actionVariants = generalPermissionActionVariants(normalizedAction);
    if (!document_type) {
      return res.status(400).json({ error: 'document_type is required' });
    }
    if (!GENERAL_PERMISSION_ACTIONS.has(String(normalizedAction))) {
      return res.status(400).json({
        error: `Invalid action '${action}'. Role-based permissions only support: ${Array.from(
          GENERAL_PERMISSION_ACTIONS
        ).join(', ')}`,
      });
    }
    const validatedDocumentType = await validateDocumentType(pool, document_type);
    const normalizedSearch = String(search || '').trim();
    if (normalizedSearch.length > 100) {
      return res.status(400).json({ error: 'Search text is too long.' });
    }

    const params = [validatedDocumentType, actionVariants, normalizedAction];
    const where = [];
    let i = 4;

    // only active employees by default
    where.push('(u.is_active IS NULL OR u.is_active = true)');

    if (normalizedSearch) {
      where.push(`(u.full_name ILIKE $${i} OR u.email ILIKE $${i})`);
      params.push(`%${normalizedSearch}%`);
      i += 1;
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const result = await pool.query(
      `SELECT
         u.id AS user_id,
         u.full_name,
         u.email,
         u.role,
         COALESCE(u.is_active, true) AS is_active,
         p.id AS permission_id,
        p.action AS permission_action,
         COALESCE(p.granted, false) AS granted
       FROM users u
       LEFT JOIN LATERAL (
         SELECT pp.id, pp.action, pp.granted
         FROM docutracker_permissions pp
         WHERE pp.user_id = u.id
           AND pp.document_type = $1
           AND pp.action = ANY($2::text[])
         ORDER BY
           CASE WHEN pp.action = $3 THEN 0 ELSE 1 END,
           pp.updated_at DESC NULLS LAST,
           pp.created_at DESC NULLS LAST
         LIMIT 1
       ) p ON true
       ${whereSql}
       ORDER BY u.full_name`,
      params
    );

    res.json(
      result.rows.map((r) => ({
        user_id: r.user_id,
        full_name: r.full_name ?? 'Unknown',
        email: r.email,
        role: r.role ?? 'employee',
        is_active: r.is_active,
        permission_id: r.permission_id,
        permission_action: r.permission_action,
        granted: r.granted,
      }))
    );
  } catch (err) {
    console.error('[docutracker GET /permissions]', err);
    return permissionAdminErrorResponse(res, err, 'Failed to fetch permissions');
  }
});

/**
 * POST /api/docutracker/permissions
 * Admin-only.
 *
 * Body:
 * {
 *   user_id,
 *   document_type,
 *   action,        // e.g. 'view', 'approve', 'edit'
 *   granted        // boolean
 * }
 *
 * This is designed for checkbox-style toggling in the UI.
 */
router.post('/permissions', protect, requireAdmin, async (req, res) => {
  try {
    const row = await saveSinglePermission(pool, {
      actorId: req.user.id,
      body: req.body || {},
    });
    return res.status(201).json({
      id: row.id,
      user_id: row.user_id,
      role_id: row.role_id,
      document_type: row.document_type,
      action: row.action,
      granted: row.granted,
      updated_at: row.updated_at,
    });
  } catch (err) {
    console.error('[docutracker POST /permissions]', err);
    return permissionAdminErrorResponse(res, err, 'Failed to update permission');
  }
});

/**
 * DELETE /api/docutracker/permissions
 * Admin-only.
 *
 * Body:
 * {
 *   user_id?: uuid,
 *   role_id?: text,
 *   document_type: text,   // '*' or specific
 *   action?: text          // optional: delete only one action
 * }
 *
 * Deletes explicit permission rows so the system falls back to defaults.
 */
router.delete('/permissions', protect, requireAdmin, async (req, res) => {
  try {
    const result = await resetPermissionRules(pool, {
      actorId: req.user.id,
      body: req.body || {},
    });
    return res.json(result);
  } catch (err) {
    console.error('[docutracker DELETE /permissions]', err);
    return permissionAdminErrorResponse(res, err, 'Failed to reset permissions');
  }
});

function mapWorkflowServiceError(err) {
  if (err?.statusCode === 428) return { status:428,error:err.message };
  const code = err?.code;
  if (code === 'FORBIDDEN') return { status: 403, error: err.message || 'Forbidden' };
  if (code === 'NOT_FOUND') return { status: 404, error: err.message || 'Not found' };
  if (code === 'CONFLICT') return { status: 409, error: err.message || 'Conflict' };
  if (code === 'UNAVAILABLE') {
    return { status: 503, error: err.message || 'Service unavailable' };
  }
  if (code === 'VALIDATION') {
    return { status: 400, error: err.message || 'Request could not be completed.' };
  }
  return { status: 500, error: err?.message || 'Internal server error' };
}

/**
 * POST /api/docutracker/documents/:id/transition
 *
 * Body:
 * {
 *   action: 'submit' | 'forward' | 'approve' | 'reject' | 'return',
 *   remarks?: string,
 *   target_holder_id?: uuid,
 *   idempotency_key?: string,
 *   signature?: {
 *     field_id?: uuid,
 *     page_number?: number,
 *     position_x?: number,
 *     position_y?: number,
 *     width?: number,
 *     height?: number,
 *     label?: string,
 *     signature_asset_id?: uuid,
 *     image_base64?: string,
 *     mime_type?: string,
 *     source_type?: string,
 *     is_saved?: boolean
 *   }
 * }
 *
 * A signature-required approve or forward saves that signature in this same
 * transaction. The signature is kept only when the workflow step also moves.
 * Repeating idempotency_key returns the stored result and does not sign again.
 *
 * Runs the workflow transition transactionally:
 * - updates docutracker_documents
 * - creates/updates docutracker_routing_records
 * - inserts docutracker_document_history
 * - inserts docutracker_notifications (with event_key + dedupe)
 * - stores docutracker_transition_requests when idempotency_key is supplied
 */
router.post('/documents/:id/transition', protect, async (req, res) => {
  const { id } = req.params;
  const b = req.body || {};
  try {
    if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
    if (!isUuid(id)) return res.status(404).json({ error: 'Document not found' });
    const action = String(b.action || '').trim();
    if (!action) return res.status(400).json({ error: 'action is required' });

    const updated = await transitionDocument(pool, req.user, id, action, {
      remarks: b.remarks,
      target_holder_id: b.target_holder_id,
      current_holder_id: b.current_holder_id,
      idempotency_key: b.idempotency_key,
      signature: b.signature,
      expected_workflow_state: b.expected_workflow_state,
    });
    return res.json(updated);
  } catch (err) {
    console.error('[docutracker POST /documents/:id/transition]', err);
    const mapped = mapWorkflowServiceError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

/**
 * GET /api/docutracker/documents/:id/release-options
 * Release state for the viewer, plus active departments when they may release.
 */
router.get('/documents/:id/release-options', protect, async (req, res) => {
  const { id } = req.params;
  try {
    if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
    if (!isUuid(id)) return res.status(404).json({ error: 'Document not found' });
    return res.json(await getReleaseOptions(pool, req.user, id));
  } catch (err) {
    console.error('[docutracker GET /documents/:id/release-options]', err);
    const mapped = mapWorkflowServiceError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

/**
 * POST /api/docutracker/documents/:id/release
 *
 * Body: { department_id: uuid, remarks?: string, idempotency_key?: string }
 *
 * Releases an approved, release-required document to one department. Repeating
 * the same release returns `already_released: true`; a different department
 * is rejected with 409.
 */
router.post('/documents/:id/release', protect, async (req, res) => {
  const { id } = req.params;
  const b = req.body || {};
  try {
    if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
    if (!isUuid(id)) return res.status(404).json({ error: 'Document not found' });
    const result = await releaseDocument(pool, req.user, id, {
      department_id: b.department_id,
      remarks: b.remarks,
      idempotency_key: b.idempotency_key,
    });
    return res.json(result);
  } catch (err) {
    console.error('[docutracker POST /documents/:id/release]', err);
    const mapped = mapWorkflowServiceError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

/**
 * GET /api/docutracker/release-policies (admin)
 */
router.get('/release-policies', protect, requireAdmin, async (_req, res) => {
  try {
    return res.json({ policies: await listReleasePolicies(pool) });
  } catch (err) {
    console.error('[docutracker GET /release-policies]', err);
    return res.status(500).json({ error: 'Failed to load release policies' });
  }
});

/**
 * PUT /api/docutracker/release-policies/:documentType (admin)
 * Body: { requires_release: boolean }
 */
router.put('/release-policies/:documentType', protect, requireAdmin, async (req, res) => {
  try {
    const policy = await setReleasePolicy(
      pool,
      req.user,
      req.params.documentType,
      req.body?.requires_release,
      { writeAudit: writeGovernanceAudit }
    );
    return res.json(policy);
  } catch (err) {
    console.error('[docutracker PUT /release-policies/:documentType]', err);
    const mapped = mapWorkflowServiceError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

/**
 * POST /api/docutracker/documents/:id/remark
 *
 * Body:
 * { remarks: string }
 *
 * Inserts an audit trail "remark" entry in a DB transaction.
 */
router.post('/documents/:id/remark', protect, async (req, res) => {
  const { id } = req.params;
  const b = req.body || {};
  try {
    if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
    if (!isUuid(id)) return res.status(404).json({ error: 'Document not found' });
    const ok = await addDocumentRemark(pool, req.user, id, { remarks: b.remarks });
    return res.status(201).json({ ok: !!ok });
  } catch (err) {
    console.error('[docutracker POST /documents/:id/remark]', err);
    const mapped = mapWorkflowServiceError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

/**
 * GET /api/docutracker/documents/:id/signature-status
 * Read-only current-step dynamic signature policy, custody readiness, and
 * recorded physical signatures.
 */
router.get('/documents/:id/signature-status', protect, async (req, res) => {
  try {
    const { id } = req.params;
    if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
    const status = await getDocumentSignatureStatus(pool, req.user, id, {
      receiptContinuation: req.query?.receipt_continuation === 'true',
    });
    res.set('Cache-Control', 'no-store');
    return res.json(status);
  } catch (err) {
    const mapped = mapWorkflowServiceError(err);
    if (err?.status || err?.code === 'NOT_FOUND' || err?.code === 'FORBIDDEN' || err?.code === 'VALIDATION') {
      return res.status(err.status || mapped.status).json({ error: mapped.error });
    }
    console.error('[docutracker GET /documents/:id/signature-status]', err);
    return res.status(500).json({ error: 'Failed to load document signature status' });
  }
});

/**
 * POST /api/docutracker/documents/:id/physical-signatures
 * Records a physical signing attestation (optional/required multipart evidence
 * or JSON) and optionally executes Sign & Approve or Sign & Forward atomically.
 */
router.post(
  '/documents/:id/physical-signatures',
  protect,
  optionalRegistrationUploadMw,
  async (req, res) => {
    const { id } = req.params;
    const file = req.file;
    let keepFile = false;
    try {
      if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
      const result = await recordPhysicalSignature(
        pool,
        req.user,
        id,
        req.body || {},
        file ? {
          relPath: file.relPath,
          absPath: file.path,
          fileName: file.originalname,
          mimeType: file.mimetype,
          fileSize: file.size,
        } : null
      );
      keepFile = !result.already_recorded;
      return res.status(result.already_recorded ? 200 : 201).json(result);
    } catch (err) {
      const mapped = mapWorkflowServiceError(err);
      if (
        err?.status ||
        err?.statusCode === 428 ||
        err?.code === 'VALIDATION' ||
        err?.code === 'FORBIDDEN' ||
        err?.code === 'NOT_FOUND' ||
        err?.code === 'CONFLICT'
      ) {
        return res.status(err.status || mapped.status).json({ error: mapped.error });
      }
      console.error('[docutracker POST /documents/:id/physical-signatures]', err);
      return res.status(500).json({ error: 'Failed to record physical signature' });
    } finally {
      if (!keepFile && file) await cleanupAttachment(file);
    }
  }
);

/**
 * GET /api/docutracker/documents/:id/physical-signatures/:signatureId/evidence
 * Streams authorized physical signature supporting evidence.
 */
router.get(
  '/documents/:id/physical-signatures/:signatureId/evidence',
  protect,
  async (req, res) => {
    try {
      const { id, signatureId } = req.params;
      if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
      const evidence = await getPhysicalSignatureEvidence(pool, req.user, id, signatureId);
      const file = await readDocumentAttachment(evidence, id);
      if (!file) {
        return res.status(404).json({ error: 'Evidence file not found' });
      }
      return sendAttachmentBytes(req, res, file, evidence.file_name);
    } catch (err) {
      const mapped = mapWorkflowServiceError(err);
      if (err?.status || err?.code === 'NOT_FOUND' || err?.code === 'FORBIDDEN') {
        return res.status(err.status || mapped.status).json({ error: mapped.error });
      }
      console.error('[docutracker GET /physical-signatures/:signatureId/evidence]', err);
      return res.status(500).json({ error: 'Failed to load signing evidence' });
    }
  }
);

/**
 * POST /api/docutracker/documents/:id/attachment
 * multipart/form-data: file (PDF, JPG, JPEG, PNG; max 10MB)
 */
router.post('/documents/:id/attachment', protect, uploadDocutrackerAttachmentMw, async (req, res) => {
  const { id } = req.params;
  const file = req.file;
  let keepFile = false;
  try {
    if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
    if (!file) {
      return res.status(400).json({
        error: 'No file uploaded. Allowed: PDF, JPG, JPEG, PNG (max 10MB).',
      });
    }
    if (!isUuid(id)) return res.status(404).json({ error: 'Document not found' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await lockDocumentForAttachmentChange(client, id, req.user);
      const updated = await client.query(
        `UPDATE docutracker_documents
         SET file_path = $1, file_name = $2, updated_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [file.relPath, file.originalname, id]
      );
      await recordCurrentDocumentFile(client, {
        documentId: id,
        fileName: file.originalname,
        filePath: file.relPath,
        mimeType: file.mimetype,
        fileSize: file.size,
        checksum: file.checksum,
        uploadedBy: req.user.id,
      });
      await client.query('COMMIT');
      keepFile = true;
      return res.json(mapDocumentRow(updated.rows[0]));
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    const mapped = mapWorkflowServiceError(err);
    if (err?.code === 'FORBIDDEN' || err?.code === 'NOT_FOUND' || err?.code === 'VALIDATION') {
      return res.status(mapped.status).json({ error: mapped.error });
    }
    console.error('[docutracker POST /documents/:id/attachment]', err);
    res.status(500).json({ error: 'Failed to upload attachment' });
  } finally {
    if (!keepFile && file) await cleanupAttachment(file);
  }
});

async function cleanupAttachment(file) {
  try {
    await cleanupUnreferencedAttachment(pool, UPLOAD_DIR, file.relPath, file);
  } catch (error) {
    // If storage or the database cannot confirm cleanup is safe, keep the file.
    console.error('[docutracker attachment cleanup]', error.code || 'cleanup unavailable');
  }
}

/**
 * DELETE /api/docutracker/documents/:id
 * Removes an unsubmitted draft so it leaves the document list.
 */
router.delete('/documents/:id', protect, async (req, res) => {
  const { id } = req.params;
  try {
    if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
    if (!isUuid(id)) return res.status(404).json({ error: 'Document not found' });
    const file = await deleteOwnDraft(pool, req.user, id);
    if (file) await cleanupAttachment(file);
    return res.json({ deleted: true });
  } catch (err) {
    const mapped = mapWorkflowServiceError(err);
    if (
      err?.code === 'FORBIDDEN' ||
      err?.code === 'NOT_FOUND' ||
      err?.code === 'CONFLICT' ||
      err?.code === 'VALIDATION'
    ) {
      return res.status(mapped.status).json({ error: mapped.error });
    }
    console.error('[docutracker DELETE /documents/:id]', err);
    return res.status(500).json({ error: 'Failed to delete draft' });
  }
});

/**
 * DELETE /api/docutracker/documents/:id/attachment
 */
router.delete('/documents/:id/attachment', protect, async (req, res) => {
  const { id } = req.params;
  try {
    if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
    const docRow = await loadDocumentRowForAccess(id);
    if (!docRow) return res.status(404).json({ error: 'Document not found' });
    if (!(await assertDocumentReadable(req, id))) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (String(docRow.registration_mode || 'native').toLowerCase() === 'external') {
      return res.status(403).json({
        error: 'Registered existing documents preserve their original reference file and cannot remove it.',
      });
    }
    const lockMessage = nativeDocumentContentLockMessage(docRow);
    if (lockMessage || !(await canModifyDocumentAttachment(pool, docRow, req.user))) {
      return res.status(403).json({
        error: lockMessage || 'You do not have permission to remove the file.',
      });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await lockDocumentForAttachmentChange(client, id, req.user);
      await clearCurrentDocumentFiles(client, id);
      const updated = await client.query(
        `UPDATE docutracker_documents
         SET file_path = NULL, file_name = NULL, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [id]
      );
      await client.query('COMMIT');
      return res.json(mapDocumentRow(updated.rows[0]));
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    const mapped = mapWorkflowServiceError(err);
    if (err?.code === 'FORBIDDEN' || err?.code === 'NOT_FOUND' || err?.code === 'VALIDATION') {
      return res.status(mapped.status).json({ error: mapped.error });
    }
    console.error('[docutracker DELETE /documents/:id/attachment]', err);
    res.status(500).json({ error: 'Failed to remove attachment' });
  }
});

/**
 * GET /api/docutracker/documents/:id/attachment
 * Download and inline preview use the same document and file checks.
 */
router.get('/documents/:id/attachment', protect, async (req, res) => {
  const { id } = req.params;
  try {
    if (isSourceOnlyDocumentId(id)) return sourceOnlyDocumentResponse(res);
    const docRow = await loadDocumentRowForAccess(id);
    if (!docRow) return res.status(404).json({ error: 'Document not found' });
    if (!(await canUserPerformDocumentAction(pool, { user: req.user, document: docRow, action: 'download' }))) {
      return res.status(403).json({ error: 'You do not have permission to open this attachment.' });
    }
    const attachment = await loadCurrentAttachment(pool, docRow);
    const file = attachment && await readDocumentAttachment(attachment, id);
    if (!file) return res.status(404).json({ error: 'Attachment is missing or could not be verified.' });
    return sendAttachmentBytes(req, res, file, attachment.file_name);
  } catch (err) {
    console.error('[docutracker GET /documents/:id/attachment]', err);
    res.status(500).json({ error: 'Failed to fetch attachment' });
  }
});

async function readDocumentAttachment(attachment, documentId) {
  if (!managedAttachmentPath(attachment.file_path) ||
      await hasOtherFileReferences(pool, attachment.file_path, { documentId, fileId: attachment.id })) {
    return null;
  }
  return readManagedAttachment(UPLOAD_DIR, attachment.file_path, {
    size: attachment.file_size,
    checksum: attachment.checksum,
  });
}

function sendAttachmentBytes(req, res, file, fileName) {
  const name = String(fileName || 'attachment').replace(/[^\w.\- ()]/g, '_').slice(0, 180);
  const asDownload = ['1', 'true'].includes(String(req.query?.download || '').toLowerCase());
  res.setHeader('Content-Disposition', `${asDownload ? 'attachment' : 'inline'}; filename="${name}"`);
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(file.bytes);
}

/**
 * GET /api/docutracker/print/documents/:id/background
 * Printed-form background for fill mode. View access required; not admin-only.
 * Registered before the /print mount so employees can load the page art.
 */
router.get('/print/documents/:id/background', protect, async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        id,
      )
    ) {
      return res.status(404).json({ error: 'Document not found' });
    }
    if (!(await assertDocumentReadable(req, id))) {
      return res.status(404).json({ error: 'Document not found or access denied' });
    }
    const q = await pool.query(
      `SELECT v.background_pdf, v.print_layout
       FROM docutracker_documents d
       LEFT JOIN docutracker_document_types dt ON dt.document_type = d.document_type
       LEFT JOIN docutracker_print_template_versions v
         ON v.id = (
           CASE
             WHEN COALESCE(d.print_form_selection, 'unset') = 'custom'
               THEN d.print_template_version_id
             WHEN COALESCE(d.print_form_selection, 'unset') = 'official'
               THEN NULL
             WHEN d.document_type IN ('memo', 'purchaseRequest')
               THEN NULL
             ELSE dt.print_template_version_id
           END
         )
       WHERE d.id = $1::uuid AND d.deleted_at IS NULL`,
      [id],
    );
    const pdf = q.rows[0]?.background_pdf;
    if (!pdf || !pdf.length) {
      return res.status(404).json({ error: 'No background uploaded' });
    }
    const { renderStoredDocuTrackerBackground } = require('../services/docutrackerPrintBackground');
    return res
      .set('Content-Type', 'application/pdf')
      .set('Cache-Control', 'no-store')
      .send(await renderStoredDocuTrackerBackground(q.rows[0]));
  } catch (err) {
    console.error('[docutracker GET /print/documents/:id/background]', err);
    return res.status(500).json({ error: 'Could not load printed form background' });
  }
});

/**
 * POST /api/docutracker/print/types/:documentType/use-official
 * Clears a custom printed-form version so Memo/PR (and any type) return to
 * the built-in / editor print path. Registered before the /print mount.
 */
router.post(
  '/print/types/:documentType/use-official',
  protect,
  requireAdmin,
  async (req, res) => {
    try {
      const raw = String(req.params.documentType || '').trim();
      if (!raw || raw.length > 80 || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(raw)) {
        return res.status(400).json({ error: 'Document type value is invalid' });
      }
      const q = await pool.query(
        `UPDATE docutracker_document_types
         SET print_template_version_id = NULL, updated_at = now()
         WHERE document_type = $1
         RETURNING document_type, display_name, print_template_version_id`,
        [raw],
      );
      if (!q.rows[0]) {
        return res.status(404).json({ error: 'Document type not found' });
      }
      return res.json({
        document_type: q.rows[0].document_type,
        display_name: q.rows[0].display_name,
        print_template_version_id: null,
        using_official: true,
      });
    } catch (err) {
      console.error('[docutracker POST /print/types/:documentType/use-official]', err);
      return res.status(500).json({ error: 'Could not restore official printed form' });
    }
  },
);

// Printed form templates (background + designed layout) for document types.
router.use('/print', protect, require('./docutrackerPrintTemplates'));

const physicalCustody = require('../services/docutrackerPhysicalCustodyService');

function sendPhysicalError(res, error, logLabel) {
  const status = Number(error?.status) || 500;
  if (status >= 500) console.error(logLabel, error);
  return res.status(status).json({
    error: status >= 500 ? 'Could not update physical custody.' : error.message,
  });
}

router.get('/physical-handoffs/department', protect, async (req, res) => {
  try {
    return res.json({ handoffs: await physicalCustody.listDepartmentCustody(pool, req.user) });
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical department]');
  }
});

router.get('/physical-handoffs/pending', protect, async (req, res) => {
  try {
    return res.json({ handoffs: await physicalCustody.listPendingForUser(pool, req.user) });
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical pending]');
  }
});

router.get('/physical-handoffs/lookup', protect, async (req, res) => {
  try {
    const scanned = req.query.token;
    const trackingLabel = typeof scanned === 'string' && scanned.startsWith(TRACKING_QR_PREFIX);
    const handoff = await physicalCustody.lookupHandoff(pool, req.user, {
      token: trackingLabel ? undefined : scanned,
      trackingDocumentId: trackingLabel ? scanned.slice(TRACKING_QR_PREFIX.length) : undefined,
      documentNumber: req.query.document_number,
    });
    return res.json({ handoff });
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical lookup]');
  }
});

router.get('/physical-handoffs/search', protect, async (req, res) => {
  try {
    const handoffs = await physicalCustody.searchPending(pool, req.user, {
      documentType: req.query.document_type,
      q: req.query.q,
      destinationDepartmentId: req.query.destination_department_id,
      sendingDepartmentId: req.query.sending_department_id,
      from: req.query.from,
      to: req.query.to,
      limit: req.query.limit,
    });
    return res.json({ handoffs });
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical search]');
  }
});

router.post(
  '/documents/:documentId/handoffs/:handoffId/receive',
  protect,
  async (req, res) => {
    try {
      const handoff = await physicalCustody.confirmPhysicalReceipt(
        pool,
        req.user,
        req.params.documentId,
        req.params.handoffId,
        req.body || {},
      );
      return res.json({ handoff });
    } catch (error) {
      return sendPhysicalError(res, error, '[docutracker physical receive]');
    }
  },
);

router.get('/physical-handoffs/incidents', protect, async (req, res) => {
  try {
    return res.json({ incidents: await physicalCustody.listIncidents(pool, req.user) });
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical incidents]');
  }
});

router.post('/physical-handoffs/:handoffId/incidents', protect, async (req, res) => {
  try {
    const incident = await physicalCustody.reportIncident(
      pool,
      req.user,
      req.params.handoffId,
      req.body || {},
    );
    return res.status(201).json(incident);
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical incident]');
  }
});

router.post('/physical-incidents/:exceptionId/resolve', protect, async (req, res) => {
  try {
    const result = await physicalCustody.resolveIncident(
      pool,
      req.user,
      req.params.exceptionId,
      req.body || {},
    );
    return res.json(result);
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical resolve]');
  }
});

router.post('/physical-handoffs/:handoffId/exceptions', protect, async (req, res) => {
  try {
    const exception = await physicalCustody.reportException(
      pool,
      req.user,
      req.params.handoffId,
      req.body || {},
    );
    return res.status(201).json({ exception });
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical exception]');
  }
});

router.post('/physical-handoffs/:handoffId/sender-confirm', protect, async (req, res) => {
  try {
    const exception = await physicalCustody.confirmRestrictedSender(
      pool,
      req.user,
      req.params.handoffId,
    );
    return res.json({ exception });
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical sender confirm]');
  }
});

router.post('/receiving-exceptions/:exceptionId/decide', protect, async (req, res) => {
  try {
    const exception = await physicalCustody.decideException(
      pool,
      req.user,
      req.params.exceptionId,
      req.body || {},
    );
    return res.json({ exception });
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical decide]');
  }
});

router.get('/documents/:documentId/custody', protect, async (req, res) => {
  try {
    const summary = await physicalCustody.getPhysicalSummary(pool, req.user, req.params.documentId);
    return res.json(summary);
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker custody]');
  }
});

router.post('/physical-handoffs/:handoffId/qr', protect, async (req, res) => {
  try {
    const label = await physicalCustody.reissueQrLabel(pool, req.user, req.params.handoffId);
    return res.json(label);
  } catch (error) {
    return sendPhysicalError(res, error, '[docutracker physical qr]');
  }
});

module.exports = router;
