'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client, Pool } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { prepareDisposableSigning, protectReceipt, protectTransition, protectPhysicalSignature, fixtureSigningAttempt } =
  require('./helpers/docutrackerDisposableSigning');
const custody = protectReceipt(require('../src/services/docutrackerPhysicalCustodyService'));
const workflow = protectTransition(require('../src/services/docutrackerWorkflowService'));
const physSig = protectPhysicalSignature(require('../src/services/docutrackerPhysicalSignatureService'));
const { recordSignatureEvidence } = require('../src/services/signatureIntegrity');

const DATABASE_NAME = /^hrms_docutracker_dynsig_[a-f0-9]{16}$/;

const CREATOR = '11111111-1111-4111-8111-111111111101';
const REV1 = '11111111-1111-4111-8111-111111111102';
const REV2 = '11111111-1111-4111-8111-111111111103';
const ADMIN_ID = '11111111-1111-4111-8111-111111111104';
const MAYOR_ID = '11111111-1111-4111-8111-111111111105';
const OUTSIDER = '11111111-1111-4111-8111-111111111106';
const INACTIVE_ID = '11111111-1111-4111-8111-111111111107';
const RETURN_ONLY = '11111111-1111-4111-8111-111111111108';

const DEPT_ACC = '22222222-2222-4222-8222-222222222201';
const DEPT_MAYOR = '22222222-2222-4222-8222-222222222202';

const PRE_M42_NATIVE_DOC = '33333333-3333-4333-8333-333333333301';
const PRE_M42_EXT_DOC = '33333333-3333-4333-8333-333333333302';

const USER_CREATOR = { id: CREATOR, role: 'employee', full_name: 'Creator Staff' };
const USER_REV1 = { id: REV1, role: 'supervisor', full_name: 'Reviewer One' };
const USER_REV2 = { id: REV2, role: 'supervisor', full_name: 'Reviewer Two' };
const USER_ADMIN = { id: ADMIN_ID, role: 'admin', full_name: 'Admin User' };
const USER_MAYOR = { id: MAYOR_ID, role: 'mayor', full_name: 'Municipal Mayor' };
const USER_OUTSIDER = { id: OUTSIDER, role: 'employee', full_name: 'Outsider User' };
const USER_INACTIVE = { id: INACTIVE_ID, role: 'supervisor', full_name: 'Inactive Reviewer' };
const USER_RETURN_ONLY = { id: RETURN_ONLY, role: 'supervisor', full_name: 'Return Only Reviewer' };

function maintenanceUrl() {
  const source = process.env.DATABASE_URL;
  assert.ok(source, 'DATABASE_URL is required to create a disposable database');
  const url = new URL(source);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'Disposable database must be local');
  url.pathname = '/postgres';
  return url;
}

async function createDisposable() {
  const name = `hrms_docutracker_dynsig_${crypto.randomBytes(8).toString('hex')}`;
  assert.match(name, DATABASE_NAME);
  assert.notEqual(name, 'hrms_plaridel');
  const admin = new Client({ connectionString: maintenanceUrl().toString() });
  await admin.connect();
  try {
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    assert.equal(existing.rowCount, 0);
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
    assert.equal(found.rows[0].datname, name);
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [name]
    );
    await admin.query(`DROP DATABASE "${name}"`);
    const gone = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    assert.equal(gone.rowCount, 0);
  } finally {
    await admin.end();
  }
}

async function assertDbIdentity(client, expectedName) {
  const res = await client.query('SELECT current_database() AS db');
  assert.equal(res.rows[0].db, expectedName);
  assert.notEqual(res.rows[0].db, 'hrms_plaridel');
}

async function applyPreMigration42Schema(client, expectedName) {
  await assertDbIdentity(client, expectedName);
  await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  await client.query(`
    CREATE TABLE users (
      id UUID PRIMARY KEY,
      role TEXT,
      is_active BOOLEAN DEFAULT true,
      employment_status TEXT DEFAULT 'active',
      date_hired DATE,
      separation_date DATE,
      full_name TEXT,
      email TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE departments (
      id UUID PRIMARY KEY,
      name TEXT,
      is_active BOOLEAN DEFAULT true
    );
    CREATE TABLE positions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      name TEXT
    );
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
    CREATE TABLE primary_reviewer_designations (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      scope_key TEXT,
      department_id UUID,
      employee_id UUID,
      position_id UUID,
      position_title_snapshot TEXT,
      effective_from DATE NOT NULL DEFAULT DATE '2020-01-01',
      effective_to DATE,
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE department_reviewer_backups (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      department_id UUID,
      employee_id UUID,
      backup_rank INTEGER NOT NULL DEFAULT 1,
      effective_from DATE NOT NULL DEFAULT DATE '2020-01-01',
      effective_to DATE,
      is_active BOOLEAN NOT NULL DEFAULT true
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
      remarks TEXT,
      created_by UUID,
      updated_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE SEQUENCE docutracker_document_number_seq START 10;
    CREATE TABLE docutracker_documents (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_number TEXT UNIQUE,
      document_type TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      file_path TEXT,
      file_name TEXT,
      source_module TEXT,
      source_table TEXT,
      source_record_id UUID,
      source_title TEXT,
      created_by UUID REFERENCES users(id),
      originating_department_id UUID REFERENCES departments(id),
      current_holder_id UUID REFERENCES users(id),
      current_step INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      confidentiality_level TEXT DEFAULT 'internal',
      sent_time TIMESTAMPTZ,
      deadline_time TIMESTAMPTZ,
      reviewed_time TIMESTAMPTZ,
      workflow_version INTEGER DEFAULT 1,
      escalation_level INTEGER,
      needs_admin_intervention BOOLEAN NOT NULL DEFAULT false,
      print_form_selection TEXT,
      print_template_version_id UUID,
      release_required BOOLEAN NOT NULL DEFAULT false,
      released_at TIMESTAMPTZ,
      released_to_department_id UUID,
      released_by UUID,
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION assign_docutracker_document_number()
    RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.document_number IS NULL OR btrim(NEW.document_number) = '' THEN
        NEW.document_number := 'DOC-2026-' || lpad(nextval('docutracker_document_number_seq')::text, 6, '0');
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER trg_docutracker_document_number
      BEFORE INSERT ON docutracker_documents
      FOR EACH ROW EXECUTE FUNCTION assign_docutracker_document_number();

    CREATE TABLE docutracker_document_files (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      mime_type TEXT,
      file_size BIGINT,
      checksum TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      is_current BOOLEAN NOT NULL DEFAULT true,
      uploaded_by UUID REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (document_id, file_name, version)
    );
    CREATE TABLE docutracker_document_types (
      document_type TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      requires_release BOOLEAN NOT NULL DEFAULT false,
      print_form_selection TEXT,
      print_template_version_id UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_print_template_versions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_type TEXT NOT NULL
        REFERENCES docutracker_document_types(document_type) ON DELETE CASCADE,
      print_layout JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE docutracker_document_types
      ADD FOREIGN KEY (print_template_version_id) REFERENCES docutracker_print_template_versions(id)
      ON DELETE SET NULL;
    CREATE TABLE docutracker_routing_configs (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_type TEXT UNIQUE NOT NULL,
      steps JSONB NOT NULL DEFAULT '[]'::jsonb,
      review_deadline_hours INTEGER DEFAULT 24,
      escalation_delay_minutes INTEGER DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_routing_config_versions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_type TEXT NOT NULL,
      version INTEGER NOT NULL,
      steps JSONB NOT NULL DEFAULT '[]'::jsonb,
      review_deadline_hours INTEGER DEFAULT 24,
      escalation_delay_minutes INTEGER DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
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
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (document_type, workflow_version, step_order)
    );
    CREATE TABLE docutracker_workflow_step_assignees (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      step_id UUID NOT NULL REFERENCES docutracker_workflow_steps(id) ON DELETE CASCADE,
      user_id UUID NOT NULL,
      is_primary BOOLEAN NOT NULL DEFAULT false,
      backup_rank INTEGER,
      is_enabled BOOLEAN NOT NULL DEFAULT true,
      allowed_actions TEXT[] NOT NULL DEFAULT ARRAY['approve','forward','return','reject']::TEXT[],
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (step_id, user_id)
    );
    CREATE TABLE docutracker_routing_records (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      step_order INTEGER NOT NULL,
      assignee_id UUID,
      sent_time TIMESTAMPTZ,
      deadline_time TIMESTAMPTZ,
      reviewed_time TIMESTAMPTZ,
      status TEXT,
      remarks TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (document_id, step_order)
    );
    CREATE TABLE docutracker_routing_record_assignees (
      routing_record_id UUID NOT NULL REFERENCES docutracker_routing_records(id) ON DELETE CASCADE,
      user_id UUID NOT NULL,
      PRIMARY KEY (routing_record_id, user_id)
    );
    CREATE TABLE docutracker_document_history (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      actor_id UUID,
      actor_name TEXT,
      from_step INTEGER,
      to_step INTEGER,
      from_status TEXT,
      to_status TEXT,
      remarks TEXT,
      metadata JSONB,
      is_overdue_log BOOLEAN NOT NULL DEFAULT false,
      is_escalation_log BOOLEAN NOT NULL DEFAULT false,
      escalation_level INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT chk_docutracker_history_action CHECK (
        action IS NULL OR action IN (
          'created', 'submitted', 'forwarded', 'approved', 'rejected', 'returned',
          'metadata_updated', 'remark', 'escalated', 'overdue', 'assigned', 'signed',
          'released'
        )
      )
    );
    CREATE TABLE docutracker_transition_requests (
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      actor_id UUID,
      response_payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (document_id, action, idempotency_key)
    );
    CREATE TABLE docutracker_notifications (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      user_id UUID NOT NULL,
      type TEXT NOT NULL,
      title TEXT,
      body TEXT,
      event_key TEXT,
      read BOOLEAN NOT NULL DEFAULT false,
      read_at TIMESTAMPTZ,
      channel TEXT NOT NULL DEFAULT 'in_app',
      delivery_status TEXT NOT NULL DEFAULT 'sent',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT docutracker_notifications_type_check CHECK (
        type IN (
          'assigned', 'deadline_near', 'overdue', 'escalated', 'returned', 'rejected',
          'released', 'physical_dispatched', 'physical_receipt_pending',
          'physical_receipt_confirmed', 'physical_receipt_overdue',
          'physical_exception_reported', 'physical_exception_decided',
          'physical_disputed', 'physical_missing'
        )
      )
    );
    CREATE UNIQUE INDEX idx_dt_notifications_event_key
      ON docutracker_notifications (document_id, user_id, type, event_key)
      WHERE event_key IS NOT NULL;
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
      ADD CONSTRAINT docutracker_permissions_action_check
      CHECK (action IN ('view', 'create', 'create_draft', 'edit', 'submit', 'approve', 'reject', 'return', 'forward', 'download', 'delete', 'release'));
    CREATE TABLE docutracker_signature_fields (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      assigned_signer_id UUID,
      signed_by UUID,
      signed_at TIMESTAMPTZ,
      signature_asset_id UUID,
      signer_name_snapshot TEXT,
      locked_at TIMESTAMPTZ,
      page_number INTEGER DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_signature_assets (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      owner_user_id UUID NOT NULL REFERENCES users(id),
      image_bytes BYTEA NOT NULL,
      mime_type TEXT NOT NULL
    );
    CREATE TABLE docutracker_document_contents (
      document_id UUID PRIMARY KEY REFERENCES docutracker_documents(id),
      pages JSONB, page_size TEXT, margins JSONB, format_version INT, revision INT
    );
    CREATE TABLE docutracker_document_releases (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
      released_to_department_id UUID,
      released_by UUID,
      released_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const migrationsDir = path.join(__dirname, '..', 'scripts', 'migrations', 'docutracker');
  for (const file of [
    'migrate-docutracker-physical-custody-v1.sql',
    'migrate-docutracker-physical-recovery-v1.sql',
    'migrate-docutracker-physical-access-v1.sql',
    'migrate-docutracker-external-registration-v1.sql',
  ]) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await client.query(sql);
  }
}

async function seedWorkflow(client, { documentType, displayName, version = 1, requiresRelease = false, steps }) {
  await client.query(
    `INSERT INTO docutracker_document_types (document_type, display_name, requires_release)
     VALUES ($1, $2, $3)
     ON CONFLICT (document_type) DO UPDATE SET display_name = EXCLUDED.display_name, requires_release = EXCLUDED.requires_release`,
    [documentType, displayName, requiresRelease]
  );
  await client.query(
    `INSERT INTO docutracker_routing_configs (document_type, steps, review_deadline_hours, version)
     VALUES ($1, $2::jsonb, 24, $3)
     ON CONFLICT (document_type) DO UPDATE SET steps = EXCLUDED.steps, version = EXCLUDED.version`,
    [documentType, JSON.stringify(steps), version]
  );
  await client.query(
    `INSERT INTO docutracker_routing_config_versions (document_type, version, steps, review_deadline_hours, is_active)
     VALUES ($1, $2, $3::jsonb, 24, true)
     ON CONFLICT (document_type, version) DO UPDATE SET steps = EXCLUDED.steps`,
    [documentType, version, JSON.stringify(steps)]
  );
  for (const step of steps) {
    const wsRes = await client.query(
      `INSERT INTO docutracker_workflow_steps
         (document_type, workflow_version, step_order, department_id, label, assignee_source, enabled)
       VALUES ($1, $2, $3, $4::uuid, $5, 'specific_users', true)
       ON CONFLICT (document_type, workflow_version, step_order) DO UPDATE SET label = EXCLUDED.label
       RETURNING id`,
      [documentType, version, step.step_order, step.department_id || null, step.label || `Step ${step.step_order}`]
    );
    const stepId = wsRes.rows[0].id;
    const users = step.user_ids || [];
    for (let i = 0; i < users.length; i += 1) {
      const uid = users[i];
      const actions = (step.per_user_actions && step.per_user_actions[uid]) || step.allowed_actions || ['approve', 'forward', 'return', 'reject'];
      await client.query(
        `INSERT INTO docutracker_workflow_step_assignees
           (step_id, user_id, is_primary, backup_rank, is_enabled, allowed_actions)
         VALUES ($1::uuid, $2::uuid, $3, $4, true, $5::text[])
         ON CONFLICT (step_id, user_id) DO UPDATE SET allowed_actions = EXCLUDED.allowed_actions`,
        [stepId, uid, i === 0, i === 0 ? null : i, actions]
      );
    }
  }
}

async function seedExistingReceipt(client, documentId, signerId) {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const asset = (await client.query(`INSERT INTO docutracker_signature_assets (owner_user_id,image_bytes,mime_type)
    VALUES ($1,$2,'image/png') RETURNING id`, [signerId, png])).rows[0];
  const field = (await client.query(`UPDATE docutracker_signature_fields SET signature_asset_id=$3
    WHERE document_id=$1 AND signed_by=$2 RETURNING *`, [documentId, signerId, asset.id])).rows[0];
  await recordSignatureEvidence(client, { scope: 'native_document', recordId: documentId, slot: field.id,
    row: field, baseline: true });
}

async function seedPreMigration42Data(client, expectedName) {
  await assertDbIdentity(client, expectedName);
  await client.query(
    `INSERT INTO departments (id, name) VALUES
      ($1::uuid, 'Accounting Office'),
      ($2::uuid, 'Office of the Mayor')`,
    [DEPT_ACC, DEPT_MAYOR]
  );
  const posRes = await client.query(`INSERT INTO positions (name) VALUES ('Municipal Accountant') RETURNING id`);
  const posId = posRes.rows[0].id;
  await client.query(
    `INSERT INTO users (id, role, is_active, full_name, email) VALUES
      ($1::uuid, 'employee', true, 'Creator Staff', 'creator@local'),
      ($2::uuid, 'supervisor', true, 'Reviewer One', 'rev1@local'),
      ($3::uuid, 'supervisor', true, 'Reviewer Two', 'rev2@local'),
      ($4::uuid, 'admin', true, 'Admin User', 'admin@local'),
      ($5::uuid, 'mayor', true, 'Municipal Mayor', 'mayor@local'),
      ($6::uuid, 'employee', true, 'Outsider User', 'outsider@local'),
      ($7::uuid, 'supervisor', false, 'Inactive Reviewer', 'inactive@local'),
      ($8::uuid, 'supervisor', true, 'Return Only Reviewer', 'returnonly@local')`,
    [CREATOR, REV1, REV2, ADMIN_ID, MAYOR_ID, OUTSIDER, INACTIVE_ID, RETURN_ONLY]
  );
  await client.query(
    `INSERT INTO assignments (employee_id, department_id, position_id) VALUES
      ($1::uuid, $2::uuid, $3::uuid),
      ($4::uuid, $2::uuid, $3::uuid),
      ($5::uuid, $2::uuid, $3::uuid),
      ($6::uuid, $7::uuid, $3::uuid)`,
    [CREATOR, DEPT_ACC, posId, REV1, REV2, MAYOR_ID, DEPT_MAYOR]
  );
  await client.query(
    `INSERT INTO docutracker_official_signatories
       (role_key, employee_id, employee_name_snapshot, position_title_snapshot, effective_from)
     VALUES ('mayor', $1::uuid, 'Municipal Mayor', 'Municipal Mayor', DATE '2020-01-01')`,
    [MAYOR_ID]
  );

  // Grant creator create_draft, submit, view across all document types.
  for (const action of ['create_draft', 'submit', 'view']) {
    await client.query(
      `INSERT INTO docutracker_permissions (user_id, document_type, action, granted)
       VALUES ($1::uuid, '*', $2, true)`,
      [CREATOR, action]
    );
  }
  // Give outsider a role-wide download grant (must STILL NOT allow downloading unauthorized evidence).
  await client.query(
    `INSERT INTO docutracker_permissions (role_id, document_type, action, granted)
     VALUES ('employee', '*', 'download', true)`
  );

  // Pre-M42 historical workflow (legacy requires_signature: true, no signature_policy)
  await seedWorkflow(client, {
    documentType: 'legacy_in_app_type',
    displayName: 'Legacy In-App Type',
    version: 1,
    steps: [
      {
        step_order: 1,
        label: 'Legacy Signed Review',
        assignee_type: 'user',
        user_ids: [REV1],
        department_id: DEPT_ACC,
        allowed_actions: ['approve', 'reject'],
        requires_physical_receipt: false,
        requires_signature: true,
        enabled: true,
      },
    ],
  });

  // Pre-M42 native doc + signature field
  await client.query(
    `INSERT INTO docutracker_documents
       (id, document_number, document_type, title, created_by, originating_department_id,
        current_holder_id, current_step, status, workflow_version)
     VALUES ($1::uuid, 'DOC-2026-000001', 'legacy_in_app_type', 'Pre-M42 Historical Native',
             $2::uuid, $3::uuid, $4::uuid, 1, 'in_review', 1)`,
    [PRE_M42_NATIVE_DOC, CREATOR, DEPT_ACC, REV1]
  );
  await client.query(
    `INSERT INTO docutracker_signature_fields (document_id, assigned_signer_id, signed_by, signed_at)
     VALUES ($1::uuid, $2::uuid, $2::uuid, now())`,
    [PRE_M42_NATIVE_DOC, REV1]
  );

  // Pre-M42 external physical doc + custody event
  await client.query(
    `INSERT INTO docutracker_documents
       (id, document_number, document_type, title, created_by, originating_department_id,
        status, workflow_version, registration_mode, document_format, official_document_number,
        physical_page_count, physical_condition, registration_acknowledged_at, registration_acknowledged_by)
     VALUES ($1::uuid, 'DOC-2026-000002', 'legacy_in_app_type', 'Pre-M42 External Physical',
             $2::uuid, $3::uuid, 'pending', 1, 'external', 'physical_only', 'ORD-2026-001',
             4, 'intact', now(), $2::uuid)`,
    [PRE_M42_EXT_DOC, CREATOR, DEPT_ACC]
  );
  await client.query(
    `INSERT INTO docutracker_custody_events
       (document_id, event_type, actor_id, metadata)
     VALUES ($1::uuid, 'dispatched', $2::uuid, '{"note":"Historical event"}'::jsonb)`,
    [PRE_M42_EXT_DOC, CREATOR]
  );
}

function makeTempEvidenceFile(tmpDir, name, content) {
  const safe = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${name}`;
  const absPath = path.join(tmpDir, safe);
  fs.writeFileSync(absPath, content);
  return {
    absPath,
    relPath: `docutracker/${safe}`,
    fileName: name,
    mimeType: name.endsWith('.pdf') ? 'application/pdf' : 'image/png',
    fileSize: Buffer.byteLength(content),
  };
}

test('Phase 3: Real PostgreSQL Migration 42 & Dynamic Signature Integration Suite', async (t) => {
  const disposable = await createDisposable();
  const pool = new Pool({ connectionString: disposable.connectionString, max: 12 });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dt_dynsig_test_'));

  t.after(async () => {
    await pool.end();
    await dropDisposable(disposable.name);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── Bootstrap Pre-M42 Schema & Data ──────────────────────────────────────
  {
    const client = await pool.connect();
    try {
      await applyPreMigration42Schema(client, disposable.name);
      await seedPreMigration42Data(client, disposable.name);
      await prepareDisposableSigning(client);
      await seedExistingReceipt(client, PRE_M42_NATIVE_DOC, REV1);
    } finally {
      client.release();
    }
  }

  const migration42Sql = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'migrations', 'docutracker', 'migrate-docutracker-dynamic-signatures-v1.sql'),
    'utf8'
  );

  // ── 1. Migration 42 apply, idempotent reapply, preservation, constraints, trigger ──
  await t.test('1. Migration 42 applies cleanly, reapplies idempotently, preserves pre-M42 data, and enforces DB constraints + immutability trigger', async () => {
    const client = await pool.connect();
    try {
      await assertDbIdentity(client, disposable.name);
      // Apply once
      await client.query(migration42Sql);
      // Reapply idempotently
      await client.query(migration42Sql);

      // Verify pre-M42 records intact
      const docs = await client.query(
        'SELECT id, document_number, registration_mode, document_format, workflow_version FROM docutracker_documents ORDER BY document_number'
      );
      assert.equal(docs.rowCount, 2);
      assert.equal(docs.rows[0].document_number, 'DOC-2026-000001');
      assert.equal(docs.rows[0].registration_mode, 'native');
      assert.equal(docs.rows[1].document_number, 'DOC-2026-000002');
      assert.equal(docs.rows[1].registration_mode, 'external');

      const sigFields = await client.query('SELECT count(*)::int AS c FROM docutracker_signature_fields WHERE document_id = $1::uuid', [PRE_M42_NATIVE_DOC]);
      assert.equal(sigFields.rows[0].c, 1);

      const events = await client.query('SELECT count(*)::int AS c FROM docutracker_custody_events WHERE document_id = $1::uuid', [PRE_M42_EXT_DOC]);
      assert.equal(events.rows[0].c, 1);

      // Verify new columns exist with safe defaults
      const stepCols = await client.query(
        `SELECT signature_policy, signature_evidence_policy
         FROM docutracker_workflow_steps WHERE document_type = 'legacy_in_app_type'`
      );
      assert.equal(stepCols.rows[0].signature_policy, 'none');
      assert.equal(stepCols.rows[0].signature_evidence_policy, 'not_required');

      // CHECK constraint: invalid signature_policy rejected
      await assert.rejects(
        client.query(
          `INSERT INTO docutracker_workflow_steps (document_type, workflow_version, step_order, signature_policy)
           VALUES ('bad_pol', 1, 1, 'bogus_policy')`
        ),
        /docutracker_workflow_steps_signature_policy_check_v1/
      );

      // CHECK constraint: evidence policy incompatible with 'none' rejected
      await assert.rejects(
        client.query(
          `INSERT INTO docutracker_workflow_steps (document_type, workflow_version, step_order, signature_policy, signature_evidence_policy)
           VALUES ('bad_ev', 1, 1, 'none', 'required')`
        ),
        /docutracker_workflow_steps_evidence_policy_compat_v1/
      );

      // CHECK constraint: physical signature requires acknowledged_personal_signature = true
      await assert.rejects(
        client.query(
          `INSERT INTO docutracker_physical_signatures
             (document_id, workflow_version, step_order, step_occurrence_id, signed_by,
              signer_name_snapshot, confirmed_custodian_id, acknowledged_personal_signature)
           VALUES ($1::uuid, 1, 1, $2::uuid, $3::uuid, 'Reviewer One', $3::uuid, false)`,
          [PRE_M42_EXT_DOC, crypto.randomUUID(), REV1]
        ),
        /docutracker_physical_signatures_ack_check_v1/
      );

      // CHECK constraint: confirmed_custodian_id MUST equal signed_by
      await assert.rejects(
        client.query(
          `INSERT INTO docutracker_physical_signatures
             (document_id, workflow_version, step_order, step_occurrence_id, signed_by,
              signer_name_snapshot, confirmed_custodian_id, acknowledged_personal_signature)
           VALUES ($1::uuid, 1, 1, $2::uuid, $3::uuid, 'Reviewer One', $4::uuid, true)`,
          [PRE_M42_EXT_DOC, crypto.randomUUID(), REV1, REV2]
        ),
        /docutracker_physical_signatures_custodian_check_v1/
      );

      // Immutability trigger test: insert a valid row, verify silent UPDATE fails,
      // verify one-time response_payload population succeeds, second overwrite fails,
      // verify one-time invalidation succeeds, and altering invalidated row fails.
      const testOcc = crypto.randomUUID();
      const ins = await client.query(
        `INSERT INTO docutracker_physical_signatures
           (document_id, workflow_version, step_order, step_occurrence_id, signed_by,
            signer_name_snapshot, confirmed_custodian_id, acknowledged_personal_signature, remarks)
         VALUES ($1::uuid, 1, 1, $2::uuid, $3::uuid, 'Reviewer One', $3::uuid, true, 'Original remark')
         RETURNING id`,
        [PRE_M42_EXT_DOC, testOcc, REV1]
      );
      const sigId = ins.rows[0].id;

      await assert.rejects(
        client.query(`UPDATE docutracker_physical_signatures SET remarks = 'Tampered' WHERE id = $1::uuid`, [sigId]),
        /Completed physical signature records cannot be modified/
      );

      await client.query(
        `UPDATE docutracker_physical_signatures SET response_payload = '{"ok":true}'::jsonb WHERE id = $1::uuid`,
        [sigId]
      );

      await assert.rejects(
        client.query(`UPDATE docutracker_physical_signatures SET response_payload = '{"ok":false}'::jsonb WHERE id = $1::uuid`, [sigId]),
        /idempotency payload cannot be overwritten/
      );

      await client.query(
        `UPDATE docutracker_physical_signatures
         SET invalidated_at = now(), invalidated_by = $2::uuid, invalidation_reason = 'Audited correction test'
         WHERE id = $1::uuid`,
        [sigId, ADMIN_ID]
      );

      await assert.rejects(
        client.query(
          `UPDATE docutracker_physical_signatures SET invalidation_reason = 'Rewritten reason' WHERE id = $1::uuid`,
          [sigId]
        ),
        /Invalidated physical signature records cannot be altered/
      );

      // Cleanup synthetic trigger test row so pre-M42 doc stays clean
      await client.query('DELETE FROM docutracker_physical_signatures WHERE id = $1::uuid', [sigId]);
    } finally {
      client.release();
    }
  });

  // ── Seed Dynamic Policy Test Workflows after Migration 42 ────────────────
  {
    const client = await pool.connect();
    try {
      await assertDbIdentity(client, disposable.name);
      // 1. Policy: none (no physical receipt, no signature)
      await seedWorkflow(client, {
        documentType: 'wf_none',
        displayName: 'WF None',
        steps: [{
          step_order: 1, label: 'Simple Review', user_ids: [REV1], department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: false,
          requires_signature: false, signature_policy: 'none', signature_evidence_policy: 'not_required', enabled: true,
        }],
      });
      // 2. Policy: in_app
      await seedWorkflow(client, {
        documentType: 'wf_in_app',
        displayName: 'WF In-App',
        steps: [{
          step_order: 1, label: 'Digital Sign Step', user_ids: [REV1], department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: false,
          requires_signature: true, signature_policy: 'in_app', signature_evidence_policy: 'not_required', enabled: true,
        }],
      });
      // 3. Policy: physical (optional evidence) with physical receipt + release_required = true
      await seedWorkflow(client, {
        documentType: 'wf_phys_opt',
        displayName: 'WF Physical Optional',
        requiresRelease: true,
        steps: [{
          step_order: 1, label: 'Physical Sign Approval', user_ids: [REV1, REV2, RETURN_ONLY, INACTIVE_ID],
          department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'],
          per_user_actions: { [RETURN_ONLY]: ['return'] },
          requires_physical_receipt: true,
          requires_signature: true, signature_policy: 'physical', signature_evidence_policy: 'optional', enabled: true,
        }],
      });
      // 4. Policy: physical (not_required evidence)
      await seedWorkflow(client, {
        documentType: 'wf_phys_noev',
        displayName: 'WF Physical No Evidence',
        steps: [{
          step_order: 1, label: 'Physical Sign No Ev', user_ids: [CREATOR], department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: true,
          requires_signature: true, signature_policy: 'physical', signature_evidence_policy: 'not_required', enabled: true,
        }],
      });
      // 5. Policy: physical (required evidence)
      await seedWorkflow(client, {
        documentType: 'wf_phys_reqev',
        displayName: 'WF Physical Required Evidence',
        steps: [{
          step_order: 1, label: 'Physical Sign Req Ev', user_ids: [CREATOR], department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: true,
          requires_signature: true, signature_policy: 'physical', signature_evidence_policy: 'required', enabled: true,
        }],
      });
      // 6. Policy: either (optional evidence)
      await seedWorkflow(client, {
        documentType: 'wf_either',
        displayName: 'WF Either',
        steps: [{
          step_order: 1, label: 'Either Sign Step', user_ids: [REV1], department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: true,
          requires_signature: true, signature_policy: 'either', signature_evidence_policy: 'optional', enabled: true,
        }],
      });
      // 7. Policy: both (optional evidence)
      await seedWorkflow(client, {
        documentType: 'wf_both',
        displayName: 'WF Both',
        steps: [{
          step_order: 1, label: 'Both Sign Step', user_ids: [REV1], department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: true,
          requires_signature: true, signature_policy: 'both', signature_evidence_policy: 'optional', enabled: true,
        }],
      });
      // 8. Multi-step physical workflow (Step 1: REV1 physical sign & forward -> Step 2: REV2 physical receipt + return/approve)
      await seedWorkflow(client, {
        documentType: 'wf_two_step_phys',
        displayName: 'WF Two Step Physical',
        steps: [
          {
            step_order: 1, label: 'Step 1 Physical Sign', user_ids: [REV1], department_id: DEPT_ACC,
            allowed_actions: ['forward', 'approve', 'reject'], requires_physical_receipt: true,
            requires_signature: true, signature_policy: 'physical', signature_evidence_policy: 'optional', enabled: true,
          },
          {
            step_order: 2, label: 'Step 2 Final Sign', user_ids: [REV2], department_id: DEPT_ACC,
            allowed_actions: ['approve', 'return', 'reject'], requires_physical_receipt: true,
            requires_signature: true, signature_policy: 'physical', signature_evidence_policy: 'optional', enabled: true,
          },
        ],
      });
      // 9. Multi-assignee step including Creator (tests self-handoff NOT skipped when multiple designated receivers exist)
      await seedWorkflow(client, {
        documentType: 'wf_multi_receiver',
        displayName: 'WF Multi Receiver',
        steps: [{
          step_order: 1, label: 'Multi Receiver Step', user_ids: [CREATOR, REV1], department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: true,
          requires_signature: false, signature_policy: 'none', signature_evidence_policy: 'not_required', enabled: true,
        }],
      });
      // 10. Receipt-only eligible combined receipt & approve workflow (physical receipt, signature_policy = none)
      await seedWorkflow(client, {
        documentType: 'wf_receipt_no_sig',
        displayName: 'WF Receipt No Sig',
        steps: [{
          step_order: 1, label: 'Receipt Approve', user_ids: [REV1], department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: true,
          requires_signature: false, signature_policy: 'none', signature_evidence_policy: 'not_required', enabled: true,
        }],
      });
      // 11. Synthetic Memo v1 (in_app) and Synthetic Memo v2 (physical)
      await seedWorkflow(client, {
        documentType: 'memo',
        displayName: 'Memorandum',
        version: 1,
        steps: [{
          step_order: 1, label: 'Mayor Memo Approval', user_ids: [MAYOR_ID, REV1], department_id: DEPT_MAYOR,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: false,
          requires_signature: true, signature_policy: 'in_app', signature_evidence_policy: 'not_required', enabled: true,
        }],
      });
      await seedWorkflow(client, {
        documentType: 'memo',
        displayName: 'Memorandum',
        version: 2,
        steps: [{
          step_order: 1, label: 'Mayor Physical Memo Approval', user_ids: [MAYOR_ID, REV1], department_id: DEPT_MAYOR,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: true,
          requires_signature: true, signature_policy: 'physical', signature_evidence_policy: 'optional', enabled: true,
        }],
      });
      // 12. Synthetic Purchase Request with either policy
      await seedWorkflow(client, {
        documentType: 'purchaseRequest',
        displayName: 'Purchase Request',
        version: 1,
        steps: [{
          step_order: 1, label: 'PR Approval', user_ids: [REV1], department_id: DEPT_ACC,
          allowed_actions: ['approve', 'reject'], requires_physical_receipt: true,
          requires_signature: true, signature_policy: 'either', signature_evidence_policy: 'optional', enabled: true,
        }],
      });
    } finally {
      client.release();
    }
  }

  // Helper to register external doc & optionally submit
  async function regExternal(opts) {
    const refBytes = Buffer.from('%PDF-1.4 reference');
    const file = opts.withFile ? makeTempEvidenceFile(tmpDir, 'ref.pdf', refBytes) : null;
    const reg = await workflow.registerExternalDocument(
      pool,
      opts.user || USER_CREATOR,
      {
        document_type: opts.documentType,
        title: opts.title || 'Synthetic External Doc',
        official_document_number: opts.officialNumber || `OFF-${crypto.randomBytes(3).toString('hex')}`,
        document_format: opts.format || 'physical_only',
        physical_page_count: opts.format === 'digital_only' ? null : 3,
        physical_condition: opts.format === 'digital_only' ? null : 'intact',
        registration_acknowledged: true,
        file_path: file ? file.relPath : null,
        file_name: file ? file.fileName : null,
        file_mime_type: file ? file.mimeType : null,
        file_size: file ? file.fileSize : null,
        file_checksum: file ? crypto.createHash('sha256').update(refBytes).digest('hex') : null,
        last_confirmed_physical_custodian_id: opts.forgedCustodianId || undefined,
      }
    );
    return { doc: reg.document, refFile: file };
  }

  // Helper to confirm physical receipt via manual lookup
  async function confirmReceipt(user, docId, extraBody = {}) {
    const handoffRes = await pool.query(
      `SELECT id FROM docutracker_physical_handoffs
       WHERE document_id = $1::uuid AND status = 'awaiting_receipt'
       ORDER BY created_at DESC LIMIT 1`,
      [docId]
    );
    assert.equal(handoffRes.rowCount, 1, 'Expected an awaiting_receipt handoff');
    return custody.confirmPhysicalReceipt(pool, user, docId, handoffRes.rows[0].id, {
      confirmedOriginalInHand: true,
      method: 'manual',
      reason: 'scanner_unavailable',
      identityVerified: true,
      idempotencyKey: `rec-${crypto.randomBytes(6).toString('hex')}`,
      ...extraBody,
    });
  }

  // ── 2. Signature policy & document format compatibility matrix ───────────
  await t.test('2. Signature policy matrix enforces format compatibility across none, in_app, physical, either, and both', async () => {
    // The first subtest isolates M42. Current in-app fulfillment in the
    // remaining scenarios uses the M43 event store and later field metadata.
    await pool.query(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'migrations', 'docutracker',
      'migrate-docutracker-signature-enrollment-v1.sql'), 'utf8'));
    await pool.query(`ALTER TABLE docutracker_signature_fields
      ADD COLUMN label TEXT NOT NULL DEFAULT 'Signature', ADD COLUMN position_x DOUBLE PRECISION DEFAULT .1,
      ADD COLUMN position_y DOUBLE PRECISION DEFAULT .2, ADD COLUMN width DOUBLE PRECISION DEFAULT .2,
      ADD COLUMN height DOUBLE PRECISION DEFAULT .1, ADD COLUMN updated_at TIMESTAMPTZ DEFAULT now(),
      ADD COLUMN signer_position_snapshot TEXT, ADD COLUMN signer_role_snapshot TEXT,
      ADD COLUMN oic_designation_id UUID, ADD COLUMN oic_designation_version INT;
      ALTER TABLE docutracker_signature_assets ADD COLUMN source_type TEXT, ADD COLUMN display_name TEXT,
      ADD COLUMN is_saved BOOLEAN, ADD COLUMN created_at TIMESTAMPTZ DEFAULT now()`);
    // 2a. policy = none: digital_only external submits & approves cleanly
    {
      const { doc } = await regExternal({ documentType: 'wf_none', format: 'digital_only', withFile: true });
      const sub = await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      assert.equal(sub.status, 'in_review');
      const app = await workflow.transitionDocument(pool, USER_REV1, doc.id, 'approve', {});
      assert.equal(app.status, 'approved');
    }

    // 2b. policy = in_app: external physical_only, digital_only, physical_and_digital all rejected at submit
    for (const fmt of ['physical_only', 'digital_only', 'physical_and_digital']) {
      const { doc } = await regExternal({ documentType: 'wf_in_app', format: fmt, withFile: fmt !== 'physical_only' });
      await assert.rejects(
        workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {}),
        (err) => err.code === 'VALIDATION' && /signature.*not supported|in-app/i.test(err.message)
      );
    }

    // 2c. policy = physical: external digital_only rejected; external physical_and_digital succeeds
    {
      const { doc: digDoc } = await regExternal({ documentType: 'wf_phys_opt', format: 'digital_only', withFile: true });
      await assert.rejects(
        workflow.transitionDocument(pool, USER_CREATOR, digDoc.id, 'submit', {}),
        (err) => err.code === 'VALIDATION'
      );

      const { doc: hybDoc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_and_digital', withFile: true });
      const sub = await workflow.transitionDocument(pool, USER_CREATOR, hybDoc.id, 'submit', {});
      assert.equal(sub.status, 'in_review');
      // Verify file_kind was set to registration_reference on M42 schema
      const fileRow = await pool.query(
        `SELECT file_kind, is_current FROM docutracker_document_files WHERE document_id = $1::uuid`,
        [hybDoc.id]
      );
      assert.equal(fileRow.rowCount, 1);
      assert.equal(fileRow.rows[0].file_kind, 'registration_reference');
      assert.equal(fileRow.rows[0].is_current, true);
    }

    // 2d. policy = either: external digital_only rejected; external physical_only succeeds via physical sign
    {
      const { doc: digDoc } = await regExternal({ documentType: 'wf_either', format: 'digital_only', withFile: true });
      await assert.rejects(
        workflow.transitionDocument(pool, USER_CREATOR, digDoc.id, 'submit', {}),
        (err) => err.code === 'VALIDATION'
      );

      const { doc: physDoc } = await regExternal({ documentType: 'wf_either', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, physDoc.id, 'submit', {});
      await confirmReceipt(USER_REV1, physDoc.id);
      const res = await physSig.recordPhysicalSignature(pool, USER_REV1, physDoc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'approve',
      });
      assert.equal(res.transitioned, true);
      assert.equal(res.document.status, 'approved');
    }

    // 2e. policy = both: external rejected; native requires BOTH physical AND in-app signature
    {
      const { doc: extDoc } = await regExternal({ documentType: 'wf_both', format: 'physical_and_digital', withFile: true });
      await assert.rejects(
        workflow.transitionDocument(pool, USER_CREATOR, extDoc.id, 'submit', {}),
        (err) => err.code === 'VALIDATION' && /in-app|both/i.test(err.message)
      );

      // Native document entering wf_both
      const natIns = await pool.query(
        `INSERT INTO docutracker_documents
           (document_type, title, created_by, originating_department_id, status, workflow_version)
         VALUES ('wf_both', 'Native Hybrid Both', $1::uuid, $2::uuid, 'pending', 1)
         RETURNING id`,
        [CREATOR, DEPT_ACC]
      );
      const natId = natIns.rows[0].id;
      await workflow.transitionDocument(pool, USER_CREATOR, natId, 'submit', {});
      await confirmReceipt(USER_REV1, natId);

      // Cannot approve with neither signature
      await assert.rejects(
        workflow.transitionDocument(pool, USER_REV1, natId, 'approve', {}),
        (err) => err.code === 'VALIDATION' && /both/i.test(err.message)
      );

      // Record physical signature standalone
      await physSig.recordPhysicalSignature(pool, USER_REV1, natId, {
        acknowledged_personal_signature: true,
        workflow_action: 'standalone',
      });

      // Still cannot approve without in-app signature!
      await assert.rejects(
        workflow.transitionDocument(pool, USER_REV1, natId, 'approve', {}),
        (err) => err.code === 'VALIDATION' && /in-app/i.test(err.message)
      );

      // A historical field without current-occurrence evidence cannot satisfy both.
      await pool.query(
        `INSERT INTO docutracker_signature_fields (document_id, assigned_signer_id, signed_by, signed_at)
         VALUES ($1::uuid, $2::uuid, $2::uuid, now())`,
        [natId, REV1]
      );
      await seedExistingReceipt(pool, natId, REV1);
      await assert.rejects(workflow.transitionDocument(pool, USER_REV1, natId, 'approve', {}), /in-app/i);
      const { rows: [{ id: unsignedId }] } = await pool.query(
        `INSERT INTO docutracker_signature_fields (document_id, assigned_signer_id, position_x)
         VALUES ($1,$2,.6) RETURNING id`, [natId, REV1]);
      const builder = require('../src/services/docutrackerDocumentBuilderService');
      const specimen = { mime_type: 'image/png', source_type: 'drawn',
        image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
      const signing = fixtureSigningAttempt(pool, USER_REV1, {
        originalUrl: `/documents/${natId}/signature-fields/${unsignedId}/sign`, body: specimen,
      }, () => builder.signDocumentField(pool, USER_REV1, natId, unsignedId, specimen));
      await signing.confirm();
      await signing.run();

      // Now approval succeeds!
      const approved = await workflow.transitionDocument(pool, USER_REV1, natId, 'approve', {});
      assert.equal(approved.status, 'approved');
    }
  });

  // ── 3. Optional, Not Required, and Required Evidence + Download Security ─
  await t.test('3. Supporting evidence policies (not_required, optional, required) & evidence download/QR security', async () => {
    // 3a. not_required: rejects unexpected file, succeeds without file
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_noev', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      const badEv = makeTempEvidenceFile(tmpDir, 'unexpected.png', Buffer.from('PNGDATA'));
      await assert.rejects(
        physSig.recordPhysicalSignature(
          pool,
          USER_CREATOR,
          doc.id,
          { acknowledged_personal_signature: true, workflow_action: 'standalone' },
          badEv
        ),
        (err) => err.code === 'VALIDATION' && /does not accept/i.test(err.message)
      );
      const ok = await physSig.recordPhysicalSignature(pool, USER_CREATOR, doc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'approve',
      });
      assert.equal(ok.document.status, 'approved');
      assert.equal(ok.physical_signature.evidence_file_id, null);
    }

    // 3b. optional: succeeds WITHOUT file, AND succeeds WITH file (preserving original reference)
    {
      // Without file
      const { doc: d1 } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, d1.id, 'submit', {});
      await confirmReceipt(USER_REV1, d1.id);
      const resNoEv = await physSig.recordPhysicalSignature(pool, USER_REV1, d1.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'standalone',
      });
      assert.equal(resNoEv.physical_signature.evidence_file_id, null);
      assert.equal(resNoEv.physical_signature.evidence_checksum, null);

      // With file on physical_and_digital doc
      const { doc: d2 } = await regExternal({
        documentType: 'wf_phys_opt',
        format: 'physical_and_digital',
        withFile: true,
      });
      const origDocRow = (await pool.query('SELECT file_path, file_name FROM docutracker_documents WHERE id = $1::uuid', [d2.id])).rows[0];
      await workflow.transitionDocument(pool, USER_CREATOR, d2.id, 'submit', {});
      await confirmReceipt(USER_REV1, d2.id);

      const evBytes = Buffer.from('%PDF-1.4 signed copy evidence');
      const expectedSha = crypto.createHash('sha256').update(evBytes).digest('hex');
      const evFile = makeTempEvidenceFile(tmpDir, 'signed-copy.pdf', evBytes);
      const resWithEv = await physSig.recordPhysicalSignature(
        pool,
        USER_REV1,
        d2.id,
        { acknowledged_personal_signature: true, workflow_action: 'standalone' },
        evFile
      );
      assert.ok(resWithEv.physical_signature.evidence_file_id);
      assert.equal(resWithEv.physical_signature.evidence_checksum, expectedSha);

      // Original reference file untouched on docutracker_documents and docutracker_document_files
      const afterDocRow = (await pool.query('SELECT file_path, file_name FROM docutracker_documents WHERE id = $1::uuid', [d2.id])).rows[0];
      assert.equal(afterDocRow.file_path, origDocRow.file_path);
      assert.equal(afterDocRow.file_name, origDocRow.file_name);

      const files = await pool.query(
        `SELECT file_kind, is_current, checksum FROM docutracker_document_files
         WHERE document_id = $1::uuid ORDER BY created_at ASC`,
        [d2.id]
      );
      assert.equal(files.rowCount, 2);
      assert.equal(files.rows[0].file_kind, 'registration_reference');
      assert.equal(files.rows[0].is_current, true);
      assert.equal(files.rows[1].file_kind, 'physical_signature_evidence');
      assert.equal(files.rows[1].is_current, false);
      assert.equal(files.rows[1].checksum, expectedSha);

      // Evidence download authorization:
      // 1) Creator (authorized viewer) -> ALLOWED
      const evCreator = await physSig.getPhysicalSignatureEvidence(pool, USER_CREATOR, d2.id, resWithEv.physical_signature.id);
      assert.equal(evCreator.checksum, expectedSha);
      // 2) Reviewer (authorized signer) -> ALLOWED
      const evRev = await physSig.getPhysicalSignatureEvidence(pool, USER_REV1, d2.id, resWithEv.physical_signature.id);
      assert.equal(evRev.checksum, expectedSha);
      // 3) Outsider (even with role-wide download=true) -> FORBIDDEN (403)
      await assert.rejects(
        physSig.getPhysicalSignatureEvidence(pool, USER_OUTSIDER, d2.id, resWithEv.physical_signature.id),
        (err) => err.code === 'FORBIDDEN'
      );
      // 4) Authorized viewer with explicit user-level download=false -> FORBIDDEN (403)
      await pool.query(
        `INSERT INTO docutracker_permissions (user_id, document_type, action, granted)
         VALUES ($1::uuid, 'wf_phys_opt', 'download', false)`,
        [CREATOR]
      );
      try {
        await assert.rejects(
          physSig.getPhysicalSignatureEvidence(pool, USER_CREATOR, d2.id, resWithEv.physical_signature.id),
          (err) => err.code === 'FORBIDDEN'
        );
      } finally {
        await pool.query(
          `DELETE FROM docutracker_permissions WHERE user_id = $1::uuid AND document_type = 'wf_phys_opt' AND action = 'download'`,
          [CREATOR]
        );
      }
    }

    // 3c. required: rejects missing file, succeeds with valid file
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_reqev', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      await assert.rejects(
        physSig.recordPhysicalSignature(pool, USER_CREATOR, doc.id, {
          acknowledged_personal_signature: true,
          workflow_action: 'standalone',
        }),
        (err) => err.code === 'VALIDATION' && /requires attaching signed supporting evidence/i.test(err.message)
      );
      const evFile = makeTempEvidenceFile(tmpDir, 'required.pdf', Buffer.from('%PDF-1.4 req'));
      const ok = await physSig.recordPhysicalSignature(
        pool,
        USER_CREATOR,
        doc.id,
        { acknowledged_personal_signature: true, workflow_action: 'approve' },
        evFile
      );
      assert.equal(ok.document.status, 'approved');
      assert.ok(ok.physical_signature.evidence_file_id);
    }
  });

  // ── 4. Physical Custody Seeding, Self-Handoff Guard & Unresolved Handoffs ─
  await t.test('4. Initial custodian seeding, self-handoff security, and unresolved handoff blocking', async () => {
    // 4a. Client cannot forge custodian on registration; digital_only never sets custodian
    const { doc: physDoc } = await regExternal({
      documentType: 'wf_phys_noev',
      format: 'physical_only',
      forgedCustodianId: OUTSIDER,
    });
    assert.equal(physDoc.last_confirmed_physical_custodian_id, CREATOR);
    const regEv = await pool.query(
      `SELECT event_type, actor_id FROM docutracker_custody_events WHERE document_id = $1::uuid`,
      [physDoc.id]
    );
    assert.equal(regEv.rows[0].event_type, 'custody_registered');
    assert.equal(regEv.rows[0].actor_id, CREATOR);

    const { doc: digDoc } = await regExternal({
      documentType: 'wf_none',
      format: 'digital_only',
      withFile: true,
      forgedCustodianId: CREATOR,
    });
    assert.equal(digDoc.last_confirmed_physical_custodian_id, null);
    const digEv = await pool.query(
      `SELECT count(*)::int AS c FROM docutracker_custody_events WHERE document_id = $1::uuid`,
      [digDoc.id]
    );
    assert.equal(digEv.rows[0].c, 0);

    // 4b. Sole retained custodian skips redundant self-handoff and writes custody_retained
    const subSelf = await workflow.transitionDocument(pool, USER_CREATOR, physDoc.id, 'submit', {});
    assert.equal(subSelf.physical_receipt_gate_handoff_id, null);
    const selfHandoffs = await pool.query(
      `SELECT count(*)::int AS c FROM docutracker_physical_handoffs WHERE document_id = $1::uuid`,
      [physDoc.id]
    );
    assert.equal(selfHandoffs.rows[0].c, 0);
    const retainedEv = await pool.query(
      `SELECT event_type FROM docutracker_custody_events WHERE document_id = $1::uuid AND event_type = 'custody_retained'`,
      [physDoc.id]
    );
    assert.equal(retainedEv.rowCount, 1);

    // 4c. Multiple designated receivers [CREATOR, REV1] must NOT skip handoff!
    const { doc: multiDoc } = await regExternal({ documentType: 'wf_multi_receiver', format: 'physical_only' });
    const subMulti = await workflow.transitionDocument(pool, USER_CREATOR, multiDoc.id, 'submit', {});
    assert.ok(subMulti.physical_receipt_gate_handoff_id, 'Multi-receiver step must still create handoff');

    // 4d. Active unresolved awaiting_receipt/missing handoff blocks physical signing even for last_confirmed_physical_custodian_id
    const { doc: gateDoc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
    const subGate = await workflow.transitionDocument(pool, USER_CREATOR, gateDoc.id, 'submit', {});
    assert.ok(subGate.physical_receipt_gate_handoff_id);
    // REV1 cannot sign while receipt gate is active
    await assert.rejects(
      physSig.recordPhysicalSignature(pool, USER_REV1, gateDoc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'standalone',
      }),
      (err) => err.code === 'CONFLICT'
    );
    // Even if we report missing on the handoff, REV1 still cannot sign
    await custody.reportIncident(pool, USER_REV1, subGate.physical_receipt_gate_handoff_id, {
      problem: 'original_missing',
      details: 'Physical folder could not be found at receiving desk',
      idempotencyKey: `inc-${crypto.randomBytes(6).toString('hex')}`,
    });
    await assert.rejects(
      physSig.recordPhysicalSignature(pool, USER_REV1, gateDoc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'standalone',
      }),
      (err) => err.code === 'CONFLICT' && /missing|unresolved|confirm physical receipt/i.test(err.message)
    );
  });

  // ── 5. Signing Authorization & Non-Fabrication ───────────────────────────
  await t.test('5. Signing authorization rejects unauthorized/inactive/unassigned-admin/return-only/unacknowledged callers and never fabricates native signatures', async () => {
    const { doc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
    await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
    await confirmReceipt(USER_REV1, doc.id);

    // Missing acknowledgment
    await assert.rejects(
      physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, {
        acknowledged_personal_signature: false,
        workflow_action: 'standalone',
      }),
      (err) => err.code === 'VALIDATION'
    );

    // Outsider
    await assert.rejects(
      physSig.recordPhysicalSignature(pool, USER_OUTSIDER, doc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'standalone',
      }),
      (err) => err.code === 'FORBIDDEN'
    );

    // Unassigned Admin (admin status alone cannot bypass signing assignment)
    await assert.rejects(
      physSig.recordPhysicalSignature(pool, USER_ADMIN, doc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'standalone',
      }),
      (err) => err.code === 'FORBIDDEN'
    );

    // Inactive assigned reviewer
    await assert.rejects(
      physSig.recordPhysicalSignature(pool, USER_INACTIVE, doc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'standalone',
      }),
      (err) => err.code === 'FORBIDDEN'
    );

    // Return-only assigned reviewer
    await assert.rejects(
      physSig.recordPhysicalSignature(pool, USER_RETURN_ONLY, doc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'standalone',
      }),
      (err) => err.code === 'FORBIDDEN'
    );

    // Authorized signer succeeds; verify zero rows created in docutracker_signature_fields
    const ok = await physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, {
      acknowledged_personal_signature: true,
      workflow_action: 'standalone',
    });
    assert.equal(ok.physical_signature.signing_method, 'physical_attestation');
    const nativeSigCount = await pool.query(
      'SELECT count(*)::int AS c FROM docutracker_signature_fields WHERE document_id = $1::uuid',
      [doc.id]
    );
    assert.equal(nativeSigCount.rows[0].c, 0);
  });

  // ── 6. Step Occurrence Lifecycle (GET read-only, Return, Revisit, Reassign) ─
  await t.test('6. Step occurrence stays stable on GET, rotates on return/revisit and admin reassignment, preventing signature reuse', async () => {
    const { doc } = await regExternal({ documentType: 'wf_two_step_phys', format: 'physical_only' });
    const submitted = await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
    const occ1 = (await pool.query('SELECT current_step_occurrence_id FROM docutracker_documents WHERE id = $1::uuid', [doc.id])).rows[0].current_step_occurrence_id;
    assert.ok(occ1, 'Submit must set current_step_occurrence_id');

    // Read-only GET must NOT rotate occurrence
    await physSig.getDocumentSignatureStatus(pool, USER_REV1, doc.id);
    await physSig.getDocumentSignatureStatus(pool, USER_REV1, doc.id);
    const occAfterGet = (await pool.query('SELECT current_step_occurrence_id FROM docutracker_documents WHERE id = $1::uuid', [doc.id])).rows[0].current_step_occurrence_id;
    assert.equal(occAfterGet, occ1);

    // Step 1: REV1 confirms receipt, physically signs & forwards to Step 2
    await confirmReceipt(USER_REV1, doc.id);
    const step1Fwd = await physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, {
      acknowledged_personal_signature: true,
      workflow_action: 'forward',
      remarks: 'Signed visit 1',
      idempotency_key: 'visit1-fwd',
    });
    assert.equal(step1Fwd.transitioned, true);
    assert.equal(step1Fwd.document.current_step, 2);

    // Verify plaintext physical_qr_token is NOT persisted in physical_signatures.response_payload or transition_requests.response_payload
    const persistedSig = await pool.query(
      'SELECT response_payload FROM docutracker_physical_signatures WHERE id = $1::uuid',
      [step1Fwd.physical_signature.id]
    );
    assert.equal(persistedSig.rows[0].response_payload?.document?.physical_qr_token, undefined);
    const persistedTr = await pool.query(
      'SELECT response_payload FROM docutracker_transition_requests WHERE document_id = $1::uuid',
      [doc.id]
    );
    for (const row of persistedTr.rows) {
      assert.equal(row.response_payload?.physical_qr_token, undefined);
    }

    const occ2 = (await pool.query('SELECT current_step_occurrence_id FROM docutracker_documents WHERE id = $1::uuid', [doc.id])).rows[0].current_step_occurrence_id;
    assert.notEqual(occ2, occ1);

    // Step 2: REV2 confirms receipt and returns document to Step 1
    await confirmReceipt(USER_REV2, doc.id);
    const returned = await workflow.transitionDocument(pool, USER_REV2, doc.id, 'return', {
      remarks: 'Needs revision on Step 1',
    });
    assert.equal(returned.current_step, 1);
    assert.equal(returned.status, 'returned');

    const occ3 = (await pool.query('SELECT current_step_occurrence_id FROM docutracker_documents WHERE id = $1::uuid', [doc.id])).rows[0].current_step_occurrence_id;
    assert.notEqual(occ3, occ1);
    assert.notEqual(occ3, occ2);

    // REV1 confirms receipt back at Step 1
    await confirmReceipt(USER_REV1, doc.id);
    // Visit #1 physical signature MUST NOT satisfy Visit #2!
    const statusVisit2 = await physSig.getDocumentSignatureStatus(pool, USER_REV1, doc.id);
    assert.equal(statusVisit2.physical_completed, false);
    assert.equal(statusVisit2.satisfied, false);
    assert.equal(statusVisit2.physical_signatures.length, 1, 'Visit 1 signature preserved in audit history');

    await assert.rejects(
      workflow.transitionDocument(pool, USER_REV1, doc.id, 'forward', {}),
      (err) => err.code === 'VALIDATION'
    );

    // Admin reassignment rotates current_step_occurrence_id even on same step
    await workflow.recoverDocumentAssignment(pool, USER_ADMIN, doc.id, {
      current_holder_id: REV1,
      remarks: 'Reassignment rotation check',
    });
    const occ4 = (await pool.query('SELECT current_step_occurrence_id FROM docutracker_documents WHERE id = $1::uuid', [doc.id])).rows[0].current_step_occurrence_id;
    assert.notEqual(occ4, occ3);

    // REV1 can now sign Visit #2 cleanly -> 2 distinct audit records
    const visit2Sign = await physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, {
      acknowledged_personal_signature: true,
      workflow_action: 'standalone',
      remarks: 'Signed visit 2',
    });
    assert.equal(visit2Sign.physical_signature.step_occurrence_id, occ4);
    const allSigs = await pool.query(
      'SELECT id FROM docutracker_physical_signatures WHERE document_id = $1::uuid',
      [doc.id]
    );
    assert.equal(allSigs.rowCount, 2);

    // Duplicate active signature on same occurrence rejected
    await assert.rejects(
      physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'standalone',
      }),
      (err) => err.code === 'CONFLICT'
    );
  });

  // ── 7. Atomic Combined Actions, Release Preservation & Failure Rollbacks ─
  await t.test('7. Atomic Sign & Approve (preserving release_required) and full PostgreSQL rollback on injected failures', async () => {
    // 7a. Final step with release_required = true approves atomically and leaves release pending
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      await confirmReceipt(USER_REV1, doc.id);
      const res = await physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'approve',
      });
      assert.equal(res.transitioned, true);
      assert.equal(res.document.status, 'approved');
      assert.equal(res.document.release_required, true);
      assert.equal(res.document.released_at, null);
    }

    // 7b. Injected failure #1: combined Sign & Approve fails inside transitionDocument (wf_both missing in-app signature)
    {
      const natIns = await pool.query(
        `INSERT INTO docutracker_documents
           (document_type, title, created_by, originating_department_id, status, workflow_version)
         VALUES ('wf_both', 'Rollback Transition Failure', $1::uuid, $2::uuid, 'pending', 1)
         RETURNING id`,
        [CREATOR, DEPT_ACC]
      );
      const natId = natIns.rows[0].id;
      await workflow.transitionDocument(pool, USER_CREATOR, natId, 'submit', {});
      await confirmReceipt(USER_REV1, natId);

      const evFile = makeTempEvidenceFile(tmpDir, 'rollback-ev.pdf', Buffer.from('%PDF-1.4 rb1'));
      await assert.rejects(
        physSig.recordPhysicalSignature(
          pool,
          USER_REV1,
          natId,
          { acknowledged_personal_signature: true, workflow_action: 'approve' },
          evFile
        ),
        (err) => err.code === 'VALIDATION'
      );

      // Verify ZERO partial records persisted!
      assert.equal((await pool.query('SELECT count(*)::int AS c FROM docutracker_physical_signatures WHERE document_id = $1::uuid', [natId])).rows[0].c, 0);
      assert.equal((await pool.query("SELECT count(*)::int AS c FROM docutracker_document_files WHERE document_id = $1::uuid AND file_kind = 'physical_signature_evidence'", [natId])).rows[0].c, 0);
      assert.equal((await pool.query("SELECT count(*)::int AS c FROM docutracker_document_history WHERE document_id = $1::uuid AND action = 'physical_signed'", [natId])).rows[0].c, 0);
      assert.equal((await pool.query("SELECT count(*)::int AS c FROM docutracker_notifications WHERE document_id = $1::uuid AND type = 'physical_signature_recorded'", [natId])).rows[0].c, 0);
      assert.equal((await pool.query('SELECT status FROM docutracker_documents WHERE id = $1::uuid', [natId])).rows[0].status, 'in_review');
    }

    // 7c. Injected failure #2: notification insert fails -> rolls back signature + evidence + history
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      await confirmReceipt(USER_REV1, doc.id);

      await pool.query(`
        CREATE OR REPLACE FUNCTION fail_phys_sig_notif() RETURNS trigger AS $$
        BEGIN
          IF NEW.type = 'physical_signature_recorded' THEN
            RAISE EXCEPTION 'Simulated notification failure';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_fail_phys_sig_notif
          BEFORE INSERT ON docutracker_notifications
          FOR EACH ROW EXECUTE FUNCTION fail_phys_sig_notif();
      `);
      try {
        const evFile = makeTempEvidenceFile(tmpDir, 'rollback-notif.pdf', Buffer.from('%PDF-1.4 rb2'));
        await assert.rejects(
          physSig.recordPhysicalSignature(
            pool,
            USER_REV1,
            doc.id,
            { acknowledged_personal_signature: true, workflow_action: 'approve' },
            evFile
          ),
          /Simulated notification failure/
        );
      } finally {
        await pool.query('DROP TRIGGER IF EXISTS trg_fail_phys_sig_notif ON docutracker_notifications');
        await pool.query('DROP FUNCTION IF EXISTS fail_phys_sig_notif()');
      }

      assert.equal((await pool.query('SELECT count(*)::int AS c FROM docutracker_physical_signatures WHERE document_id = $1::uuid', [doc.id])).rows[0].c, 0);
      assert.equal((await pool.query("SELECT count(*)::int AS c FROM docutracker_document_files WHERE document_id = $1::uuid AND file_kind = 'physical_signature_evidence'", [doc.id])).rows[0].c, 0);
      assert.equal((await pool.query("SELECT count(*)::int AS c FROM docutracker_document_history WHERE document_id = $1::uuid AND action = 'physical_signed'", [doc.id])).rows[0].c, 0);
      assert.equal((await pool.query('SELECT status FROM docutracker_documents WHERE id = $1::uuid', [doc.id])).rows[0].status, 'in_review');
    }

    // 7d. Injected failure #3: next-step physical handoff creation fails during Sign & Forward -> rolls back ALL
    {
      const { doc } = await regExternal({ documentType: 'wf_two_step_phys', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      await confirmReceipt(USER_REV1, doc.id);

      await pool.query(`
        CREATE OR REPLACE FUNCTION fail_next_handoff() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated next-step handoff failure';
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_fail_next_handoff
          BEFORE INSERT ON docutracker_physical_handoffs
          FOR EACH ROW EXECUTE FUNCTION fail_next_handoff();
      `);
      try {
        await assert.rejects(
          physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, {
            acknowledged_personal_signature: true,
            workflow_action: 'forward',
          }),
          /Simulated next-step handoff failure/
        );
      } finally {
        await pool.query('DROP TRIGGER IF EXISTS trg_fail_next_handoff ON docutracker_physical_handoffs');
        await pool.query('DROP FUNCTION IF EXISTS fail_next_handoff()');
      }

      assert.equal((await pool.query('SELECT count(*)::int AS c FROM docutracker_physical_signatures WHERE document_id = $1::uuid', [doc.id])).rows[0].c, 0);
      const docState = (await pool.query('SELECT current_step, status FROM docutracker_documents WHERE id = $1::uuid', [doc.id])).rows[0];
      assert.equal(docState.current_step, 1);
      assert.equal(docState.status, 'in_review');

      // Employee can now legitimately retry recording without re-signing paper!
      const retry = await physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'forward',
      });
      assert.equal(retry.transitioned, true);
      assert.equal(retry.document.current_step, 2);
    }
  });

  // ── 8. Real Concurrency & Idempotency (Separate PostgreSQL Connections) ──
  await t.test('8. Real concurrency and idempotency across separate PostgreSQL connections', async () => {
    // 8a. Concurrent identical idempotency key on Sign & Approve + post-approval replay + conflicting payload/checksum
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      await confirmReceipt(USER_REV1, doc.id);

      const evBytes = Buffer.from('%PDF-1.4 concurrent-ev');
      const f1 = makeTempEvidenceFile(tmpDir, 'c1.pdf', evBytes);
      const f2 = makeTempEvidenceFile(tmpDir, 'c2.pdf', evBytes);

      const [r1, r2] = await Promise.allSettled([
        physSig.recordPhysicalSignature(
          pool, USER_REV1, doc.id,
          { acknowledged_personal_signature: true, workflow_action: 'approve', remarks: 'Approved ok', idempotency_key: 'idem-conc-1' },
          f1
        ),
        physSig.recordPhysicalSignature(
          pool, USER_REV1, doc.id,
          { acknowledged_personal_signature: true, workflow_action: 'approve', remarks: 'Approved ok', idempotency_key: 'idem-conc-1' },
          f2
        ),
      ]);
      assert.equal(r1.status, 'fulfilled');
      assert.equal(r2.status, 'fulfilled');
      assert.equal(
        [r1.value.already_recorded, r2.value.already_recorded].filter(Boolean).length,
        1,
        'Exactly one concurrent request should replay'
      );

      // Post-approval idempotent replay must succeed cleanly!
      const f3 = makeTempEvidenceFile(tmpDir, 'c3.pdf', evBytes);
      const replay = await physSig.recordPhysicalSignature(
        pool, USER_REV1, doc.id,
        { acknowledged_personal_signature: true, workflow_action: 'approve', remarks: 'Approved ok', idempotency_key: 'idem-conc-1' },
        f3
      );
      assert.equal(replay.already_recorded, true);
      assert.equal(replay.document.status, 'approved');

      // Conflicting remarks with same key -> 409 CONFLICT
      const f4 = makeTempEvidenceFile(tmpDir, 'c4.pdf', evBytes);
      await assert.rejects(
        physSig.recordPhysicalSignature(
          pool, USER_REV1, doc.id,
          { acknowledged_personal_signature: true, workflow_action: 'approve', remarks: 'DIFFERENT', idempotency_key: 'idem-conc-1' },
          f4
        ),
        (err) => err.code === 'CONFLICT'
      );

      // Conflicting evidence checksum with same key -> 409 CONFLICT
      const diffEv = makeTempEvidenceFile(tmpDir, 'diff.pdf', Buffer.from('%PDF-1.4 DIFFERENT BYTES'));
      await assert.rejects(
        physSig.recordPhysicalSignature(
          pool, USER_REV1, doc.id,
          { acknowledged_personal_signature: true, workflow_action: 'approve', remarks: 'Approved ok', idempotency_key: 'idem-conc-1' },
          diffEv
        ),
        (err) => err.code === 'CONFLICT'
      );

      // Exactly 1 physical signature, 1 evidence file, 1 approved history row
      assert.equal((await pool.query('SELECT count(*)::int AS c FROM docutracker_physical_signatures WHERE document_id = $1::uuid', [doc.id])).rows[0].c, 1);
      assert.equal((await pool.query("SELECT count(*)::int AS c FROM docutracker_document_files WHERE document_id = $1::uuid AND file_kind = 'physical_signature_evidence'", [doc.id])).rows[0].c, 1);
      assert.equal((await pool.query("SELECT count(*)::int AS c FROM docutracker_document_history WHERE document_id = $1::uuid AND action = 'approved'", [doc.id])).rows[0].c, 1);
    }

    // 8b. Two concurrent signing requests with DIFFERENT keys on same obligation -> exactly 1 wins, 1 gets 409
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      await confirmReceipt(USER_REV1, doc.id);

      const results = await Promise.allSettled([
        physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, { acknowledged_personal_signature: true, workflow_action: 'standalone', idempotency_key: 'k-a' }),
        physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, { acknowledged_personal_signature: true, workflow_action: 'approve', idempotency_key: 'k-b' }),
      ]);
      const okCount = results.filter((r) => r.status === 'fulfilled').length;
      const failCount = results.filter((r) => r.status === 'rejected').length;
      assert.equal(okCount, 1);
      assert.equal(failCount, 1);
      assert.equal((await pool.query('SELECT count(*)::int AS c FROM docutracker_physical_signatures WHERE document_id = $1::uuid', [doc.id])).rows[0].c, 1);
    }

    // 8c. Physical signing racing against Admin Reassignment
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      await confirmReceipt(USER_REV1, doc.id);

      const [signRes, reassignRes] = await Promise.allSettled([
        physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, { acknowledged_personal_signature: true, workflow_action: 'approve' }),
        workflow.recoverDocumentAssignment(pool, USER_ADMIN, doc.id, { current_holder_id: REV2, remarks: 'Race reassignment' }),
      ]);
      // Regardless of lock ordering, DB state must be completely consistent:
      // No duplicate signatures or duplicate approvals; if reassignment won first, REV2 is recorded as holder before any sign.
      const finalRow = (await pool.query('SELECT status, current_holder_id FROM docutracker_documents WHERE id = $1::uuid', [doc.id])).rows[0];
      const sigCount = (await pool.query('SELECT count(*)::int AS c FROM docutracker_physical_signatures WHERE document_id = $1::uuid', [doc.id])).rows[0].c;
      const appCount = (await pool.query("SELECT count(*)::int AS c FROM docutracker_document_history WHERE document_id = $1::uuid AND action = 'approved'", [doc.id])).rows[0].c;
      if (signRes.status === 'fulfilled') {
        assert.equal(finalRow.status, 'approved');
        assert.equal(sigCount, 1);
        assert.equal(appCount, 1);
      } else {
        assert.equal(reassignRes.status, 'fulfilled');
        assert.equal(finalRow.status, 'in_review');
        assert.equal(finalRow.current_holder_id, REV2);
        assert.equal(sigCount, 0);
        assert.equal(appCount, 0);
        assert.match(signRes.reason.message, /confirmation|assigned|custody/i);
      }
    }

    // 8f. Physical signing racing against custody incident reporting (original_missing)
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
      const sub = await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      const handoffId = sub.physical_receipt_gate_handoff_id;
      const [signRes, incRes] = await Promise.allSettled([
        physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, { acknowledged_personal_signature: true, workflow_action: 'standalone' }),
        custody.reportIncident(pool, USER_REV1, handoffId, {
          problem: 'original_missing',
          details: 'Missing during concurrent race',
          idempotencyKey: `inc-race-${crypto.randomBytes(6).toString('hex')}`,
        }),
      ]);
      assert.equal(signRes.status, 'rejected', 'Physical signing must never succeed during awaiting_receipt/missing race');
      assert.equal(incRes.status, 'fulfilled');
      assert.equal((await pool.query('SELECT count(*)::int AS c FROM docutracker_physical_signatures WHERE document_id = $1::uuid', [doc.id])).rows[0].c, 0);
    }

    // 8d. Physical signing racing against Return on Step 2
    {
      const { doc } = await regExternal({ documentType: 'wf_two_step_phys', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      await confirmReceipt(USER_REV1, doc.id);
      await physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, { acknowledged_personal_signature: true, workflow_action: 'forward' });
      await confirmReceipt(USER_REV2, doc.id);

      const [signRes, retRes] = await Promise.allSettled([
        physSig.recordPhysicalSignature(pool, USER_REV2, doc.id, { acknowledged_personal_signature: true, workflow_action: 'approve' }),
        workflow.transitionDocument(pool, USER_REV2, doc.id, 'return', { remarks: 'Race return' }),
      ]);
      const okCount = [signRes, retRes].filter((r) => r.status === 'fulfilled').length;
      assert.equal(okCount, 1, 'Exactly one of Sign&Approve or Return may succeed');
      const finalRow = (await pool.query('SELECT status, current_step FROM docutracker_documents WHERE id = $1::uuid', [doc.id])).rows[0];
      assert.ok(
        (finalRow.status === 'approved' && finalRow.current_step === 2) ||
        (finalRow.status === 'returned' && finalRow.current_step === 1)
      );
    }

    // 8e. Physical signing racing against independent approve
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
      await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      await confirmReceipt(USER_REV1, doc.id);

      const [signRes, appRes] = await Promise.allSettled([
        physSig.recordPhysicalSignature(pool, USER_REV1, doc.id, { acknowledged_personal_signature: true, workflow_action: 'approve' }),
        workflow.transitionDocument(pool, USER_REV1, doc.id, 'approve', {}),
      ]);
      // Independent approve MUST fail (either before sign because unsigned, or after sign because already approved).
      assert.equal(signRes.status, 'fulfilled');
      assert.equal(appRes.status, 'rejected');
      assert.equal((await pool.query("SELECT count(*)::int AS c FROM docutracker_document_history WHERE document_id = $1::uuid AND action = 'approved'", [doc.id])).rows[0].c, 1);
    }
  });

  // ── 9. Existing Combined Receipt & Approve Protection + QR Payload Privacy ─
  await t.test('9. Combined Receipt & Approve preserved for unsigned steps, blocked for physical-signing steps, and QR lookup excludes evidence', async () => {
    // 9a. Unsigned physical step -> combined_action_available = true & alsoApprove succeeds
    {
      const { doc } = await regExternal({ documentType: 'wf_receipt_no_sig', format: 'physical_only' });
      const sub = await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      const handoffId = sub.physical_receipt_gate_handoff_id;
      const lookup = await custody.lookupHandoff(pool, USER_REV1, { documentNumber: doc.document_number });
      assert.equal(lookup.combined_action_available, true);
      assert.equal(lookup.evidence_file_id, undefined);
      assert.equal(lookup.physical_signatures, undefined);

      const combined = await custody.confirmPhysicalReceipt(pool, USER_REV1, doc.id, handoffId, {
        confirmedOriginalInHand: true,
        method: 'manual',
        reason: 'scanner_unavailable',
        identityVerified: true,
        alsoApprove: true,
        approvalAcknowledged: true,
        idempotencyKey: `comb-${crypto.randomBytes(6).toString('hex')}`,
      });
      assert.equal(combined.also_approved, true);
      assert.equal(combined.document_status, 'approved');
    }

    // 9b. Physical-signing step -> combined_action_available = false, alsoApprove rejected with 409,
    // receipt-only clears gate without satisfying signature
    {
      const { doc } = await regExternal({ documentType: 'wf_phys_opt', format: 'physical_only' });
      const sub = await workflow.transitionDocument(pool, USER_CREATOR, doc.id, 'submit', {});
      const handoffId = sub.physical_receipt_gate_handoff_id;
      const lookup = await custody.lookupHandoff(pool, USER_REV1, { documentNumber: doc.document_number });
      assert.equal(lookup.combined_action_available, false);

      await assert.rejects(
        custody.confirmPhysicalReceipt(pool, USER_REV1, doc.id, handoffId, {
          confirmedOriginalInHand: true,
          method: 'manual',
          reason: 'scanner_unavailable',
          identityVerified: true,
          alsoApprove: true,
          approvalAcknowledged: true,
          idempotencyKey: `comb-deny-${crypto.randomBytes(6).toString('hex')}`,
        }),
        (err) => err.status === 409 || err.code === 'CONFLICT'
      );

      // Receipt-only succeeds and clears gate, but physical signature is still required!
      const rec = await confirmReceipt(USER_REV1, doc.id);
      assert.equal(rec.also_approved, false);
      await assert.rejects(
        workflow.transitionDocument(pool, USER_REV1, doc.id, 'approve', {}),
        (err) => err.code === 'VALIDATION'
      );
    }
  });

  // ── 10. Official Memorandum & Purchase Request Compatibility ─────────────
  await t.test('10. Official Memo (Mayor-only enforcement) and Purchase Request compatibility with synthetic workflows', async () => {
    // 10a. Memo v2 (physical policy): non-Mayor staff rejected with 403; active Mayor succeeds without fake native signature field
    const { doc: extMemoStaff } = await regExternal({
      documentType: 'memo',
      title: 'External Physical Memo Staff Blocked',
      format: 'physical_only',
      officialNumber: 'MEMO-2026-098',
    });
    assert.equal(extMemoStaff.workflow_version, 2);
    await workflow.transitionDocument(pool, USER_CREATOR, extMemoStaff.id, 'submit', {});
    await confirmReceipt(USER_REV1, extMemoStaff.id);
    await assert.rejects(
      physSig.recordPhysicalSignature(pool, USER_REV1, extMemoStaff.id, {
        acknowledged_personal_signature: true,
        workflow_action: 'approve',
      }),
      (err) => err.code === 'FORBIDDEN' && /OIC designation/i.test(err.message)
    );

    const { doc: extMemo } = await regExternal({
      documentType: 'memo',
      title: 'External Physical Memo Mayor Approved',
      format: 'physical_only',
      officialNumber: 'MEMO-2026-099',
    });
    assert.equal(extMemo.workflow_version, 2);
    await workflow.transitionDocument(pool, USER_CREATOR, extMemo.id, 'submit', {});
    await confirmReceipt(USER_MAYOR, extMemo.id);

    // Active Mayor physically signs & approves cleanly
    const mayorRes = await physSig.recordPhysicalSignature(pool, USER_MAYOR, extMemo.id, {
      acknowledged_personal_signature: true,
      workflow_action: 'approve',
      remarks: 'Signed original Memo',
    });
    assert.equal(mayorRes.transitioned, true);
    assert.equal(mayorRes.document.status, 'approved');
    assert.equal(mayorRes.physical_signature.signatory_role, 'memo_approved_by');
    assert.equal(
      (await pool.query('SELECT count(*)::int AS c FROM docutracker_signature_fields WHERE document_id = $1::uuid', [extMemo.id])).rows[0].c,
      0,
      'Must never fabricate native signature field for physical Memo signature'
    );

    // 10b. Memo pinned to v1 (in_app) still rejects external submission
    const v1Memo = await pool.query(
      `INSERT INTO docutracker_documents
         (document_type, title, created_by, originating_department_id, status, workflow_version,
          registration_mode, document_format, official_document_number,
          physical_page_count, physical_condition, registration_acknowledged_at, registration_acknowledged_by)
       VALUES ('memo', 'External Memo v1', $1::uuid, $2::uuid, 'pending', 1,
               'external', 'physical_only', 'MEMO-V1-001',
               2, 'intact', now(), $1::uuid)
       RETURNING id`,
      [CREATOR, DEPT_ACC]
    );
    await assert.rejects(
      workflow.transitionDocument(pool, USER_CREATOR, v1Memo.rows[0].id, 'submit', {}),
      (err) => err.code === 'VALIDATION' && /in-app/i.test(err.message)
    );

    // 10c. Synthetic Purchase Request with 'either' policy supports external physical PR
    const { doc: extPr } = await regExternal({
      documentType: 'purchaseRequest',
      title: 'External Physical PR',
      format: 'physical_only',
      officialNumber: 'PR-2026-077',
    });
    await workflow.transitionDocument(pool, USER_CREATOR, extPr.id, 'submit', {});
    await confirmReceipt(USER_REV1, extPr.id);
    const prSign = await physSig.recordPhysicalSignature(pool, USER_REV1, extPr.id, {
      acknowledged_personal_signature: true,
      workflow_action: 'approve',
    });
    assert.equal(prSign.transitioned, true);
    assert.equal(prSign.document.status, 'approved');
  });
});
