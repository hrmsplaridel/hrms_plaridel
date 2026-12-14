const test = require('node:test');
const assert = require('node:assert/strict');
const {
  snapshotFromTypeDefault,
  resolvedPrintVersionId,
  printSnapshotMeta,
  isBuiltinOfficialType,
} = require('../src/services/docutrackerPrintSnapshot');

test('builtin memo and purchase request are official types', () => {
  assert.equal(isBuiltinOfficialType('memo'), true);
  assert.equal(isBuiltinOfficialType('purchaseRequest'), true);
  assert.equal(isBuiltinOfficialType('travel_order'), false);
});

test('snapshotFromTypeDefault returns official when type has no custom layout', async () => {
  const db = {
    async query() {
      return { rows: [{ version_id: null, print_layout: null }] };
    },
  };
  assert.deepEqual(await snapshotFromTypeDefault(db, 'memo'), {
    print_form_selection: 'official',
    print_template_version_id: null,
  });
});

test('snapshotFromTypeDefault returns custom when type points at a layout version', async () => {
  const versionId = '10000000-0000-4000-8000-000000000099';
  const db = {
    async query() {
      return {
        rows: [{ version_id: versionId, print_layout: { elements: [] } }],
      };
    },
  };
  assert.deepEqual(await snapshotFromTypeDefault(db, 'travel_order'), {
    print_form_selection: 'custom',
    print_template_version_id: versionId,
  });
});

test('resolvedPrintVersionId freezes custom and official snapshots', () => {
  const typeCurrent = '10000000-0000-4000-8000-000000000001';
  const frozen = '10000000-0000-4000-8000-000000000002';
  assert.equal(
    resolvedPrintVersionId(
      {
        print_form_selection: 'custom',
        print_template_version_id: frozen,
        document_type: 'travel_order',
      },
      typeCurrent,
    ),
    frozen,
  );
  assert.equal(
    resolvedPrintVersionId(
      {
        print_form_selection: 'official',
        print_template_version_id: null,
        document_type: 'memo',
      },
      typeCurrent,
    ),
    null,
  );
});

test('legacy unset memo ignores live type template; custom types may follow type', () => {
  const typeCurrent = '10000000-0000-4000-8000-000000000001';
  assert.equal(
    resolvedPrintVersionId(
      {
        print_form_selection: 'unset',
        print_template_version_id: null,
        document_type: 'memo',
      },
      typeCurrent,
    ),
    null,
  );
  assert.equal(
    resolvedPrintVersionId(
      {
        print_form_selection: 'unset',
        print_template_version_id: null,
        document_type: 'travel_order',
      },
      typeCurrent,
    ),
    typeCurrent,
  );
});

test('printSnapshotMeta marks unset as legacy', () => {
  assert.deepEqual(printSnapshotMeta({ print_form_selection: 'custom' }), {
    print_form_selection: 'custom',
    print_snapshot_legacy: false,
  });
  assert.deepEqual(printSnapshotMeta({ print_form_selection: 'unset' }), {
    print_form_selection: 'unset',
    print_snapshot_legacy: true,
  });
});
