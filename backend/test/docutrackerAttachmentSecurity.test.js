const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { clearModule, withMockedModule } = require('./helpers/moduleMocks');
const storage = require('../src/services/docutrackerAttachmentStorage');
const workflow = require('../src/services/docutrackerWorkflowService');

const documentId = '10000000-0000-4000-8000-000000000001';
const fileId = '10000000-0000-4000-8000-000000000002';
const creator = { id: '10000000-0000-4000-8000-000000000003', role: 'employee' };
const reviewer = { id: '10000000-0000-4000-8000-000000000004', role: 'employee' };
const outsider = { id: '10000000-0000-4000-8000-000000000005', role: 'employee' };
const pdf = Buffer.from('%PDF-1.4\n% synthetic fixture\n%%EOF\n');
const legacyPath = `docutracker-attachments/dt_${fileId}.pdf`;
const draft = { id: documentId, document_type: 'memo', status: 'pending', created_by: creator.id };
const rows = (result) => ({ rows: result, rowCount: result.length });

async function fixtureDirectory(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, 'docutracker-attachment-'));
  assert.match(path.relative(parent, root), /^docutracker-attachment-[a-z0-9]+$/i);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

const unsafePaths = [
  'fixtures/outside.pdf',
  '/fixtures/outside.pdf',
  'docutracker-attachments/../outside.pdf',
  `docutracker-attachments/./dt_${fileId}.pdf`,
  `docutracker-attachments/nested/dt_${fileId}.pdf`,
  'C:\\fixtures\\outside.pdf',
  'C:outside.pdf',
  '\\\\fixture-host\\share\\outside.pdf',
  `${legacyPath}:alternate`,
  `${legacyPath} `,
];

test('draft creation rejects attachment paths before connecting to storage or the database', async () => {
  const pool = { connect() { assert.fail('An invalid draft must fail before a database connection'); } };
  for (const filePath of [...unsafePaths, legacyPath]) {
    await assert.rejects(workflow.createDocument(pool, creator, {
      document_type: 'memo', title: 'Synthetic', file_path: filePath,
    }), { code: 'VALIDATION' });
  }
});

test('only managed regular files matching their recorded size and checksum are served', async (t) => {
  const root = await fixtureDirectory(t);
  const file = await storage.storeUploadedAttachment(root, { originalname: 'sample.pdf', buffer: pdf });
  assert.notEqual(file.relPath, 'sample.pdf');
  assert.equal(storage.managedAttachmentPath(file.relPath), file.relPath);
  assert.deepEqual(await storage.readManagedAttachment(root, file.relPath, file), {
    bytes: pdf, mimeType: 'application/pdf',
  });
  assert.deepEqual(await storage.readStoredMemorandum(root, file.path, file.checksum), {
    bytes: pdf, mimeType: 'application/pdf',
  });
  assert.deepEqual(await storage.readStoredMemorandum(root, path.relative(process.cwd(), file.path), file.checksum), {
    bytes: pdf, mimeType: 'application/pdf',
  });
  assert.equal(await storage.readManagedAttachment(root, file.relPath, { size: pdf.length + 1 }), null);
  assert.equal(await storage.readManagedAttachment(root, file.relPath, { checksum: '0'.repeat(64) }), null);
  assert.equal(await storage.readManagedAttachment(root, legacyPath), null);
  await assert.rejects(storage.storeUploadedAttachment(root, { originalname: 'sample.png', buffer: pdf }), {
    code: 'VALIDATION',
  });
  for (const relativePath of unsafePaths) {
    assert.equal(storage.managedAttachmentPath(relativePath), null, relativePath);
    assert.equal(await storage.readManagedAttachment(root, relativePath), null);
  }
});

test('the managed directory cannot be a symlink or junction to another storage area', async (t) => {
  const root = await fixtureDirectory(t);
  const outside = path.join(root, 'other-module');
  const managed = path.join(root, 'docutracker-attachments');
  await fs.mkdir(outside);
  const unrelated = path.join(outside, path.basename(legacyPath));
  await fs.writeFile(unrelated, pdf);
  try {
    await fs.symlink(outside, managed, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return t.skip('Links unavailable');
    throw error;
  }
  assert.equal(await storage.readManagedAttachment(root, legacyPath), null);
  await storage.removeManagedAttachment(root, legacyPath);
  assert.deepEqual(await fs.readFile(unrelated), pdf);
});

function permissions({ view = [], download = [], assigned = false } = {}) {
  return async (sql, params) => {
    if (sql.includes('FROM docutracker_permissions')) {
      return rows(params[0][0] === 'view' ? view : download);
    }
    if (sql.includes('FROM docutracker_signature_fields')) return rows(assigned ? [{}] : []);
    return rows([]);
  };
}

test('byte access requires View and applies Download precedence without treating no rule as denial', async () => {
  const roleGrant = { role_id: 'employee', document_type: 'memo', granted: true };
  const userDeny = { user_id: creator.id, document_type: '*', granted: false };
  const userGrant = { user_id: creator.id, document_type: 'memo', granted: true };
  const inReview = { ...draft, status: 'in_review', current_holder_id: reviewer.id };
  const cases = [
    { user: creator, document: draft, view: [userDeny], download: [roleGrant], allowed: false },
    { user: creator, document: draft, download: [roleGrant, userDeny], allowed: false },
    { user: creator, document: draft, download: [roleGrant, userDeny, userGrant], allowed: true },
    { user: reviewer, document: inReview, allowed: true },
    { user: reviewer, document: draft, assigned: true, allowed: true },
    { user: outsider, document: draft, view: [roleGrant], download: [roleGrant], allowed: false },
    { user: { ...creator, role: 'admin' }, document: draft, download: [userDeny], allowed: false },
  ];
  for (const { user, document, allowed, ...rules } of cases) {
    const client = { query: permissions(rules) };
    const request = { user, document, action: 'download' };
    assert.equal(await workflow.canUserPerformDocumentAction(client, request), allowed);
    const explanation = await workflow.getEffectivePermissionExplanation(client, {
      ...request, documentType: document.document_type,
    });
    assert.equal(explanation.final_decision, allowed);
  }
});

async function useRoutes(t, root, pool) {
  const prior = process.env.UPLOAD_DIR;
  process.env.UPLOAD_DIR = root;
  const routePath = '../src/routes/docutracker';
  const restoreDb = withMockedModule('../src/config/db', { pool });
  const restoreAuth = withMockedModule('../src/middleware/auth', { authMiddleware() {} });
  const restoreRbac = withMockedModule('../src/middleware/rbac', { requireAdmin() {} });
  clearModule(routePath);
  clearModule('../src/routes/docutrackerPrintTemplates');
  t.after(() => {
    clearModule(routePath);
    clearModule('../src/routes/docutrackerPrintTemplates');
    restoreRbac();
    restoreAuth();
    restoreDb();
    if (prior === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = prior;
  });
  const router = require(routePath);
  return async (method, endpoint, request) => {
    const route = router.stack.find((layer) => layer.route?.path === endpoint && layer.route.methods[method]);
    assert.ok(route);
    const result = {
      statusCode: 200, headers: {},
      status(code) { this.statusCode = code; return this; },
      setHeader(name, value) { this.headers[name] = value; },
      json(body) { this.body = body; return this; },
      send(body) { this.body = body; return this; },
    };
    await route.route.stack.at(-1).handle({ params: { id: documentId }, query: {}, user: creator, ...request }, result);
    return result;
  };
}

test('attachment preview and download verify legacy uploads, ownership and historical references', async (t) => {
  const root = await fixtureDirectory(t);
  await fs.mkdir(path.dirname(path.join(root, legacyPath)));
  await fs.writeFile(path.join(root, legacyPath), pdf);
  const doc = { ...draft, file_path: legacyPath, file_name: 'original.pdf' };
  const file = { id: fileId, file_path: legacyPath, file_name: doc.file_name,
    file_kind: 'attachment', mime_type: 'application/pdf', file_size: pdf.length, uploaded_by: creator.id };
  let fileRow = file;
  let referenced = false;
  let download = [];
  const pool = { async query(sql, params) {
    if (sql.startsWith('SELECT * FROM docutracker_documents')) return rows([doc]);
    if (sql.startsWith('SELECT id, file_path')) {
      assert.match(sql, /WHERE document_id = \$1::uuid AND file_path = \$2 AND file_name = \$3 AND is_current/);
      assert.deepEqual(params, [documentId, legacyPath, doc.file_name]);
      return rows(fileRow ? [fileRow] : []);
    }
    if (sql.startsWith('SELECT EXISTS')) {
      assert.deepEqual(params, [path.basename(legacyPath), documentId, fileId]);
      assert.match(sql, /FROM docutracker_oic_designations/);
      assert.match(sql, /FROM docutracker_oic_memo_extractions/);
      return rows([{ referenced }]);
    }
    return permissions({ download })(sql, params);
  } };
  const call = await useRoutes(t, root, pool);
  const read = (query, user = creator) => call('get', '/documents/:id/attachment', { query, user });
  for (const [query, disposition] of [[{}, 'inline'], [{ download: '1' }, 'attachment']]) {
    const result = await read(query);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body, pdf);
    assert.match(result.headers['Content-Disposition'], new RegExp(`^${disposition}`));
    assert.equal(result.headers['Cache-Control'], 'no-store');
  }
  download = [{ role_id: 'employee', document_type: 'memo', granted: false }];
  assert.equal((await read({})).statusCode, 403);
  assert.equal((await read({ download: 'true' })).statusCode, 403);
  download = [];
  assert.equal((await read({}, outsider)).statusCode, 403);

  doc.registration_mode = 'external';
  fileRow = { ...file, file_kind: 'registration_reference' };
  assert.equal((await read({})).statusCode, 200);
  fileRow = { ...fileRow, uploaded_by: outsider.id };
  assert.equal((await read({})).statusCode, 404);
  fileRow = null;
  assert.equal((await read({})).statusCode, 404);
  doc.registration_mode = 'native';
  fileRow = { ...file, mime_type: null, file_size: null };
  assert.equal((await read({})).statusCode, 404);
  fileRow = file;
  referenced = true;
  assert.equal((await read({})).statusCode, 404);
  referenced = false;
  doc.file_path = 'other-module/original.pdf';
  assert.equal((await read({})).statusCode, 404);
});

test('physical signature evidence keeps authorized access and checks the document and signer links', async (t) => {
  const root = await fixtureDirectory(t);
  const upload = await storage.storeUploadedAttachment(root, { originalname: 'evidence.pdf', buffer: pdf });
  const doc = { ...draft, status: 'in_review', current_holder_id: reviewer.id };
  let download = [];
  const pool = { async query(sql, params) {
    if (sql.startsWith('SELECT * FROM docutracker_documents')) return rows([doc]);
    if (sql.startsWith('SELECT df.id')) {
      assert.match(sql, /df\.document_id = ps\.document_id/);
      assert.match(sql, /df\.uploaded_by IS NOT DISTINCT FROM ps\.signed_by/);
      assert.deepEqual(params, [fileId, documentId]);
      return rows([{ id: fileId, file_path: upload.relPath, file_name: 'evidence.pdf',
        file_size: upload.size, checksum: upload.checksum }]);
    }
    if (sql.startsWith('SELECT EXISTS')) return rows([{ referenced: false }]);
    return permissions({ download })(sql, params);
  } };
  const call = await useRoutes(t, root, pool);
  const read = (user) => call('get', '/documents/:id/physical-signatures/:signatureId/evidence', {
    user, params: { id: documentId, signatureId: fileId },
  });
  assert.deepEqual((await read(reviewer)).body, pdf);
  assert.equal((await read(outsider)).statusCode, 403);
  download = [{ user_id: reviewer.id, document_type: 'memo', granted: false }];
  assert.equal((await read(reviewer)).statusCode, 403);
});

test('draft cleanup leaves shared files and failed deletions intact and unlinks only after commit', async (t) => {
  const root = await fixtureDirectory(t);
  const file = await storage.storeUploadedAttachment(root, { originalname: 'draft.pdf', buffer: pdf });
  const doc = { ...draft, file_path: file.relPath, file_name: file.originalname };
  const fileRow = { id: fileId, file_path: file.relPath, file_name: file.originalname,
    file_kind: 'attachment', file_size: file.size, mime_type: file.mimetype };
  let shared = true;
  let failDelete = false;
  let committed = false;
  let deletionAttempted = false;
  let simulatedCleanupError = false;
  const client = { async query(sql) {
    if (sql === 'COMMIT') committed = true;
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return rows([]);
    if (sql.includes('FOR UPDATE')) return rows([doc]);
    if (sql.includes('FROM docutracker_permissions')) return rows([]);
    if (sql.includes(') AS protected')) return rows([{ protected: false }]);
    if (sql.includes('FROM docutracker_signature_fields')) return rows([]);
    if (sql.startsWith('SELECT id, file_path')) return rows([fileRow]);
    if (sql.startsWith('SELECT EXISTS')) return rows([{ referenced: shared }]);
    if (sql.startsWith('DELETE FROM docutracker_documents')) {
      deletionAttempted = true;
      if (failDelete) throw Object.assign(new Error('Synthetic delete failure'), { code: 'VALIDATION' });
      return rows([]);
    }
    assert.fail(`Unexpected query: ${sql}`);
  }, release() {} };
  const cleanup = { async query(sql) {
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return rows([]);
    assert.equal(committed, true, 'Physical cleanup must follow commit');
    if (sql.startsWith('LOCK TABLE')) {
      assert.match(sql, /IN SHARE MODE NOWAIT/);
      if (simulatedCleanupError) throw Object.assign(new Error('Synthetic lock conflict'), { code: '55P03' });
      return rows([]);
    }
    assert.match(sql, /^SELECT EXISTS/);
    return rows([{ referenced: shared }]);
  }, release() {} };
  const pool = { async connect() { return committed ? cleanup : client; } };
  const call = await useRoutes(t, root, pool);
  const remove = (user) => call('delete', '/documents/:id', { user });
  assert.equal((await remove(outsider)).statusCode, 403);
  assert.equal(deletionAttempted, false);
  assert.equal((await remove(creator)).statusCode, 200);
  assert.deepEqual(await fs.readFile(file.path), pdf);
  shared = false;
  failDelete = true;
  committed = false;
  assert.equal((await remove(creator)).statusCode, 400);
  assert.equal(committed, false);
  assert.deepEqual(await fs.readFile(file.path), pdf);
  failDelete = false;
  simulatedCleanupError = true;
  assert.equal((await remove(creator)).statusCode, 200);
  assert.deepEqual(await fs.readFile(file.path), pdf);
  committed = false;
  simulatedCleanupError = false;
  assert.equal((await remove(creator)).statusCode, 200);
  await assert.rejects(fs.stat(file.path), { code: 'ENOENT' });
});
