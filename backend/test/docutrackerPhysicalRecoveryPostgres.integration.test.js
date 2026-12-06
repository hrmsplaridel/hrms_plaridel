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
  for (const file of [
    'migrate-docutracker-physical-custody-v1.sql',
    'migrate-docutracker-physical-recovery-v1.sql',
  ]) {
    await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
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
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  const identity = await admin.query('SELECT current_database() AS name');
  assert.match(identity.rows[0].name, /^hrms_docutracker_recovery_[a-f0-9]{16}$/);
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
    assert.equal(fulfilled.length, 1);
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
