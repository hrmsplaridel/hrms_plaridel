const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  PHYSICAL_CUSTODY_ACTIONS,
  SYSTEM_ACCESS_ACTIONS,
} = require('../src/services/docutrackerSystemAccessActions');
const { physicalReceiptConfigurationError } = require('../src/services/docutrackerPhysicalAccess');
const { canUserPerformDocumentAction } = require('../src/services/docutrackerWorkflowService');
const { previewEffectiveAccess } = require('../src/services/docutrackerPermissionAdminService');
const {
  HANDOFF_LOOKUP_MISS,
  assertPublishablePhysicalReceipt,
  listDepartmentCustody,
  lookupHandoff,
  receivingHandoff,
  searchPending,
  userMayReceive,
  userMayRedispatch,
  userMayReportIncident,
  userMayResolveIncident,
} = require('../src/services/docutrackerPhysicalCustodyService');

const USER = '33333333-3333-4333-8333-333333333333';
const DOC = '11111111-1111-4111-8111-111111111111';
const HANDOFF = '22222222-2222-4222-8222-222222222222';
const DEPT = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';

function handoff(overrides = {}) {
  return {
    id: HANDOFF,
    document_id: DOC,
    document_number: 'DOC-2026-009999',
    title: 'Synthetic custody memo',
    document_type: 'memo',
    status: 'awaiting_receipt',
    sending_user_id: OTHER,
    sending_department_id: DEPT,
    destination_department_id: DEPT,
    ...overrides,
  };
}

function clientFor({ user, permissions = [], designated = false, departmentId = null, row = null }) {
  return {
    async query(sql, params = []) {
      if (sql.includes('FROM users')) {
        return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
      }
      if (sql.includes('docutracker_permissions')) {
        const actions = params[0] || [];
        const rows = permissions.filter((item) => actions.includes(item.action));
        return { rows, rowCount: rows.length };
      }
      if (sql.includes('docutracker_physical_handoff_receivers')) {
        return { rows: designated ? [{}] : [], rowCount: designated ? 1 : 0 };
      }
      if (sql.includes('FROM assignments')) {
        return {
          rows: departmentId ? [{ department_id: departmentId }] : [],
          rowCount: departmentId ? 1 : 0,
        };
      }
      if (
        sql.includes('docutracker_document_qr_tokens') ||
        sql.includes('docutracker_physical_handoffs')
      ) {
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

function permission(action, granted, { userId = null, roleId = 'employee', documentType = 'memo' } = {}) {
  return { user_id: userId, role_id: roleId, document_type: documentType, action, granted };
}

test('custody permission changes stay on the existing administrator routes', () => {
  const { requireAdmin } = require('../src/middleware/rbac');
  const routes = fs.readFileSync(
    path.join(__dirname, '../src/routes/docutracker.js'),
    'utf8',
  );
  for (const route of [
    "router.get('/permission-policy', protect, requireAdmin",
    "router.get('/permission-policy/preview', protect, requireAdmin",
    "router.put('/permission-policy', protect, requireAdmin",
    "router.post('/permissions', protect, requireAdmin",
    "router.delete('/permissions', protect, requireAdmin",
  ]) {
    assert.equal(routes.includes(route), true);
  }
  assert.equal(routes.includes('actorId: req.user.id'), true);
  assert.equal(routes.includes('actorId: req.body'), false);
  let statusCode = null;
  requireAdmin(
    { user: { role: 'employee' } },
    { status(code) { statusCode = code; return this; }, json() {} },
    () => { throw new Error('employee was allowed to continue'); },
  );
  assert.equal(statusCode, 403);
});

test('physical custody actions stay out of the administrator shortcut list', () => {
  assert.deepEqual(PHYSICAL_CUSTODY_ACTIONS, [
    'receive_physical',
    'report_physical_incident',
    'resolve_physical_incident',
    'redispatch_physical',
    'reissue_physical_qr',
    'view_department_custody',
  ]);
  for (const action of PHYSICAL_CUSTODY_ACTIONS) {
    assert.equal(SYSTEM_ACCESS_ACTIONS.includes(action), false);
  }
});

test('unconfigured receive keeps the designated-receiver relationship', async () => {
  const employee = { id: USER, role: 'employee', is_active: true };
  const allowed = await userMayReceive(
    clientFor({ user: employee, designated: true }),
    employee,
    handoff(),
  );
  const outsider = await userMayReceive(
    clientFor({ user: employee, designated: false, departmentId: OTHER }),
    employee,
    handoff(),
  );
  assert.equal(allowed, true);
  assert.equal(outsider, false);
});

test('an explicit receive denial blocks a designated receiver', async () => {
  const employee = { id: USER, role: 'employee', is_active: true };
  const allowed = await userMayReceive(
    clientFor({
      user: employee,
      designated: true,
      permissions: [permission('receive_physical', false, { userId: USER, roleId: null })],
    }),
    employee,
    handoff(),
  );
  assert.equal(allowed, false);
});

test('an administrator is not a receiver without a handoff relationship', async () => {
  const admin = { id: USER, role: 'admin', is_active: true };
  const allowed = await userMayReceive(
    clientFor({ user: admin, designated: false, departmentId: null }),
    admin,
    handoff(),
  );
  assert.equal(allowed, false);
  const document = {
    id: DOC,
    document_type: 'memo',
    status: 'in_review',
    created_by: USER,
  };
  assert.equal(
    await canUserPerformDocumentAction(clientFor({ user: admin }), {
      user: admin,
      document,
      action: 'view',
    }),
    true,
  );
  assert.equal(
    await canUserPerformDocumentAction(clientFor({ user: admin }), {
      user: admin,
      document,
      action: 'receive_physical',
    }),
    false,
  );
});

test('employee resolve delegation stays inside the current department', async () => {
  const employee = { id: USER, role: 'employee', is_active: true };
  const grant = [permission('resolve_physical_incident', true, { userId: USER, roleId: null })];
  assert.equal(
    await userMayResolveIncident(
      clientFor({ user: employee, permissions: grant, departmentId: DEPT }),
      employee,
      handoff(),
    ),
    true,
  );
  assert.equal(
    await userMayResolveIncident(
      clientFor({ user: employee, permissions: grant, departmentId: OTHER }),
      employee,
      handoff(),
    ),
    false,
  );
  assert.equal(
    await userMayResolveIncident(
      clientFor({ user: employee, permissions: grant, departmentId: null }),
      employee,
      handoff(),
    ),
    false,
  );
  assert.equal(
    await userMayResolveIncident(
      clientFor({ user: { ...employee, is_active: false }, permissions: grant, departmentId: DEPT }),
      employee,
      handoff(),
    ),
    false,
  );
  assert.equal(
    await userMayResolveIncident(clientFor({ user: employee, departmentId: DEPT }), employee, handoff()),
    false,
  );
});

test('unconfigured supervisor recovery stays inside the current department', async () => {
  const supervisor = { id: USER, role: 'supervisor', is_active: true };
  assert.equal(
    await userMayResolveIncident(
      clientFor({ user: supervisor, departmentId: DEPT }),
      supervisor,
      handoff(),
    ),
    true,
  );
  assert.equal(
    await userMayResolveIncident(
      clientFor({ user: supervisor, departmentId: OTHER }),
      supervisor,
      handoff(),
    ),
    false,
  );
  assert.equal(
    await userMayResolveIncident(clientFor({ user: supervisor, departmentId: null }), supervisor, handoff()),
    false,
  );
  assert.equal(
    await userMayResolveIncident(
      clientFor({
        user: supervisor,
        departmentId: DEPT,
        permissions: [permission('resolve_physical_incident', false, { roleId: 'supervisor', documentType: '*' })],
      }),
      supervisor,
      handoff(),
    ),
    false,
  );
});

test('unconfigured HR recovery stays organization-wide and an explicit denial blocks it', async () => {
  const hr = { id: USER, role: 'hr', is_active: true };
  assert.equal(
    await userMayResolveIncident(clientFor({ user: hr, departmentId: null }), hr, handoff()),
    true,
  );
  assert.equal(
    await userMayResolveIncident(
      clientFor({
        user: hr,
        departmentId: null,
        permissions: [permission('resolve_physical_incident', false, { roleId: 'hr', documentType: '*' })],
      }),
      hr,
      handoff(),
    ),
    false,
  );
});

test('an explicit resolve grant does not make HR organization-wide', async () => {
  const hr = { id: USER, role: 'hr', is_active: true };
  const grant = [permission('resolve_physical_incident', true, { userId: USER, roleId: null })];
  assert.equal(
    await userMayResolveIncident(
      clientFor({ user: hr, permissions: grant, departmentId: null }),
      hr,
      handoff({ sending_department_id: OTHER, destination_department_id: OTHER }),
    ),
    false,
  );
});

test('reporting and redispatch stay separate from receive and resolve', async () => {
  const employee = { id: USER, role: 'employee', is_active: true };
  const sender = handoff({ sending_user_id: USER });
  assert.equal(
    await userMayReportIncident(clientFor({ user: employee }), employee, sender),
    true,
  );
  assert.equal(
    await userMayReportIncident(
      clientFor({
        user: employee,
        permissions: [permission('report_physical_incident', false, { userId: USER, roleId: null })],
      }),
      employee,
      sender,
    ),
    false,
  );
  assert.equal(await userMayReceive(clientFor({ user: employee }), employee, sender), false);
  assert.equal(
    await userMayRedispatch(clientFor({ user: employee, departmentId: DEPT }), employee, handoff()),
    true,
  );
  assert.equal(
    await userMayRedispatch(
      clientFor({
        user: employee,
        departmentId: DEPT,
        permissions: [permission('redispatch_physical', false, { userId: USER, roleId: null })],
      }),
      employee,
      handoff(),
    ),
    false,
  );
});

test('a receive denial does not remove a separate reporting relationship', async () => {
  const employee = { id: USER, role: 'employee', is_active: true };
  const client = clientFor({
    user: employee,
    designated: true,
    permissions: [permission('receive_physical', false, { userId: USER, roleId: null })],
  });
  assert.equal(await userMayReceive(client, employee, handoff()), false);
  assert.equal(await userMayReportIncident(client, employee, handoff()), true);
});

test('an explicit department grant allows an empty custody report', async () => {
  const employee = { id: USER, role: 'employee', is_active: true };
  const allowed = await listDepartmentCustody(
    clientFor({
      user: employee,
      departmentId: DEPT,
      row: null,
      permissions: [permission('view_department_custody', true, { userId: USER, roleId: null, documentType: 'memo' })],
    }),
    employee,
  );
  assert.deepEqual(allowed, []);
  await assert.rejects(
    () => listDepartmentCustody(clientFor({ user: employee, departmentId: DEPT }), employee),
    (error) => error.status === 403,
  );
});

test('publication rejects an inactive or explicitly denied designated receiver', async () => {
  const step = {
    enabled: true,
    step_order: 1,
    assignee_source: 'specific_users',
    requires_physical_receipt: true,
    user_ids: [USER],
    department_id: null,
  };
  const client = (active, deny) => ({
    async query(sql) {
      if (sql.includes('FROM users')) {
        return {
          rows: active ? [{ id: USER, role: 'employee', is_active: true }] : [],
          rowCount: active ? 1 : 0,
        };
      }
      if (sql.includes('docutracker_permissions')) {
        const rows = deny
          ? [{ user_id: USER, role_id: null, document_type: 'memo', action: 'receive_physical', granted: false }]
          : [];
        return { rows, rowCount: rows.length };
      }
      return { rows: [], rowCount: 0 };
    },
  });
  assert.equal(await assertPublishablePhysicalReceipt(client(true, false), [step], 'memo'), null);
  assert.match(
    await assertPublishablePhysicalReceipt(client(false, false), [step], 'memo'),
    /no active receiver/,
  );
  assert.match(
    await assertPublishablePhysicalReceipt(client(true, true), [step], 'memo'),
    /no active receiver/,
  );
  assert.equal(
    await assertPublishablePhysicalReceipt(
      client(false, false),
      [{ ...step, requires_physical_receipt: false, user_ids: [] }],
      'memo',
    ),
    null,
  );
});

test('lookup uses one response for a missing code and an unauthorized handoff', async () => {
  const employee = { id: USER, role: 'employee', is_active: true };
  const missing = clientFor({ user: employee, row: null });
  const hidden = clientFor({
    user: employee,
    row: handoff(),
    designated: false,
    departmentId: OTHER,
  });
  await assert.rejects(
    () => lookupHandoff(missing, employee, { documentNumber: 'DOC-2026-009999' }),
    (error) => error.status === 404 && error.message === HANDOFF_LOOKUP_MISS,
  );
  await assert.rejects(
    () => lookupHandoff(hidden, employee, { documentNumber: 'DOC-2026-009999' }),
    (error) => error.status === 404 && error.message === HANDOFF_LOOKUP_MISS,
  );
  const closed = clientFor({
    user: employee,
    designated: true,
    departmentId: DEPT,
    row: handoff({ status: 'received' }),
  });
  await assert.rejects(
    () => lookupHandoff(closed, employee, { token: 'revoked-or-closed' }),
    (error) => error.status === 404 && error.message === HANDOFF_LOOKUP_MISS && !error.message.includes(DOC),
  );
});

test('receiving payload includes digital_status while omitting restricted fields', () => {
  const payload = receivingHandoff(handoff({
    digital_status: 'in_review',
    sending_department_name: 'Accounting',
    destination_department_name: 'Accounting',
    received_by: USER,
    last_confirmed_custodian_id: OTHER,
    last_confirmed_physical_custodian_id: OTHER,
    created_by: OTHER,
    content: 'Confidential body',
    content_json: { ops: [{ insert: 'Restricted content' }] },
    description: 'Internal document details',
    signatures: [{ signer_id: USER }],
    signature_data: 'data:image/png;base64,secret',
    file_path: '/uploads/restricted.pdf',
    file_name: 'restricted.pdf',
    qr_token: 'plaintext-qr-token',
    token_hash: 'hashed-qr-token',
  }));
  assert.equal(payload.document_number, 'DOC-2026-009999');
  assert.equal(payload.sending_department_name, 'Accounting');
  assert.equal(payload.id, HANDOFF);
  assert.equal(payload.digital_status, 'in_review');
  assert.equal(receivingHandoff(handoff()).digital_status, null);
  for (const restrictedKey of [
    'sending_user_id',
    'received_by',
    'last_confirmed_custodian_id',
    'last_confirmed_physical_custodian_id',
    'created_by',
    'content',
    'content_json',
    'description',
    'signatures',
    'signature_data',
    'file_path',
    'file_name',
    'qr_token',
    'token_hash',
  ]) {
    assert.equal(Object.hasOwn(payload, restrictedKey), false);
  }
});

test('a receiver without View can verify a restricted package but cannot search its title or official reference', async () => {
  const employee = { id: USER, role: 'employee', is_active: true };
  const row = handoff({
    confidentiality_level: 'restricted', created_by: OTHER, digital_status: 'pending',
    official_document_number: 'SECRET-OFFICIAL', physical_page_count: 5,
    physical_condition: 'sealed', physical_condition_notes: 'private notes',
    supporting_attachments_summary: 'private files',
  });
  const client = clientFor({ user: employee, designated: true, departmentId: DEPT, row });
  const query = client.query.bind(client);
  client.query = (sql, params) => sql.includes('SELECT') && sql.includes('ORDER BY h.dispatched_at')
    ? { rows: [row], rowCount: 1 }
    : query(sql, params);
  const receipt = await lookupHandoff(client, employee, { token: 'synthetic-package-token' });
  assert.equal(receipt.document_number, row.document_number);
  assert.equal(receipt.physical_page_count, 5);
  assert.equal(receipt.physical_condition, 'sealed');
  assert.equal(receipt.combined_action_available, false);
  assert.equal(receipt.official_document_number, null);
  assert.equal(receipt.document_title, undefined);
  assert.doesNotMatch(JSON.stringify(receipt), /private notes|private files/);
  assert.deepEqual(await searchPending(client, employee, { q: row.title }), []);
  assert.deepEqual(await searchPending(client, employee, { q: row.official_document_number }), []);
  assert.equal((await searchPending(client, employee, { q: row.document_number }))[0].id, HANDOFF);
});

test('physical receipt publication allows designated users without a department', () => {
  assert.equal(
    physicalReceiptConfigurationError({
      enabled: true,
      step_order: 2,
      assignee_source: 'specific_users',
      requires_physical_receipt: true,
      user_ids: [USER],
      department_id: null,
    }),
    null,
  );
  assert.match(
    physicalReceiptConfigurationError({
      enabled: true,
      step_order: 2,
      assignee_source: 'department_reviewers',
      requires_physical_receipt: true,
      department_id: null,
    }),
    /destination department/,
  );
  assert.equal(
    physicalReceiptConfigurationError({
      enabled: true,
      step_order: 1,
      assignee_source: 'specific_users',
      requires_physical_receipt: false,
      user_ids: [],
    }),
    null,
  );
});

test('effective access preview does not treat physical custody as administrator access', async () => {
  const preview = await previewEffectiveAccess(
    {
      async query(sql) {
        if (String(sql).includes('FROM users')) {
          return {
            rows: [{ id: USER, full_name: 'Sample Admin', role: 'admin', is_active: true }],
          };
        }
        if (String(sql).includes('docutracker_routing_configs') || String(sql).includes('docutracker_workflow_steps')) {
          return { rows: [{ known: true }] };
        }
        return { rows: [] };
      },
    },
    { userId: USER, documentType: 'memo' },
  );
  const receive = preview.actions.find((item) => item.action === 'receive_physical');
  const resolve = preview.actions.find((item) => item.action === 'resolve_physical_incident');
  assert.equal(receive.outcome, 'conditional');
  assert.equal(receive.type_rule, 'relationship');
  assert.notEqual(receive.source_kind, 'administrator');
  assert.match(receive.summary, /not proof|Designated receivers|No receive rule/i);
  assert.equal(resolve.outcome, 'conditional');
  assert.match(resolve.summary, /HR keeps organization-wide/);
});

test('migration 40 extends the permission check and seeds nothing', () => {
  const migration = fs.readFileSync(
    path.join(__dirname, '../scripts/migrations/docutracker/migrate-docutracker-physical-access-v1.sql'),
    'utf8',
  );
  const init = fs.readFileSync(path.join(__dirname, '../scripts/init-schema.sql'), 'utf8');
  assert.match(migration, /BEGIN;/);
  assert.match(migration, /COMMIT;/);
  assert.doesNotMatch(migration, /INSERT\s+INTO\s+docutracker_permissions/i);
  for (const action of PHYSICAL_CUSTODY_ACTIONS) {
    assert.match(migration, new RegExp(`'${action}'`));
    assert.match(init, new RegExp(`'${action}'`));
  }
  for (const action of ['view', 'create', 'create_draft', 'submit', 'download', 'release', 'approve']) {
    assert.match(migration, new RegExp(`'${action}'`));
  }
  const rollup = fs.readFileSync(
    path.join(__dirname, '../scripts/migrations/docutracker/docutracker-install-post-production-hardening.sql'),
    'utf8',
  );
  assert.match(rollup, /40 - PHYSICAL CUSTODY ACCESS/);
  assert.match(rollup, /receive_physical/);
  assert.equal(
    (rollup.match(/Source file: migrate-docutracker-physical-access-v1.sql/g) || []).length,
    1,
  );
});
