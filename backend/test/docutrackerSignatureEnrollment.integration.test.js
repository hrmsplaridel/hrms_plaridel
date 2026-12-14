'use strict';

require('./helpers/isolatedSignatureDependencies');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client, Pool } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const enrollment = require('../src/services/docutrackerSignatureEnrollmentService');
const builder = require('../src/services/docutrackerDocumentBuilderService');

const DATABASE_NAME = /^hrms_docutracker_sigenroll_[a-f0-9]{16}$/;

const EMP_A = '44444444-4444-4444-8444-444444444401';
const VERIFIER_1 = '44444444-4444-4444-8444-444444444402';
const ADMIN_NO_GRANT = '44444444-4444-4444-8444-444444444403';
const EMP_B = '44444444-4444-4444-8444-444444444404';
const DEPT_ID = '55555555-5555-4555-8555-555555555501';

const USER_A = { id: EMP_A, role: 'employee', full_name: 'Employee Alpha' };
const USER_V1 = { id: VERIFIER_1, role: 'hr', full_name: 'Verifier Officer' };
const USER_ADMIN = { id: ADMIN_NO_GRANT, role: 'admin', full_name: 'Unassigned Admin' };
const USER_B = { id: EMP_B, role: 'employee', full_name: 'Employee Beta' };

// Minimal valid 1x1 transparent PNG bytes.
const SAMPLE_PNG_1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const SAMPLE_PNG_2 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

function maintenanceUrl() {
  const source = process.env.DATABASE_URL;
  assert.ok(source, 'DATABASE_URL is required');
  const url = new URL(source);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'Disposable DB must be local');
  url.pathname = '/postgres';
  return url;
}

async function createDisposable() {
  const name = `hrms_docutracker_sigenroll_${crypto.randomBytes(8).toString('hex')}`;
  assert.match(name, DATABASE_NAME);
  assert.notEqual(name, 'hrms_plaridel');
  const admin = new Client({ connectionString: maintenanceUrl().toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
  } finally {
    await admin.end();
  }
  const target = maintenanceUrl();
  target.pathname = `/${name}`;
  return { name, connectionString: target.toString() };
}

async function dropDisposable(name) {
  assert.match(name, DATABASE_NAME);
  assert.notEqual(name, 'hrms_plaridel');
  const admin = new Client({ connectionString: maintenanceUrl().toString() });
  await admin.connect();
  try {
    const found = await admin.query('SELECT datname FROM pg_database WHERE datname = $1', [name]);
    if (!found.rowCount) return;
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [name]
    );
    await admin.query(`DROP DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
}

async function assertDbIdentity(client, expectedName) {
  const res = await client.query('SELECT current_database() AS db');
  assert.equal(res.rows[0].db, expectedName);
  assert.notEqual(res.rows[0].db, 'hrms_plaridel');
}

async function bootstrapPreMigration43(client, expectedName) {
  await assertDbIdentity(client, expectedName);
  await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  await client.query(`
    CREATE TABLE users (
      id UUID PRIMARY KEY,
      role TEXT,
      is_active BOOLEAN DEFAULT true,
      employment_status TEXT DEFAULT 'active',
      auth_version INTEGER NOT NULL DEFAULT 0,
      full_name TEXT,
      email TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE departments (id UUID PRIMARY KEY, name TEXT, is_active BOOLEAN DEFAULT true);
    CREATE TABLE positions (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT);
    CREATE TABLE assignments (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      employee_id UUID,
      department_id UUID,
      position_id UUID,
      is_active BOOLEAN DEFAULT true,
      effective_from DATE NOT NULL DEFAULT DATE '2020-01-01',
      effective_to DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_documents (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_number TEXT UNIQUE,
      document_type TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      created_by UUID REFERENCES users(id),
      originating_department_id UUID REFERENCES departments(id),
      current_holder_id UUID REFERENCES users(id),
      current_step INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      workflow_version INTEGER DEFAULT 1,
      registration_mode TEXT NOT NULL DEFAULT 'native',
      document_format TEXT NOT NULL DEFAULT 'digital_only',
      source_module TEXT,
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_document_contents (
      document_id UUID PRIMARY KEY REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      format_version INT NOT NULL DEFAULT 1,
      pages JSONB NOT NULL DEFAULT '[]'::jsonb,
      page_size TEXT DEFAULT 'a4',
      margins JSONB DEFAULT '{}'::jsonb,
      revision INT NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_signature_assets (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      image_bytes BYTEA NOT NULL,
      mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg')),
      source_type TEXT NOT NULL CHECK (source_type IN ('drawn', 'uploaded')),
      display_name TEXT,
      is_saved BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_signature_fields (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      page_number INT NOT NULL DEFAULT 1,
      position_x DOUBLE PRECISION NOT NULL DEFAULT 0.1,
      position_y DOUBLE PRECISION NOT NULL DEFAULT 0.1,
      width DOUBLE PRECISION NOT NULL DEFAULT 0.2,
      height DOUBLE PRECISION NOT NULL DEFAULT 0.1,
      assigned_signer_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      label TEXT NOT NULL DEFAULT 'Sign Here',
      signature_asset_id UUID REFERENCES docutracker_signature_assets(id) ON DELETE RESTRICT,
      signed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
      signer_name_snapshot TEXT,
      signer_position_snapshot TEXT,
      signer_role_snapshot TEXT,
      signed_at TIMESTAMPTZ,
      locked_at TIMESTAMPTZ,
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_document_history (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      actor_id UUID,
      actor_name TEXT,
      remarks TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_permissions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      role_id TEXT,
      user_id UUID,
      document_type TEXT NOT NULL DEFAULT '*',
      action TEXT NOT NULL,
      granted BOOLEAN NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE docutracker_permissions
      ADD CONSTRAINT docutracker_permissions_action_check_prod_v1
      CHECK (action IN ('view', 'create', 'create_draft', 'submit', 'download', 'edit', 'delete', 'forward', 'approve', 'reject', 'return', 'release'));
    CREATE TABLE docutracker_notifications (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      user_id UUID NOT NULL,
      type TEXT NOT NULL,
      title TEXT,
      body TEXT,
      event_key TEXT,
      read BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT docutracker_notifications_type_check CHECK (
        type IN ('assigned', 'released', 'physical_signature_recorded')
      )
    );
    CREATE TABLE docutracker_governance_audit (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      actor_id UUID,
      actor_name TEXT,
      actor_role TEXT,
      document_type TEXT,
      workflow_version INT,
      target_type TEXT,
      target_id TEXT,
      reason TEXT,
      before_state JSONB,
      after_state JSONB,
      metadata JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_routing_configs (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_type TEXT UNIQUE NOT NULL,
      steps JSONB NOT NULL DEFAULT '[]'::jsonb,
      review_deadline_hours INTEGER DEFAULT 24,
      version INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE docutracker_routing_config_versions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_type TEXT NOT NULL,
      version INTEGER NOT NULL,
      steps JSONB NOT NULL DEFAULT '[]'::jsonb,
      review_deadline_hours INTEGER DEFAULT 24,
      is_active BOOLEAN NOT NULL DEFAULT true,
      UNIQUE (document_type, version)
    );
    CREATE TABLE docutracker_workflow_steps (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_type TEXT NOT NULL,
      workflow_version INTEGER NOT NULL,
      step_order INTEGER NOT NULL,
      department_id UUID,
      label TEXT,
      assignee_source TEXT NOT NULL DEFAULT 'specific_users',
      enabled BOOLEAN NOT NULL DEFAULT true,
      UNIQUE (document_type, workflow_version, step_order)
    );
    CREATE TABLE docutracker_workflow_step_assignees (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      step_id UUID NOT NULL REFERENCES docutracker_workflow_steps(id) ON DELETE CASCADE,
      user_id UUID NOT NULL,
      is_primary BOOLEAN NOT NULL DEFAULT false,
      backup_rank INTEGER,
      is_enabled BOOLEAN NOT NULL DEFAULT true,
      allowed_actions TEXT[] NOT NULL DEFAULT ARRAY['approve','forward','return','reject']::TEXT[]
    );
    CREATE TABLE docutracker_official_signatories (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      role_key TEXT NOT NULL,
      employee_id UUID NOT NULL REFERENCES users(id),
      employee_name_snapshot TEXT,
      position_title_snapshot TEXT,
      department_name_snapshot TEXT,
      effective_from DATE NOT NULL DEFAULT DATE '2020-01-01',
      effective_to DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE signature_integrity_receipts (
      subject_key TEXT PRIMARY KEY,
      sealed_manifest JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE signature_authorization_uses (
      authorization_id UUID PRIMARY KEY,
      user_id UUID NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  await client.query(`INSERT INTO departments (id, name) VALUES ($1::uuid, 'HR Office')`, [DEPT_ID]);
  await client.query(
    `INSERT INTO users (id, role, is_active, full_name, email) VALUES
      ($1::uuid, 'employee', true, 'Employee Alpha', 'alpha@local'),
      ($2::uuid, 'hr', true, 'Verifier Officer', 'verifier@local'),
      ($3::uuid, 'admin', true, 'Unassigned Admin', 'admin@local'),
      ($4::uuid, 'employee', true, 'Employee Beta', 'beta@local')`,
    [EMP_A, VERIFIER_1, ADMIN_NO_GRANT, EMP_B]
  );
  await client.query(
    `INSERT INTO assignments (employee_id, department_id) VALUES ($1::uuid, $2::uuid), ($3::uuid, $2::uuid)`,
    [EMP_A, DEPT_ID, VERIFIER_1]
  );

  // Pre-M43 legacy asset & signed native document
  const legacyAsset = (await client.query(
    `INSERT INTO docutracker_signature_assets (owner_user_id, image_bytes, mime_type, source_type, display_name, is_saved)
     VALUES ($1::uuid, $2, 'image/png', 'drawn', 'Legacy Sig', true) RETURNING id`,
    [EMP_A, SAMPLE_PNG_1]
  )).rows[0].id;
  const legacyDoc = (await client.query(
    `INSERT INTO docutracker_documents (document_number, document_type, title, created_by, originating_department_id, status)
     VALUES ('DOC-2026-000001', 'memo', 'Historical Signed Memo', $1::uuid, $2::uuid, 'approved') RETURNING id`,
    [EMP_A, DEPT_ID]
  )).rows[0].id;
  await client.query(
    `INSERT INTO docutracker_signature_fields
       (document_id, assigned_signer_id, signature_asset_id, signed_by, signer_name_snapshot, signed_at, locked_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $2::uuid, 'Employee Alpha', now(), now())`,
    [legacyDoc, EMP_A, legacyAsset]
  );
  return { legacyAsset, legacyDoc };
}

test('Migration 43: Verified Personal Signature Enrollment & Server-Controlled Signing (Real PostgreSQL)', async (t) => {
  const disposable = await createDisposable();
  const pool = new Pool({ connectionString: disposable.connectionString, max: 10 });

  t.after(async () => {
    await pool.end();
    await dropDisposable(disposable.name);
  });

  let legacyDoc;
  {
    const c = await pool.connect();
    try {
      const seeded = await bootstrapPreMigration43(c, disposable.name);
      legacyDoc = seeded.legacyDoc;
    } finally {
      c.release();
    }
  }

  const m43Sql = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'migrations', 'docutracker', 'migrate-docutracker-signature-enrollment-v1.sql'),
    'utf8'
  );

  await t.test('1. Migration 43 applies & reapplies idempotently, preserves legacy signatures unverified, and enforces DB triggers', async () => {
    const c = await pool.connect();
    try {
      await assertDbIdentity(c, disposable.name);
      await c.query(m43Sql);
      await c.query(m43Sql);

      const settings = await enrollment.getEnrollmentSettings(c);
      assert.equal(settings.schema_ready, true);
      assert.equal(settings.enforcement_mode, 'warn');
      assert.equal(settings.allow_uploaded_enrollment, false);

      // Existing legacy assets must NOT be auto-verified!
      const stateA = await enrollment.getMyEnrollmentState(pool, USER_A);
      assert.equal(stateA.status, 'not_enrolled');
      assert.equal(stateA.active, null);

      const legacyField = (await c.query(
        'SELECT signature_enrollment_id FROM docutracker_signature_fields WHERE document_id = $1::uuid',
        [legacyDoc]
      )).rows[0];
      assert.equal(legacyField.signature_enrollment_id, null);

      // Grant VERIFIER_1 explicit verify_signature_enrollment (NOT ADMIN_NO_GRANT)
      await c.query(
        `INSERT INTO docutracker_permissions (user_id, document_type, action, granted)
         VALUES ($1::uuid, '*', 'verify_signature_enrollment', true)`,
        [VERIFIER_1]
      );
      assert.equal(await enrollment.canVerifySignatureEnrollment(c, USER_V1), true);
      assert.equal(await enrollment.canVerifySignatureEnrollment(c, USER_ADMIN), false, 'Admin role alone must NOT grant verification');
    } finally {
      c.release();
    }
  });

  let v1Enrollment;
  await t.test('2. Initial enrollment rejects uploads, enforces single pending under concurrency, rejects admin-without-grant & self-verification, and activates v1', async () => {
    // Upload rejected by default
    await assert.rejects(
      enrollment.submitEnrollment(pool, USER_A, {
        image_base64: SAMPLE_PNG_1.toString('base64'),
        mime_type: 'image/png',
        source_type: 'uploaded',
      }),
      (err) => err.code === 'VALIDATION'
    );

    // Concurrent duplicate enrollment attempts -> exactly 1 wins, 1 gets 409
    const [r1, r2] = await Promise.allSettled([
      enrollment.submitEnrollment(pool, USER_A, {
        image_base64: SAMPLE_PNG_1.toString('base64'),
        mime_type: 'image/png',
        source_type: 'drawn',
      }),
      enrollment.submitEnrollment(pool, USER_A, {
        image_base64: SAMPLE_PNG_2.toString('base64'),
        mime_type: 'image/png',
        source_type: 'drawn',
      }),
    ]);
    const wins = [r1, r2].filter((r) => r.status === 'fulfilled');
    const fails = [r1, r2].filter((r) => r.status === 'rejected');
    assert.equal(wins.length, 1);
    assert.equal(fails.length, 1);
    assert.equal(fails[0].reason.code, 'CONFLICT');
    v1Enrollment = wins[0].value;
    assert.equal(v1Enrollment.version_no, 1);
    assert.equal(v1Enrollment.status, 'pending_verification');

    // Admin without verify_signature_enrollment grant is blocked (403)
    await assert.rejects(
      enrollment.verifyEnrollment(pool, USER_ADMIN, v1Enrollment.id, {
        verification_method: 'in_person_id',
      }),
      (err) => err.code === 'FORBIDDEN'
    );

    // Grant EMP_A verify permission temporarily to prove self-verification is STILL blocked!
    await pool.query(
      `INSERT INTO docutracker_permissions (user_id, document_type, action, granted)
       VALUES ($1::uuid, '*', 'verify_signature_enrollment', true)`,
      [EMP_A]
    );
    try {
      await assert.rejects(
        enrollment.verifyEnrollment(pool, USER_A, v1Enrollment.id, {
          verification_method: 'in_person_id',
        }),
        (err) => err.code === 'FORBIDDEN' && /own personal signature/i.test(err.message)
      );
    } finally {
      await pool.query(
        `DELETE FROM docutracker_permissions WHERE user_id = $1::uuid AND action = 'verify_signature_enrollment'`,
        [EMP_A]
      );
    }

    // Authorized independent verifier approves & activates v1
    const verified = await enrollment.verifyEnrollment(pool, USER_V1, v1Enrollment.id, {
      verification_method: 'hr_signature_card',
      verification_remarks: 'Matched against HR 201 file card',
    });
    assert.equal(verified.status, 'active');
    assert.equal(verified.version_no, 1);

    // DB immutability trigger blocks DELETE on enrollment & UPDATE on audit events
    await assert.rejects(
      pool.query('DELETE FROM docutracker_signature_enrollments WHERE id = $1::uuid', [v1Enrollment.id]),
      /cannot be deleted/
    );
    await assert.rejects(
      pool.query("UPDATE docutracker_signature_enrollment_events SET remarks = 'tampered'"),
      /append-only/
    );
  });

  let docSignedWithV1;
  await t.test('3. Server-controlled signing in warn & enforce modes, signed-field lock, replacement, and revocation', async () => {
    // Helper to create a native doc + unsigned field for a user
    async function createDocAndField(signerId, status = 'in_review') {
      const docId = (await pool.query(
        `INSERT INTO docutracker_documents (document_number, document_type, title, created_by, originating_department_id, current_holder_id, current_step, status)
         VALUES ($1, 'memo', 'Test Doc', $2::uuid, $3::uuid, $2::uuid, 1, $4) RETURNING id`,
        [`DOC-2026-${crypto.randomBytes(3).toString('hex')}`, signerId, DEPT_ID, status]
      )).rows[0].id;
      await pool.query(
        `INSERT INTO docutracker_document_contents (document_id, pages, revision) VALUES ($1::uuid, '[]'::jsonb, 1)`,
        [docId]
      );
      const fieldId = (await pool.query(
        `INSERT INTO docutracker_signature_fields (document_id, assigned_signer_id, label)
         VALUES ($1::uuid, $2::uuid, 'Reviewer') RETURNING id`,
        [docId, signerId]
      )).rows[0].id;
      return { docId, fieldId };
    }

    // In warn mode: unenrolled EMP_B can still sign (logs signing_warn_legacy, signature_enrollment_id NULL)
    const { docId: warnDocId, fieldId: warnFieldId } = await createDocAndField(EMP_B);
    await builder.signDocumentField(pool, USER_B, warnDocId, warnFieldId, {
      image_base64: SAMPLE_PNG_1.toString('base64'),
      mime_type: 'image/png',
      source_type: 'drawn',
    });
    const warnField = (await pool.query('SELECT signature_enrollment_id FROM docutracker_signature_fields WHERE id = $1::uuid', [warnFieldId])).rows[0];
    assert.equal(warnField.signature_enrollment_id, null);

    // Switch to ENFORCE mode (admin-only)
    await enrollment.updateEnrollmentSettings(pool, USER_ADMIN, {
      enforcement_mode: 'enforce',
      allow_uploaded_enrollment: false,
    });

    // In enforce mode: unenrolled EMP_B is blocked (409)
    const { docId: enfBDoc, fieldId: enfBField } = await createDocAndField(EMP_B);
    await assert.rejects(
      builder.signDocumentField(pool, USER_B, enfBDoc, enfBField, {}),
      (err) => err.code === 'CONFLICT' && /My Signature/i.test(err.message)
    );

    // In enforce mode: enrolled EMP_A cannot submit arbitrary image_base64 (400)
    const { docId: enfADoc, fieldId: enfAField } = await createDocAndField(EMP_A);
    docSignedWithV1 = enfADoc;
    await assert.rejects(
      builder.signDocumentField(pool, USER_A, enfADoc, enfAField, {
        image_base64: SAMPLE_PNG_2.toString('base64'),
        mime_type: 'image/png',
        source_type: 'drawn',
      }),
      (err) => err.code === 'VALIDATION' && /arbitrary signature images/i.test(err.message)
    );

    // In enforce mode: enrolled EMP_A signs cleanly with server-resolved v1 (no image/asset required from client!)
    await builder.signDocumentField(pool, USER_A, enfADoc, enfAField, {});
    const signedField = (await pool.query(
      'SELECT signature_asset_id, signature_enrollment_id FROM docutracker_signature_fields WHERE id = $1::uuid',
      [enfAField]
    )).rows[0];
    assert.equal(signedField.signature_asset_id, v1Enrollment.asset_id);
    assert.equal(signedField.signature_enrollment_id, v1Enrollment.id);

    // Submitted document signed field CANNOT be overwritten (W6 fixed!)
    await assert.rejects(
      builder.signDocumentField(pool, USER_A, enfADoc, enfAField, {}),
      (err) => err.code === 'CONFLICT' && /already signed/i.test(err.message)
    );

    // Controlled replacement: EMP_A submits v2 with reason -> VERIFIER_1 activates v2 -> v1 superseded, v2 active
    const v2Pending = await enrollment.submitEnrollment(pool, USER_A, {
      image_base64: SAMPLE_PNG_2.toString('base64'),
      mime_type: 'image/png',
      source_type: 'drawn',
      request_reason: 'Updated handwritten signature specimen',
    });
    assert.equal(v2Pending.version_no, 2);
    assert.equal(v2Pending.is_replacement, true);

    const v2Active = await enrollment.verifyEnrollment(pool, USER_V1, v2Pending.id, {
      verification_method: 'in_person_id',
    });
    assert.equal(v2Active.status, 'active');

    // Only 1 active version exists for EMP_A; v1 is superseded; previously signed doc still points to v1!
    const v1After = (await pool.query('SELECT status, superseded_by_enrollment_id FROM docutracker_signature_enrollments WHERE id = $1::uuid', [v1Enrollment.id])).rows[0];
    assert.equal(v1After.status, 'superseded');
    assert.equal(v1After.superseded_by_enrollment_id, v2Active.id);

    const histField = (await pool.query('SELECT signature_enrollment_id, signature_asset_id FROM docutracker_signature_fields WHERE document_id = $1::uuid', [docSignedWithV1])).rows[0];
    assert.equal(histField.signature_enrollment_id, v1Enrollment.id);
    assert.equal(histField.signature_asset_id, v1Enrollment.asset_id);

    // Revocation: self-revoke v2 immediately blocks future signing while preserving historical doc
    const revoked = await enrollment.revokeEnrollment(pool, USER_A, null, {
      revocation_reason: 'Suspected compromise test',
    });
    assert.equal(revoked.status, 'revoked');

    const { docId: postRevDoc, fieldId: postRevField } = await createDocAndField(EMP_A);
    await assert.rejects(
      builder.signDocumentField(pool, USER_A, postRevDoc, postRevField, {}),
      (err) => err.code === 'CONFLICT'
    );

    // Switch BACK to warn mode: revoked EMP_A MUST STILL BE BLOCKED (cannot bypass via legacy fallback!)
    await enrollment.updateEnrollmentSettings(pool, USER_ADMIN, {
      enforcement_mode: 'warn',
      allow_uploaded_enrollment: false,
    });
    await assert.rejects(
      builder.signDocumentField(pool, USER_A, postRevDoc, postRevField, {
        image_base64: SAMPLE_PNG_1.toString('base64'),
        mime_type: 'image/png',
        source_type: 'drawn',
      }),
      (err) => err.code === 'CONFLICT' && /revoked/i.test(err.message)
    );
    const retry = await enrollment.submitEnrollment(pool, USER_A, {
      image_base64: SAMPLE_PNG_2.toString('base64'), mime_type: 'image/png', source_type: 'drawn',
    });
    await enrollment.rejectEnrollment(pool, USER_V1, retry.id, {
      rejection_reason: 'Fixture replacement needs a clearer specimen',
    });
    await assert.rejects(
      builder.signDocumentField(pool, USER_A, postRevDoc, postRevField, {
        signature_asset_id: retry.asset_id,
      }),
      (err) => err.code === 'CONFLICT' && /revoked/i.test(err.message)
    );
  });

  await t.test('signing enrollment lock serializes first activation, replacement and both revocation roles', async () => {
    const specimen = {
      image_base64: SAMPLE_PNG_1.toString('base64'), mime_type: 'image/png', source_type: 'drawn',
    };
    const verification = { verification_method: 'in_person_id' };
    const revocation = { revocation_reason: 'Fixture signing lock verification' };
    const competingPool = {
      query: (...args) => pool.query(...args),
      async connect() {
        const client = await pool.connect();
        return {
          async query(sql, params) {
            const result = await client.query(sql, params);
            if (sql === 'BEGIN') await client.query("SET LOCAL lock_timeout = '500ms'");
            return result;
          },
          release: () => client.release(),
        };
      },
    };
    async function whileSigning(expected, mutation) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const held = await enrollment.resolveActiveEnrollmentForSigning(client, EMP_B);
        assert.equal(held.active_enrollment?.id ?? null, expected);
        await assert.rejects(mutation(competingPool), { code: '55P03' });
        const stillHeld = await enrollment.resolveActiveEnrollmentForSigning(client, EMP_B);
        assert.equal(stillHeld.active_enrollment?.id ?? null, expected);
        await client.query('COMMIT');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      return mutation(pool);
    }
    const first = await enrollment.submitEnrollment(pool, USER_B, specimen);
    await whileSigning(null, (db) => enrollment.verifyEnrollment(db, USER_V1, first.id, verification));
    const second = await enrollment.submitEnrollment(pool, USER_B, {
      ...specimen, request_reason: 'Same specimen for version binding fixture',
    });
    await whileSigning(first.id, (db) => enrollment.verifyEnrollment(db, USER_V1, second.id, verification));
    await whileSigning(second.id, (db) => enrollment.revokeEnrollment(db, USER_B, null, revocation));
    const third = await enrollment.submitEnrollment(pool, USER_B, specimen);
    await enrollment.verifyEnrollment(pool, USER_V1, third.id, verification);
    await whileSigning(third.id, (db) => enrollment.revokeEnrollment(db, USER_V1, third.id, revocation));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const after = await enrollment.resolveActiveEnrollmentForSigning(client, EMP_B);
      assert.equal(after.active_enrollment, null);
      assert.equal(after.has_revoked_without_active, true);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
