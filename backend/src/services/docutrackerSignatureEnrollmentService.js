'use strict';

const { v4: uuidv4 } = require('uuid');
const {
  encryptSignature,
  decodeAssetRow,
  digest,
} = require('./signatureSecurity');
const { requireSigningAuthorization } = require('./signatureAuthorization');
const { VERIFY_SIGNATURE_ENROLLMENT_ACTION } = require('./docutrackerSystemAccessActions');
const { writeGovernanceAudit } = require('./docutrackerGovernanceAudit');
const { sameEntityId } = require('../utils/sameEntityId');

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg']);
const ENFORCEMENT_MODES = new Set(['off', 'warn', 'enforce']);
const VERIFICATION_METHODS = new Set([
  'in_person_id',
  'hr_signature_card',
  'official_id_record',
  'department_head_attestation',
]);

function serviceError(code, message, status) {
  const err = new Error(message);
  err.code = code;
  if (status) err.status = status;
  return err;
}

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

function decodeSignatureImage(imageBase64, mimeType) {
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw serviceError('VALIDATION', 'Signature image must be PNG or JPEG.', 400);
  }
  const raw = String(imageBase64 || '').trim().replace(/^data:image\/[^;]+;base64,/, '');
  if (!raw) throw serviceError('VALIDATION', 'Signature image is required.', 400);
  const bytes = Buffer.from(raw, 'base64');
  if (!bytes.length || bytes.length > MAX_SIGNATURE_BYTES) {
    throw serviceError('VALIDATION', 'Signature image must be between 1 byte and 2 MB.', 400);
  }
  if (mimeType === 'image/png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (bytes.length < 8 || !bytes.subarray(0, 8).equals(pngSig)) {
      throw serviceError('VALIDATION', 'Invalid PNG signature image.', 400);
    }
  } else if (mimeType === 'image/jpeg') {
    if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
      throw serviceError('VALIDATION', 'Invalid JPEG signature image.', 400);
    }
  }
  return bytes;
}

/**
 * Checks whether Migration 43 tables exist on the active database connection.
 */
async function hasSignatureEnrollmentSchema(db) {
  try {
    const res = await db.query(
      `SELECT to_regclass('public.docutracker_signature_enrollments') IS NOT NULL AS ready`
    );
    return res.rows?.[0]?.ready === true;
  } catch (_) {
    return false;
  }
}

async function assertActiveUser(db, userId) {
  if (!isUuid(userId)) {
    throw serviceError('FORBIDDEN', 'An active employee account is required.', 403);
  }
  const res = await db.query(
    `SELECT u.id, u.full_name, u.role, COALESCE(u.is_active, true) AS is_active,
            COALESCE(u.employment_status, 'active') AS employment_status
     FROM users u
     WHERE u.id = $1::uuid
     LIMIT 1`,
    [userId]
  );
  const row = res.rows?.[0];
  if (!row || row.is_active !== true || String(row.employment_status || 'active').toLowerCase() !== 'active') {
    throw serviceError('FORBIDDEN', 'An active employee account is required.', 403);
  }
  return row;
}

/**
 * Verifier permission check using docutracker_permissions precedence.
 * Administrator status alone NEVER bypasses this check.
 */
async function canVerifySignatureEnrollment(db, user) {
  if (!user?.id || !isUuid(user.id)) return false;
  try {
    await assertActiveUser(db, user.id);
  } catch (_) {
    return false;
  }
  const workflow = require('./docutrackerWorkflowService');
  const rows = await workflow.fetchPermissionRows(db, {
    role: user.role,
    userId: user.id,
    documentType: '*',
    action: VERIFY_SIGNATURE_ENROLLMENT_ACTION,
  });
  const decision = workflow.resolvePermissionDecisionFromRows(rows, {
    userId: user.id,
    roleIds: workflow.getRoleVariants(user.role),
    documentType: '*',
  });
  return decision === true;
}

async function listAuthorizedVerifierIds(db, excludeUserId = null) {
  const res = await db.query(
    `SELECT u.id, u.role
     FROM users u
     WHERE COALESCE(u.is_active, true) = true
       AND COALESCE(u.employment_status, 'active') = 'active'
       AND EXISTS (
         SELECT 1
         FROM docutracker_permissions p
         WHERE p.action = $1
           AND p.granted = true
           AND (
             p.user_id = u.id
             OR (p.role_id IS NOT NULL AND lower(p.role_id) = lower(COALESCE(u.role, '')))
           )
       )`,
    [VERIFY_SIGNATURE_ENROLLMENT_ACTION]
  );
  const ids = [];
  for (const row of res.rows || []) {
    if (excludeUserId && sameEntityId(row.id, excludeUserId)) continue;
    if (await canVerifySignatureEnrollment(db, { id: row.id, role: row.role })) {
      ids.push(row.id);
    }
  }
  return ids;
}

async function getEnrollmentSettings(db) {
  if (!(await hasSignatureEnrollmentSchema(db))) {
    return {
      schema_ready: false,
      enforcement_mode: 'off',
      allow_uploaded_enrollment: false,
      updated_by: null,
      updated_at: null,
    };
  }
  const res = await db.query(
    `SELECT enforcement_mode, allow_uploaded_enrollment, updated_by, updated_at
     FROM docutracker_signature_enrollment_settings
     WHERE id = true
     LIMIT 1`
  );
  const row = res.rows?.[0];
  return {
    schema_ready: true,
    enforcement_mode: row?.enforcement_mode || 'warn',
    allow_uploaded_enrollment: row?.allow_uploaded_enrollment === true,
    updated_by: row?.updated_by || null,
    updated_at: row?.updated_at || null,
  };
}

// Document signing locks the document and field first. Every enrollment mutation
// and signing transaction then locks the employee before reading enrollment rows.
// The employee row exists even before a first enrollment can be activated.
async function lockSignatureEmployee(client, userId) {
  await client.query('SELECT id FROM users WHERE id = $1::uuid FOR NO KEY UPDATE', [userId]);
}

async function updateEnrollmentSettings(pool, user, input = {}) {
  if (user?.role !== 'admin') {
    throw serviceError('FORBIDDEN', 'Only an administrator can update signature enrollment rollout settings.', 403);
  }
  if (!(await hasSignatureEnrollmentSchema(pool))) {
    throw serviceError('UNAVAILABLE', 'Signature enrollment schema (Migration 43) is not activated yet.', 503);
  }
  const mode = String(input.enforcement_mode || '').trim().toLowerCase();
  if (!ENFORCEMENT_MODES.has(mode)) {
    throw serviceError('VALIDATION', "enforcement_mode must be 'off', 'warn', or 'enforce'.", 400);
  }
  const allowUploaded = input.allow_uploaded_enrollment === true;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const prev = await getEnrollmentSettings(client);
    const updated = await client.query(
      `INSERT INTO docutracker_signature_enrollment_settings
         (id, enforcement_mode, allow_uploaded_enrollment, updated_by, updated_at)
       VALUES (true, $1, $2, $3::uuid, now())
       ON CONFLICT (id) DO UPDATE
       SET enforcement_mode = EXCLUDED.enforcement_mode,
           allow_uploaded_enrollment = EXCLUDED.allow_uploaded_enrollment,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()
       RETURNING enforcement_mode, allow_uploaded_enrollment, updated_by, updated_at`,
      [mode, allowUploaded, user.id]
    );
    await appendEnrollmentEvent(client, {
      enrollmentId: null,
      userId: user.id,
      eventType: 'settings_updated',
      actorId: user.id,
      remarks: `Updated signature enrollment mode: ${prev.enforcement_mode} -> ${mode}`,
      metadata: {
        previous_mode: prev.enforcement_mode,
        enforcement_mode: mode,
        allow_uploaded_enrollment: allowUploaded,
      },
    });
    await writeGovernanceAudit(client, {
      category: 'signatures',
      action: 'signature_enrollment_settings_updated',
      actor: user,
      targetType: 'signature_enrollment_settings',
      before: {
        enforcement_mode: prev.enforcement_mode,
        allow_uploaded_enrollment: prev.allow_uploaded_enrollment,
      },
      after: {
        enforcement_mode: mode,
        allow_uploaded_enrollment: allowUploaded,
      },
    });
    await client.query('COMMIT');
    return {
      schema_ready: true,
      ...updated.rows[0],
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function appendEnrollmentEvent(client, {
  enrollmentId = null,
  userId,
  eventType,
  actorId = null,
  documentId = null,
  remarks = null,
  metadata = {},
}) {
  await client.query(
    `INSERT INTO docutracker_signature_enrollment_events
       (enrollment_id, user_id, event_type, actor_id, document_id, remarks, metadata)
     VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6, $7::jsonb)`,
    [
      enrollmentId,
      userId,
      eventType,
      actorId,
      documentId,
      remarks ? String(remarks).trim().slice(0, 500) : null,
      JSON.stringify(metadata && typeof metadata === 'object' ? metadata : {}),
    ]
  );
}

async function insertEnrollmentNotification(client, { userId, type, eventKey, title, body }) {
  if (!isUuid(userId)) return;
  await client.query(
    `INSERT INTO docutracker_notifications
       (document_id, user_id, type, event_key, title, body)
     VALUES (NULL, $1::uuid, $2, $3, $4, $5)
     ON CONFLICT (user_id, type, event_key)
     WHERE document_id IS NULL AND event_key IS NOT NULL
     DO NOTHING`,
    [userId, type, eventKey, title, body]
  );
}

function formatEnrollmentRow(row, { includeImage = false } = {}) {
  if (!row) return null;
  let imageBase64 = null;
  if (includeImage && row.image_base64) {
    const decoded = decodeAssetRow(
      {
        id: row.asset_id,
        owner_user_id: row.user_id,
        mime_type: row.mime_type,
        image_base64: row.image_base64,
      },
      'image_base64'
    );
    imageBase64 = decoded.image_base64 || null;
  }
  return {
    id: row.id,
    user_id: row.user_id,
    version_no: Number(row.version_no),
    asset_id: row.asset_id,
    mime_type: row.mime_type || 'image/png',
    source_type: row.source_type || 'drawn',
    status: row.status,
    is_replacement: row.is_replacement === true,
    replaces_enrollment_id: row.replaces_enrollment_id || null,
    request_reason: row.request_reason || null,
    requested_at: row.requested_at || null,
    verified_by: row.verified_by || null,
    verified_by_name: row.verified_by_name || null,
    verified_at: row.verified_at || null,
    verification_method: row.verification_method || null,
    verification_remarks: row.verification_remarks || null,
    rejected_by: row.rejected_by || null,
    rejected_by_name: row.rejected_by_name || null,
    rejected_at: row.rejected_at || null,
    rejection_reason: row.rejection_reason || null,
    activated_at: row.activated_at || null,
    superseded_at: row.superseded_at || null,
    superseded_by_enrollment_id: row.superseded_by_enrollment_id || null,
    revoked_at: row.revoked_at || null,
    revoked_by: row.revoked_by || null,
    revoked_by_name: row.revoked_by_name || null,
    revocation_reason: row.revocation_reason || null,
    employee_name: row.employee_name || null,
    employee_department: row.employee_department || null,
    employee_position: row.employee_position || null,
    ...(includeImage ? { image_base64: imageBase64 } : {}),
  };
}

/**
 * Returns the authenticated employee's personal signature enrollment status,
 * active/pending specimens, and version history.
 */
async function getMyEnrollmentState(pool, user) {
  await assertActiveUser(pool, user.id);
  const settings = await getEnrollmentSettings(pool);
  const canVerify = await canVerifySignatureEnrollment(pool, user);
  if (!settings.schema_ready) {
    return {
      schema_ready: false,
      enforcement_mode: 'off',
      allow_uploaded_enrollment: false,
      status: 'not_enrolled',
      can_verify: canVerify,
      active: null,
      pending: null,
      latest_terminal: null,
      history: [],
    };
  }
  const res = await pool.query(
    `SELECT e.*,
            a.mime_type,
            a.source_type,
            encode(a.image_bytes, 'base64') AS image_base64,
            vb.full_name AS verified_by_name,
            rb.full_name AS rejected_by_name,
            rv.full_name AS revoked_by_name
     FROM docutracker_signature_enrollments e
     JOIN docutracker_signature_assets a ON a.id = e.asset_id
     LEFT JOIN users vb ON vb.id = e.verified_by
     LEFT JOIN users rb ON rb.id = e.rejected_by
     LEFT JOIN users rv ON rv.id = e.revoked_by
     WHERE e.user_id = $1::uuid
     ORDER BY e.version_no DESC`,
    [user.id]
  );
  const rows = res.rows || [];
  const activeRow = rows.find((r) => r.status === 'active') || null;
  const pendingRow = rows.find((r) => r.status === 'pending_verification') || null;
  const latestTerminalRow =
    rows.find((r) => r.status === 'revoked' || r.status === 'rejected') || null;

  let summaryStatus = 'not_enrolled';
  if (activeRow && pendingRow) {
    summaryStatus = 'replacement_pending';
  } else if (activeRow) {
    summaryStatus = 'active';
  } else if (pendingRow) {
    summaryStatus = 'pending_verification';
  } else if (latestTerminalRow?.status === 'revoked') {
    summaryStatus = 'revoked';
  } else if (latestTerminalRow?.status === 'rejected') {
    summaryStatus = 'rejected';
  }

  return {
    schema_ready: true,
    enforcement_mode: settings.enforcement_mode,
    allow_uploaded_enrollment: settings.allow_uploaded_enrollment,
    status: summaryStatus,
    can_verify: canVerify,
    active: formatEnrollmentRow(activeRow, { includeImage: true }),
    pending: formatEnrollmentRow(pendingRow, { includeImage: true }),
    latest_terminal: formatEnrollmentRow(latestTerminalRow, { includeImage: false }),
    history: rows.map((r) => formatEnrollmentRow(r, { includeImage: false })),
  };
}

/**
 * Enrolls an employee's initial personal signature or requests a controlled
 * replacement. Requires password re-authentication bound to the specimen digest.
 */
async function submitEnrollment(pool, user, input = {}) {
  const account = await assertActiveUser(pool, user.id);
  if (!(await hasSignatureEnrollmentSchema(pool))) {
    throw serviceError('UNAVAILABLE', 'Signature enrollment schema (Migration 43) is not activated yet.', 503);
  }
  const settings = await getEnrollmentSettings(pool);

  const mimeType = String(input.mime_type || 'image/png').trim().toLowerCase();
  const sourceType = String(input.source_type || 'drawn').trim().toLowerCase();
  if (sourceType !== 'drawn' && sourceType !== 'uploaded') {
    throw serviceError('VALIDATION', 'Signature source must be drawn or uploaded.', 400);
  }
  if (sourceType === 'uploaded' && !settings.allow_uploaded_enrollment) {
    throw serviceError(
      'VALIDATION',
      'Uploaded signature images are disabled for enrollment. Draw your personal signature directly.',
      400
    );
  }
  const imageBytes = decodeSignatureImage(input.image_base64, mimeType);
  const imageDigest = digest(imageBytes);
  const requestReason = String(input.request_reason || '').trim() || null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Serialize concurrent enrollment/replacement requests per employee.
    await lockSignatureEmployee(client, user.id);

    // Lock this employee's enrollment rows to serialize concurrent enrollment attempts.
    const existingRes = await client.query(
      `SELECT id, version_no, status
       FROM docutracker_signature_enrollments
       WHERE user_id = $1::uuid
       ORDER BY version_no DESC
       FOR UPDATE`,
      [user.id]
    );
    const existingRows = existingRes.rows || [];
    const pendingRow = existingRows.find((r) => r.status === 'pending_verification') || null;
    if (pendingRow) {
      throw serviceError(
        'CONFLICT',
        'You already have a signature enrollment awaiting verification. Wait for verification or withdraw it first.',
        409
      );
    }

    const activeRow = existingRows.find((r) => r.status === 'active') || null;
    const isReplacement = Boolean(activeRow);
    if (isReplacement && (!requestReason || requestReason.length < 3 || requestReason.length > 500)) {
      throw serviceError(
        'VALIDATION',
        'Provide a reason (3–500 characters) for requesting a signature replacement.',
        400
      );
    }
    if (requestReason && (requestReason.length < 3 || requestReason.length > 500)) {
      throw serviceError('VALIDATION', 'Enrollment reason must be between 3 and 500 characters.', 400);
    }

    // Password re-authentication bound to the exact specimen & enrollment intent.
    await requireSigningAuthorization(
      client,
      user.id,
      digest({
        scope: 'signature_enrollment',
        action: isReplacement ? 'replace' : 'enroll',
        user_id: String(user.id),
        image_digest: imageDigest,
        replaces_enrollment_id: activeRow?.id || null,
      })
    );

    const nextVersion = existingRows.length ? Number(existingRows[0].version_no) + 1 : 1;
    const assetId = uuidv4();
    const encrypted = encryptSignature(imageBytes, {
      assetId,
      ownerId: user.id,
      mimeType,
    });

    await client.query(
      `INSERT INTO docutracker_signature_assets
         (id, owner_user_id, image_bytes, mime_type, source_type, display_name, is_saved)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, false)`,
      [
        assetId,
        user.id,
        encrypted,
        mimeType,
        sourceType,
        `Personal signature v${nextVersion}`,
      ]
    );

    const insRes = await client.query(
      `INSERT INTO docutracker_signature_enrollments
         (user_id, version_no, asset_id, status, is_replacement,
          replaces_enrollment_id, request_reason)
       VALUES ($1::uuid, $2, $3::uuid, 'pending_verification', $4, $5::uuid, $6)
       RETURNING *`,
      [
        user.id,
        nextVersion,
        assetId,
        isReplacement,
        activeRow?.id || null,
        requestReason,
      ]
    );
    const created = insRes.rows[0];

    await appendEnrollmentEvent(client, {
      enrollmentId: created.id,
      userId: user.id,
      eventType: isReplacement ? 'replacement_requested' : 'enrolled',
      actorId: user.id,
      remarks: requestReason || 'Initial personal signature enrollment submitted.',
      metadata: {
        version_no: nextVersion,
        is_replacement: isReplacement,
        replaces_enrollment_id: activeRow?.id || null,
        source_type: sourceType,
        image_digest: imageDigest,
      },
    });

    const verifierIds = await listAuthorizedVerifierIds(client, user.id);
    for (const verifierId of verifierIds) {
      await insertEnrollmentNotification(client, {
        userId: verifierId,
        type: 'signature_enrollment_pending',
        eventKey: `sig_enroll_pending:${created.id}:${verifierId}`,
        title: isReplacement
          ? 'Signature replacement pending verification'
          : 'New signature enrollment pending verification',
        body: `${account.full_name || 'An employee'} submitted personal signature v${nextVersion} for verification.`,
      });
    }

    await client.query('COMMIT');
    return formatEnrollmentRow(
      {
        ...created,
        mime_type: mimeType,
        source_type: sourceType,
        image_base64: encrypted.toString('base64'),
      },
      { includeImage: true }
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (
      err?.code === '23505' &&
      (String(err?.constraint || '').includes('one_pending') ||
        String(err?.constraint || '').includes('user_id_version_no'))
    ) {
      throw serviceError(
        'CONFLICT',
        'A signature enrollment request is already pending verification.',
        409
      );
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Lists pending (and optional recent decided) enrollments for an authorized verifier.
 */
async function listVerificationQueue(pool, verifier, { status = 'pending_verification', limit = 50 } = {}) {
  await assertActiveUser(pool, verifier.id);
  const authorized = await canVerifySignatureEnrollment(pool, verifier);
  if (!authorized) {
    if (await hasSignatureEnrollmentSchema(pool)) {
      await appendEnrollmentEvent(pool, {
        userId: verifier.id,
        eventType: 'unauthorized_attempt',
        actorId: verifier.id,
        remarks: 'Attempted to access signature verification queue without permission.',
        metadata: { operation: 'list_queue' },
      }).catch(() => {});
    }
    throw serviceError(
      'FORBIDDEN',
      'You are not authorized to verify personal signature enrollments.',
      403
    );
  }
  if (!(await hasSignatureEnrollmentSchema(pool))) {
    return [];
  }
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
  const filterStatus = status === 'all' ? null : String(status || 'pending_verification').trim();
  const params = [];
  const where = [];
  if (filterStatus) {
    params.push(filterStatus);
    where.push(`e.status = $${params.length}`);
  }
  params.push(safeLimit);

  const res = await pool.query(
    `SELECT e.*,
            a.mime_type,
            a.source_type,
            encode(a.image_bytes, 'base64') AS image_base64,
            u.full_name AS employee_name,
            d.name AS employee_department,
            p.name AS employee_position,
            vb.full_name AS verified_by_name,
            rb.full_name AS rejected_by_name,
            rv.full_name AS revoked_by_name
     FROM docutracker_signature_enrollments e
     JOIN docutracker_signature_assets a ON a.id = e.asset_id
     JOIN users u ON u.id = e.user_id
     LEFT JOIN LATERAL (
       SELECT a1.department_id, a1.position_id
       FROM assignments a1
       WHERE a1.employee_id = u.id
         AND COALESCE(a1.is_active, true) = true
         AND a1.effective_from <= CURRENT_DATE
         AND (a1.effective_to IS NULL OR a1.effective_to >= CURRENT_DATE)
       ORDER BY a1.effective_from DESC
       LIMIT 1
     ) cur_a ON true
     LEFT JOIN departments d ON d.id = cur_a.department_id
     LEFT JOIN positions p ON p.id = cur_a.position_id
     LEFT JOIN users vb ON vb.id = e.verified_by
     LEFT JOIN users rb ON rb.id = e.rejected_by
     LEFT JOIN users rv ON rv.id = e.revoked_by
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY CASE WHEN e.status = 'pending_verification' THEN 0 ELSE 1 END,
              e.requested_at ASC
     LIMIT $${params.length}`,
    params
  );

  return (res.rows || []).map((row) => ({
    ...formatEnrollmentRow(row, { includeImage: true }),
    can_verify_this: !sameEntityId(row.user_id, verifier.id),
  }));
}

/**
 * Verifies and atomically activates a pending personal signature enrollment,
 * superseding any previously active version for that employee.
 */
async function verifyEnrollment(pool, verifier, enrollmentId, input = {}) {
  const verifierAccount = await assertActiveUser(pool, verifier.id);
  if (!isUuid(enrollmentId)) {
    throw serviceError('NOT_FOUND', 'Signature enrollment not found.', 404);
  }
  const authorized = await canVerifySignatureEnrollment(pool, verifier);
  if (!authorized) {
    if (await hasSignatureEnrollmentSchema(pool)) {
      await appendEnrollmentEvent(pool, {
        userId: verifier.id,
        eventType: 'unauthorized_attempt',
        actorId: verifier.id,
        remarks: 'Attempted to verify a signature enrollment without permission.',
        metadata: { operation: 'verify', enrollment_id: enrollmentId },
      }).catch(() => {});
    }
    throw serviceError(
      'FORBIDDEN',
      'You are not authorized to verify personal signature enrollments.',
      403
    );
  }

  const method = String(input.verification_method || '').trim().toLowerCase();
  if (!VERIFICATION_METHODS.has(method)) {
    throw serviceError(
      'VALIDATION',
      'Select a valid identity verification method before approving.',
      400
    );
  }
  const remarks = String(input.verification_remarks || '').trim() || null;
  if (remarks && remarks.length > 500) {
    throw serviceError('VALIDATION', 'Verification remarks must be 500 characters or fewer.', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const peek = await client.query(
      `SELECT id, user_id FROM docutracker_signature_enrollments WHERE id = $1::uuid`,
      [enrollmentId]
    );
    if (!peek.rowCount) {
      throw serviceError('NOT_FOUND', 'Signature enrollment not found.', 404);
    }
    const targetUserId = peek.rows[0].user_id;

    if (sameEntityId(targetUserId, verifier.id)) {
      await appendEnrollmentEvent(client, {
        enrollmentId,
        userId: targetUserId,
        eventType: 'unauthorized_attempt',
        actorId: verifier.id,
        remarks: 'Blocked self-verification attempt.',
        metadata: { operation: 'self_verify' },
      });
      await client.query('COMMIT');
      throw serviceError(
        'FORBIDDEN',
        'You cannot verify your own personal signature. Another authorized officer must verify it.',
        403
      );
    }

    // Lock all enrollment rows for targetUserId to guarantee atomic single-active transition.
    await lockSignatureEmployee(client, targetUserId);
    const lockedRes = await client.query(
      `SELECT *
       FROM docutracker_signature_enrollments
       WHERE user_id = $1::uuid
       ORDER BY version_no ASC
       FOR UPDATE`,
      [targetUserId]
    );
    const target = lockedRes.rows.find((r) => sameEntityId(r.id, enrollmentId));
    if (!target || target.status !== 'pending_verification') {
      throw serviceError('CONFLICT', 'This signature enrollment is no longer pending verification.', 409);
    }

    const previousActive = lockedRes.rows.find((r) => r.status === 'active') || null;
    if (previousActive) {
      await client.query(
        `UPDATE docutracker_signature_enrollments
         SET status = 'superseded',
             superseded_at = now(),
             superseded_by_enrollment_id = $2::uuid,
             updated_at = now()
         WHERE id = $1::uuid AND status = 'active'`,
        [previousActive.id, target.id]
      );
      await appendEnrollmentEvent(client, {
        enrollmentId: previousActive.id,
        userId: targetUserId,
        eventType: 'superseded',
        actorId: verifier.id,
        remarks: `Superseded by verified signature v${target.version_no}.`,
        metadata: {
          superseded_by_enrollment_id: target.id,
          new_version_no: Number(target.version_no),
        },
      });
    }

    const activatedRes = await client.query(
      `UPDATE docutracker_signature_enrollments
       SET status = 'active',
           verified_by = $2::uuid,
           verified_at = now(),
           activated_at = now(),
           verification_method = $3,
           verification_remarks = $4,
           updated_at = now()
       WHERE id = $1::uuid AND status = 'pending_verification'
       RETURNING *`,
      [target.id, verifier.id, method, remarks]
    );
    const activated = activatedRes.rows[0];

    await appendEnrollmentEvent(client, {
      enrollmentId: activated.id,
      userId: targetUserId,
      eventType: 'verified_activated',
      actorId: verifier.id,
      remarks: remarks || `Verified via ${method}.`,
      metadata: {
        version_no: Number(activated.version_no),
        verification_method: method,
        superseded_enrollment_id: previousActive?.id || null,
      },
    });

    await insertEnrollmentNotification(client, {
      userId: targetUserId,
      type: 'signature_enrollment_verified',
      eventKey: `sig_enroll_verified:${activated.id}`,
      title: 'Personal signature verified',
      body: `Your personal signature (v${activated.version_no}) was verified by ${verifierAccount.full_name || 'an authorized officer'} and is now active for signing.`,
    });

    await client.query('COMMIT');
    return formatEnrollmentRow(
      { ...activated, verified_by_name: verifierAccount.full_name },
      { includeImage: false }
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err?.code === '23505' && String(err?.constraint || '').includes('one_active')) {
      throw serviceError('CONFLICT', 'Another signature version was activated concurrently. Refresh and retry.', 409);
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Rejects a pending personal signature enrollment without altering any active version.
 */
async function rejectEnrollment(pool, verifier, enrollmentId, input = {}) {
  const verifierAccount = await assertActiveUser(pool, verifier.id);
  if (!isUuid(enrollmentId)) {
    throw serviceError('NOT_FOUND', 'Signature enrollment not found.', 404);
  }
  const authorized = await canVerifySignatureEnrollment(pool, verifier);
  if (!authorized) {
    throw serviceError(
      'FORBIDDEN',
      'You are not authorized to reject personal signature enrollments.',
      403
    );
  }
  const reason = String(input.rejection_reason || '').trim();
  if (reason.length < 3 || reason.length > 500) {
    throw serviceError('VALIDATION', 'Provide a rejection reason (3–500 characters).', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lockedRes = await client.query(
      `SELECT * FROM docutracker_signature_enrollments WHERE id = $1::uuid FOR UPDATE`,
      [enrollmentId]
    );
    const target = lockedRes.rows[0];
    if (!target) throw serviceError('NOT_FOUND', 'Signature enrollment not found.', 404);
    if (sameEntityId(target.user_id, verifier.id)) {
      throw serviceError('FORBIDDEN', 'You cannot reject your own signature enrollment; use withdraw/revoke instead.', 403);
    }
    if (target.status !== 'pending_verification') {
      throw serviceError('CONFLICT', 'This signature enrollment is no longer pending verification.', 409);
    }

    const upd = await client.query(
      `UPDATE docutracker_signature_enrollments
       SET status = 'rejected',
           rejected_by = $2::uuid,
           rejected_at = now(),
           rejection_reason = $3,
           updated_at = now()
       WHERE id = $1::uuid AND status = 'pending_verification'
       RETURNING *`,
      [target.id, verifier.id, reason]
    );

    await appendEnrollmentEvent(client, {
      enrollmentId: target.id,
      userId: target.user_id,
      eventType: 'rejected',
      actorId: verifier.id,
      remarks: reason,
      metadata: { version_no: Number(target.version_no) },
    });

    await insertEnrollmentNotification(client, {
      userId: target.user_id,
      type: 'signature_enrollment_rejected',
      eventKey: `sig_enroll_rejected:${target.id}`,
      title: 'Personal signature enrollment returned',
      body: `Your personal signature submission (v${target.version_no}) was not approved: ${reason}`,
    });

    await client.query('COMMIT');
    return formatEnrollmentRow(
      { ...upd.rows[0], rejected_by_name: verifierAccount.full_name },
      { includeImage: false }
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Revokes an active or pending enrollment (self-revocation with password
 * confirmation, or verifier-initiated revocation for suspected compromise).
 * Never alters historical signed documents.
 */
async function revokeEnrollment(pool, actor, enrollmentId, input = {}) {
  const actorAccount = await assertActiveUser(pool, actor.id);
  const reason = String(input.revocation_reason || '').trim();
  if (reason.length < 3 || reason.length > 500) {
    throw serviceError('VALIDATION', 'Provide a revocation reason (3–500 characters).', 400);
  }
  if (!(await hasSignatureEnrollmentSchema(pool))) {
    throw serviceError('UNAVAILABLE', 'Signature enrollment schema (Migration 43) is not activated yet.', 503);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let target;
    if (enrollmentId && isUuid(enrollmentId)) {
      const owner = await client.query(
        'SELECT user_id FROM docutracker_signature_enrollments WHERE id = $1::uuid',
        [enrollmentId]
      );
      if (!owner.rows[0]) throw serviceError('NOT_FOUND', 'Signature enrollment not found.', 404);
      await lockSignatureEmployee(client, owner.rows[0].user_id);
      const res = await client.query(
        `SELECT * FROM docutracker_signature_enrollments WHERE id = $1::uuid FOR UPDATE`,
        [enrollmentId]
      );
      target = res.rows[0] || null;
    } else {
      await lockSignatureEmployee(client, actor.id);
      const res = await client.query(
        `SELECT *
         FROM docutracker_signature_enrollments
         WHERE user_id = $1::uuid
           AND status IN ('active', 'pending_verification')
         ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, version_no DESC
         LIMIT 1
         FOR UPDATE`,
        [actor.id]
      );
      target = res.rows[0] || null;
    }

    if (!target) {
      throw serviceError('NOT_FOUND', 'No active or pending signature enrollment was found to revoke.', 404);
    }
    if (!['active', 'pending_verification'].includes(target.status)) {
      throw serviceError('CONFLICT', 'This signature enrollment is already closed.', 409);
    }

    const isSelf = sameEntityId(target.user_id, actor.id);
    if (!isSelf) {
      const canVerify = await canVerifySignatureEnrollment(client, actor);
      if (!canVerify) {
        await appendEnrollmentEvent(client, {
          enrollmentId: target.id,
          userId: target.user_id,
          eventType: 'unauthorized_attempt',
          actorId: actor.id,
          remarks: 'Attempted to revoke another employee\'s signature without permission.',
          metadata: { operation: 'revoke' },
        });
        await client.query('COMMIT');
        throw serviceError('FORBIDDEN', 'You are not authorized to revoke this signature enrollment.', 403);
      }
    } else {
      await requireSigningAuthorization(
        client,
        actor.id,
        digest({
          scope: 'signature_enrollment',
          action: 'revoke',
          user_id: String(actor.id),
          enrollment_id: String(target.id),
        })
      );
    }

    const upd = await client.query(
      `UPDATE docutracker_signature_enrollments
       SET status = 'revoked',
           revoked_by = $2::uuid,
           revoked_at = now(),
           revocation_reason = $3,
           updated_at = now()
       WHERE id = $1::uuid AND status IN ('active', 'pending_verification')
       RETURNING *`,
      [target.id, actor.id, reason]
    );

    await appendEnrollmentEvent(client, {
      enrollmentId: target.id,
      userId: target.user_id,
      eventType: 'revoked',
      actorId: actor.id,
      remarks: reason,
      metadata: {
        version_no: Number(target.version_no),
        previous_status: target.status,
        self_revoked: isSelf,
      },
    });

    if (!isSelf) {
      await insertEnrollmentNotification(client, {
        userId: target.user_id,
        type: 'signature_enrollment_revoked',
        eventKey: `sig_enroll_revoked:${target.id}`,
        title: 'Personal signature revoked',
        body: `Your personal signature (v${target.version_no}) was revoked by ${actorAccount.full_name || 'an authorized officer'}: ${reason}. Enroll a new signature before signing documents.`,
      });
    }

    await client.query('COMMIT');
    return formatEnrollmentRow(
      { ...upd.rows[0], revoked_by_name: actorAccount.full_name },
      { includeImage: false }
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Resolves the employee's verified active enrollment inside an open signing transaction.
 */
async function resolveActiveEnrollmentForSigning(client, userId) {
  const settings = await getEnrollmentSettings(client);
  if (!settings.schema_ready) {
    return {
      schema_ready: settings.schema_ready,
      enforcement_mode: settings.enforcement_mode,
      active_enrollment: null,
      has_revoked_without_active: false,
    };
  }
  await lockSignatureEmployee(client, userId);
  const res = await client.query(
    `SELECT e.id, e.user_id, e.version_no, e.asset_id, e.status,
            a.mime_type, a.source_type
     FROM docutracker_signature_enrollments e
     JOIN docutracker_signature_assets a ON a.id = e.asset_id AND a.owner_user_id = e.user_id
     WHERE e.user_id = $1::uuid
     ORDER BY e.version_no DESC`,
    [userId]
  );
  const rows = res.rows || [];
  const active = rows.find((r) => r.status === 'active') || null;
  const hasRevokedWithoutActive = !active && rows.some((row) => row.status === 'revoked');
  return {
    schema_ready: true,
    enforcement_mode: settings.enforcement_mode,
    active_enrollment: active,
    has_revoked_without_active: hasRevokedWithoutActive,
  };
}

module.exports = {
  ENFORCEMENT_MODES,
  VERIFICATION_METHODS,
  hasSignatureEnrollmentSchema,
  canVerifySignatureEnrollment,
  getEnrollmentSettings,
  updateEnrollmentSettings,
  getMyEnrollmentState,
  submitEnrollment,
  listVerificationQueue,
  verifyEnrollment,
  rejectEnrollment,
  revokeEnrollment,
  resolveActiveEnrollmentForSigning,
  appendEnrollmentEvent,
};
