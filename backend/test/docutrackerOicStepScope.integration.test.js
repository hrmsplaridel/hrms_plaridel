'use strict';

require('./helpers/isolatedSignatureDependencies');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client, Pool } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const workflow = require('../src/services/docutrackerWorkflowService');
const oic = require('../src/services/docutrackerOicDesignationService');
const enrollment = require('../src/services/docutrackerSignatureEnrollmentService');
const builder = require('../src/services/docutrackerDocumentBuilderService');
const physicalSig = require('../src/services/docutrackerPhysicalSignatureService');
const physicalCustody = require('../src/services/docutrackerPhysicalCustodyService');
const { withSigningRequest } = require('../src/services/signatureAuthorization');

const DATABASE_NAME = /^hrms_docutracker_oic_step_[a-f0-9]{16}$/;

const DEPT_ID = '55555555-5555-4555-8555-555555555511';
const U_CREATOR = '66666666-6666-4666-8666-666666666600';
const U_MANAGER = '66666666-6666-4666-8666-666666666601';
const U_VERIFIER = '66666666-6666-4666-8666-666666666602';
const U_PRIMARY_1 = '66666666-6666-4666-8666-666666666603';
const U_PRIMARY_2 = '66666666-6666-4666-8666-666666666604';
const U_BACKUP_2 = '66666666-6666-4666-8666-666666666605';
const U_ADMIN_BACKUP = '66666666-6666-4666-8666-666666666606';
const U_PRIMARY_3 = '66666666-6666-4666-8666-666666666607';
const U_OTHER_PRIMARY = '66666666-6666-4666-8666-666666666608';

const APPROVED_OIC_MEMO_ID = '77777777-7777-4777-8777-777777777701';
const DOC_NO_SIG_ID = '77777777-7777-4777-8777-777777777702';
const DOC_IN_APP_ID = '77777777-7777-4777-8777-777777777703';
const DOC_PHYS_ID = '77777777-7777-4777-8777-777777777704';
const DOC_LEGACY_PENDING_ID = '77777777-7777-4777-8777-777777777705';
const DOC_CONCURRENCY_ID = '77777777-7777-4777-8777-777777777706';
const DOC_V2_ID = '77777777-7777-4777-8777-777777777707';
const DOC_RELEASE_ID = '77777777-7777-4777-8777-777777777708';
const DOC_ROLLBACK_ID = '77777777-7777-4777-8777-777777777709';
const SIG_FIELD_IN_APP_ID = '88888888-8888-4888-8888-888888888801';
const SIG_FIELD_ROLLBACK_ID = '88888888-8888-4888-8888-888888888802';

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
  const name = `hrms_docutracker_oic_step_${crypto.randomBytes(8).toString('hex')}`;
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

async function bootstrapBaselineAndMigrations38To45(client, expectedName) {
  await assertDbIdentity(client, expectedName);
  await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  await client.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
  await client.query('CREATE EXTENSION IF NOT EXISTS btree_gist');

  // Minimal HRMS core + pre-Migration-38 DocuTracker tables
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
      email TEXT NULL,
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
      step_order INT NULL,
      escalation_level INT NULL,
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
      title TEXT NOT NULL,
      description TEXT NULL,
      file_path TEXT NULL,
      file_name TEXT NULL,
      status TEXT NOT NULL DEFAULT 'in_review',
      created_by UUID NOT NULL REFERENCES users(id),
      current_holder_id UUID NULL REFERENCES users(id),
      current_step INT NOT NULL DEFAULT 1,
      workflow_version INT NOT NULL DEFAULT 1,
      sent_time TIMESTAMPTZ NULL,
      reviewed_time TIMESTAMPTZ NULL,
      deadline_time TIMESTAMPTZ NULL,
      escalation_level INT NOT NULL DEFAULT 0,
      needs_admin_intervention BOOLEAN NOT NULL DEFAULT false,
      originating_department_id UUID NULL,
      source_module TEXT NULL,
      source_table TEXT NULL,
      source_record_id UUID NULL,
      release_required BOOLEAN NOT NULL DEFAULT false,
      released_at TIMESTAMPTZ NULL,
      released_by UUID NULL,
      released_to_department_id UUID NULL,
      confidentiality_level TEXT NULL,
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
      updated_by UUID NULL,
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
      is_overdue_log BOOLEAN NOT NULL DEFAULT false,
      is_escalation_log BOOLEAN NOT NULL DEFAULT false,
      escalation_level INT NULL,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_routing_records (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      step_order INT NOT NULL,
      assignee_id UUID NULL REFERENCES users(id),
      sent_time TIMESTAMPTZ NOT NULL DEFAULT now(),
      deadline_time TIMESTAMPTZ NULL,
      reviewed_time TIMESTAMPTZ NULL,
      status TEXT NOT NULL DEFAULT 'in_review',
      remarks TEXT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (document_id, step_order)
    );
    CREATE TABLE docutracker_routing_record_assignees (
      routing_record_id UUID NOT NULL REFERENCES docutracker_routing_records(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id),
      PRIMARY KEY (routing_record_id, user_id)
    );
    CREATE TABLE docutracker_transition_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      actor_id UUID NOT NULL REFERENCES users(id),
      response_payload JSONB NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (document_id, action, idempotency_key)
    );
    CREATE TABLE docutracker_document_files (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      mime_type TEXT NULL,
      file_size BIGINT NULL,
      checksum TEXT NULL,
      version INT NOT NULL DEFAULT 1,
      uploaded_by UUID NULL REFERENCES users(id),
      is_current BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_signature_assets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_user_id UUID NOT NULL REFERENCES users(id),
      image_bytes BYTEA NOT NULL,
      mime_type TEXT NOT NULL,
      source_type TEXT NOT NULL,
      display_name TEXT NULL,
      is_saved BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_signature_fields (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      page_number INT NOT NULL DEFAULT 1,
      position_x DOUBLE PRECISION NOT NULL DEFAULT 0.1,
      position_y DOUBLE PRECISION NOT NULL DEFAULT 0.1,
      width DOUBLE PRECISION NOT NULL DEFAULT 0.25,
      height DOUBLE PRECISION NOT NULL DEFAULT 0.08,
      assigned_signer_id UUID NOT NULL REFERENCES users(id),
      label TEXT NOT NULL DEFAULT 'Signature',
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
    CREATE TABLE docutracker_release_policies (
      document_type TEXT PRIMARY KEY,
      requires_release BOOLEAN NOT NULL DEFAULT false,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_document_releases (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      recipient_department_id UUID NULL,
      released_by UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE official_signatories (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      role_key TEXT NOT NULL,
      employee_id UUID NOT NULL REFERENCES users(id),
      position_title TEXT NULL,
      effective_from DATE NOT NULL,
      effective_to DATE NULL,
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE primary_reviewer_designations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      department_id UUID NULL REFERENCES departments(id),
      employee_id UUID NOT NULL REFERENCES users(id),
      effective_from DATE NOT NULL,
      effective_to DATE NULL,
      is_active BOOLEAN NOT NULL DEFAULT true
    );
    CREATE TABLE department_reviewer_backups (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      department_id UUID NULL REFERENCES departments(id),
      employee_id UUID NOT NULL REFERENCES users(id),
      backup_rank INT NOT NULL DEFAULT 1,
      effective_from DATE NOT NULL,
      effective_to DATE NULL,
      is_active BOOLEAN NOT NULL DEFAULT true
    );
  `);

  // Apply actual Migrations 38 through 45 in exact order
  const migDir = path.join(__dirname, '..', 'scripts', 'migrations', 'docutracker');
  const orderedMigrations = [
    'migrate-docutracker-physical-custody-v1.sql',
    'migrate-docutracker-physical-recovery-v1.sql',
    'migrate-docutracker-physical-access-v1.sql',
    'migrate-docutracker-external-registration-v1.sql',
    'migrate-docutracker-dynamic-signatures-v1.sql',
    'migrate-docutracker-signature-enrollment-v1.sql',
    'migrate-docutracker-oic-designations-v1.sql',
    'migrate-docutracker-oic-step-scope-v1.sql',
  ];
  for (const f of orderedMigrations) {
    const sql = fs.readFileSync(path.join(migDir, f), 'utf8');
    await client.query(sql);
  }
  // Re-apply Migration 45 to verify strict idempotency
  const m45 = fs.readFileSync(
    path.join(migDir, 'migrate-docutracker-oic-step-scope-v1.sql'),
    'utf8'
  );
  await client.query(m45);
  const signingSchema = fs.readFileSync(path.join(migDir, '..', '20261116_signature_security.sql'), 'utf8');
  await client.query(signingSchema);
}

async function seedWorkflow(pool, { documentType, version = 1, steps }) {
  await pool.query(
    `INSERT INTO docutracker_routing_config_versions (document_type, version, steps, review_deadline_hours)
     VALUES ($1, $2, $3::jsonb, 24)
     ON CONFLICT (document_type, version) DO UPDATE SET steps = EXCLUDED.steps`,
    [documentType, version, JSON.stringify(steps)]
  );
  const stepIds = {};
  for (const s of steps) {
    const res = await pool.query(
      `INSERT INTO docutracker_workflow_steps
         (document_type, workflow_version, step_order, label, enabled,
          assignee_source, requires_signature, requires_physical_receipt,
          signature_policy, signature_evidence_policy)
       VALUES ($1, $2, $3, $4, true, 'specific_users', $5, $6, $7, $8)
       RETURNING id`,
      [
        documentType,
        version,
        s.step_order,
        s.label,
        s.signature_policy !== 'none',
        Boolean(s.requires_physical_receipt),
        s.signature_policy || 'none',
        s.signature_evidence_policy || 'not_required',
      ]
    );
    const sid = res.rows[0].id;
    stepIds[s.step_order] = sid;
    const userIds = s.user_ids || [];
    for (let i = 0; i < userIds.length; i += 1) {
      await pool.query(
        `INSERT INTO docutracker_workflow_step_assignees
           (step_id, user_id, is_primary, backup_rank, is_enabled, allowed_actions)
         VALUES ($1::uuid, $2::uuid, $3, $4, true, $5::text[])`,
        [
          sid,
          userIds[i],
          i === 0,
          i === 0 ? null : i,
          s.allowed_actions || ['approve', 'forward', 'return', 'reject'],
        ]
      );
    }
  }
  return stepIds;
}

test('Migration 45 actual PostgreSQL verification: mandatory step-scoped OIC, legacy compatibility, pending docs, assignee changes, concurrency & physical/signing regressions', async () => {
  const disposable = await createDisposable();
  const pool = new Pool({ connectionString: disposable.connectionString, max: 6 });
  try {
    const setupClient = await pool.connect();
    try {
      await bootstrapBaselineAndMigrations38To45(setupClient, disposable.name);
    } finally {
      setupClient.release();
    }

    // 1. Verify Migration 45 schema objects exist
    const colCheck = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'docutracker_oic_designation_scopes'
         AND column_name IN ('scope_type','workflow_version','workflow_step_id','step_order_snapshot','step_label_snapshot')`
    );
    assert.equal(colCheck.rowCount, 5);
    const conCheck = await pool.query(
      `SELECT conname FROM pg_constraint
       WHERE conname IN ('docutracker_oic_scopes_type_check', 'docutracker_oic_scopes_step_integrity')`
    );
    assert.equal(conCheck.rowCount, 2);
    const idxCheck = await pool.query(
      `SELECT indexname FROM pg_indexes WHERE indexname = 'idx_dt_oic_scopes_step_lookup'`
    );
    assert.equal(idxCheck.rowCount, 1);

    // Seed org + users + permissions
    await pool.query(`INSERT INTO departments (id, name) VALUES ($1::uuid, 'Budget Office')`, [DEPT_ID]);
    const users = [
      [U_CREATOR, 'Document Creator', 'employee'],
      [U_MANAGER, 'OIC Manager', 'hr'],
      [U_VERIFIER, 'Independent Verifier', 'hr'],
      [U_PRIMARY_1, 'Step 1 Primary', 'employee'],
      [U_PRIMARY_2, 'Step 2 Primary', 'employee'],
      [U_BACKUP_2, 'Step 2 Backup', 'employee'],
      [U_ADMIN_BACKUP, 'Admin Backup', 'admin'],
      [U_PRIMARY_3, 'Step 3 Primary', 'employee'],
      [U_OTHER_PRIMARY, 'Replacement Primary', 'employee'],
    ];
    for (const [id, name, role] of users) {
      await pool.query(
        `INSERT INTO users (id, full_name, role, is_active, employment_status) VALUES ($1::uuid, $2, $3, true, 'active')`,
        [id, name, role]
      );
      await pool.query(
        `INSERT INTO assignments (employee_id, department_id, is_active, effective_from) VALUES ($1::uuid, $2::uuid, true, CURRENT_DATE - 30)`,
        [id, DEPT_ID]
      );
    }

    // Grant OIC manage & verify + signature enrollment verify permissions
    await pool.query(
      `INSERT INTO docutracker_permissions (user_id, document_type, action, granted) VALUES
         ($1::uuid, '*', 'manage_oic_designations', true),
         ($2::uuid, '*', 'verify_oic_designations', true),
         ($2::uuid, '*', 'verify_signature_enrollment', true),
         ($1::uuid, '*', 'view', true)`,
      [U_MANAGER, U_VERIFIER]
    );

    // Seed approved OIC memorandum document inside DocuTracker
    await pool.query(
      `INSERT INTO docutracker_documents
         (id, document_type, document_number, title, status, created_by, current_holder_id, current_step, workflow_version)
       VALUES ($1::uuid, 'memo', 'MEMO-2026-OIC-01', 'Office Order Designating Officer-in-Charge', 'approved', $2::uuid, $2::uuid, 1, 1)`,
      [APPROVED_OIC_MEMO_ID, U_MANAGER]
    );
    await pool.query(
      `INSERT INTO docutracker_document_contents (document_id, pages, revision)
       VALUES ($1::uuid, '[{"insert":"Office Order OIC Designation\\n"}]'::jsonb, 1)`,
      [APPROVED_OIC_MEMO_ID]
    );

    // Seed verified active personal signature enrollments for U_PRIMARY_2 and U_BACKUP_2 (for Section 8)
    const primaryAssetRes = await pool.query(
      `INSERT INTO docutracker_signature_assets (owner_user_id, image_bytes, mime_type, source_type, display_name, is_saved)
       VALUES ($1::uuid, $2, 'image/png', 'drawn', 'Primary Verified', true) RETURNING id`,
      [U_PRIMARY_2, SAMPLE_PNG]
    );
    const primaryAssetId = primaryAssetRes.rows[0].id;
    await pool.query('UPDATE docutracker_signature_assets SET image_bytes = $2 WHERE id = $1', [
      primaryAssetId, require('../src/services/signatureSecurity').encryptSignature(SAMPLE_PNG, {
        assetId: primaryAssetId, ownerId: U_PRIMARY_2, mimeType: 'image/png',
      }),
    ]);
    const backupAssetRes = await pool.query(
      `INSERT INTO docutracker_signature_assets (owner_user_id, image_bytes, mime_type, source_type, display_name, is_saved)
       VALUES ($1::uuid, $2, 'image/png', 'drawn', 'Backup Verified', true) RETURNING id`,
      [U_BACKUP_2, SAMPLE_PNG]
    );
    const backupAssetId = backupAssetRes.rows[0].id;
    await pool.query('UPDATE docutracker_signature_assets SET image_bytes = $2 WHERE id = $1', [
      backupAssetId, require('../src/services/signatureSecurity').encryptSignature(SAMPLE_PNG, {
        assetId: backupAssetId, ownerId: U_BACKUP_2, mimeType: 'image/png',
      }),
    ]);
    await pool.query(
      `INSERT INTO docutracker_signature_enrollments
         (user_id, version_no, asset_id, status, verified_by, verified_at, verification_method, activated_at)
       VALUES ($1::uuid, 1, $2::uuid, 'active', $3::uuid, now(), 'in_person_id', now())`,
      [U_PRIMARY_2, primaryAssetId, U_VERIFIER]
    );
    const enrBackupRes = await pool.query(
      `INSERT INTO docutracker_signature_enrollments
         (user_id, version_no, asset_id, status, verified_by, verified_at, verification_method, activated_at)
       VALUES ($1::uuid, 1, $2::uuid, 'active', $3::uuid, now(), 'in_person_id', now()) RETURNING id`,
      [U_BACKUP_2, backupAssetId, U_VERIFIER]
    );
    const enrBackup = enrBackupRes.rows[0];

    // Seed 3-step workflow: purchaseRequest v1 (Step 2 = No Signature Required)
    const prStepsV1 = await seedWorkflow(pool, {
      documentType: 'purchaseRequest',
      version: 1,
      steps: [
        { step_order: 1, label: 'Initial Check', signature_policy: 'none', user_ids: [U_PRIMARY_1] },
        { step_order: 2, label: 'Budget Review', signature_policy: 'none', user_ids: [U_PRIMARY_2, U_BACKUP_2, U_ADMIN_BACKUP], requires_physical_receipt: false },
        { step_order: 3, label: 'Final Approval', signature_policy: 'none', user_ids: [U_PRIMARY_3, U_BACKUP_2] },
      ],
    });
    // Seed 3-step workflow: voucher v1 (Step 2 = In-App Signature)
    const inAppSteps = await seedWorkflow(pool, {
      documentType: 'voucher',
      version: 1,
      steps: [
        { step_order: 1, label: 'Prepare', signature_policy: 'none', user_ids: [U_PRIMARY_1] },
        { step_order: 2, label: 'Certify Funds', signature_policy: 'in_app', user_ids: [U_PRIMARY_2, U_BACKUP_2] },
        { step_order: 3, label: 'Approve Voucher', signature_policy: 'none', user_ids: [U_PRIMARY_3] },
      ],
    });
    // Seed 3-step workflow: contract v1 (Step 2 = Physical Signature + optional evidence + physical receipt)
    const physSteps = await seedWorkflow(pool, {
      documentType: 'contract',
      version: 1,
      steps: [
        { step_order: 1, label: 'Draft', signature_policy: 'none', user_ids: [U_PRIMARY_1] },
        { step_order: 2, label: 'Physical Endorsement', signature_policy: 'physical', signature_evidence_policy: 'optional', requires_physical_receipt: true, user_ids: [U_PRIMARY_2, U_BACKUP_2] },
        { step_order: 3, label: 'Final Seal', signature_policy: 'none', user_ids: [U_PRIMARY_3] },
      ],
    });
    // Seed purchaseRequest v2 (reordered steps for Section 6)
    const prStepsV2 = await seedWorkflow(pool, {
      documentType: 'purchaseRequest',
      version: 2,
      steps: [
        { step_order: 1, label: 'Initial Check', signature_policy: 'none', user_ids: [U_PRIMARY_1] },
        { step_order: 2, label: 'Procurement Review', signature_policy: 'none', user_ids: [U_PRIMARY_2, U_BACKUP_2] },
        { step_order: 3, label: 'Final Approval', signature_policy: 'none', user_ids: [U_PRIMARY_3] },
      ],
    });

    // Helper to seed an active Step 2 document
    async function seedDocAtStep2({ id, documentType, version = 1, format = 'digital_only', custodian = null, legacyBackupSnapshot = false }) {
      const occ = crypto.randomUUID();
      await pool.query(
        `INSERT INTO docutracker_documents
           (id, document_type, document_number, title, status, created_by, current_holder_id,
            current_step, workflow_version, current_step_occurrence_id, registration_mode,
            document_format, last_confirmed_physical_custodian_id, sent_time)
         VALUES ($1::uuid, $2, $3, $4, 'in_review', $5::uuid, $6::uuid, 2, $7, $8::uuid, 'native', $9, $10::uuid, now())`,
        [id, documentType, `TRK-${id.slice(-4)}`, `Test ${documentType}`, U_CREATOR, U_PRIMARY_2, version, occ, format, custodian]
      );
      await pool.query(
        `INSERT INTO docutracker_document_contents (document_id, pages, revision)
         VALUES ($1::uuid, '[{"insert":"Synthetic test content\\n"}]'::jsonb, 1)`,
        [id]
      );
      const rr1 = await pool.query(
        `INSERT INTO docutracker_routing_records (document_id, step_order, assignee_id, status, reviewed_time)
         VALUES ($1::uuid, 1, $2::uuid, 'approved', now()) RETURNING id`,
        [id, U_PRIMARY_1]
      );
      await pool.query(`INSERT INTO docutracker_routing_record_assignees (routing_record_id, user_id) VALUES ($1::uuid, $2::uuid)`, [rr1.rows[0].id, U_PRIMARY_1]);
      const rr2 = await pool.query(
        `INSERT INTO docutracker_routing_records (document_id, step_order, assignee_id, status, occurrence_id)
         VALUES ($1::uuid, 2, $2::uuid, 'in_review', $3::uuid) RETURNING id`,
        [id, U_PRIMARY_2, occ]
      );
      await pool.query(`INSERT INTO docutracker_routing_record_assignees (routing_record_id, user_id) VALUES ($1::uuid, $2::uuid)`, [rr2.rows[0].id, U_PRIMARY_2]);
      if (legacyBackupSnapshot) {
        await pool.query(`INSERT INTO docutracker_routing_record_assignees (routing_record_id, user_id) VALUES ($1::uuid, $2::uuid)`, [rr2.rows[0].id, U_BACKUP_2]);
      }
      return { rr2Id: rr2.rows[0].id, occ };
    }

    await seedDocAtStep2({ id: DOC_NO_SIG_ID, documentType: 'purchaseRequest', version: 1 });
    await seedDocAtStep2({ id: DOC_IN_APP_ID, documentType: 'voucher', version: 1 });
    await seedDocAtStep2({ id: DOC_PHYS_ID, documentType: 'contract', version: 1, format: 'physical_and_digital', custodian: U_PRIMARY_1 });
    await seedDocAtStep2({ id: DOC_LEGACY_PENDING_ID, documentType: 'purchaseRequest', version: 1, legacyBackupSnapshot: true });
    await seedDocAtStep2({ id: DOC_CONCURRENCY_ID, documentType: 'purchaseRequest', version: 1 });
    await seedDocAtStep2({ id: DOC_V2_ID, documentType: 'purchaseRequest', version: 2 });
    await seedDocAtStep2({ id: DOC_ROLLBACK_ID, documentType: 'voucher', version: 1 });

    // Seed signature fields assigned to U_PRIMARY_2 on DOC_IN_APP_ID and DOC_ROLLBACK_ID
    await pool.query(
      `INSERT INTO docutracker_signature_fields (id, document_id, assigned_signer_id, label, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Certifying Officer', $4::uuid),
              ($5::uuid, $6::uuid, $3::uuid, 'Certifying Officer', $4::uuid)`,
      [SIG_FIELD_IN_APP_ID, DOC_IN_APP_ID, U_PRIMARY_2, U_CREATOR, SIG_FIELD_ROLLBACK_ID, DOC_ROLLBACK_ID]
    );

    // Seed an approved awaiting-release document for Release check (Section 2)
    await pool.query(
      `INSERT INTO docutracker_documents
         (id, document_type, document_number, title, status, created_by, current_holder_id, current_step, workflow_version, release_required)
       VALUES ($1::uuid, 'purchaseRequest', 'TRK-REL', 'Approved PR', 'approved', $2::uuid, NULL, 3, 1, true)`,
      [DOC_RELEASE_ID, U_CREATOR]
    );

    // =========================================================================
    // SECTION 2: MANDATORY BACKUP AUTHORIZATION (NO OIC -> BLOCKED ON ALL)
    // =========================================================================
    const backupUser = { id: U_BACKUP_2, role: 'employee' };
    const adminBackupUser = { id: U_ADMIN_BACKUP, role: 'admin' };
    const primaryUser = { id: U_PRIMARY_2, role: 'employee' };

    for (const action of ['approve', 'forward', 'return', 'reject']) {
      await assert.rejects(
        () => workflow.transitionDocument(pool, backupUser, DOC_NO_SIG_ID, action, { remarks: 'unauth' }),
        (err) => err.code === 'FORBIDDEN'
      );
    }
    // Admin role assigned as Backup WITHOUT OIC is also blocked!
    await assert.rejects(
      () => workflow.transitionDocument(pool, adminBackupUser, DOC_NO_SIG_ID, 'approve', { remarks: 'admin backup' }),
      (err) => err.code === 'FORBIDDEN'
    );
    // In-app signing, own signature field, physical signing, and release all blocked
    await assert.rejects(
      () => builder.signDocumentField(pool, backupUser, DOC_IN_APP_ID, SIG_FIELD_IN_APP_ID, { signature_asset_id: backupAssetId }),
      (err) => err.code === 'FORBIDDEN'
    );
    await assert.rejects(
      () => builder.addOwnSignatureField(pool, backupUser, DOC_IN_APP_ID, { page_number: 1, position_x: 0.2, position_y: 0.2, width: 0.2, height: 0.08, signature_asset_id: backupAssetId }),
      (err) => err.code === 'FORBIDDEN'
    );
    await assert.rejects(
      () => physicalSig.recordPhysicalSignature(pool, backupUser, DOC_PHYS_ID, { acknowledged_personal_signature: true, workflow_action: 'standalone' }),
      (err) => err.code === 'FORBIDDEN'
    );
    await assert.rejects(
      () => physicalSig.recordPhysicalSignature(pool, backupUser, DOC_PHYS_ID, { acknowledged_personal_signature: true, workflow_action: 'approve' }),
      (err) => err.code === 'FORBIDDEN'
    );
    await assert.rejects(
      () => physicalSig.recordPhysicalSignature(pool, backupUser, DOC_PHYS_ID, { acknowledged_personal_signature: true, workflow_action: 'forward' }),
      (err) => err.code === 'FORBIDDEN'
    );
    // Release permission is never granted by Backup status
    const relDoc = (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_RELEASE_ID])).rows[0];
    assert.equal(await workflow.canReleaseDocument(pool, { user: backupUser, document: relDoc }), false);

    // Independent Physical Receipt Only vs Combined Receipt & Approve (Section 2 & 8)
    const physDocRow = (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_PHYS_ID])).rows[0];
    const handoffRes = await physicalCustody.openPhysicalHandoffForTransition(pool, {
      document: physDocRow,
      actorId: U_PRIMARY_1,
      receiverIds: [U_PRIMARY_2, U_BACKUP_2],
      destinationDepartmentId: DEPT_ID,
      expectedReceiptAt: new Date(Date.now() + 86400_000),
      workflowTransitionAction: 'approved',
    });
    await pool.query(
      `UPDATE docutracker_documents SET physical_receipt_gate_handoff_id = $2::uuid WHERE id = $1::uuid`,
      [DOC_PHYS_ID, handoffRes.id]
    );
    const physApprovalCheck = await workflow.describePhysicalApproval(
      pool,
      backupUser,
      (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_PHYS_ID])).rows[0]
    );
    assert.equal(physApprovalCheck.can_approve, false);
    assert.equal(physApprovalCheck.approval_block, 'backup_requires_oic');

    // Attempt Combined Receipt & Approve without OIC -> REJECTED!
    await assert.rejects(
      () => physicalCustody.confirmPhysicalReceipt(pool, backupUser, DOC_PHYS_ID, handoffRes.id, {
        confirmedOriginalInHand: true,
        method: 'qr',
        qrToken: handoffRes.qr_token,
        alsoApprove: true,
        approvalAcknowledged: true,
      }),
      (err) => err.status === 403 || err.code === 'FORBIDDEN' || err.status === 400
    );
    // Independent Receipt-Only STILL SUCCEEDS for designated physical receiver!
    const receiptOnly = await physicalCustody.confirmPhysicalReceipt(pool, backupUser, DOC_PHYS_ID, handoffRes.id, {
      confirmedOriginalInHand: true,
      method: 'qr',
      qrToken: handoffRes.qr_token,
      alsoApprove: false,
    });
    assert.equal(receiptOnly.also_approved, false);
    assert.equal(receiptOnly.status, 'received');

    // =========================================================================
    // SECTION 4: LEGACY MIGRATION 44 WILDCARD SCOPE FAILS CLOSED + NO PRIMARY LOCKOUT
    // =========================================================================
    const legacyOicId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO docutracker_oic_designations
         (id, primary_user_id, alternate_user_id, acting_title, reason,
          effective_start_at, effective_end_at, primary_authority_mode,
          allowed_actions, memo_source, memo_number, memo_date,
          memo_document_id, status, submitted_by, verified_by, verified_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Legacy Broad OIC', 'Pre-M45 broad designation',
               now() - interval '1 hour', now() + interval '5 days', 'suspend_primary',
               ARRAY['approve','forward','return','reject','sign_in_app','sign_physical']::text[],
               'docutracker_document', 'OM-LEGACY-44', CURRENT_DATE,
               $4::uuid, 'approved', $5::uuid, $6::uuid, now())`,
      [legacyOicId, U_PRIMARY_2, U_BACKUP_2, APPROVED_OIC_MEMO_ID, U_MANAGER, U_VERIFIER]
    );
    await pool.query(
      `INSERT INTO docutracker_oic_designation_scopes
         (designation_id, primary_user_id, document_type, signatory_role, scope_type,
          effective_range, is_approved_active)
       VALUES ($1::uuid, $2::uuid, 'purchaseRequest', '*', 'signatory_role',
               tstzrange(now() - interval '1 hour', now() + interval '5 days', '[)'), true)`,
      [legacyOicId, U_PRIMARY_2]
    );

    // Backup with legacy wildcard '*' CANNOT approve Step 2 (fails closed!)
    const legacyBackupAuth = await workflow.authorizeStepWorkflowAction(pool, {
      user: backupUser,
      document: (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_NO_SIG_ID])).rows[0],
      action: 'approve',
    });
    assert.equal(legacyBackupAuth.allowed, false);
    assert.equal(legacyBackupAuth.block_code, 'oic_scope_mismatch');
    assert.match(legacyBackupAuth.block_message, /legacy broad scope/i);

    // Legacy wildcard suspend_primary MUST NOT lock out Primary Assignee!
    const primaryNotLocked = await workflow.authorizeStepWorkflowAction(pool, {
      user: primaryUser,
      document: (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_NO_SIG_ID])).rows[0],
      action: 'approve',
    });
    assert.equal(primaryNotLocked.allowed, true);
    assert.equal(primaryNotLocked.acting_as, 'primary');

    // Revoke legacy wildcard so it doesn't interfere with later scope tests
    await oic.revokeOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, legacyOicId, {
      revocation_reason: 'Replaced by step-scoped OIC',
    });

    // =========================================================================
    // SECTION 5: PRE-MIGRATION-45 PENDING DOC WITH HISTORICAL BACKUP ROUTING ROW
    // =========================================================================
    const legacyDocRow = (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_LEGACY_PENDING_ID])).rows[0];
    // Old routing snapshot CANNOT authorize backup decision
    await assert.rejects(
      () => workflow.transitionDocument(pool, backupUser, DOC_LEGACY_PENDING_ID, 'approve', {}),
      (err) => err.code === 'FORBIDDEN'
    );
    // Required Actions (viewer_is_routing_assignee) MUST be false for unauthorized backup
    const preOicList = await workflow.filterDocumentsViewableByUser(pool, backupUser, [legacyDocRow]);
    const preOicEntry = preOicList.find((r) => r.id === DOC_LEGACY_PENDING_ID);
    assert.equal(preOicEntry ? preOicEntry.viewer_is_routing_assignee : false, false);

    // =========================================================================
    // SECTION 3: EXACT STEP-SPECIFIC LIFECYCLE (PENDING -> SCHEDULED -> ACTIVE -> STEP 3 BLOCKED)
    // =========================================================================
    const todayIso = new Date().toISOString().slice(0, 10);
    const futureStart = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
    const futureEnd = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
    const activeEnd = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);

    // 3a. Scheduled OIC (starts in 2 days)
    const schedOic = await oic.createOicDesignation(pool, { id: U_MANAGER, role: 'hr' }, {
      primary_user_id: U_PRIMARY_2,
      alternate_user_id: U_BACKUP_2,
      acting_title: 'OIC Budget Office (Scheduled)',
      reason: 'Scheduled travel',
      effective_start_at: futureStart,
      effective_end_at: futureEnd,
      workflow_step_ids: [prStepsV1[2]],
      allowed_actions: ['approve', 'forward', 'return'],
      memo_source: 'docutracker_document',
      memo_document_id: APPROVED_OIC_MEMO_ID,
      memo_number: 'OM-2026-SCHED',
      memo_date: todayIso,
    });
    // Pending verification blocks backup
    const pendAuth = await workflow.authorizeStepWorkflowAction(pool, {
      user: backupUser,
      document: (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_NO_SIG_ID])).rows[0],
      action: 'approve',
    });
    assert.equal(pendAuth.allowed, false);
    assert.equal(pendAuth.block_code, 'oic_pending_verification');

    // Verify scheduled OIC -> still blocked until effective_start_at!
    await oic.verifyOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, schedOic.id, {
      authenticity_verification_source: 'approved_docutracker_record',
      verification_remarks: 'Verified scheduled memo',
    });
    const schedAuth = await workflow.authorizeStepWorkflowAction(pool, {
      user: backupUser,
      document: (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_NO_SIG_ID])).rows[0],
      action: 'approve',
    });
    assert.equal(schedAuth.allowed, false);
    assert.equal(schedAuth.block_code, 'oic_scheduled');
    await oic.revokeOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, schedOic.id, {
      revocation_reason: 'Cleanup scheduled test',
    });

    // 3b. Active Step 2 OIC for purchaseRequest v1 (No Signature Required!)
    const activePrOic = await oic.createOicDesignation(pool, { id: U_MANAGER, role: 'hr' }, {
      primary_user_id: U_PRIMARY_2,
      alternate_user_id: U_BACKUP_2,
      acting_title: 'Officer-in-Charge, Budget Office',
      reason: 'Primary on official seminar',
      effective_start_at: todayIso,
      effective_end_at: activeEnd,
      workflow_step_ids: [prStepsV1[2]],
      allowed_actions: ['approve', 'forward', 'return'],
      memo_source: 'docutracker_document',
      memo_document_id: APPROVED_OIC_MEMO_ID,
      memo_number: 'OM-2026-ACTIVE-S2',
      memo_date: todayIso,
    });
    await oic.verifyOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, activePrOic.id, {
      authenticity_verification_source: 'approved_docutracker_record',
      verification_remarks: 'Verified active Step 2 OIC',
    });

    // Legacy pending doc now appears in Required Actions for active OIC!
    const withOicList = await workflow.filterDocumentsViewableByUser(pool, backupUser, [legacyDocRow]);
    const withOicEntry = withOicList.find((r) => r.id === DOC_LEGACY_PENDING_ID);
    assert.equal(withOicEntry?.viewer_is_routing_assignee, true);
    assert.equal(withOicEntry?.viewer_acting_as_oic, true);

    // Step 2 approval by OIC routes to Step 3 (status stays in_review, NOT approved!)
    const idemKey = 'idem-oic-step2-approve-1';
    const afterStep2 = await workflow.transitionDocument(pool, backupUser, DOC_NO_SIG_ID, 'approve', {
      remarks: 'Approved Step 2 as OIC',
      idempotency_key: idemKey,
    });
    assert.equal(afterStep2.current_step, 3);
    assert.equal(afterStep2.status, 'in_review');
    assert.equal(afterStep2.current_holder_id, U_PRIMARY_3);

    // Duplicate approval with same idempotency key replays cleanly without double-transition
    const replay = await workflow.transitionDocument(pool, backupUser, DOC_NO_SIG_ID, 'approve', {
      remarks: 'Approved Step 2 as OIC',
      idempotency_key: idemKey,
    });
    assert.equal(replay.current_step, 3);

    // Verify OIC attribution written to docutracker_document_history & docutracker_oic_designation_events
    const histRow = (
      await pool.query(
        `SELECT actor_id, oic_designation_id, on_behalf_of_user_id, acting_capacity_label, metadata
         FROM docutracker_document_history
         WHERE document_id = $1::uuid AND action = 'approved'
         ORDER BY created_at DESC LIMIT 1`,
        [DOC_NO_SIG_ID]
      )
    ).rows[0];
    assert.equal(histRow.actor_id, U_BACKUP_2);
    assert.equal(histRow.oic_designation_id, activePrOic.id);
    assert.equal(histRow.on_behalf_of_user_id, U_PRIMARY_2);
    assert.equal(histRow.acting_capacity_label, 'Officer-in-Charge, Budget Office');
    assert.equal(histRow.metadata.workflow_step_id, prStepsV1[2]);

    const oicEvtCount = (
      await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM docutracker_oic_designation_events
         WHERE designation_id = $1::uuid AND event_type = 'delegated_action_used'`,
        [activePrOic.id]
      )
    ).rows[0].cnt;
    assert.equal(oicEvtCount, 1);

    // Next-step routing snapshot for Step 3 must contain ONLY U_PRIMARY_3 (NOT U_BACKUP_2!)
    const step3Snap = (
      await pool.query(
        `SELECT a.user_id FROM docutracker_routing_records rr
         JOIN docutracker_routing_record_assignees a ON a.routing_record_id = rr.id
         WHERE rr.document_id = $1::uuid AND rr.step_order = 3`,
        [DOC_NO_SIG_ID]
      )
    ).rows.map((r) => r.user_id);
    assert.deepEqual(step3Snap, [U_PRIMARY_3]);

    // Step 2 OIC CANNOT approve Step 3 (exact step isolation!)
    await assert.rejects(
      () => workflow.transitionDocument(pool, backupUser, DOC_NO_SIG_ID, 'approve', { remarks: 'try step 3' }),
      (err) => err.code === 'FORBIDDEN'
    );

    // Different workflow version (purchaseRequest v2) REJECTED by v1 OIC!
    await assert.rejects(
      () => workflow.transitionDocument(pool, backupUser, DOC_V2_ID, 'approve', { remarks: 'try v2' }),
      (err) => err.code === 'FORBIDDEN'
    );

    // Document returned from Step 3 -> Step 2 can still be acted on by active Step 2 OIC (Section 6)
    const returnedToStep2 = await workflow.transitionDocument(
      pool,
      { id: U_PRIMARY_3, role: 'employee' },
      DOC_NO_SIG_ID,
      'return',
      { remarks: 'Need budget adjustment' }
    );
    assert.equal(returnedToStep2.current_step, 2);
    assert.equal(returnedToStep2.status, 'returned');
    const reApprovedByOic = await workflow.transitionDocument(pool, backupUser, DOC_NO_SIG_ID, 'approve', {
      remarks: 'Re-approved after adjustment',
    });
    assert.equal(reApprovedByOic.current_step, 3);
    assert.equal(reApprovedByOic.status, 'in_review');

    // =========================================================================
    // SECTION 6: ASSIGNEE CHANGES & STEP RENAME
    // =========================================================================
    // Rename Step 2 -> same step ID, still authorized
    await pool.query(`UPDATE docutracker_workflow_steps SET label = 'Budget & Audit Review' WHERE id = $1::uuid`, [prStepsV1[2]]);
    const afterRenameAuth = await workflow.authorizeStepWorkflowAction(pool, {
      user: backupUser,
      document: (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_LEGACY_PENDING_ID])).rows[0],
      action: 'approve',
    });
    assert.equal(afterRenameAuth.allowed, true);

    // Change Primary Assignee on Step 2 -> old OIC immediately stops authorizing!
    await pool.query(
      `UPDATE docutracker_workflow_step_assignees SET user_id = $2::uuid
       WHERE step_id = $1::uuid AND is_primary = true`,
      [prStepsV1[2], U_OTHER_PRIMARY]
    );
    const afterPrimaryChange = await workflow.authorizeStepWorkflowAction(pool, {
      user: backupUser,
      document: (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_LEGACY_PENDING_ID])).rows[0],
      action: 'approve',
    });
    assert.equal(afterPrimaryChange.allowed, false);
    // Restore Primary, then remove Backup -> immediately blocked!
    await pool.query(
      `UPDATE docutracker_workflow_step_assignees SET user_id = $2::uuid
       WHERE step_id = $1::uuid AND is_primary = true`,
      [prStepsV1[2], U_PRIMARY_2]
    );
    await pool.query(
      `UPDATE docutracker_workflow_step_assignees SET is_enabled = false
       WHERE step_id = $1::uuid AND user_id = $2::uuid`,
      [prStepsV1[2], U_BACKUP_2]
    );
    const afterBackupRemoved = await workflow.authorizeStepWorkflowAction(pool, {
      user: backupUser,
      document: (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_LEGACY_PENDING_ID])).rows[0],
      action: 'approve',
    });
    assert.equal(afterBackupRemoved.allowed, false);
    // Restore Backup for concurrency tests
    await pool.query(
      `UPDATE docutracker_workflow_step_assignees SET is_enabled = true
       WHERE step_id = $1::uuid AND user_id = $2::uuid`,
      [prStepsV1[2], U_BACKUP_2]
    );

    // =========================================================================
    // SECTION 7 & 8: ATOMIC DELEGATED IN-APP SIGN & APPROVE, IMPERSONATION BLOCK,
    //                PHYSICAL SIGN & FORWARD (NO EVIDENCE), AND ROLLBACK
    // =========================================================================
    const voucherOic = await oic.createOicDesignation(pool, { id: U_MANAGER, role: 'hr' }, {
      primary_user_id: U_PRIMARY_2,
      alternate_user_id: U_BACKUP_2,
      acting_title: 'OIC Accounting Officer',
      reason: 'Leave coverage',
      effective_start_at: todayIso,
      effective_end_at: activeEnd,
      workflow_step_ids: [inAppSteps[2]],
      allowed_actions: ['sign_in_app', 'approve'],
      memo_source: 'docutracker_document',
      memo_document_id: APPROVED_OIC_MEMO_ID,
      memo_number: 'OM-2026-VOUCHER',
      memo_date: todayIso,
    });
    await oic.verifyOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, voucherOic.id, {
      authenticity_verification_source: 'approved_docutracker_record',
    });

    // Impersonation attempt: Backup submits Primary's signature asset -> REJECTED!
    await assert.rejects(
      () =>
        builder.signDocumentField(pool, backupUser, DOC_IN_APP_ID, SIG_FIELD_IN_APP_ID, {
          signature_asset_id: primaryAssetId,
        }),
      (err) => err.code === 'FORBIDDEN'
    );

    // Atomic Delegated Sign & Approve using Backup's own verified enrollment
    const signedApproved = await workflow.transitionDocument(pool, backupUser, DOC_IN_APP_ID, 'approve', {
      remarks: 'Signed & Approved as OIC',
      signature: { field_id: SIG_FIELD_IN_APP_ID, signature_asset_id: backupAssetId },
    });
    assert.equal(signedApproved.current_step, 3);
    const sigRow = (
      await pool.query(
        `SELECT signed_by, signature_asset_id, signature_enrollment_id, oic_designation_id, on_behalf_of_user_id, acting_capacity_label
         FROM docutracker_signature_fields WHERE id = $1::uuid`,
        [SIG_FIELD_IN_APP_ID]
      )
    ).rows[0];
    assert.equal(sigRow.signed_by, U_BACKUP_2);
    assert.equal(sigRow.signature_asset_id, backupAssetId);
    assert.equal(sigRow.signature_enrollment_id, enrBackup.id);
    assert.equal(sigRow.oic_designation_id, voucherOic.id);
    assert.equal(sigRow.on_behalf_of_user_id, U_PRIMARY_2);
    assert.equal(sigRow.acting_capacity_label, 'OIC Accounting Officer');

    // Transaction rollback test: force Step 3 to have no active assignee so transition fails AFTER signature preparation
    await pool.query(`UPDATE users SET is_active = false WHERE id = $1::uuid`, [U_PRIMARY_3]);
    await assert.rejects(
      () =>
        workflow.transitionDocument(pool, backupUser, DOC_ROLLBACK_ID, 'approve', {
          signature: { field_id: SIG_FIELD_ROLLBACK_ID, signature_asset_id: backupAssetId },
        })
    );
    const rolledBackField = (
      await pool.query(`SELECT signed_at, signed_by FROM docutracker_signature_fields WHERE id = $1::uuid`, [SIG_FIELD_ROLLBACK_ID])
    ).rows[0];
    assert.equal(rolledBackField.signed_at, null, 'Signature must roll back when workflow transition fails');
    await pool.query(`UPDATE users SET is_active = true WHERE id = $1::uuid`, [U_PRIMARY_3]);

    // Physical Sign & Forward with confirmed custody & NO evidence (optional evidence remains optional!)
    const physOic = await oic.createOicDesignation(pool, { id: U_MANAGER, role: 'hr' }, {
      primary_user_id: U_PRIMARY_2,
      alternate_user_id: U_BACKUP_2,
      acting_title: 'OIC Legal Review',
      reason: 'Seminar coverage',
      effective_start_at: todayIso,
      effective_end_at: activeEnd,
      workflow_step_ids: [physSteps[2]],
      allowed_actions: ['sign_physical', 'forward'],
      memo_source: 'docutracker_document',
      memo_document_id: APPROVED_OIC_MEMO_ID,
      memo_number: 'OM-2026-PHYS',
      memo_date: todayIso,
    });
    await oic.verifyOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, physOic.id, {
      authenticity_verification_source: 'approved_docutracker_record',
    });
    // U_BACKUP_2 already confirmed physical receipt earlier, so U_BACKUP_2 holds confirmed custody!
    const physRes = await physicalSig.recordPhysicalSignature(pool, backupUser, DOC_PHYS_ID, {
      acknowledged_personal_signature: true,
      workflow_action: 'forward',
      remarks: 'Physically signed original without mandatory photo',
    }, null);
    assert.equal(physRes.transitioned, true);
    assert.equal(physRes.document.current_step, 3);
    assert.equal(physRes.physical_signature.signed_by, U_BACKUP_2);
    assert.equal(physRes.physical_signature.oic_designation_id, physOic.id);
    assert.equal(physRes.physical_signature.evidence_file_id, null);

    // Revoking physOic must NOT transfer physical custody or alter historical signatures!
    await oic.revokeOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, physOic.id, {
      revocation_reason: 'Primary returned',
    });
    const custodianAfterRevoke = (
      await pool.query(`SELECT last_confirmed_physical_custodian_id FROM docutracker_documents WHERE id = $1::uuid`, [DOC_PHYS_ID])
    ).rows[0].last_confirmed_physical_custodian_id;
    assert.equal(custodianAfterRevoke, U_BACKUP_2, 'Revoking OIC must not alter physical custody');

    // =========================================================================
    // SECTION 7: CONCURRENT OIC REVOCATION VS DELEGATED APPROVAL (2 PG CONNECTIONS)
    // =========================================================================
    const [approveOutcome, revokeOutcome] = await Promise.allSettled([
      workflow.transitionDocument(pool, backupUser, DOC_CONCURRENCY_ID, 'approve', {
        remarks: 'Concurrent OIC approval',
      }),
      oic.revokeOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, activePrOic.id, {
        revocation_reason: 'Concurrent revocation race test',
      }),
    ]);
    assert.equal(revokeOutcome.status, 'fulfilled', 'Revocation must commit cleanly');
    if (approveOutcome.status === 'fulfilled') {
      // Serialized BEFORE revocation: doc moved to step 3 and history has valid OIC ID
      assert.equal(approveOutcome.value.current_step, 3);
    } else {
      // Serialized AFTER revocation: approval rejected with FORBIDDEN and doc stayed at step 2
      assert.equal(approveOutcome.reason.code, 'FORBIDDEN');
      const stayed = (await pool.query(`SELECT current_step FROM docutracker_documents WHERE id = $1::uuid`, [DOC_CONCURRENCY_ID])).rows[0];
      assert.equal(stayed.current_step, 2);
    }

    // After revocation, Required Actions for DOC_LEGACY_PENDING_ID immediately drops to false!
    const postRevokeList = await workflow.filterDocumentsViewableByUser(pool, backupUser, [legacyDocRow]);
    const postRevokeEntry = postRevokeList.find((r) => r.id === DOC_LEGACY_PENDING_ID);
    assert.equal(postRevokeEntry ? postRevokeEntry.viewer_is_routing_assignee : false, false);

    // Expiration boundary test (effective_end_at = now() - 1ms -> strictly rejected)
    const expOicId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO docutracker_oic_designations
         (id, primary_user_id, alternate_user_id, acting_title, reason,
          effective_start_at, effective_end_at, primary_authority_mode,
          allowed_actions, memo_source, memo_number, memo_date,
          memo_document_id, status, submitted_by, verified_by, verified_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Expired Boundary OIC', 'Boundary test',
               now() - interval '2 days', now() - interval '1 millisecond', 'co_sign_allowed',
               ARRAY['approve']::text[], 'docutracker_document', 'OM-EXP-BOUND', CURRENT_DATE,
               $4::uuid, 'approved', $5::uuid, $6::uuid, now() - interval '2 days')`,
      [expOicId, U_PRIMARY_2, U_BACKUP_2, APPROVED_OIC_MEMO_ID, U_MANAGER, U_VERIFIER]
    );
    await pool.query(
      `INSERT INTO docutracker_oic_designation_scopes
         (designation_id, primary_user_id, document_type, signatory_role, scope_type,
          workflow_version, workflow_step_id, step_order_snapshot, step_label_snapshot,
          effective_range, is_approved_active)
       VALUES ($1::uuid, $2::uuid, 'purchaseRequest', $3, 'workflow_step', 1, $4::uuid, 2, 'Budget Review',
               tstzrange(now() - interval '2 days', now() - interval '1 millisecond', '[)'), true)`,
      [expOicId, U_PRIMARY_2, `workflow_step:${prStepsV1[2]}`, prStepsV1[2]]
    );
    const expAuth = await workflow.authorizeStepWorkflowAction(pool, {
      user: backupUser,
      document: (await pool.query('SELECT * FROM docutracker_documents WHERE id = $1::uuid', [DOC_LEGACY_PENDING_ID])).rows[0],
      action: 'approve',
    });
    assert.equal(expAuth.allowed, false);
    assert.equal(expAuth.block_code, 'oic_expired');
    await pool.query(
      `UPDATE docutracker_oic_designation_scopes SET is_approved_active = false WHERE designation_id = $1::uuid`,
      [expOicId]
    );

    // Historical in-app signature from voucherOic stays completely intact after concurrent sign vs revocation!
    const raceSigFieldId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO docutracker_signature_fields (id, document_id, assigned_signer_id, label, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Second Certifier', $4::uuid)`,
      [raceSigFieldId, DOC_ROLLBACK_ID, U_PRIMARY_2, U_CREATOR]
    );
    const [signRace, revokeSignRace] = await Promise.allSettled([
      builder.signDocumentField(pool, backupUser, DOC_ROLLBACK_ID, raceSigFieldId, {
        signature_asset_id: backupAssetId,
      }),
      oic.revokeOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, voucherOic.id, {
        revocation_reason: 'Concurrent signing revocation test',
      }),
    ]);
    assert.equal(revokeSignRace.status, 'fulfilled');
    if (signRace.status === 'rejected') {
      assert.equal(signRace.reason.code, 'FORBIDDEN');
    }
    const preservedSig = (
      await pool.query(
        `SELECT signed_by, oic_designation_id, acting_capacity_label FROM docutracker_signature_fields WHERE id = $1::uuid`,
        [SIG_FIELD_IN_APP_ID]
      )
    ).rows[0];
    assert.equal(preservedSig.signed_by, U_BACKUP_2);
    assert.equal(preservedSig.oic_designation_id, voucherOic.id);
    assert.equal(preservedSig.acting_capacity_label, 'OIC Accounting Officer');

    // Concurrent delegated approval vs Admin Recovery reassignment (2 PG connections)
    const reassignOic = await oic.createOicDesignation(pool, { id: U_MANAGER, role: 'hr' }, {
      primary_user_id: U_PRIMARY_2,
      alternate_user_id: U_BACKUP_2,
      acting_title: 'OIC Budget Reassign Test',
      reason: 'Reassignment race check',
      effective_start_at: todayIso,
      effective_end_at: activeEnd,
      workflow_step_ids: [prStepsV1[2]],
      allowed_actions: ['approve'],
      memo_source: 'docutracker_document',
      memo_document_id: APPROVED_OIC_MEMO_ID,
      memo_number: 'OM-2026-REASSIGN',
      memo_date: todayIso,
    });
    await oic.verifyOicDesignation(pool, { id: U_VERIFIER, role: 'hr' }, reassignOic.id, {
      authenticity_verification_source: 'approved_docutracker_record',
    });
    const [delApproveRace, recoverRace] = await Promise.allSettled([
      workflow.transitionDocument(pool, backupUser, DOC_LEGACY_PENDING_ID, 'approve', {
        remarks: 'Delegated approve vs recovery race',
      }),
      workflow.recoverDocumentAssignment(pool, { id: U_ADMIN_BACKUP, role: 'admin' }, DOC_LEGACY_PENDING_ID, {
        current_holder_id: U_PRIMARY_2,
        remarks: 'Admin recovery concurrent check',
      }),
    ]);
    // Both serialize cleanly on FOR UPDATE of docutracker_documents (zero corruption)
    assert.ok(
      delApproveRace.status === 'fulfilled' || recoverRace.status === 'fulfilled',
      'At least one serialized operation must succeed'
    );
  } finally {
    await pool.end();
    await dropDisposable(disposable.name);
  }
});
