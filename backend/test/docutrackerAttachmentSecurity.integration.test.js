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
  // The fresh-install file declares this table after Migration 42 first uses it.
  // Use its original definition at that dependency boundary in this fixture only.
  const attachmentTable = baseline.match(/CREATE TABLE IF NOT EXISTS docutracker_document_files \([\s\S]*?\r?\n\);/)[0];
  await pool.query(baseline.replace(/ALTER TABLE docutracker_document_files\r?\n  ADD COLUMN IF NOT EXISTS file_kind/,
    (statement) => `${attachmentTable}\n${statement}`));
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
  const restoreRbac = withMockedModule('../src/middleware/rbac', { requireAdmin() {} });
  const routes = '../src/routes/docutracker';
  const printRoutes = '../src/routes/docutrackerPrintTemplates';
  clearModule(routes);
  clearModule(printRoutes);
  t.after(() => {
    clearModule(routes);
    clearModule(printRoutes);
    restoreDb();
    restoreAuth();
    restoreRbac();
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
});
