'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const bcrypt = require('bcrypt');
const signing = require('../../src/services/signatureAuthorization');

const password = randomBytes(20).toString('hex');
const keyrings = new Map();

async function prepareDisposableSigning(client, { baselineInstalled = false } = {}) {
  const identity = (await client.query('SELECT current_database() AS name')).rows[0].name;
  assert.match(identity, /^hrms_docutracker_(?:dynsig|external|extreg|recovery|phaseb)_[a-f0-9]{16}$/);
  if (!keyrings.has(identity)) {
    keyrings.set(identity, JSON.stringify({
      active: 'fixture', keys: { fixture: randomBytes(32).toString('base64') },
    }));
  }
  process.env.SIGNATURE_SECURITY_KEYS = keyrings.get(identity);
  if (baselineInstalled) {
    assert.match(identity, /^hrms_docutracker_phaseb_[a-f0-9]{16}$/);
    await client.query('UPDATE users SET password_hash=$1', [await bcrypt.hash(password, 4)]);
    return;
  }
  await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_version INTEGER DEFAULT 0,
    ADD COLUMN IF NOT EXISTS password_hash TEXT`);
  // Earlier migration fixtures exercise current approval code. Supply the
  // empty builder table that current content projection expects.
  await client.query(`CREATE TABLE IF NOT EXISTS docutracker_document_contents (
    document_id UUID PRIMARY KEY REFERENCES docutracker_documents(id),
    pages JSONB, page_size TEXT, margins JSONB, format_version INTEGER, revision INTEGER
  )`);
  await client.query('ALTER TABLE docutracker_documents ADD COLUMN IF NOT EXISTS description TEXT');
  await client.query('UPDATE users SET password_hash=$1', [await bcrypt.hash(password, 4)]);
  const baseline = await fs.readFile(path.join(__dirname, '../../scripts/migrations/20261116_signature_security.sql'), 'utf8');
  const firstTable = baseline.indexOf('CREATE TABLE IF NOT EXISTS signature_integrity_receipts');
  assert.ok(firstTable > 0);
  await client.query(`BEGIN;\n${baseline.slice(firstTable)}`);
}

function withFixtureSigning(service, method, buildRequest) {
  return {
    ...service,
    async [method](pool, user, ...args) {
      const request = {
        method: 'POST', user, headers: { 'x-signing-request-id': randomUUID() },
        ...buildRequest(...args),
      };
      let challenge;
      const response = { setHeader(name, value) {
        if (name === 'X-Signature-Challenge') challenge = value;
      } };
      const action = () => service[method](pool, user, ...args);
      try {
        return await signing.withSigningRequest(request, response, action);
      } catch (error) {
        if (!challenge || error.code !== 'SIGNATURE_AUTHORIZATION_REQUIRED') throw error;
        request.headers['x-signature-authorization'] = await signing.authorizeSigning(pool, user, { challenge, password });
        return signing.withSigningRequest(request, response, action);
      }
    },
  };
}

function fixtureSigningAttempt(db, user, { originalUrl, body }, action) {
  const req = { method: 'POST', originalUrl, body, user, headers: { 'x-signing-request-id': randomUUID() } };
  let challenge;
  const response = { setHeader(name, value) {
    if (name === 'X-Signature-Challenge') challenge = value;
  } };
  const run = () => signing.withSigningRequest(req, response, action);
  return {
    req, run,
    async confirm() {
      await assert.rejects(run(), { code: 'SIGNATURE_AUTHORIZATION_REQUIRED' });
      assert.ok(challenge);
      req.headers['x-signature-authorization'] = await signing.authorizeSigning(db, user, { challenge, password });
    },
  };
}

const protectTransition = (service) => withFixtureSigning(service, 'transitionDocument', (id, action, body) => ({
  originalUrl: `/fixtures/documents/${id}/transition`, body: { action, ...body },
}));

const protectReceipt = (service) => withFixtureSigning(service, 'confirmPhysicalReceipt', (id, handoff, body) => ({
  originalUrl: `/fixtures/documents/${id}/handoffs/${handoff}/receive`, body,
}));

const protectPhysicalSignature = (service) => withFixtureSigning(service, 'recordPhysicalSignature', (id, body, file) => ({
  originalUrl: `/fixtures/documents/${id}/physical-signatures`, body,
  file: file && { fieldname: 'file', originalname: file.fileName, mimetype: file.mimeType, path: file.absPath },
}));

module.exports = { prepareDisposableSigning, protectTransition, protectReceipt, protectPhysicalSignature, fixtureSigningAttempt };
