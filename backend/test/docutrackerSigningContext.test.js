'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { authorizeSigning, withSigningRequest } = require('../src/services/signatureAuthorization');
const { sealManifest } = require('../src/services/signatureSecurity');
const { authorizeDocuTrackerSigning, signingContext, signaturePlacement } = require('../src/services/docutrackerSigningContext');

const user = { id: randomUUID() };
const documentId = randomUUID();
const designationId = randomUUID();
const specimenId = randomUUID();
const secondEnrollmentId = randomUUID();
const step = { workflowVersion: 4, workflowStepId: randomUUID() };
const occurrence = randomUUID();
const field = { id: randomUUID(), assigned_signer_id: user.id, label: 'Signature',
  page_number: 1, position_x: 0.2, position_y: 0.3, width: 0.3, height: 0.1 };

function fixture(t) {
  const oldKeys = process.env.SIGNATURE_SECURITY_KEYS;
  process.env.SIGNATURE_SECURITY_KEYS = JSON.stringify({ active: 'test', keys: { test: randomBytes(32).toString('base64') } });
  t.after(() => {
    if (oldKeys === undefined) delete process.env.SIGNATURE_SECURITY_KEYS;
    else process.env.SIGNATURE_SECURITY_KEYS = oldKeys;
  });
  const document = { id: documentId, current_step: 1, current_step_occurrence_id: occurrence, status: 'in_review' };
  let title = 'Reviewed title';
  let delegationCurrent = true;
  const used = new Set();
  const db = { async query(sql, params = []) {
    if (sql.includes('signature-integrity-content')) {
      return { rows: [{ content: { id: params[0], title, description: 'Reviewed scope', pages: [], revision: 7 } }] };
    }
    if (sql.includes('clock_timestamp()')) return { rowCount: delegationCurrent ? 1 : 0 };
    if (sql.includes('password_hash FROM users')) {
      return { rows: [{ ...user, is_active: true, employment_status: 'active', auth_version: 1, password_hash: 'fixture' }] };
    }
    if (sql.includes('INSERT INTO signature_authorization_uses')) {
      if (used.has(params[0])) return { rowCount: 0 };
      used.add(params[0]);
      return { rowCount: 1 };
    }
    if (sql.includes('DELETE FROM signature_authorization_uses')) return { rowCount: 0 };
    assert.fail(sql);
  } };
  const req = { user, method: 'POST', originalUrl: `/docutracker/documents/${documentId}/transition`,
    body: { action: 'approve' }, headers: { 'x-signing-request-id': randomUUID() } };
  let challenge;
  const res = { setHeader(key, value) {
    if (key === 'X-Signature-Challenge') challenge = value;
  } };
  const base = {
    document, userId: user.id, step, action: 'sign_and_approve', placement: signaturePlacement(field),
    enrollment: { id: randomUUID(), version_no: 1 }, asset: { id: specimenId, digest: 'same-image' },
  };
  async function execute(overrides = {}) {
    const context = await signingContext(db, { ...base, ...overrides });
    return withSigningRequest(req, res, () => authorizeDocuTrackerSigning(db, user.id, context));
  }
  async function confirm(overrides) {
    await assert.rejects(execute(overrides), { statusCode: 428 });
    req.headers['x-signature-authorization'] = await authorizeSigning(
      db, user, { challenge, password: 'fixture-password' }, async () => true
    );
  }
  return { execute, confirm, req, base, setTitle: (value) => { title = value; }, expireOic: () => { delegationCurrent = false; } };
}

test('native confirmation rejects changes to server-resolved binding despite an identical request', async (t) => {
  const f = fixture(t);
  await f.confirm();
  for (const changes of [
    { document: { ...f.base.document, id: randomUUID() } },
    { action: 'sign_and_forward' },
    { document: { ...f.base.document, current_step_occurrence_id: randomUUID() } },
    { step: { ...step, workflowStepId: randomUUID() } },
    { step: { ...step, workflowVersion: 5 } },
    { placement: signaturePlacement({ ...field, id: randomUUID() }) },
    { placement: signaturePlacement({ ...field, position_x: 0.1 }) },
    { enrollment: { id: secondEnrollmentId, version_no: 2 } },
    { enrollment: null },
  ]) {
    await assert.rejects(f.execute(changes), /document, assignment, or signature enrollment changed/);
  }
  f.setTitle('Changed title');
  await assert.rejects(f.execute(), { statusCode: 403 });
  f.setTitle('Reviewed title');
  await f.execute();
  await assert.rejects(f.execute(), /already been used/);
});

test('delegated placement stays stable across retry and expiration blocks later signing', async (t) => {
  const f = fixture(t);
  const oic = { id: designationId, version_no: 2, primary_user_id: randomUUID() };
  const placement = signaturePlacement(field, true);
  await f.confirm({ placement, oic });
  await assert.rejects(f.execute({ placement: { ...placement, y: 0.9 }, oic }), { statusCode: 403 });
  await assert.rejects(f.execute({ placement, oic: { ...oic, version_no: 3 } }), { statusCode: 403 });
  await assert.rejects(f.execute({ placement, oic: { ...oic, id: randomUUID() } }), { statusCode: 403 });
  await f.execute({ placement: signaturePlacement({ ...field, id: randomUUID() }, true), oic });
  f.expireOic();
  await assert.rejects(f.execute({ placement, oic }), /expired or been revoked/);
});

test('approval-only proof binds confirmed workflow state and expires', async (t) => {
  const f = fixture(t);
  const approval = { action: 'approve', placement: null, enrollment: null, asset: null,
    fulfillment: { in_app_signature: { id: field.id } } };
  await f.confirm(approval);
  await assert.rejects(f.execute({ ...approval, fulfillment: { in_app_signature: { id: randomUUID() } } }), { statusCode: 403 });
  const token = JSON.parse(Buffer.from(f.req.headers['x-signature-authorization'], 'base64url'));
  f.req.headers['x-signature-authorization'] = Buffer.from(JSON.stringify(sealManifest({
    ...token.payload, expires_at: Date.now() - 1,
  }, 'authorization'))).toString('base64url');
  await assert.rejects(f.execute(approval), /expired or the document/);
});
