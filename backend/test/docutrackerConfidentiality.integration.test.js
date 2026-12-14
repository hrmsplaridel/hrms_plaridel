'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const workflow = require('../src/services/docutrackerWorkflowService');
const custody = require('../src/services/docutrackerPhysicalCustodyService');
const { listVisibleNotifications } = require('../src/services/docutrackerNotifications');
const { provisionPhaseBFixture } = require('./helpers/docutrackerPhaseBFixture');
const { prepareDisposableSigning, protectTransition } = require('./helpers/docutrackerDisposableSigning');
const { withMockedModule, clearModule } = require('./helpers/moduleMocks');

const databaseUrl = process.env.DOCUTRACKER_PHASE_B_TEST_DATABASE_URL;
const type = 'phaseb_fixture';

test('Phase B confidentiality and query behavior on disposable PostgreSQL', {
  skip: !databaseUrl, timeout: 180000,
}, async (t) => {
  const url = new URL(databaseUrl);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.username, 'dt_fixture');
  assert.match(url.pathname, /^\/hrms_docutracker_phaseb_[a-f0-9]{16}$/);
  const pool = new Pool({ connectionString: databaseUrl, max: 12, statement_timeout: 30000 });
  t.after(() => pool.end());
  await provisionPhaseBFixture(pool, url.pathname.slice(1));

  async function person(role = 'employee') {
    const id = randomUUID();
    await pool.query('INSERT INTO users(id,email,full_name,password_hash,role) VALUES ($1,$2,$3,$4,$5)',
      [id, `${id}@fixture.invalid`, `Synthetic ${role}`, 'fixture-disabled-login', role]);
    return { id, role };
  }
  const creator = await person();
  const current = await person();
  const former = await person();
  const backup = await person();
  const signer = await person();
  const outsider = await person();
  const receiver = await person();
  const admin = await person('admin');
  await prepareDisposableSigning(pool, { baselineInstalled: true });
  const authorizedWorkflow = protectTransition(workflow);
  const office = randomUUID();
  await pool.query("INSERT INTO departments (id,name) VALUES ($1,'Synthetic office')", [office]);
  await pool.query(`INSERT INTO assignments(employee_id,department_id,effective_from,is_active)
    VALUES ($1,$2,CURRENT_DATE - 1,true),($3,$2,CURRENT_DATE - 1,true)`,
  [receiver.id, office, outsider.id]);
  await pool.query('INSERT INTO docutracker_document_types(document_type,display_name) VALUES ($1,$1)', [type]);
  const steps = [1, 2].map((step_order) => ({
    step_order, label: `Fixture step ${step_order}`, assignee_type: 'user', assignee_source: 'specific_users',
    user_ids: [current.id, backup.id], enabled: true, allowed_actions: ['approve', 'forward', 'return', 'reject'],
  }));
  await pool.query(`INSERT INTO docutracker_routing_config_versions (document_type,version,steps,review_deadline_hours)
    VALUES ($1,1,$2::jsonb,24)`, [type, JSON.stringify(steps)]);
  const stepIds = [];
  for (const step of steps) {
    const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_workflow_steps
      (document_type,workflow_version,step_order,label,assignee_source)
      VALUES ($1,1,$2,$3,'specific_users') RETURNING id`, [type, step.step_order, step.label]);
    stepIds.push(id);
    await pool.query(`INSERT INTO docutracker_workflow_step_assignees(step_id,user_id,is_primary,backup_rank,allowed_actions)
      VALUES ($1,$2,true,NULL,$4),($1,$3,false,1,$4)`, [id, current.id, backup.id, step.allowed_actions]);
  }
  async function permission(user, action, granted, documentType = type) {
    await pool.query(`INSERT INTO docutracker_permissions(user_id,document_type,action,granted)
      VALUES ($1,$2,$3,$4) ON CONFLICT (user_id,document_type,action) WHERE user_id IS NOT NULL
      DO UPDATE SET granted=EXCLUDED.granted`, [user.id, documentType, action, granted]);
  }
  await permission(creator, 'create_draft', true);
  await permission(creator, 'submit', true);
  await permission(creator, 'edit', true);
  await permission(outsider, 'view', true);

  async function document(level, options = {}) {
    const { rows: [row] } = await pool.query(`INSERT INTO docutracker_documents
      (document_type,title,created_by,confidentiality_level,status,current_holder_id,current_step,
       workflow_version,official_document_number,originating_department_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9) RETURNING *`, [
      options.type || type, options.title || `Synthetic ${level}`, (options.owner || creator).id, level,
      options.status || 'in_review', options.currentStep === null ? null : current.id,
      options.currentStep === undefined ? 1 : options.currentStep, options.reference || null, office,
    ]);
    return row;
  }
  const get = async (id) => (await pool.query('SELECT * FROM docutracker_documents WHERE id=$1', [id])).rows[0];
  const view = (actor, doc, action = 'view') =>
    workflow.canUserPerformDocumentAction(pool, { user: actor, document: doc, action });
  let countRouteQuery = () => {};
  const routePool = { query(...args) { countRouteQuery(...args); return pool.query(...args); }, connect: () => pool.connect() };
  const restorePool = withMockedModule('../src/config/db', { pool: routePool });
  const routes = '../src/routes/docutracker';
  const printRoutes = '../src/routes/docutrackerPrintTemplates';
  clearModule(routes);
  clearModule(printRoutes);
  t.after(() => { clearModule(routes); clearModule(printRoutes); restorePool(); });
  const router = require(routes);
  const printRouter = require(printRoutes);
  async function invoke(endpoint, actor, { id, method = 'get', query = {}, route = router, ...rest } = {}) {
    const entry = route.stack.find((layer) => layer.route?.path === endpoint && layer.route.methods[method]);
    assert.ok(entry, endpoint);
    const response = {
      code: 200,
      status(code) { this.code = code; return this; },
      set() { return this; },
      setHeader() {},
      json(body) { this.body = body; return this; },
      send(body) { this.body = body; return this; },
    };
    await entry.route.stack.at(-1).handle({ user: actor, params: { id }, query, ...rest }, response);
    return response;
  }

  await t.test('creator, current reviewer, former actor, backup snapshot, signer, unrelated employee and administrator', async () => {
    for (const level of ['public', 'internal', 'confidential', 'restricted']) {
      const doc = await document(level);
      const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_routing_records
        (document_id,step_order,assignee_id,status) VALUES ($1,1,$2,'in_review') RETURNING id`, [doc.id, current.id]);
      await pool.query(`INSERT INTO docutracker_routing_record_assignees(routing_record_id,user_id)
        VALUES ($1,$2),($1,$3)`, [id, current.id, backup.id]);
      await pool.query("INSERT INTO docutracker_document_history(document_id,actor_id,action) VALUES ($1,$2,'forwarded')",
        [doc.id, former.id]);
      await pool.query(`INSERT INTO docutracker_signature_fields
        (document_id,page_number,position_x,position_y,width,height,assigned_signer_id)
        VALUES ($1,1,.1,.2,.2,.1,$2)`, [doc.id, signer.id]);
      const protectedLevel = level === 'confidential' || level === 'restricted';
      for (const actor of [creator, current, signer]) assert.equal(await view(actor, doc), true, `${level}: ${actor.id}`);
      assert.equal(await view(backup, doc), !protectedLevel, `${level} snapshot visibility`);
      assert.equal(await view(former, doc), level !== 'restricted', `${level} recorded participation`);
      assert.equal(await view(outsider, doc), false, `${level} broad employee grant`);
      assert.equal(await view(admin, doc), !protectedLevel, `${level} administrator`);
      await permission(current, 'view', false);
      assert.equal(await view(current, doc), false);
      await permission(current, 'view', true);
      await pool.query("UPDATE docutracker_documents SET status='approved' WHERE id=$1", [doc.id]);
      if (level === 'restricted') {
        const finished = await get(doc.id);
        assert.equal(await view(current, finished), false);
        assert.equal(await view(signer, finished), false);
      }
    }
    const released = await document('restricted', { status: 'approved', currentStep: null });
    await pool.query(`UPDATE docutracker_documents SET release_required=true,released_at=now(),
      released_to_department_id=$2,released_to_department_name='Synthetic office' WHERE id=$1`, [released.id, office]);
    await permission(receiver, 'view', true);
    assert.equal(await view(receiver, await get(released.id)), true);
    await permission(receiver, 'view', false);
    assert.equal(await view(receiver, await get(released.id)), false);
    await permission(receiver, 'view', true);
  });

  await t.test('active, expired, revoked and historical delegated OIC access', async () => {
    const memo = await document('internal', { type: 'memo', status: 'approved' });
    const conf = await document('confidential');
    const restricted = await document('restricted');
    const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_oic_designations
      (primary_user_id,alternate_user_id,acting_title,reason,effective_start_at,effective_end_at,
        allowed_actions,memo_source,memo_number,memo_date,memo_document_id,status,submitted_by,verified_by,verified_at)
      VALUES ($1,$2,'Synthetic acting officer','Fixture designation',now()-interval '1 hour',
        now()+interval '1 hour',ARRAY['approve'],'docutracker_document','FIXTURE-1',CURRENT_DATE,$3,'approved',$4,$5,now())
      RETURNING id`, [current.id, backup.id, memo.id, creator.id, admin.id]);
    await pool.query(`INSERT INTO docutracker_oic_designation_scopes
      (designation_id,primary_user_id,document_type,signatory_role,scope_type,workflow_version,
       workflow_step_id,step_order_snapshot,step_label_snapshot,effective_range,is_approved_active)
      VALUES ($1,$2,$3,$4,'workflow_step',1,$5,1,'Fixture step 1',tstzrange(now()-interval '1 hour',now()+interval '1 hour'),true)`,
    [id, current.id, type, `workflow_step:${stepIds[0]}`, stepIds[0]]);
    for (const doc of [conf, restricted]) assert.equal(await view(backup, doc), true);
    assert.equal(await view(backup, await document('restricted', { currentStep: 2 })), false);
    assert.equal((await workflow.authorizeStepWorkflowAction(pool, { user: backup, document: restricted, action: 'forward' })).allowed, false);
    await pool.query(`INSERT INTO docutracker_document_history(document_id,actor_id,action,oic_designation_id,on_behalf_of_user_id)
      VALUES ($1,$2,'forwarded',$3,$4)`, [conf.id, backup.id, id, current.id]);
    await pool.query("UPDATE docutracker_oic_designations SET effective_end_at=now()-interval '1 minute' WHERE id=$1", [id]);
    for (const doc of [conf, restricted]) assert.equal(await view(backup, doc), false);
    await pool.query("UPDATE docutracker_oic_designations SET effective_end_at=now()+interval '1 hour',status='revoked',revoked_at=now(),revoked_by=$2 WHERE id=$1", [id, admin.id]);
    assert.equal(await view(backup, conf), false);
  });

  await t.test('native and external classification, replay, audit rollback and competing PostgreSQL connections', async () => {
    const native = await workflow.createDocument(pool, creator, { document_type: type, title: 'Fixture draft' });
    assert.equal(native.confidentiality_level, 'internal');
    for (const level of ['public', 'internal', 'confidential', 'restricted']) {
      const selected = await workflow.createDocument(pool, creator,
        { document_type: type, title: 'Native fixture', confidentiality_level: level });
      assert.equal((await get(selected.id)).confidentiality_level, level);
      const body = { document_type: type, title: 'Registered fixture', confidentiality_level: level,
        document_format: 'physical_only', physical_page_count: 3, physical_condition: 'intact',
        registration_acknowledged: true, idempotency_key: randomUUID() };
      const registered = await workflow.registerExternalDocument(pool, creator, body);
      assert.equal(registered.document.confidentiality_level, level);
      assert.equal((await workflow.registerExternalDocument(pool, creator, body)).idempotent_replay, true);
      await assert.rejects(workflow.registerExternalDocument(pool, creator,
        { ...body, confidentiality_level: level === 'restricted' ? 'public' : 'restricted' }), { code: 'CONFLICT' });
    }
    await assert.rejects(workflow.createDocument(pool, creator, { document_type: type, title: 'Fixture',
      confidentiality_level: 'invalid' }), { code: 'VALIDATION' });
    const tighten = { confidentiality_level: 'restricted', classification_reason: 'Synthetic classification decision' };
    await assert.rejects(workflow.updateDocumentMetadata(pool, admin, native.id, tighten), { code: 'FORBIDDEN' });
    await assert.rejects(workflow.updateDocumentMetadata(pool, creator, native.id,
      { ...tighten, confidentiality_level: 'public' }), { code: 'VALIDATION' });
    await pool.query(`CREATE FUNCTION fixture_reject_classification_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.event_type='document_classification_changed' THEN
        RAISE EXCEPTION 'Synthetic audit rejection' USING ERRCODE='23514';
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON docutracker_governance_audit
        FOR EACH ROW EXECUTE FUNCTION fixture_reject_classification_audit()`);
    try {
      await assert.rejects(workflow.updateDocumentMetadata(pool, creator, native.id, tighten));
      assert.equal((await get(native.id)).confidentiality_level, 'internal');
    } finally {
      await pool.query('DROP TRIGGER fixture_audit_failure ON docutracker_governance_audit');
    }
    await workflow.updateDocumentMetadata(pool, creator, native.id, tighten);
    const { rows: [audit] } = await pool.query('SELECT * FROM docutracker_governance_audit WHERE entity_id=$1', [native.id]);
    assert.equal(audit.actor_id, creator.id);
    assert.equal(audit.before_state.confidentiality_level, 'internal');
    assert.equal(audit.after_state.confidentiality_level, 'restricted');

    const race = await workflow.createDocument(pool, creator, { document_type: type, title: 'Race fixture' });
    const submitter = await pool.connect();
    const competingPool = new Pool({ connectionString: databaseUrl, max: 1,
      application_name: 'docutracker-classification-race', statement_timeout: 8000 });
    try {
      await submitter.query('BEGIN');
      await workflow.transitionDocument(pool, creator, race.id, 'submit', {}, { joinTransaction: true, client: submitter });
      const rejected = assert.rejects(workflow.updateDocumentMetadata(competingPool, creator, race.id, tighten), { code: 'FORBIDDEN' });
      void rejected.catch(() => {});
      let blocked = false;
      for (let attempt = 0; attempt < 40 && !blocked; attempt++) {
        const { rows: [lock] } = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE application_name='docutracker-classification-race' AND wait_event_type='Lock'
            AND cardinality(pg_blocking_pids(pid)) > 0) AS blocked`);
        blocked = lock.blocked;
        if (!blocked) await delay(25);
      }
      assert.equal(blocked, true, 'The competing PostgreSQL connection must wait on the document lock');
      await submitter.query('COMMIT');
      await rejected;
      assert.equal((await get(race.id)).confidentiality_level, 'internal');
      await authorizedWorkflow.transitionDocument(pool, current, race.id, 'forward', {});
      await authorizedWorkflow.transitionDocument(pool, current, race.id, 'return', { remarks: 'Synthetic return' });
      await assert.rejects(workflow.updateDocumentMetadata(pool, creator, race.id, tighten), { code: 'FORBIDDEN' });
    } finally {
      await submitter.query('ROLLBACK');
      submitter.release();
      await competingPool.end();
    }
  });

  await t.test('list, protected search, pagination, duplicate count, direct API, audit and print denial', async () => {
    const hidden = await document('restricted', { reference: 'FIXTURE-REF', title: 'Protected search phrase' });
    const visible = await document('public', { owner: outsider, reference: 'FIXTURE-REF', title: 'Visible search phrase' });
    const first = await workflow.listDocuments(pool, outsider, { type, limit: 1 });
    assert.deepEqual(first.documents.map((row) => row.id), [visible.id]);
    assert.deepEqual((await workflow.listDocuments(pool, outsider,
      { type, q: 'Protected search phrase' })).documents, []);
    assert.deepEqual((await workflow.listDocuments(pool, outsider,
      { type, q: 'search phrase', limit: 1, offset: 1 })).documents, []);
    assert.equal((await workflow.checkDuplicateOfficialNumber(pool, outsider,
      { documentType: type, officialDocumentNumber: 'FIXTURE-REF' })).match_count, 1);
    for (const endpoint of ['/documents/:id', '/documents/:id/history', '/documents/:id/builder',
      '/documents/:id/attachment', '/print/documents/:id/background']) {
      assert.ok([403, 404].includes((await invoke(endpoint, admin, { id: hidden.id })).code), endpoint);
    }
    assert.equal((await invoke('/documents/:id', creator, { id: hidden.id })).code, 200);
    assert.equal((await invoke('/documents/:id', admin, { id: hidden.id, route: printRouter })).code, 404);
    await permission(creator, 'download', false);
    assert.equal((await invoke('/documents/:id/render', creator, { id: hidden.id, route: printRouter,
      method: 'post' })).code, 403);
    await permission(creator, 'download', true);
    const draft = await workflow.createDocument(pool, creator, { document_type: type, title: 'Audit visibility' });
    await workflow.updateDocumentMetadata(pool, creator, draft.id,
      { confidentiality_level: 'restricted', classification_reason: 'Synthetic private audit phrase' });
    const audits = await invoke('/governance-audit', admin, { query: { q: 'Synthetic private audit phrase' } });
    assert.equal(audits.code, 200);
    assert.deepEqual(audits.body, []);
    await pool.query("UPDATE docutracker_documents SET deadline_time=now()-interval '1 hour' WHERE id=$1", [hidden.id]);
    const report = await invoke('/documents-overdue', admin);
    const row = report.body.find((item) => item.id === hidden.id);
    assert.equal(row.content_redacted, true);
    assert.equal(row.title, undefined);
  });

  await t.test('persisted protected counterparts suppress source-only entries without hiding standalone sources', async () => {
    const fixtures = await pool.query(`INSERT INTO locator_slips(employee_id,slip_date,office,reason,status)
      VALUES ($1,CURRENT_DATE,'Fixture office','Linked fixture','approved'),
             ($1,CURRENT_DATE-1,'Fixture office','Standalone fixture','approved') RETURNING id`, [creator.id]);
    const [linked, standalone] = fixtures.rows;
    const saved = await document('restricted', { type: 'dtr', status: 'approved' });
    await pool.query("UPDATE docutracker_documents SET source_module='dtr',source_table='locator_slips',source_record_id=$2 WHERE id=$1",
      [saved.id, linked.id]);
    const { documents } = await workflow.listDocuments(pool, admin, { sourceModule: 'dtr', sourceTable: 'locator_slips' });
    assert.deepEqual(documents.map((row) => row.source_record_id), [standalone.id]);
    assert.equal(await workflow.canReadPersistedSourceCounterpart(pool, admin, 'dtr', 'locator_slips', linked.id), false);
    assert.equal(await workflow.canReadPersistedSourceCounterpart(pool, admin, 'dtr', 'locator_slips', standalone.id), true);
  });

  await t.test('physical receipt and notification redaction after losing View', async () => {
    for (const level of ['public', 'internal', 'confidential', 'restricted']) {
      const doc = await document(level, { reference: `OFFICIAL-${level}`, title: `Hidden paper ${level}` });
      await pool.query(`UPDATE docutracker_documents SET document_format='physical_and_digital',
        physical_page_count=3,physical_condition='intact',physical_condition_notes='private note',
        supporting_attachments_summary='private attachment' WHERE id=$1`, [doc.id]);
      const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_physical_handoffs
        (document_id,sending_user_id,sending_department_id,destination_department_id,status)
        VALUES ($1,$2,$3,$3,'awaiting_receipt') RETURNING id`, [doc.id, creator.id, office]);
      await pool.query('INSERT INTO docutracker_physical_handoff_receivers(handoff_id,user_id) VALUES ($1,$2)', [id, receiver.id]);
      await pool.query('UPDATE docutracker_documents SET physical_receipt_gate_handoff_id=$2 WHERE id=$1', [doc.id, id]);
      const token = randomUUID();
      await pool.query('INSERT INTO docutracker_document_qr_tokens(handoff_id,token_hash) VALUES ($1,$2)', [id, custody.hashToken(token)]);
      const reader = await pool.connect();
      try {
        await reader.query('BEGIN READ ONLY');
        const item = await custody.lookupHandoff(reader, receiver, { token });
        assert.equal(item.document_number, doc.document_number);
        assert.equal(Number(item.physical_page_count), 3);
        assert.equal(item.physical_condition, 'intact');
        assert.equal(item.combined_action_available, false);
        assert.equal(item.official_document_number, ['public', 'internal'].includes(level) ? doc.official_document_number : null);
        assert.doesNotMatch(JSON.stringify(item), /Hidden paper|private note|private attachment/);
        assert.deepEqual(await custody.searchPending(reader, receiver, { q: doc.title }), []);
        await reader.query('COMMIT');
      } finally { reader.release(); }
      const { rows: [{ id: noticeId }] } = await pool.query(`INSERT INTO docutracker_notifications
        (document_id,user_id,type,title,body) VALUES ($1,$2,'physical_receipt_pending',$3,$3) RETURNING id`,
      [doc.id, receiver.id, doc.title]);
      const [notice] = await listVisibleNotifications(pool, receiver, { onlyUnread: true, id: noticeId });
      assert.equal(notice.destination, 'physical_receipt');
      assert.equal(notice.document_id, undefined);
      assert.doesNotMatch(JSON.stringify(notice), /Hidden paper/);
      assert.equal((await pool.query('SELECT title FROM docutracker_notifications WHERE id=$1', [noticeId])).rows[0].title, doc.title);
      const receipt = { method: 'search', confirmedOriginalInHand: true, identityVerified: true, idempotencyKey: randomUUID() };
      if (level === 'restricted') {
        await pool.query(`INSERT INTO docutracker_receiving_exceptions
          (handoff_id,reported_by,problem,status,decided_by) VALUES ($1,$2,'no_qr','approved',$3)`,
        [id, receiver.id, admin.id]);
        receipt.method = 'exception';
        await assert.rejects(custody.confirmPhysicalReceipt(pool, receiver, doc.id, id, receipt),
          (error) => error.status === 409 && /sender must confirm/i.test(error.message));
        await custody.confirmRestrictedSender(pool, creator, id);
      }
      const confirmation = await custody.confirmPhysicalReceipt(pool, receiver, doc.id, id, receipt);
      assert.equal(confirmation.status, 'received');
      assert.equal(confirmation.also_approved, false);
      assert.equal(confirmation.content_redacted, true);
      const received = await get(doc.id);
      assert.equal(received.status, 'in_review');
      assert.equal(received.last_confirmed_physical_custodian_id, receiver.id);
      assert.equal(received.physical_receipt_gate_handoff_id, null);
    }
    const doc = await document('confidential', { owner: receiver });
    const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_notifications
      (document_id,user_id,type,title) VALUES ($1,$2,'assigned','Former access') RETURNING id`, [doc.id, receiver.id]);
    assert.equal((await listVisibleNotifications(pool, receiver, { id, onlyUnread: true })).length, 1);
    await permission(receiver, 'view', false);
    assert.deepEqual(await listVisibleNotifications(pool, receiver, { id, onlyUnread: true }), []);
    await permission(receiver, 'view', true);
  });

  await t.test('measured list, queue, report and notification performance on synthetic data', async (performanceTest) => {
    await pool.query(`INSERT INTO docutracker_documents
      (document_type,title,created_by,status,confidentiality_level,current_holder_id,current_step,workflow_version,deadline_time)
      SELECT $1,'Synthetic benchmark ' || n,$2,'in_review',
        CASE WHEN n % 2=0 THEN 'restricted' ELSE 'confidential' END,$3,1,1,now()-interval '1 hour'
      FROM generate_series(1,600) n`, [type, creator.id, current.id]);
    await pool.query(`INSERT INTO docutracker_notifications(document_id,user_id,type,title)
      SELECT id,$1,'assigned','Synthetic benchmark notice'
      FROM docutracker_documents WHERE title LIKE 'Synthetic benchmark %' LIMIT 450`, [outsider.id]);
    await pool.query(`INSERT INTO locator_slips(employee_id,slip_date,office,reason,status)
      SELECT $1,CURRENT_DATE-n,'Fixture office','Synthetic source benchmark','approved'
      FROM generate_series(1,200) n`, [creator.id]);
    await pool.query('ANALYZE docutracker_documents; ANALYZE docutracker_notifications; ANALYZE locator_slips');
    const traces = [];
    const plans = new Map();
    for (const [label, query] of [
      ['list', (db) => workflow.listDocuments(db, outsider, { type, limit: 25 })],
      ['search', (db) => workflow.listDocuments(db, outsider, { type, q: 'benchmark', limit: 25 })],
      ['reviewer list', (db) => workflow.listDocuments(db, current, { type, limit: 25 })],
      ['notifications', (db) => listVisibleNotifications(db, outsider, { onlyUnread: true, limit: 25 })],
      ['overdue report', async () => (await invoke('/documents-overdue', admin)).body],
      ['operations', async () => (await invoke('/document-operations', admin)).body],
      ['source merge', (db) => workflow.listDocuments(db, admin,
        { sourceModule: 'dtr', sourceTable: 'locator_slips', limit: 25 })],
    ]) {
      let queries = 0;
      const count = (sql, args = []) => {
        queries++;
        if (!plans.has(label) && /FROM docutracker_(?:documents|notifications) [dn]/.test(sql)) {
          plans.set(label, { sql, args });
        }
      };
      const db = { query(...args) { count(...args); return pool.query(...args); } };
      countRouteQuery = count;
      const started = performance.now();
      const result = await query(db).finally(() => { countRouteQuery = () => {}; });
      const elapsed = Math.round(performance.now() - started);
      const rows = Array.isArray(result) ? result : result.documents;
      if (label !== 'reviewer list') assert.equal(rows.some((row) => row.title?.startsWith('Synthetic benchmark')), false);
      traces.push({ label, elapsed, queries, rows: rows.length });
    }
    performanceTest.diagnostic(JSON.stringify(traces));
    for (const label of ['search', 'notifications', 'overdue report']) {
      const { sql, args } = plans.get(label);
      const { rows: [{ 'QUERY PLAN': [plan] }] } = await pool.query(
        'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sql, args,
      );
      performanceTest.diagnostic(JSON.stringify({
        label, postgresMs: plan['Execution Time'], nodes: plan.Plan['Node Type'],
        hits: plan.Plan['Shared Hit Blocks'], reads: plan.Plan['Shared Read Blocks'],
      }));
    }
  });
});
