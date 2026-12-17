'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { PDFDocument, PageSizes } = require('pdf-lib');
require('./helpers/isolatedSignatureDependencies');
const { withMockedModule, clearModule } = require('./helpers/moduleMocks');
const storage = require('../src/services/docutrackerAttachmentStorage');
const workflow = require('../src/services/docutrackerWorkflowService');

const databaseUrl = process.env.DOCUTRACKER_ATTACHMENT_TEST_DATABASE_URL;

test('Phase A file ownership, authorization, cleanup and printed snapshots on disposable PostgreSQL', {
  skip: !databaseUrl,
  timeout: 90000,
}, async (t) => {
  const url = new URL(databaseUrl);
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /^\/hrms_docutracker_recovery_[a-f0-9]{16}$/);
  const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000, statement_timeout: 15000 });
  t.after(() => pool.end());
  const identity = await pool.query('SELECT current_database() AS db, to_regclass(\'public.users\') AS users');
  assert.equal(identity.rows[0].db, url.pathname.slice(1));
  assert.equal(identity.rows[0].users, null, 'Use a fresh disposable database');
  const baseline = await fs.readFile(path.join(__dirname, '../scripts/init-schema.sql'), 'utf8');
  await pool.query(baseline);
  const migration45 = await pool.query(`SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_oic_scopes_step_integrity'`);
  assert.equal(migration45.rowCount, 1);

  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, 'docutracker-pg-attachment-'));
  assert.match(path.relative(parent, root), /^docutracker-pg-attachment-[a-z0-9]+$/i);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const previousUploadDir = process.env.UPLOAD_DIR;
  process.env.UPLOAD_DIR = root;
  let readOnlyClient;
  const routePool = {
    query: (...args) => (readOnlyClient || pool).query(...args),
    connect: () => pool.connect(),
  };
  const restoreDb = withMockedModule('../src/config/db', { pool: routePool });
  const restoreAuth = withMockedModule('../src/middleware/auth', { authMiddleware() {} });
  const routes = '../src/routes/docutracker';
  const printRoutes = '../src/routes/docutrackerPrintTemplates';
  clearModule(routes);
  clearModule(printRoutes);
  t.after(() => {
    clearModule(routes);
    clearModule(printRoutes);
    restoreDb();
    restoreAuth();
    if (previousUploadDir === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = previousUploadDir;
  });
  const router = require(routes);
  const printRouter = require(printRoutes);
  const pdf = await PDFDocument.create();
  pdf.addPage(PageSizes.A4).drawText('Synthetic DocuTracker verification');
  const bytes = Buffer.from(await pdf.save());

  async function user(label, role = 'employee') {
    const id = randomUUID();
    await pool.query('INSERT INTO users (id, email, full_name, password_hash, role) VALUES ($1,$2,$3,$4,$5)',
      [id, `${id}@fixture.invalid`, label, 'no-login-fixture', role]);
    return { id, role };
  }
  const creator = await user('Fixture Creator');
  const reviewer = await user('Fixture Reviewer');
  const signer = await user('Fixture Signer');
  const outsider = await user('Fixture Outsider');
  const admin = await user('Fixture Administrator', 'admin');

  async function document({ type = 'memo', holder = null, printVersion = null, external = false } = {}) {
    const id = randomUUID();
    await pool.query(`INSERT INTO docutracker_documents
      (id, document_number, document_type, title, created_by, status, current_holder_id, current_step,
       registration_mode, official_document_number, registration_acknowledged_by, registration_acknowledged_at,
       print_form_selection, print_template_version_id)
      VALUES ($1,$2,$3,'Synthetic document',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [id, `TEST-${id}`, type, creator.id, holder ? 'in_review' : 'pending', holder?.id ?? null, holder ? 1 : null,
      external ? 'external' : 'native', external ? `ORIGINAL-${id}` : null,
      external ? creator.id : null, external ? new Date() : null,
      printVersion ? 'custom' : 'official', printVersion]);
    return id;
  }

  async function invoke(method, endpoint, id, actor, request = {}, via = router) {
    const route = via.stack.find((layer) => layer.route?.path === endpoint && layer.route.methods[method]);
    assert.ok(route, endpoint);
    const res = {
      code: 200, headers: {},
      status(code) { this.code = code; return this; },
      setHeader(name, value) { this.headers[name] = value; },
      set(name, value) { this.setHeader(name, value); return this; },
      json(body) { this.body = body; return this; },
      send(body) { this.body = body; return this; },
    };
    await route.route.stack.at(-1).handle({ params: { id }, user: actor, query: {}, ...request }, res);
    return res;
  }

  async function newUpload() {
    const file = await storage.storeUploadedAttachment(root, { originalname: 'fixture.pdf', buffer: bytes });
    return file;
  }

  async function fileRecord(id, file, { kind = 'attachment', current = true, legacy = false, size = file.size } = {}) {
    const result = await pool.query(`INSERT INTO docutracker_document_files
      (document_id, file_name, file_path, file_size, mime_type, checksum, uploaded_by, is_current, file_kind)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [id, file.originalname, file.relPath, size, legacy ? null : file.mimetype, legacy ? null : file.checksum,
      creator.id, current, kind]);
    if (current) await pool.query('UPDATE docutracker_documents SET file_path=$1,file_name=$2 WHERE id=$3',
      [file.relPath, file.originalname, id]);
    return result.rows[0].id;
  }

  const read = (id, actor, download = false) => invoke('get', '/documents/:id/attachment', id, actor,
    { query: download ? { download: 'true' } : {} });
  const remove = (id, actor) => invoke('delete', '/documents/:id', id, actor);
  async function permission(actor, action, granted, documentType = 'memo') {
    await pool.query(`INSERT INTO docutracker_permissions (user_id, document_type, action, granted)
      VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, document_type, action) WHERE user_id IS NOT NULL
      DO UPDATE SET granted=EXCLUDED.granted`, [actor.id, documentType, action, granted]);
  }
  await permission(creator, 'delete', true);

  await t.test('native, supporting, registered and historical uploads use verified bytes', async () => {
    const nativeId = await document();
    const nativeFile = await newUpload();
    assert.equal((await invoke('post', '/documents/:id/attachment', nativeId, creator, { file: nativeFile })).code, 200);
    assert.deepEqual((await read(nativeId, creator)).body, bytes);
    const externalId = await document({ external: true });
    await fileRecord(externalId, await newUpload(), { kind: 'registration_reference' });
    assert.deepEqual((await read(externalId, creator, true)).body, bytes);
    const olderId = await document();
    const olderUpload = await newUpload();
    await fileRecord(olderId, { ...olderUpload, checksum: null });
    assert.deepEqual((await read(olderId, creator)).body, bytes);
    for (const options of [{ legacy: true, size: null }, { size: olderUpload.size + 1 }]) {
      const id = await document();
      const file = await newUpload();
      await fileRecord(id, file, options);
      assert.equal((await read(id, creator)).code, 404);
      assert.deepEqual(await fs.readFile(file.path), bytes);
    }
    const badChecksum = await newUpload();
    const checksumId = await document();
    await fileRecord(checksumId, { ...badChecksum, checksum: '0'.repeat(64) });
    assert.equal((await read(checksumId, creator)).code, 404);
    await fs.unlink(badChecksum.path);
    assert.equal((await read(checksumId, creator)).code, 404);
    const rejected = await invoke('post', '/documents', undefined, creator, {
      body: { title: 'Synthetic', document_type: 'memo', file_path: nativeFile.relPath },
    });
    assert.equal(rejected.code, 400);
  });

  await t.test('registered drafts can be discarded before workflow entry while preserving the original', async () => {
    const id = await document({ external: true });
    const file = await newUpload();
    const fileId = await fileRecord(id, file, { kind: 'registration_reference' });
    await pool.query(`INSERT INTO docutracker_custody_events (document_id,event_type,actor_id)
      VALUES ($1,'custody_registered',$2)`, [id, creator.id]);
    const inWorkflowId = await document({ external: true, holder: reviewer });
    assert.equal((await remove(id, outsider)).code, 403);
    assert.equal((await remove(inWorkflowId, creator)).code, 400);
    assert.equal((await remove(inWorkflowId, admin)).code, 400);

    const list = () => invoke('get', '/documents', undefined, creator, { query: { q: `TEST-${id}` } });
    const before = await list();
    assert.equal(before.code, 200);
    assert.ok(before.body.some((row) => row.id === id));
    const deleted = await remove(id, creator);
    assert.equal(deleted.code, 200);
    assert.deepEqual(deleted.body, { deleted: true });
    const after = await list();
    assert.equal(after.code, 200);
    assert.ok(after.body.every((row) => row.id !== id));
    assert.equal((await remove(id, creator)).code, 404);
    assert.equal((await read(id, creator)).code, 404);
    assert.equal((await pool.query('SELECT 1 FROM docutracker_document_files WHERE id = $1', [fileId])).rowCount, 1);
    assert.equal((await pool.query('SELECT 1 FROM docutracker_custody_events WHERE document_id = $1', [id])).rowCount, 1);
    assert.deepEqual(await fs.readFile(file.path), bytes);
  });

  await t.test('draft deletion respects View, effective Delete, and creator or admin authority', async () => {
    for (const external of [false, true]) {
      const id = await document({ external });
      const file = await newUpload();
      await fileRecord(id, file, { kind: external ? 'registration_reference' : 'attachment' });
      for (const [actor, action] of [[creator, 'view'], [creator, 'delete'], [admin, 'delete']]) {
        await permission(actor, action, false);
        try {
          assert.equal((await remove(id, actor)).code, 403);
          assert.equal((await pool.query('SELECT deleted_at FROM docutracker_documents WHERE id=$1', [id])).rows[0].deleted_at, null);
          assert.deepEqual(await fs.readFile(file.path), bytes);
        } finally {
          if (actor === creator && action === 'delete') {
            await permission(creator, 'delete', true);
          } else {
            await pool.query('DELETE FROM docutracker_permissions WHERE user_id=$1 AND document_type=$2 AND action=$3',
              [actor.id, 'memo', action]);
          }
        }
      }
      await permission(outsider, 'delete', true);
      assert.equal((await remove(id, outsider)).code, 403);
      assert.equal((await remove(id, admin)).code, 200);
    }
  });

  await t.test('records of workflow, custody, signing and OIC use protect drafts from deletion', async () => {
    for (const status of ['in_review', 'returned', 'approved']) {
      const id = await document();
      await pool.query('UPDATE docutracker_documents SET status=$2 WHERE id=$1', [id, status]);
      assert.equal((await remove(id, admin)).code, 400);
    }
    const fixtureInk = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const asset = (await pool.query(`INSERT INTO docutracker_signature_assets
      (owner_user_id,image_bytes,mime_type,source_type) VALUES ($1,$2,'image/png','drawn') RETURNING id`,
    [signer.id, fixtureInk])).rows[0].id;
    for (const [sql, extra] of [
      ["UPDATE docutracker_documents SET submitted_at=now() WHERE id=$1", []],
      ["UPDATE docutracker_documents SET release_required=true,released_at=now(),released_to_department_name='Fixture' WHERE id=$1", []],
      ["INSERT INTO docutracker_routing_records (document_id,step_order,status) VALUES ($1,1,'in_review')", []],
      ["INSERT INTO docutracker_document_history (document_id,action) VALUES ($1,'approved')", []],
      ["INSERT INTO docutracker_physical_handoffs (document_id,status) VALUES ($1,'awaiting_receipt')", []],
      ["INSERT INTO docutracker_custody_events (document_id,event_type) VALUES ($1,'custody_registered')", []],
      [`INSERT INTO docutracker_signature_fields (document_id,page_number,position_x,position_y,width,height,
        assigned_signer_id,signed_by,signed_at,locked_at,signer_name_snapshot,signature_asset_id)
        VALUES ($1,1,.1,.1,.2,.1,$2,$2,now(),now(),'Fixture Signer',$3)`, [signer.id, asset]],
      ["INSERT INTO signature_integrity_receipts (subject_key,sealed_manifest) VALUES ($2,jsonb_build_object('payload',jsonb_build_object('scope','native_document','record_id',$1::uuid::text)))", ['a'.repeat(64)]],
      ["INSERT INTO docutracker_oic_memo_extractions (memo_document_id,uploaded_by,memo_source) VALUES ($1,$2,'docutracker_document')", [creator.id]],
    ]) {
      const id = await document();
      const upload = await newUpload();
      const fileId = await fileRecord(id, upload);
      await pool.query(sql, [id, ...extra]);
      const denied = await remove(id, admin);
      assert.ok([400, 409].includes(denied.code), JSON.stringify(denied));
      assert.equal((await pool.query('SELECT deleted_at FROM docutracker_documents WHERE id=$1', [id])).rows[0].deleted_at, null);
      assert.equal((await pool.query('SELECT 1 FROM docutracker_document_files WHERE id=$1', [fileId])).rowCount, 1);
      assert.deepEqual(await fs.readFile(upload.path), bytes);
    }
  });

  await t.test('a concurrent workflow writer wins the document lock before deletion', async () => {
    const id = await document({ external: true });
    const file = await newUpload();
    await fileRecord(id, file, { kind: 'registration_reference' });
    const writer = await pool.connect();
    let deletion;
    try {
      await writer.query('BEGIN');
      await writer.query('SELECT id FROM docutracker_documents WHERE id=$1 FOR UPDATE', [id]);
      await writer.query("INSERT INTO docutracker_physical_handoffs (document_id,status) VALUES ($1,'awaiting_receipt')", [id]);
      deletion = remove(id, creator);
      await writer.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    assert.equal((await deletion).code, 409);
    assert.deepEqual(await fs.readFile(file.path), bytes);
    assert.equal((await pool.query('SELECT deleted_at FROM docutracker_documents WHERE id=$1', [id])).rows[0].deleted_at, null);
  });

  await t.test('unsafe or shared historical records return no bytes and leave files alone', async () => {
    const owner = await document();
    const file = await newUpload();
    await fileRecord(owner, file);
    const otherModule = path.join(root, 'other-module');
    await fs.mkdir(otherModule);
    const otherFile = path.join(otherModule, 'fixture.pdf');
    await fs.writeFile(otherFile, bytes);
    for (const unsafe of [file.relPath, otherFile, 'other-module/fixture.pdf',
      'docutracker-attachments/../other-module/fixture.pdf', '\\\\fixture.invalid\\folder\\fixture.pdf']) {
      const id = await document();
      await fileRecord(id, { ...file, relPath: unsafe });
      assert.equal((await read(id, admin)).code, 404);
      assert.equal((await pool.query('SELECT file_path FROM docutracker_documents WHERE id=$1', [id])).rows[0].file_path, unsafe);
      assert.equal((await remove(id, creator)).code, 200);
      assert.deepEqual(await fs.readFile(file.path), bytes);
      assert.deepEqual(await fs.readFile(otherFile), bytes);
    }
  });

  await t.test('document permissions cover participants, administrators, builder and print owners', async () => {
    const id = await document({ holder: reviewer });
    await fileRecord(id, await newUpload());
    await pool.query(`INSERT INTO docutracker_signature_fields
      (document_id,page_number,position_x,position_y,width,height,assigned_signer_id)
      VALUES ($1,1,.2,.3,.2,.1,$2)`, [id, signer.id]);
    for (const actor of [creator, reviewer, signer, admin]) {
      assert.equal((await read(id, actor)).code, 200);
    }
    await permission(outsider, 'download', true);
    assert.equal((await read(id, outsider)).code, 403);
    await permission(signer, 'view', false);
    await permission(signer, 'download', true);
    assert.equal((await read(id, signer)).code, 403);
    assert.equal((await invoke('get', '/documents/:id/builder', id, signer)).code, 403);
    await permission(reviewer, 'download', false);
    assert.equal((await read(id, reviewer)).code, 403);
    assert.equal((await read(id, reviewer, true)).code, 403);
    await permission(reviewer, 'download', true);
    assert.equal((await read(id, reviewer, true)).code, 200);
    await permission(creator, 'view', false);
    assert.equal((await invoke('get', '/documents/:id', id, creator, {}, printRouter)).code, 404);
    await permission(creator, 'view', true);
    await permission(signer, 'view', true);
  });

  await t.test('draft cleanup follows commit, retains concurrent references, and handles filesystem errors', async (subtest) => {
    const id = await document();
    const file = await newUpload();
    await fileRecord(id, file);
    assert.equal((await remove(id, outsider)).code, 403);
    const realClient = await pool.connect();
    try {
      const failCommit = { async connect() { return {
        query(sql, params) {
          if (sql === 'COMMIT') throw new Error('Synthetic commit failure');
          return realClient.query(sql, params);
        }, release() {},
      }; } };
      await assert.rejects(workflow.deleteOwnDraft(failCommit, creator, id), /Synthetic commit failure/);
      assert.equal((await realClient.query('SELECT 1 FROM docutracker_documents WHERE id=$1', [id])).rowCount, 1);
      assert.deepEqual(await fs.readFile(file.path), bytes);
    } finally { realClient.release(); }
    const results = await Promise.all([remove(id, creator), remove(id, creator)]);
    assert.deepEqual(results.map((result) => result.code).sort(), [200, 404]);
    await assert.rejects(fs.stat(file.path), { code: 'ENOENT' });

    const pending = await newUpload();
    const attachedElsewhere = await document();
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('UPDATE docutracker_documents SET file_path=$1 WHERE id=$2', [pending.relPath, attachedElsewhere]);
      assert.equal(await storage.cleanupUnreferencedAttachment(pool, root, pending.relPath, pending), false);
      await writer.query('COMMIT');
    } finally { writer.release(); }
    assert.equal(await storage.cleanupUnreferencedAttachment(pool, root, pending.relPath, pending), false);
    assert.deepEqual(await fs.readFile(pending.path), bytes);
    const changed = await newUpload();
    const replacement = Buffer.from(bytes);
    replacement[replacement.length - 2] ^= 1;
    await fs.writeFile(changed.path, replacement);
    assert.equal(await storage.cleanupUnreferencedAttachment(pool, root, changed.relPath, changed), false);
    assert.deepEqual(await fs.readFile(changed.path), replacement);
    const busyFile = await newUpload();
    const unlink = fs.unlink;
    subtest.mock.method(fs, 'unlink', async (target) => {
      if (target === busyFile.path) throw Object.assign(new Error('Synthetic sharing violation'), { code: 'EACCES' });
      return unlink(target);
    });
    try {
      await assert.rejects(storage.cleanupUnreferencedAttachment(pool, root, busyFile.relPath, busyFile), { code: 'EACCES' });
      assert.deepEqual(await fs.readFile(busyFile.path), bytes);
    } finally { subtest.mock.restoreAll(); }
    assert.equal(await storage.cleanupUnreferencedAttachment(pool, root, busyFile.relPath, busyFile), true);
  });

  await t.test('physical signature evidence and authorized OIC memoranda remain readable and protected', async () => {
    const id = await document({ holder: reviewer });
    const evidence = await newUpload();
    const evidenceId = await fileRecord(id, evidence, { kind: 'physical_signature_evidence', current: false });
    const signatureId = randomUUID();
    await pool.query(`INSERT INTO docutracker_physical_signatures
      (id,document_id,workflow_version,step_order,step_occurrence_id,signed_by,signer_name_snapshot,
       confirmed_custodian_id,acknowledged_personal_signature,evidence_file_id,evidence_checksum)
      VALUES ($1,$2,1,1,$3,$4,'Fixture Creator',$4,true,$5,$6)`,
    [signatureId, id, randomUUID(), creator.id, evidenceId, evidence.checksum]);
    const evidenceRead = await invoke('get', '/documents/:id/physical-signatures/:signatureId/evidence', id, reviewer,
      { params: { id, signatureId } });
    assert.equal(evidenceRead.code, 200);
    assert.deepEqual(evidenceRead.body, bytes);
    assert.equal(await storage.cleanupUnreferencedAttachment(pool, root, evidence.relPath, evidence), false);

    const memo = await newUpload();
    const designation = randomUUID();
    await pool.query(`INSERT INTO docutracker_oic_designations
      (id, primary_user_id, alternate_user_id, acting_title, reason, effective_start_at, effective_end_at,
       allowed_actions, memo_source, memo_number, memo_date, memo_file_path, memo_file_sha256, submitted_by,
       status, verified_by, verified_at)
      VALUES ($1,$2,$3,'Synthetic Officer','Synthetic test',now(),now()+interval '1 hour',ARRAY['approve'],
        'uploaded_file','SYN-01',current_date,$4,$5,$2,'approved',$6,now())`,
    [designation, creator.id, reviewer.id, memo.path, memo.checksum, signer.id]);
    const memoRead = await invoke('get', '/oic-designations/:id/memorandum', designation, reviewer);
    assert.equal(memoRead.code, 200);
    assert.deepEqual(memoRead.body, bytes);
    assert.equal((await invoke('get', '/oic-designations/:id/memorandum', designation, outsider)).code, 403);
    assert.equal(await storage.cleanupUnreferencedAttachment(pool, root, memo.relPath, memo), false);
  });

  await t.test('printed snapshots and historical signature fields remain read-only', async () => {
    const memo = await document();
    const purchase = await document({ type: 'purchaseRequest' });
    const version = randomUUID();
    await pool.query(`INSERT INTO docutracker_print_template_versions (id,document_type,background_pdf,print_layout)
      VALUES ($1,'memo',$2,'{}')`, [version, bytes]);
    await pool.query(`UPDATE docutracker_document_types SET print_template_version_id=$1 WHERE document_type='memo'`, [version]);
    const custom = await document({ printVersion: version, holder: reviewer });
    const legacy = randomUUID();
    const setup = await pool.connect();
    try {
      // Insert a synthetic pre-snapshot document, then restore the normal trigger
      // before exercising any application route.
      await setup.query('BEGIN');
      await setup.query('ALTER TABLE docutracker_documents DISABLE TRIGGER trg_docutracker_stamp_print_form_snapshot');
      await setup.query(`INSERT INTO docutracker_documents (id,document_number,document_type,title,created_by,current_step)
        VALUES ($1,$2,'memo','Pre-snapshot fixture',$3,NULL)`, [legacy, `TEST-${legacy}`, creator.id]);
      await setup.query('ALTER TABLE docutracker_documents ENABLE TRIGGER trg_docutracker_stamp_print_form_snapshot');
      await setup.query('COMMIT');
    } catch (error) {
      await setup.query('ROLLBACK');
      throw error;
    } finally { setup.release(); }
    const asset = randomUUID();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    await pool.query(`INSERT INTO docutracker_signature_assets (id,owner_user_id,image_bytes,mime_type,source_type)
      VALUES ($1,$2,$3,'image/png','drawn')`, [asset, signer.id, png]);
    await pool.query(`INSERT INTO docutracker_signature_fields
      (document_id,page_number,position_x,position_y,width,height,assigned_signer_id,
       signature_asset_id,signed_by,signer_name_snapshot,signed_at,locked_at)
      VALUES ($1,1,.2,.3,.2,.1,$2,$3,$2,'Fixture Signer',now(),now())`, [custom, signer.id, asset]);
    const snapshot = () => pool.query(`SELECT id,print_form_selection,print_template_version_id,updated_at
      FROM docutracker_documents WHERE id=ANY($1::uuid[]) ORDER BY id`, [[memo, purchase, custom, legacy]]).then((r) => r.rows);
    const signatures = () => pool.query('SELECT * FROM docutracker_signature_fields WHERE document_id=$1', [custom]).then((r) => r.rows);
    const before = await snapshot();
    const fields = await signatures();
    readOnlyClient = await pool.connect();
    try {
      await readOnlyClient.query('BEGIN READ ONLY');
      for (const id of [memo, purchase, legacy]) {
        const result = await invoke('get', '/documents/:id', id, creator, {}, printRouter);
        assert.equal(result.code, 200);
        assert.equal(result.body.print_form_selection, id === legacy ? 'unset' : 'official');
        assert.equal(result.body.has_custom_print, false);
      }
      assert.deepEqual((await invoke('get', '/print/documents/:id/background', custom, signer)).body, bytes);
      assert.equal((await invoke('get', '/documents/:id/builder', custom, creator)).code, 200);
      const render = await invoke('post', '/documents/:id/render', custom, creator,
        { file: { buffer: bytes }, body: { version_id: version } }, printRouter);
      assert.equal(render.code, 200, JSON.stringify(render.body));
      assert.equal((await PDFDocument.load(render.body)).getPageCount(), 1);
      await readOnlyClient.query('COMMIT');
    } catch (error) {
      await readOnlyClient.query('ROLLBACK');
      throw error;
    } finally {
      readOnlyClient.release();
      readOnlyClient = undefined;
    }
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await signatures(), fields);
    await assert.rejects(pool.query(`UPDATE docutracker_documents SET print_form_selection='official',
      print_template_version_id=NULL WHERE id=$1`, [custom]), /snapshot is immutable/);
  });

  await t.test('positioned artwork survives save, print retrieval and subsequent workflow publication', async () => {
    const path = '/types/:documentType';
    const metadataRoute = printRouter.stack.find((layer) => layer.route?.path === path && layer.route.methods.post);
    const forbidden = { code: 200, status(code) { this.code = code; return this; }, json() {} };
    metadataRoute.route.stack[0].handle({ user: outsider }, forbidden, () => assert.fail('Upload must require administrator access'));
    assert.equal(forbidden.code, 403);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const configs = [
      ['memo', 'portrait', 'cover'],
      ['purchaseRequest', 'landscape', 'stretch'],
    ];
    for (const [type, orientation, mode] of configs) {
      const placement = { mode, scale: 1.25, offset_x: .12, offset_y: -.1 };
      const layout = { version: 1, orientation, elements: [
        { id: 'title', kind: 'field', source: 'title', x: 36, y: 36, width: 300, height: 32, font_size: 12 },
        { id: 'prepared', kind: 'signature', source: 'prepared_by', x: 72, y: 320, width: 200, height: 68, font_size: 12 },
      ], background_placement: placement };
      const save = (data, uploaded = {}) => invoke('post', path, undefined, admin, {
        params: { documentType: type }, body: { print_layout: JSON.stringify(data) }, ...uploaded,
      }, printRouter);
      const first = await save(layout, { file: { buffer: png, originalname: 'positioned.png', mimetype: 'image/png' } });
      assert.equal(first.code, 200, JSON.stringify(first.body));
      const reopened = await invoke('get', path, undefined, admin, { params: { documentType: type } }, printRouter);
      assert.deepEqual(reopened.body.print_layout.background_placement, placement);
      const firstId = first.body.id;
      const registeredAsset = await pool.query('SELECT background_pdf FROM docutracker_print_template_versions WHERE id=$1', [firstId]);
      assert.deepEqual(registeredAsset.rows[0].background_pdf, png);
      await permission(creator, 'create_draft', true, type);
      const bind = (version, template) => pool.query(
        `INSERT INTO docutracker_routing_config_versions (document_type,version,steps)
         VALUES ($1,$2,$3)`, [type, version, JSON.stringify([{
          step_order: 1, assignee_type: 'user', assignee_source: 'specific_users', user_ids: [reviewer.id],
          print_form_snapshot: { print_form_selection: 'custom', print_template_version_id: template },
        }])]);
      await bind(900, firstId);
      const create = async () => workflow.createDocument(pool, creator, { document_type: type, title: 'Synthetic form' });
      const original = await create();
      if (type === 'memo') {
        const builder = require('../src/services/docutrackerDocumentBuilderService');
        await builder.saveDocumentBuilder(pool, creator, original.id, {
          pages: [[{ insert: 'Synthetic signing surface\n' }]], revision: 0, signature_fields: [],
        });
        const { rows: [slot] } = await pool.query(`SELECT page_number, position_x, position_y, width, height
          FROM docutracker_signature_fields WHERE document_id=$1 AND label='Prepared by'`, [original.id]);
        assert.deepEqual(slot, {
          page_number: 1, position_x: 72 / 595.28, position_y: 320 / 841.89,
          width: 200 / 595.28, height: 68 / 841.89,
        });
      }
      const second = await save({ ...layout, background_placement: { ...placement, mode: 'fit', offset_x: 0 } });
      assert.equal(second.code, 200, JSON.stringify(second.body));
      const templateFor = async (id) => (await pool.query(
        'SELECT print_template_version_id FROM docutracker_documents WHERE id=$1', [id])).rows[0].print_template_version_id;
      assert.equal(await templateFor((await create()).id), firstId, 'Saved but unpublished artwork must not be used');
      await bind(901, second.body.id);
      assert.equal(await templateFor((await create()).id), second.body.id);
      assert.equal(await templateFor(original.id), firstId);
      const background = (actor) => invoke('get', '/print/documents/:id/background', original.id, actor);
      assert.equal((await background(outsider)).code, 404);
      const downloaded = await background(creator);
      assert.equal(downloaded.code, 200);
      const [width, height] = orientation === 'portrait' ? [595.28, 841.89] : [841.89, 595.28];
      assert.deepEqual((await PDFDocument.load(downloaded.body)).getPage(0).getSize(), { width, height });
      const base = await PDFDocument.create();
      base.addPage([width, height]).drawText('Original');
      const extra = await PDFDocument.create();
      extra.addPage([width, height]).drawText('Continuation');
      const requested = { files: { file: [{ buffer: await base.save() }], continuation: [{ buffer: await extra.save() }] },
        body: { version_id: firstId } };
      const exported = await invoke('post', '/documents/:id/render', original.id, creator, requested, printRouter);
      assert.equal(exported.code, 200, JSON.stringify(exported.body));
      assert.equal((await PDFDocument.load(exported.body)).getPageCount(), 2);
      await permission(creator, 'download', false, type);
      assert.equal((await invoke('post', '/documents/:id/render', original.id, creator, requested, printRouter)).code, 403);
    }
  });
});
