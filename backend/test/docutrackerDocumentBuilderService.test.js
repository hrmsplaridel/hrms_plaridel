const test = require('node:test');
require('./helpers/isolatedSignatureDependencies');
const assert = require('node:assert/strict');

const {
  getDocumentBuilder,
  saveDocumentBuilder,
  createSignatureAsset,
  listSavedSignatureAssets,
  renameSavedSignatureAsset,
  removeSavedSignatureAsset,
  signDocumentField,
  addOwnSignatureField,
  moveSignedDocumentField,
} = require('../src/services/docutrackerDocumentBuilderService');

function memoSignatoryLookupRows(sql) {
  if (
    sql.includes('FROM docutracker_permissions') ||
    sql.includes('FROM docutracker_official_signatories') ||
    sql.includes('FROM departments') ||
    sql.includes('mayor_office_staff') ||
    sql.includes('u.id = $1') ||
    sql.includes("WHERE LOWER(COALESCE(u.role, '')) = 'mayor'")
  ) {
    return { rowCount: 0, rows: [] };
  }
  return null;
}

const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

test('an explicit employee View denial prevents assigned signers from reading builder content', async () => {
  const user = { id: '33333333-3333-4333-8333-333333333333', role: 'employee' };
  const document = {
    id: '11111111-1111-4111-8111-111111111111', document_type: 'memo', status: 'in_review',
  };
  const pool = { async query(sql) {
    if (sql.includes('SELECT * FROM docutracker_documents')) return { rows: [document], rowCount: 1 };
    if (sql.includes('FROM docutracker_permissions')) {
      return { rows: [{ user_id: user.id, document_type: 'memo', granted: false }], rowCount: 1 };
    }
    assert.fail(`A denied signer must not trigger builder serialization or a signer fallback: ${sql}`);
  } };
  await assert.rejects(getDocumentBuilder(pool, user, document.id), { code: 'FORBIDDEN' });
});

test('new builder content starts with the printable letterhead format', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const userId = '33333333-3333-4333-8333-333333333333';
  const document = {
    id: documentId,
    document_type: 'memo',
    status: 'draft',
    created_by: userId,
  };
  const pool = {
    async query(sql) {
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT format_version, pages, revision')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT f.*')) {
        return { rowCount: 0, rows: [] };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected query: ${sql}`);
    },
  };

  const result = await getDocumentBuilder(
    pool,
    { id: userId, role: 'admin' },
    documentId
  );

  assert.equal(result.format_version, 2);
  assert.deepEqual(result.pages, [[{ insert: '\n' }]]);
});

test('builder fields carry the assigned signer role and current position', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const userId = '33333333-3333-4333-8333-333333333333';
  const document = {
    id: documentId,
    document_type: 'memo',
    status: 'draft',
    created_by: userId,
  };
  let fieldsSql = '';
  const pool = {
    async query(sql) {
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT format_version, pages, revision')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT f.*')) {
        fieldsSql = sql;
        return {
          rowCount: 1,
          rows: [{
            id: 'field-1',
            assigned_signer_id: userId,
            assigned_signer_name: 'Prepared Person',
            assigned_signer_role: 'hr',
            assigned_signer_position: 'HRMO III',
            label: 'Prepared by',
          }],
        };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected query: ${sql}`);
    },
  };

  const result = await getDocumentBuilder(pool, { id: userId, role: 'admin' }, documentId);

  assert.match(fieldsSql, /FROM assignments a/);
  assert.match(fieldsSql, /'Municipal Mayor'/);
  assert.match(fieldsSql, /AS assigned_signer_position/);
  assert.match(fieldsSql, /AS assigned_signer_role/);
  assert.equal(result.signature_fields[0].assigned_signer_position, 'HRMO III');
  assert.equal(result.signature_fields[0].assigned_signer_role, 'hr');
  assert.equal(result.signature_fields[0].can_sign, true);
});

test('first builder save persists printable format version 2', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const userId = '33333333-3333-4333-8333-333333333333';
  const document = {
    id: documentId,
    document_type: 'memo',
    status: 'draft',
    created_by: userId,
  };
  let contentInsertParams;
  const client = {
    async query(sql, params = []) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT revision FROM docutracker_document_contents')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('INSERT INTO docutracker_document_contents')) {
        contentInsertParams = params;
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_signature_fields')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('UPDATE docutracker_documents')) {
        return { rowCount: 1, rows: [] };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
    release() {},
  };
  const pool = {
    async connect() {
      return client;
    },
    async query(sql) {
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT format_version, pages, revision')) {
        return {
          rowCount: 1,
          rows: [{ format_version: 2, pages: [[{ insert: '\n' }]], revision: 1 }],
        };
      }
      if (sql.includes('SELECT f.*')) {
        return { rowCount: 0, rows: [] };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected response query: ${sql}`);
    },
  };

  const result = await saveDocumentBuilder(
    pool,
    { id: userId, role: 'admin' },
    documentId,
    {
      pages: [[{ insert: '\n' }]],
      signature_fields: [],
      revision: 0,
    }
  );

  assert.equal(contentInsertParams[1], 2);
  assert.equal(result.format_version, 2);
});

test('createSignatureAsset validates and stores a current-user PNG', async () => {
  let queryArgs;
  const pool = {
    async query(sql, params) {
      queryArgs = { sql, params };
      return {
        rows: [{
          id: 'asset-1',
          owner_user_id: 'user-1',
          mime_type: 'image/png',
          source_type: 'drawn',
          is_saved: true,
          image_base64: onePixelPng.toString('base64'),
        }],
      };
    },
  };

  const result = await createSignatureAsset(pool, { id: 'user-1' }, {
    image_base64: onePixelPng.toString('base64'),
    mime_type: 'image/png',
    source_type: 'drawn',
    is_saved: true,
  });

  assert.equal(result.id, 'asset-1');
  assert.equal(queryArgs.params[0], 'user-1');
  assert.notDeepEqual(queryArgs.params[1], onePixelPng);
  assert.deepEqual(require('../src/services/signatureSecurity').decryptSignature(queryArgs.params[1],
    {assetId:queryArgs.params[6],ownerId:'user-1',mimeType:'image/png'}),onePixelPng);
});

test('createSignatureAsset rejects mismatched image content before database write', async () => {
  const pool = {
    async query() {
      throw new Error('database should not be called');
    },
  };

  await assert.rejects(
    createSignatureAsset(pool, { id: 'user-1' }, {
      image_base64: Buffer.from('not a png').toString('base64'),
      mime_type: 'image/png',
      source_type: 'uploaded',
    }),
    (error) => error.code === 'VALIDATION'
  );
});

test('saved signature lookup is scoped to the authenticated owner', async () => {
  let params;
  const pool = {
    async query(_sql, queryParams) {
      params = queryParams;
      return { rows: [] };
    },
  };

  await listSavedSignatureAssets(pool, { id: 'owner-7' });
  assert.deepEqual(params, ['owner-7']);
});

test('saved signature rename is scoped to its authenticated owner', async () => {
  let queryArgs;
  const pool = {
    async query(sql, params) {
      queryArgs = { sql, params };
      return {
        rowCount: 1,
        rows: [{
          id: params[0],
          owner_user_id: params[1],
          display_name: params[2],
          is_saved: true,
        }],
      };
    },
  };

  const result = await renameSavedSignatureAsset(
    pool,
    { id: '33333333-3333-4333-8333-333333333333' },
    '44444444-4444-4444-8444-444444444444',
    '  Approval signature  '
  );

  assert.equal(result.display_name, 'Approval signature');
  assert.deepEqual(queryArgs.params, [
    '44444444-4444-4444-8444-444444444444',
    '33333333-3333-4333-8333-333333333333',
    'Approval signature',
  ]);
  assert.match(queryArgs.sql, /owner_user_id = \$2::uuid/);
  assert.match(queryArgs.sql, /is_saved = true/);
});

test('saved signature removal hides it without deleting historical data', async () => {
  let queryArgs;
  const pool = {
    async query(sql, params) {
      queryArgs = { sql, params };
      return { rowCount: 1, rows: [{ id: params[0] }] };
    },
  };

  await removeSavedSignatureAsset(
    pool,
    { id: '33333333-3333-4333-8333-333333333333' },
    '44444444-4444-4444-8444-444444444444'
  );

  assert.deepEqual(queryArgs.params, [
    '44444444-4444-4444-8444-444444444444',
    '33333333-3333-4333-8333-333333333333',
  ]);
  assert.match(queryArgs.sql, /SET is_saved = false/);
  assert.doesNotMatch(queryArgs.sql, /DELETE FROM/i);
});

test('saved signature changes do not reveal another user signature', async () => {
  const pool = {
    async query() {
      return { rowCount: 0, rows: [] };
    },
  };

  await assert.rejects(
    renameSavedSignatureAsset(
      pool,
      { id: '33333333-3333-4333-8333-333333333333' },
      '44444444-4444-4444-8444-444444444444',
      'Not mine'
    ),
    (error) => error.code === 'NOT_FOUND'
  );
  await assert.rejects(
    removeSavedSignatureAsset(
      pool,
      { id: '33333333-3333-4333-8333-333333333333' },
      '44444444-4444-4444-8444-444444444444'
    ),
    (error) => error.code === 'NOT_FOUND'
  );
});

test('another user cannot sign a Memo slot assigned to someone else', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const fieldId = '22222222-2222-4222-8222-222222222222';
  const creatorId = '33333333-3333-4333-8333-333333333333';
  const mayorId = '66666666-6666-4666-8666-666666666666';
  const document = {
    id: documentId,
    document_type: 'memo',
    status: 'draft',
    created_by: creatorId,
  };
  const approvedSlot = {
    id: fieldId,
    document_id: documentId,
    page_number: 1,
    assigned_signer_id: mayorId,
    label: 'Approved by',
  };
  const writes = [];
  const client = {
    async query(sql) {
      if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] };
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT * FROM docutracker_signature_fields')) {
        return { rowCount: 1, rows: [approvedSlot] };
      }
      writes.push(sql);
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const pool = { async connect() { return client; } };

  await assert.rejects(
    signDocumentField(
      pool,
      { id: creatorId, role: 'admin' },
      documentId,
      fieldId,
      { signature_asset_id: '55555555-5555-4555-8555-555555555555' }
    ),
    (error) => error.code === 'FORBIDDEN' && /assigned signer/.test(error.message)
  );
  assert.equal(
    writes.some((sql) => /UPDATE docutracker_signature_fields|INSERT/.test(sql)),
    false
  );
});

test('signing freezes the printed name, position and role of the signer', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const fieldId = '22222222-2222-4222-8222-222222222222';
  const mayorId = '66666666-6666-4666-8666-666666666666';
  const assetId = '55555555-5555-4555-8555-555555555555';
  const document = {
    id: documentId,
    document_type: 'memo',
    status: 'pending',
    created_by: mayorId,
  };
  const approvedSlot = {
    id: fieldId,
    document_id: documentId,
    page_number: 1,
    assigned_signer_id: mayorId,
    label: 'Approved by',
  };
  let signerSql = '';
  let updateSql = '';
  let updateParams;
  const client = {
    async query(sql, params = []) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT * FROM docutracker_signature_fields')) {
        return { rowCount: 1, rows: [approvedSlot] };
      }
      if (sql.includes('SELECT id FROM docutracker_signature_assets')) {
        return { rowCount: 1, rows: [{ id: assetId }] };
      }
      if (sql.includes('FROM users signer')) {
        signerSql = sql;
        return {
          rowCount: 1,
          rows: [{ full_name: 'Signing Mayor', signer_role: 'mayor', signer_position: 'Municipal Mayor' }],
        };
      }
      if (sql.includes('UPDATE docutracker_signature_fields SET')) {
        updateSql = sql;
        updateParams = params;
        return { rowCount: 1, rows: [{}] };
      }
      if (sql.includes('INSERT INTO docutracker_document_history')) {
        return { rowCount: 1, rows: [] };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
    release() {},
  };
  const pool = {
    async connect() {
      return client;
    },
    async query(sql) {
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  await signDocumentField(pool, { id: mayorId, role: 'admin' }, documentId, fieldId, {
    signature_asset_id: assetId,
  });

  // Same identity rule as the live (unsigned) signatory line.
  assert.match(signerSql, /FROM assignments a/);
  assert.match(signerSql, /'Municipal Mayor'/);
  assert.match(signerSql, /is_active = true/);
  assert.match(updateSql, /signer_name_snapshot = \$3/);
  assert.match(updateSql, /signer_position_snapshot = \$6/);
  assert.match(updateSql, /signer_role_snapshot = \$7/);
  assert.match(updateSql, /assigned_signer_id = \$2/);
  assert.deepEqual(updateParams, [
    assetId,
    mayorId,
    'Signing Mayor',
    fieldId,
    documentId,
    'Municipal Mayor',
    'mayor',
  ]);
});

test('signed fields keep their snapshot when the live directory changes', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const preparerId = '33333333-3333-4333-8333-333333333333';
  const document = {
    id: documentId,
    document_type: 'memo',
    status: 'approved',
    created_by: preparerId,
  };
  const pool = {
    async query(sql) {
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT format_version, pages, revision')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT f.*')) {
        return {
          rowCount: 1,
          rows: [{
            id: 'field-1',
            assigned_signer_id: preparerId,
            label: 'Prepared by',
            signed_by: preparerId,
            signed_at: new Date('2026-10-01T00:00:00.000Z'),
            locked_at: new Date('2026-10-01T00:00:00.000Z'),
            signer_name_snapshot: 'Original Name',
            signer_position_snapshot: 'HRMO III',
            signer_role_snapshot: 'hr',
            assigned_signer_name: 'Renamed Person',
            assigned_signer_role: 'hr',
            assigned_signer_position: 'HRMO IV',
          }],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const result = await getDocumentBuilder(pool, { id: preparerId, role: 'admin' }, documentId);
  const field = result.signature_fields[0];

  assert.equal(field.signer_name_snapshot, 'Original Name');
  assert.equal(field.signer_position_snapshot, 'HRMO III');
  assert.equal(field.signer_role_snapshot, 'hr');
  assert.equal(field.assigned_signer_position, 'HRMO IV');
});

test('assigned signer can replace a locked signature with a new audit entry', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const fieldId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';
  const previousAssetId = '44444444-4444-4444-8444-444444444444';
  const replacementAssetId = '55555555-5555-4555-8555-555555555555';
  const document = {
    id: documentId,
    document_type: 'memo',
    status: 'pending',
    created_by: userId,
  };
  const lockedField = {
    id: fieldId,
    document_id: documentId,
    page_number: 1,
    position_x: 0.1,
    position_y: 0.7,
    width: 0.3,
    height: 0.12,
    assigned_signer_id: userId,
    label: 'Sign Here',
    signature_asset_id: previousAssetId,
    signed_at: new Date('2026-08-30T00:00:00.000Z'),
    locked_at: new Date('2026-08-30T00:00:00.000Z'),
  };
  let historyParams;
  let updateParams;

  const client = {
    async query(sql, params = []) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT * FROM docutracker_signature_fields')) {
        return { rowCount: 1, rows: [lockedField] };
      }
      if (sql.includes('SELECT id FROM docutracker_signature_assets')) {
        return { rowCount: 1, rows: [{ id: replacementAssetId }] };
      }
      if (sql.includes('FROM users signer')) {
        return {
          rowCount: 1,
          rows: [{ full_name: 'Assigned Signer', signer_role: 'admin', signer_position: null }],
        };
      }
      if (sql.includes('UPDATE docutracker_signature_fields SET')) {
        updateParams = params;
        return { rowCount: 1, rows: [{ ...lockedField }] };
      }
      if (sql.includes('INSERT INTO docutracker_document_history')) {
        historyParams = params;
        return { rowCount: 1, rows: [] };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
    release() {},
  };
  const pool = {
    async connect() {
      return client;
    },
    async query(sql) {
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT format_version, pages, revision')) {
        return {
          rowCount: 1,
          rows: [{ format_version: 2, pages: [[{ insert: '\n' }]], revision: 1 }],
        };
      }
      if (sql.includes('SELECT f.*')) {
        return {
          rowCount: 1,
          rows: [{
            ...lockedField,
            signature_asset_id: replacementAssetId,
            assigned_signer_name: 'Assigned Signer',
            signature_image_base64: onePixelPng.toString('base64'),
          }],
        };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected response query: ${sql}`);
    },
  };

  const result = await signDocumentField(
    pool,
    { id: userId, role: 'admin' },
    documentId,
    fieldId,
    { signature_asset_id: replacementAssetId }
  );

  assert.deepEqual(updateParams, [
    replacementAssetId,
    userId,
    'Assigned Signer',
    fieldId,
    documentId,
    null,
    'admin',
  ]);
  assert.equal(historyParams[3], 'Replaced signature field: Sign Here');
  assert.equal(result.signature_fields[0].can_sign, true);
});

test('user who is not the assigned signer cannot replace a locked signature', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const fieldId = '22222222-2222-4222-8222-222222222222';
  const assignedSignerId = '33333333-3333-4333-8333-333333333333';
  const otherUserId = '66666666-6666-4666-8666-666666666666';
  let rolledBack = false;
  const client = {
    async query(sql) {
      if (sql === 'BEGIN') return { rowCount: 0, rows: [] };
      if (sql === 'ROLLBACK') {
        rolledBack = true;
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return {
          rowCount: 1,
          rows: [{ id: documentId, document_type: 'memo', status: 'pending' }],
        };
      }
      if (sql.includes('SELECT * FROM docutracker_signature_fields')) {
        return {
          rowCount: 1,
          rows: [{
            id: fieldId,
            document_id: documentId,
            assigned_signer_id: assignedSignerId,
            locked_at: new Date('2026-08-30T00:00:00.000Z'),
          }],
        };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };

  await assert.rejects(
    signDocumentField(
      { connect: async () => client },
      { id: otherUserId, role: 'admin' },
      documentId,
      fieldId,
      { signature_asset_id: '55555555-5555-4555-8555-555555555555' }
    ),
    (error) => error.code === 'FORBIDDEN'
  );
  assert.equal(rolledBack, true);
});

test('assigned signer can move a signed field with a metadata audit entry', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const fieldId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';
  const assetId = '44444444-4444-4444-8444-444444444444';
  const document = {
    id: documentId,
    document_type: 'memo',
    status: 'pending',
    created_by: userId,
  };
  const signedField = {
    id: fieldId,
    document_id: documentId,
    page_number: 1,
    position_x: 0.1,
    position_y: 0.7,
    width: 0.3,
    height: 0.12,
    assigned_signer_id: userId,
    label: 'Sign Here',
    signature_asset_id: assetId,
    signed_at: new Date('2026-08-30T00:00:00.000Z'),
    locked_at: new Date('2026-08-30T00:00:00.000Z'),
  };
  let updateParams;
  let historyParams;
  const client = {
    async query(sql, params = []) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT * FROM docutracker_signature_fields')) {
        return { rowCount: 1, rows: [signedField] };
      }
      if (sql.includes('UPDATE docutracker_signature_fields SET')) {
        updateParams = params;
        return { rowCount: 1, rows: [{ ...signedField }] };
      }
      if (sql.includes('SELECT full_name FROM users')) {
        return { rowCount: 1, rows: [{ full_name: 'Assigned Signer' }] };
      }
      if (sql.includes('INSERT INTO docutracker_document_history')) {
        historyParams = params;
        return { rowCount: 1, rows: [] };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
    release() {},
  };
  const pool = {
    async connect() {
      return client;
    },
    async query(sql) {
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('SELECT format_version, pages, revision')) {
        return {
          rowCount: 1,
          rows: [{ format_version: 2, pages: [[{ insert: '\n' }]], revision: 1 }],
        };
      }
      if (sql.includes('SELECT f.*')) {
        return {
          rowCount: 1,
          rows: [{
            ...signedField,
            position_x: 0.4,
            position_y: 0.5,
            assigned_signer_name: 'Assigned Signer',
            signature_image_base64: onePixelPng.toString('base64'),
          }],
        };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected response query: ${sql}`);
    },
  };

  const result = await moveSignedDocumentField(
    pool,
    { id: userId, role: 'admin' },
    documentId,
    fieldId,
    { position_x: 0.4, position_y: 0.5 }
  );

  assert.deepEqual(updateParams, [0.4, 0.5, fieldId, documentId, userId]);
  assert.equal(historyParams[3], 'Moved signed field: Sign Here');
  assert.equal(result.signature_fields[0].position_x, 0.4);
  assert.equal(result.signature_fields[0].position_y, 0.5);
});

test('user who is not the assigned signer cannot move a signed field', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const fieldId = '22222222-2222-4222-8222-222222222222';
  const assignedSignerId = '33333333-3333-4333-8333-333333333333';
  const otherUserId = '66666666-6666-4666-8666-666666666666';
  let rolledBack = false;
  const client = {
    async query(sql) {
      if (sql === 'BEGIN') return { rowCount: 0, rows: [] };
      if (sql === 'ROLLBACK') {
        rolledBack = true;
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return {
          rowCount: 1,
          rows: [{ id: documentId, document_type: 'memo', status: 'pending' }],
        };
      }
      if (sql.includes('SELECT * FROM docutracker_signature_fields')) {
        return {
          rowCount: 1,
          rows: [{
            id: fieldId,
            document_id: documentId,
            assigned_signer_id: assignedSignerId,
            signature_asset_id: '44444444-4444-4444-8444-444444444444',
            signed_at: new Date('2026-08-30T00:00:00.000Z'),
            locked_at: new Date('2026-08-30T00:00:00.000Z'),
          }],
        };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };

  await assert.rejects(
    moveSignedDocumentField(
      { connect: async () => client },
      { id: otherUserId, role: 'admin' },
      documentId,
      fieldId,
      { position_x: 0.4, position_y: 0.5 }
    ),
    (error) => error.code === 'FORBIDDEN'
  );
  assert.equal(rolledBack, true);
});

function ownSignatureHarness({ assigned, status = 'in_review' }) {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const reviewerId = '77777777-7777-4777-8777-777777777777';
  const assetId = '55555555-5555-4555-8555-555555555555';
  const document = {
    id: documentId,
    document_type: 'memo',
    workflow_version: 1,
    current_step: 2,
    status,
    created_by: '33333333-3333-4333-8333-333333333333',
    current_holder_id: reviewerId,
  };
  const assigneeRows = assigned
    ? [{ is_enabled: true, allowed_actions: ['approve'], is_primary: true }]
    : [];
  const state = { inserted: null, signedParams: null, history: null, rolledBack: false };
  const client = {
    async query(sql, params = []) {
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rowCount: 0, rows: [] };
      if (sql === 'ROLLBACK') {
        state.rolledBack = true;
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('a.allowed_actions')) {
        return { rowCount: assigneeRows.length, rows: assigneeRows };
      }
      if (sql.includes('SELECT pages FROM docutracker_document_contents')) {
        return { rowCount: 1, rows: [{ pages: [[{ insert: '\n' }], [{ insert: '\n' }]] }] };
      }
      if (sql.includes('INSERT INTO docutracker_signature_fields')) {
        state.inserted = params;
        return {
          rowCount: 1,
          rows: [{
            id: params[0],
            document_id: documentId,
            assigned_signer_id: reviewerId,
            label: params[8],
            signature_asset_id: null,
            signed_at: null,
            locked_at: null,
          }],
        };
      }
      if (sql.includes('SELECT id FROM docutracker_signature_assets')) {
        return { rowCount: 1, rows: [{ id: assetId }] };
      }
      if (sql.includes('FROM users signer')) {
        return {
          rowCount: 1,
          rows: [{ full_name: 'Department Head', signer_role: 'employee', signer_position: 'Department Head' }],
        };
      }
      if (sql.includes('UPDATE docutracker_signature_fields SET')) {
        state.signedParams = params;
        return { rowCount: 1, rows: [{}] };
      }
      if (sql.includes('INSERT INTO docutracker_document_history')) {
        state.history = params;
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('UPDATE docutracker_documents SET updated_at')) {
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('routing_config')) return { rowCount: 0, rows: [] };
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
    release() {},
  };
  const pool = {
    async connect() {
      return client;
    },
    async query(sql) {
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      if (sql.includes('a.allowed_actions')) {
        return { rowCount: assigneeRows.length, rows: assigneeRows };
      }
      if (sql.includes('SELECT format_version, pages, revision')) {
        return { rowCount: 1, rows: [{ format_version: 2, pages: [[{ insert: '\n' }]], revision: 3 }] };
      }
      if (sql.includes('SELECT f.*')) return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    },
  };
  return { pool, state, documentId, reviewerId, assetId };
}

test('current step reviewer can add and sign their own field after submission', async () => {
  const { pool, state, documentId, reviewerId, assetId } = ownSignatureHarness({ assigned: true });
  const result = await addOwnSignatureField(
    pool,
    { id: reviewerId, role: 'employee' },
    documentId,
    {
      page_number: 2,
      position_x: 0.1,
      position_y: 0.7,
      width: 0.3,
      height: 0.12,
      assigned_signer_id: '99999999-9999-4999-8999-999999999999',
      signature_asset_id: assetId,
    }
  );

  assert.equal(state.inserted[2], 2);
  assert.equal(state.inserted[7], reviewerId);
  assert.equal(state.inserted[8], 'Signature');
  assert.equal(state.signedParams[1], reviewerId);
  assert.equal(state.history[3], 'Signed field: Signature');
  assert.equal(state.rolledBack, false);
  assert.equal(result.can_add_own_signature, true);
  assert.equal(result.can_edit_layout, false);
});

test('users outside the current step cannot add their own signature field', async () => {
  for (const scenario of [
    { assigned: false },
    { assigned: true, status: 'approved' },
  ]) {
    const { pool, state, documentId, reviewerId, assetId } = ownSignatureHarness(scenario);
    await assert.rejects(
      addOwnSignatureField(pool, { id: reviewerId, role: 'employee' }, documentId, {
        page_number: 1,
        position_x: 0.1,
        position_y: 0.7,
        width: 0.3,
        height: 0.12,
        signature_asset_id: assetId,
      }),
      (error) => error.code === 'FORBIDDEN'
    );
    assert.equal(state.inserted, null);
    assert.equal(state.rolledBack, true);
  }
});

test('saveDocumentBuilder rejects content changes after submission without writing', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const userId = '33333333-3333-4333-8333-333333333333';
  const document = {
    id: documentId,
    document_type: 'memo',
    status: 'in_review',
    created_by: userId,
    current_holder_id: '77777777-7777-4777-8777-777777777777',
    current_step: 1,
    sent_time: '2026-10-01T00:00:00.000Z',
  };
  const statements = [];
  const client = {
    async query(sql) {
      statements.push(sql);
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return { rowCount: 1, rows: [document] };
      }
      const signatoryLookup = memoSignatoryLookupRows(sql);
      if (signatoryLookup) return signatoryLookup;
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
    release() {},
  };
  const pool = { connect: async () => client };

  await assert.rejects(
    saveDocumentBuilder(pool, { id: userId, role: 'admin' }, documentId, {
      pages: [[{ insert: 'changed\n' }]],
      signature_fields: [],
      revision: 1,
    }),
    (error) => {
      assert.equal(error.code, 'FORBIDDEN');
      assert.match(error.message, /read-only/);
      return true;
    }
  );
  assert.equal(statements.some((sql) => sql.includes('INSERT INTO docutracker_document_contents')), false);
  assert.equal(statements.some((sql) => sql.includes('docutracker_signature_fields')), false);
});

test('opening a memo does not insert or rewrite signature rows', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const userId = '33333333-3333-4333-8333-333333333333';
  const headId = 'de7161b5-5411-4c17-bfdd-90bd34cbfd2c';
  const hrId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const signedField = {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    assigned_signer_id: userId,
    assigned_signer_name: 'Kristoffer Zapitan',
    label: 'Signature',
    position_x: 0.046,
    position_y: 0.476,
    width: 0.3,
    height: 0.12,
    locked_at: '2026-09-10T02:15:00.000Z',
    signed_at: '2026-09-10T02:15:00.000Z',
  };

  for (const status of ['overdue', 'approved', 'pending']) {
    const statements = [];
    const document = {
      id: documentId,
      document_type: 'memo',
      status,
      created_by: userId,
      current_holder_id: status === 'pending' ? null : userId,
      current_step: status === 'pending' ? null : 2,
      sent_time: status === 'pending' ? null : '2026-09-01T00:00:00.000Z',
    };
    const pool = {
      async query(sql) {
        statements.push(sql);
        if (/\b(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
          throw new Error(`unexpected write while opening ${status}: ${sql}`);
        }
        if (sql.includes('SELECT * FROM docutracker_documents')) {
          return { rowCount: 1, rows: [document] };
        }
        if (sql.includes('FROM departments')) {
          return { rowCount: 1, rows: [{ id: hrId }] };
        }
        if (sql.includes('primary_reviewer_designations')) {
          return { rowCount: 1, rows: [{ reviewer_id: headId, reviewer_name: 'Dann Zapitan' }] };
        }
        if (sql.includes('WHERE u.id = $1')) {
          return {
            rowCount: 1,
            rows: [{
              full_name: 'Dann Zapitan',
              signer_role: 'hr',
              signer_position: 'Department Head',
            }],
          };
        }
        if (sql.includes('SELECT format_version, pages, revision')) {
          return {
            rowCount: 1,
            rows: [{ format_version: 2, pages: [[{ insert: 'MEMORANDUM\n' }]], revision: 1 }],
          };
        }
        if (sql.includes('SELECT f.*')) {
          return { rowCount: 1, rows: [signedField] };
        }
        return { rowCount: 0, rows: [] };
      },
    };

    const first = await getDocumentBuilder(pool, { id: userId, role: 'admin' }, documentId);
    const second = await getDocumentBuilder(pool, { id: userId, role: 'admin' }, documentId);

    assert.equal(first.signature_fields.length, 1);
    assert.equal(first.signature_fields[0].label, 'Signature');
    assert.equal(first.signature_fields[0].position_x, 0.046);
    assert.equal(second.signature_fields[0].position_y, 0.476);
    assert.equal(first.revision, 1);
    assert.equal(second.revision, 1);
    assert.equal(first.memo_signatories.prepared_by.id, headId);
    assert.equal(statements.some((sql) => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql)), false);
  }
});
