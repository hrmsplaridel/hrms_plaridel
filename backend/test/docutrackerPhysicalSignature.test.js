const test = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluateStepSignatureFulfillment,
  inspectConfirmedPhysicalCustody,
  recordPhysicalSignature,
} = require('../src/services/docutrackerPhysicalSignatureService');

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';
const OCC_ID = '44444444-4444-4444-8444-444444444444';

function mockClient(handler) {
  return {
    async query(sql, params) {
      return handler(String(sql), params || []);
    },
    release() {},
  };
}

test('evaluateStepSignatureFulfillment handles none, in_app, physical, either, and both', async () => {
  const mkClient = ({ physicalSigned }) =>
    mockClient((sql) => {
      if (sql.includes("to_regclass('public.docutracker_physical_signatures')")) {
        return { rows: [{ exists: true }], rowCount: 1 };
      }
      if (sql.includes('FROM docutracker_physical_signatures')) {
        return { rows: physicalSigned ? [{ '?column?': 1 }] : [], rowCount: physicalSigned ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    });

  const externalDoc = {
    id: DOC_ID,
    registration_mode: 'external',
    document_format: 'physical_only',
    workflow_version: 2,
    current_step: 1,
    current_step_occurrence_id: OCC_ID,
  };
  const nativeDoc = {
    ...externalDoc,
    registration_mode: 'native',
    document_format: 'digital_only',
  };

  // Physical-only policy: requires physical signature.
  const physUnsatisfied = await evaluateStepSignatureFulfillment(
    mkClient({ physicalSigned: false }),
    {
      document: externalDoc,
      stepConfig: { signature_policy: 'physical', signature_evidence_policy: 'optional' },
      userId: USER_ID,
      hasInAppSignedFn: async () => false,
    }
  );
  assert.equal(physUnsatisfied.satisfied, false);
  assert.deepEqual(physUnsatisfied.available_methods, ['physical']);

  const physSatisfied = await evaluateStepSignatureFulfillment(
    mkClient({ physicalSigned: true }),
    {
      document: externalDoc,
      stepConfig: { signature_policy: 'physical', signature_evidence_policy: 'optional' },
      userId: USER_ID,
      hasInAppSignedFn: async () => false,
    }
  );
  assert.equal(physSatisfied.satisfied, true);
  assert.equal(physSatisfied.completed_count, 1);
  assert.equal(physSatisfied.required_count, 1);

  // Either policy: external only offers physical; native offers both and either satisfies.
  const eitherExternal = await evaluateStepSignatureFulfillment(
    mkClient({ physicalSigned: false }),
    {
      document: externalDoc,
      stepConfig: { signature_policy: 'either', signature_evidence_policy: 'optional' },
      userId: USER_ID,
      hasInAppSignedFn: async () => true, // even if somehow true, external ignores in-app
    }
  );
  assert.equal(eitherExternal.satisfied, false);
  assert.deepEqual(eitherExternal.available_methods, ['physical']);

  const eitherNative = await evaluateStepSignatureFulfillment(
    mkClient({ physicalSigned: false }),
    {
      document: nativeDoc,
      stepConfig: { signature_policy: 'either', signature_evidence_policy: 'optional' },
      userId: USER_ID,
      hasInAppSignedFn: async () => true,
    }
  );
  assert.equal(eitherNative.satisfied, true);
  assert.deepEqual(eitherNative.available_methods, ['in_app', 'physical']);

  // Both policy: 1 of 2 is incomplete, 2 of 2 is complete.
  const bothHalf = await evaluateStepSignatureFulfillment(
    mkClient({ physicalSigned: true }),
    {
      document: nativeDoc,
      stepConfig: { signature_policy: 'both', signature_evidence_policy: 'optional' },
      userId: USER_ID,
      hasInAppSignedFn: async () => false,
    }
  );
  assert.equal(bothHalf.satisfied, false);
  assert.equal(bothHalf.completed_count, 1);
  assert.equal(bothHalf.required_count, 2);

  const bothComplete = await evaluateStepSignatureFulfillment(
    mkClient({ physicalSigned: true }),
    {
      document: nativeDoc,
      stepConfig: { signature_policy: 'both', signature_evidence_policy: 'optional' },
      userId: USER_ID,
      hasInAppSignedFn: async () => true,
    }
  );
  assert.equal(bothComplete.satisfied, true);
  assert.equal(bothComplete.completed_count, 2);
});

test('inspectConfirmedPhysicalCustody rejects digital-only, gated, disputed, and non-custodian users', async () => {
  const noActiveHandoffs = mockClient(() => ({ rows: [], rowCount: 0 }));

  const digitalRes = await inspectConfirmedPhysicalCustody(
    noActiveHandoffs,
    {
      id: DOC_ID,
      registration_mode: 'external',
      document_format: 'digital_only',
      last_confirmed_physical_custodian_id: USER_ID,
    },
    USER_ID
  );
  assert.equal(digitalRes.has_confirmed_custody, false);
  assert.equal(digitalRes.block_reason, 'digital_only_document');

  const gatedRes = await inspectConfirmedPhysicalCustody(
    noActiveHandoffs,
    {
      id: DOC_ID,
      registration_mode: 'external',
      document_format: 'physical_only',
      physical_receipt_gate_handoff_id: '55555555-5555-4555-8555-555555555555',
      last_confirmed_physical_custodian_id: USER_ID,
    },
    USER_ID
  );
  assert.equal(gatedRes.has_confirmed_custody, false);
  assert.equal(gatedRes.block_reason, 'receipt_pending');

  const wrongCustodian = await inspectConfirmedPhysicalCustody(
    noActiveHandoffs,
    {
      id: DOC_ID,
      registration_mode: 'external',
      document_format: 'physical_only',
      physical_receipt_gate_handoff_id: null,
      last_confirmed_physical_custodian_id: OTHER_USER_ID,
    },
    USER_ID
  );
  assert.equal(wrongCustodian.has_confirmed_custody, false);
  assert.equal(wrongCustodian.block_reason, 'not_confirmed_custodian');

  const disputedClient = mockClient((sql) => {
    if (sql.includes('status = ANY')) {
      return { rows: [{ id: '66666666-6666-4666-8666-666666666666', status: 'disputed' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const disputedRes = await inspectConfirmedPhysicalCustody(
    disputedClient,
    {
      id: DOC_ID,
      registration_mode: 'external',
      document_format: 'physical_only',
      last_confirmed_physical_custodian_id: USER_ID,
    },
    USER_ID
  );
  assert.equal(disputedRes.has_confirmed_custody, false);
  assert.equal(disputedRes.block_reason, 'handoff_disputed');

  const okRes = await inspectConfirmedPhysicalCustody(
    noActiveHandoffs,
    {
      id: DOC_ID,
      registration_mode: 'external',
      document_format: 'physical_only',
      last_confirmed_physical_custodian_id: USER_ID,
    },
    USER_ID
  );
  assert.equal(okRes.has_confirmed_custody, true);
});

test('recordPhysicalSignature rejects missing personal acknowledgment or invalid workflow_action before touching DB', async () => {
  const failingPool = {
    async connect() {
      throw new Error('Should not connect on validation error');
    },
  };
  await assert.rejects(
    () =>
      recordPhysicalSignature(
        failingPool,
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        { acknowledged_personal_signature: false, workflow_action: 'standalone' }
      ),
    (err) => err.code === 'VALIDATION' && /personally signed/i.test(err.message)
  );
  await assert.rejects(
    () =>
      recordPhysicalSignature(
        failingPool,
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        { acknowledged_personal_signature: true, workflow_action: 'release' }
      ),
    (err) => err.code === 'VALIDATION' && /standalone, approve, or forward/i.test(err.message)
  );
});

test('recordPhysicalSignature enforces evidence policies, standalone recording, and idempotency conflicts', async () => {
  const mkMockPool = ({
    evidencePolicy = 'optional',
    signaturePolicy = 'physical',
    priorRecord = null,
    custodianId = USER_ID,
    failTransition = false,
  }) => {
    const queries = [];
    const client = {
      async query(sql, params) {
        const s = String(sql);
        queries.push(s);
        if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') {
          return { rows: [], rowCount: 0 };
        }
        if (s.includes('FROM docutracker_documents WHERE id = $1::uuid')) {
          return {
            rows: [
              {
                id: DOC_ID,
                document_type: 'custom_letter',
                title: 'Signed Letter',
                status: 'in_review',
                current_step: 1,
                current_holder_id: USER_ID,
                workflow_version: 2,
                registration_mode: 'external',
                document_format: 'physical_only',
                created_by: OTHER_USER_ID,
                last_confirmed_physical_custodian_id: custodianId,
                physical_receipt_gate_handoff_id: null,
                current_step_occurrence_id: OCC_ID,
              },
            ],
            rowCount: 1,
          };
        }
        if (s.includes('FROM users u')) {
          return {
            rows: [
              {
                id: USER_ID,
                full_name: 'Maria Santos',
                role: 'employee',
                is_active: true,
                position_name: 'Department Head',
              },
            ],
            rowCount: 1,
          };
        }
        if (s.includes('FROM docutracker_physical_signatures') && s.includes('idempotency_key')) {
          return priorRecord
            ? { rows: [priorRecord], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }
        if (s.includes("to_regclass('public.docutracker_physical_signatures')")) {
          return { rows: [{ exists: true }], rowCount: 1 };
        }
        if (s.includes('FROM docutracker_physical_signatures')) {
          return { rows: [], rowCount: 0 };
        }
        if (s.includes('FROM docutracker_routing_config_versions')) {
          return {
            rows: [
              {
                document_type: 'custom_letter',
                version: 2,
                review_deadline_hours: 24,
                steps: [
                  {
                    step_order: 1,
                    assignee_type: 'user',
                    assignee_source: 'specific_users',
                    user_ids: [USER_ID],
                    label: 'Department Head',
                    enabled: true,
                    requires_signature: true,
                    signature_policy: signaturePolicy,
                    signature_evidence_policy: evidencePolicy,
                    requires_physical_receipt: true,
                    allowed_actions: ['approve', 'return', 'reject'],
                  },
                ],
              },
            ],
            rowCount: 1,
          };
        }
        if (s.includes('docutracker_workflow_step_assignees')) {
          return {
            rows: [
              {
                user_id: USER_ID,
                is_enabled: true,
                is_primary: true,
                backup_rank: null,
                allowed_actions: ['approve', 'return', 'reject'],
              },
            ],
            rowCount: 1,
          };
        }
        if (s.includes('FROM docutracker_routing_records')) {
          return {
            rows: [{ id: '77777777-7777-4777-8777-777777777777', assignee_id: USER_ID, step_order: 1,
              status: 'in_review', occurrence_id: OCC_ID }],
            rowCount: 1,
          };
        }
        if (s.includes('FROM docutracker_routing_record_assignees')) {
          return { rows: [{ user_id: USER_ID }], rowCount: 1 };
        }
        if (s.includes('FROM docutracker_permissions')) {
          return { rows: [], rowCount: 0 };
        }
        if (s.includes('FROM docutracker_physical_handoffs')) {
          return { rows: [], rowCount: 0 };
        }
        if (s.includes('FROM docutracker_workflow_steps')) {
          return { rows: [{ id: '88888888-8888-4888-8888-888888888888' }], rowCount: 1 };
        }
        if (s.includes('INSERT INTO docutracker_physical_signatures')) {
          return {
            rows: [
              {
                id: '99999999-9999-4999-8999-999999999999',
                document_id: DOC_ID,
                workflow_version: 2,
                step_order: 1,
                step_occurrence_id: OCC_ID,
                signed_by: USER_ID,
                signer_name_snapshot: 'Maria Santos',
                signing_method: 'physical_attestation',
                confirmed_custodian_id: USER_ID,
                acknowledged_personal_signature: true,
                signed_at: new Date().toISOString(),
                evidence_file_id: null,
                evidence_checksum: null,
                workflow_action: 'standalone',
              },
            ],
            rowCount: 1,
          };
        }
        if (failTransition && s.includes('UPDATE docutracker_documents')) {
          throw new Error('Simulated transition write failure');
        }
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
    return {
      queries,
      async connect() {
        return client;
      },
    };
  };

  const stalePool = mkMockPool({});
  await assert.rejects(
    recordPhysicalSignature(stalePool, { id: USER_ID, role: 'employee' }, DOC_ID, {
      acknowledged_personal_signature: true,
      workflow_action: 'standalone',
      expected_workflow_state: 'stale-receipt-state',
    }),
    { code: 'CONFLICT' },
  );
  assert.ok(stalePool.queries.some((sql) => sql.includes('FOR UPDATE')));
  assert.ok(stalePool.queries.includes('ROLLBACK'));
  assert.ok(!stalePool.queries.some((sql) => sql.includes('INSERT INTO docutracker_physical_signatures')));

  // Optional evidence omitted succeeds for standalone recording.
  const okPool = mkMockPool({ evidencePolicy: 'optional' });
  const res = await recordPhysicalSignature(
    okPool,
    { id: USER_ID, role: 'employee' },
    DOC_ID,
    {
      acknowledged_personal_signature: true,
      workflow_action: 'standalone',
      idempotency_key: 'idem-opt-1',
    }
  );
  assert.equal(res.already_recorded, false);
  assert.equal(res.transitioned, false);
  assert.equal(res.physical_signature.signing_method, 'physical_attestation');
  assert.equal(res.physical_signature.has_evidence, false);
  assert.ok(okPool.queries.includes('COMMIT'));

  // Required evidence omitted is rejected and rolled back.
  const reqPool = mkMockPool({ evidencePolicy: 'required' });
  await assert.rejects(
    () =>
      recordPhysicalSignature(
        reqPool,
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        { acknowledged_personal_signature: true, workflow_action: 'standalone' }
      ),
    (err) => err.code === 'VALIDATION' && /requires attaching signed supporting evidence/i.test(err.message)
  );
  assert.ok(reqPool.queries.includes('ROLLBACK'));

  // Non-custodian cannot record physical signature even if assigned reviewer.
  const nonCustPool = mkMockPool({ custodianId: OTHER_USER_ID });
  await assert.rejects(
    () =>
      recordPhysicalSignature(
        nonCustPool,
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        { acknowledged_personal_signature: true, workflow_action: 'standalone' }
      ),
    (err) => err.code === 'CONFLICT' && /confirmed physical possession/i.test(err.message)
  );

  // Conflicting idempotency retry with different details returns 409.
  const conflictPool = mkMockPool({
    priorRecord: {
      request_fingerprint: 'different-fingerprint',
      response_payload: { physical_signature: { id: 'old' } },
    },
  });
  await assert.rejects(
    () =>
      recordPhysicalSignature(
        conflictPool,
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        {
          acknowledged_personal_signature: true,
          workflow_action: 'standalone',
          idempotency_key: 'idem-conflict',
        }
      ),
    (err) => err.code === 'CONFLICT' && /different signing details/i.test(err.message)
  );
});
