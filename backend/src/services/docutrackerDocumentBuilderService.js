const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { encryptSignature, decodeAssetRow } = require('./signatureSecurity');
const { recordSignatureEvidence, protectSignatureRows } = require('./signatureIntegrity');
const { requireSigningAuthorization } = require('./signatureAuthorization');
const {
  resolveActiveEnrollmentForSigning,
  appendEnrollmentEvent,
} = require('./docutrackerSignatureEnrollmentService');
const {
  buildDocuTrackerSigningBinding,
  hasOicDesignationSchema,
  hasOicStepScopeSchema,
  findActiveOicDesignationForStep,
  findActiveOicDesignationForAction,
  findPrimarySuspensionOic,
  appendOicEvent,
} = require('./docutrackerOicDesignationService');
const { assertMemoSignatoryAccountsDistinct } = require('./officialSignatoryService');
const {
  canUserPerformDocumentAction,
  canAddOwnSignatureToDocument,
  resolveAddOwnSignatureAuth,
  resolveCurrentWorkflowStepContext,
  hasUserSignedDocument,
  nativeDocumentContentIsLocked,
  nativeDocumentContentLockMessage,
  getRoutingConfig,
  ensureValidWorkflowConfig,
  resolveStepAssignees,
} = require('./docutrackerWorkflowService');

function computeContentDigest(pages, revision) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ revision: Number(revision || 0), pages: pages || [] }))
    .digest('hex');
}

const MAX_PAGES = 50;
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;
const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;
const DEFAULT_FORMAT_VERSION = 2;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function serviceError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function signatoryRoleForFieldLabel(documentType, label) {
  const dt = String(documentType || '').trim();
  const lbl = String(label || '').trim().toLowerCase();
  if (dt === 'memo') {
    if (lbl === 'prepared by') return 'memo_prepared_by';
    if (lbl === 'noted by') return 'memo_noted_by';
    if (lbl === 'approved by') return 'memo_approved_by';
  } else if (dt === 'purchaseRequest') {
    if (lbl === 'requested by') return 'pr_requested_by';
    if (lbl === 'approved by') return 'pr_approved_by';
  }
  return null;
}

function validationError(message) {
  return serviceError('VALIDATION', message);
}

function forbiddenError(message) {
  return serviceError('FORBIDDEN', message);
}

function notFoundError(message) {
  return serviceError('NOT_FOUND', message);
}

function conflictError(message) {
  return serviceError('CONFLICT', message);
}

function isUuid(value) {
  return UUID_RE.test(String(value || '').trim());
}

function normalizePages(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return [[{ insert: '\n' }]];
  }
  if (value.length > MAX_PAGES) {
    throw validationError(`A document can contain at most ${MAX_PAGES} pages`);
  }
  const pages = value.map((page, pageIndex) => {
    if (!Array.isArray(page)) {
      throw validationError(`Page ${pageIndex + 1} content is invalid`);
    }
    return page.map((operation) => {
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
        throw validationError(`Page ${pageIndex + 1} contains an invalid operation`);
      }
      return operation;
    });
  });
  if (Buffer.byteLength(JSON.stringify(pages), 'utf8') > MAX_CONTENT_BYTES) {
    throw validationError('Document content is too large');
  }
  return pages;
}

function numberInRange(value, min, max, name) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw validationError(`${name} is outside the allowed range`);
  }
  return parsed;
}

function normalizeField(raw, pageCount) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw validationError('A signature field is invalid');
  }
  const pageNumber = Math.trunc(numberInRange(raw.page_number, 1, pageCount, 'Page number'));
  const x = numberInRange(raw.position_x, 0, 1, 'Horizontal position');
  const y = numberInRange(raw.position_y, 0, 1, 'Vertical position');
  const width = numberInRange(raw.width, 0.03, 1, 'Signature width');
  const height = numberInRange(raw.height, 0.03, 1, 'Signature height');
  if (x + width > 1.000001 || y + height > 1.000001) {
    throw validationError('A signature field extends outside its A4 page');
  }
  const assignedSignerId = String(raw.assigned_signer_id || '').trim();
  if (!isUuid(assignedSignerId)) {
    throw validationError('Select a valid signer for every signature field');
  }
  const label = String(raw.label || 'Sign Here').trim();
  if (!label || label.length > 80) {
    throw validationError('Signature labels must contain 1 to 80 characters');
  }
  return {
    id: isUuid(raw.id) ? String(raw.id) : uuidv4(),
    pageNumber,
    x,
    y,
    width,
    height,
    assignedSignerId,
    label,
  };
}

function decodeSignatureImage(imageBase64, mimeType) {
  if (mimeType !== 'image/png' && mimeType !== 'image/jpeg') {
    throw validationError('Signature images must be PNG or JPEG');
  }
  const raw = String(imageBase64 || '').replace(/^data:image\/(png|jpeg);base64,/i, '');
  if (!raw) throw validationError('Signature image is required');
  const bytes = Buffer.from(raw, 'base64');
  if (!bytes.length || bytes.length > MAX_SIGNATURE_BYTES) {
    throw validationError('Signature image must be no larger than 2 MB');
  }
  const isPng = bytes.length >= 8 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  const isJpeg = bytes.length >= 3 && bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  if ((mimeType === 'image/png' && !isPng) || (mimeType === 'image/jpeg' && !isJpeg)) {
    throw validationError('Signature image content does not match its file type');
  }
  return bytes;
}

async function getDocumentForUpdate(client, documentId, forUpdate = false) {
  if (!isUuid(documentId)) throw notFoundError('Document not found');
  const result = await client.query(
    `SELECT * FROM docutracker_documents WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
    [documentId]
  );
  if (!result.rowCount) throw notFoundError('Document not found');
  return result.rows[0];
}

async function canReadBuilder(client, document, user) {
  if (await canUserPerformDocumentAction(client, { user, document, action: 'view' })) {
    return true;
  }
  const assigned = await client.query(
    `SELECT 1 FROM docutracker_signature_fields
     WHERE document_id = $1 AND assigned_signer_id = $2::uuid
     LIMIT 1`,
    [document.id, user.id]
  );
  return assigned.rowCount > 0;
}

async function canEditBuilder(client, document, user) {
  return canUserPerformDocumentAction(client, { user, document, action: 'edit' });
}

// Printed signatory identity for a user row aliased `userAlias`: role plus the
// position of their current assignment. The Mayor falls back to the title used
// by resolveActiveMayor. Requires signerIdentityJoinSql(userAlias) in FROM.
function signerIdentitySelectSql(userAlias, outputPrefix) {
  return `LOWER(COALESCE(${userAlias}.role, '')) AS ${outputPrefix}_role,
            CASE
              WHEN LOWER(COALESCE(${userAlias}.role, '')) = 'mayor'
                THEN COALESCE(NULLIF(current_assignment.position_name, ''), 'Municipal Mayor')
              ELSE NULLIF(current_assignment.position_name, '')
            END AS ${outputPrefix}_position`;
}

function signerIdentityJoinSql(userAlias) {
  return `LEFT JOIN LATERAL (
       SELECT p.name AS position_name
       FROM assignments a
       LEFT JOIN positions p ON p.id = a.position_id
       WHERE a.employee_id = ${userAlias}.id
         AND (a.is_active IS NULL OR a.is_active = true)
         AND a.effective_from <= CURRENT_DATE
         AND (a.effective_to IS NULL OR a.effective_to >= CURRENT_DATE)
       ORDER BY a.effective_from DESC, a.created_at DESC, a.id DESC
       LIMIT 1
     ) current_assignment ON true`;
}

async function memoSignerIdentity(client, userId, positionOverride) {
  const identity = await client.query(
    `SELECT u.full_name,
            ${signerIdentitySelectSql('u', 'signer')}
     FROM users u
     ${signerIdentityJoinSql('u')}
     WHERE u.id = $1::uuid AND u.is_active = true`,
    [userId]
  );
  const row = identity.rows[0];
  if (!row) return null;
  const position = positionOverride || row.signer_position || null;
  return {
    id: String(userId),
    full_name: row.full_name,
    position,
    role: row.signer_role || null,
  };
}

/**
 * Prefer the memorandum's DocuTracker workflow assignees for print/sign slots,
 * matching DTR Leave/Locator printOfficials:
 * - Prepared by → document creator (applicant)
 * - Noted by → primary assignee of the first enabled step (when 2+ steps)
 * - Approved by → primary assignee of the last enabled step
 *
 * Falls back to configured official signatories, then automatic HR / Mayor's
 * Office / Mayor resolution when the type has no usable workflow assignees.
 */
async function resolveMemoSignatoriesFromWorkflow(client, document) {
  if (String(document?.document_type || '') !== 'memo') return null;
  if (!document?.id && !document?.created_by) return null;

  let config;
  try {
    config = await getRoutingConfig(
      client,
      'memo',
      document.workflow_version || null,
    );
  } catch (err) {
    console.error('[docutracker] memo workflow signatories config', err);
    return null;
  }
  if (!config) return null;

  let steps;
  try {
    steps = ensureValidWorkflowConfig(config, 'memo');
  } catch {
    return null;
  }
  const enabled = (Array.isArray(steps) ? steps : [])
    .filter((step) => step && step.enabled !== false && step.is_enabled !== false)
    .slice()
    .sort(
      (a, b) =>
        Number(a.step_order ?? a.stepOrder) - Number(b.step_order ?? b.stepOrder),
    );
  if (!enabled.length) return null;

  const workflowVersion = document.workflow_version || config.version || null;
  const submitterUserId = document.created_by || null;

  async function primaryAssignee(stepConfig) {
    try {
      const ids = await resolveStepAssignees(client, {
        explicitAssigneeId: null,
        stepConfig,
        currentHolderId: null,
        documentType: 'memo',
        workflowVersion,
        submitterUserId,
      });
      const userId = ids?.[0];
      if (!userId) return null;
      return memoSignerIdentity(client, userId);
    } catch (err) {
      console.error('[docutracker] memo workflow step assignee', err);
      return null;
    }
  }

  const first = enabled[0];
  const last = enabled[enabled.length - 1];
  const preparedBy = submitterUserId
    ? await memoSignerIdentity(client, submitterUserId)
    : null;
  const notedBy =
    enabled.length >= 2 ? await primaryAssignee(first) : null;
  const approvedBy = await primaryAssignee(last);

  if (!notedBy && !approvedBy) return null;

  return {
    prepared_by: preparedBy,
    noted_by: notedBy,
    approved_by: approvedBy,
    configuration: {
      mode: 'workflow',
      ready: true,
      missing: [],
      conflict: null,
    },
  };
}

async function resolveMemoSignatories(client, document) {
  if (String(document?.document_type || '') !== 'memo') return null;
  try {
    const fromWorkflow = await resolveMemoSignatoriesFromWorkflow(
      client,
      document,
    );
    if (fromWorkflow) return fromWorkflow;

    const configured = await readConfiguredMemoSignatories(client);
    if (configured.complete) {
      return { ...configured.people, configuration: configured.configuration };
    }
    const automatic = await resolveAutomaticMemoSignatories(client);
    return { ...automatic, configuration: configured.configuration };
  } catch (err) {
    console.error('[docutracker] memo signatories', err);
    return null;
  }
}

async function resolveAutomaticMemoSignatories(client) {
  const { resolveDepartmentReviewers } = require('./departmentReviewerService');
  const { resolveActiveMayor } = require('./officialSignatoryService');
  const { todayInHrmsTimezone } = require('../utils/dateRangeParser');
  const date = todayInHrmsTimezone();

  const hr = await client.query(
      `SELECT id
       FROM departments
       WHERE (is_active IS NULL OR is_active = true)
         AND (
           name ILIKE '%human resource%'
           OR name ILIKE '%hr office%'
           OR name ILIKE '%hrmo%'
           OR name ILIKE 'hr'
         )
       ORDER BY CASE WHEN name ILIKE 'hr office' THEN 0 ELSE 1 END, name
       LIMIT 1`
    );
    let preparedBy = null;
    if (hr.rows[0]?.id) {
      const resolved = await resolveDepartmentReviewers(client, {
        departmentId: hr.rows[0].id,
        effectiveDate: date,
      });
      const headId = resolved.primary?.reviewerId;
      if (headId) preparedBy = await memoSignerIdentity(client, headId);
    }

    const officeUser = await client.query(
      `SELECT id
       FROM users
       WHERE is_active = true
         AND (
           LOWER(COALESCE(role, '')) = 'mayor_office_staff'
           OR (
             LOWER(COALESCE(role, '')) = 'mayor'
             AND full_name ILIKE '%office%'
           )
         )
       ORDER BY CASE
                  WHEN LOWER(COALESCE(role, '')) = 'mayor_office_staff' THEN 0
                  ELSE 1
                END,
                full_name
       LIMIT 1`
    );
    const notedBy = officeUser.rows[0]?.id
      ? await memoSignerIdentity(client, officeUser.rows[0].id, "Mayor's Office")
      : null;

    const mayor = await resolveActiveMayor(client, date);
    const mayorId = mayor?.employee_id ? String(mayor.employee_id) : null;
    const approvedBy =
      mayorId && (!notedBy || mayorId !== String(notedBy.id))
        ? await memoSignerIdentity(
            client,
            mayorId,
            mayor.position_title || 'Municipal Mayor'
          )
        : null;

    return { prepared_by: preparedBy, noted_by: notedBy, approved_by: approvedBy };
}

async function serializeBuilder(client, document, user) {
  // Reading the builder must not insert, reassign, or move signature rows.
  // Official slots are stored only when an editable draft is explicitly saved.
  const memoSignatories = await resolveMemoSignatories(client, document);
  const contentResult = await client.query(
    `SELECT format_version, pages, revision
     FROM docutracker_document_contents
     WHERE document_id = $1`,
    [document.id]
  );
  // assigned_signer_* is the live identity shown before signing; once signed,
  // clients print the signer_*_snapshot columns frozen by signLockedField.
  const fieldsResult = await client.query(
    `SELECT f.*,
            assigned.full_name AS assigned_signer_name,
            ${signerIdentitySelectSql('assigned', 'assigned_signer')},
            asset.mime_type, encode(asset.image_bytes, 'base64') AS signature_image_base64
     FROM docutracker_signature_fields f
     JOIN users assigned ON assigned.id = f.assigned_signer_id
     ${signerIdentityJoinSql('assigned')}
     LEFT JOIN docutracker_signature_assets asset ON asset.id = f.signature_asset_id
     WHERE f.document_id = $1
     ORDER BY f.page_number, f.created_at, f.id`,
    [document.id]
  );
  const canEditLayout = await canEditBuilder(client, document, user);
  const canAddOwnSignature =
    !canEditLayout &&
    (await canAddOwnSignatureToDocument(client, { document, user }));
  const checkedFields = await protectSignatureRows(client, {scope:'native_document',recordId:document.id},
    fieldsResult.rows.map(field=>decodeAssetRow(field)));
  const stepCtx = await resolveCurrentWorkflowStepContext(client, { document }).catch(() => null);
  const signatureFields = await Promise.all(
    checkedFields.map(async (field) => {
      const isDirectSigner = String(field.assigned_signer_id) === String(user.id);
      const role = signatoryRoleForFieldLabel(document.document_type, field.label);
      if (isDirectSigner) {
        const suspended = await findPrimarySuspensionOic(client, {
          primaryUserId: user.id,
          documentType: document.document_type,
          workflowStepId: stepCtx?.workflowStepId || null,
          signatoryRole: role,
        }).catch(() => null);
        return {
          ...field,
          can_sign: !suspended,
          can_sign_as_oic: false,
        };
      }
      let oicMatch = null;
      if (field.assigned_signer_id) {
        if (
          stepCtx?.workflowStepId &&
          stepCtx?.primaryRow?.user_id &&
          String(field.assigned_signer_id) === String(stepCtx.primaryRow.user_id)
        ) {
          oicMatch = await findActiveOicDesignationForStep(client, {
            alternateUserId: user.id,
            primaryUserId: field.assigned_signer_id,
            documentType: document.document_type,
            workflowVersion: stepCtx.workflowVersion,
            workflowStepId: stepCtx.workflowStepId,
            action: 'sign_in_app',
          }).catch(() => null);
        }
        if (!oicMatch && role) {
          oicMatch = await findActiveOicDesignationForAction(client, {
            alternateUserId: user.id,
            primaryUserIds: [field.assigned_signer_id],
            documentType: document.document_type,
            signatoryRole: role,
            action: 'sign_in_app',
          }).catch(() => null);
        }
      }
      return {
        ...field,
        can_sign: Boolean(oicMatch),
        can_sign_as_oic: Boolean(oicMatch),
        active_oic_designation_id: oicMatch?.id || null,
        active_oic_acting_title: oicMatch?.acting_title || null,
        active_oic_memo_number: oicMatch?.memo_number || null,
      };
    })
  );
  return {
    document_id: document.id,
    current_user_id: user.id,
    format_version: Number(
      contentResult.rows[0]?.format_version ?? DEFAULT_FORMAT_VERSION
    ),
    pages: contentResult.rows[0]?.pages || [[{ insert: '\n' }]],
    revision: Number(contentResult.rows[0]?.revision || 0),
    signature_fields: signatureFields,
    can_edit_layout: canEditLayout,
    can_add_own_signature: canAddOwnSignature,
    can_sign: signatureFields.some((field) => field.can_sign),
    memo_signatories: memoSignatories,
  };
}

async function getDocumentBuilder(pool, user, documentId) {
  const document = await getDocumentForUpdate(pool, documentId);
  if (!(await canReadBuilder(pool, document, user))) {
    throw forbiddenError('You do not have access to this document');
  }
  return serializeBuilder(pool, document, user);
}

async function saveDocumentBuilder(pool, user, documentId, input) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const document = await getDocumentForUpdate(client, documentId, true);
    if (String(document.registration_mode || 'native').toLowerCase() === 'external') {
      throw forbiddenError(
        'Registered existing documents preserve their original content and cannot be overwritten in the document builder'
      );
    }
    const lockMessage = nativeDocumentContentLockMessage(document);
    if (lockMessage) {
      throw forbiddenError(lockMessage);
    }
    if (!(await canEditBuilder(client, document, user))) {
      throw forbiddenError('You do not have permission to edit this document layout');
    }

    const pages = normalizePages(input.pages);
    let fields = Array.isArray(input.signature_fields)
      ? input.signature_fields.map((field) => normalizeField(field, pages.length))
      : [];
    const signerIds = [...new Set(fields.map((field) => field.assignedSignerId))];
    if (signerIds.length) {
      const signers = await client.query(
        `SELECT id::text AS id FROM users
         WHERE id = ANY($1::uuid[]) AND is_active = true`,
        [signerIds]
      );
      const activeIds = new Set(signers.rows.map((row) => row.id));
      const invalid = signerIds.find((id) => !activeIds.has(id));
      if (invalid) throw validationError('Every signature field must use an active system user');
    }

    const currentContent = await client.query(
      `SELECT revision FROM docutracker_document_contents
       WHERE document_id = $1 FOR UPDATE`,
      [documentId]
    );
    const currentRevision = Number(currentContent.rows[0]?.revision || 0);
    const expectedRevision = Number(input.revision || 0);
    if (expectedRevision !== currentRevision) {
      throw conflictError('This document was updated elsewhere. Reload it before saving again.');
    }
    const nextRevision = currentRevision + 1;
    await client.query(
      `INSERT INTO docutracker_document_contents
         (document_id, format_version, pages, revision, updated_by)
       VALUES ($1, $2, $3::jsonb, $4, $5)
       ON CONFLICT (document_id) DO UPDATE SET
         pages = EXCLUDED.pages,
         revision = EXCLUDED.revision,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [
        documentId,
        DEFAULT_FORMAT_VERSION,
        JSON.stringify(pages),
        nextRevision,
        user.id,
      ]
    );

    const existingResult = await client.query(
      `SELECT * FROM docutracker_signature_fields
       WHERE document_id = $1 FOR UPDATE`,
      [documentId]
    );
    if (String(document.document_type || '') === 'memo') {
      const hasStoredOfficialSlot = existingResult.rows.some((field) =>
        MEMO_OFFICIAL_SLOTS.some((slot) => slot.label === field.label)
      );
      const initialSave = currentRevision === 0 && !hasStoredOfficialSlot;
      const resolution = initialSave
        ? await resolveMemoSignatories(client, document)
        : null;
      fields = enforceMemoOfficialSignatoryFields({
        initialSave,
        existingFields: existingResult.rows,
        incomingFields: fields,
        authoritative: resolution,
      });
    }
    const existingById = new Map(existingResult.rows.map((field) => [String(field.id), field]));
    const incomingIds = new Set(fields.map((field) => field.id));

    for (const existing of existingResult.rows) {
      if (existing.locked_at && !incomingIds.has(String(existing.id))) {
        throw validationError('Signed signature fields cannot be removed');
      }
    }

    for (const field of fields) {
      const existing = existingById.get(field.id);
      if (existing?.locked_at) {
        const unchanged =
          Number(existing.page_number) === field.pageNumber &&
          Number(existing.position_x) === field.x &&
          Number(existing.position_y) === field.y &&
          Number(existing.width) === field.width &&
          Number(existing.height) === field.height &&
          String(existing.assigned_signer_id) === field.assignedSignerId &&
          String(existing.label) === field.label;
        if (!unchanged) throw validationError('Signed signature fields are locked');
        continue;
      }
      await client.query(
        `INSERT INTO docutracker_signature_fields
           (id, document_id, page_number, position_x, position_y, width, height,
            assigned_signer_id, label, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (id) DO UPDATE SET
           page_number = EXCLUDED.page_number,
           position_x = EXCLUDED.position_x,
           position_y = EXCLUDED.position_y,
           width = EXCLUDED.width,
           height = EXCLUDED.height,
           assigned_signer_id = EXCLUDED.assigned_signer_id,
           label = EXCLUDED.label,
           updated_at = now()
         WHERE docutracker_signature_fields.document_id = EXCLUDED.document_id
           AND docutracker_signature_fields.locked_at IS NULL`,
        [
          field.id,
          documentId,
          field.pageNumber,
          field.x,
          field.y,
          field.width,
          field.height,
          field.assignedSignerId,
          field.label,
          user.id,
        ]
      );
    }

    const editableIds = existingResult.rows
      .filter((field) => !field.locked_at && !incomingIds.has(String(field.id)))
      .map((field) => field.id);
    if (editableIds.length) {
      await client.query(
        `DELETE FROM docutracker_signature_fields
         WHERE document_id = $1 AND id = ANY($2::uuid[]) AND locked_at IS NULL`,
        [documentId, editableIds]
      );
    }

    await client.query(
      `UPDATE docutracker_documents SET updated_at = now() WHERE id = $1`,
      [documentId]
    );
    await client.query('COMMIT');
    return getDocumentBuilder(pool, user, documentId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function createSignatureAsset(pool, user, input) {
  const mimeType = String(input.mime_type || '').trim().toLowerCase();
  const sourceType = String(input.source_type || '').trim().toLowerCase();
  if (sourceType !== 'drawn' && sourceType !== 'uploaded') {
    throw validationError('Signature source must be drawn or uploaded');
  }
  const imageBytes = decodeSignatureImage(input.image_base64, mimeType);
  const assetId = uuidv4();
  const encrypted = encryptSignature(imageBytes, { assetId, ownerId: user.id, mimeType });
  const displayName = String(input.display_name || '').trim().slice(0, 120) || null;
  const result = await pool.query(
    `INSERT INTO docutracker_signature_assets
       (owner_user_id, image_bytes, mime_type, source_type, display_name, is_saved, id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, owner_user_id, mime_type, source_type, display_name, is_saved,
               created_at, encode(image_bytes, 'base64') AS image_base64`,
    [user.id, encrypted, mimeType, sourceType, displayName, input.is_saved === true, assetId]
  );
  return decodeAssetRow(result.rows[0], 'image_base64');
}

async function listSavedSignatureAssets(pool, user) {
  const result = await pool.query(
    `SELECT id, owner_user_id, mime_type, source_type, display_name, is_saved,
            created_at, encode(image_bytes, 'base64') AS image_base64
     FROM docutracker_signature_assets
     WHERE owner_user_id = $1 AND is_saved = true
     ORDER BY created_at DESC`,
    [user.id]
  );
  return result.rows.map(row => decodeAssetRow(row, 'image_base64'));
}

async function renameSavedSignatureAsset(pool, user, assetId, displayName) {
  if (!isUuid(assetId)) throw notFoundError('Saved signature not found');
  const normalizedName = String(displayName || '').trim();
  if (!normalizedName || normalizedName.length > 120) {
    throw validationError('Signature name must contain 1 to 120 characters');
  }
  const result = await pool.query(
    `UPDATE docutracker_signature_assets
     SET display_name = $3
     WHERE id = $1::uuid
       AND owner_user_id = $2::uuid
       AND is_saved = true
     RETURNING id, owner_user_id, mime_type, source_type, display_name, is_saved,
               created_at, encode(image_bytes, 'base64') AS image_base64`,
    [assetId, user.id, normalizedName]
  );
  if (!result.rowCount) throw notFoundError('Saved signature not found');
  return decodeAssetRow(result.rows[0], 'image_base64');
}

async function removeSavedSignatureAsset(pool, user, assetId) {
  if (!isUuid(assetId)) throw notFoundError('Saved signature not found');
  const result = await pool.query(
    `UPDATE docutracker_signature_assets
     SET is_saved = false
     WHERE id = $1::uuid
       AND owner_user_id = $2::uuid
       AND is_saved = true
     RETURNING id`,
    [assetId, user.id]
  );
  if (!result.rowCount) throw notFoundError('Saved signature not found');
}

async function signDocumentField(pool, user, documentId, fieldId, input) {
  if (!isUuid(fieldId)) throw notFoundError('Signature field not found');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const document = await getDocumentForUpdate(client, documentId, true);
    if (!(await canReadBuilder(client, document, user))) {
      throw forbiddenError('You do not have access to this document');
    }
    const fieldResult = await client.query(
      `SELECT * FROM docutracker_signature_fields
       WHERE id = $1 AND document_id = $2 FOR UPDATE`,
      [fieldId, documentId]
    );
    const field = fieldResult.rows[0];
    if (!field) throw notFoundError('Signature field not found');
    const stepCtx = await resolveCurrentWorkflowStepContext(client, { document }).catch(() => null);
    let oicDesignation = null;
    const signatoryRole = signatoryRoleForFieldLabel(
      document.document_type,
      field.label
    );
    if (String(field.assigned_signer_id) !== String(user.id)) {
      if (
        stepCtx?.workflowStepId &&
        stepCtx?.primaryRow?.user_id &&
        String(field.assigned_signer_id) === String(stepCtx.primaryRow.user_id)
      ) {
        oicDesignation = await findActiveOicDesignationForStep(client, {
          alternateUserId: user.id,
          primaryUserId: field.assigned_signer_id,
          documentType: document.document_type,
          workflowVersion: stepCtx.workflowVersion,
          workflowStepId: stepCtx.workflowStepId,
          action: 'sign_in_app',
          lockForShare: true,
        });
      }
      if (!oicDesignation && (signatoryRole || !(await hasOicStepScopeSchema(client)))) {
        oicDesignation = await findActiveOicDesignationForAction(client, {
          alternateUserId: user.id,
          primaryUserIds: field.assigned_signer_id ? [field.assigned_signer_id] : [],
          documentType: document.document_type,
          signatoryRole,
          action: 'sign_in_app',
          lockForShare: true,
        });
      }
      if (!oicDesignation) {
        throw forbiddenError(
          'Only the assigned signer or an authorized Officer-in-Charge can sign this field'
        );
      }
    } else {
      const suspended = await findPrimarySuspensionOic(client, {
        primaryUserId: user.id,
        documentType: document.document_type,
        workflowStepId: stepCtx?.workflowStepId || null,
        signatoryRole,
        lockForShare: true,
      });
      if (suspended) {
        throw forbiddenError(
          `Your signing authority is temporarily delegated to ${suspended.alternate_user_name || 'your Officer-in-Charge'} (OIC Memo ${suspended.memo_number}).`
        );
      }
    }
    let contentDigest = null;
    if (oicDesignation) {
      const contentDigestRes = await client.query(
        `SELECT pages, revision FROM docutracker_document_contents WHERE document_id = $1`,
        [documentId]
      );
      contentDigest = computeContentDigest(
        contentDigestRes.rows[0]?.pages,
        contentDigestRes.rows[0]?.revision
      );
    }
    await signLockedField(client, user, documentId, field, input, {
      allowReplacement: !nativeDocumentContentIsLocked(document),
      oicDesignation,
      document,
      contentDigest,
    });
    await client.query('COMMIT');
    return getDocumentBuilder(pool, user, documentId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function signLockedField(client, user, documentId, field, input, options = {}) {
  const allowReplacement = options.allowReplacement !== false;
  const oicDesignation = options.oicDesignation || null;
  const document = options.document || null;
  const alreadySigned = Boolean(
    field.signature_asset_id || field.signed_at || field.locked_at
  );
  if (!allowReplacement && alreadySigned) {
    throw conflictError('This signature field is already signed');
  }
  const isReplacement = alreadySigned;

  const enrollmentCtx = await resolveActiveEnrollmentForSigning(client, user.id);
  const enforcementMode = enrollmentCtx.enforcement_mode || 'off';
  const activeEnrollment = enrollmentCtx.active_enrollment || null;
  let signatureEnrollmentId = null;

  const suppliedAssetId = String(input?.signature_asset_id || '').trim();
  const suppliedImageBase64 = String(input?.image_base64 || '').trim();
  let assetId = '';

  if (enforcementMode !== 'off' && enrollmentCtx.has_revoked_without_active) {
    throw conflictError(
      'Your personal signature was revoked. Enroll and verify a new personal signature under My Signature before signing documents.'
    );
  }

  // Delegated OIC in-app signing ALWAYS requires the alternate's own verified
  // active personal signature enrollment, even while global enrollment is in warn mode.
  const requireVerifiedForThisSign =
    enforcementMode === 'enforce' || Boolean(oicDesignation);

  if (requireVerifiedForThisSign) {
    if (suppliedImageBase64) {
      throw validationError(
        'Submitting arbitrary signature images during signing is disabled. Use your verified personal signature.'
      );
    }
    if (!activeEnrollment) {
      throw conflictError(
        oicDesignation
          ? 'Signing as Officer-in-Charge requires your own verified active personal signature under My Signature.'
          : 'Enroll and verify your personal signature under My Signature before signing documents.'
      );
    }
    if (suppliedAssetId && String(suppliedAssetId) !== String(activeEnrollment.asset_id)) {
      throw forbiddenError(
        'Only your verified active personal signature can be applied.'
      );
    }
    assetId = activeEnrollment.asset_id;
    signatureEnrollmentId = activeEnrollment.id;
  } else if (enforcementMode === 'warn' && activeEnrollment) {
    assetId = activeEnrollment.asset_id;
    signatureEnrollmentId = activeEnrollment.id;
  } else {
    assetId = suppliedAssetId;
    if (assetId) {
      if (!isUuid(assetId)) throw validationError('Saved signature is invalid');
      const ownedAsset = await client.query(
        `SELECT id FROM docutracker_signature_assets
         WHERE id = $1 AND owner_user_id = $2`,
        [assetId, user.id]
      );
      if (!ownedAsset.rowCount) throw forbiddenError('Saved signature not found');
    } else {
      const asset = await createSignatureAsset(client, user, input);
      assetId = asset.id;
    }
  }

  const userResult = await client.query(
    `SELECT signer.full_name,
            ${signerIdentitySelectSql('signer', 'signer')}
     FROM users signer
     ${signerIdentityJoinSql('signer')}
     WHERE signer.id = $1 AND signer.is_active = true`,
    [user.id]
  );
  if (!userResult.rowCount) throw forbiddenError('Only an active user can sign');
  const signerName = userResult.rows[0].full_name;
  const signerPosition = oicDesignation
    ? String(oicDesignation.acting_title || '').trim() || null
    : String(userResult.rows[0].signer_position || '').trim() || null;
  const signerRole = String(userResult.rows[0].signer_role || '').trim() || null;
  const replacementGuard = allowReplacement
    ? ''
    : ' AND signed_at IS NULL AND signature_asset_id IS NULL AND locked_at IS NULL';
  const expectedAssignedId = oicDesignation
    ? field.assigned_signer_id
    : user.id;

  // Bind signing authorization to document, content digest, workflow occurrence, enrollment version,
  // and OIC designation ID/version before recordSignatureEvidence runs on the same client.
  if (oicDesignation) {
    await requireSigningAuthorization(
      client,
      user.id,
      buildDocuTrackerSigningBinding({
        documentId,
        contentDigest: options.contentDigest || null,
        workflowVersion: document?.workflow_version ?? null,
        stepOccurrenceId: document?.current_step_occurrence_id ?? null,
        fieldId: field.id,
        enrollmentId: signatureEnrollmentId,
        enrollmentVersionNo: activeEnrollment?.version_no ?? null,
        oicDesignationId: oicDesignation.id,
        oicDesignationVersion: oicDesignation.version_no,
        intendedAction: options.intendedAction || 'oic_sign_field',
      })
    );
  }

  const oicSchemaReady = oicDesignation
    ? await hasOicDesignationSchema(client)
    : false;
  const signed = oicSchemaReady && oicDesignation
    ? await client.query(
        `UPDATE docutracker_signature_fields SET
           signature_asset_id = $1,
           signature_enrollment_id = $8::uuid,
           signed_by = $2,
           signer_name_snapshot = $3,
           signer_position_snapshot = $6,
           signer_role_snapshot = $7,
           oic_designation_id = $9::uuid,
           oic_designation_version = $10,
           on_behalf_of_user_id = $11::uuid,
           acting_capacity_label = $12,
           oic_memo_number_snapshot = $13,
           signed_at = now(),
           locked_at = now(),
           updated_at = now()
         WHERE id = $4 AND document_id = $5 AND assigned_signer_id = $14${replacementGuard}
         RETURNING *`,
        [
          assetId,
          user.id,
          signerName,
          field.id,
          documentId,
          signerPosition,
          signerRole,
          signatureEnrollmentId,
          oicDesignation.id,
          Number(oicDesignation.version_no || 1),
          oicDesignation.primary_user_id,
          oicDesignation.acting_title,
          oicDesignation.memo_number,
          expectedAssignedId,
        ]
      )
    : enrollmentCtx.schema_ready
    ? await client.query(
        `UPDATE docutracker_signature_fields SET
           signature_asset_id = $1,
           signature_enrollment_id = $8::uuid,
           signed_by = $2,
           signer_name_snapshot = $3,
           signer_position_snapshot = $6,
           signer_role_snapshot = $7,
           signed_at = now(),
           locked_at = now(),
           updated_at = now()
         WHERE id = $4 AND document_id = $5 AND assigned_signer_id = $2${replacementGuard}
         RETURNING *`,
        [assetId, user.id, signerName, field.id, documentId, signerPosition, signerRole, signatureEnrollmentId]
      )
    : await client.query(
        `UPDATE docutracker_signature_fields SET
           signature_asset_id = $1,
           signed_by = $2,
           signer_name_snapshot = $3,
           signer_position_snapshot = $6,
           signer_role_snapshot = $7,
           signed_at = now(),
           locked_at = now(),
           updated_at = now()
         WHERE id = $4 AND document_id = $5 AND assigned_signer_id = $2${replacementGuard}
         RETURNING *`,
        [assetId, user.id, signerName, field.id, documentId, signerPosition, signerRole]
      );
  if (!signed.rowCount) throw conflictError('This signature field changed while it was being signed');
  await recordSignatureEvidence(client, {scope:'native_document',recordId:documentId,slot:field.id,
    row:signed.rows[0]});

  if (oicSchemaReady && oicDesignation) {
    await appendOicEvent(client, {
      designationId: oicDesignation.id,
      eventType: 'delegated_action_used',
      actorId: user.id,
      remarks: `Signed field "${field.label}" as ${oicDesignation.acting_title} (Memo ${oicDesignation.memo_number})`,
      metadata: {
        document_id: documentId,
        field_id: field.id,
        signing_method: 'in_app',
        enrollment_version: activeEnrollment ? Number(activeEnrollment.version_no) : null,
      },
    });
  }

  if (enrollmentCtx.schema_ready && enforcementMode !== 'off') {
    await appendEnrollmentEvent(client, {
      enrollmentId: signatureEnrollmentId,
      userId: user.id,
      eventType: signatureEnrollmentId ? 'signing_applied' : 'signing_warn_legacy',
      actorId: user.id,
      documentId,
      remarks: signatureEnrollmentId
        ? `Applied verified personal signature (v${activeEnrollment.version_no}) to field: ${field.label}`
        : `Legacy unverified signature applied in warn mode to field: ${field.label}`,
      metadata: {
        field_id: field.id,
        enforcement_mode: enforcementMode,
        enrollment_version: activeEnrollment ? Number(activeEnrollment.version_no) : null,
      },
    });
  }

  await client.query(
    `INSERT INTO docutracker_document_history
       (document_id, action, actor_id, actor_name, remarks)
     VALUES ($1, 'signed', $2, $3, $4)`,
    [
      documentId,
      user.id,
      signerName,
      `${isReplacement ? 'Replaced signature' : 'Signed'} field: ${field.label}`,
    ]
  );
}

/**
 * Lets the reviewer assigned to the document's active workflow step place and
 * sign a field for themselves after submission, when content editing is locked.
 */
async function addOwnSignatureField(pool, user, documentId, input) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const document = await getDocumentForUpdate(client, documentId, true);
    const ownAuth = await resolveAddOwnSignatureAuth(client, {
      document,
      user,
      lockForShare: true,
    });
    if (!ownAuth.allowed) {
      throw forbiddenError(
        ownAuth.block_message ||
          'Only a reviewer assigned to the current workflow step can add their signature'
      );
    }
    const contentResult = await client.query(
      ownAuth.oic_designation
        ? `SELECT pages, revision FROM docutracker_document_contents WHERE document_id = $1`
        : `SELECT pages FROM docutracker_document_contents WHERE document_id = $1`,
      [documentId]
    );
    const pages = contentResult.rows[0]?.pages;
    const pageCount = Array.isArray(pages) && pages.length ? pages.length : 1;
    const contentDigest = ownAuth.oic_designation
      ? computeContentDigest(pages, contentResult.rows[0]?.revision)
      : null;
    const assignedSignerId = ownAuth.oic_designation?.primary_user_id || user.id;
    const field = normalizeField(
      {
        ...input,
        id: null,
        assigned_signer_id: assignedSignerId,
        label: input.label || 'Signature',
      },
      pageCount
    );
    const inserted = await client.query(
      `INSERT INTO docutracker_signature_fields
         (id, document_id, page_number, position_x, position_y, width, height,
          assigned_signer_id, label, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        field.id,
        documentId,
        field.pageNumber,
        field.x,
        field.y,
        field.width,
        field.height,
        assignedSignerId,
        field.label,
        user.id,
      ]
    );
    await signLockedField(client, user, documentId, inserted.rows[0], input, {
      oicDesignation: ownAuth.oic_designation || null,
      document,
      contentDigest,
    });
    await client.query(
      `UPDATE docutracker_documents SET updated_at = now() WHERE id = $1`,
      [documentId]
    );
    await client.query('COMMIT');
    return getDocumentBuilder(pool, user, documentId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Keep in step with DocuTrackerMemoLayout.reviewerSignature. This is the open
// band below Prepared by, Noted by, Approved by, and Cc, and above the footer.
const MEMO_REVIEWER_SIGNATURE = Object.freeze({
  pageNumber: 1,
  x: 0.56,
  y: 0.802,
  width: 0.28,
  height: 0.044,
});

// Keep in step with DocuTrackerMemoLayout official slots.
const PURCHASE_REQUESTED = Object.freeze({
  label: 'Requested by',
  pageNumber: 1,
  x: 0.11,
  y: 0.69,
  width: 0.34,
  height: 0.085,
});
const PURCHASE_APPROVED = Object.freeze({
  label: 'Approved by',
  pageNumber: 1,
  x: 0.54,
  y: 0.69,
  width: 0.34,
  height: 0.085,
});

const MEMO_CONFIGURED_ROLES = Object.freeze([
  Object.freeze({ key: 'prepared_by', label: 'Prepared by', role: 'memo_prepared_by' }),
  Object.freeze({ key: 'noted_by', label: 'Noted by', role: 'memo_noted_by' }),
  Object.freeze({ key: 'approved_by', label: 'Approved by', role: 'memo_approved_by' }),
]);

const MEMO_OFFICIAL_SLOTS = Object.freeze([
  Object.freeze({
    key: 'prepared_by',
    label: 'Prepared by',
    pageNumber: 1,
    x: 0.13,
    y: 0.598,
    width: 0.3,
    height: 0.085,
  }),
  Object.freeze({
    key: 'noted_by',
    label: 'Noted by',
    pageNumber: 1,
    x: 0.56,
    y: 0.598,
    width: 0.32,
    height: 0.085,
  }),
  Object.freeze({
    key: 'approved_by',
    label: 'Approved by',
    pageNumber: 1,
    x: 0.43,
    y: 0.708,
    width: 0.42,
    height: 0.085,
  }),
]);

async function readConfiguredMemoSignatories(client) {
  const { resolveOfficialSignatory } = require('./officialSignatoryService');
  const { todayInHrmsTimezone } = require('../utils/dateRangeParser');
  const date = todayInHrmsTimezone();
  const people = { prepared_by: null, noted_by: null, approved_by: null };
  const missing = [];
  for (const slot of MEMO_CONFIGURED_ROLES) {
    const period = await resolveOfficialSignatory(client, slot.role, date);
    const employeeId = period?.employee_id ? String(period.employee_id) : '';
    const identity = employeeId
      ? await memoSignerIdentity(client, employeeId, period.position_title || null)
      : null;
    if (!identity) missing.push(slot.label);
    people[slot.key] = identity;
  }
  const sameAccount = Boolean(
    people.noted_by &&
      people.approved_by &&
      String(people.noted_by.id) === String(people.approved_by.id)
  );
  const complete = missing.length === 0 && !sameAccount;
  return {
    complete,
    people,
    configuration: {
      mode: complete ? 'configured' : 'automatic',
      ready: complete,
      missing,
      conflict: sameAccount ? 'Noted by and Approved by are the same account.' : null,
    },
  };
}

function enforceMemoOfficialSignatoryFields({
  initialSave,
  existingFields,
  incomingFields,
  authoritative,
}) {
  const officialLabels = new Set(MEMO_OFFICIAL_SLOTS.map((slot) => slot.label));
  const next = incomingFields.filter((field) => !officialLabels.has(field.label));
  for (const slot of MEMO_OFFICIAL_SLOTS) {
    const existing = existingFields.filter((field) => field.label === slot.label);
    const incoming = incomingFields.filter((field) => field.label === slot.label);
    if (!initialSave) {
      if (existing.length === 0) {
        if (incoming.length > 0) {
          throw validationError(
            `The ${slot.label} signatory cannot be added to an existing memorandum.`
          );
        }
        continue;
      }
      if (existing.length !== 1 || incoming.length !== 1) {
        throw validationError(`The ${slot.label} signatory assignment cannot be changed.`);
      }
      if (String(incoming[0].assignedSignerId) !== String(existing[0].assigned_signer_id)) {
        throw validationError(`The ${slot.label} signatory cannot be reassigned.`);
      }
      if (String(incoming[0].id) !== String(existing[0].id)) {
        throw validationError(`The ${slot.label} signatory cannot be replaced.`);
      }
      next.push(incoming[0]);
      continue;
    }
    const person = authoritative?.[slot.key] || null;
    if (!person?.id) {
      if (incoming.length > 0) {
        throw validationError(`The ${slot.label} signatory is not assigned.`);
      }
      continue;
    }
    if (incoming.length > 1) {
      throw validationError(`Only one ${slot.label} signatory is allowed.`);
    }
    if (
      incoming.length === 1 &&
      String(incoming[0].assignedSignerId) !== String(person.id)
    ) {
      throw validationError(
        `The ${slot.label} signatory does not match the official assignment.`
      );
    }
    const source = incoming[0];
    next.push({
      id: source?.id || uuidv4(),
      pageNumber: slot.pageNumber,
      x: slot.x,
      y: slot.y,
      width: slot.width,
      height: slot.height,
      assignedSignerId: String(person.id),
      label: slot.label,
    });
  }
  return next;
}

function preferredAssignedField(rows) {
  const rank = (label) => {
    const index = MEMO_OFFICIAL_SLOTS.findIndex((slot) => slot.label === label);
    return index < 0 ? MEMO_OFFICIAL_SLOTS.length : index;
  };
  return [...rows].sort((a, b) => rank(a.label) - rank(b.label))[0];
}

function rectanglesOverlap(a, b) {
  const ax = Number(a.x);
  const ay = Number(a.y);
  const aw = Number(a.width);
  const ah = Number(a.height);
  const bx = Number(b.x);
  const by = Number(b.y);
  const bw = Number(b.width);
  const bh = Number(b.height);
  return ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah;
}

async function emptyPurchaseRequestSlot(client, document) {
  if (String(document?.document_type || '') !== 'purchaseRequest') return null;
  const step = Number(document.current_step || 1);
  const config = await client.query(
    `SELECT steps
     FROM docutracker_routing_config_versions
     WHERE document_type = $1
     ORDER BY version DESC
     LIMIT 1`,
    [document.document_type]
  );
  const rawSteps = config.rows[0]?.steps;
  const steps = Array.isArray(rawSteps) ? rawSteps : [];
  const orders = steps
    .filter((item) => item && item.enabled !== false && item.is_enabled !== false)
    .map((item) => Number(item.step_order ?? item.stepOrder))
    .filter((order) => Number.isFinite(order));
  const last = orders.length ? Math.max(...orders) : step;
  const slots = step >= last
    ? [PURCHASE_APPROVED, PURCHASE_REQUESTED]
    : [PURCHASE_REQUESTED, PURCHASE_APPROVED];
  for (const slot of slots) {
    const existing = await client.query(
      `SELECT id
       FROM docutracker_signature_fields
       WHERE document_id = $1
         AND page_number = 1
         AND label = $2
       LIMIT 1`,
      [document.id, slot.label]
    );
    if (existing.rowCount === 0) return slot;
  }
  return null;
}

async function missingOfficialMemoSlot(client, document, userId) {
  if (String(document?.document_type || '') !== 'memo') return null;
  const signatories = await resolveMemoSignatories(client, document);
  if (!signatories) return null;
  const slot = MEMO_OFFICIAL_SLOTS.find((item) => {
    const person = signatories[item.key];
    return person && String(person.id) === String(userId);
  });
  if (!slot) return null;
  const existing = await client.query(
    `SELECT id FROM docutracker_signature_fields
     WHERE document_id = $1
       AND page_number = 1
       AND label = $2
     LIMIT 1`,
    [document.id, slot.label]
  );
  if (existing.rowCount > 0) return null;
  return slot;
}

async function insertAndSignField(client, user, documentId, input, placement, options = {}) {
  const oicDesignation = options.oicDesignation || null;
  const assignedSignerId = oicDesignation?.primary_user_id || user.id;
  const contentResult = await client.query(
    `SELECT pages, revision FROM docutracker_document_contents WHERE document_id = $1`,
    [documentId]
  );
  const pages = contentResult.rows[0]?.pages;
  const pageCount = Array.isArray(pages) && pages.length ? pages.length : 1;
  const contentDigest = computeContentDigest(pages, contentResult.rows[0]?.revision);
  const field = normalizeField(
    {
      id: null,
      page_number: placement.pageNumber,
      position_x: placement.x,
      position_y: placement.y,
      width: placement.width,
      height: placement.height,
      assigned_signer_id: assignedSignerId,
      label: placement.label,
    },
    pageCount
  );
  const inserted = await client.query(
    `INSERT INTO docutracker_signature_fields
       (id, document_id, page_number, position_x, position_y, width, height,
        assigned_signer_id, label, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      field.id,
      documentId,
      field.pageNumber,
      field.x,
      field.y,
      field.width,
      field.height,
      assignedSignerId,
      field.label,
      user.id,
    ]
  );
  await signLockedField(client, user, documentId, inserted.rows[0], input, {
    allowReplacement: false,
    oicDesignation,
    document: options.document || null,
    contentDigest,
    intendedAction: options.intendedAction || 'oic_sign_and_transition',
  });
}

/**
 * Writes the reviewer's signature inside an open workflow transaction.
 * The caller commits or rolls this back with the workflow step.
 * An existing signature is left unchanged.
 *
 * Ink from Approve or Forward is written onto the signer's own Memorandum
 * line when they already have one, or onto that official line when they are
 * the resolved signatory and the row has not been saved yet.
 */
async function applyTransitionSignature(client, user, document, input, options = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw validationError('A signature is required before this step can continue');
  }
  const oicDesignation = options.oicDesignation || null;
  if (oicDesignation) {
    const oicActions = Array.isArray(oicDesignation.allowed_actions)
      ? oicDesignation.allowed_actions
      : [];
    if (!oicActions.includes('sign_in_app')) {
      throw forbiddenError(
        'Your OIC designation does not permit in-app signing for this workflow step.'
      );
    }
  }
  const documentId = document.id;
  if (await hasUserSignedDocument(client, { documentId, userId: user.id })) {
    return { applied: false };
  }

  const targetAssignedSignerId = oicDesignation?.primary_user_id || user.id;
  let contentDigest = null;
  let cachedPages = null;
  if (oicDesignation) {
    const contentMetaRes = await client.query(
      `SELECT pages, revision FROM docutracker_document_contents WHERE document_id = $1`,
      [documentId]
    );
    cachedPages = contentMetaRes.rows[0]?.pages;
    contentDigest = computeContentDigest(cachedPages, contentMetaRes.rows[0]?.revision);
  }
  const signOpts = {
    allowReplacement: false,
    oicDesignation,
    document,
    contentDigest,
    intendedAction: 'oic_sign_and_transition',
  };

  const fieldId = String(input.field_id || '').trim();
  if (fieldId) {
    if (!isUuid(fieldId)) throw notFoundError('Signature field not found');
    const fieldResult = await client.query(
      `SELECT * FROM docutracker_signature_fields
       WHERE id = $1 AND document_id = $2
       FOR UPDATE`,
      [fieldId, documentId]
    );
    const field = fieldResult.rows[0];
    if (!field) throw notFoundError('Signature field not found');
    if (String(field.assigned_signer_id) !== String(targetAssignedSignerId)) {
      throw forbiddenError('Only the assigned signer or an authorized Officer-in-Charge can sign this field');
    }
    if (field.signature_asset_id || field.signed_at || field.locked_at) {
      if (String(field.signed_by) === String(user.id)) return { applied: false };
      throw conflictError('This signature field is already signed');
    }
    await signLockedField(client, user, documentId, field, input, signOpts);
    return { applied: true };
  }

  const pendingMine = await client.query(
    `SELECT id, label FROM docutracker_signature_fields
     WHERE document_id = $1
       AND assigned_signer_id = $2
       AND signed_at IS NULL
       AND signature_asset_id IS NULL
       AND locked_at IS NULL
     FOR UPDATE`,
    [documentId, targetAssignedSignerId]
  );
  if (pendingMine.rowCount > 0) {
    const chosen = preferredAssignedField(pendingMine.rows);
    const locked = await client.query(
      `SELECT * FROM docutracker_signature_fields
       WHERE id = $1 AND document_id = $2
       FOR UPDATE`,
      [chosen.id, documentId]
    );
    const field = locked.rows[0];
    if (!field || String(field.assigned_signer_id) !== String(targetAssignedSignerId)) {
      throw validationError('Sign the signature field assigned to you');
    }
    if (field.signature_asset_id || field.signed_at || field.locked_at) {
      return { applied: false };
    }
    await signLockedField(client, user, documentId, field, input, signOpts);
    return { applied: true };
  }
  const officialSlot = await missingOfficialMemoSlot(client, document, targetAssignedSignerId);
  if (officialSlot) {
    await insertAndSignField(client, user, documentId, input, {
      pageNumber: officialSlot.pageNumber,
      x: officialSlot.x,
      y: officialSlot.y,
      width: officialSlot.width,
      height: officialSlot.height,
      label: officialSlot.label,
    }, signOpts);
    return { applied: true };
  }
  if (!oicDesignation && !(await canAddOwnSignatureToDocument(client, { document, user }))) {
    throw forbiddenError(
      'Only a reviewer assigned to the current workflow step can add their signature'
    );
  }
  const purchaseSlot = await emptyPurchaseRequestSlot(client, document);
  if (purchaseSlot) {
    await insertAndSignField(client, user, documentId, input, {
      pageNumber: purchaseSlot.pageNumber,
      x: purchaseSlot.x,
      y: purchaseSlot.y,
      width: purchaseSlot.width,
      height: purchaseSlot.height,
      label: purchaseSlot.label,
    }, signOpts);
    return { applied: true };
  }

  let pages = cachedPages;
  if (!pages) {
    const contentResult = await client.query(
      `SELECT pages FROM docutracker_document_contents WHERE document_id = $1`,
      [documentId]
    );
    pages = contentResult.rows[0]?.pages;
  }
  const pageCount = Array.isArray(pages) && pages.length ? pages.length : 1;
  let placement = input;
  if (String(document.document_type || '') === 'memo') {
    const occupied = await client.query(
      `SELECT position_x, position_y, width, height
       FROM docutracker_signature_fields
       WHERE document_id = $1
       FOR UPDATE`,
      [documentId]
    );
    const spotTaken = occupied.rows.some((row) => rectanglesOverlap(
      MEMO_REVIEWER_SIGNATURE,
      {
        x: row.position_x,
        y: row.position_y,
        width: row.width,
        height: row.height,
      }
    ));
    if (spotTaken) {
      throw validationError(
        'There is no open space left for a reviewer signature on this Memorandum.'
      );
    }
    placement = {
      ...input,
      page_number: MEMO_REVIEWER_SIGNATURE.pageNumber,
      position_x: MEMO_REVIEWER_SIGNATURE.x,
      position_y: MEMO_REVIEWER_SIGNATURE.y,
      width: MEMO_REVIEWER_SIGNATURE.width,
      height: MEMO_REVIEWER_SIGNATURE.height,
    };
  }
  const field = normalizeField(
    {
      ...placement,
      id: null,
      assigned_signer_id: targetAssignedSignerId,
      label: placement.label || 'Signature',
    },
    pageCount
  );
  const inserted = await client.query(
    `INSERT INTO docutracker_signature_fields
       (id, document_id, page_number, position_x, position_y, width, height,
        assigned_signer_id, label, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      field.id,
      documentId,
      field.pageNumber,
      field.x,
      field.y,
      field.width,
      field.height,
      targetAssignedSignerId,
      field.label,
      user.id,
    ]
  );
  await signLockedField(client, user, documentId, inserted.rows[0], input, signOpts);
  return { applied: true };
}

async function moveSignedDocumentField(pool, user, documentId, fieldId, input) {
  if (!isUuid(fieldId)) throw notFoundError('Signature field not found');
  const x = numberInRange(input.position_x, 0, 1, 'Horizontal position');
  const y = numberInRange(input.position_y, 0, 1, 'Vertical position');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const document = await getDocumentForUpdate(client, documentId, true);
    if (!(await canReadBuilder(client, document, user))) {
      throw forbiddenError('You do not have access to this document');
    }
    const fieldResult = await client.query(
      `SELECT * FROM docutracker_signature_fields
       WHERE id = $1 AND document_id = $2 FOR UPDATE`,
      [fieldId, documentId]
    );
    const field = fieldResult.rows[0];
    if (!field) throw notFoundError('Signature field not found');
    if (String(field.assigned_signer_id) !== String(user.id)) {
      throw forbiddenError('Only the assigned signer can move this signature');
    }
    if (!field.signature_asset_id || !field.signed_at || !field.locked_at) {
      throw conflictError('Only a signed signature field can be moved this way');
    }
    if (x + Number(field.width) > 1.000001 || y + Number(field.height) > 1.000001) {
      throw validationError('The signature field must remain inside its A4 page');
    }

    const moved = await client.query(
      `UPDATE docutracker_signature_fields SET
         position_x = $1,
         position_y = $2,
         updated_at = now()
       WHERE id = $3 AND document_id = $4 AND assigned_signer_id = $5
       RETURNING *`,
      [x, y, fieldId, documentId, user.id]
    );
    if (!moved.rowCount) {
      throw conflictError('This signature field changed while it was being moved');
    }

    const userResult = await client.query(
      `SELECT full_name FROM users WHERE id = $1 AND is_active = true`,
      [user.id]
    );
    if (!userResult.rowCount) throw forbiddenError('Only an active user can move a signature');
    const signerName = userResult.rows[0].full_name;
    await client.query(
      `INSERT INTO docutracker_document_history
         (document_id, action, actor_id, actor_name, remarks)
       VALUES ($1, 'metadata_updated', $2, $3, $4)`,
      [documentId, user.id, signerName, `Moved signed field: ${field.label}`]
    );
    await client.query('COMMIT');
    return getDocumentBuilder(pool, user, documentId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  getDocumentBuilder,
  saveDocumentBuilder,
  resolveMemoSignatories,
  assertMemoSignatoryAccountsDistinct,
  enforceMemoOfficialSignatoryFields,
  createSignatureAsset,
  listSavedSignatureAssets,
  renameSavedSignatureAsset,
  removeSavedSignatureAsset,
  signDocumentField,
  addOwnSignatureField,
  applyTransitionSignature,
  moveSignedDocumentField,
};
