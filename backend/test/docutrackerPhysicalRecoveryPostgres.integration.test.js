'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client, Pool } = require('pg');
const custody = require('../src/services/docutrackerPhysicalCustodyService');

const DATABASE_URL = process.env.DOCUTRACKER_PHYSICAL_RECOVERY_TEST_DATABASE_URL;
const DATABASE_NAME = /^\/hrms_docutracker_recovery_[a-f0-9]{16}$/;
const DOC = '11111111-1111-4111-8111-111111111111';
const OTHER_DOC = '99999999-9999-4999-8999-999999999999';
const HANDOFF = '22222222-2222-4222-8222-222222222222';
const HANDOFF_B = '22222222-2222-4222-8222-222222222223';
const USER = '33333333-3333-4333-8333-333333333333';
const OTHER = '55555555-5555-4555-8555-555555555555';
const DEPT = '44444444-4444-4444-8444-444444444444';
const SCHEMA = 'dt_recovery_it';

function assertDisposableUrl() {
  const url = new URL(DATABASE_URL);
  assert.match(url.pathname, DATABASE_NAME);
  assert.notEqual(url.pathname, '/hrms_plaridel');
  return url;
}

async function applyMigrations(client) {
  await client.query(`CREATE SCHEMA ${SCHEMA}`);
  await client.query(`SET search_path TO ${SCHEMA}, public`);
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
      document_number TEXT,
      title TEXT,
      document_type TEXT,
      status TEXT,
      confidentiality_level TEXT,
      created_by UUID,
      current_holder_id UUID,
      originating_department_id UUID,
      source_module TEXT,
      current_step INTEGER,
      workflow_version INTEGER,
      release_required BOOLEAN NOT NULL DEFAULT false,
      file_path TEXT,
      deleted_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ DEFAULT now()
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
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  const dir = path.join(__dirname, '../scripts/migrations/docutracker');
  const legacyUser = 'c1111111-1111-4111-8111-111111111111';
  const legacyDoc = 'd1111111-1111-4111-8111-111111111111';
  const legacyHandoff = 'e1111111-1111-4111-8111-111111111111';
  for (const file of [
    'migrate-docutracker-physical-custody-v1.sql',
    'migrate-docutracker-physical-recovery-v1.sql',
  ]) {
    if (file.includes('physical-recovery')) {
      await client.query(
        `INSERT INTO users (id, role, is_active, full_name)
         VALUES ($1, 'employee', true, 'Legacy')`,
        [legacyUser],
      );
      await client.query(
        `INSERT INTO docutracker_documents (id, document_number, title, document_type, status, created_by)
         VALUES ($1, 'DOC-LEGACY', 'Legacy', 'memo', 'pending', $2)`,
        [legacyDoc, legacyUser],
      );
      await client.query(
        `INSERT INTO docutracker_notifications (document_id, user_id, type, event_key)
         VALUES ($1, $2, 'assigned', 'legacy-assigned')`,
        [legacyDoc, legacyUser],
      );
      await client.query(
        `INSERT INTO docutracker_physical_handoffs (id, document_id, sending_user_id, status)
         VALUES ($1, $2, $3, 'received')`,
        [legacyHandoff, legacyDoc, legacyUser],
      );
      await client.query(
        `INSERT INTO docutracker_custody_events (document_id, handoff_id, event_type, actor_id)
         VALUES ($1, $2, 'dispatched', $3)`,
        [legacyDoc, legacyHandoff, legacyUser],
      );
    }
    await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
  const preserved = await client.query(
    `SELECT n.type, h.status, h.replacement_document_id, e.event_type
     FROM docutracker_notifications n
     JOIN docutracker_physical_handoffs h ON h.document_id = n.document_id
     JOIN docutracker_custody_events e ON e.handoff_id = h.id
     WHERE n.event_key = 'legacy-assigned'`,
  );
  assert.equal(preserved.rowCount, 1);
  assert.equal(preserved.rows[0].type, 'assigned');
  assert.equal(preserved.rows[0].status, 'received');
  assert.equal(preserved.rows[0].replacement_document_id, null);
  assert.equal(preserved.rows[0].event_type, 'dispatched');
  const recoveryColumn = await client.query(
    `SELECT 1
     FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'docutracker_physical_handoffs'
       AND column_name = 'replacement_document_id'`,
  );
  assert.equal(recoveryColumn.rowCount, 1);
  const noticeCheck = await client.query(
    `SELECT pg_get_constraintdef(oid) AS definition
     FROM pg_constraint WHERE conname = 'docutracker_notifications_type_check'`,
  );
  assert.match(noticeCheck.rows[0].definition, /physical_missing/);
  assert.match(noticeCheck.rows[0].definition, /physical_receipt_overdue/);
  await client.query(`
    CREATE TABLE docutracker_permissions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      role_id TEXT,
      user_id UUID,
      document_type TEXT NOT NULL DEFAULT '*',
      action TEXT NOT NULL,
      granted BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT docutracker_permissions_action_check_prod_v1
        CHECK (action IN (
          'view', 'create', 'create_draft', 'submit', 'download', 'edit', 'delete',
          'forward', 'approve', 'reject', 'return', 'release'
        )) NOT VALID
    )
  `);
  await client.query(
    'ALTER TABLE docutracker_permissions VALIDATE CONSTRAINT docutracker_permissions_action_check_prod_v1',
  );
  await client.query(
    `INSERT INTO docutracker_permissions (role_id, document_type, action, granted)
     VALUES ('employee', '*', 'view', true)`,
  );
  await client.query(fs.readFileSync(
    path.join(dir, 'migrate-docutracker-physical-access-v1.sql'),
    'utf8',
  ));
  await client.query(fs.readFileSync(path.join(dir, 'migrate-docutracker-external-registration-v1.sql'), 'utf8'));
  const preservedPermission = await client.query(
    `SELECT action, granted FROM docutracker_permissions WHERE action = 'view'`,
  );
  assert.equal(preservedPermission.rows[0].granted, true);
  const invalid = await client.query(
    `SELECT c.conname
     FROM pg_constraint c
     JOIN pg_namespace n ON n.oid = c.connamespace
     WHERE n.nspname = current_schema() AND NOT c.convalidated`,
  );
  assert.equal(invalid.rowCount, 0);
  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_docutracker_notifications_event_key_unique
      ON docutracker_notifications (document_id, user_id, type, event_key)
      WHERE event_key IS NOT NULL
  `);
}

async function seed(client) {
  await client.query(
    `INSERT INTO users (id, role, is_active, full_name) VALUES
      ($1, 'employee', true, 'Receiver'),
      ($2, 'supervisor', true, 'Supervisor')`,
    [USER, OTHER],
  );
  await client.query('INSERT INTO departments (id, name) VALUES ($1, $2)', [DEPT, 'Records']);
  await client.query(
    'INSERT INTO assignments (employee_id, department_id) VALUES ($1, $2)',
    [OTHER, DEPT],
  );
  await client.query(
    `INSERT INTO docutracker_documents
      (id, document_number, title, document_type, status, created_by, originating_department_id)
     VALUES ($1, 'DOC-2026-000128', 'Recovery test', 'memo', 'in_review', $2, $3),
            ($4, 'DOC-2026-000129', 'Replacement', 'memo', 'pending', $2, $3)`,
    [DOC, USER, DEPT, OTHER_DOC],
  );
}

async function openHandoff(client, id, status = 'awaiting_receipt') {
  await client.query(
    `INSERT INTO docutracker_physical_handoffs
      (id, document_id, sending_user_id, sending_department_id, destination_department_id,
       last_confirmed_custodian_id, dispatched_at, expected_receipt_at, status)
     VALUES ($1, $2, $3, $4, $4, $3, now() - interval '2 hours', now() - interval '1 hour', $5)`,
    [id, DOC, OTHER, DEPT, status],
  );
  await client.query(
    'INSERT INTO docutracker_physical_handoff_receivers (handoff_id, user_id) VALUES ($1, $2)',
    [id, USER],
  );
  await client.query(
    'UPDATE docutracker_documents SET physical_receipt_gate_handoff_id = $2 WHERE id = $1',
    [DOC, id],
  );
}

test('physical recovery concurrency runs only on a disposable database', { skip: !DATABASE_URL }, async () => {
  const url = assertDisposableUrl();
  const admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  const identity = await admin.query('SELECT current_database() AS name');
  assert.match(identity.rows[0].name, /^hrms_docutracker_recovery_[a-f0-9]{16}$/);
  assert.notEqual(identity.rows[0].name, 'hrms_plaridel');
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  const pool = new Pool({
    connectionString: url.toString(),
    max: 4,
    options: `-c search_path=${SCHEMA},public`,
  });
  try {
    await applyMigrations(admin);
    await seed(admin);
    await admin.query(`UPDATE docutracker_documents SET status = 'approved' WHERE id = $1`, [OTHER_DOC]);
    const digitalOnly = await admin.query(
      'SELECT status, physical_receipt_gate_handoff_id FROM docutracker_documents WHERE id = $1',
      [OTHER_DOC],
    );
    assert.equal(digitalOnly.rows[0].status, 'approved');
    assert.equal(digitalOnly.rows[0].physical_receipt_gate_handoff_id, null);
    await openHandoff(admin, HANDOFF);

    const receiver = { id: USER, role: 'employee' };
    const supervisor = { id: OTHER, role: 'supervisor' };
    const receiptBody = {
      confirmedOriginalInHand: true,
      method: 'qr',
      idempotencyKey: 'receipt-race-key',
    };
    const [first, second] = await Promise.allSettled([
      custody.confirmPhysicalReceipt(pool, receiver, DOC, HANDOFF, receiptBody),
      custody.confirmPhysicalReceipt(pool, receiver, DOC, HANDOFF, {
        ...receiptBody,
        idempotencyKey: 'receipt-race-other',
      }),
    ]);
    const fulfilled = [first, second].filter((item) => item.status === 'fulfilled');
    const freshReceipts = fulfilled.filter((item) => item.value.already_received !== true);
    assert.equal(freshReceipts.length, 1);
    assert.ok(fulfilled.length <= 2);
    if (fulfilled.length === 2) {
      assert.equal(fulfilled.filter((item) => item.value.already_received === true).length, 1);
    }
    const gate = await admin.query(
      'SELECT physical_receipt_gate_handoff_id FROM docutracker_documents WHERE id = $1',
      [DOC],
    );
    assert.equal(gate.rows[0].physical_receipt_gate_handoff_id, null);
    const events = await admin.query(
      `SELECT count(*)::int AS count FROM docutracker_custody_events
       WHERE handoff_id = $1 AND event_type = 'receipt_confirmed'`,
      [HANDOFF],
    );
    assert.equal(events.rows[0].count, 1);

    await admin.query('DELETE FROM docutracker_custody_events');
    await admin.query('DELETE FROM docutracker_receive_requests');
    await admin.query('DELETE FROM docutracker_receiving_exceptions');
    await admin.query('DELETE FROM docutracker_physical_handoff_receivers');
    await admin.query('DELETE FROM docutracker_physical_handoffs');
    await openHandoff(admin, HANDOFF);
    const race = await Promise.allSettled([
      custody.confirmPhysicalReceipt(pool, receiver, DOC, HANDOFF, {
        confirmedOriginalInHand: true,
        method: 'manual',
        reason: 'qr_missing',
        idempotencyKey: 'receipt-against-missing',
      }),
      custody.reportIncident(pool, receiver, HANDOFF, {
        problem: 'original_missing',
        idempotencyKey: 'missing-against-receipt',
      }),
    ]);
    assert.equal(race.filter((item) => item.status === 'fulfilled').length, 1);
    const afterRace = await admin.query(
      `SELECT h.status, h.received_at, d.physical_receipt_gate_handoff_id
       FROM docutracker_physical_handoffs h
       JOIN docutracker_documents d ON d.id = h.document_id
       WHERE h.id = $1`,
      [HANDOFF],
    );
    const row = afterRace.rows[0];
    if (row.status === 'received') {
      assert.ok(row.received_at);
      assert.equal(row.physical_receipt_gate_handoff_id, null);
    } else {
      assert.equal(row.status, 'missing');
      assert.equal(row.received_at, null);
      assert.equal(row.physical_receipt_gate_handoff_id, HANDOFF);
    }

    await admin.query('DELETE FROM docutracker_custody_events');
    await admin.query('DELETE FROM docutracker_receive_requests');
    await admin.query('DELETE FROM docutracker_receiving_exceptions');
    await admin.query('DELETE FROM docutracker_physical_handoff_receivers');
    await admin.query('DELETE FROM docutracker_physical_handoffs');
    await openHandoff(admin, HANDOFF);
    const cancelNote = await custody.reportIncident(pool, receiver, HANDOFF, {
      problem: 'not_received',
      details: 'The package did not arrive',
      idempotencyKey: 'note-before-cancel-race',
    });
    const cancelRace = await Promise.allSettled([
      custody.confirmPhysicalReceipt(pool, receiver, DOC, HANDOFF, {
        confirmedOriginalInHand: true,
        method: 'qr',
        idempotencyKey: 'receipt-against-cancel',
      }),
      custody.resolveIncident(pool, supervisor, cancelNote.exception.id, {
        action: 'cancel_transfer',
        reason: 'Stop this transfer',
        idempotencyKey: 'cancel-against-receipt',
      }),
    ]);
    assert.equal(cancelRace.filter((item) => item.status === 'fulfilled').length, 1);
    const afterCancel = await admin.query(
      `SELECT h.status, h.received_at, d.physical_receipt_gate_handoff_id
       FROM docutracker_physical_handoffs h
       JOIN docutracker_documents d ON d.id = h.document_id
       WHERE h.id = $1`,
      [HANDOFF],
    );
    if (afterCancel.rows[0].status === 'received') {
      assert.equal(afterCancel.rows[0].physical_receipt_gate_handoff_id, null);
    } else {
      assert.equal(afterCancel.rows[0].status, 'cancelled');
      assert.equal(afterCancel.rows[0].received_at, null);
      assert.equal(afterCancel.rows[0].physical_receipt_gate_handoff_id, HANDOFF);
    }

    await admin.query('DELETE FROM docutracker_custody_events');
    await admin.query('DELETE FROM docutracker_receive_requests');
    await admin.query('DELETE FROM docutracker_receiving_exceptions');
    await admin.query('DELETE FROM docutracker_physical_handoff_receivers');
    await admin.query('DELETE FROM docutracker_physical_handoffs');
    await openHandoff(admin, HANDOFF);
    const exception = await custody.reportIncident(pool, receiver, HANDOFF, {
      problem: 'original_missing',
      idempotencyKey: 'missing-for-recovery',
    });
    const recovery = await Promise.allSettled([
      custody.resolveIncident(pool, supervisor, exception.exception.id, {
        action: 'continue_search',
        reason: 'First decision',
        idempotencyKey: 'recovery-one',
      }),
      custody.resolveIncident(pool, supervisor, exception.exception.id, {
        action: 'cancel_transfer',
        reason: 'Second decision',
        idempotencyKey: 'recovery-two',
      }),
    ]);
    assert.equal(recovery.filter((item) => item.status === 'fulfilled').length >= 1, true);
    const decisions = await admin.query(
      `SELECT event_type FROM docutracker_custody_events
       WHERE handoff_id = $1 AND event_type IN ('recovery_decided', 'handoff_cancelled')
       ORDER BY created_at`,
      [HANDOFF],
    );
    assert.ok(decisions.rowCount >= 1);
    const stillGated = await admin.query(
      'SELECT physical_receipt_gate_handoff_id, status FROM docutracker_documents WHERE id = $1',
      [DOC],
    );
    assert.equal(stillGated.rows[0].physical_receipt_gate_handoff_id, HANDOFF);
    assert.equal(stillGated.rows[0].status, 'in_review');

    await admin.query('DELETE FROM docutracker_custody_events');
    await admin.query('DELETE FROM docutracker_receive_requests');
    await admin.query('DELETE FROM docutracker_receiving_exceptions');
    await admin.query('DELETE FROM docutracker_physical_handoff_receivers');
    await admin.query('DELETE FROM docutracker_physical_handoffs');
    await openHandoff(admin, HANDOFF, 'missing');
    await admin.query(
      `INSERT INTO docutracker_document_qr_tokens (handoff_id, token_hash, created_by)
       VALUES ($1, 'old-token-hash', $2)`,
      [HANDOFF, OTHER],
    );
    await admin.query(
      `INSERT INTO docutracker_receiving_exceptions (id, handoff_id, reported_by, problem)
       VALUES ($1, $2, $3, 'original_missing')`,
      ['66666666-6666-4666-8666-666666666666', HANDOFF, USER],
    );
    const redispatches = await Promise.allSettled([
      custody.resolveIncident(pool, supervisor, '66666666-6666-4666-8666-666666666666', {
        action: 'redispatch',
        reason: 'Send again',
        receiverIds: [USER],
        idempotencyKey: 'redispatch-a',
      }),
      custody.resolveIncident(pool, supervisor, '66666666-6666-4666-8666-666666666666', {
        action: 'redispatch',
        reason: 'Send again',
        receiverIds: [USER],
        idempotencyKey: 'redispatch-b',
      }),
    ]);
    assert.equal(redispatches.filter((item) => item.status === 'fulfilled').length, 1);
    const openCount = await admin.query(
      `SELECT count(*)::int AS count FROM docutracker_physical_handoffs
       WHERE document_id = $1 AND status = 'awaiting_receipt'`,
      [DOC],
    );
    assert.equal(openCount.rows[0].count, 1);
    const revoked = await admin.query(
      `SELECT count(*) FILTER (WHERE revoked_at IS NULL)::int AS live,
              count(*) FILTER (WHERE revoked_at IS NOT NULL)::int AS revoked
       FROM docutracker_document_qr_tokens WHERE handoff_id = $1`,
      [HANDOFF],
    );
    assert.equal(revoked.rows[0].live, 0);
    assert.equal(revoked.rows[0].revoked, 1);

    await admin.query(
      `INSERT INTO docutracker_physical_handoffs
        (id, document_id, sending_user_id, destination_department_id, status)
       VALUES ($1, $2, $3, $4, 'missing')`,
      [HANDOFF_B, OTHER_DOC, OTHER, DEPT],
    );
    await admin.query(
      'UPDATE docutracker_documents SET physical_receipt_gate_handoff_id = $2 WHERE id = $1',
      [OTHER_DOC, HANDOFF_B],
    );
    await admin.query(
      `INSERT INTO docutracker_receiving_exceptions (handoff_id, reported_by, problem)
       VALUES ($1, $2, 'original_missing')`,
      [HANDOFF_B, OTHER],
    );
    const currentGate = await admin.query(
      'SELECT physical_receipt_gate_handoff_id FROM docutracker_documents WHERE id = $1',
      [DOC],
    );
    await admin.query(
      `INSERT INTO docutracker_receiving_exceptions (handoff_id, reported_by, problem)
       SELECT id, $2, 'original_missing' FROM docutracker_physical_handoffs
       WHERE id = $1 AND NOT EXISTS (
         SELECT 1 FROM docutracker_receiving_exceptions WHERE handoff_id = $1
       )`,
      [currentGate.rows[0].physical_receipt_gate_handoff_id, USER],
    );
    const leftException = await admin.query(
      'SELECT id FROM docutracker_receiving_exceptions WHERE handoff_id = $1 ORDER BY created_at DESC LIMIT 1',
      [currentGate.rows[0].physical_receipt_gate_handoff_id],
    );
    const rightException = await admin.query(
      'SELECT id FROM docutracker_receiving_exceptions WHERE handoff_id = $1 ORDER BY created_at DESC LIMIT 1',
      [HANDOFF_B],
    );
    await admin.query('UPDATE docutracker_documents SET created_by = $1', [OTHER]);
    await Promise.allSettled([
      custody.resolveIncident(pool, supervisor, leftException.rows[0].id, {
        action: 'link_replacement',
        reason: 'Link the other document',
        replacementDocumentId: OTHER_DOC,
        idempotencyKey: 'link-left',
      }),
      custody.resolveIncident(pool, supervisor, rightException.rows[0].id, {
        action: 'link_replacement',
        reason: 'Link back to the original',
        replacementDocumentId: DOC,
        idempotencyKey: 'link-right',
      }),
    ]);
    const cycle = await admin.query(
      `WITH RECURSIVE chain AS (
         SELECT document_id, replacement_document_id, ARRAY[document_id] AS seen
         FROM docutracker_physical_handoffs
         WHERE replacement_document_id IS NOT NULL
         UNION ALL
         SELECT h.document_id, h.replacement_document_id, c.seen || h.document_id
         FROM docutracker_physical_handoffs h
         JOIN chain c ON h.document_id = c.replacement_document_id
         WHERE h.replacement_document_id IS NOT NULL
           AND NOT h.document_id = ANY(c.seen)
       )
       SELECT 1 FROM chain WHERE replacement_document_id = ANY(seen) LIMIT 1`,
    );
    assert.equal(cycle.rowCount, 0);

    const before = await admin.query('SELECT status FROM docutracker_physical_handoffs WHERE id = $1', [HANDOFF_B]);
    const failed = await admin.query('BEGIN');
    assert.ok(failed);
    try {
      await admin.query(
        `UPDATE docutracker_physical_handoffs SET status = 'cancelled' WHERE id = $1`,
        [HANDOFF_B],
      );
      await admin.query(
        `INSERT INTO docutracker_custody_events
          (document_id, handoff_id, event_type, actor_id)
         VALUES ($1, $2, 'not_a_real_event', $3)`,
        [OTHER_DOC, HANDOFF_B, OTHER],
      );
      assert.fail('invalid custody event must be rejected');
    } catch (error) {
      assert.match(error.message, /docutracker_custody_events_type_check_v1|current transaction is aborted/);
      await admin.query('ROLLBACK');
    }
    const rolled = await admin.query('SELECT status FROM docutracker_physical_handoffs WHERE id = $1', [HANDOFF_B]);
    assert.equal(rolled.rows[0].status, before.rows[0].status);

    try {
      await admin.query('BEGIN');
      await admin.query(
        `INSERT INTO docutracker_notifications (document_id, user_id, type, event_key)
         VALUES ($1, $2, 'not_a_real_notice', 'bad-notice')`,
        [DOC, USER],
      );
      assert.fail('invalid notification type must be rejected');
    } catch (error) {
      assert.match(error.message, /docutracker_notifications_type_check/);
      await admin.query('ROLLBACK');
    }

    await admin.query(
      `INSERT INTO docutracker_notifications (document_id, user_id, type, title, body, event_key)
       VALUES ($1, $2, 'physical_receipt_overdue', 'Overdue', 'Still waiting', 'physical_receipt_overdue:test')`,
      [DOC, USER],
    );
    await admin.query(
      `INSERT INTO docutracker_notifications (document_id, user_id, type, title, body, event_key)
       VALUES ($1, $2, 'physical_receipt_overdue', 'Overdue', 'Still waiting', 'physical_receipt_overdue:test')
       ON CONFLICT (document_id, user_id, type, event_key) WHERE event_key IS NOT NULL DO NOTHING`,
      [DOC, USER],
    );
    const notices = await admin.query(
      `SELECT count(*)::int AS count FROM docutracker_notifications
       WHERE event_key = 'physical_receipt_overdue:test'`,
    );
    assert.equal(notices.rows[0].count, 1);

    await admin.query('UPDATE docutracker_documents SET physical_receipt_gate_handoff_id = NULL WHERE id = $1', [DOC]);
    await admin.query('DELETE FROM docutracker_document_qr_tokens WHERE handoff_id IN (SELECT id FROM docutracker_physical_handoffs WHERE document_id = $1)', [DOC]);
    await admin.query('DELETE FROM docutracker_receiving_exceptions WHERE handoff_id IN (SELECT id FROM docutracker_physical_handoffs WHERE document_id = $1)', [DOC]);
    await admin.query('DELETE FROM docutracker_physical_handoff_receivers WHERE handoff_id IN (SELECT id FROM docutracker_physical_handoffs WHERE document_id = $1)', [DOC]);
    await admin.query('DELETE FROM docutracker_physical_handoffs WHERE document_id = $1', [DOC]);
    await openHandoff(admin, HANDOFF);
    await admin.query(
      `INSERT INTO docutracker_document_qr_tokens (handoff_id, token_hash, created_by)
       VALUES ($1, 'cancelled-token', $2)`,
      [HANDOFF, OTHER],
    );
    const missingForCancel = await custody.reportIncident(pool, receiver, HANDOFF, {
      problem: 'original_missing',
      idempotencyKey: 'missing-before-cancel-recovery',
    });
    await custody.resolveIncident(pool, supervisor, missingForCancel.exception.id, {
      action: 'cancel_transfer',
      reason: 'Stop the lost transfer',
      idempotencyKey: 'cancel-before-redispatch',
    });
    const recovered = await custody.resolveIncident(pool, supervisor, missingForCancel.exception.id, {
      action: 'redispatch',
      reason: 'Original found after cancellation',
      receiverIds: [USER],
      identityVerified: true,
      condition: 'all pages present',
      idempotencyKey: 'redispatch-after-cancel',
    });
    const preserved = await admin.query('SELECT status, received_at FROM docutracker_physical_handoffs WHERE id = $1', [HANDOFF]);
    assert.equal(preserved.rows[0].status, 'cancelled');
    assert.equal(preserved.rows[0].received_at, null);
    const movedGate = await admin.query('SELECT physical_receipt_gate_handoff_id, status FROM docutracker_documents WHERE id = $1', [DOC]);
    assert.equal(movedGate.rows[0].physical_receipt_gate_handoff_id, recovered.handoff_id);
    assert.equal(movedGate.rows[0].status, 'in_review');
    const oldToken = await admin.query('SELECT revoked_at FROM docutracker_document_qr_tokens WHERE handoff_id = $1', [HANDOFF]);
    assert.ok(oldToken.rows[0].revoked_at);

    await admin.query('UPDATE docutracker_documents SET physical_receipt_gate_handoff_id = NULL WHERE id = $1', [DOC]);
    await admin.query('DELETE FROM docutracker_document_qr_tokens WHERE handoff_id IN (SELECT id FROM docutracker_physical_handoffs WHERE document_id = $1)', [DOC]);
    await admin.query('DELETE FROM docutracker_custody_events WHERE document_id = $1', [DOC]);
    await admin.query('DELETE FROM docutracker_receive_requests WHERE handoff_id IN (SELECT id FROM docutracker_physical_handoffs WHERE document_id = $1)', [DOC]);
    await admin.query('DELETE FROM docutracker_receiving_exceptions WHERE handoff_id IN (SELECT id FROM docutracker_physical_handoffs WHERE document_id = $1)', [DOC]);
    await admin.query('DELETE FROM docutracker_physical_handoff_receivers WHERE handoff_id IN (SELECT id FROM docutracker_physical_handoffs WHERE document_id = $1)', [DOC]);
    await admin.query('DELETE FROM docutracker_physical_handoffs WHERE document_id = $1', [DOC]);
    await openHandoff(admin, HANDOFF);
    await admin.query('UPDATE docutracker_physical_handoffs SET last_confirmed_custodian_id = $2 WHERE id = $1', [HANDOFF, USER]);
    const returnIncident = await custody.reportIncident(pool, receiver, HANDOFF, {
      problem: 'original_missing',
      idempotencyKey: 'missing-before-return',
    });
    await assert.rejects(
      () => custody.resolveIncident(pool, supervisor, returnIncident.exception.id, {
        action: 'acknowledge_return',
        reason: 'Officer cannot acknowledge for someone else',
        idempotencyKey: 'ack-by-officer',
      }),
      (error) => error.status === 403,
    );
    await assert.rejects(
      () => custody.resolveIncident(pool, receiver, returnIncident.exception.id, {
        action: 'acknowledge_return',
        reason: 'No authorization yet',
        idempotencyKey: 'ack-too-early',
      }),
      (error) => error.status === 409,
    );
    const authorization = await custody.resolveIncident(pool, supervisor, returnIncident.exception.id, {
      action: 'return_to_custodian',
      reason: 'Authorize return to the custodian',
      possessionAcknowledged: true,
      idempotencyKey: 'authorize-return-pg',
    });
    assert.equal(authorization.possession_acknowledged, false);
    const replayedAuthorization = await custody.resolveIncident(pool, supervisor, returnIncident.exception.id, {
      action: 'return_to_custodian',
      reason: 'Authorize return to the custodian',
      possessionAcknowledged: true,
      idempotencyKey: 'authorize-return-pg',
    });
    assert.equal(replayedAuthorization.possession_acknowledged, false);
    const authorizations = await admin.query(
      `SELECT count(*)::int AS count
       FROM docutracker_custody_events
       WHERE handoff_id = $1 AND metadata->>'action' = 'return_to_custodian'`,
      [HANDOFF],
    );
    assert.equal(authorizations.rows[0].count, 1);
    await assert.rejects(
      () => custody.resolveIncident(pool, supervisor, returnIncident.exception.id, {
        action: 'cancel_transfer',
        reason: 'Different action for the same key',
        idempotencyKey: 'authorize-return-pg',
      }),
      (error) => error.status === 409,
    );
    const acknowledged = await custody.resolveIncident(pool, receiver, returnIncident.exception.id, {
      action: 'acknowledge_return',
      reason: 'I have the original',
      idempotencyKey: 'ack-by-custodian',
    });
    assert.equal(acknowledged.handoff_status, 'returned_to_sender');
    assert.equal(acknowledged.gate_cleared, false);
    const afterReturn = await admin.query(
      `SELECT h.status, d.physical_receipt_gate_handoff_id, d.last_confirmed_physical_custodian_id, d.status AS digital_status
       FROM docutracker_physical_handoffs h
       JOIN docutracker_documents d ON d.id = h.document_id
       WHERE h.id = $1`,
      [HANDOFF],
    );
    assert.equal(afterReturn.rows[0].status, 'returned_to_sender');
    assert.equal(afterReturn.rows[0].physical_receipt_gate_handoff_id, HANDOFF);
    assert.equal(afterReturn.rows[0].last_confirmed_physical_custodian_id, USER);
    assert.equal(afterReturn.rows[0].digital_status, 'in_review');
    const afterAck = await custody.resolveIncident(pool, supervisor, returnIncident.exception.id, {
      action: 'redispatch',
      reason: 'Custodian verified the original',
      receiverIds: [USER],
      identityVerified: true,
      condition: 'signature page intact',
      idempotencyKey: 'redispatch-after-return',
    });
    const stillReturned = await admin.query('SELECT status FROM docutracker_physical_handoffs WHERE id = $1', [HANDOFF]);
    assert.equal(stillReturned.rows[0].status, 'returned_to_sender');
    const returnGate = await admin.query('SELECT physical_receipt_gate_handoff_id FROM docutracker_documents WHERE id = $1', [DOC]);
    assert.equal(returnGate.rows[0].physical_receipt_gate_handoff_id, afterAck.handoff_id);

    const cycleA = 'a1111111-1111-4111-8111-111111111111';
    const cycleB = 'a2222222-2222-4222-8222-222222222222';
    const cycleC = 'a3333333-3333-4333-8333-333333333333';
    for (const [id, number] of [[cycleA, 'DOC-CYCLE-A'], [cycleB, 'DOC-CYCLE-B'], [cycleC, 'DOC-CYCLE-C']]) {
      await admin.query(
        `INSERT INTO docutracker_documents (id, document_number, title, document_type, status, created_by)
         VALUES ($1, $2, 'Cycle', 'memo', 'pending', $3)`,
        [id, number, OTHER],
      );
    }
    const cycleHandoff = {
      [cycleA]: 'b1111111-1111-4111-8111-111111111111',
      [cycleB]: 'b2222222-2222-4222-8222-222222222222',
      [cycleC]: 'b3333333-3333-4333-8333-333333333333',
    };
    for (const [documentId, handoffId] of Object.entries(cycleHandoff)) {
      await admin.query(
        `INSERT INTO docutracker_physical_handoffs
          (id, document_id, sending_user_id, destination_department_id, last_confirmed_custodian_id, status)
         VALUES ($1, $2, $3, $4, $3, 'missing')`,
        [handoffId, documentId, OTHER, DEPT],
      );
      await admin.query('UPDATE docutracker_documents SET physical_receipt_gate_handoff_id = $2 WHERE id = $1', [documentId, handoffId]);
      await admin.query(
        `INSERT INTO docutracker_receiving_exceptions (handoff_id, reported_by, problem)
         VALUES ($1, $2, 'original_missing')`,
        [handoffId, OTHER],
      );
    }
    const exceptionFor = async (handoffId) => (await admin.query(
      'SELECT id FROM docutracker_receiving_exceptions WHERE handoff_id = $1 ORDER BY created_at DESC LIMIT 1',
      [handoffId],
    )).rows[0].id;
    await custody.resolveIncident(pool, supervisor, await exceptionFor(cycleHandoff[cycleA]), {
      action: 'link_replacement',
      reason: 'Link A to B',
      replacementDocumentId: cycleB,
      idempotencyKey: 'cycle-a-b',
    });
    await custody.resolveIncident(pool, supervisor, await exceptionFor(cycleHandoff[cycleB]), {
      action: 'link_replacement',
      reason: 'Link B to C',
      replacementDocumentId: cycleC,
      idempotencyKey: 'cycle-b-c',
    });
    const cycleBackId = await exceptionFor(cycleHandoff[cycleC]);
    await assert.rejects(
      () => custody.resolveIncident(pool, supervisor, cycleBackId, {
        action: 'link_replacement',
        reason: 'Link C back to A',
        replacementDocumentId: cycleA,
        idempotencyKey: 'cycle-c-a',
      }),
      (error) => error.status === 409,
    );
    const longerCycle = await admin.query(
      `WITH RECURSIVE chain AS (
         SELECT document_id, replacement_document_id, ARRAY[document_id] AS seen
         FROM docutracker_physical_handoffs
         WHERE replacement_document_id IS NOT NULL
         UNION ALL
         SELECT h.document_id, h.replacement_document_id, c.seen || h.document_id
         FROM docutracker_physical_handoffs h
         JOIN chain c ON h.document_id = c.replacement_document_id
         WHERE h.replacement_document_id IS NOT NULL AND NOT h.document_id = ANY (c.seen)
       )
       SELECT 1 FROM chain WHERE replacement_document_id = ANY (seen) LIMIT 1`,
    );
    assert.equal(longerCycle.rowCount, 0);

    const raceDoc = '11111111-1111-4111-8111-111111111112';
    const raceHandoff = '22222222-2222-4222-8222-222222222224';
    const secondReceiver = '33333333-3333-4333-8333-333333333334';
    await admin.query(
      `INSERT INTO users (id, role, is_active, full_name)
       VALUES ($1, 'employee', true, 'Second receiver')`,
      [secondReceiver],
    );
    await admin.query(
      `INSERT INTO docutracker_documents
        (id, document_number, title, document_type, status, created_by, originating_department_id)
       VALUES ($1, 'DOC-2026-000130', 'Two receiver race', 'memo', 'in_review', $2, $3)`,
      [raceDoc, OTHER, DEPT],
    );
    await admin.query(
      `INSERT INTO docutracker_physical_handoffs
        (id, document_id, sending_user_id, sending_department_id, destination_department_id,
         last_confirmed_custodian_id, dispatched_at, expected_receipt_at, status)
       VALUES ($1, $2, $3, $4, $4, $3, now() - interval '2 hours', now() - interval '1 hour', 'awaiting_receipt')`,
      [raceHandoff, raceDoc, OTHER, DEPT],
    );
    await admin.query(
      `INSERT INTO docutracker_physical_handoff_receivers (handoff_id, user_id)
       VALUES ($1, $2), ($1, $3)`,
      [raceHandoff, USER, secondReceiver],
    );
    await admin.query(
      'UPDATE docutracker_documents SET physical_receipt_gate_handoff_id = $2 WHERE id = $1',
      [raceDoc, raceHandoff],
    );
    const receiverA = { id: USER, role: 'employee' };
    const receiverB = { id: secondReceiver, role: 'employee' };
    const receiverARequest = {
        confirmedOriginalInHand: true,
        method: 'qr',
        idempotencyKey: 'two-receiver-a',
    };
    const receiverBRequest = {
        confirmedOriginalInHand: true,
        method: 'manual',
        reason: 'qr_missing',
        idempotencyKey: 'two-receiver-b',
    };
    const competing = await Promise.allSettled([
      custody.confirmPhysicalReceipt(pool, receiverA, raceDoc, raceHandoff, receiverARequest),
      custody.confirmPhysicalReceipt(pool, receiverB, raceDoc, raceHandoff, receiverBRequest),
    ]);
    const won = competing.filter((item) => item.status === 'fulfilled');
    const lost = competing.filter((item) => item.status === 'rejected');
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.notEqual(won[0].value.already_received, true);
    assert.equal(lost[0].reason.status, 409);
    assert.equal(Object.hasOwn(won[0].value, 'received_by'), false);
    const storedWinner = await admin.query(
      'SELECT received_by FROM docutracker_physical_handoffs WHERE id = $1',
      [raceHandoff],
    );
    const winnerId = storedWinner.rows[0].received_by;
    const loserId = winnerId === USER ? secondReceiver : USER;
    const receiptEvents = await admin.query(
      `SELECT count(*)::int AS count FROM docutracker_custody_events
       WHERE handoff_id = $1 AND event_type = 'receipt_confirmed'`,
      [raceHandoff],
    );
    assert.equal(receiptEvents.rows[0].count, 1);
    const custodian = await admin.query(
      `SELECT h.received_by, h.status, d.last_confirmed_physical_custodian_id, d.physical_receipt_gate_handoff_id
       FROM docutracker_physical_handoffs h
       JOIN docutracker_documents d ON d.id = h.document_id
       WHERE h.id = $1`,
      [raceHandoff],
    );
    assert.equal(custodian.rows[0].status, 'received');
    assert.equal(custodian.rows[0].received_by, winnerId);
    assert.equal(custodian.rows[0].last_confirmed_physical_custodian_id, winnerId);
    assert.equal(custodian.rows[0].physical_receipt_gate_handoff_id, null);
    const receiptNotices = await admin.query(
      `SELECT count(*)::int AS count FROM docutracker_notifications
       WHERE document_id = $1 AND type = 'physical_receipt_confirmed'`,
      [raceDoc],
    );
    assert.equal(receiptNotices.rows[0].count, 1);
    await assert.rejects(
      () => custody.confirmPhysicalReceipt(pool, { id: loserId, role: 'employee' }, raceDoc, raceHandoff, {
        confirmedOriginalInHand: true,
        method: 'qr',
        idempotencyKey: 'two-receiver-loser-retry',
      }),
      (error) => error.status === 409,
    );
    const winnerRetry = await custody.confirmPhysicalReceipt(
      pool,
      { id: winnerId, role: 'employee' },
      raceDoc,
      raceHandoff,
      winnerId === USER ? receiverARequest : receiverBRequest,
    );
    assert.equal(winnerRetry.already_received, false);
    assert.equal(Object.hasOwn(winnerRetry, 'received_by'), false);
    assert.equal(winnerRetry.document_number, 'DOC-2026-000130');
    const afterRetry = await admin.query(
      `SELECT count(*)::int AS count FROM docutracker_custody_events
       WHERE handoff_id = $1 AND event_type = 'receipt_confirmed'`,
      [raceHandoff],
    );
    assert.equal(afterRetry.rows[0].count, 1);
    const stillOneNotice = await admin.query(
      `SELECT count(*)::int AS count FROM docutracker_notifications
       WHERE document_id = $1 AND type = 'physical_receipt_confirmed'`,
      [raceDoc],
    );
    assert.equal(stillOneNotice.rows[0].count, 1);
    const unchanged = await admin.query(
      'SELECT received_by FROM docutracker_physical_handoffs WHERE id = $1',
      [raceHandoff],
    );
    assert.equal(unchanged.rows[0].received_by, winnerId);

    await assert.rejects(
      () => admin.query(
        `INSERT INTO docutracker_physical_handoffs
          (document_id, sending_user_id, destination_department_id, status)
         VALUES ($1, $2, $3, 'awaiting_receipt')`,
        [DOC, OTHER, DEPT],
      ),
      (error) => error.code === '23505',
    );

    const digital = await admin.query(
      `SELECT status, physical_receipt_gate_handoff_id,
              (SELECT count(*) FROM docutracker_physical_handoffs h WHERE h.document_id = d.id AND h.status = 'received') AS receipts
       FROM docutracker_documents d WHERE id = $1`,
      [DOC],
    );
    assert.equal(digital.rows[0].status, 'in_review');
    assert.equal(Number(digital.rows[0].receipts), 0);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin.end();
  }
});
