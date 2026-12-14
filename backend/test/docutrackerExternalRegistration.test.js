const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateExternalRegistrationInput,
  registerExternalDocument,
  checkDuplicateOfficialNumber,
} = require('../src/services/docutrackerWorkflowService');
const { saveDocumentBuilder } = require('../src/services/docutrackerDocumentBuilderService');
const { receivingHandoff } = require('../src/services/docutrackerPhysicalCustodyService');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const DEPT_ID = '33333333-3333-4333-8333-333333333333';
const DOC_ID = '44444444-4444-4444-8444-444444444444';

function basePhysicalInput(overrides = {}) {
  return {
    document_type: 'memo',
    title: 'External Budget Circular 2026',
    official_document_number: 'MEMO-2026-015',
    document_format: 'physical_only',
    original_document_date: '2026-12-01',
    physical_page_count: 4,
    physical_condition: 'intact',
    supporting_attachments_summary: '2 annexes',
    registration_acknowledged: true,
    idempotency_key: 'reg-key-001',
    ...overrides,
  };
}

test('validateExternalRegistrationInput enforces format-specific rules and acknowledgment', () => {
  const validPhysical = validateExternalRegistrationInput(basePhysicalInput());
  assert.equal(validPhysical.confidentiality_level, 'internal');
  for (const level of ['public', 'internal', 'confidential', 'restricted']) {
    assert.equal(validateExternalRegistrationInput(basePhysicalInput({ confidentiality_level: level })).confidentiality_level, level);
  }
  assert.throws(() => validateExternalRegistrationInput(basePhysicalInput({ confidentiality_level: null })),
    { code: 'VALIDATION' });
  assert.equal(validPhysical.document_format, 'physical_only');
  assert.equal(validPhysical.physical_page_count, 4);
  assert.equal(validPhysical.physical_condition, 'intact');
  assert.equal(validPhysical.official_document_number, 'MEMO-2026-015');

  // Official document number is optional
  const unnumbered = validateExternalRegistrationInput(
    basePhysicalInput({ official_document_number: '   ' })
  );
  assert.equal(unnumbered.official_document_number, null);

  // Missing acknowledgment rejected
  assert.throws(
    () => validateExternalRegistrationInput(basePhysicalInput({ registration_acknowledged: false })),
    (err) => err.code === 'VALIDATION'
  );

  // Damaged/incomplete requires condition notes
  assert.throws(
    () =>
      validateExternalRegistrationInput(
        basePhysicalInput({ physical_condition: 'damaged', physical_condition_notes: '' })
      ),
    (err) => err.code === 'VALIDATION'
  );
  const validDamaged = validateExternalRegistrationInput(
    basePhysicalInput({
      physical_condition: 'damaged',
      physical_condition_notes: 'Torn lower-right corner on page 2',
    })
  );
  assert.equal(validDamaged.physical_condition_notes, 'Torn lower-right corner on page 2');

  // physical_only rejects uploaded file
  assert.throws(
    () =>
      validateExternalRegistrationInput(
        basePhysicalInput({ file_path: 'docutracker/a.pdf', file_name: 'a.pdf' })
      ),
    (err) => err.code === 'VALIDATION'
  );

  // digital_only requires file and clears physical fields
  assert.throws(
    () =>
      validateExternalRegistrationInput({
        document_type: 'memo',
        title: 'Scanned Letter',
        document_format: 'digital_only',
        registration_acknowledged: true,
      }),
    (err) => err.code === 'VALIDATION'
  );
  const validDigital = validateExternalRegistrationInput({
    document_type: 'memo',
    title: 'Scanned Letter',
    document_format: 'digital_only',
    physical_page_count: 9,
    physical_condition: 'intact',
    file_path: 'docutracker/dt_abc.pdf',
    file_name: 'letter.pdf',
    registration_acknowledged: true,
  });
  assert.equal(validDigital.physical_page_count, null);
  assert.equal(validDigital.physical_condition, null);
  assert.equal(validDigital.file_name, 'letter.pdf');

  // Invalid date rejected
  assert.throws(
    () =>
      validateExternalRegistrationInput(
        basePhysicalInput({ original_document_date: '2026-02-30' })
      ),
    (err) => err.code === 'VALIDATION'
  );
});

test('registerExternalDocument creates pending external record using server-derived department and idempotency', async () => {
  const queries = [];
  const insertedRow = {
    id: DOC_ID,
    document_number: 'DOC-2026-000071',
    document_type: 'memo',
    title: 'External Budget Circular 2026',
    description: null,
    file_path: null,
    file_name: null,
    created_by: USER_ID,
    originating_department_id: DEPT_ID,
    current_holder_id: null,
    current_step: null,
    status: 'pending',
    workflow_version: 18,
    registration_mode: 'external',
    official_document_number: 'MEMO-2026-015',
    document_format: 'physical_only',
    original_document_date: '2026-12-01',
    physical_page_count: 4,
    physical_condition: 'intact',
    physical_condition_notes: null,
    supporting_attachments_summary: '2 annexes',
    registration_acknowledged_at: '2026-12-10T10:00:00Z',
    registration_acknowledged_by: USER_ID,
  };

  let createdOnce = false;
  const mockClient = {
    async query(sql, params) {
      queries.push({ sql, params });
      const text = String(sql);
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('registration_idempotency_key = $2')) {
        return createdOnce
          ? { rows: [{ ...insertedRow, originating_department_name: 'Accounting' }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (text.includes('FROM docutracker_permissions')) {
        return {
          rows: [
            {
              user_id: USER_ID,
              role: null,
              document_type: 'memo',
              action: 'create_draft',
              granted: true,
            },
          ],
          rowCount: 1,
        };
      }
      if (text.includes('FROM docutracker_routing_config_versions')) {
        return {
          rows: [
            {
              document_type: 'memo',
              version: 18,
              review_deadline_hours: 24,
              steps: [{ step_order: 1, assignee_type: 'user', user_ids: [OTHER_USER_ID], enabled: true }],
            },
          ],
          rowCount: 1,
        };
      }
      if (text.includes('FROM employee_assignments') || text.includes('FROM assignments')) {
        return { rows: [{ department_id: DEPT_ID, department_name: 'Accounting' }], rowCount: 1 };
      }
      if (text.includes('FROM docutracker_document_types')) {
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('INSERT INTO docutracker_documents')) {
        createdOnce = true;
        return { rows: [{ ...insertedRow }], rowCount: 1 };
      }
      if (text.includes('SELECT name FROM departments')) {
        return { rows: [{ name: 'Accounting' }], rowCount: 1 };
      }
      if (text.includes('INSERT INTO docutracker_document_history')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };

  const mockPool = {
    connect: async () => mockClient,
    query: (...args) => mockClient.query(...args),
  };

  const user = { id: USER_ID, role: 'employee' };
  const first = await registerExternalDocument(
    mockPool,
    user,
    basePhysicalInput({ originating_department_id: '99999999-9999-4999-8999-999999999999' })
  );
  assert.equal(first.idempotent_replay, false);
  assert.equal(first.document.registration_mode, 'external');
  assert.equal(first.document.status, 'pending');
  assert.equal(first.document.current_holder_id, null);
  assert.equal(first.document.originating_department_id, DEPT_ID);
  assert.equal(first.document.originating_department_name, 'Accounting');
  assert.equal(first.document.official_document_number, 'MEMO-2026-015');
  assert.equal(
    queries.some((q) => String(q.sql).includes('docutracker_physical_handoffs')),
    false,
    'registration must not create a physical handoff'
  );

  // Matching idempotent replay returns existing document without second INSERT
  const insertCountBefore = queries.filter((q) =>
    String(q.sql).includes('INSERT INTO docutracker_documents')
  ).length;
  const replay = await registerExternalDocument(mockPool, user, basePhysicalInput());
  assert.equal(replay.idempotent_replay, true);
  assert.equal(replay.document.id, DOC_ID);
  const insertCountAfter = queries.filter((q) =>
    String(q.sql).includes('INSERT INTO docutracker_documents')
  ).length;
  assert.equal(insertCountAfter, insertCountBefore);
  await assert.rejects(
    registerExternalDocument(mockPool, user, basePhysicalInput({ confidentiality_level: 'restricted' })),
    { code: 'CONFLICT' },
  );

  // Conflicting payload on same idempotency key throws CONFLICT
  await assert.rejects(
    () =>
      registerExternalDocument(
        mockPool,
        user,
        basePhysicalInput({ title: 'Different Title Same Key' })
      ),
    (err) => err.code === 'CONFLICT'
  );
});

test('checkDuplicateOfficialNumber returns non-disclosing count without leaking unauthorized titles', async () => {
  const empty = await checkDuplicateOfficialNumber(
    { query: async () => assert.fail('should not query for empty ref') },
    { id: USER_ID, role: 'employee' },
    { officialDocumentNumber: '   ' }
  );
  assert.deepEqual(empty, { has_matches: false, match_count: 0, visible_matches: [] });

  const mockPool = {
    async query(sql) {
      const text = String(sql);
      if (text.includes('lower(btrim(d.official_document_number))')) {
        return {
          rowCount: 2,
          rows: [
            {
              id: DOC_ID,
              document_number: 'DOC-2026-000071',
              official_document_number: 'MEMO-2026-015',
              document_type: 'memo',
              title: 'My Own Memo',
              status: 'pending',
              created_by: USER_ID,
              current_holder_id: null,
              created_at: '2026-12-10T08:00:00Z',
            },
            {
              id: '55555555-5555-4555-8555-555555555555',
              document_number: 'DOC-2026-000072',
              official_document_number: 'MEMO-2026-015',
              document_type: 'memo',
              title: 'Confidential Unrelated Office Memo',
              status: 'in_review',
              created_by: OTHER_USER_ID,
              current_holder_id: OTHER_USER_ID,
              created_at: '2026-12-10T09:00:00Z',
            },
          ],
        };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  const result = await checkDuplicateOfficialNumber(
    mockPool,
    { id: USER_ID, role: 'employee' },
    { officialDocumentNumber: 'memo-2026-015', documentType: 'memo' }
  );
  assert.equal(result.has_matches, true);
  assert.equal(result.match_count, 1);
  assert.equal(result.visible_matches.length, 1);
  assert.equal(result.visible_matches[0].document_number, 'DOC-2026-000071');
  assert.equal(
    result.visible_matches.some((m) => m.title.includes('Confidential')),
    false
  );
});

test('saveDocumentBuilder rejects overwriting registered external documents', async () => {
  const mockClient = {
    async query(sql) {
      const text = String(sql);
      if (text === 'BEGIN' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
      if (text.includes('FROM docutracker_documents')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: DOC_ID,
              document_type: 'memo',
              status: 'pending',
              created_by: USER_ID,
              registration_mode: 'external',
            },
          ],
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  await assert.rejects(
    () =>
      saveDocumentBuilder(
        { connect: async () => mockClient },
        { id: USER_ID, role: 'admin' },
        DOC_ID,
        { pages: [[{ insert: 'Attempt overwrite\n' }]], signature_fields: [] }
      ),
    (err) => err.code === 'FORBIDDEN' && /Registered existing documents/i.test(err.message)
  );
});

test('receivingHandoff includes registered verification metadata while excluding file_path and file_name', () => {
  const payload = receivingHandoff({
    id: '66666666-6666-4666-8666-666666666666',
    document_id: DOC_ID,
    document_number: 'DOC-2026-000071',
    official_document_number: 'MEMO-2026-015',
    title: 'External Budget Circular 2026',
    document_type: 'memo',
    registration_mode: 'external',
    document_format: 'physical_and_digital',
    physical_page_count: 4,
    physical_condition: 'intact',
    physical_condition_notes: null,
    supporting_attachments_summary: '2 annexes',
    has_reference_attachment: true,
    file_path: 'docutracker/secret.pdf',
    file_name: 'secret.pdf',
    digital_status: 'in_review',
    status: 'awaiting_receipt',
  });
  assert.equal(payload.official_document_number, 'MEMO-2026-015');
  assert.equal(payload.registration_mode, 'external');
  assert.equal(payload.physical_page_count, 4);
  assert.equal(payload.physical_condition, 'intact');
  assert.equal(payload.supporting_attachments_summary, '2 annexes');
  assert.equal(payload.has_reference_attachment, true);
  assert.equal(Object.hasOwn(payload, 'file_path'), false);
  assert.equal(Object.hasOwn(payload, 'file_name'), false);
});
