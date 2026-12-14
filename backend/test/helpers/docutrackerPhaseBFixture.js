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
  await db.query(baseline);
  const { rows: [attachmentSchema] } = await db.query(`
    SELECT
      EXISTS (SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.docutracker_document_files'::regclass
          AND attname = 'file_kind' AND attnotnull AND NOT attisdropped) AS file_kind_required,
      EXISTS (SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.docutracker_document_files'::regclass
          AND conname = 'docutracker_document_files_kind_check_v1' AND convalidated) AS file_kind_check,
      EXISTS (SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.docutracker_physical_signatures'::regclass
          AND confrelid = 'public.docutracker_document_files'::regclass
          AND contype = 'f' AND convalidated) AS physical_evidence_fk,
      EXISTS (SELECT 1 FROM pg_index
        WHERE indexrelid = 'public.idx_docutracker_document_files_one_current'::regclass
          AND indrelid = 'public.docutracker_document_files'::regclass
          AND indisunique AND indisvalid AND indpred IS NOT NULL) AS current_file_index
  `);
  assert.deepEqual(attachmentSchema, {
    file_kind_required: true,
    file_kind_check: true,
    physical_evidence_fk: true,
    current_file_index: true,
  });
  const version = await db.query("SELECT 1 FROM pg_constraint WHERE conname = 'docutracker_oic_scopes_step_integrity'");
  assert.equal(version.rowCount, 1, 'The fixture must have Migration 45 exact-step scope');
}

module.exports = { provisionPhaseBFixture };
