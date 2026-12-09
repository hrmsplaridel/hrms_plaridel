'use strict';

const { isEmploymentStatusCode } = require('../utils/employeeStatus');

class EmploymentStatusError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'EmploymentStatusError';
    this.statusCode = statusCode;
  }
}

const COLUMNS = 'code, label, kind, allows_return, is_enabled, sort_order';
const fail = (message, statusCode) => { throw new EmploymentStatusError(message, statusCode); };

async function listEmploymentStatuses(db, { includeDisabled = false } = {}) {
  const where = includeDisabled ? '' : 'WHERE is_enabled = true';
  const result = await db.query(
    `SELECT ${COLUMNS} FROM employment_statuses ${where} ORDER BY sort_order, label`
  );
  return result.rows;
}

/** Status the employee may be given; a disabled one is allowed only if already held. */
async function findSelectableEmploymentStatus(db, code, { currentCode = null } = {}) {
  if (!isEmploymentStatusCode(code)) fail('Select a valid employment status');
  const row = (await db.query(
    `SELECT ${COLUMNS} FROM employment_statuses WHERE code = $1`, [code]
  )).rows[0];
  if (!row || (!row.is_enabled && code !== currentCode)) fail('Select a valid employment status');
  return row;
}

function separationReasonCodeFromLabel(label) {
  const slug = String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '').slice(0, 38).replace(/_+$/, '');
  if (!slug) return null;
  const code = /^[a-z]/.test(slug) ? slug : `r_${slug}`;
  return isEmploymentStatusCode(code) ? code : null;
}

function normalizeLabel(label) {
  if (typeof label !== 'string') fail('Reason name is required');
  const value = label.trim().replace(/\s+/g, ' ');
  if (value.length < 2 || value.length > 60) fail('Reason name must be 2 to 60 characters');
  return value;
}

function optionalBoolean(value, field) {
  if (value === undefined) return null;
  if (typeof value !== 'boolean') fail(`${field} must be true or false`);
  return value;
}

function asConflict(error) {
  if (error?.code === '23505') fail('A reason with this name already exists', 409);
  throw error;
}

async function audit(db, actorId, action, row) {
  await db.query(
    `INSERT INTO audit_logs(user_id, action, entity_type, entity_id, details)
     VALUES ($1::uuid, $2, 'employment_status', NULL, $3)`,
    [actorId, action, JSON.stringify(row)]
  );
}

async function createSeparationReason(db, body, actorId) {
  if (!body || typeof body !== 'object') fail('Reason name is required');
  const label = normalizeLabel(body.label);
  const allowsReturn = optionalBoolean(body.allows_return, 'Allows return') ?? true;
  const code = separationReasonCodeFromLabel(label);
  if (!code) fail('Reason name must contain letters or numbers');
  let row;
  try {
    row = (await db.query(
      `INSERT INTO employment_statuses (code, label, kind, allows_return, sort_order)
       VALUES ($1, $2, 'separation', $3,
         (SELECT COALESCE(MAX(sort_order), 0) + 10 FROM employment_statuses))
       RETURNING ${COLUMNS}`,
      [code, label, allowsReturn]
    )).rows[0];
  } catch (error) {
    asConflict(error);
  }
  await audit(db, actorId, 'employment_status_created', row);
  return row;
}

async function updateSeparationReason(db, code, body, actorId) {
  if (!body || typeof body !== 'object') fail('Nothing to update');
  const label = body.label === undefined ? null : normalizeLabel(body.label);
  const allowsReturn = optionalBoolean(body.allows_return, 'Allows return');
  const isEnabled = optionalBoolean(body.is_enabled, 'Enabled');
  const sortOrder = body.sort_order === undefined ? null : body.sort_order;
  if (sortOrder !== null && (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000)) {
    fail('Sort order must be a whole number');
  }
  if (label === null && allowsReturn === null && isEnabled === null && sortOrder === null) {
    fail('Nothing to update');
  }
  if (!isEmploymentStatusCode(code)) fail('Reason not found', 404);
  let row;
  try {
    row = (await db.query(
      `UPDATE employment_statuses
          SET label = COALESCE($2, label),
              allows_return = COALESCE($3, allows_return),
              is_enabled = COALESCE($4, is_enabled),
              sort_order = COALESCE($5, sort_order),
              updated_at = now()
        WHERE code = $1 AND kind = 'separation'
        RETURNING ${COLUMNS}`,
      [code, label, allowsReturn, isEnabled, sortOrder]
    )).rows[0];
  } catch (error) {
    asConflict(error);
  }
  if (!row) fail('Reason not found', 404);
  await audit(db, actorId, 'employment_status_updated', row);
  return row;
}

module.exports = {
  EmploymentStatusError,
  listEmploymentStatuses,
  findSelectableEmploymentStatus,
  separationReasonCodeFromLabel,
  createSeparationReason,
  updateSeparationReason,
};
