'use strict';

require('./helpers/isolatedSignatureDependencies');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client, Pool } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const oic = require('../src/services/docutrackerOicDesignationService');
const ocr = require('../src/services/docutrackerOicMemoOcrService');
const enrollment = require('../src/services/docutrackerSignatureEnrollmentService');
const builder = require('../src/services/docutrackerDocumentBuilderService');
const physicalSig = require('../src/services/docutrackerPhysicalSignatureService');
const { withSigningRequest } = require('../src/services/signatureAuthorization');

const DATABASE_NAME = /^hrms_docutracker_oic_[a-f0-9]{16}$/;

const DEPT_ID = '55555555-5555-4555-8555-555555555511';
const U_MANAGER = '66666666-6666-4666-8666-666666666601';
const U_VERIFIER = '66666666-6666-4666-8666-666666666602';
const U_PRIMARY = '66666666-6666-4666-8666-666666666603';
const U_ALT_1 = '66666666-6666-4666-8666-666666666604';
const U_ALT_2 = '66666666-6666-4666-8666-666666666605';
const U_OTHER = '66666666-6666-4666-8666-666666666606';
const U_ADMIN = '66666666-6666-4666-8666-666666666607';

const APPROVED_OIC_MEMO_ID = '77777777-7777-4777-8777-777777777701';
const WORK_DOC_ID = '77777777-7777-4777-8777-777777777702';
const PHYS_DOC_ID = '77777777-7777-4777-8777-777777777703';
const SIG_FIELD_ID = '88888888-8888-4888-8888-888888888801';

const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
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
  const name = `hrms_docutracker_oic_${crypto.randomBytes(8).toString('hex')}`;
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

async function bootstrapSchema(client, expectedName) {
  await assertDbIdentity(client, expectedName);
  await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  await client.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
  await client.query('CREATE EXTENSION IF NOT EXISTS btree_gist');

  await client.query(`
    CREATE TABLE departments (id UUID PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE positions (id UUID PRIMARY KEY, name TEXT NULL, title TEXT NULL);
    CREATE TABLE assignments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id UUID NOT NULL,
      department_id UUID NULL REFERENCES departments(id),
      position_id UUID NULL REFERENCES positions(id),
      is_active BOOLEAN NOT NULL DEFAULT true,
      effective_from DATE NULL,
      effective_to DATE NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE users (
      id UUID PRIMARY KEY,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'employee',
      position_id UUID NULL REFERENCES positions(id),
      is_active BOOLEAN NOT NULL DEFAULT true,
      employment_status TEXT NOT NULL DEFAULT 'active',
      auth_version INT NOT NULL DEFAULT 1,
      password_hash TEXT NOT NULL DEFAULT '$2b$10$dummyhashdummyhashdummyhashdummyhashdummyhashdummyha'
    );
    CREATE TABLE docutracker_permissions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NULL REFERENCES users(id),
      role_id TEXT NULL,
      document_type TEXT NOT NULL DEFAULT '*',
      action TEXT NOT NULL,
      granted BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_governance_audit (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_id UUID NOT NULL,
      event_type TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NULL,
      document_type TEXT NULL,
      workflow_version INT NULL,
      target_user_id UUID NULL,
      target_role_id TEXT NULL,
      before_state JSONB NULL,
      after_state JSONB NULL,
      reason TEXT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_notifications (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NULL,
      user_id UUID NOT NULL REFERENCES users(id),
      type TEXT NOT NULL DEFAULT 'info',
      event_key TEXT NULL,
      title TEXT NOT NULL,
      body TEXT NULL,
      message TEXT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX idx_dt_notif_event_key
      ON docutracker_notifications (document_id, user_id, type, event_key)
      WHERE event_key IS NOT NULL;
    CREATE TABLE docutracker_routing_configs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_type TEXT NOT NULL UNIQUE,
      steps JSONB NOT NULL DEFAULT '[]'::jsonb,
      review_deadline_hours INT NOT NULL DEFAULT 24,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_routing_config_versions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_type TEXT NOT NULL,
      version INT NOT NULL,
      steps JSONB NOT NULL DEFAULT '[]'::jsonb,
      review_deadline_hours INT NOT NULL DEFAULT 24,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (document_type, version)
    );
    CREATE TABLE docutracker_workflow_steps (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_type TEXT NOT NULL,
      workflow_version INT NOT NULL,
      step_order INT NOT NULL,
      department_id UUID NULL,
      assignee_source TEXT NOT NULL DEFAULT 'specific_users',
      label TEXT NULL,
      enabled BOOLEAN NOT NULL DEFAULT true,
      requires_signature BOOLEAN NOT NULL DEFAULT false,
      requires_physical_receipt BOOLEAN NOT NULL DEFAULT false,
      signature_policy TEXT NOT NULL DEFAULT 'none',
      signature_evidence_policy TEXT NOT NULL DEFAULT 'not_required',
      UNIQUE (document_type, workflow_version, step_order)
    );
    CREATE TABLE docutracker_workflow_step_assignees (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      step_id UUID NOT NULL REFERENCES docutracker_workflow_steps(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id),
      is_primary BOOLEAN NOT NULL DEFAULT false,
      backup_rank INT NULL,
      is_enabled BOOLEAN NOT NULL DEFAULT true,
      allowed_actions TEXT[] NOT NULL DEFAULT ARRAY['approve','forward','return','reject']::text[],
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_documents (
      id UUID PRIMARY KEY,
      document_type TEXT NOT NULL,
      document_number TEXT NULL,
      official_document_number TEXT NULL,
      title TEXT NOT NULL,
      description TEXT NULL,
      status TEXT NOT NULL DEFAULT 'in_review',
      created_by UUID NOT NULL REFERENCES users(id),
      current_holder_id UUID NULL REFERENCES users(id),
      current_step INT NOT NULL DEFAULT 1,
      workflow_version INT NOT NULL DEFAULT 1,
      current_step_occurrence_id UUID NULL,
      originating_department_id UUID NULL,
      registration_mode TEXT NOT NULL DEFAULT 'native',
      document_format TEXT NOT NULL DEFAULT 'digital_only',
      last_confirmed_physical_custodian_id UUID NULL REFERENCES users(id),
      physical_receipt_gate_handoff_id UUID NULL,
      deleted_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_document_contents (
      document_id UUID PRIMARY KEY REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      pages JSONB NOT NULL DEFAULT '[]'::jsonb,
      page_size TEXT NOT NULL DEFAULT 'a4',
      margins JSONB NOT NULL DEFAULT '{}'::jsonb,
      format_version INT NOT NULL DEFAULT 2,
      revision INT NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_document_history (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      actor_id UUID NOT NULL REFERENCES users(id),
      actor_name TEXT NULL,
      from_step INT NULL,
      to_step INT NULL,
      from_status TEXT NULL,
      to_status TEXT NULL,
      remarks TEXT NULL,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_routing_records (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      step_order INT NOT NULL,
      assignee_id UUID NULL REFERENCES users(id),
      occurrence_id UUID NULL,
      status TEXT NOT NULL DEFAULT 'in_review',
      sent_time TIMESTAMPTZ NOT NULL DEFAULT now(),
      reviewed_time TIMESTAMPTZ NULL
    );
    CREATE TABLE docutracker_routing_record_assignees (
      routing_record_id UUID NOT NULL REFERENCES docutracker_routing_records(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id),
      PRIMARY KEY (routing_record_id, user_id)
    );
    CREATE TABLE docutracker_document_releases (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      recipient_department_id UUID NULL,
      released_by UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_release_policies (
      document_type TEXT PRIMARY KEY,
      requires_release BOOLEAN NOT NULL DEFAULT false,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_physical_handoffs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'received',
      received_by UUID NULL REFERENCES users(id),
      received_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_custody_events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      actor_id UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_document_files (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      file_path TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size BIGINT NOT NULL DEFAULT 1,
      uploaded_by UUID NOT NULL REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_signature_assets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_user_id UUID NOT NULL REFERENCES users(id),
      label TEXT NOT NULL DEFAULT 'Signature',
      source_type TEXT NOT NULL DEFAULT 'drawn',
      mime_type TEXT NOT NULL DEFAULT 'image/png',
      image_bytes BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_signature_fields (
      id UUID PRIMARY KEY,
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      page_number INT NOT NULL DEFAULT 1,
      position_x DOUBLE PRECISION NOT NULL DEFAULT 0.1,
      position_y DOUBLE PRECISION NOT NULL DEFAULT 0.7,
      width DOUBLE PRECISION NOT NULL DEFAULT 0.25,
      height DOUBLE PRECISION NOT NULL DEFAULT 0.1,
      assigned_signer_id UUID NOT NULL REFERENCES users(id),
      label TEXT NOT NULL,
      signature_asset_id UUID NULL REFERENCES docutracker_signature_assets(id),
      signed_by UUID NULL REFERENCES users(id),
      signer_name_snapshot TEXT NULL,
      signer_position_snapshot TEXT NULL,
      signer_role_snapshot TEXT NULL,
      signed_at TIMESTAMPTZ NULL,
      locked_at TIMESTAMPTZ NULL,
      created_by UUID NULL REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE signature_authorization_uses (
      authorization_id UUID PRIMARY KEY,
      user_id UUID NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE signature_integrity_receipts (
      subject_key TEXT PRIMARY KEY,
      sealed_manifest JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const m42 = fs.readFileSync(
    path.join(
      __dirname,
      '..',
      'scripts',
      'migrations',
      'docutracker',
      'migrate-docutracker-dynamic-signatures-v1.sql'
    ),
    'utf8'
  );
  const m43 = fs.readFileSync(
    path.join(
      __dirname,
      '..',
      'scripts',
      'migrations',
      'docutracker',
      'migrate-docutracker-signature-enrollment-v1.sql'
    ),
    'utf8'
  );
  const m44 = fs.readFileSync(
    path.join(
      __dirname,
      '..',
      'scripts',
      'migrations',
      'docutracker',
      'migrate-docutracker-oic-designations-v1.sql'
    ),
    'utf8'
  );
  await client.query(m42);
  await client.query(m43);
  await client.query(m44);
  // Idempotent re-application check
  await client.query(m44);

  // Seed department, users, permissions, approved OIC memo, and test documents
  await client.query(`INSERT INTO departments (id, name) VALUES ($1, 'Accounting Office')`, [DEPT_ID]);
  const users = [
    [U_MANAGER, 'HR Manager', 'hr'],
    [U_VERIFIER, 'Independent Verifier', 'hr'],
    [U_PRIMARY, 'Maria Santos', 'supervisor'],
    [U_ALT_1, 'Juan Dela Cruz', 'employee'],
    [U_ALT_2, 'Pedro Reyes', 'employee'],
    [U_OTHER, 'Unrelated Staff', 'employee'],
    [U_ADMIN, 'Admin No Grant', 'admin'],
  ];
  for (const [id, name, role] of users) {
    await client.query(
      `INSERT INTO users (id, full_name, role) VALUES ($1, $2, $3)`,
      [id, name, role]
    );
    await client.query(
      `INSERT INTO assignments (employee_id, department_id, is_active) VALUES ($1, $2, true)`,
      [id, DEPT_ID]
    );
  }
  await client.query(
    `INSERT INTO docutracker_permissions (user_id, document_type, action, granted) VALUES
     ($1, '*', 'manage_oic_designations', true),
     ($2, '*', 'verify_oic_designations', true),
     ($2, '*', 'verify_signature_enrollment', true),
     ($1, 'memo', 'view', true)`,
    [U_MANAGER, U_VERIFIER]
  );

  // Approved OIC memorandum in DocuTracker
  await client.query(
    `INSERT INTO docutracker_documents (id, document_type, document_number, official_document_number, title, status, created_by, current_holder_id)
     VALUES ($1, 'memo', 'DOC-2026-OIC1', 'OIC-2026-042', 'OIC Designation Accounting Office', 'approved', $2, $2)`,
    [APPROVED_OIC_MEMO_ID, U_MANAGER]
  );
  await client.query(
    `INSERT INTO docutracker_document_contents (document_id, pages)
     VALUES ($1, $2::jsonb)`,
    [
      APPROVED_OIC_MEMO_ID,
      JSON.stringify([
        [
          {
            insert:
              'MEMORANDUM NO. OIC-2026-042\nDATE: December 10, 2026\nTO: JUAN DELA CRUZ\nYou are hereby designated as Officer-in-Charge, Accounting Office in place of Maria Santos effective December 10-20, 2026.\n',
          },
        ],
      ]),
    ]
  );

  // Workflow config + steps for purchaseRequest (in-app & physical)
  const prSteps = [
    {
      step_order: 1,
      label: 'Accounting Review',
      assignee_source: 'specific_users',
      user_ids: [U_PRIMARY],
      signature_policy: 'either',
      signature_evidence_policy: 'optional',
      allowed_actions: ['approve', 'forward', 'return', 'reject'],
    },
  ];
  await client.query(
    `INSERT INTO docutracker_routing_configs (document_type, steps) VALUES ('purchaseRequest', $1::jsonb)`,
    [JSON.stringify(prSteps)]
  );
  await client.query(
    `INSERT INTO docutracker_routing_config_versions (document_type, version, steps) VALUES ('purchaseRequest', 1, $1::jsonb)`,
    [JSON.stringify(prSteps)]
  );
  const stepIns = await client.query(
    `INSERT INTO docutracker_workflow_steps (document_type, workflow_version, step_order, assignee_source, label, signature_policy, signature_evidence_policy)
     VALUES ('purchaseRequest', 1, 1, 'specific_users', 'Accounting Review', 'either', 'optional')
     RETURNING id`
  );
  await client.query(
    `INSERT INTO docutracker_workflow_step_assignees (step_id, user_id, is_primary, allowed_actions)
     VALUES ($1, $2, true, ARRAY['approve','forward','return','reject']::text[])`,
    [stepIns.rows[0].id, U_PRIMARY]
  );

  // Work document for in-app signing
  await client.query(
    `INSERT INTO docutracker_documents (id, document_type, document_number, title, status, created_by, current_holder_id, current_step, workflow_version, current_step_occurrence_id)
     VALUES ($1, 'purchaseRequest', 'PR-2026-001', 'Office Supplies PR', 'in_review', $2, $3, 1, 1, gen_random_uuid())`,
    [WORK_DOC_ID, U_MANAGER, U_PRIMARY]
  );
  await client.query(
    `INSERT INTO docutracker_document_contents (document_id, pages) VALUES ($1, '[[{"insert":"PR body\\n"}]]'::jsonb)`,
    [WORK_DOC_ID]
  );
  await client.query(
    `INSERT INTO docutracker_signature_fields (id, document_id, assigned_signer_id, label, created_by)
     VALUES ($1, $2, $3, 'Requested by', $4)`,
    [SIG_FIELD_ID, WORK_DOC_ID, U_PRIMARY, U_MANAGER]
  );

  // Physical document for physical signing custody independence tests
  await client.query(
    `INSERT INTO docutracker_documents (id, document_type, document_number, title, status, created_by, current_holder_id, current_step, workflow_version, current_step_occurrence_id, registration_mode, document_format, last_confirmed_physical_custodian_id)
     VALUES ($1, 'purchaseRequest', 'PR-2026-002', 'Paper PR', 'in_review', $2, $3, 1, 1, gen_random_uuid(), 'external', 'physical_only', $3)`,
    [PHYS_DOC_ID, U_MANAGER, U_PRIMARY]
  );
  await client.query(`INSERT INTO docutracker_routing_records (document_id,step_order,assignee_id,occurrence_id)
    SELECT id,current_step,current_holder_id,current_step_occurrence_id
    FROM docutracker_documents WHERE id=ANY($1::uuid[])`, [[WORK_DOC_ID, PHYS_DOC_ID]]);
}

test('Phase D: Migration 44 PostgreSQL integration (lifecycle, GiST overlap, OIC signing, physical custody, confidentiality)', async () => {
  const { name, connectionString } = await createDisposable();
  const pool = new Pool({ connectionString });
  try {
    const setupClient = await pool.connect();
    try {
      await bootstrapSchema(setupClient, name);
    } finally {
      setupClient.release();
    }

    const managerUser = { id: U_MANAGER, role: 'hr', full_name: 'HR Manager' };
    const verifierUser = { id: U_VERIFIER, role: 'hr', full_name: 'Independent Verifier' };
    const adminNoGrant = { id: U_ADMIN, role: 'admin', full_name: 'Admin No Grant' };
    const alt1User = { id: U_ALT_1, role: 'employee', full_name: 'Juan Dela Cruz' };
    const primaryUser = { id: U_PRIMARY, role: 'supervisor', full_name: 'Maria Santos' };
    const otherUser = { id: U_OTHER, role: 'employee', full_name: 'Unrelated Staff' };

    // 1. Native DocuTracker memo extraction (zero OCR) + confidential GET check
    const ext = await ocr.startMemorandumExtraction(pool, managerUser, {
      memo_source: 'docutracker_document',
      memo_document_id: APPROVED_OIC_MEMO_ID,
    });
    assert.equal(ext.extraction_method, 'native_docutracker');
    assert.equal(ext.extraction_status, 'content_detected');
    assert.equal(ext.extracted_fields.memo_number.value, 'OIC-2026-042');

    // Unrelated user cannot read extraction
    await assert.rejects(
      () => ocr.getMemorandumExtraction(pool, otherUser, ext.id),
      (e) => e.status === 403
    );

    // 2. Admin without verify_oic_designations cannot create or verify
    await assert.rejects(
      () => oic.createOicDesignation(pool, adminNoGrant, { primary_user_id: U_PRIMARY, alternate_user_id: U_ALT_1 }),
      (e) => e.status === 403
    );

    // 3. Create two overlapping pending designations for U_PRIMARY (different alternates)
    const now = new Date();
    const startIso = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
    const endIso = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();

    const d1 = await oic.createOicDesignation(pool, managerUser, {
      primary_user_id: U_PRIMARY,
      alternate_user_id: U_ALT_1,
      department_id: DEPT_ID,
      acting_title: 'Officer-in-Charge, Accounting Office',
      reason: 'Official travel',
      effective_start_at: startIso,
      effective_end_at: endIso,
      primary_authority_mode: 'suspend_primary',
      document_types: ['purchaseRequest'],
      allowed_actions: ['sign_in_app', 'sign_physical', 'approve'],
      memo_source: 'docutracker_document',
      memo_document_id: APPROVED_OIC_MEMO_ID,
      memo_extraction_id: ext.id,
      memo_number: 'OIC-2026-042',
      memo_date: '2026-12-10',
    });
    assert.equal(d1.status, 'pending_verification');

    const d2 = await oic.createOicDesignation(pool, managerUser, {
      primary_user_id: U_PRIMARY,
      alternate_user_id: U_ALT_2,
      department_id: DEPT_ID,
      acting_title: 'Officer-in-Charge, Accounting Office',
      reason: 'Duplicate overlapping test',
      effective_start_at: startIso,
      effective_end_at: endIso,
      primary_authority_mode: 'co_sign_allowed',
      document_types: ['purchaseRequest'],
      allowed_actions: ['sign_in_app'],
      memo_source: 'docutracker_document',
      memo_document_id: APPROVED_OIC_MEMO_ID,
      memo_number: 'OIC-2026-043',
      memo_date: '2026-12-10',
    });

    // Self-verification rejected
    await assert.rejects(
      () => oic.verifyOicDesignation(pool, managerUser, d1.id, {}),
      (e) => e.status === 403
    );

    // 4. Concurrent overlapping verification with two separate DB connections -> GiST enforces exactly 1 winner!
    const [r1, r2] = await Promise.allSettled([
      oic.verifyOicDesignation(pool, verifierUser, d1.id, {
        authenticity_verification_source: 'approved_docutracker_record',
      }),
      oic.verifyOicDesignation(pool, verifierUser, d2.id, {
        authenticity_verification_source: 'approved_docutracker_record',
      }),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one overlapping OIC designation may activate');
    assert.equal(rejected.length, 1, 'Second overlapping OIC designation must fail');
    assert.equal(rejected[0].reason.status, 409);

    // Ensure d1 is the active one (if d2 won the race, revoke d2 and verify d1)
    if (fulfilled[0].value.id === d2.id) {
      await oic.revokeOicDesignation(pool, verifierUser, d2.id, {
        revocation_reason: 'Cleanup race winner',
      });
      await oic.verifyOicDesignation(pool, verifierUser, d1.id, {
        authenticity_verification_source: 'approved_docutracker_record',
      });
    }

    const notifications = async () => (await pool.query(
      'SELECT user_id, document_id, title, body FROM docutracker_notifications WHERE event_key=$1 ORDER BY user_id',
      [`oic:${d1.id}:approved`],
    )).rows;
    const approvedNotices = await notifications();
    assert.deepEqual(approvedNotices.map((row) => row.user_id).sort(), [U_PRIMARY, U_ALT_1].sort());
    for (const row of approvedNotices) {
      assert.equal(row.document_id, null);
      assert.equal(row.body, 'Review your OIC designation status.');
    }
    await assert.rejects(oic.verifyOicDesignation(pool, verifierUser, d1.id, {
      authenticity_verification_source: 'approved_docutracker_record',
    }));
    assert.deepEqual(await notifications(), approvedNotices, 'Retry must not duplicate published notices');

    // 5. suspend_primary blocks Maria Santos while Juan's OIC designation is active
    await assert.rejects(
      () => builder.signDocumentField(pool, primaryUser, WORK_DOC_ID, SIG_FIELD_ID, {}),
      /temporarily delegated/i
    );

    // A Migration 44 named scope cannot sign the active workflow responsibility.
    await assert.rejects(
      () => builder.signDocumentField(pool, alt1User, WORK_DOC_ID, SIG_FIELD_ID, {}),
      { code: 'FORBIDDEN' }
    );
    await pool.query(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'migrations', 'docutracker',
      'migrate-docutracker-oic-step-scope-v1.sql'), 'utf8'));
    const { rows: [{ id: stepId }] } = await pool.query(`SELECT id FROM docutracker_workflow_steps
      WHERE document_type='purchaseRequest' AND workflow_version=1 AND step_order=1`);
    await pool.query(`INSERT INTO docutracker_workflow_step_assignees (step_id,user_id,is_primary,backup_rank,allowed_actions)
      VALUES ($1,$2,false,1,ARRAY['approve'])`, [stepId, U_ALT_1]);
    await assert.rejects(
      () => builder.signDocumentField(pool, alt1User, WORK_DOC_ID, SIG_FIELD_ID, {}),
      { code: 'FORBIDDEN' }
    );
    // Populate the exact verified scope in the disposable fixture.
    await pool.query(`UPDATE docutracker_oic_designation_scopes SET scope_type='workflow_step',
      workflow_version=1,workflow_step_id=$2,step_order_snapshot=1,
      signatory_role='workflow_step:' || $2::uuid::text WHERE designation_id=$1`, [d1.id, stepId]);

    // 6. Even with exact scope, the alternate needs their own verified specimen.
    await assert.rejects(
      () => builder.signDocumentField(pool, alt1User, WORK_DOC_ID, SIG_FIELD_ID, {}),
      /verified active personal signature/i
    );

    // 6b. Enroll & independently verify U_ALT_1's personal signature, then sign primary's field as OIC
    // Seed verified active enrollment for U_ALT_1 and a separate asset owned by U_PRIMARY
    const altAssetRes = await pool.query(
      `INSERT INTO docutracker_signature_assets (owner_user_id, label, mime_type, image_bytes)
       VALUES ($1, 'Juan Verified', 'image/png', $2) RETURNING id`,
      [U_ALT_1, SAMPLE_PNG]
    );
    const altAssetId = altAssetRes.rows[0].id;
    await pool.query('UPDATE docutracker_signature_assets SET image_bytes = $2 WHERE id = $1', [
      altAssetId, require('../src/services/signatureSecurity').encryptSignature(SAMPLE_PNG, {
        assetId: altAssetId, ownerId: U_ALT_1, mimeType: 'image/png',
      }),
    ]);
    const primaryAssetRes = await pool.query(
      `INSERT INTO docutracker_signature_assets (owner_user_id, label, mime_type, image_bytes)
       VALUES ($1, 'Maria Primary', 'image/png', $2) RETURNING id`,
      [U_PRIMARY, SAMPLE_PNG]
    );
    const primaryAssetId = primaryAssetRes.rows[0].id;
    await pool.query(
      `INSERT INTO docutracker_signature_enrollments
         (user_id, version_no, asset_id, status,
          verified_by, verified_at, verification_method, activated_at)
       VALUES ($1, 1, $2, 'active', $3, now(), 'in_person_id', now())`,
      [U_ALT_1, altAssetId, U_VERIFIER]
    );

    // Alternate attempting to submit primary's signature_asset_id is REJECTED (403)
    await assert.rejects(
      () =>
        builder.signDocumentField(pool, alt1User, WORK_DOC_ID, SIG_FIELD_ID, {
          signature_asset_id: primaryAssetId,
        }),
      /verified active personal signature/i
    );

    // Delegated in-app signing succeeds with alternate's own verified active enrollment
    // and records truthful OIC identity snapshots (never falsely attributing to primary)
    await builder.signDocumentField(pool, alt1User, WORK_DOC_ID, SIG_FIELD_ID, {});
    const signedFieldCheck = await pool.query(
      `SELECT signed_by, signature_asset_id, signer_name_snapshot,
              signer_position_snapshot, oic_designation_id,
              on_behalf_of_user_id, acting_capacity_label, oic_memo_number_snapshot
       FROM docutracker_signature_fields WHERE id = $1`,
      [SIG_FIELD_ID]
    );
    assert.equal(signedFieldCheck.rowCount, 1);
    const sf = signedFieldCheck.rows[0];
    assert.equal(sf.signed_by, U_ALT_1);
    assert.equal(sf.signature_asset_id, altAssetId);
    assert.equal(sf.signer_name_snapshot, 'Juan Dela Cruz');
    assert.equal(sf.acting_capacity_label, 'Officer-in-Charge, Accounting Office');
    assert.equal(sf.on_behalf_of_user_id, U_PRIMARY);
    assert.equal(sf.oic_designation_id, d1.id);
    assert.equal(sf.oic_memo_number_snapshot, 'OIC-2026-042');

    // Reuse of manager's extraction ID by another user (even if manager permission granted) is blocked
    await assert.rejects(
      () =>
        oic.createOicDesignation(pool, alt1User, {
          primary_user_id: U_PRIMARY,
          alternate_user_id: U_ALT_2,
          memo_extraction_id: ext.id,
        }),
      (e) => e.status === 403
    );

    // 7. Physical OIC signing FAILS without confirmed physical possession (OIC never transfers custody!)
    await assert.rejects(
      () =>
        physicalSig.recordPhysicalSignature(pool, alt1User, PHYS_DOC_ID, {
          acknowledged_personal_signature: true,
          workflow_action: 'standalone',
        }),
      (e) => e.status === 403 || e.status === 409
    );

    // Grant confirmed custody to U_ALT_1 -> physical OIC signing succeeds WITHOUT evidence (optional default)
    await pool.query(
      `UPDATE docutracker_documents SET last_confirmed_physical_custodian_id = $2 WHERE id = $1`,
      [PHYS_DOC_ID, U_ALT_1]
    );
    const physResult = await physicalSig.recordPhysicalSignature(pool, alt1User, PHYS_DOC_ID, {
      acknowledged_personal_signature: true,
      workflow_action: 'standalone',
    });
    const sigRow = physResult.physical_signature || physResult.signature;
    assert.equal(sigRow.oic_designation_id, d1.id);
    assert.equal(sigRow.on_behalf_of_user_id, U_PRIMARY);
    assert.equal(
      sigRow.acting_capacity_label,
      'Officer-in-Charge, Accounting Office'
    );

    // 8. Revoke OIC designation -> alternate immediately loses delegated authority
    const revoked = await oic.revokeOicDesignation(pool, verifierUser, d1.id, {
      revocation_reason: 'Primary officer returned early',
    });
    assert.equal(revoked.status, 'revoked');
    const afterRevoke = await oic.findActiveOicDesignationForStep(pool, {
      alternateUserId: U_ALT_1,
      primaryUserId: U_PRIMARY,
      documentType: 'purchaseRequest',
      workflowVersion: 1,
      workflowStepId: stepId,
      action: 'sign_in_app',
      requirePinnedStep: true,
    });
    assert.equal(afterRevoke, null);

    // Confidential memorandum access blocked for unrelated staff
    await assert.rejects(
      () => oic.getAuthorizedMemorandumDownload(pool, otherUser, d1.id),
      (e) => e.status === 403
    );

    // Verify historical physical signature record remains intact after revocation
    const sigCheck = await pool.query(
      `SELECT oic_designation_id, acting_capacity_label FROM docutracker_physical_signatures WHERE document_id = $1`,
      [PHYS_DOC_ID]
    );
    assert.equal(sigCheck.rowCount, 1);
    assert.equal(sigCheck.rows[0].oic_designation_id, d1.id);
  } finally {
    await pool.end();
    await dropDisposable(name);
  }
});
