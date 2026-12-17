const { v4: uuidv4, v5: uuidv5 } = require('uuid');
const { encryptSignature, decryptSignature, decodeAssetRow, digest } = require('./signatureSecurity');
const { binding, recordSignatureEvidence, protectSignatureRows, assertStoredSignature } = require('./signatureIntegrity');
const {
  resolveActiveEnrollmentForSigning,
  appendEnrollmentEvent,
} = require('./docutrackerSignatureEnrollmentService');
const {
  hasOicDesignationSchema,
  findActiveOicDesignationForAction,
  findPrimarySuspensionOic,
  appendOicEvent,
  canReadDesignationMemo,
  canManageOicDesignations,
  canVerifyOicDesignations,
} = require('./docutrackerOicDesignationService');
const { authorizeDocuTrackerSigning, initializeSigningOccurrence, signaturePlacement, signingContext } = require('./docutrackerSigningContext');
const { assertMemoSignatoryAccountsDistinct } = require('./officialSignatoryService');
const {
  canUserPerformDocumentAction,
  canAddOwnSignatureToDocument,
  resolveAddOwnSignatureAuth,
  resolveCurrentWorkflowStepContext,
  authorizeStepWorkflowAction,
  isAuthorizedMayorOrOic,
  hasUserSignedDocument,
  nextStepFromConfig,
  isMayorFinalApproval,
  nativeDocumentContentLockMessage,
  getRoutingConfig,
  ensureValidWorkflowConfig,
  resolveStepAssignees,
} = require('./docutrackerWorkflowService');

const MAX_PAGES = 50;
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;
const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;
const DEFAULT_FORMAT_VERSION = 2;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUPPLEMENTAL_FIELD_LABEL = 'Supplemental sign-off';
const SUPPLEMENTAL_LINK = `e.metadata #> '{fulfillment,supplemental}'`;
const SUPPLEMENTAL_JOIN = `e.document_id = f.document_id
  AND e.metadata #>> '{fulfillment,placement,field_id}' = f.id::text
  AND ${SUPPLEMENTAL_LINK} IS NOT NULL`;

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
  if (label === SUPPLEMENTAL_FIELD_LABEL) throw validationError('Supplemental sign-offs are created by the workflow.');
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

function fieldIsSigned(field) {
  return Boolean(field?.locked_at || field?.signed_at || field?.signature_asset_id);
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
    `SELECT * FROM docutracker_documents WHERE id = $1 AND deleted_at IS NULL${forUpdate ? ' FOR UPDATE' : ''}`,
    [documentId]
  );
  if (!result.rowCount) throw notFoundError('Document not found');
  return result.rows[0];
}

async function canReadBuilder(client, document, user) {
  return canUserPerformDocumentAction(client, { user, document, action: 'view' });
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
            EXISTS (SELECT 1 FROM docutracker_signature_enrollment_events e
                    WHERE f.signed_at IS NOT NULL AND ${SUPPLEMENTAL_JOIN}) AS is_supplemental,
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
  const signingAvailable = !nativeSigningBlock(document);
  const ownSignature = !signingAvailable || canEditLayout
    ? null
    : await resolveAddOwnSignatureAuth(client, { document, user });
  const canAddOwnSignature = ownSignature?.allowed === true;
  const checkedFields = await protectSignatureRows(client, {scope:'native_document',recordId:document.id},
    fieldsResult.rows.map(field=>decodeAssetRow(field)));
  const stepCtx = await resolveCurrentWorkflowStepContext(client, { document }).catch(() => null);
  const originalFields = checkedFields.filter((field) => !field.is_supplemental);
  const signatureFields = await Promise.all(
    originalFields.map(async (field) => {
      if (!signingAvailable || fieldIsSigned(field) || field.integrity_status === 'invalid') {
        return { ...field, can_sign: false, can_sign_as_oic: false };
      }
      const authority = await resolveFieldSigningAuthority(client, {
        document, user, field, step: stepCtx, responsibility: ownSignature,
      }).catch(() => ({ allowed: false }));
      const oicMatch = authority.designation;
      return {
        ...field,
        can_sign: authority.allowed,
        can_sign_as_oic: Boolean(oicMatch),
        active_oic_designation_id: oicMatch?.id || null,
        active_oic_acting_title: oicMatch?.acting_title || null,
        active_oic_memo_number: oicMatch?.memo_number || null,
      };
    })
  );
  const hasOccupiedSlot = originalFields.some((field) => field.signed_at && field.locked_at &&
    ['Prepared by', 'Noted by', 'Approved by', 'Requested by'].includes(field.label));
  const supplemental = signingAvailable && hasOccupiedSlot && await supplementalObligation(client, document, user, { step: stepCtx });
  const supplementalSignatures = checkedFields.some((field) => field.is_supplemental)
    ? await listSupplementalSignatures(client, document.id, user)
    : [];
  return {
    document_id: document.id,
    current_user_id: user.id,
    format_version: Number(
      contentResult.rows[0]?.format_version ?? DEFAULT_FORMAT_VERSION
    ),
    pages: contentResult.rows[0]?.pages || [[{ insert: '\n' }]],
    revision: Number(contentResult.rows[0]?.revision || 0),
    signature_fields: signatureFields,
    supplemental_signatures: supplementalSignatures,
    supplemental_sign_off: supplemental ? {
      original_field_id: supplemental.original.id,
      responsibility: supplemental.original.label,
    } : null,
    can_edit_layout: canEditLayout,
    viewer_can_export: await canUserPerformDocumentAction(client, { user, document, action: 'download' }),
    can_add_own_signature: canAddOwnSignature,
    can_add_own_signature_as_oic: canAddOwnSignature && Boolean(ownSignature.oic_designation),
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
      `SELECT revision, pages FROM docutracker_document_contents
       WHERE document_id = $1 FOR UPDATE`,
      [documentId]
    );
    const currentRevision = Number(currentContent.rows[0]?.revision || 0);
    const expectedRevision = Number(input.revision || 0);
    if (expectedRevision !== currentRevision) {
      throw conflictError('This document was updated elsewhere. Reload it before saving again.');
    }
    const existingResult = await client.query(
      `SELECT * FROM docutracker_signature_fields
       WHERE document_id = $1 FOR UPDATE`,
      [documentId]
    );
    const containsSignature = existingResult.rows.some(fieldIsSigned);
    if (existingResult.rows.some((field) => field.label === SUPPLEMENTAL_FIELD_LABEL)) {
      const markers = await client.query(`SELECT f.id FROM docutracker_signature_fields f
        WHERE f.document_id = $1 AND EXISTS (SELECT 1 FROM docutracker_signature_enrollment_events e
          WHERE ${SUPPLEMENTAL_JOIN})`, [documentId]);
      const supplementalIds = new Set(markers.rows.map((row) => row.id));
      existingResult.rows = existingResult.rows.filter((field) => !supplementalIds.has(field.id));
    }
    if (containsSignature && digest(pages) !== digest(currentContent.rows[0]?.pages ?? [[{ insert: '\n' }]])) {
      throw conflictError('This draft has a completed signature. Its signed content cannot be changed.');
    }
    if (!containsSignature) await client.query(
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
        currentRevision + 1,
        user.id,
      ]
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
        placements: initialSave ? await customSignaturePlacements(client, document) : null,
      });
    }
    const existingById = new Map(existingResult.rows.map((field) => [String(field.id), field]));
    const incomingIds = new Set(fields.map((field) => field.id));

    for (const existing of existingResult.rows) {
      if (fieldIsSigned(existing) && !incomingIds.has(String(existing.id))) {
        throw validationError('Signed signature fields cannot be removed');
      }
    }

    for (const field of fields) {
      const existing = existingById.get(field.id);
      if (fieldIsSigned(existing)) {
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
           AND docutracker_signature_fields.locked_at IS NULL
           AND docutracker_signature_fields.signed_at IS NULL
           AND docutracker_signature_fields.signature_asset_id IS NULL`,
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
      .filter((field) => !fieldIsSigned(field) && !incomingIds.has(String(field.id)))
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

async function createSignatureAsset(pool, user, input, prepared = null) {
  const mimeType = String(input.mime_type || '').trim().toLowerCase();
  const sourceType = String(input.source_type || '').trim().toLowerCase();
  if (sourceType !== 'drawn' && sourceType !== 'uploaded') {
    throw validationError('Signature source must be drawn or uploaded');
  }
  const imageBytes = prepared?.bytes ?? decodeSignatureImage(input.image_base64, mimeType);
  const assetId = prepared?.id ?? uuidv4();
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

async function resolveFieldSigningAuthority(client, { document, user, field, step, responsibility, lockForShare = false }) {
  const role = signatoryRoleForFieldLabel(document.document_type, field.label);
  const finalField = role === 'memo_approved_by';
  const direct = String(field.assigned_signer_id) === String(user.id);
  const scoped = responsibility?.oic_designation;
  const delegationMatches = scoped && String(scoped.primary_user_id) === String(field.assigned_signer_id);
  if (finalField && (!responsibility?.allowed || !document.workflow_version || !step?.workflowStepId ||
      !(await isMayorFinalApproval(client, { document })) || (scoped ? !delegationMatches : !direct))) {
    return { allowed: false, message: 'Only the Mayor or an authorized Officer-in-Charge can sign the official final Memorandum field.' };
  }
  if (delegationMatches) return { allowed: true, designation: scoped };
  if (direct) {
    const suspended = await findPrimarySuspensionOic(client, {
      primaryUserId: user.id,
      documentType: document.document_type,
      workflowStepId: step?.workflowStepId || null,
      signatoryRole: finalField || responsibility?.allowed ? null : role,
      lockForShare,
    });
    return suspended ? {
      allowed: false,
      message: `Your signing authority is temporarily delegated to ${suspended.alternate_user_name || 'your Officer-in-Charge'} (OIC Memo ${suspended.memo_number}).`,
    } : { allowed: true };
  }
  const workflowOwners = [step?.primaryRow?.user_id, document.current_holder_id].map(String);
  // Named delegation can sign an independent preparatory field, without
  // fulfilling the current workflow responsibility.
  const designation = role && field.assigned_signer_id &&
    !workflowOwners.includes(String(field.assigned_signer_id))
    ? await findActiveOicDesignationForAction(client, {
      alternateUserId: user.id,
      primaryUserIds: [field.assigned_signer_id],
      documentType: document.document_type,
      signatoryRole: role,
      action: 'sign_in_app',
      lockForShare,
    }) : null;
  return { allowed: Boolean(designation), designation };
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
    assertNativeSigningDocument(document);
    const fieldResult = await client.query(
      `SELECT * FROM docutracker_signature_fields
       WHERE id = $1 AND document_id = $2 FOR UPDATE`,
      [fieldId, documentId]
    );
    const field = fieldResult.rows[0];
    if (!field) throw notFoundError('Signature field not found');
    const stepCtx = await resolveCurrentWorkflowStepContext(client, { document }).catch(() => null);
    const responsibility = await resolveAddOwnSignatureAuth(client, { document, user, lockForShare: true });
    const fieldAuthority = await resolveFieldSigningAuthority(client, {
      document, user, field, step: stepCtx, responsibility, lockForShare: true,
    });
    if (!fieldAuthority.allowed) {
      throw forbiddenError(fieldAuthority.message ||
        'Only the assigned signer or an Officer-in-Charge authorized for this field can sign. Check the designation scope and effective dates.');
    }
    const oicDesignation = fieldAuthority.designation ?? null;
    const mayorFinal = responsibility.allowed && document.document_type === 'memo' &&
      await isMayorFinalApproval(client, { document });
    const fulfillsStep = responsibility.allowed &&
      (!mayorFinal || signatoryRoleForFieldLabel(document.document_type, field.label) === 'memo_approved_by') &&
      (responsibility.oic_designation?.id ?? null) === (oicDesignation?.id ?? null);
    if (fulfillsStep && await supplementalObligation(client, document, user, { step: stepCtx, lockForShare: true })) {
      throw conflictError('Complete Supplemental Sign-off for the occupied official slot.');
    }
    await signLockedField(client, user, documentId, field, input, {
      oicDesignation,
      document,
      step: stepCtx,
      fulfillsStep,
      intendedAction: 'sign_field',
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

function nativeSigningBlock(document) {
  if (document.source_module || document.registration_mode === 'external') {
    return forbiddenError('Only native documents support in-app signature fields.');
  }
  if (['approved', 'rejected', 'cancelled', 'released'].includes(document.status)) {
    return conflictError('This document is finalized. Its signature fields are read-only.');
  }
  return null;
}

function assertNativeSigningDocument(document) {
  const block = nativeSigningBlock(document);
  if (block) throw block;
}

async function signLockedField(client, user, documentId, field, input, options = {}) {
  const oicDesignation = options.oicDesignation || null;
  const { document, step, createField } = options;
  if (fieldIsSigned(field)) {
    throw conflictError('This signature field is already signed');
  }
  if (options.fulfillsStep && (!step?.workflowStepId || !step.workflowVersion)) {
    throw conflictError('The published workflow step could not be resolved. Ask a DocuTracker administrator to review this signing obligation.');
  }

  const enrollmentCtx = await resolveActiveEnrollmentForSigning(client, user.id);
  const enforcementMode = enrollmentCtx.enforcement_mode || 'off';
  const activeEnrollment = enrollmentCtx.active_enrollment || null;
  let signatureEnrollmentId = null;

  const suppliedAssetId = String(input?.signature_asset_id || '').trim();
  const suppliedImageBase64 = String(input?.image_base64 || '').trim();
  let assetId = '';
  let newSpecimen = null;

  if (enrollmentCtx.has_revoked_without_active) {
    throw conflictError(
      'Your personal signature was revoked. Enroll and verify a new personal signature under My Signature before signing documents.'
    );
  }

  // Delegated OIC in-app signing ALWAYS requires the alternate's own verified
  // active personal signature enrollment, even while global enrollment is in warn mode.
  const requireVerifiedForThisSign =
    enforcementMode === 'enforce' || Boolean(oicDesignation) || Boolean(options.supplemental);
  if (options.supplemental && !enrollmentCtx.schema_ready) {
    throw conflictError('Supplemental sign-off requires the signature enrollment audit schema.');
  }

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
    if (!assetId) {
      const mimeType = String(input?.mime_type || '').trim().toLowerCase();
      newSpecimen = decodeSignatureImage(suppliedImageBase64, mimeType);
    }
  }

  let assetDigest;
  if (assetId) {
    if (!isUuid(assetId)) throw validationError('Saved signature is invalid');
    const legacyExclusion = enrollmentCtx.schema_ready && !signatureEnrollmentId
      ? `AND NOT EXISTS (SELECT 1 FROM docutracker_signature_enrollments e WHERE e.asset_id = a.id)`
      : '';
    const result = await client.query(
      `SELECT a.id, a.mime_type, a.image_bytes FROM docutracker_signature_assets a
       WHERE a.id = $1 AND a.owner_user_id = $2 ${legacyExclusion}`,
      [assetId, user.id]
    );
    const asset = result.rows[0];
    if (!asset) throw forbiddenError('This signature asset is unavailable for signing. Use My Signature.');
    assetDigest = digest(decryptSignature(asset.image_bytes, {
      assetId, ownerId: user.id, mimeType: asset.mime_type,
    }, { allowLegacy: !signatureEnrollmentId }));
  } else {
    assetDigest = digest(newSpecimen);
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
  const actualPosition = String(userResult.rows[0].signer_position || '').trim() || null;
  const signerPosition = oicDesignation && !options.supplemental
    ? String(oicDesignation.acting_title || '').trim() || null
    : actualPosition;
  const signerRole = String(userResult.rows[0].signer_role || '').trim() || null;
  const replacementGuard = ' AND signed_at IS NULL AND signature_asset_id IS NULL AND locked_at IS NULL';
  const expectedAssignedId = oicDesignation
    ? field.assigned_signer_id
    : user.id;

  if (options.fulfillsStep) await initializeSigningOccurrence(client, document, step);
  const context = await signingContext(client, {
    document, userId: user.id, action: options.intendedAction, step,
    placement: signaturePlacement(field, Boolean(createField)),
    enrollment: signatureEnrollmentId ? activeEnrollment : null,
    asset: { id: assetId || null, digest: assetDigest },
    oic: oicDesignation,
  });
  if (options.supplemental) context.supplemental = options.supplemental;
  // A newly drawn legacy image has no saved asset ID yet. Reserve a stable
  // identity from the authorized signing intent without writing an asset.
  if (newSpecimen) {
    assetId = uuidv5(digest(context), documentId);
    context.asset.id = assetId;
  }
  await authorizeDocuTrackerSigning(client, user.id, context);
  if (createField) await createField();
  if (newSpecimen) {
    await createSignatureAsset(client, user, input, { id: assetId, bytes: newSpecimen });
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
  const receiptSubject = { scope: 'native_document', recordId: documentId, slot: field.id };
  await recordSignatureEvidence(client, { ...receiptSubject, row: signed.rows[0] });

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

  if (enrollmentCtx.schema_ready) {
    await appendEnrollmentEvent(client, {
      enrollmentId: signatureEnrollmentId,
      userId: user.id,
      eventType: !signatureEnrollmentId && enforcementMode === 'warn' ? 'signing_warn_legacy' : 'signing_applied',
      actorId: user.id,
      documentId,
      remarks: signatureEnrollmentId
        ? `Applied verified personal signature (v${activeEnrollment.version_no}) to field: ${field.label}`
        : `Legacy unverified signature applied to field: ${field.label}`,
      metadata: {
        field_id: field.id,
        enforcement_mode: enforcementMode,
        enrollment_version: context.enrollment_version,
        fulfillment: options.fulfillsStep && context.workflow_step_id && context.step_occurrence_id
          ? { ...context, method: 'in_app', placement: signaturePlacement(signed.rows[0]), asset: { id: assetId, digest: assetDigest },
            ...(options.supplemental ? { receipt_key: digest(binding(receiptSubject, signed.rows[0])) } : {}) }
          : null,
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
      options.supplemental ? `Completed supplemental sign-off: ${options.supplemental.responsibility}` : `Signed field: ${field.label}`,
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
    if (!(await canReadBuilder(client, document, user))) {
      throw forbiddenError('You do not have access to this document');
    }
    assertNativeSigningDocument(document);
    if (input?.supplemental_original_field_id !== undefined) {
      const obligation = await supplementalObligation(client, document, user, { lockForShare: true });
      await signSupplementalObligation(client, document, user, input, obligation, 'supplemental_sign');
      await client.query('COMMIT');
      return getDocumentBuilder(pool, user, documentId);
    }
    const ownAuth = await resolveAddOwnSignatureAuth(client, {
      document, user, lockForShare: true,
    });
    if (!ownAuth.allowed) {
      throw forbiddenError(
        ownAuth.block_message ||
          'Only a reviewer assigned to the current workflow step can add their signature'
      );
    }
    const step = await resolveCurrentWorkflowStepContext(client, { document });
    if (await supplementalObligation(client, document, user, { step, lockForShare: true })) {
      throw conflictError('Complete Supplemental Sign-off for the occupied official slot.');
    }
    const pages = await signingPages(client, documentId);
    let placement = input;
    if (document.document_type === 'purchaseRequest') {
      const slot = await emptyPurchaseRequestSlot(client, document);
      if (!slot) throw conflictError('The official Purchase Request signature slots are occupied. Ask a DocuTracker administrator to review the signing obligation.');
      placement = await documentOfficialPlacement(client, document, slot);
    } else if (document.document_type === 'memo') {
      if (await isMayorFinalApproval(client, { document })) {
        const slot = await missingOfficialMemoSlot(client, document, ownAuth.oic_designation?.primary_user_id || user.id);
        if (slot?.label !== 'Approved by') {
          throw conflictError('Use the assigned Approved by field for the final Memorandum signature. If it is already signed, request a review.');
        }
        placement = await documentOfficialPlacement(client, document, slot);
      } else if (signatoryRoleForFieldLabel(document.document_type, input.label)) {
        throw validationError('Use the assigned official Memorandum signature field.');
      }
    }
    if (placement === input && document.print_form_selection === 'custom') {
      placement = await documentOfficialPlacement(client, document, { key: 'reviewer', label: 'Signature' });
    }
    await insertAndSignField(client, user, document, input, placement, pages.length, {
      step,
      oicDesignation: ownAuth.oic_designation,
      fulfillsStep: true,
      intendedAction: 'add_own_signature',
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
  placements = null,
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
    const geometry = placements ? placements.get(slot.key) : slot;
    if (!geometry) continue; // This custom form does not display this optional line.
    next.push({
      id: source?.id || uuidv4(),
      pageNumber: geometry.pageNumber,
      x: geometry.x,
      y: geometry.y,
      width: geometry.width,
      height: geometry.height,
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
  const config = await getRoutingConfig(client, document.document_type, document.workflow_version || null);
  const rawSteps = config?.steps;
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

async function signingPages(client, documentId) {
  const result = await client.query(
    'SELECT pages FROM docutracker_document_contents WHERE document_id = $1',
    [documentId]
  );
  const pages = result.rows[0]?.pages;
  return Array.isArray(pages) && pages.length ? pages : [[]];
}

function officialPlacement(slot) {
  return {
    page_number: slot.pageNumber,
    position_x: slot.x,
    position_y: slot.y,
    width: slot.width,
    height: slot.height,
    label: slot.label,
  };
}

async function customSignaturePlacements(client, document) {
  if (document.print_form_selection !== 'custom') return null;
  const { printLayoutPageSize } = require('./printLayoutPageSettings');
  const { rows } = await client.query(`SELECT print_layout FROM docutracker_print_template_versions
    WHERE id = $1 AND document_type = $2`, [document.print_template_version_id, document.document_type]);
  const layout = rows[0]?.print_layout;
  if (!Array.isArray(layout?.elements)) throw conflictError('The saved Printed Form is unavailable.');
  const [width, height] = printLayoutPageSize(layout);
  const placements = new Map();
  for (const element of layout.elements) {
    if (element.kind !== 'signature' || placements.has(element.source)) continue;
    placements.set(element.source, {
      pageNumber: 1, x: element.x / width, y: element.y / height,
      width: element.width / width, height: element.height / height,
    });
  }
  return placements;
}

async function documentOfficialPlacement(client, document, slot) {
  const placements = await customSignaturePlacements(client, document);
  if (!placements) return officialPlacement(slot);
  const source = slot.key || (slot.label === 'Requested by' ? 'prepared_by' : 'approved_by');
  const geometry = placements.get(source);
  if (!geometry) throw conflictError(`The saved Printed Form has no ${slot.label} signature slot.`);
  return officialPlacement({ ...geometry, label: slot.label });
}

async function supplementalObligation(client, document, user, options = {}) {
  if (!['memo', 'purchaseRequest'].includes(document.document_type) || nativeSigningBlock(document) ||
      !['in_review', 'returned', 'overdue', 'escalated', 'forwarded'].includes(document.status) ||
      !document.workflow_version || document.physical_receipt_gate_handoff_id) return null;

  const step = options.step === undefined
    ? await resolveCurrentWorkflowStepContext(client, { document })
    : options.step;
  if (!step?.workflowStepId || !step.configuredStep || !step.enabled ||
      Number(step.workflowVersion) !== Number(document.workflow_version)) return null;

  const { evaluateStepSignatureFulfillment, normalizeStepSignaturePolicy } = require('./docutrackerPhysicalSignatureService');
  const config = await getRoutingConfig(client, document.document_type, document.workflow_version);
  if (!config) return null;
  const finalStep = !nextStepFromConfig(config, Number(document.current_step || 1));
  const mayorFinal = finalStep && document.document_type === 'memo';
  const policy = normalizeStepSignaturePolicy(step.configuredStep).signature_policy;
  if (!(mayorFinal && policy === 'none') && !['in_app', 'both', 'either'].includes(policy)) return null;

  const actions = options.action ? [options.action] : finalStep ? ['approve'] : ['approve', 'forward'];
  for (const action of actions) {
    if (action === 'forward' && finalStep) continue;
    const args = { action, document, user, config, stepContext: step,
      exactOicOnly: true, lockForShare: options.lockForShare === true };
    const workflowAuthority = await authorizeStepWorkflowAction(client, args);
    if (!workflowAuthority.allowed) continue;
    const signingAuthority = workflowAuthority.oic_designation
      ? await authorizeStepWorkflowAction(client, { ...args, oicActionOverride: 'sign_in_app' })
      : workflowAuthority;
    if (!signingAuthority.allowed ||
        (signingAuthority.oic_designation?.id ?? null) !== (workflowAuthority.oic_designation?.id ?? null)) continue;
    if (mayorFinal && !(await isAuthorizedMayorOrOic(client, {
      document, userId: user.id, action: 'approve', lockForShare: options.lockForShare === true,
      oicDesignation: signingAuthority.oic_designation ?? null,
    }))) continue;

    const oicDesignation = signingAuthority.oic_designation ?? null;
    const signerOfRecord = oicDesignation?.primary_user_id ?? user.id;
    const labels = document.document_type === 'purchaseRequest'
      ? [finalStep ? PURCHASE_APPROVED.label : PURCHASE_REQUESTED.label]
      : mayorFinal ? ['Approved by'] : ['Prepared by', 'Noted by'];
    const candidates = await client.query(
      `SELECT * FROM docutracker_signature_fields
       WHERE document_id = $1 AND page_number = 1 AND assigned_signer_id = $2 AND label = ANY($3::text[])
       ${options.lockForShare ? 'FOR UPDATE' : ''}`,
      [document.id, signerOfRecord, labels]
    );
    if (candidates.rows.length !== 1) continue;
    const original = candidates.rows[0];
    if (!original.signature_asset_id || !original.signed_at || !original.locked_at) continue;

    const fulfillment = await evaluateStepSignatureFulfillment(client, {
      document, stepConfig: step.configuredStep, userId: user.id, isMayorFinal: mayorFinal,
      hasInAppSignedFn: hasUserSignedDocument, oicDesignation,
    });
    if (!fulfillment.available_methods.includes('in_app') || fulfillment.satisfied || fulfillment.in_app_completed) continue;
    return { original, step, oicDesignation, signerOfRecord, action };
  }
  return null;
}

async function signSupplementalObligation(client, document, user, input, obligation, intendedAction) {
  if (!obligation || input.supplemental_original_field_id !== obligation.original.id) {
    throw conflictError('This official slot does not have an unfulfilled supplemental signing obligation. Reload the document.');
  }
  const { original, step, oicDesignation, signerOfRecord, action } = obligation;
  if (input.field_id || input.image_base64 || input.signature_asset_id) {
    throw validationError('Supplemental sign-off uses the selected official slot and your server-verified personal signature.');
  }
  await assertStoredSignature(client, { scope: 'native_document', recordId: document.id, slot: original.id }, original);
  await initializeSigningOccurrence(client, document, step);
  if (!document.current_step_occurrence_id) throw conflictError('The current workflow occurrence could not be resolved.');
  const id = uuidv5(`supplemental:${step.workflowVersion}:${step.workflowStepId}:${document.current_step_occurrence_id}:${signerOfRecord}`, document.id);
  const duplicate = await client.query('SELECT 1 FROM docutracker_signature_fields WHERE id = $1 AND document_id = $2',
    [id, document.id]);
  if (duplicate.rowCount) throw conflictError('The supplemental sign-off for this responsibility was already recorded. Reload the document.');
  const field = {
    id, assigned_signer_id: signerOfRecord, label: SUPPLEMENTAL_FIELD_LABEL,
    page_number: 1, position_x: 0.12, position_y: 0.57, width: 0.50, height: 0.14,
  };
  // These coordinates are local to the separately rendered annex. The audit
  // link, rather than the page number or label, identifies supplemental rows.
  const createField = () => client.query(
    `INSERT INTO docutracker_signature_fields
       (id, document_id, assigned_signer_id, label, page_number, position_x, position_y, width, height, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, document.id, signerOfRecord, field.label, field.page_number, field.position_x, field.position_y,
      field.width, field.height, user.id]
  );
  await signLockedField(client, user, document.id, field, input, {
    createField, step, document, oicDesignation, fulfillsStep: true, intendedAction,
    supplemental: { field_id: id, original_field_id: original.id, responsibility: original.label,
      original_receipt_key: digest(binding({ scope: 'native_document', recordId: document.id, slot: original.id }, original)),
      step_label: step.stepLabel, workflow_action: action },
  });
}

// Call only after checking document-level View or Download permission.
async function listSupplementalSignatures(client, documentId, viewer) {
  const rows = (await client.query(
    `SELECT f.*, ${SUPPLEMENTAL_LINK} AS supplemental,
       e.metadata #>> '{fulfillment,action}' AS signing_action,
       encode(asset.image_bytes, 'base64') AS signature_image_base64, asset.mime_type,
       (receipt.subject_key IS NOT NULL AND original_receipt.subject_key IS NOT NULL AND original.signed_at IS NOT NULL) AS link_verified,
       oic.memo_document_id, oic.memo_source, oic.submitted_by, oic.primary_user_id, oic.alternate_user_id
     FROM docutracker_signature_fields f
     JOIN docutracker_signature_enrollment_events e ON ${SUPPLEMENTAL_JOIN}
     LEFT JOIN docutracker_signature_fields original ON original.document_id = f.document_id
       AND original.id::text = e.metadata #>> '{fulfillment,supplemental,original_field_id}'
       AND original.label = e.metadata #>> '{fulfillment,supplemental,responsibility}'
     JOIN docutracker_signature_assets asset ON asset.id = f.signature_asset_id AND asset.owner_user_id = f.signed_by
     LEFT JOIN signature_integrity_receipts receipt ON receipt.subject_key = e.metadata #>> '{fulfillment,receipt_key}'
       AND receipt.sealed_manifest #>> '{payload,content_digest}' = e.metadata #>> '{fulfillment,content_digest}'
     LEFT JOIN signature_integrity_receipts original_receipt
       ON original_receipt.subject_key = e.metadata #>> '{fulfillment,supplemental,original_receipt_key}'
       AND original_receipt.sealed_manifest #>> '{payload,slot}' = original.id::text
     LEFT JOIN docutracker_oic_designations oic ON oic.id = f.oic_designation_id
     WHERE f.document_id = $1 AND f.signed_at IS NOT NULL
       AND e.actor_id = f.signed_by AND f.id::text = e.metadata #>> '{fulfillment,supplemental,field_id}'
     ORDER BY f.signed_at, f.id`,
    [documentId]
  )).rows;
  const checked = await protectSignatureRows(client, { scope: 'native_document', recordId: documentId }, rows.map((row) => decodeAssetRow(row)));
  return Promise.all(checked.map(async (row) => {
    if (!row.link_verified || row.integrity_status !== 'verified') return { integrity_status: 'invalid' };
    let memo = null;
    const involved = [row.submitted_by, row.primary_user_id, row.alternate_user_id].includes(viewer.id);
    if (row.memo_source && row.oic_memo_number_snapshot && (involved ||
        await canManageOicDesignations(client, viewer) || await canVerifyOicDesignations(client, viewer)) &&
        await canReadDesignationMemo(client, viewer, row)) {
      memo = row.oic_memo_number_snapshot;
    }
    return {
      responsibility: row.supplemental.responsibility,
      integrity_status: row.integrity_status,
      step_label: row.supplemental.step_label,
      signer_name: row.signer_name_snapshot,
      signer_position: row.signer_position_snapshot,
      signed_at: row.signed_at,
      action: row.signing_action,
      acting_capacity: row.acting_capacity_label,
      memo_reference: memo,
      signature_image_base64: row.signature_image_base64,
      mime_type: row.mime_type,
    };
  }));
}

async function insertAndSignField(client, user, document, input, placement, pageCount, options) {
  const assignedSignerId = options.oicDesignation?.primary_user_id || user.id;
  const normalized = normalizeField(
    { ...placement, id: null, assigned_signer_id: assignedSignerId, label: placement.label || 'Signature' },
    pageCount
  );
  const field = {
    id: normalized.id,
    assigned_signer_id: assignedSignerId,
    label: normalized.label,
    page_number: normalized.pageNumber,
    position_x: normalized.x,
    position_y: normalized.y,
    width: normalized.width,
    height: normalized.height,
  };
  const occupied = await client.query(
    `SELECT position_x, position_y, width, height FROM docutracker_signature_fields
     WHERE document_id = $1 AND page_number = $2 AND signed_at IS NOT NULL`,
    [document.id, field.page_number]
  );
  if (occupied.rows.some((row) => rectanglesOverlap(normalized, {
    x: row.position_x, y: row.position_y, width: row.width, height: row.height,
  }))) {
    throw conflictError('The new signature would cover an existing signature. Choose another placement or request a review of the official slot.');
  }
  const createField = () => client.query(
    `INSERT INTO docutracker_signature_fields
       (id, document_id, page_number, position_x, position_y, width, height,
        assigned_signer_id, label, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      field.id, document.id, field.page_number, field.position_x, field.position_y,
      field.width, field.height, assignedSignerId, field.label, user.id,
    ]
  );
  await signLockedField(client, user, document.id, field, input, {
    ...options, document, createField,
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
  assertNativeSigningDocument(document);
  if (!(await canReadBuilder(client, document, user))) {
    throw forbiddenError('You do not have access to this document');
  }
  const documentId = document.id;
  const action = options.intendedAction === 'sign_and_approve' ? 'approve' : 'forward';
  if (oicDesignation) {
    const signing = await authorizeStepWorkflowAction(client, {
      user, document, action, stepContext: options.step, lockForShare: true,
      exactOicOnly: true, oicActionOverride: 'sign_in_app',
    });
    if (!signing.allowed || signing.oic_designation?.id !== oicDesignation.id) {
      throw forbiddenError('Your OIC designation does not permit in-app signing for this workflow step.');
    }
  }
  const supplemental = await supplementalObligation(client, document, user, {
    step: options.step, action, lockForShare: true,
  });
  if (input.supplemental_original_field_id !== undefined) {
    await signSupplementalObligation(client, document, user, input, supplemental, `supplemental_sign_and_${action}`);
    return { applied: true };
  }
  if (supplemental) throw conflictError('Complete Supplemental Sign-off for the occupied official slot.');
  const targetAssignedSignerId = oicDesignation?.primary_user_id || user.id;
  const signOpts = {
    oicDesignation,
    document,
    step: options.step,
    fulfillsStep: true,
    intendedAction: options.intendedAction,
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
    if (fieldIsSigned(field)) throw conflictError('This signature field is already signed');
    const finalMemoField = signatoryRoleForFieldLabel(document.document_type, field.label) === 'memo_approved_by';
    if (options.requiresMayorSignature && !finalMemoField) {
      throw validationError('Use the assigned Approved by field for the final Memorandum signature.');
    }
    if (!options.requiresMayorSignature && finalMemoField) {
      throw forbiddenError('The official Approved by field is reserved for the final Memorandum step.');
    }
    await signLockedField(client, user, documentId, field, input, signOpts);
    return { applied: true };
  }

  const pendingMine = await client.query(
    `SELECT id, label FROM docutracker_signature_fields
     WHERE document_id = $1
       AND assigned_signer_id = $2
       AND (NOT $3::boolean OR (LOWER(BTRIM(COALESCE(label,''))) = 'approved by') = $4::boolean)
       AND signed_at IS NULL
       AND signature_asset_id IS NULL
       AND locked_at IS NULL
     FOR UPDATE`,
    [documentId, targetAssignedSignerId, document.document_type === 'memo', Boolean(options.requiresMayorSignature)]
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
    if (fieldIsSigned(field)) throw conflictError('This signature field is already signed');
    await signLockedField(client, user, documentId, field, input, signOpts);
    return { applied: true };
  }
  const pages = await signingPages(client, documentId);
  const officialSlot = await missingOfficialMemoSlot(client, document, targetAssignedSignerId);
  if (options.requiresMayorSignature && officialSlot?.label !== 'Approved by') {
    throw conflictError('A fresh Approved by signature is required. Request a review if the official field is already signed.');
  }
  let slot = officialSlot?.label === 'Approved by' && !options.requiresMayorSignature ? null : officialSlot;
  if (!slot) {
    if (!oicDesignation && !(await canAddOwnSignatureToDocument(client, { document, user }))) {
      throw forbiddenError('Only a reviewer assigned to the current workflow step can add their signature');
    }
    slot = await emptyPurchaseRequestSlot(client, document);
  }
  if (slot) {
    await insertAndSignField(client, user, document, input,
      await documentOfficialPlacement(client, document, slot), pages.length, signOpts);
    return { applied: true };
  }
  if (document.document_type === 'purchaseRequest') {
    throw conflictError('The official Purchase Request signature slots are occupied. Preserve the existing signatures and request a review of this signing obligation.');
  }

  let placement = input;
  if (document.print_form_selection === 'custom') {
    placement = await documentOfficialPlacement(client, document, { key: 'reviewer', label: 'Signature' });
  } else if (String(document.document_type || '') === 'memo') {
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
      label: 'Signature',
      page_number: MEMO_REVIEWER_SIGNATURE.pageNumber,
      position_x: MEMO_REVIEWER_SIGNATURE.x,
      position_y: MEMO_REVIEWER_SIGNATURE.y,
      width: MEMO_REVIEWER_SIGNATURE.width,
      height: MEMO_REVIEWER_SIGNATURE.height,
    };
  }
  await insertAndSignField(client, user, document, input, placement, pages.length, signOpts);
  return { applied: true };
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
  listSupplementalSignatures,
};
