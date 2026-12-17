'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { Client, Pool } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { prepareDisposableSigning, protectTransition, protectReceipt } = require('./helpers/docutrackerDisposableSigning');
const custody = protectReceipt(require('../src/services/docutrackerPhysicalCustodyService'));
const workflow = protectTransition(require('../src/services/docutrackerWorkflowService'));
const builder = require('../src/services/docutrackerDocumentBuilderService');

const DATABASE_NAME = /^hrms_docutracker_extreg_[a-f0-9]{16}$/;
const CREATOR = '66666666-6666-4666-8666-666666666601';
const RECEIVER = '66666666-6666-4666-8666-666666666602';
const OUTSIDER = '66666666-6666-4666-8666-666666666603';
const DEPT_ID = '77777777-7777-4777-8777-777777777701';
const NATIVE_DOC_ID = '88888888-8888-4888-8888-888888888801';

function maintenanceUrl() {
  const source = process.env.DATABASE_URL;
  assert.ok(source, 'DATABASE_URL is required to create a disposable database');
  const url = new URL(source);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'Disposable database must be local');
  url.pathname = '/postgres';
  return url;
}

async function createDisposable() {
  const name = `hrms_docutracker_extreg_${randomBytes(8).toString('hex')}`;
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
      [name],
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

async function applyPreMigration41Schema(client, expectedName) {
  await assertDbIdentity(client, expectedName);
  await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  await client.query(`
    CREATE TABLE users (
      id UUID PRIMARY KEY,
      role TEXT,
      is_active BOOLEAN DEFAULT true,
      employment_status TEXT NOT NULL DEFAULT 'active',
      full_name TEXT,
      email TEXT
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
    CREATE SEQUENCE docutracker_document_number_seq START 1;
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
    CREATE TABLE docutracker_routing_config_steps (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_type TEXT NOT NULL,
      version INTEGER NOT NULL,
      step_order INTEGER NOT NULL,
      step_label TEXT,
      assignee_type TEXT,
      role TEXT,
      department_id UUID,
      user_id UUID,
      deadline_hours INTEGER,
      allowed_actions JSONB,
      requires_signature BOOLEAN NOT NULL DEFAULT false,
      requires_physical_receipt BOOLEAN NOT NULL DEFAULT false,
      is_enabled BOOLEAN NOT NULL DEFAULT true,
      UNIQUE (document_type, version, step_order)
    );
    CREATE TABLE docutracker_routing_config_step_assignees (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      step_id UUID NOT NULL REFERENCES docutracker_routing_config_steps(id) ON DELETE CASCADE,
      user_id UUID NOT NULL,
      assignee_order INTEGER NOT NULL DEFAULT 1,
      is_primary BOOLEAN NOT NULL DEFAULT false
    );
    CREATE TABLE docutracker_workflow_steps (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_type TEXT NOT NULL,
      workflow_version INTEGER NOT NULL,
      step_order INTEGER NOT NULL,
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
      allowed_actions TEXT[] NOT NULL DEFAULT ARRAY['approve','forward','return','reject']::TEXT[],
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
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
      is_overdue_log BOOLEAN NOT NULL DEFAULT false,
      is_escalation_log BOOLEAN NOT NULL DEFAULT false,
      escalation_level INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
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
      is_read BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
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
      locked_at TIMESTAMPTZ,
      page_number INTEGER DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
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
  ]) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await client.query(sql);
  }
}

async function seedPreMigration41Data(client, expectedName) {
  await assertDbIdentity(client, expectedName);
  await client.query(
    `INSERT INTO departments (id, name) VALUES ($1::uuid, 'Accounting')`,
    [DEPT_ID],
  );
  await client.query(
    `INSERT INTO users (id, role, is_active, full_name, email) VALUES
      ($1::uuid, 'employee', true, 'Creator Staff', 'creator@local'),
      ($2::uuid, 'supervisor', true, 'Receiver Approver', 'receiver@local'),
      ($3::uuid, 'employee', true, 'Outsider User', 'outsider@local')`,
    [CREATOR, RECEIVER, OUTSIDER],
  );
  await client.query(
    `INSERT INTO assignments (employee_id, department_id) VALUES
      ($1::uuid, $2::uuid),
      ($3::uuid, $2::uuid)`,
    [CREATOR, DEPT_ID, RECEIVER],
  );

  // Permissions for CREATOR across test workflows
  for (const docType of ['custody_ext_test', 'digital_only_test', 'sig_required_test']) {
    for (const action of ['create_draft', 'submit', 'view']) {
      await client.query(
        `INSERT INTO docutracker_permissions (user_id, document_type, action, granted)
         VALUES ($1::uuid, $2, $3, true)`,
        [CREATOR, docType, action],
      );
    }
  }

  // Workflow 1: physical receipt required, no digital signature
  const physicalSteps = [
    {
      step_order: 1,
      label: 'Accounting Physical Receipt',
      assignee_type: 'user',
      user_ids: [RECEIVER],
      department_id: DEPT_ID,
      allowed_actions: ['approve', 'return', 'reject'],
      requires_physical_receipt: true,
      requires_signature: false,
      enabled: true,
    },
  ];
  await client.query(
    `INSERT INTO docutracker_routing_configs (document_type, steps, review_deadline_hours, version)
     VALUES ('custody_ext_test', $1::jsonb, 24, 1)`,
    [JSON.stringify(physicalSteps)],
  );
  await client.query(
    `INSERT INTO docutracker_routing_config_versions (document_type, version, steps, review_deadline_hours, is_active)
     VALUES ('custody_ext_test', 1, $1::jsonb, 24, true)`,
    [JSON.stringify(physicalSteps)],
  );

  // Workflow 2: digital-only native/external workflow
  const digitalSteps = [
    {
      step_order: 1,
      label: 'Digital Review',
      assignee_type: 'user',
      user_ids: [RECEIVER],
      allowed_actions: ['approve', 'return', 'reject'],
      requires_physical_receipt: false,
      requires_signature: false,
      enabled: true,
    },
  ];
  await client.query(
    `INSERT INTO docutracker_routing_configs (document_type, steps, review_deadline_hours, version)
     VALUES ('digital_only_test', $1::jsonb, 24, 1)`,
    [JSON.stringify(digitalSteps)],
  );
  await client.query(
    `INSERT INTO docutracker_routing_config_versions (document_type, version, steps, review_deadline_hours, is_active)
     VALUES ('digital_only_test', 1, $1::jsonb, 24, true)`,
    [JSON.stringify(digitalSteps)],
  );

  // Workflow 3: signature-required workflow
  const sigSteps = [
    {
      step_order: 1,
      label: 'Signed Approval',
      assignee_type: 'user',
      user_ids: [RECEIVER],
      allowed_actions: ['approve', 'reject'],
      requires_physical_receipt: false,
      requires_signature: true,
      enabled: true,
    },
  ];
  await client.query(
    `INSERT INTO docutracker_routing_configs (document_type, steps, review_deadline_hours, version)
     VALUES ('sig_required_test', $1::jsonb, 24, 1)`,
    [JSON.stringify(sigSteps)],
  );
  await client.query(
    `INSERT INTO docutracker_routing_config_versions (document_type, version, steps, review_deadline_hours, is_active)
     VALUES ('sig_required_test', 1, $1::jsonb, 24, true)`,
    [JSON.stringify(sigSteps)],
  );

  // Pre-Migration-41 native document with signature field and custody history
  await client.query(
    `INSERT INTO docutracker_documents
       (id, document_number, document_type, title, created_by, originating_department_id, status, workflow_version)
     VALUES ($1::uuid, 'DOC-2026-000001', 'digital_only_test', 'Historical Native Document', $2::uuid, $3::uuid, 'pending', 1)`,
    [NATIVE_DOC_ID, CREATOR, DEPT_ID],
  );
  await client.query(
    `INSERT INTO docutracker_signature_fields (document_id, assigned_signer_id)
     VALUES ($1::uuid, $2::uuid)`,
    [NATIVE_DOC_ID, RECEIVER],
  );
}

test('Migration 41 real PostgreSQL verification on isolated disposable database', async () => {
  const disposable = await createDisposable();
  const pool = new Pool({ connectionString: disposable.connectionString, max: 6 });

  try {
    const setupClient = await pool.connect();
    try {
      await applyPreMigration41Schema(setupClient, disposable.name);
      await seedPreMigration41Data(setupClient, disposable.name);
      await prepareDisposableSigning(setupClient);

      // 1. Apply Migration 41 and safely reapply (idempotent)
      const mig41Sql = fs.readFileSync(
        path.join(__dirname, '..', 'scripts', 'migrations', 'docutracker', 'migrate-docutracker-external-registration-v1.sql'),
        'utf8',
      );
      await setupClient.query(mig41Sql);
      await setupClient.query(mig41Sql);

      // 2. Verify existing native document & related rows preserved with defaults
      const nativeRes = await setupClient.query(
        'SELECT document_number, registration_mode, document_format FROM docutracker_documents WHERE id = $1::uuid',
        [NATIVE_DOC_ID],
      );
      assert.equal(nativeRes.rowCount, 1);
      assert.equal(nativeRes.rows[0].document_number, 'DOC-2026-000001');
      assert.equal(nativeRes.rows[0].registration_mode, 'native');
      assert.equal(nativeRes.rows[0].document_format, 'digital_only');
      const sigCount = await setupClient.query(
        'SELECT count(*)::int AS c FROM docutracker_signature_fields WHERE document_id = $1::uuid',
        [NATIVE_DOC_ID],
      );
      assert.equal(sigCount.rows[0].c, 1);

      // 3. Verify DB CHECK constraints reject invalid registration data directly
      await assert.rejects(
        () => setupClient.query(
          `INSERT INTO docutracker_documents (document_type, title, created_by, registration_mode)
           VALUES ('custody_ext_test', 'Bad Mode', $1::uuid, 'invalid_mode')`,
          [CREATOR],
        ),
        (err) => err.code === '23514',
      );
      await assert.rejects(
        () => setupClient.query(
          `INSERT INTO docutracker_documents
             (document_type, title, created_by, registration_mode, document_format, registration_acknowledged_at, registration_acknowledged_by)
           VALUES ('custody_ext_test', 'Missing Pages', $1::uuid, 'external', 'physical_only', now(), $1::uuid)`,
          [CREATOR],
        ),
        (err) => err.code === '23514',
      );
    } finally {
      setupClient.release();
    }

    const creatorUser = { id: CREATOR, role: 'employee' };
    const receiverUser = { id: RECEIVER, role: 'supervisor' };
    const outsiderUser = { id: OUTSIDER, role: 'employee' };

    // 4. Register physical_only, digital_only, and physical_and_digital
    const physReg = await workflow.registerExternalDocument(pool, creatorUser, {
      document_type: 'custody_ext_test',
      title: 'COA Audit Observation Memo',
      official_document_number: 'COA-2026-009',
      document_format: 'physical_only',
      original_document_date: '2026-12-01',
      physical_page_count: 5,
      physical_condition: 'intact',
      supporting_attachments_summary: '2 bound annexes',
      registration_acknowledged: true,
      idempotency_key: 'extreg-phys-001',
    });
    assert.equal(physReg.idempotent_replay, false);
    assert.equal(physReg.document.registration_mode, 'external');
    assert.equal(physReg.document.status, 'pending');
    assert.equal(physReg.document.originating_department_id, DEPT_ID);
    assert.match(physReg.document.document_number, /^DOC-2026-/);

    const digReg = await workflow.registerExternalDocument(pool, creatorUser, {
      document_type: 'custody_ext_test',
      title: 'Digital Only External Memo',
      official_document_number: 'COA-2026-009', // legitimately repeated official ref
      document_format: 'digital_only',
      file_path: 'docutracker/ref-001.pdf',
      file_name: 'ref-001.pdf',
      file_mime_type: 'application/pdf',
      file_size: 12345,
      file_checksum: 'a'.repeat(64),
      registration_acknowledged: true,
      idempotency_key: 'extreg-dig-001',
    });
    assert.equal(digReg.idempotent_replay, false);
    assert.equal(digReg.document.official_document_number, 'COA-2026-009');
    assert.equal(digReg.document.physical_page_count, null);

    const bothReg = await workflow.registerExternalDocument(pool, creatorUser, {
      document_type: 'sig_required_test',
      title: 'Both Format Signed External',
      official_document_number: 'EXT-BOTH-001',
      document_format: 'physical_and_digital',
      physical_page_count: 3,
      physical_condition: 'sealed',
      file_path: 'docutracker/ref-both.pdf',
      file_name: 'ref-both.pdf',
      file_mime_type: 'application/pdf',
      file_size: 9876,
      file_checksum: 'b'.repeat(64),
      registration_acknowledged: true,
      idempotency_key: 'extreg-both-001',
    });
    assert.equal(bothReg.document.document_format, 'physical_and_digital');
    assert.equal(bothReg.document.physical_page_count, 3);

    // 5. Concurrent idempotent registration across two separate PostgreSQL connections
    const concurrentPayload = {
      document_type: 'digital_only_test',
      title: 'Concurrent External Document',
      official_document_number: 'CONC-2026-01',
      document_format: 'digital_only',
      file_path: 'docutracker/conc.pdf',
      file_name: 'conc.pdf',
      file_mime_type: 'application/pdf',
      file_size: 4000,
      file_checksum: 'c'.repeat(64),
      registration_acknowledged: true,
      idempotency_key: 'extreg-concurrent-key',
    };
    const [c1, c2] = await Promise.all([
      workflow.registerExternalDocument(pool, creatorUser, concurrentPayload),
      workflow.registerExternalDocument(pool, creatorUser, concurrentPayload),
    ]);
    assert.equal(c1.document.id, c2.document.id);
    const concRows = await pool.query(
      "SELECT count(*)::int AS c FROM docutracker_documents WHERE registration_idempotency_key = 'extreg-concurrent-key'",
    );
    assert.equal(concRows.rows[0].c, 1);

    // Conflicting checksum on same idempotency key is rejected
    await assert.rejects(
      () => workflow.registerExternalDocument(pool, creatorUser, {
        ...concurrentPayload,
        file_checksum: 'd'.repeat(64),
      }),
      (err) => err.code === 'CONFLICT',
    );

    // 6. Unauthorized duplicate check and dual-ID search do not disclose records
    const creatorDup = await workflow.checkDuplicateOfficialNumber(pool, creatorUser, {
      officialDocumentNumber: 'coa-2026-009',
      documentType: 'custody_ext_test',
    });
    assert.equal(creatorDup.has_matches, true);
    assert.equal(creatorDup.match_count, 2);

    const outsiderDup = await workflow.checkDuplicateOfficialNumber(pool, outsiderUser, {
      officialDocumentNumber: 'coa-2026-009',
      documentType: 'custody_ext_test',
    });
    assert.equal(outsiderDup.has_matches, false);
    assert.equal(outsiderDup.match_count, 0);
    assert.deepEqual(outsiderDup.visible_matches, []);

    const creatorSearch = await workflow.listDocuments(pool, creatorUser, { q: 'COA-2026-009' });
    const creatorRows = Array.isArray(creatorSearch) ? creatorSearch : (creatorSearch.documents || []);
    assert.equal(creatorRows.length, 2);
    const outsiderSearch = await workflow.listDocuments(pool, outsiderUser, { q: 'COA-2026-009' });
    const outsiderRows = Array.isArray(outsiderSearch) ? outsiderSearch : (outsiderSearch.documents || []);
    assert.equal(outsiderRows.length, 0);

    // 7. Content protection: builder save & file replacement rejected on external docs
    await assert.rejects(
      () => builder.saveDocumentBuilder(pool, creatorUser, physReg.document.id, { pages: [[{ insert: 'x\n' }]] }),
      (err) => err.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () => workflow.updateDocumentMetadata(pool, creatorUser, digReg.document.id, { file_name: 'tampered.pdf' }),
      (err) => err.code === 'FORBIDDEN',
    );

    // 8. Format & signature compatibility on submission
    await assert.rejects(
      () => workflow.transitionDocument(pool, creatorUser, digReg.document.id, 'submit', {}),
      (err) => err.code === 'VALIDATION' && /physical document/i.test(err.message),
    );
    await assert.rejects(
      () => workflow.transitionDocument(pool, creatorUser, bothReg.document.id, 'submit', {}),
      (err) => err.code === 'VALIDATION' && /digital signature/i.test(err.message),
    );

    // 9. Submitting physical_only external doc opens real QR handoff
    const submitted = await workflow.transitionDocument(pool, creatorUser, physReg.document.id, 'submit', {});
    assert.equal(submitted.status, 'in_review');
    assert.ok(submitted.physical_qr_token, 'expected QR token for physical receipt step');

    // Unauthorized lookup returns non-disclosing 404
    await assert.rejects(
      () => custody.lookupHandoff(pool, outsiderUser, { token: submitted.physical_qr_token }),
      (err) => err.status === 404,
    );

    // Authorized receiver lookup sees verification metadata without file_path/file_name
    const lookedUp = await custody.lookupHandoff(pool, receiverUser, { token: submitted.physical_qr_token });
    assert.equal(lookedUp.registration_mode, 'external');
    assert.equal(lookedUp.official_document_number, 'COA-2026-009');
    assert.equal(lookedUp.physical_page_count, 5);
    assert.equal(lookedUp.physical_condition, 'intact');
    assert.equal(lookedUp.combined_action_available, true);
    assert.equal(Object.hasOwn(lookedUp, 'file_path'), false);

    // External physical receipt rejects without identityVerified: true
    await assert.rejects(
      () => custody.confirmPhysicalReceipt(pool, receiverUser, physReg.document.id, lookedUp.id, {
        confirmedOriginalInHand: true,
        method: 'qr',
        idempotencyKey: 'ext-recv-no-verify-01',
      }),
      (err) => err.status === 400 && /verified/i.test(err.message),
    );

    // External physical receipt + combined final approval succeeds atomically with identityVerified: true
    const received = await custody.confirmPhysicalReceipt(pool, receiverUser, physReg.document.id, lookedUp.id, {
      confirmedOriginalInHand: true,
      identityVerified: true,
      method: 'qr',
      alsoApprove: true,
      approvalAcknowledged: true,
      workflowVersion: 1,
      idempotencyKey: 'ext-recv-approve-01',
    });
    assert.equal(received.status, 'received');
    assert.equal(received.also_approved, true);

    const finalDoc = await pool.query(
      'SELECT status, physical_receipt_gate_handoff_id, last_confirmed_physical_custodian_id FROM docutracker_documents WHERE id = $1::uuid',
      [physReg.document.id],
    );
    assert.equal(finalDoc.rows[0].status, 'approved');
    assert.equal(finalDoc.rows[0].physical_receipt_gate_handoff_id, null);
    assert.equal(finalDoc.rows[0].last_confirmed_physical_custodian_id, RECEIVER);

    const receiptEvents = await pool.query(
      "SELECT metadata FROM docutracker_custody_events WHERE document_id = $1::uuid AND event_type = 'receipt_confirmed'",
      [physReg.document.id],
    );
    assert.equal(receiptEvents.rowCount, 1);
    assert.equal(receiptEvents.rows[0].metadata.identity_verified, true);

    // 10. Existing native digital-only workflow remains unchanged
    const nativeSubmitted = await workflow.transitionDocument(pool, creatorUser, NATIVE_DOC_ID, 'submit', {});
    assert.equal(nativeSubmitted.status, 'in_review');
    const nativeApproved = await workflow.transitionDocument(pool, receiverUser, NATIVE_DOC_ID, 'approve', {});
    assert.equal(nativeApproved.status, 'approved');
  } finally {
    await pool.end();
    await dropDisposable(disposable.name);
  }
});
