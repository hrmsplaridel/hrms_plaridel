'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { Client, Pool } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { prepareDisposableSigning, protectReceipt, protectTransition } = require('./helpers/docutrackerDisposableSigning');
const custody = protectReceipt(require('../src/services/docutrackerPhysicalCustodyService'));
const workflow = protectTransition(require('../src/services/docutrackerWorkflowService'));

const DATABASE_NAME = /^hrms_docutracker_recovery_[a-f0-9]{16}$/;
const SENDER = '55555555-5555-4555-8555-555555555551';
const APPROVER = '33333333-3333-4333-8333-333333333331';
const BACKUP = '33333333-3333-4333-8333-333333333332';
const RECEIVER_ONLY = '33333333-3333-4333-8333-333333333333';
const REVIEWER_ONLY = '33333333-3333-4333-8333-333333333334';
const ADMIN = '33333333-3333-4333-8333-333333333335';
const DEPT = '44444444-4444-4444-8444-444444444441';

const FINAL_DOC = '11111111-1111-4111-8111-111111111101';
const RELEASE_DOC = '11111111-1111-4111-8111-111111111102';
const SIGNATURE_DOC = '11111111-1111-4111-8111-111111111103';
const MIDDLE_DOC = '11111111-1111-4111-8111-111111111104';
const RECEIVER_DOC = '11111111-1111-4111-8111-111111111105';
const REVIEWER_DOC = '11111111-1111-4111-8111-111111111106';
const ADMIN_DOC = '11111111-1111-4111-8111-111111111107';
const FAIL_APPROVAL_DOC = '11111111-1111-4111-8111-111111111108';
const FAIL_EVENT_DOC = '11111111-1111-4111-8111-111111111109';
const FAIL_NOTICE_DOC = '11111111-1111-4111-8111-111111111110';
const RACE_RECEIPT_DOC = '11111111-1111-4111-8111-111111111111';
const RACE_RECEIVERS_DOC = '11111111-1111-4111-8111-111111111112';
const RACE_MISSING_DOC = '11111111-1111-4111-8111-111111111113';
const DIGITAL_DOC = '11111111-1111-4111-8111-111111111114';
const RETRY_DOC = '11111111-1111-4111-8111-111111111115';

function maintenanceUrl() {
  const source = process.env.DATABASE_URL;
  assert.ok(source, 'DATABASE_URL is required to create a disposable database');
  const url = new URL(source);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'Disposable database must be local');
  url.pathname = '/postgres';
  return url;
}

async function createDisposable() {
  const name = `hrms_docutracker_recovery_${randomBytes(8).toString('hex')}`;
  assert.match(name, DATABASE_NAME);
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

async function applySchema(client) {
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
    CREATE TABLE departments (id UUID PRIMARY KEY, name TEXT);
    CREATE TABLE assignments (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      employee_id UUID,
      department_id UUID,
      effective_from DATE NOT NULL DEFAULT DATE '2020-01-01',
      effective_to DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_documents (
      id UUID PRIMARY KEY,
      document_number TEXT UNIQUE,
      title TEXT,
      document_type TEXT,
      status TEXT,
      confidentiality_level TEXT DEFAULT 'internal',
      created_by UUID,
      current_holder_id UUID,
      current_step INTEGER DEFAULT 1,
      workflow_version INTEGER,
      source_module TEXT,
      escalation_level INTEGER NOT NULL DEFAULT 0,
      needs_admin_intervention BOOLEAN NOT NULL DEFAULT false,
      sent_time TIMESTAMPTZ,
      reviewed_time TIMESTAMPTZ,
      deadline_time TIMESTAMPTZ,
      release_required BOOLEAN NOT NULL DEFAULT false,
      file_path TEXT,
      deleted_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_notifications (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID,
      user_id UUID,
      type TEXT,
      title TEXT,
      body TEXT,
      event_key TEXT,
      read BOOLEAN DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT docutracker_notifications_type_check
        CHECK (type IN ('assigned', 'deadline_near', 'overdue', 'escalated', 'returned', 'rejected'))
    );
    CREATE TABLE docutracker_permissions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id UUID,
      role_id TEXT,
      document_type TEXT NOT NULL,
      action TEXT NOT NULL,
      granted BOOLEAN NOT NULL DEFAULT true
    );
    CREATE TABLE docutracker_signature_fields (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL,
      signed_by UUID,
      signed_at TIMESTAMPTZ
    );
    CREATE TABLE docutracker_routing_config_versions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_type TEXT NOT NULL,
      version INTEGER NOT NULL,
      steps JSONB NOT NULL,
      review_deadline_hours INTEGER NOT NULL DEFAULT 24,
      created_by UUID,
      UNIQUE (document_type, version)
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
    CREATE TABLE docutracker_document_history (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL,
      action TEXT,
      actor_id UUID,
      from_step INTEGER,
      to_step INTEGER,
      from_status TEXT,
      to_status TEXT,
      remarks TEXT,
      is_overdue_log BOOLEAN DEFAULT false,
      is_escalation_log BOOLEAN DEFAULT false,
      escalation_level INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE docutracker_routing_records (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL,
      step_order INTEGER NOT NULL,
      assignee_id UUID,
      sent_time TIMESTAMPTZ,
      deadline_time TIMESTAMPTZ,
      reviewed_time TIMESTAMPTZ,
      status TEXT,
      remarks TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (document_id, step_order)
    );
    CREATE TABLE docutracker_routing_record_assignees (
      routing_record_id UUID NOT NULL,
      user_id UUID NOT NULL,
      PRIMARY KEY (routing_record_id, user_id)
    );
    CREATE TABLE docutracker_transition_requests (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL,
      action TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      actor_id UUID,
      response_payload JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (document_id, action, idempotency_key)
    );
    CREATE TABLE docutracker_document_types (
      document_type TEXT PRIMARY KEY,
      requires_release BOOLEAN NOT NULL DEFAULT false
    );
  `);
  const dir = path.join(__dirname, '../scripts/migrations/docutracker');
  await client.query(fs.readFileSync(path.join(dir, 'migrate-docutracker-physical-custody-v1.sql'), 'utf8'));
  await client.query(fs.readFileSync(path.join(dir, 'migrate-docutracker-physical-recovery-v1.sql'), 'utf8'));
  await client.query(fs.readFileSync(path.join(dir, 'migrate-docutracker-external-registration-v1.sql'), 'utf8'));
  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_docutracker_notifications_event_key_unique
      ON docutracker_notifications (document_id, user_id, type, event_key)
      WHERE event_key IS NOT NULL
  `);
  await client.query(`
    CREATE OR REPLACE FUNCTION dt_fail_approval() RETURNS trigger AS $$
    BEGIN
      IF NEW.id = '${FAIL_APPROVAL_DOC}'::uuid AND NEW.status = 'approved' THEN
        RAISE EXCEPTION 'approval failed';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE OR REPLACE FUNCTION dt_fail_custody_event() RETURNS trigger AS $$
    BEGIN
      IF NEW.document_id = '${FAIL_EVENT_DOC}'::uuid THEN
        RAISE EXCEPTION 'custody event failed';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE OR REPLACE FUNCTION dt_fail_notice() RETURNS trigger AS $$
    BEGIN
      IF NEW.document_id = '${FAIL_NOTICE_DOC}'::uuid THEN
        RAISE EXCEPTION 'notification failed';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER dt_fail_approval
      BEFORE UPDATE ON docutracker_documents
      FOR EACH ROW EXECUTE FUNCTION dt_fail_approval();
    CREATE TRIGGER dt_fail_custody
      BEFORE INSERT ON docutracker_custody_events
      FOR EACH ROW EXECUTE FUNCTION dt_fail_custody_event();
    CREATE TRIGGER dt_fail_notice
      BEFORE INSERT ON docutracker_notifications
      FOR EACH ROW EXECUTE FUNCTION dt_fail_notice();
  `);
}

async function addVersion(client, documentType, version, stepCount, signature) {
  const payload = [];
  for (let order = 1; order <= stepCount; order += 1) {
    payload.push({
      step_order: order,
      assignee_type: 'user',
      assignee_source: 'specific_users',
      enabled: true,
      requires_signature: signature && order === 1,
      requires_physical_receipt: true,
      allowed_actions: ['approve', 'forward', 'return', 'reject'],
    });
  }
  await client.query(
    `INSERT INTO docutracker_routing_config_versions
      (document_type, version, steps, review_deadline_hours)
     VALUES ($1, $2, $3::jsonb, 24)`,
    [documentType, version, JSON.stringify(payload)],
  );
  for (let order = 1; order <= stepCount; order += 1) {
    const step = await client.query(
      `INSERT INTO docutracker_workflow_steps
        (document_type, workflow_version, step_order, assignee_source)
       VALUES ($1, $2, $3, 'specific_users')
       RETURNING id`,
      [documentType, version, order],
    );
    const people = order === 1
      ? [[APPROVER, true, null], [BACKUP, false, 1], [REVIEWER_ONLY, false, 2]]
      : [[SENDER, true, null]];
    for (const [userId, primary, rank] of people) {
      await client.query(
        `INSERT INTO docutracker_workflow_step_assignees
          (step_id, user_id, is_primary, backup_rank, allowed_actions)
         VALUES ($1, $2, $3, $4, ARRAY['approve','forward','return','reject']::text[])`,
        [step.rows[0].id, userId, primary, rank],
      );
    }
  }
}

async function seed(client) {
  await client.query(
    `INSERT INTO users (id, role, is_active, full_name) VALUES
      ($1, 'employee', true, 'Sender'),
      ($2, 'employee', true, 'Approver'),
      ($3, 'employee', true, 'Backup'),
      ($4, 'employee', true, 'Receiver Only'),
      ($5, 'employee', true, 'Reviewer Only'),
      ($6, 'admin', true, 'Admin')`,
    [SENDER, APPROVER, BACKUP, RECEIVER_ONLY, REVIEWER_ONLY, ADMIN],
  );
  await client.query('INSERT INTO departments (id, name) VALUES ($1, $2)', [DEPT, 'Records']);
  await client.query(
    `INSERT INTO docutracker_document_types (document_type, requires_release) VALUES
      ('custody_acceptance', false),
      ('custody_release', true)`,
  );
  await addVersion(client, 'custody_acceptance', 1, 1, false);
  await addVersion(client, 'custody_acceptance', 2, 2, false);
  await addVersion(client, 'custody_acceptance', 3, 1, true);
  await addVersion(client, 'custody_release', 1, 1, false);
  const docs = [
    [FINAL_DOC, 'DOC-TEST-000001', 'custody_acceptance', 1, APPROVER],
    [RELEASE_DOC, 'DOC-TEST-000002', 'custody_release', 1, APPROVER],
    [SIGNATURE_DOC, 'DOC-TEST-000003', 'custody_acceptance', 3, APPROVER],
    [MIDDLE_DOC, 'DOC-TEST-000004', 'custody_acceptance', 2, APPROVER],
    [RECEIVER_DOC, 'DOC-TEST-000005', 'custody_acceptance', 1, SENDER],
    [REVIEWER_DOC, 'DOC-TEST-000006', 'custody_acceptance', 1, REVIEWER_ONLY],
    [ADMIN_DOC, 'DOC-TEST-000007', 'custody_acceptance', 1, SENDER],
    [FAIL_APPROVAL_DOC, 'DOC-TEST-000008', 'custody_acceptance', 1, APPROVER],
    [FAIL_EVENT_DOC, 'DOC-TEST-000009', 'custody_acceptance', 1, APPROVER],
    [FAIL_NOTICE_DOC, 'DOC-TEST-000010', 'custody_acceptance', 1, APPROVER],
    [RACE_RECEIPT_DOC, 'DOC-TEST-000011', 'custody_acceptance', 1, APPROVER],
    [RACE_RECEIVERS_DOC, 'DOC-TEST-000012', 'custody_acceptance', 1, APPROVER],
    [RACE_MISSING_DOC, 'DOC-TEST-000013', 'custody_acceptance', 1, APPROVER],
    [RETRY_DOC, 'DOC-TEST-000015', 'custody_acceptance', 1, APPROVER],
  ];
  for (const [id, number, type, version, creator] of docs) {
    await client.query(
      `INSERT INTO docutracker_documents
        (id, document_number, title, document_type, status, created_by, current_holder_id,
         current_step, workflow_version)
       VALUES ($1, $2, 'Synthetic', $3, 'in_review', $4, $4, 1, $5)`,
      [id, number, type, creator, version],
    );
    await openHandoff(client, id, [APPROVER, BACKUP]);
    const record = await client.query(
      `INSERT INTO docutracker_routing_records (document_id, step_order, assignee_id, status)
       VALUES ($1, 1, $2, 'in_review') RETURNING id`,
      [id, APPROVER],
    );
    for (const userId of [APPROVER, BACKUP, REVIEWER_ONLY]) {
      await client.query(
        'INSERT INTO docutracker_routing_record_assignees (routing_record_id, user_id) VALUES ($1, $2)',
        [record.rows[0].id, userId],
      );
    }
  }
  await client.query(
    `INSERT INTO docutracker_physical_handoff_receivers (handoff_id, user_id)
     SELECT h.id, $2 FROM docutracker_physical_handoffs h WHERE h.document_id = $1`,
    [RECEIVER_DOC, RECEIVER_ONLY],
  );
  await client.query(
    `INSERT INTO docutracker_documents
      (id, document_number, title, document_type, status, created_by, current_holder_id,
       current_step, workflow_version)
     VALUES ($1, 'DOC-TEST-000014', 'Digital only', 'custody_acceptance', 'in_review', $2, $2, 1, 1)`,
    [DIGITAL_DOC, APPROVER],
  );
}

async function openHandoff(client, documentId, receivers) {
  const handoffId = await client.query(
    `INSERT INTO docutracker_physical_handoffs
      (document_id, sending_user_id, destination_department_id, last_confirmed_custodian_id,
       dispatched_at, status)
     VALUES ($1, $2, $3, $2, now(), 'awaiting_receipt')
     RETURNING id`,
    [documentId, SENDER, DEPT],
  );
  for (const userId of receivers) {
    await client.query(
      'INSERT INTO docutracker_physical_handoff_receivers (handoff_id, user_id) VALUES ($1, $2)',
      [handoffId.rows[0].id, userId],
    );
  }
  await client.query(
    'UPDATE docutracker_documents SET physical_receipt_gate_handoff_id = $2 WHERE id = $1',
    [documentId, handoffId.rows[0].id],
  );
  return handoffId.rows[0].id;
}

function approveBody(key, version = 1) {
  return {
    confirmedOriginalInHand: true,
    method: 'qr',
    idempotencyKey: key,
    alsoApprove: true,
    approvalAcknowledged: true,
    workflowVersion: version,
  };
}

async function handoffId(client, documentId) {
  const row = await client.query(
    'SELECT id FROM docutracker_physical_handoffs WHERE document_id = $1',
    [documentId],
  );
  return row.rows[0].id;
}

async function snapshot(client, documentId) {
  const doc = await client.query(
    `SELECT status, physical_receipt_gate_handoff_id AS gate,
            last_confirmed_physical_custodian_id AS custodian,
            release_required
     FROM docutracker_documents WHERE id = $1`,
    [documentId],
  );
  const events = await client.query(
    `SELECT count(*)::int AS n FROM docutracker_custody_events
     WHERE document_id = $1 AND event_type = 'receipt_confirmed'`,
    [documentId],
  );
  const history = await client.query(
    `SELECT count(*)::int AS n FROM docutracker_document_history
     WHERE document_id = $1 AND action = 'approved'`,
    [documentId],
  );
  const handoff = await client.query(
    'SELECT status, received_by FROM docutracker_physical_handoffs WHERE document_id = $1',
    [documentId],
  );
  return {
    ...doc.rows[0],
    events: events.rows[0].n,
    approvals: history.rows[0].n,
    handoff: handoff.rows[0],
  };
}

test('physical receipt and approval run atomically on disposable PostgreSQL', { timeout: 180000 }, async () => {
  const created = await createDisposable();
  const pool = new Pool({
    connectionString: created.connectionString,
    max: 6,
    statement_timeout: 15000,
  });
  const admin = new Client({ connectionString: created.connectionString });
  try {
    await admin.connect();
    const identity = await admin.query('SELECT current_database() AS name');
    assert.equal(identity.rows[0].name, created.name);
    assert.match(identity.rows[0].name, DATABASE_NAME);
    assert.notEqual(identity.rows[0].name, 'hrms_plaridel');
    await applySchema(admin);
    await seed(admin);
    await prepareDisposableSigning(admin);
    const approver = { id: APPROVER, role: 'employee' };

    const finalHandoff = await handoffId(admin, FINAL_DOC);
    const approved = await custody.confirmPhysicalReceipt(
      pool, approver, FINAL_DOC, finalHandoff, approveBody('final-approve'),
    );
    assert.equal(approved.also_approved, true);
    assert.equal(approved.document_status, 'approved');
    assert.equal(approved.release_required, false);
    const finalState = await snapshot(admin, FINAL_DOC);
    assert.equal(finalState.status, 'approved');
    assert.equal(finalState.gate, null);
    assert.equal(finalState.custodian, APPROVER);
    assert.equal(finalState.events, 1);
    assert.equal(finalState.approvals, 1);
    assert.equal(finalState.handoff.status, 'received');
    assert.equal(finalState.handoff.received_by, APPROVER);

    const releaseHandoff = await handoffId(admin, RELEASE_DOC);
    const released = await custody.confirmPhysicalReceipt(
      pool, approver, RELEASE_DOC, releaseHandoff, approveBody('release-approve'),
    );
    assert.equal(released.also_approved, true);
    assert.equal(released.document_status, 'approved');
    assert.equal(released.release_required, true);
    const releaseState = await snapshot(admin, RELEASE_DOC);
    assert.equal(releaseState.release_required, true);
    assert.equal(releaseState.status, 'approved');
    assert.equal(releaseState.events, 1);
    assert.equal(releaseState.approvals, 1);

    await assert.rejects(
      async () => custody.confirmPhysicalReceipt(
        pool, approver, SIGNATURE_DOC, await handoffId(admin, SIGNATURE_DOC), approveBody('signature', 3),
      ),
      (error) => error.status === 409 && /signature/i.test(error.message),
    );
    const unsigned = await snapshot(admin, SIGNATURE_DOC);
    assert.equal(unsigned.status, 'in_review');
    assert.equal(unsigned.events, 0);
    assert.equal(unsigned.approvals, 0);
    assert.ok(unsigned.gate);

    await assert.rejects(
      async () => custody.confirmPhysicalReceipt(
        pool,
        { id: RECEIVER_ONLY, role: 'employee' },
        RECEIVER_DOC,
        await handoffId(admin, RECEIVER_DOC),
        approveBody('receiver-only'),
      ),
      (error) => error.status === 403,
    );
    assert.equal((await snapshot(admin, RECEIVER_DOC)).events, 0);

    await assert.rejects(
      async () => custody.confirmPhysicalReceipt(
        pool,
        { id: REVIEWER_ONLY, role: 'employee' },
        REVIEWER_DOC,
        await handoffId(admin, REVIEWER_DOC),
        approveBody('reviewer-only'),
      ),
      (error) => error.status === 403,
    );
    assert.equal((await snapshot(admin, REVIEWER_DOC)).events, 0);

    await assert.rejects(
      async () => custody.confirmPhysicalReceipt(
        pool,
        { id: ADMIN, role: 'admin' },
        ADMIN_DOC,
        await handoffId(admin, ADMIN_DOC),
        approveBody('admin-bypass'),
      ),
      (error) => error.status === 403,
    );
    assert.equal((await snapshot(admin, ADMIN_DOC)).status, 'in_review');

    await assert.rejects(
      async () => custody.confirmPhysicalReceipt(
        pool, approver, MIDDLE_DOC, await handoffId(admin, MIDDLE_DOC), approveBody('middle', 2),
      ),
      (error) => error.status === 409 && /not the final/i.test(error.message),
    );
    const middle = await snapshot(admin, MIDDLE_DOC);
    assert.equal(middle.status, 'in_review');
    assert.equal(middle.events, 0);
    assert.ok(middle.gate);

    await assert.rejects(
      async () => custody.confirmPhysicalReceipt(
        pool, approver, FAIL_APPROVAL_DOC, await handoffId(admin, FAIL_APPROVAL_DOC), approveBody('fail-approval'),
      ),
      /approval failed/,
    );
    const failedApproval = await snapshot(admin, FAIL_APPROVAL_DOC);
    assert.equal(failedApproval.status, 'in_review');
    assert.equal(failedApproval.events, 0);
    assert.equal(failedApproval.approvals, 0);
    assert.ok(failedApproval.gate);
    assert.equal(failedApproval.handoff.status, 'awaiting_receipt');

    await assert.rejects(
      async () => custody.confirmPhysicalReceipt(
        pool, approver, FAIL_EVENT_DOC, await handoffId(admin, FAIL_EVENT_DOC), approveBody('fail-event'),
      ),
      /custody event failed/,
    );
    const failedEvent = await snapshot(admin, FAIL_EVENT_DOC);
    assert.equal(failedEvent.status, 'in_review');
    assert.equal(failedEvent.approvals, 0);
    assert.equal(failedEvent.events, 0);
    assert.ok(failedEvent.gate);

    await assert.rejects(
      async () => custody.confirmPhysicalReceipt(
        pool, approver, FAIL_NOTICE_DOC, await handoffId(admin, FAIL_NOTICE_DOC), approveBody('fail-notice'),
      ),
      /notification failed/,
    );
    const failedNotice = await snapshot(admin, FAIL_NOTICE_DOC);
    assert.equal(failedNotice.status, 'in_review');
    assert.equal(failedNotice.events, 0);
    assert.equal(failedNotice.approvals, 0);
    assert.ok(failedNotice.gate);

    const retryHandoff = await handoffId(admin, RETRY_DOC);
    const first = await custody.confirmPhysicalReceipt(
      pool, approver, RETRY_DOC, retryHandoff, approveBody('same-key'),
    );
    const second = await custody.confirmPhysicalReceipt(
      pool, approver, RETRY_DOC, retryHandoff, approveBody('same-key'),
    );
    assert.equal(second.document_status, first.document_status);
    assert.equal(second.also_approved, true);
    const retryState = await snapshot(admin, RETRY_DOC);
    assert.equal(retryState.events, 1);
    assert.equal(retryState.approvals, 1);
    await assert.rejects(
      async () => custody.confirmPhysicalReceipt(
        pool,
        approver,
        RETRY_DOC,
        retryHandoff,
        { ...approveBody('same-key'), method: 'manual', reason: 'qr_missing' },
      ),
      (error) => error.status === 409,
    );
    assert.equal((await snapshot(admin, RETRY_DOC)).approvals, 1);

    const receiptRaceHandoff = await handoffId(admin, RACE_RECEIPT_DOC);
    await Promise.allSettled([
      custody.confirmPhysicalReceipt(pool, approver, RACE_RECEIPT_DOC, receiptRaceHandoff, {
        confirmedOriginalInHand: true,
        method: 'qr',
        idempotencyKey: 'race-receipt-only',
      }),
      custody.confirmPhysicalReceipt(
        pool, approver, RACE_RECEIPT_DOC, receiptRaceHandoff, approveBody('race-combined'),
      ),
    ]);
    const receiptRace = await snapshot(admin, RACE_RECEIPT_DOC);
    assert.equal(receiptRace.events, 1);
    assert.equal(receiptRace.handoff.status, 'received');
    assert.equal(receiptRace.gate, null);
    if (receiptRace.status === 'approved') {
      assert.equal(receiptRace.approvals, 1);
    } else {
      assert.equal(receiptRace.status, 'in_review');
      assert.equal(receiptRace.approvals, 0);
    }

    const receiverRaceHandoff = await handoffId(admin, RACE_RECEIVERS_DOC);
    const competing = await Promise.allSettled([
      custody.confirmPhysicalReceipt(
        pool, approver, RACE_RECEIVERS_DOC, receiverRaceHandoff, approveBody('race-approver'),
      ),
      custody.confirmPhysicalReceipt(
        pool, { id: BACKUP, role: 'employee' }, RACE_RECEIVERS_DOC, receiverRaceHandoff, approveBody('race-backup'),
      ),
    ]);
    assert.equal(competing.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(competing.filter((item) => item.status === 'rejected').length, 1);
    const receiverRace = await snapshot(admin, RACE_RECEIVERS_DOC);
    assert.equal(receiverRace.status, 'approved');
    assert.equal(receiverRace.events, 1);
    assert.equal(receiverRace.approvals, 1);
    assert.ok([APPROVER, BACKUP].includes(receiverRace.custodian));

    const missingHandoff = await handoffId(admin, RACE_MISSING_DOC);
    await Promise.allSettled([
      custody.reportIncident(pool, approver, missingHandoff, {
        problem: 'original_missing',
        idempotencyKey: 'race-missing-report',
      }),
      custody.confirmPhysicalReceipt(
        pool, approver, RACE_MISSING_DOC, missingHandoff, approveBody('race-missing-approve'),
      ),
    ]);
    const missingRace = await snapshot(admin, RACE_MISSING_DOC);
    if (missingRace.status === 'approved') {
      assert.equal(missingRace.events, 1);
      assert.equal(missingRace.approvals, 1);
      assert.equal(missingRace.handoff.status, 'received');
    } else {
      assert.equal(missingRace.status, 'in_review');
      assert.equal(missingRace.events, 0);
      assert.equal(missingRace.approvals, 0);
      assert.equal(missingRace.handoff.status, 'missing');
      assert.ok(missingRace.gate);
    }

    const digital = await workflow.transitionDocument(
      pool, approver, DIGITAL_DOC, 'approve', { idempotency_key: 'digital-only-1' },
    );
    assert.equal(digital.status, 'approved');
    const digitalAgain = await workflow.transitionDocument(
      pool, approver, DIGITAL_DOC, 'approve', { idempotency_key: 'digital-only-1' },
    );
    assert.equal(digitalAgain.status, 'approved');
    const digitalState = await snapshot(admin, DIGITAL_DOC);
    assert.equal(digitalState.events, 0);
    assert.equal(digitalState.approvals, 1);
    assert.equal(digitalState.gate, null);
  } finally {
    await pool.end().catch(() => {});
    await admin.end().catch(() => {});
    await dropDisposable(created.name);
  }
});
