const test = require('node:test');
const assert = require('node:assert/strict');
const {
  canUserPerformDocumentAction,
  canReadPersistedSourceCounterpart,
  checkDuplicateOfficialNumber,
  createDocument,
  listDocuments,
  updateDocumentMetadata,
} = require('../src/services/docutrackerWorkflowService');
const { listVisibleNotifications } = require('../src/services/docutrackerNotifications');

const id = '11111111-1111-4111-8111-111111111111';
const creator = { id: '22222222-2222-4222-8222-222222222222', role: 'employee' };
const unrelated = { id: '33333333-3333-4333-8333-333333333333', role: 'employee' };
const admin = { id: '44444444-4444-4444-8444-444444444444', role: 'admin' };
const result = (rows = []) => ({ rows, rowCount: rows.length });
const document = (classification, overrides = {}) => ({
  id, document_type: 'memo', status: 'pending', created_by: creator.id,
  confidentiality_level: classification, title: 'Synthetic protected subject',
  ...overrides,
});
const permission = (user, type, granted) => ({ user_id: user.id, document_type: type, granted });

function decisionDb({ permissions = [], signer = false, performed = false, departments = [] } = {}) {
  return {
    async query(sql) {
      if (sql.includes('FROM docutracker_permissions')) return result(permissions);
      if (sql.includes('FROM docutracker_signature_fields')) return result(signer ? [{}] : []);
      if (sql.includes('FROM assignments')) return result(departments.map((department_id) => ({ department_id })));
      if (sql.includes('FROM docutracker_document_history')) {
        assert.match(sql, /h\.oic_designation_id IS NULL/);
        assert.match(sql, /h\.action IN/);
        return result(performed ? [{}] : []);
      }
      return result();
    },
  };
}

const view = (db, user, doc) => canUserPerformDocumentAction(db, { user, document: doc, action: 'view' });

test('the four classifications keep a creator and apply employee deny before the administrator shortcut', async () => {
  for (const level of ['public', 'internal', 'confidential', 'restricted']) {
    assert.equal(await view(decisionDb(), creator, document(level)), true, level);
    assert.equal(await view(decisionDb({ permissions: [permission(admin, 'memo', false)] }), admin, document(level)), false);
    assert.equal(await view(decisionDb(), admin, document(level)), ['public', 'internal'].includes(level));
  }
  assert.equal(await view(decisionDb({ permissions: [
    permission(creator, '*', false), permission(creator, 'memo', true),
  ] }), creator, document('restricted')), true);
});

test('protected View requires a qualifying relationship even with role or employee type grants', async () => {
  const permissions = [
    permission(unrelated, 'memo', true),
    { role_id: 'employee', document_type: 'memo', granted: true },
  ];
  for (const level of ['confidential', 'restricted']) {
    assert.equal(await view(decisionDb({ permissions }), unrelated, document(level)), false);
    assert.equal(await view(decisionDb({ signer: true }), unrelated, document(level)), true);
    assert.equal(await view(decisionDb({ permissions: [permission(unrelated, 'memo', false)], signer: true }),
      unrelated, document(level)), false);
  }
  assert.equal(await view(decisionDb({ performed: true }), unrelated, document('confidential', { status: 'approved' })), true);
  assert.equal(await view(decisionDb({ performed: true, signer: true }), unrelated, document('restricted', { status: 'approved' })), false);
});

test('protected release requires current receiving department and an effective employee View grant', async () => {
  const office = '55555555-5555-4555-8555-555555555555';
  const released = document('restricted', {
    status: 'approved', release_required: true, released_at: '2026-12-01',
    released_to_department_id: office,
  });
  assert.equal(await view(decisionDb({ departments: [office] }), unrelated, released), false);
  const db = decisionDb({ departments: [office], permissions: [permission(unrelated, 'memo', true)] });
  assert.equal(await view(db, unrelated, released), true);
  assert.equal(await view(db, unrelated, { ...released, archived_at: '2026-12-02' }), false);
});

test('native creation validates and stores each selected classification and the internal default', async () => {
  for (const level of [undefined, 'public', 'internal', 'confidential', 'restricted']) {
    const client = decisionDb();
    const query = client.query.bind(client);
    client.release = () => {};
    client.query = async (sql, params) => {
      if (sql.includes('docutracker_routing_config_versions')) {
        return result([{ version: 1, steps: [{ step_order: 1, enabled: true }] }]);
      }
      if (sql.includes('INSERT INTO docutracker_documents')) {
        assert.match(sql, /confidentiality_level/);
        assert.equal(params.at(-1), level ?? 'internal');
        return result([document(params.at(-1))]);
      }
      return query(sql);
    };
    const created = await createDocument({ connect: async () => client }, { ...creator, role: 'admin' }, {
      document_type: 'memo', title: 'Draft', confidentiality_level: level,
    });
    assert.equal(created.confidentiality_level, level ?? 'internal');
  }
  await assert.rejects(createDocument({}, creator, { confidentiality_level: 'private' }), { code: 'VALIDATION' });
});

function draftEditor(doc, { auditFails = false, wasSubmitted = false } = {}) {
  const calls = [];
  const client = {
    release() {},
    async query(sql, args) {
      calls.push({ sql, args });
      if (sql.includes('FOR UPDATE')) return result([doc]);
      if (sql.includes("action = 'submitted'")) return result(wasSubmitted ? [{}] : []);
      if (sql.includes('INSERT INTO docutracker_governance_audit') && auditFails) throw Error('audit insert failed');
      if (sql.includes('UPDATE docutracker_documents')) return result([{ ...doc, confidentiality_level: args[0] }]);
      return result();
    },
  };
  const apply = (user, level) => updateDocumentMetadata({ connect: async () => client }, user, id, {
    confidentiality_level: level, classification_reason: 'Reviewed disclosure requirements',
  });
  return { calls, apply };
}

test('classification tightening locks the document and records its actor and change transactionally', async () => {
  const { calls, apply } = draftEditor(document('public'));
  assert.equal((await apply(creator, 'confidential')).confidentiality_level, 'confidential');
  assert.equal(calls[0].sql, 'BEGIN');
  assert.match(calls[1].sql, /FOR UPDATE/);
  const audit = calls.find(({ sql }) => sql.includes('INSERT INTO docutracker_governance_audit'));
  assert.equal(audit.args[0], creator.id);
  assert.deepEqual(JSON.parse(audit.args[8]), { confidentiality_level: 'public' });
  assert.deepEqual(JSON.parse(audit.args[9]), { confidentiality_level: 'confidential' });
  assert.equal(calls.at(-1).sql, 'COMMIT');
});

test('downgrades, unauthorized users, returned documents and prior submissions cannot change classification', async () => {
  for (const [doc, actor, next, error, wasSubmitted] of [
    [document('confidential'), creator, 'internal', 'VALIDATION', false],
    [document('internal'), admin, 'confidential', 'FORBIDDEN', false],
    [document('internal', { status: 'returned' }), creator, 'restricted', 'FORBIDDEN', true],
    [document('internal'), creator, 'restricted', 'FORBIDDEN', true],
  ]) {
    const { calls, apply } = draftEditor(doc, { wasSubmitted });
    await assert.rejects(apply(actor, next), { code: error });
    assert.equal(calls.some(({ sql }) => sql.includes('UPDATE docutracker_documents')), false);
    assert.equal(calls.at(-1).sql, 'ROLLBACK');
  }
});

test('audit failure rolls back classification and leaves no update statement', async () => {
  const { calls, apply } = draftEditor(document('internal'), { auditFails: true });
  await assert.rejects(apply(creator, 'restricted'));
  assert.equal(calls.at(-1).sql, 'ROLLBACK');
  assert.equal(calls.some(({ sql }) => sql.includes('UPDATE docutracker_documents')), false);
});

test('classification waits for the document lock and sees a submission that won the race', async () => {
  let finishSubmission;
  let reachedRowLock;
  const submitted = new Promise((resolve) => { finishSubmission = resolve; });
  const waiting = new Promise((resolve) => { reachedRowLock = resolve; });
  const calls = [];
  const client = {
    release() {},
    async query(sql) {
      calls.push(sql);
      if (sql.includes('FOR UPDATE')) {
        reachedRowLock();
        await submitted;
        return result([document('internal', {
          status: 'in_review', submitted_at: '2026-12-01', current_step: 1,
        })]);
      }
      return result();
    },
  };
  const change = updateDocumentMetadata({ connect: async () => client }, creator, id, {
    confidentiality_level: 'restricted', classification_reason: 'Review completed',
  });
  await waiting;
  assert.equal(calls.length, 2);
  finishSubmission();
  await assert.rejects(change, { code: 'FORBIDDEN' });
  assert.equal(calls.at(-1), 'ROLLBACK');
  assert.equal(calls.some((sql) => sql.includes('UPDATE docutracker_documents') ||
    sql.includes('INSERT INTO docutracker_governance_audit')), false);
});

test('protected rows do not take a page slot, match search or inflate duplicate counts', async () => {
  const hidden = document('restricted', { title: 'Hidden term' });
  const own = document('confidential', { id: 'own', created_by: admin.id, title: 'Visible term' });
  const db = {
    async query(sql) {
      return result(sql.includes('FROM docutracker_documents d') ? [hidden, own] : []);
    },
  };
  assert.deepEqual((await listDocuments(db, admin, { limit: 1 })).documents.map((row) => row.id), ['own']);
  assert.deepEqual((await listDocuments(db, admin, { limit: 1, q: 'hidden term' })).documents, []);
  const duplicates = await checkDuplicateOfficialNumber(db, admin, { officialDocumentNumber: 'MEMO-1' });
  assert.equal(duplicates.match_count, 1);
  assert.equal(duplicates.visible_matches[0].id, 'own');
});

test('linked counterpart permission uses the canonical source identifiers and blocks bypasses', async () => {
  const db = { async query(sql, args) {
    if (sql.includes('source_record_id')) {
      assert.deepEqual(args, ['rsp', 'source_table', id]);
      return result([document('restricted')]);
    }
    return result();
  } };
  assert.equal(await canReadPersistedSourceCounterpart(db, unrelated, 'RSP', 'Source_Table', id.toUpperCase()), false);
  assert.equal(await canReadPersistedSourceCounterpart(db, creator, 'RSP', 'Source_Table', id), true);
});

test('a hidden persisted counterpart suppresses the source-only entry before merged paging', async () => {
  let persisted = true;
  const db = { async query(sql, args) {
    if (sql.includes('FROM locator_slips')) return result([{
      id, employee_id: creator.id, status: 'approved', slip_date_text: '2026-12-01',
    }]);
    if (sql.includes('FROM unnest(')) {
      assert.deepEqual(args, [['dtr'], ['locator_slips'], [id]]);
      return result(persisted ? [{ module: 'dtr', table_name: 'locator_slips', record_id: id }] : []);
    }
    if (sql.includes('FROM docutracker_documents d') && persisted) return result([document('restricted', {
      source_module: 'dtr', source_table: 'locator_slips', source_record_id: id,
    })]);
    return result();
  } };
  const filters = { sourceModule: 'dtr', sourceTable: 'locator_slips', limit: 1 };
  assert.deepEqual((await listDocuments(db, admin, filters)).documents, []);
  persisted = false;
  assert.equal((await listDocuments(db, admin, filters)).documents[0].source_only, true);
});

test('notification retrieval rechecks protected content, redacts historical text, and pages visible rows', async () => {
  let denied = false;
  const db = { async query(sql) {
    if (sql.includes('FROM docutracker_notifications')) return result([
      { id: 'hidden', document_id: 'other', user_id: creator.id, type: 'assigned',
        body: 'Hidden name', access_document: document('restricted', { id: 'other', created_by: unrelated.id }) },
      { id: 'allowed', document_id: id, user_id: creator.id, type: 'assigned', read: false,
        body: 'Previously disclosed title', access_document: document('confidential') },
    ]);
    if (sql.includes('FROM docutracker_permissions') && denied) return result([permission(creator, 'memo', false)]);
    return result();
  } };
  const [notice] = await listVisibleNotifications(db, creator, { limit: 1 });
  assert.equal(notice.id, 'allowed');
  assert.equal(notice.read, false);
  assert.equal(notice.destination, 'document');
  assert.doesNotMatch(JSON.stringify(notice), /Previously disclosed title|Hidden name/);
  denied = true;
  assert.deepEqual(await listVisibleNotifications(db, creator, { limit: 1, onlyUnread: true }), []);
});
