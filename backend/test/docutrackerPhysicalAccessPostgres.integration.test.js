'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Client, Pool } = require('pg');
const custody = require('../src/services/docutrackerPhysicalCustodyService');
const { savePermissionChanges, previewEffectiveAccess, PermissionAdminError } = require('../src/services/docutrackerPermissionAdminService');

const DATABASE_URL = process.env.DOCUTRACKER_PHYSICAL_RECOVERY_TEST_DATABASE_URL;
const DATABASE_NAME = /^\/hrms_docutracker_recovery_[a-f0-9]{16}$/;
const SCHEMA = 'dt_access_it';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const EMP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const EMP2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const HR = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const OUT = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const DEPT = '11111111-1111-4111-8111-111111111101';
const OTHER_DEPT = '11111111-1111-4111-8111-111111111102';
const DOC = '22222222-2222-4222-8222-222222222201';
const HANDOFF = '33333333-3333-4333-8333-333333333301';

function assertDisposableUrl() {
  const url = new URL(DATABASE_URL);
  assert.match(url.pathname, DATABASE_NAME);
  assert.notEqual(url.pathname, '/hrms_plaridel');
  return url;
}

async function applySchema(client) {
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
    );
    CREATE TABLE docutracker_governance_audit (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      actor_id UUID,
      event_type TEXT,
      entity_type TEXT,
      entity_id UUID,
      document_type TEXT,
      workflow_version INTEGER,
      target_user_id UUID,
      target_role_id TEXT,
      before_state JSONB,
      after_state JSONB,
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await client.query(
    'ALTER TABLE docutracker_permissions VALIDATE CONSTRAINT docutracker_permissions_action_check_prod_v1',
  );
  const dir = path.join(__dirname, '../scripts/migrations/docutracker');
  const legacyUser = 'c1111111-1111-4111-8111-111111111111';
  const legacyDoc = 'd1111111-1111-4111-8111-111111111111';
  const legacyHandoff = 'e1111111-1111-4111-8111-111111111111';
  await client.query(
    `INSERT INTO users (id, role, is_active, full_name) VALUES ($1, 'employee', true, 'Legacy')`,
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
  await client.query(fs.readFileSync(path.join(dir, 'migrate-docutracker-physical-custody-v1.sql'), 'utf8'));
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
  await client.query(fs.readFileSync(path.join(dir, 'migrate-docutracker-physical-recovery-v1.sql'), 'utf8'));
  await client.query(
    `INSERT INTO docutracker_permissions (role_id, document_type, action, granted)
     VALUES ('employee', '*', 'view', true), ('employee', 'memo', 'approve', false)`,
  );
  const before = await client.query(
    `SELECT action, granted FROM docutracker_permissions ORDER BY action`,
  );
  await client.query(fs.readFileSync(path.join(dir, 'migrate-docutracker-physical-access-v1.sql'), 'utf8'));
  await client.query(fs.readFileSync(path.join(dir, 'migrate-docutracker-external-registration-v1.sql'), 'utf8'));
  const after = await client.query(
    `SELECT action, granted FROM docutracker_permissions ORDER BY action`,
  );
  assert.deepEqual(after.rows, before.rows);
  const definition = await client.query(
    `SELECT pg_get_constraintdef(oid) AS definition
     FROM pg_constraint WHERE conname = 'docutracker_permissions_action_check_prod_v1'`,
  );
  for (const action of [
    'view', 'approve', 'release',
    'receive_physical', 'report_physical_incident', 'resolve_physical_incident',
    'redispatch_physical', 'reissue_physical_qr', 'view_department_custody',
  ]) {
    assert.match(definition.rows[0].definition, new RegExp(`'${action}'`));
  }
  await assert.rejects(
    () => client.query(
      `INSERT INTO docutracker_permissions (role_id, document_type, action, granted)
       VALUES ('employee', '*', 'not_a_custody_action', true)`,
    ),
    (error) => error.code === '23514',
  );
  await client.query(`
    CREATE UNIQUE INDEX idx_docutracker_permissions_user_unique
      ON docutracker_permissions (user_id, document_type, action) WHERE user_id IS NOT NULL;
    CREATE UNIQUE INDEX idx_docutracker_permissions_role_unique
      ON docutracker_permissions (role_id, document_type, action) WHERE role_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_docutracker_notifications_event_key_unique
      ON docutracker_notifications (document_id, user_id, type, event_key)
      WHERE event_key IS NOT NULL
  `);
  const legacy = await client.query(
    `SELECT h.status, e.event_type FROM docutracker_physical_handoffs h
     JOIN docutracker_custody_events e ON e.handoff_id = h.id
     WHERE h.id = $1`,
    [legacyHandoff],
  );
  assert.equal(legacy.rows[0].status, 'received');
  assert.equal(legacy.rows[0].event_type, 'dispatched');
}

async function grant(client, { userId = null, roleId = null, action, granted, documentType = 'memo' }) {
  if (userId) {
    await client.query(
      `INSERT INTO docutracker_permissions (user_id, role_id, document_type, action, granted)
       VALUES ($1::uuid, NULL, $2, $3, $4)
       ON CONFLICT (user_id, document_type, action) WHERE user_id IS NOT NULL
       DO UPDATE SET granted = EXCLUDED.granted, updated_at = now()`,
      [userId, documentType, action, granted],
    );
    return;
  }
  await client.query(
    `INSERT INTO docutracker_permissions (user_id, role_id, document_type, action, granted)
     VALUES (NULL, $1, $2, $3, $4)
     ON CONFLICT (role_id, document_type, action) WHERE role_id IS NOT NULL
     DO UPDATE SET granted = EXCLUDED.granted, updated_at = now()`,
    [roleId, documentType, action, granted],
  );
}

test('physical custody authorization runs on disposable PostgreSQL', { skip: !DATABASE_URL }, async () => {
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
    await applySchema(admin);
    await admin.query(
      `INSERT INTO users (id, role, is_active, full_name) VALUES
        ($1, 'admin', true, 'Synthetic Admin'),
        ($2, 'employee', true, 'Synthetic Receiver'),
        ($3, 'employee', true, 'Synthetic Officer'),
        ($4, 'hr', true, 'Synthetic HR'),
        ($5, 'employee', true, 'Synthetic Outsider')`,
      [ADMIN, EMP, EMP2, HR, OUT],
    );
    await admin.query(
      'INSERT INTO departments (id, name) VALUES ($1, $2), ($3, $4)',
      [DEPT, 'Synthetic Accounting', OTHER_DEPT, 'Synthetic Engineering'],
    );
    await admin.query(
      'INSERT INTO assignments (employee_id, department_id) VALUES ($1, $2), ($3, $4)',
      [EMP, DEPT, EMP2, DEPT],
    );
    await admin.query(
      `INSERT INTO docutracker_documents
        (id, document_number, title, document_type, status, confidentiality_level, created_by, originating_department_id)
       VALUES ($1, 'DOC-SYNTH-000001', 'Restricted original', 'memo', 'in_review', 'restricted', $2, $3)`,
      [DOC, OUT, DEPT],
    );
    await admin.query(
      `INSERT INTO docutracker_physical_handoffs
        (id, document_id, sending_user_id, sending_department_id, destination_department_id,
         last_confirmed_custodian_id, dispatched_at, expected_receipt_at, status)
       VALUES ($1, $2, $3, $4, $4, $3, now(), now() + interval '1 day', 'awaiting_receipt')`,
      [HANDOFF, DOC, OUT, DEPT],
    );
    await admin.query(
      'INSERT INTO docutracker_physical_handoff_receivers (handoff_id, user_id) VALUES ($1, $2)',
      [HANDOFF, EMP],
    );
    await admin.query(
      'UPDATE docutracker_documents SET physical_receipt_gate_handoff_id = $2 WHERE id = $1',
      [DOC, HANDOFF],
    );
    const receiver = { id: EMP, role: 'employee' };
    const outsider = { id: OUT, role: 'employee' };
    const adminUser = { id: ADMIN, role: 'admin' };
    const handoff = {
      id: HANDOFF,
      document_type: 'memo',
      sending_department_id: DEPT,
      destination_department_id: DEPT,
      sending_user_id: OUT,
    };

    await grant(admin, { roleId: 'employee', action: 'receive_physical', granted: true, documentType: '*' });
    await grant(admin, { userId: EMP, action: 'receive_physical', granted: false, documentType: 'memo' });
    assert.equal(await custody.userMayReceive(pool, receiver, handoff), false);
    await admin.query(
      `DELETE FROM docutracker_permissions
       WHERE user_id = $1 AND action = 'receive_physical'`,
      [EMP],
    );
    assert.equal(await custody.userMayReceive(pool, receiver, handoff), true);
    await grant(admin, { roleId: 'employee', action: 'receive_physical', granted: false, documentType: '*' });
    await grant(admin, { userId: EMP, action: 'receive_physical', granted: true, documentType: 'memo' });
    assert.equal(await custody.userMayReceive(pool, receiver, handoff), true);
    await admin.query(
      `DELETE FROM docutracker_permissions WHERE action = 'receive_physical'`,
    );

    const eventsBefore = await admin.query('SELECT count(*)::int AS count FROM docutracker_custody_events');
    const noticesBefore = await admin.query('SELECT count(*)::int AS count FROM docutracker_notifications');
    await grant(admin, { userId: EMP, action: 'receive_physical', granted: false });
    await assert.rejects(
      () => custody.confirmPhysicalReceipt(pool, receiver, DOC, HANDOFF, {
        confirmedOriginalInHand: true,
        method: 'qr',
        idempotencyKey: 'denied-receipt-key',
      }),
      (error) => error.status === 403,
    );
    const eventsAfter = await admin.query('SELECT count(*)::int AS count FROM docutracker_custody_events');
    const noticesAfter = await admin.query('SELECT count(*)::int AS count FROM docutracker_notifications');
    assert.equal(eventsAfter.rows[0].count, eventsBefore.rows[0].count);
    assert.equal(noticesAfter.rows[0].count, noticesBefore.rows[0].count);
    await admin.query(`DELETE FROM docutracker_permissions WHERE user_id = $1 AND action = 'receive_physical'`, [EMP]);

    assert.equal(await custody.userMayReceive(pool, adminUser, handoff), false);
    await grant(admin, { userId: EMP, action: 'view', granted: false });
    assert.equal(await custody.userMayReceive(pool, receiver, handoff), true);
    const unrelated = { ...handoff, id: '33333333-3333-4333-8333-333333333399', destination_department_id: OTHER_DEPT };
    await grant(admin, { userId: OUT, action: 'receive_physical', granted: true });
    assert.equal(await custody.userMayReceive(pool, outsider, unrelated), false);

    await admin.query('UPDATE users SET is_active = false WHERE id = $1', [EMP]);
    assert.equal(await custody.userMayReceive(pool, receiver, handoff), false);
    await admin.query('UPDATE users SET is_active = true WHERE id = $1', [EMP]);

    assert.equal(await custody.userMayReportIncident(pool, outsider, handoff), true);
    await grant(admin, { userId: EMP, action: 'receive_physical', granted: false });
    assert.equal(await custody.userMayReportIncident(pool, receiver, handoff), true);
    assert.equal(await custody.userMayReceive(pool, receiver, handoff), false);
    await grant(admin, { userId: EMP, action: 'report_physical_incident', granted: false });
    assert.equal(await custody.userMayReportIncident(pool, receiver, handoff), false);
    await admin.query(
      `DELETE FROM docutracker_permissions
       WHERE user_id = $1 AND action IN ('receive_physical', 'report_physical_incident')`,
      [EMP],
    );

    const officer = { id: EMP2, role: 'employee' };
    assert.equal(await custody.userMayResolveIncident(pool, officer, handoff), false);
    await grant(admin, { userId: EMP2, action: 'resolve_physical_incident', granted: true });
    assert.equal(await custody.userMayResolveIncident(pool, officer, handoff), true);
    await admin.query('UPDATE assignments SET department_id = $2 WHERE employee_id = $1', [EMP2, OTHER_DEPT]);
    assert.equal(await custody.userMayResolveIncident(pool, officer, handoff), false);
    await admin.query('DELETE FROM assignments WHERE employee_id = $1', [EMP2]);
    assert.equal(await custody.userMayResolveIncident(pool, officer, handoff), false);
    await admin.query('INSERT INTO assignments (employee_id, department_id) VALUES ($1, $2)', [EMP2, DEPT]);
    assert.equal(await custody.userMayResolveIncident(pool, adminUser, handoff), false);
    const hr = { id: HR, role: 'hr' };
    assert.equal(await custody.userMayResolveIncident(pool, hr, { ...handoff, destination_department_id: OTHER_DEPT, sending_department_id: OTHER_DEPT }), true);
    await grant(admin, { userId: HR, action: 'resolve_physical_incident', granted: true });
    assert.equal(await custody.userMayResolveIncident(pool, hr, { ...handoff, destination_department_id: OTHER_DEPT, sending_department_id: OTHER_DEPT }), false);
    await grant(admin, { userId: EMP2, action: 'resolve_physical_incident', granted: false });
    assert.equal(await custody.userMayResolveIncident(pool, officer, handoff), false);
    await admin.query(
      `DELETE FROM docutracker_permissions WHERE action = 'resolve_physical_incident' AND user_id = $1`,
      [EMP2],
    );

    await grant(admin, { userId: EMP2, action: 'redispatch_physical', granted: true });
    assert.equal(await custody.userMayRedispatch(pool, officer, handoff), true);
    assert.equal(await custody.userMayResolveIncident(pool, officer, handoff), false);
    await admin.query(`DELETE FROM docutracker_permissions WHERE user_id = $1 AND action = 'redispatch_physical'`, [EMP2]);
    await grant(admin, { userId: EMP2, action: 'resolve_physical_incident', granted: true });
    await grant(admin, { userId: EMP2, action: 'redispatch_physical', granted: false });
    assert.equal(await custody.userMayResolveIncident(pool, officer, handoff), true);
    assert.equal(await custody.userMayRedispatch(pool, officer, handoff), false);

    const token = 'synthetic-token-value';
    await admin.query(
      `INSERT INTO docutracker_document_qr_tokens (handoff_id, token_hash, created_by)
       VALUES ($1, $2, $3)`,
      [HANDOFF, custody.hashToken(token), OUT],
    );
    const visible = await custody.lookupHandoff(pool, receiver, { token });
    assert.equal(visible.document_number, 'DOC-SYNTH-000001');
    assert.equal(Object.hasOwn(visible, 'document_title'), false);
    assert.equal(visible.content_redacted, true);
    assert.equal(Object.hasOwn(visible, 'sending_user_id'), false);
    assert.equal(Object.hasOwn(visible, 'confidentiality_level'), false);
    await admin.query('UPDATE docutracker_document_qr_tokens SET revoked_at = now() WHERE handoff_id = $1', [HANDOFF]);
    async function miss(user, args) {
      try {
        await custody.lookupHandoff(pool, user, args);
        return null;
      } catch (error) {
        return `${error.status}:${error.message}`;
      }
    }
    const missing = await miss(receiver, { documentNumber: 'DOC-DOES-NOT-EXIST' });
    const hidden = await miss(outsider, { documentNumber: 'DOC-SYNTH-000001' });
    const revoked = await miss(receiver, { token });
    await admin.query(
      `INSERT INTO docutracker_document_qr_tokens (handoff_id, token_hash, created_by)
       VALUES ($1, $2, $3)`,
      [HANDOFF, custody.hashToken('closed-token'), OUT],
    );
    await admin.query(`UPDATE docutracker_physical_handoffs SET status = 'received' WHERE id = $1`, [HANDOFF]);
    const closed = await miss(receiver, { token: 'closed-token' });
    assert.equal(missing, hidden);
    assert.equal(hidden, revoked);
    assert.equal(revoked, closed);
    assert.equal(missing, `404:${custody.HANDOFF_LOOKUP_MISS}`);
    assert.equal(missing.includes(DOC), false);
    await admin.query(`UPDATE docutracker_physical_handoffs SET status = 'awaiting_receipt' WHERE id = $1`, [HANDOFF]);

    await grant(admin, { userId: EMP, action: 'view_department_custody', granted: true, documentType: 'purchaseRequest' });
    const emptyType = await custody.listDepartmentCustody(pool, receiver);
    assert.deepEqual(emptyType, []);
    await grant(admin, { userId: EMP, action: 'view_department_custody', granted: true, documentType: 'memo' });
    const listed = await custody.listDepartmentCustody(pool, receiver);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].document_number, 'DOC-SYNTH-000001');
    assert.equal(Object.hasOwn(listed[0], 'sending_user_id'), false);
    await admin.query('DELETE FROM assignments WHERE employee_id = $1', [EMP]);
    await assert.rejects(
      () => custody.listDepartmentCustody(pool, receiver),
      (error) => error.status === 403,
    );
    await admin.query('INSERT INTO assignments (employee_id, department_id) VALUES ($1, $2)', [EMP, OTHER_DEPT]);
    const wrongDepartment = await custody.listDepartmentCustody(pool, receiver);
    assert.deepEqual(wrongDepartment, []);
    await admin.query('UPDATE assignments SET department_id = $2 WHERE employee_id = $1', [EMP, DEPT]);

    const rolesBefore = await admin.query('SELECT id, role FROM users ORDER BY id');
    const auditBefore = await admin.query('SELECT count(*)::int AS count FROM docutracker_governance_audit');
    const preview = await previewEffectiveAccess(pool, { userId: HR, documentType: 'memo' });
    const auditAfterPreview = await admin.query('SELECT count(*)::int AS count FROM docutracker_governance_audit');
    assert.equal(auditAfterPreview.rows[0].count, auditBefore.rows[0].count);
    const resolvePreview = preview.actions.find((item) => item.action === 'resolve_physical_incident');
    assert.match(resolvePreview.summary, /not organization-wide|current department/i);
    await savePermissionChanges(pool, {
      actorId: ADMIN,
      documentType: 'memo',
      changes: [{ userId: EMP2, roleId: null, action: 'resolve_physical_incident', granted: null }],
    });
    const auditAfter = await admin.query(
      `SELECT actor_id, event_type FROM docutracker_governance_audit ORDER BY created_at DESC LIMIT 1`,
    );
    assert.equal(auditAfter.rows[0].actor_id, ADMIN);
    assert.equal(auditAfter.rows[0].event_type, 'permission_reset');
    assert.equal(await custody.userMayResolveIncident(pool, officer, handoff), false);
    await assert.rejects(
      () => savePermissionChanges(pool, {
        actorId: ADMIN,
        documentType: 'memo',
        changes: [{ userId: EMP, action: 'invented_action', granted: true }],
      }),
      (error) => error instanceof PermissionAdminError,
    );
    await assert.rejects(
      () => savePermissionChanges(pool, {
        actorId: ADMIN,
        documentType: 'memo',
        changes: [{ roleId: 'mayor', action: 'receive_physical', granted: true }],
      }),
      (error) => error instanceof PermissionAdminError,
    );
    const rolesAfter = await admin.query('SELECT id, role FROM users ORDER BY id');
    assert.deepEqual(rolesAfter.rows, rolesBefore.rows);

    const blockedPublish = await custody.assertPublishablePhysicalReceipt(pool, [{
      enabled: true,
      step_order: 1,
      assignee_source: 'specific_users',
      requires_physical_receipt: true,
      user_ids: [EMP],
    }], 'memo');
    assert.equal(blockedPublish, null);
    await grant(admin, { userId: EMP, action: 'receive_physical', granted: false });
    const deniedPublish = await custody.assertPublishablePhysicalReceipt(pool, [{
      enabled: true,
      step_order: 1,
      assignee_source: 'specific_users',
      requires_physical_receipt: true,
      user_ids: [EMP],
    }], 'memo');
    assert.match(deniedPublish, /no active receiver/);
    const digital = await custody.assertPublishablePhysicalReceipt(pool, [{
      enabled: true,
      step_order: 1,
      assignee_source: 'specific_users',
      requires_physical_receipt: false,
      user_ids: [],
    }], 'memo');
    assert.equal(digital, null);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin.end();
  }
});
