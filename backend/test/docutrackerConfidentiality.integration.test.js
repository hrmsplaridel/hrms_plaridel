'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const workflow = require('../src/services/docutrackerWorkflowService');
const { PREFIX, lookupPhysicalTracking } = require('../src/services/docutrackerPhysicalRegistration');
const custody = require('../src/services/docutrackerPhysicalCustodyService');
const { listVisibleNotifications } = require('../src/services/docutrackerNotifications');
const { provisionPhaseBFixture } = require('./helpers/docutrackerPhaseBFixture');
const { prepareDisposableSigning, protectTransition, protectReceipt, protectPhysicalSignature,
  fixtureSigningAttempt } = require('./helpers/docutrackerDisposableSigning');
const physicalSigning = protectPhysicalSignature(require('../src/services/docutrackerPhysicalSignatureService'));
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

  await t.test('historical installer phases reject the current schema before obsolete DDL', async () => {
    const names = [
      'docutracker-install-core.sql',
      'docutracker-install-production-hardening-apply-once.sql',
      'docutracker-install-post-production-hardening.sql',
    ];
    const snapshot = async () => (await pool.query(`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid IN ('docutracker_documents'::regclass, 'docutracker_routing_records'::regclass,
        'docutracker_permissions'::regclass)
      ORDER BY conrelid, conname
    `)).rows;
    const before = await snapshot();
    for (const name of names) {
      const sql = await readFile(path.join(__dirname, '../scripts/migrations/docutracker', name), 'utf8');
      const firstSql = sql.match(/^\\set ON_ERROR_STOP on\r?\n(SET search_path = public, pg_temp;\s*DO \$\$[\s\S]*?END \$\$;)/m);
      assert.ok(firstSql, `Expected a fail-fast guard in ${name}`);
      await assert.rejects(pool.query(firstSql[1]), {
        code: 'P0001', message: /Historical DocuTracker (installer|phase)/,
      });
    }
    assert.deepEqual(await snapshot(), before);
    const release = await pool.query(`SELECT granted FROM docutracker_permissions
      WHERE role_id='hr' AND document_type='memo' AND action='release' AND user_id IS NULL`);
    assert.deepEqual(release.rows, [{ granted: true }]);
  });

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
  const authorizedCustody = protectReceipt(custody);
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

  await t.test('physical tracking QR and reprinting enforce access and do not record custody', async () => {
    for (const level of ['confidential', 'restricted']) {
      const body = {
        document_type: type, title: `Tracking fixture ${level}`,
        confidentiality_level: level, document_format: 'physical_only',
        physical_page_count: 1, physical_condition: 'intact', registration_acknowledged: true,
        official_document_number: `QR-${level}`, idempotency_key: `qr-fixture-${level}`,
      };
      const { document } = await workflow.registerExternalDocument(pool, creator, body);
      const payload = PREFIX + document.id;
      const label = await lookupPhysicalTracking(pool, creator, payload, { print: true });
      assert.deepEqual(label, { tracking_reference: document.document_number, qr_payload: payload });
      assert.deepEqual(await lookupPhysicalTracking(pool, creator, payload, { print: true }), label);
      assert.equal((await lookupPhysicalTracking(pool, creator, document.document_number)).id, document.id);
      assert.equal((await lookupPhysicalTracking(pool, creator, payload)).id, document.id);
      assert.equal(await lookupPhysicalTracking(pool, outsider, payload), null);
      assert.equal(await lookupPhysicalTracking(pool, creator, PREFIX + randomUUID()), null);
      assert.equal(await lookupPhysicalTracking(pool, creator, `${payload}x`), null);
      assert.equal(await lookupPhysicalTracking(pool, creator, randomUUID()), null);
      const { rows: [row] } = await pool.query(`SELECT file_path,
        (SELECT count(*)::int FROM docutracker_document_files WHERE document_id = d.id) AS files,
        (SELECT array_agg(event_type) FROM docutracker_custody_events WHERE document_id = d.id) AS events
        FROM docutracker_documents d WHERE id = $1`, [document.id]);
      assert.deepEqual(row, { file_path: null, files: 0, events: ['custody_registered'] });
    }
    const registered = await workflow.checkDuplicateOfficialNumber(pool, creator, { title: 'Tracking fixture confidential' });
    assert.equal(registered.match_count, 1);
    assert.equal((await workflow.checkDuplicateOfficialNumber(pool, outsider, { title: 'Tracking fixture confidential' })).match_count, 0);
  });

  await t.test('concurrent physical registrations serialize across distinct request keys', async () => {
    const body = {
      document_type: type, title: 'Concurrent tracking fixture', document_format: 'physical_only',
      physical_page_count: 1, physical_condition: 'intact', registration_acknowledged: true,
      official_document_number: 'TRACKING-CONCURRENT',
    };
    const keys = ['qr-race-a', 'qr-race-b'];
    const results = await Promise.allSettled(keys.map(idempotency_key =>
      workflow.registerExternalDocument(pool, creator, { ...body, idempotency_key })));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CONFLICT');
    const winnerIndex = results.findIndex(result => result.status === 'fulfilled');
    const winner = results[winnerIndex].value.document;
    const replay = await workflow.registerExternalDocument(pool, creator, {
      ...body, idempotency_key: keys[winnerIndex],
    });
    assert.equal(replay.document.id, winner.id);
    assert.equal(replay.idempotent_replay, true);
  });

  async function document(level, options = {}) {
    const { rows: [row] } = await pool.query(`INSERT INTO docutracker_documents
      (document_type,title,created_by,confidentiality_level,status,current_holder_id,current_step,
       workflow_version,official_document_number,originating_department_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9) RETURNING *`, [
      options.type || type, options.title || `Synthetic ${level}`, (options.owner || creator).id, level,
      options.status || 'in_review', options.currentStep === null ? null : current.id,
      options.currentStep === undefined ? 1 : options.currentStep, options.reference || null, office,
    ]);
    if (row.current_step && row.current_holder_id && ['in_review', 'returned', 'overdue', 'escalated'].includes(row.status)) {
      await pool.query(`INSERT INTO docutracker_routing_records (document_id,step_order,assignee_id,status)
        VALUES ($1,$2,$3,$4)`, [row.id, row.current_step, row.current_holder_id, row.status]);
    }
    return row;
  }
  async function setOccurrence(doc, id) {
    await pool.query(`WITH updated AS (
      UPDATE docutracker_documents SET current_step_occurrence_id=$2 WHERE id=$1
      RETURNING id,current_step
    )
    UPDATE docutracker_routing_records r SET occurrence_id=$2 FROM updated d
    WHERE r.document_id=d.id AND r.step_order=d.current_step`, [doc.id, id]);
  }
  const get = async (id) => (await pool.query('SELECT * FROM docutracker_documents WHERE id=$1', [id])).rows[0];
  const continuation = async (actor, doc) =>
    (await physicalSigning.getDocumentSignatureStatus(pool, actor, doc.id, { receiptContinuation: true }));
  async function openReceipt(doc, recipient) {
    await pool.query("UPDATE docutracker_documents SET document_format='physical_and_digital' WHERE id=$1", [doc.id]);
    const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_physical_handoffs
      (document_id,sending_user_id,sending_department_id,destination_department_id,status)
      VALUES ($1,$2,$3,$3,'awaiting_receipt') RETURNING id`, [doc.id, creator.id, office]);
    await pool.query('INSERT INTO docutracker_physical_handoff_receivers(handoff_id,user_id) VALUES ($1,$2)', [id, recipient.id]);
    await pool.query('UPDATE docutracker_documents SET physical_receipt_gate_handoff_id=$2 WHERE id=$1', [doc.id, id]);
    const request = { method: 'search', confirmedOriginalInHand: true, idempotencyKey: randomUUID() };
    return (extra = {}) => authorizedCustody.confirmPhysicalReceipt(pool, recipient, doc.id, id, { ...request, ...extra });
  }
  async function assertReceiptRecorded(doc, recipient) {
    const { rows } = await pool.query(`SELECT h.received_by, h.status FROM docutracker_custody_events e
      JOIN docutracker_physical_handoffs h ON h.id=e.handoff_id
      WHERE e.document_id=$1 AND e.event_type='receipt_confirmed'`, [doc.id]);
    assert.deepEqual(rows, [{ received_by: recipient.id, status: 'received' }]);
  }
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

  await t.test('tracking and match handlers return only authorized data', async () => {
    const { rows: [record] } = await pool.query(
      'SELECT id, document_number FROM docutracker_documents WHERE official_document_number = $1',
      ['QR-restricted'],
    );
    assert.ok(record);
    const lookup = '/documents/physical-tracking/lookup';
    const body = { tracking: PREFIX + record.id };
    const label = '/documents/:id/physical-tracking/label';
    assert.deepEqual((await invoke(lookup, creator, { method: 'post', body })).body, record);
    const denied = await invoke(lookup, outsider, { method: 'post', body });
    const unknown = await invoke(lookup, outsider, { method: 'post', body: { tracking: PREFIX + randomUUID() } });
    assert.equal(denied.code, 404);
    assert.equal(unknown.code, denied.code);
    assert.deepEqual(unknown.body, denied.body);
    const matches = '/documents/physical-registration/matches';
    const matchRequest = { method: 'post', body: { title: 'Tracking fixture restricted' } };
    assert.equal((await invoke(matches, creator, matchRequest)).body.match_count, 1);
    assert.equal((await invoke(matches, outsider, matchRequest)).body.match_count, 0);
    await permission(creator, 'download', false);
    try {
      assert.equal((await invoke(label, creator, { id: record.id })).code, 404);
      assert.equal((await invoke(lookup, creator, { method: 'post', body })).code, 200);
    } finally {
      await pool.query('DELETE FROM docutracker_permissions WHERE user_id=$1 AND document_type=$2 AND action=$3',
        [creator.id, type, 'download']);
    }
  });

  await t.test('creator, current reviewer, former actor, backup snapshot, signer, unrelated employee and administrator', async () => {
    for (const level of ['public', 'internal', 'confidential', 'restricted']) {
      const doc = await document(level);
      const { rows: [{ id }] } = await pool.query(`SELECT id FROM docutracker_routing_records
        WHERE document_id=$1 AND step_order=1`, [doc.id]);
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
    const delegatedReceipt = await openReceipt(conf, backup);
    assert.equal((await delegatedReceipt()).status, 'received');
    const delegate = (await continuation(backup, conf)).receipt_continuation;
    assert.deepEqual(delegate.actions, [{ action: 'approve', can_sign_in_app: false, acting_as_oic: true }]);
    assert.equal(await view(backup, await document('restricted', { currentStep: 2 })), false);
    assert.equal((await workflow.authorizeStepWorkflowAction(pool, { user: backup, document: restricted, action: 'forward' })).allowed, false);
    await pool.query(`INSERT INTO docutracker_document_history(document_id,actor_id,action,oic_designation_id,on_behalf_of_user_id)
      VALUES ($1,$2,'forwarded',$3,$4)`, [conf.id, backup.id, id, current.id]);
    await pool.query("UPDATE docutracker_oic_designations SET effective_end_at=now()-interval '1 minute' WHERE id=$1", [id]);
    for (const doc of [conf, restricted]) assert.equal(await view(backup, doc), false);
    await pool.query("UPDATE docutracker_oic_designations SET effective_end_at=now()+interval '1 hour',status='revoked',revoked_at=now(),revoked_by=$2 WHERE id=$1", [id, admin.id]);
    assert.equal(await view(backup, conf), false);
    await assert.rejects(authorizedWorkflow.transitionDocument(pool, backup, conf.id, 'approve', {
      expected_workflow_state: delegate.workflow_state,
    }), { code: 'FORBIDDEN' });
    await assertReceiptRecorded(conf, backup);
    await pool.query('UPDATE docutracker_oic_designation_scopes SET is_approved_active=false WHERE designation_id=$1', [id]);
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
      await assert.rejects(continuation(receiver, doc), { code: 'FORBIDDEN' });
      await assertReceiptRecorded(doc, receiver);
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

  const enrollment = require('../src/services/docutrackerSignatureEnrollmentService');
  const builder = require('../src/services/docutrackerDocumentBuilderService');
  const specimen = {
    image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    mime_type: 'image/png', source_type: 'drawn',
  };
  const authorized = async (user, url, body, action) => {
    const attempt = fixtureSigningAttempt(pool, user, { originalUrl: url, body }, action);
    await attempt.confirm();
    return attempt;
  };
  const fieldFor = async (doc, user) => (await pool.query(`INSERT INTO docutracker_signature_fields
    (document_id,assigned_signer_id,page_number,position_x,position_y,width,height)
    VALUES ($1,$2,1,.1,.2,.2,.1) RETURNING id`, [doc.id, user.id])).rows[0].id;

  await t.test('post-receipt actions use current policy, permissions and lock state', async () => {
    const policyType = 'receipt_policy_fixture';
    await pool.query('INSERT INTO docutracker_document_types(document_type,display_name,requires_release) VALUES ($1,$1,true)', [policyType]);
    for (const [index, policy] of ['none', 'in_app', 'physical', 'either', 'both'].entries()) {
      const version = index + 1;
      const [first, last] = steps.map((step) => ({
        ...step, signature_policy: policy, requires_signature: policy !== 'none',
        signature_evidence_policy: ['physical','either','both'].includes(policy) ? 'optional' : 'not_required',
      }));
      await pool.query(`INSERT INTO docutracker_routing_config_versions(document_type,version,steps,review_deadline_hours)
        VALUES ($1,$2,$3,24)`, [policyType, version, JSON.stringify([first, last])]);
      for (const step of [first, last]) {
        const { rows: [{id}] } = await pool.query(`INSERT INTO docutracker_workflow_steps
          (document_type,workflow_version,step_order,label,signature_policy,signature_evidence_policy)
          VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [policyType, version, step.step_order, step.label, policy, step.signature_evidence_policy]);
        await pool.query(`INSERT INTO docutracker_workflow_step_assignees(step_id,user_id,is_primary,backup_rank,allowed_actions)
          VALUES ($1,$2,true,NULL,$4),($1,$3,false,1,$4)`, [id, current.id, backup.id, step.allowed_actions]);
      }
      const doc = await document('confidential', { type: policyType, currentStep: policy === 'none' ? 1 : 2 });
      await pool.query('UPDATE docutracker_documents SET workflow_version=$2 WHERE id=$1', [doc.id, version]);
      const receive = await openReceipt(doc, current);
      assert.equal((await continuation(current, doc)).receipt_continuation, undefined);
      const receipts = await Promise.all([receive(), receive()]);
      assert.ok(receipts.every((receipt) => receipt.status === 'received' && receipt.also_approved === false));
      await assertReceiptRecorded(doc, current);
      await assert.rejects(continuation(backup, doc), { code: 'FORBIDDEN' });
      const status = await continuation(current, doc);
      assert.equal(status.signature_policy, policy);
      assert.deepEqual(status.receipt_continuation.actions.map(({action}) => action),
        policy === 'none' ? ['approve', 'forward'] : ['approve']);
      const guard = { expected_workflow_state: status.receipt_continuation.workflow_state };
      const transition = (action, extra = {}) => authorizedWorkflow.transitionDocument(pool, current, doc.id, action, { ...guard, ...extra });
      if (policy === 'none') {
        await permission(current, 'view', false, policyType);
        await assert.rejects(continuation(current, doc), { code: 'FORBIDDEN' });
        await assert.rejects(transition('forward'), { code: 'FORBIDDEN' });
        await permission(current, 'view', true, policyType);
        const results = await Promise.allSettled([transition('forward'), transition('approve')]);
        assert.equal(results.filter(({status: result}) => result === 'fulfilled').length, 1);
        assert.equal(results.find(({status: result}) => result === 'rejected').reason.code, 'CONFLICT');
        assert.equal((await get(doc.id)).current_step, 2);
        await assert.rejects(transition('approve'), { code: 'CONFLICT' });
      } else {
        assert.equal(status.satisfied, false);
        await assert.rejects(transition('approve'), /signature/i);
        assert.equal((await get(doc.id)).status, 'in_review');
        await assertReceiptRecorded(doc, current);
        if (policy === 'physical' || policy === 'either' || policy === 'both') {
          assert.equal(status.can_sign_and_approve, policy !== 'both');
          const signing = {
            ...guard, acknowledged_personal_signature: true,
            workflow_action: policy === 'both' ? 'standalone' : 'approve',
          };
          await assert.rejects(physicalSigning.recordPhysicalSignature(pool, current, doc.id, {
            ...signing, acknowledged_personal_signature: false,
          }), /personally signed|acknowledge/i);
          const recorded = await physicalSigning.recordPhysicalSignature(pool, current, doc.id, signing);
          assert.equal(recorded.transitioned, policy !== 'both');
          assert.equal(recorded.physical_signature.has_evidence, false);
        }
        if (policy === 'in_app' || policy === 'both') {
          const fresh = await continuation(current, doc);
          assert.equal(fresh.physical_completed, policy === 'both');
          const field = await fieldFor(doc, current);
          const payload = {
            expected_workflow_state: fresh.receipt_continuation.workflow_state,
            signature: { field_id: field, ...specimen },
          };
          const run = () => workflow.transitionDocument(pool, current, doc.id, 'approve', payload);
          const confirm = await authorized(current, `/documents/${doc.id}/transition`, { action: 'approve', ...payload }, run);
          await assertReceiptRecorded(doc, current);
          assert.equal((await get(doc.id)).status, 'in_review');
          await confirm.run();
        }
        assert.equal((await get(doc.id)).status, 'approved');
        assert.equal((await continuation(current, doc)).receipt_continuation, undefined);
        assert.equal((await get(doc.id)).released_at, null);
      }
      await assertReceiptRecorded(doc, current);
    }
    const combined = await document('internal', { currentStep: 2 });
    const receive = await openReceipt(combined, current);
    assert.equal((await receive({ alsoApprove: true, approvalAcknowledged: true, workflowVersion: 1 })).also_approved, true);
    assert.equal((await continuation(current, combined)).receipt_continuation, undefined);
    await assertReceiptRecorded(combined, current);
  });
  const signedFields = async (doc) => (await pool.query(`SELECT id,signed_by,signed_at,signature_asset_id,position_x,position_y
    FROM docutracker_signature_fields WHERE document_id=$1 ORDER BY id`, [doc.id])).rows;
  const signField = (doc, field, body = {}) => authorized(current, `/documents/${doc.id}/signature-fields/${field}/sign`,
    body, () => builder.signDocumentField(pool, current, doc.id, field, body));
  async function raceSupplementalWrite(user, doc, input, contenders) {
    let releaseWrite;
    const gate = new Promise((resolve) => { releaseWrite = resolve; });
    let enterWrite;
    const entered = new Promise((resolve) => { enterWrite = resolve; });
    const gatedPool = {
      query: (...args) => pool.query(...args),
      async connect() {
        const client = await pool.connect();
        return {
          async query(sql, params) {
            if (sql.includes('INSERT INTO docutracker_signature_fields')) {
              enterWrite(client.processID);
              await gate;
            }
            return client.query(sql, params);
          },
          release: () => client.release(),
        };
      },
    };
    const confirmation = await authorized(user, `/documents/${doc.id}/signature-fields/own`, input,
      () => builder.addOwnSignatureField(gatedPool, user, doc.id, input));
    const signing = confirmation.run();
    let pending = [];
    try {
      const pid = await Promise.race([entered, signing.then(() => assert.fail('Expected supplemental insert'))]);
      pending = contenders.map((action) => action());
      const competitors = Promise.allSettled(pending);
      let blocked = 0;
      for (let probe = 0; probe < 100 && blocked < pending.length; probe++) {
        blocked = (await pool.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND $1::int = ANY(pg_blocking_pids(pid))`, [pid])).rowCount;
        if (blocked < pending.length) await delay(10);
      }
      assert.equal(blocked, pending.length);
      releaseWrite();
      return { signed: await signing, outcomes: await competitors };
    } finally {
      releaseWrite();
      await Promise.allSettled([signing, ...pending]);
    }
  }
  async function activateSpecimen(replacement = false) {
    const body = { ...specimen, ...(replacement ? { request_reason: 'Identical specimen verification fixture' } : {}) };
    const attempt = await authorized(current, '/signature-enrollment', body, () => enrollment.submitEnrollment(pool, current, body));
    const pending = await attempt.run();
    return enrollment.verifyEnrollment(pool, admin, pending.id, { verification_method: 'in_person_id' });
  }

  await t.test('strict signing consumes one real proof and rejects changed fields, content, occurrence and identical-image replacement', async () => {
    await permission(admin, 'verify_signature_enrollment', true, '*');
    await enrollment.updateEnrollmentSettings(pool, admin, { enforcement_mode: 'enforce', allow_uploaded_enrollment: false });
    const first = await activateSpecimen();
    const doc = await document('internal');
    const field = await fieldFor(doc, current);
    const secondField = await fieldFor(doc, current);
    const signedBefore = await signedFields(doc);
    const stale = await signField(doc, field);
    const originalUrl = stale.req.originalUrl;
    stale.req.originalUrl = `/documents/${doc.id}/signature-fields/${secondField}/sign`;
    await assert.rejects(stale.run(), { code: 'FORBIDDEN' });
    stale.req.originalUrl = originalUrl;
    await pool.query(`INSERT INTO docutracker_routing_config_versions (document_type,version,steps,review_deadline_hours)
      VALUES ($1,2,$2::jsonb,24)`, [type, JSON.stringify(steps)]);
    const { rows: [{ id: replacementStep }] } = await pool.query(`INSERT INTO docutracker_workflow_steps
      (document_type,workflow_version,step_order,label,assignee_source)
      VALUES ($1,2,1,'Replacement published fixture step','specific_users') RETURNING id`, [type]);
    await pool.query(`INSERT INTO docutracker_workflow_step_assignees (step_id,user_id,is_primary,allowed_actions)
      VALUES ($1,$2,true,ARRAY['approve','forward'])`, [replacementStep, current.id]);
    await pool.query('UPDATE docutracker_documents SET workflow_version=2 WHERE id=$1', [doc.id]);
    await assert.rejects(stale.run(), { code: 'FORBIDDEN' });
    await pool.query('UPDATE docutracker_documents SET workflow_version=1 WHERE id=$1', [doc.id]);
    await pool.query('UPDATE docutracker_documents SET title=$2 WHERE id=$1', [doc.id, 'Changed signed content']);
    await assert.rejects(stale.run(), { code: 'FORBIDDEN' });
    await pool.query('UPDATE docutracker_documents SET title=$2 WHERE id=$1', [doc.id, doc.title]);
    await setOccurrence(doc, randomUUID());
    await assert.rejects(stale.run(), { code: 'FORBIDDEN' });
    assert.deepEqual(await signedFields(doc), signedBefore);

    const olderEnrollment = await signField(doc, field);
    const replacement = await activateSpecimen(true);
    assert.notEqual(first.id, replacement.id);
    await assert.rejects(olderEnrollment.run(), { code: 'FORBIDDEN' });
    const attempts = await signField(doc, field);
    const outcomes = await Promise.allSettled([attempts.run(), attempts.run()]);
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
    assert.equal(outcomes.find((outcome) => outcome.status === 'rejected').reason.code, 'CONFLICT');
    const after = await signedFields(doc);
    assert.equal(after.filter((row) => row.signed_at).length, 1);
    assert.equal(after.find((row) => row.id === field).signature_asset_id, replacement.asset_id);
    assert.equal((await invoke('/documents/:id/signature-fields/:fieldId/position', current, {
      id: doc.id, method: 'patch', body: { position_x: .9, position_y: .5 },
    })).code, 409);
    assert.deepEqual(await signedFields(doc), after);

    // Pause the real write after it has consumed authorization and locked the
    // employee, then verify the independent verifier is waiting in PostgreSQL.
    const racedDoc = await document('internal');
    const racedField = await fieldFor(racedDoc, current);
    let allowWrite;
    const writeGate = new Promise((resolve) => { allowWrite = resolve; });
    let reachedWrite;
    const writeStarted = new Promise((resolve) => { reachedWrite = resolve; });
    const gatedPool = {
      query: (...args) => pool.query(...args),
      async connect() {
        const client = await pool.connect();
        return {
          async query(sql, params) {
            if (sql.includes('UPDATE docutracker_signature_fields SET')) {
              reachedWrite(client.processID);
              await writeGate;
            }
            return client.query(sql, params);
          },
          release: () => client.release(),
        };
      },
    };
    const race = await authorized(current, `/documents/${racedDoc.id}/signature-fields/${racedField}/sign`, {},
      () => builder.signDocumentField(gatedPool, current, racedDoc.id, racedField, {}));
    const signingResult = race.run();
    let revocationResult;
    try {
      const signingPid = await Promise.race([writeStarted, signingResult.then(() => assert.fail('Expected blocked write'))]);
      revocationResult = enrollment.revokeEnrollment(pool, admin, replacement.id, { revocation_reason: 'Concurrent fixture revocation' });
      let blocked = false;
      for (let probe = 0; probe < 100 && !blocked; probe++) {
        blocked = (await pool.query(`SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND $1::int = ANY(pg_blocking_pids(pid))`, [signingPid])).rowCount > 0;
        if (!blocked) await delay(10);
      }
      assert.equal(blocked, true, 'the verifier must wait for the signing transaction to release the employee lock');
    } finally {
      allowWrite();
      await Promise.all([signingResult, revocationResult]);
    }
    const [racedSignature] = await signedFields(racedDoc);
    assert.equal(racedSignature.signature_asset_id, replacement.asset_id);
    const unchanged = await signedFields(doc);
    assert.deepEqual(unchanged, after);
  });

  await t.test('own-field confirmation is stable and step evidence does not carry forward or through a return', async () => {
    await activateSpecimen();
    const requiredSteps = steps.map((step) => ({ ...step, signature_policy: 'in_app', requires_signature: true }));
    await pool.query(`UPDATE docutracker_routing_config_versions SET steps=$2::jsonb WHERE document_type=$1 AND version=1`,
      [type, JSON.stringify(requiredSteps)]);
    await pool.query(`UPDATE docutracker_workflow_steps SET signature_policy='in_app' WHERE document_type=$1 AND workflow_version=1`, [type]);
    const doc = await document('internal');
    const placement = { page_number: 1, position_x: .1, position_y: .2, width: .2, height: .1 };
    const own = await authorized(current, `/documents/${doc.id}/signature-fields/own`, placement,
      () => builder.addOwnSignatureField(pool, current, doc.id, placement));
    assert.deepEqual(await signedFields(doc), []);
    placement.position_x = .3;
    await assert.rejects(own.run(), { code: 'FORBIDDEN' });
    assert.deepEqual(await signedFields(doc), []);
    placement.position_x = .1;
    await own.run();
    const first = await get(doc.id);
    assert.equal(await workflow.hasUserSignedDocument(pool, { document: first, userId: current.id }), true);
    const prior = await signedFields(doc);
    await authorizedWorkflow.transitionDocument(pool, current, doc.id, 'forward', {});
    const next = await get(doc.id);
    assert.notEqual(next.current_step_occurrence_id, first.current_step_occurrence_id);
    assert.equal(await workflow.hasUserSignedDocument(pool, { document: next, userId: current.id }), false);
    await assert.rejects(authorizedWorkflow.transitionDocument(pool, current, doc.id, 'approve', {}), /requires your signature/);
    await authorizedWorkflow.transitionDocument(pool, current, doc.id, 'return', { remarks: 'Return fixture' });
    const returned = await get(doc.id);
    assert.notEqual(returned.current_step_occurrence_id, first.current_step_occurrence_id);
    assert.equal(await workflow.hasUserSignedDocument(pool, { document: returned, userId: current.id }), false);
    assert.deepEqual(await signedFields(doc), prior);

    await authorizedWorkflow.transitionDocument(pool, current, doc.id, 'forward', {
      signature: { ...placement, position_x: .5 },
    });
    const completed = await authorizedWorkflow.transitionDocument(pool, current, doc.id, 'approve', {
      signature: { ...placement, position_y: .5 },
    });
    assert.equal(completed.status, 'approved');
    const history = await signedFields(doc);
    assert.equal(history.length, 3);
    assert.deepEqual(history.find((field) => field.id === prior[0].id), prior[0]);

    const revokeDoc = await document('internal');
    const revokeField = await fieldFor(revokeDoc, current);
    const receive = await openReceipt(revokeDoc, current);
    assert.equal((await receive()).status, 'received');
    const payload = {
      expected_workflow_state: (await continuation(current, revokeDoc)).receipt_continuation.workflow_state,
      signature: { field_id: revokeField },
    };
    const revokedProof = await authorized(current, `/documents/${revokeDoc.id}/transition`,
      { action: 'forward', ...payload }, () => workflow.transitionDocument(pool, current, revokeDoc.id, 'forward', payload));
    await enrollment.revokeEnrollment(pool, admin, (await enrollment.getMyEnrollmentState(pool, current)).active.id,
      { revocation_reason: 'Fixture authorization revocation' });
    await assert.rejects(revokedProof.run(), /signature|authorization|enrollment/i);
    assert.equal((await signedFields(revokeDoc))[0].signed_at, null);
    assert.equal((await get(revokeDoc.id)).current_step, 1);
    await assertReceiptRecorded(revokeDoc, current);
  });

  await t.test('delegated own-field signing in warn mode uses its own specimen and rejects expired or revoked scope', async () => {
    await enrollment.updateEnrollmentSettings(pool, admin, { enforcement_mode: 'warn', allow_uploaded_enrollment: false });
    const memo = await document('internal', { type: 'memo', status: 'approved' });
    const { rows: [{ id: designation }] } = await pool.query(`INSERT INTO docutracker_oic_designations
      (primary_user_id,alternate_user_id,acting_title,reason,effective_start_at,effective_end_at,
       allowed_actions,memo_source,memo_number,memo_date,memo_document_id,status,submitted_by,verified_by,verified_at)
      VALUES ($1,$2,'Fixture alternate','Fixture signing',now()-interval '1 hour',now()+interval '1 hour',
        ARRAY['sign_in_app','approve','forward'],'docutracker_document','FIXTURE-SIGN',CURRENT_DATE,$3,'approved',$4,$5,now())
      RETURNING id`, [current.id, backup.id, memo.id, creator.id, admin.id]);
    await pool.query(`INSERT INTO docutracker_oic_designation_scopes
      (designation_id,primary_user_id,document_type,signatory_role,scope_type,workflow_version,
       workflow_step_id,step_order_snapshot,step_label_snapshot,effective_range,is_approved_active)
      VALUES ($1,$2,$3,$4,'workflow_step',1,$5,1,'Fixture step 1',tstzrange(now()-interval '1 hour',now()+interval '1 hour'),true)`,
    [designation, current.id, type, `workflow_step:${stepIds[0]}`, stepIds[0]]);
    const doc = await document('internal');
    const placement = { page_number: 1, position_x: .1, position_y: .2, width: .2, height: .1 };
    const add = () => builder.addOwnSignatureField(pool, backup, doc.id, placement);
    await assert.rejects(add(), /verified active personal signature/i);
    const enroll = await authorized(backup, '/signature-enrollment', specimen,
      () => enrollment.submitEnrollment(pool, backup, specimen));
    const pending = await enroll.run();
    const active = await enrollment.verifyEnrollment(pool, admin, pending.id, { verification_method: 'in_person_id' });
    const action = await authorized(backup, `/documents/${doc.id}/signature-fields/own`, placement, add);
    assert.deepEqual(await signedFields(doc), []);
    await action.run();
    const [signed] = await signedFields(doc);
    assert.equal(signed.signed_by, backup.id);
    assert.equal(signed.signature_asset_id, active.asset_id);

    const next = await document('internal');
    const alternate = await authorized(backup, `/documents/${next.id}/signature-fields/own`, placement,
      () => builder.addOwnSignatureField(pool, backup, next.id, placement));
    await pool.query("UPDATE docutracker_oic_designations SET effective_end_at=now()-interval '1 minute' WHERE id=$1", [designation]);
    await assert.rejects(alternate.run(), /expired|authorized|designation/i);
    await pool.query("UPDATE docutracker_oic_designations SET status='revoked',revoked_at=now(),revoked_by=$2 WHERE id=$1", [designation, admin.id]);
    await assert.rejects(alternate.run(), /revoked|authorized|designation/i);
    assert.deepEqual(await signedFields(next), []);
    assert.deepEqual(await signedFields(doc), [signed]);
  });

  await t.test('supplemental Purchase Request signs once per occurrence and preserves historical fields and receipts', async () => {
    const documentType = 'purchaseRequest';
    const signatureSteps = steps.map((step) => ({ ...step, signature_policy: 'in_app', requires_signature: true }));
    await pool.query(`INSERT INTO docutracker_routing_config_versions(document_type,version,steps,review_deadline_hours)
      VALUES ($1,99,$2::jsonb,24)`, [documentType, JSON.stringify(signatureSteps)]);
    for (const step of signatureSteps) {
      const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_workflow_steps
        (document_type,workflow_version,step_order,label,assignee_source,signature_policy)
        VALUES ($1,99,$2,$3,'specific_users','in_app') RETURNING id`, [documentType, step.step_order, step.label]);
      await pool.query(`INSERT INTO docutracker_workflow_step_assignees(step_id,user_id,is_primary,backup_rank,allowed_actions)
        VALUES ($1,$2,true,NULL,$4),($1,$3,false,1,$4)`, [id, current.id, backup.id, step.allowed_actions]);
    }
    await activateSpecimen();
    const doc = await document('internal', { type: documentType, status: 'returned' });
    const occurrence = randomUUID();
    await pool.query('UPDATE docutracker_documents SET workflow_version=99 WHERE id=$1', [doc.id]);
    await setOccurrence(doc, occurrence);
    const field = await fieldFor(doc, current);
    await pool.query("UPDATE docutracker_signature_fields SET label='Requested by' WHERE id=$1", [field]);
    const snapshot = async () => (await pool.query('SELECT * FROM docutracker_signature_fields WHERE id=$1', [field])).rows[0];
    const receipts = async () => (await pool.query(`SELECT sealed_manifest FROM signature_integrity_receipts
      WHERE sealed_manifest #>> '{payload,slot}'=$1`, [field])).rows;
    const input = { supplemental_original_field_id: field };
    const url = `/documents/${doc.id}/signature-fields/own`;
    const own = () => builder.addOwnSignatureField(pool, current, doc.id, input);
    assert.equal((await builder.getDocumentBuilder(pool, current, doc.id)).supplemental_sign_off, null);
    await assert.rejects(own(), /unfulfilled/);
    await (await signField(doc, field)).run();
    const original = await snapshot();
    const originalReceipts = await receipts();
    const nextOccurrence = randomUUID();
    await setOccurrence(doc, nextOccurrence);
    const preview = await builder.getDocumentBuilder(pool, current, doc.id);
    assert.equal(preview.supplemental_sign_off.original_field_id, field);
    assert.deepEqual(preview.supplemental_signatures, []);
    await assert.rejects(builder.addOwnSignatureField(pool, backup, doc.id, input));
    await permission(current, 'view', false, documentType);
    await assert.rejects(own(), { code: 'FORBIDDEN' });
    await permission(current, 'view', true, documentType);
    const stale = await authorized(current, url, input, own);
    await setOccurrence(doc, randomUUID());
    await assert.rejects(stale.run(), { code: 'FORBIDDEN' });
    const currentProof = await authorized(current, url, input, own);
    assert.equal((await signedFields(doc)).length, 1, 'GET and confirmation must not insert an annex field');
    let successor = await activateSpecimen(true);
    await assert.rejects(currentProof.run(), { code: 'FORBIDDEN' });
    const freshProof = await authorized(current, url, input, own);
    const attempts = await Promise.allSettled([freshProof.run(), freshProof.run()]);
    assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1);
    const [completed] = attempts.filter((result) => result.status === 'fulfilled');
    assert.equal(completed.value.supplemental_sign_off, null);
    assert.equal(completed.value.supplemental_signatures.length, 1);
    assert.equal(completed.value.supplemental_signatures[0].integrity_status, 'verified');
    assert.deepEqual(await snapshot(), original);
    assert.deepEqual(await receipts(), originalReceipts);
    assert.equal((await signedFields(doc)).length, 2);

    await setOccurrence(doc, randomUUID());
    const transition = { signature: input };
    const signAndForward = await authorized(current, `/documents/${doc.id}/transition`, { action: 'forward', ...transition },
      () => workflow.transitionDocument(pool, current, doc.id, 'forward', transition));
    assert.equal((await signAndForward.run()).current_step, 2);
    assert.equal((await signedFields(doc)).length, 3);
    assert.deepEqual(await snapshot(), original);
    assert.deepEqual(await receipts(), originalReceipts);

    const delegated = await document('internal', { type: documentType, status: 'returned' });
    await pool.query('UPDATE docutracker_documents SET workflow_version=99 WHERE id=$1', [delegated.id]);
    await setOccurrence(delegated, randomUUID());
    const delegatedField = await fieldFor(delegated, current);
    await pool.query("UPDATE docutracker_signature_fields SET label='Requested by' WHERE id=$1", [delegatedField]);
    await (await signField(delegated, delegatedField)).run();
    await setOccurrence(delegated, randomUUID());
    const memo = await document('restricted', { type: 'memo', status: 'approved' });
    const { rows: [{ id: designation }] } = await pool.query(`INSERT INTO docutracker_oic_designations
      (primary_user_id,alternate_user_id,acting_title,reason,effective_start_at,effective_end_at,
       allowed_actions,memo_source,memo_number,memo_date,memo_document_id,status,submitted_by,verified_by,verified_at)
      VALUES ($1,$2,'Acting Procurement Officer','Fixture supplemental delegation',now()-interval '1 hour',now()+interval '1 hour',
        ARRAY['sign_in_app','approve','forward'],'docutracker_document','FIXTURE-SUPP',CURRENT_DATE,$3,'approved',$4,$5,now())
      RETURNING id`, [current.id, backup.id, memo.id, creator.id, admin.id]);
    await pool.query(`INSERT INTO docutracker_oic_designation_scopes
      (designation_id,primary_user_id,document_type,signatory_role,scope_type,workflow_version,
       workflow_step_id,step_order_snapshot,step_label_snapshot,effective_range,is_approved_active)
      SELECT $1,$2,$3,'workflow_step:' || id::text,'workflow_step',99,id,1,label,
        tstzrange(now()-interval '1 hour',now()+interval '1 hour'),true
      FROM docutracker_workflow_steps WHERE document_type=$3 AND workflow_version=99 AND step_order=1`, [designation, current.id, documentType]);
    const delegatedInput = { supplemental_original_field_id: delegatedField };
    const delegatedUrl = `/documents/${delegated.id}/signature-fields/own`;
    const delegatedAction = () => builder.addOwnSignatureField(pool, backup, delegated.id, delegatedInput);
    const expired = await authorized(backup, delegatedUrl, delegatedInput, delegatedAction);
    const completedDelegation = await (await authorized(backup, delegatedUrl, delegatedInput, delegatedAction)).run();
    assert.equal(completedDelegation.supplemental_signatures[0].acting_capacity, 'Acting Procurement Officer');
    assert.equal(completedDelegation.supplemental_signatures[0].memo_reference, null);
    const newSignature = (await signedFields(delegated)).find((row) => row.id !== delegatedField);
    assert.equal(newSignature.signed_by, backup.id);
    await setOccurrence(delegated, randomUUID());
    const revoked = await authorized(backup, delegatedUrl, delegatedInput, delegatedAction);
    await pool.query("UPDATE docutracker_oic_designations SET effective_end_at=now()-interval '1 minute' WHERE id=$1", [designation]);
    await assert.rejects(expired.run());
    await assert.rejects(revoked.run());
    await pool.query("UPDATE docutracker_oic_designations SET effective_end_at=now()+interval '1 hour' WHERE id=$1", [designation]);
    const oicRace = await raceSupplementalWrite(backup, delegated, delegatedInput, [() =>
      pool.query("UPDATE docutracker_oic_designations SET status='revoked',revoked_at=now(),revoked_by=$2 WHERE id=$1", [designation, admin.id]),
    ]);
    assert.equal(oicRace.outcomes[0].status, 'fulfilled');
    await assert.rejects(revoked.run());
    assert.equal((await signedFields(delegated)).length, 3);
    await setOccurrence(delegated, randomUUID());
    const replacementInput = { ...specimen, request_reason: 'Fixture concurrent enrollment replacement' };
    const replacement = await (await authorized(current, '/signature-enrollment', replacementInput,
      () => enrollment.submitEnrollment(pool, current, replacementInput))).run();
    const enrollmentRace = await raceSupplementalWrite(current, delegated, delegatedInput, [
      () => enrollment.verifyEnrollment(pool, admin, replacement.id, { verification_method: 'in_person_id' }),
      () => authorizedWorkflow.transitionDocument(pool, current, delegated.id, 'forward', { signature: delegatedInput }),
    ]);
    assert.equal(enrollmentRace.outcomes[0].status, 'fulfilled');
    successor = enrollmentRace.outcomes[0].value;
    assert.equal(enrollmentRace.outcomes[1].status, 'rejected');
    assert.equal((await get(delegated.id)).current_step, 1);
    assert.equal((await signedFields(delegated)).length, 4);
    await setOccurrence(delegated, randomUUID());
    const toRevoke = await authorized(current, `/documents/${delegated.id}/signature-fields/own`, delegatedInput,
      () => builder.addOwnSignatureField(pool, current, delegated.id, delegatedInput));
    const revocationRace = await raceSupplementalWrite(current, delegated, delegatedInput, [
      () => enrollment.revokeEnrollment(pool, admin, successor.id, { revocation_reason: 'Fixture supplemental revocation' }),
    ]);
    assert.equal(revocationRace.outcomes[0].status, 'fulfilled');
    await setOccurrence(delegated, randomUUID());
    await assert.rejects(toRevoke.run(), { code: 'CONFLICT' });
    assert.equal((await signedFields(delegated)).length, 5);
  });

  await t.test('returned Memorandum supplemental approval rolls back field, event and receipt on a failed transition', async () => {
    await pool.query("UPDATE users SET is_active=false WHERE role='mayor' AND is_active=true");
    const mayor = await person('mayor');
    await prepareDisposableSigning(pool, { baselineInstalled: true });
    const submission = await authorized(mayor, '/signature-enrollment', specimen,
      () => enrollment.submitEnrollment(pool, mayor, specimen));
    const pending = await submission.run();
    await enrollment.verifyEnrollment(pool, admin, pending.id, { verification_method: 'in_person_id' });
    const memoSteps = [{ ...steps[0], user_ids: [mayor.id], signature_policy: 'in_app', requires_signature: true }];
    await pool.query(`INSERT INTO docutracker_routing_config_versions(document_type,version,steps,review_deadline_hours)
      VALUES ('memo',99,$1::jsonb,24)`, [JSON.stringify(memoSteps)]);
    const { rows: [{ id: stepId }] } = await pool.query(`INSERT INTO docutracker_workflow_steps
      (document_type,workflow_version,step_order,label,assignee_source,signature_policy)
      VALUES ('memo',99,1,'Mayor approval','specific_users','in_app') RETURNING id`);
    await pool.query(`INSERT INTO docutracker_workflow_step_assignees(step_id,user_id,is_primary,allowed_actions)
      VALUES ($1,$2,true,ARRAY['approve'])`, [stepId, mayor.id]);
    const doc = await document('internal', { type: 'memo', status: 'returned' });
    await pool.query('UPDATE docutracker_documents SET workflow_version=99,current_holder_id=$2 WHERE id=$1', [doc.id, mayor.id]);
    await pool.query('UPDATE docutracker_routing_records SET assignee_id=$2 WHERE document_id=$1', [doc.id, mayor.id]);
    await setOccurrence(doc, randomUUID());
    const field = await fieldFor(doc, mayor);
    await pool.query("UPDATE docutracker_signature_fields SET label='Approved by' WHERE id=$1", [field]);
    await (await authorized(mayor, `/documents/${doc.id}/signature-fields/${field}/sign`, {},
      () => builder.signDocumentField(pool, mayor, doc.id, field, {}))).run();
    const earlierOccurrence = (await get(doc.id)).current_step_occurrence_id;
    await setOccurrence(doc, null);
    const receive = await openReceipt(doc, mayor);
    assert.equal((await receive()).status, 'received');
    const nextAction = (await continuation(mayor, doc)).receipt_continuation;
    assert.deepEqual(nextAction.actions.map(({action}) => action), ['approve']);
    assert.equal((await builder.getDocumentBuilder(pool, mayor, doc.id)).supplemental_sign_off.original_field_id, field);
    const before = await signedFields(doc);
    const originalReceipt = () => pool.query(`SELECT subject_key,sealed_manifest FROM signature_integrity_receipts
      WHERE sealed_manifest #>> '{payload,slot}'=$1`, [field]).then(({ rows }) => rows);
    const preservedReceipt = await originalReceipt();
    assert.equal(preservedReceipt.length, 1);
    assert.equal(await workflow.hasUserSignedDocument(pool, { document: await get(doc.id), userId: mayor.id }), false);
    const evidenceCounts = async () => (await pool.query(`SELECT
      (SELECT count(*) FROM docutracker_signature_enrollment_events WHERE document_id=$1::uuid) AS events,
      (SELECT count(*) FROM signature_integrity_receipts WHERE sealed_manifest #>> '{payload,record_id}'=$1::uuid::text) AS receipts`, [doc.id])).rows[0];
    const evidenceBefore = await evidenceCounts();
    const payload = { expected_workflow_state: nextAction.workflow_state,
      signature: { supplemental_original_field_id: field } };
    const approval = await authorized(mayor, `/documents/${doc.id}/transition`, { action: 'approve', ...payload },
      () => workflow.transitionDocument(pool, mayor, doc.id, 'approve', payload));
    assert.equal((await get(doc.id)).current_step_occurrence_id, null);
    await pool.query(`CREATE FUNCTION fixture_block_supplemental_approval() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.status='approved' AND OLD.status='returned' THEN RAISE EXCEPTION 'fixture aborted approval'; END IF;
      RETURN NEW; END $$;
      CREATE TRIGGER fixture_block_supplemental_approval BEFORE UPDATE ON docutracker_documents
      FOR EACH ROW EXECUTE FUNCTION fixture_block_supplemental_approval()`);
    try {
      await assert.rejects(approval.run());
      assert.deepEqual(await signedFields(doc), before);
      assert.deepEqual(await evidenceCounts(), evidenceBefore);
      assert.equal((await get(doc.id)).status, 'returned');
      assert.equal((await get(doc.id)).current_step_occurrence_id, null);
      await assertReceiptRecorded(doc, mayor);
    } finally {
      await pool.query('DROP TRIGGER fixture_block_supplemental_approval ON docutracker_documents; DROP FUNCTION fixture_block_supplemental_approval()');
    }
    assert.equal((await approval.run()).status, 'approved');
    await assertReceiptRecorded(doc, mayor);
    const finalized = await get(doc.id);
    assertAlignedVisit(await occurrence(doc.id), 1);
    assert.notEqual(finalized.current_step_occurrence_id, earlierOccurrence);
    assert.equal((await signedFields(doc)).length, 2);
    assert.deepEqual((await signedFields(doc)).find((row) => row.id === field), before[0]);
    assert.deepEqual(await originalReceipt(), preservedReceipt);
  });

  async function publishedFixture(documentType, version, reviewers) {
    const versionSteps = reviewers.map((reviewer, index) => ({
      ...steps[0], step_order: index + 1, user_ids: [reviewer.id],
    }));
    await pool.query(`INSERT INTO docutracker_routing_config_versions
      (document_type,version,steps,review_deadline_hours) VALUES ($1,$2,$3,24)`,
    [documentType, version, JSON.stringify(versionSteps)]);
    for (const step of versionSteps) {
      const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_workflow_steps
        (document_type,workflow_version,step_order,label,assignee_source)
        VALUES ($1,$2,$3,$4,'specific_users') RETURNING id`,
      [documentType, version, step.step_order, step.label]);
      await pool.query(`INSERT INTO docutracker_workflow_step_assignees
        (step_id,user_id,is_primary,allowed_actions) VALUES ($1,$2,true,$3)`,
      [id, step.user_ids[0], step.allowed_actions]);
    }
  }

  async function occurrence(documentId) {
    const { rows: [row] } = await pool.query(`SELECT d.current_step, d.current_step_occurrence_id AS document_occurrence,
      r.occurrence_id AS routing_occurrence FROM docutracker_documents d
      LEFT JOIN docutracker_routing_records r ON r.document_id=d.id AND r.step_order=d.current_step
      WHERE d.id=$1`, [documentId]);
    return row;
  }

  function assertAlignedVisit(row, step, previous) {
    assert.equal(row.current_step, step);
    assert.ok(row.document_occurrence);
    assert.equal(row.document_occurrence, row.routing_occurrence);
    if (previous) assert.notEqual(row.document_occurrence, previous.document_occurrence);
  }

  const activeMayor = async () => ({
    id: (await pool.query(`SELECT id FROM users WHERE role='mayor' AND is_active=true
      AND email LIKE '%@fixture.invalid' ORDER BY created_at DESC LIMIT 1`)).rows[0].id,
    role: 'mayor',
  });

  await t.test('native and external submission, Forward, intermediate Approve, Return and Admin Recovery align occurrences', async () => {
    const mayor = await activeMayor();
    await publishedFixture('memo', 100, [current, current, mayor]);
    await publishedFixture('purchaseRequest', 100, [current, current, current]);
    for (const documentType of ['memo', 'purchaseRequest']) {
      await permission(creator, 'create_draft', true, documentType);
      await permission(creator, 'submit', true, documentType);
      const doc = await workflow.createDocument(pool, creator, {
        document_type: documentType, title: 'Synthetic occurrence regression',
      });
      assert.deepEqual(await occurrence(doc.id), {
        current_step: null, document_occurrence: null, routing_occurrence: null,
      });
      await workflow.transitionDocument(pool, creator, doc.id, 'submit');
      const submitted = await occurrence(doc.id);
      assertAlignedVisit(submitted, 1);
      await authorizedWorkflow.transitionDocument(pool, current, doc.id, 'forward', {});
      const forwarded = await occurrence(doc.id);
      assertAlignedVisit(forwarded, 2, submitted);
      await workflow.transitionDocument(pool, current, doc.id, 'return', { remarks: 'Synthetic revisit' });
      const returned = await occurrence(doc.id);
      assertAlignedVisit(returned, 1, forwarded);
      await authorizedWorkflow.transitionDocument(pool, current, doc.id, 'approve', {});
      const approved = await occurrence(doc.id);
      assertAlignedVisit(approved, 2, returned);
      await workflow.recoverDocumentAssignment(pool, admin, doc.id, {
        current_holder_id: current.id, remarks: 'Synthetic authorized reassignment',
      });
      assertAlignedVisit(await occurrence(doc.id), 2, approved);
    }
    const { document: external } = await workflow.registerExternalDocument(pool, creator, {
      document_type: 'purchaseRequest', title: 'Synthetic external occurrence',
      document_format: 'physical_only', registration_acknowledged: true,
      physical_page_count: 1, physical_condition: 'intact',
    });
    assert.equal((await occurrence(external.id)).document_occurrence, null);
    await workflow.transitionDocument(pool, creator, external.id, 'submit');
    assertAlignedVisit(await occurrence(external.id), 1);
  });

  async function legacyMemo(reviewer, version) {
    const doc = await document('internal', { type: 'memo' });
    await pool.query(`UPDATE docutracker_documents SET workflow_version=$2,current_holder_id=$3 WHERE id=$1`,
      [doc.id, version, reviewer.id]);
    await pool.query('UPDATE docutracker_routing_records SET assignee_id=$2 WHERE document_id=$1', [doc.id, reviewer.id]);
    return doc;
  }

  await t.test('legacy Memorandum initializes one aligned occurrence across a challenge and concurrent signing', async () => {
    const mayor = await activeMayor();
    const doc = await legacyMemo(mayor, 99);
    const field = await fieldFor(doc, mayor);
    await pool.query("UPDATE docutracker_signature_fields SET label='Approved by' WHERE id=$1", [field]);
    const input = {};
    const confirm = await authorized(mayor, `/documents/${doc.id}/signature-fields/${field}/sign`, input,
      () => builder.signDocumentField(pool, mayor, doc.id, field, input));
    assert.equal((await occurrence(doc.id)).document_occurrence, null);
    assert.equal((await occurrence(doc.id)).routing_occurrence, null);
    assert.equal((await signedFields(doc))[0].signed_at, null);
    const results = await Promise.allSettled([confirm.run(), confirm.run()]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    const row = await occurrence(doc.id);
    assertAlignedVisit(row, 1);
    assert.equal(await workflow.hasUserSignedDocument(pool, { document: await get(doc.id), userId: mayor.id }), true);
  });

  await t.test('first signing of a missing official slot rolls back on challenge and on a failed write', async () => {
    const mayor = await activeMayor();
    const doc = await legacyMemo(mayor, 99);
    const input = {};
    const confirm = await authorized(mayor, `/documents/${doc.id}/signature-fields/own`, input,
      () => builder.addOwnSignatureField(pool, mayor, doc.id, input));
    assert.equal((await occurrence(doc.id)).document_occurrence, null);
    assert.deepEqual(await signedFields(doc), []);
    await pool.query(`CREATE FUNCTION fixture_fail_official_slot() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture stopped official slot insertion'; END $$;
      CREATE TRIGGER fixture_fail_official_slot BEFORE INSERT ON docutracker_signature_fields
      FOR EACH ROW EXECUTE FUNCTION fixture_fail_official_slot()`);
    try {
      await assert.rejects(confirm.run(), /fixture stopped official slot insertion/);
      assert.equal((await occurrence(doc.id)).document_occurrence, null);
      assert.equal((await occurrence(doc.id)).routing_occurrence, null);
      assert.deepEqual(await signedFields(doc), []);
    } finally {
      await pool.query(`DROP TRIGGER fixture_fail_official_slot ON docutracker_signature_fields;
        DROP FUNCTION fixture_fail_official_slot()`);
    }
    await confirm.run();
    assertAlignedVisit(await occurrence(doc.id), 1);
    assert.equal((await signedFields(doc)).length, 1);
    assert.equal(await workflow.hasUserSignedDocument(pool, { document: await get(doc.id), userId: mayor.id }), true);
  });

  await t.test('conflicting or missing current routing evidence blocks signing without mutating either reference', async () => {
    const mayor = await activeMayor();
    const doc = await legacyMemo(mayor, 99);
    const field = await fieldFor(doc, mayor);
    await pool.query("UPDATE docutracker_signature_fields SET label='Approved by' WHERE id=$1", [field]);
    await setOccurrence(doc, randomUUID());
    await pool.query('UPDATE docutracker_routing_records SET occurrence_id=$2 WHERE document_id=$1', [doc.id, randomUUID()]);
    const before = await occurrence(doc.id);
    const action = () => builder.signDocumentField(pool, mayor, doc.id, field, {});
    await assert.rejects(action(), { code: 'CONFLICT' });
    assert.deepEqual(await occurrence(doc.id), before);
    assert.equal((await signedFields(doc))[0].signed_at, null);
    await setOccurrence(doc, null);
    await pool.query('DELETE FROM docutracker_routing_records WHERE document_id=$1', [doc.id]);
    await assert.rejects(action(), { code: 'CONFLICT' });
    assert.equal((await occurrence(doc.id)).document_occurrence, null);
    assert.equal((await pool.query('SELECT 1 FROM docutracker_routing_records WHERE document_id=$1', [doc.id])).rowCount, 0);
  });

  await t.test('final approval authority remains separate from active pinned workflow assignment', async (authority) => {
    await publishedFixture('memo', 101, [current]);
    const doc = await legacyMemo(current, 101);
    const field = await fieldFor(doc, current);
    await pool.query("UPDATE docutracker_signature_fields SET label='Approved by' WHERE id=$1", [field]);
    const signer = await enrollment.getMyEnrollmentState(pool, current);
    if (!signer.active) await activateSpecimen();
    assert.equal((await workflow.authorizeStepWorkflowAction(pool, {
      user: current, document: await get(doc.id), action: 'approve',
    })).allowed, true);
    assert.equal(await workflow.isAuthorizedMayorOrOic(pool, {
      document: await get(doc.id), userId: current.id,
    }), false);
    await assert.rejects(workflow.transitionDocument(pool, current, doc.id, 'approve'), /Only the Mayor/);
    assert.equal((await occurrence(doc.id)).document_occurrence, null);
    await authority.test('standalone signing also requires official final approval authority', async () => {
      const input = {};
      const attempt = fixtureSigningAttempt(pool, current, {
        originalUrl: `/documents/${doc.id}/signature-fields/${field}/sign`, body: input,
      }, () => builder.signDocumentField(pool, current, doc.id, field, input));
      await assert.rejects(async () => {
        try {
          await attempt.run();
        } catch (error) {
          if (error.code !== 'SIGNATURE_AUTHORIZATION_REQUIRED') throw error;
          await attempt.confirm();
          await attempt.run();
        }
      }, { code: 'FORBIDDEN' });
      assert.equal((await occurrence(doc.id)).document_occurrence, null);
    });
    await assert.rejects(builder.addOwnSignatureField(pool, current, doc.id, {}), { code: 'FORBIDDEN' });
    const preparatoryField = await fieldFor(doc, current);
    await pool.query("UPDATE docutracker_signature_fields SET label='Prepared by' WHERE id=$1", [preparatoryField]);
    await (await signField(doc, preparatoryField)).run();
    const preparation = (await signedFields(doc)).find((signed) => signed.id === preparatoryField);
    assert.equal(preparation.signed_by, current.id);
    assert.equal((await occurrence(doc.id)).document_occurrence, null);
    assert.equal(await workflow.hasUserSignedDocument(pool, { document: await get(doc.id), userId: current.id }), false);
    const administratorDoc = await legacyMemo(admin, 101);
    const administratorField = await fieldFor(administratorDoc, admin);
    await pool.query("UPDATE docutracker_signature_fields SET label='Approved by' WHERE id=$1", [administratorField]);
    await assert.rejects(builder.signDocumentField(pool, admin, administratorDoc.id, administratorField, {}), { code: 'FORBIDDEN' });
    assert.equal((await occurrence(administratorDoc.id)).document_occurrence, null);
  });

  await t.test('delegated final signing requires the authorized action, exact workflow version and step, and an active designation', async () => {
    const mayor = await activeMayor();
    await publishedFixture('memo', 103, [mayor, mayor]);
    await publishedFixture('memo', 104, [mayor, mayor]);
    const backupSteps = (await pool.query(`SELECT id,workflow_version,step_order FROM docutracker_workflow_steps
      WHERE document_type='memo' AND workflow_version IN (103,104)`)).rows;
    for (const step of backupSteps) {
      await pool.query(`INSERT INTO docutracker_workflow_step_assignees
        (step_id,user_id,is_primary,backup_rank,allowed_actions) VALUES ($1,$2,false,1,ARRAY['approve','forward'])`,
      [step.id, backup.id]);
    }
    const finalStep = backupSteps.find((step) => step.workflow_version === 103 && step.step_order === 2);
    const memorial = await document('internal', { type: 'memo', status: 'approved' });
    const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_oic_designations
      (primary_user_id,alternate_user_id,acting_title,reason,effective_start_at,effective_end_at,
       allowed_actions,memo_source,memo_number,memo_date,memo_document_id,status,submitted_by,verified_by,verified_at)
      VALUES ($1,$2,'Fixture approved alternate','Synthetic exact final signatory',now()-interval '1 hour',
        now()+interval '1 hour',ARRAY['approve'],'docutracker_document','FIXTURE-EXACT',CURRENT_DATE,
        $3,'approved',$4,$5,now()) RETURNING id`, [mayor.id, backup.id, memorial.id, creator.id, admin.id]);
    await pool.query(`INSERT INTO docutracker_oic_designation_scopes
      (designation_id,primary_user_id,document_type,signatory_role,scope_type,workflow_version,workflow_step_id,
       step_order_snapshot,effective_range,is_approved_active)
      VALUES ($1,$2,'memo',$3,'workflow_step',103,$4,2,tstzrange(now()-interval '1 hour',now()+interval '1 hour'),true)`,
    [id, mayor.id, `workflow_step:${finalStep.id}`, finalStep.id]);
    async function assignedFinal(version) {
      const doc = await legacyMemo(mayor, version);
      await pool.query('UPDATE docutracker_documents SET current_step=2 WHERE id=$1', [doc.id]);
      await pool.query('UPDATE docutracker_routing_records SET step_order=2 WHERE document_id=$1', [doc.id]);
      const field = await fieldFor(doc, mayor);
      await pool.query("UPDATE docutracker_signature_fields SET label='Approved by' WHERE id=$1", [field]);
      return { doc, field };
    }
    const eligible = await assignedFinal(103);
    const otherVersion = await assignedFinal(104);
    const act = ({ doc, field }) => builder.signDocumentField(pool, backup, doc.id, field, {});
    await assert.rejects(act(eligible), { code: 'FORBIDDEN' });
    await pool.query("UPDATE docutracker_oic_designations SET allowed_actions=ARRAY['approve','sign_in_app'] WHERE id=$1", [id]);
    await assert.rejects(act(otherVersion), { code: 'FORBIDDEN' });
    const otherStep = await legacyMemo(mayor, 103);
    const intermediateField = await fieldFor(otherStep, mayor);
    await assert.rejects(act({ doc: otherStep, field: intermediateField }), { code: 'FORBIDDEN' });
    const direct = await authorized(mayor, `/documents/${otherStep.id}/signature-fields/${intermediateField}/sign`, {},
      () => builder.signDocumentField(pool, mayor, otherStep.id, intermediateField, {}));
    await direct.run();
    assertAlignedVisit(await occurrence(otherStep.id), 1);
    const confirmation = await authorized(backup, `/documents/${eligible.doc.id}/signature-fields/${eligible.field}/sign`, {},
      () => act(eligible));
    await pool.query("UPDATE docutracker_oic_designations SET effective_end_at=now()-interval '1 minute' WHERE id=$1", [id]);
    await assert.rejects(confirmation.run(), { code: 'FORBIDDEN' });
    await pool.query("UPDATE docutracker_oic_designations SET effective_end_at=now()+interval '1 hour' WHERE id=$1", [id]);
    await confirmation.run();
    assertAlignedVisit(await occurrence(eligible.doc.id), 2);
    const [signed] = await signedFields(eligible.doc);
    assert.equal(signed.signed_by, backup.id);
    const { rows: [attribution] } = await pool.query(`SELECT oic_designation_id,signer_position_snapshot
      FROM docutracker_signature_fields WHERE id=$1`, [eligible.field]);
    assert.equal(attribution.oic_designation_id, id);
    assert.equal(attribution.signer_position_snapshot, 'Fixture approved alternate');
    const finished = await authorizedWorkflow.transitionDocument(pool, backup, eligible.doc.id, 'approve', {});
    assert.equal(finished.status, 'approved');
    const revoked = await assignedFinal(103);
    await pool.query("UPDATE docutracker_oic_designations SET status='revoked',revoked_at=now(),revoked_by=$2 WHERE id=$1",
      [id, admin.id]);
    await assert.rejects(act(revoked), { code: 'FORBIDDEN' });
    assert.equal((await occurrence(revoked.doc.id)).document_occurrence, null);
  });

  await t.test('named Mayor designation preserves the exact-step boundary', async () => {
    const mayor = await activeMayor();
    const doc = await legacyMemo(mayor, 100);
    const docForDesignation = await document('internal', { type: 'memo', status: 'approved' });
    const { rows: [{ id }] } = await pool.query(`INSERT INTO docutracker_oic_designations
      (primary_user_id,alternate_user_id,acting_title,reason,effective_start_at,effective_end_at,
       allowed_actions,memo_source,memo_number,memo_date,memo_document_id,status,submitted_by,verified_by,verified_at)
      VALUES ($1,$2,'Fixture Mayor alternate','Synthetic named role',now()-interval '1 hour',
        now()+interval '1 hour',ARRAY['approve'],'docutracker_document','FIXTURE-NAMED',CURRENT_DATE,
        $3,'approved',$4,$5,now()) RETURNING id`, [mayor.id, backup.id, docForDesignation.id, creator.id, admin.id]);
    await pool.query(`INSERT INTO docutracker_oic_designation_scopes
      (designation_id,primary_user_id,document_type,signatory_role,scope_type,workflow_version,
       effective_range,is_approved_active)
      VALUES ($1,$2,'memo','memo_approved_by','signatory_role',99,
       tstzrange(now()-interval '1 hour',now()+interval '1 hour'),true)`, [id, mayor.id]);
    await pool.query(`UPDATE docutracker_routing_config_versions
      SET steps=jsonb_set(steps,'{0,assignee_source}','"active_mayor"')
      WHERE document_type='memo' AND version=100`);
    await pool.query(`UPDATE docutracker_workflow_steps SET assignee_source='active_mayor'
      WHERE document_type='memo' AND workflow_version=100 AND step_order=1`);
    const args = { user: backup, document: await get(doc.id), action: 'approve' };
    assert.equal((await workflow.authorizeStepWorkflowAction(pool, { ...args, exactOicOnly: true })).allowed, false);
    assert.equal((await workflow.authorizeStepWorkflowAction(pool, args)).allowed, false,
      'A named scope on version 99 must not establish step-one approval on version 100');
  });

  await t.test('Release uses independent permission and preserves protected View restrictions', async () => {
    const { releaseDocument } = require('../src/services/docutrackerReleaseService');
    const doc = await document('restricted', { type: 'memo' });
    await pool.query('UPDATE docutracker_documents SET release_required=true WHERE id=$1', [doc.id]);
    const payload = { department_id: office };
    await permission(creator, 'release', true, 'memo');
    await assert.rejects(releaseDocument(pool, creator, doc.id, payload), /only after final approval/);
    await pool.query("UPDATE docutracker_documents SET status='approved' WHERE id=$1", [doc.id]);
    await permission(backup, 'release', false, 'memo');
    assert.equal(await view(backup, await get(doc.id), 'release'), false);
    await permission(outsider, 'release', true, 'memo');
    await permission(outsider, 'view', false, 'memo');
    await assert.rejects(releaseDocument(pool, outsider, doc.id, payload), { code: 'FORBIDDEN' });
    await pool.query(`DELETE FROM docutracker_permissions WHERE user_id=$1 AND document_type='memo' AND action='view'`,
      [outsider.id]);
    assert.equal(await view(outsider, await get(doc.id), 'view'), false);
    const result = await releaseDocument(pool, outsider, doc.id, payload);
    assert.equal(result.document.content_redacted, true);
    const released = await get(doc.id);
    assert.equal(released.released_by, outsider.id);
    assert.equal(released.status, 'approved');
  });
});
