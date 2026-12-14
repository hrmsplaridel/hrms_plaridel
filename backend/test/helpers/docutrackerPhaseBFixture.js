'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

async function provisionPhaseBFixture(db, expectedName) {
  const identity = (await db.query(`SELECT current_database() AS db, current_user AS role,
    current_setting('data_directory') AS directory, to_regclass('public.users') AS users`)).rows[0];
  assert.match(expectedName, /^hrms_docutracker_phaseb_[a-f0-9]{16}$/);
  assert.equal(identity.db, expectedName);
  assert.equal(identity.role, 'dt_fixture');
  assert.match(identity.directory, /docutracker-phaseb-[a-f0-9]{16}[/\\]cluster$/);
  assert.equal(identity.users, null, 'Phase B requires an empty disposable database');

  const baseline = readFileSync(path.join(__dirname, '../../scripts/init-schema.sql'), 'utf8');
  const fileTable = baseline.match(/CREATE TABLE IF NOT EXISTS docutracker_document_files \([\s\S]*?\r?\n\);/)[0];
  // Resolve the existing fixture-only dependency without editing the initialization file.
  await db.query(baseline.replace(/ALTER TABLE docutracker_document_files\r?\n  ADD COLUMN IF NOT EXISTS file_kind/,
    (statement) => `${fileTable}\n${statement}`));
  const version = await db.query("SELECT 1 FROM pg_constraint WHERE conname = 'docutracker_oic_scopes_step_integrity'");
  assert.equal(version.rowCount, 1, 'The fixture must have Migration 45 exact-step scope');
}

module.exports = { provisionPhaseBFixture };
