const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateReceiveRequest,
  MANUAL_REASONS,
  EXCEPTION_PROBLEMS,
  hashToken,
  lookupHandoff,
  openPhysicalHandoffForTransition,
  HANDOFF_LOOKUP_MISS,
  confirmPhysicalReceipt,
  reissueQrLabel,
  reportException,
  reportIncident,
  resolveIncident,
  decideException,
  processPhysicalOverdueOnce,
  receiveRequestFingerprint,
  resolveRequestFingerprint,
} = require('../src/services/docutrackerPhysicalCustodyService');
const { parseSteps } = require('../src/services/docutrackerWorkflowService');

test('receive requires possession and a known method', () => {
  assert.throws(
    () => validateReceiveRequest({ method: 'qr' }),
    (error) => error.status === 400,
  );
  assert.throws(
    () => validateReceiveRequest({ confirmedOriginalInHand: true, method: 'fax' }),
    (error) => error.status === 400,
  );
  assert.deepEqual(
    validateReceiveRequest({ confirmedOriginalInHand: true, method: 'qr' }),
    {
      method: 'qr',
      reason: null,
      explanation: null,
      idempotencyKey: null,
      alsoApprove: false,
      approvalAcknowledged: false,
      identityVerified: false,
      workflowVersion: null,
    },
  );
});

test('manual receive requires a listed reason and an explanation for other', () => {
  assert.throws(
    () => validateReceiveRequest({
      confirmedOriginalInHand: true,
      method: 'manual',
      reason: 'guess',
    }),
    (error) => error.status === 400,
  );
  assert.throws(
    () => validateReceiveRequest({
      confirmedOriginalInHand: true,
      method: 'manual',
      reason: 'other',
      explanation: 'no',
    }),
    (error) => error.status === 400,
  );
  const parsed = validateReceiveRequest({
    confirmedOriginalInHand: true,
    method: 'manual',
    reason: 'qr_damaged',
    idempotency_key: 'again',
  });
  assert.equal(parsed.reason, 'qr_damaged');
  assert.equal(parsed.idempotencyKey, 'again');
  assert.equal(MANUAL_REASONS.has('scanner_unavailable'), true);
});

test('exception problems stay a closed list and QR tokens are hashed', () => {
  assert.equal(EXCEPTION_PROBLEMS.has('damaged_document'), true);
  assert.equal(EXCEPTION_PROBLEMS.has('lost_interest'), false);
  const first = hashToken('plain-token');
  assert.equal(first, hashToken('plain-token'));
  assert.notEqual(first, 'plain-token');
  assert.equal(first.length, 64);
});

test('workflow parsing keeps a physical destination and does not invent one', () => {
  const [kept] = parseSteps([{
    step_order: 1,
    assignee_type: 'user',
    assignee_source: 'specific_users',
    department_id: DEPT_ID,
    requires_physical_receipt: true,
    user_ids: [USER_ID],
  }]);
  assert.equal(kept.department_id, DEPT_ID);
  assert.equal(kept.requires_physical_receipt, true);
  const [missing] = parseSteps([{
    step_order: 1,
    assignee_type: 'user',
    assignee_source: 'specific_users',
    requires_physical_receipt: true,
    user_ids: [USER_ID, OTHER_ID],
  }]);
  assert.equal(missing.department_id, null);
});

test('physical receipt defaults off so digital-only steps stay unchanged', () => {
  const [step] = parseSteps([{ step_order: 1, assignee_type: 'user' }]);
  assert.equal(step.requires_physical_receipt, false);
  const [flagged] = parseSteps([{
    step_order: 2,
    assignee_type: 'user',
    requiresPhysicalReceipt: true,
  }]);
  assert.equal(flagged.requires_physical_receipt, true);
});

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const HANDOFF_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ID = '55555555-5555-4555-8555-555555555555';
const DEPT_ID = '44444444-4444-4444-8444-444444444444';

function handoffRow(overrides = {}) {
  return {
    id: HANDOFF_ID,
    document_id: DOC_ID,
    document_number: 'DOC-2026-000128',
    title: 'Restricted memo',
    document_type: 'memo',
    digital_status: 'in_review',
    status: 'awaiting_receipt',
    sending_user_id: OTHER_ID,
    destination_department_id: DEPT_ID,
    confidentiality_level: 'internal',
    received_by: null,
    ...overrides,
  };
}

function fakeCustodyDb(options = {}) {
  const queries = [];
  let released = false;
  const client = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (options.failOn && sql.includes(options.failOn)) {
        throw new Error('forced failure');
      }
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM users')) {
        const user = options.userRow;
        return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
      }
      if (sql.includes('docutracker_physical_handoff_receivers')) {
        return { rows: options.designated ? [{}] : [], rowCount: options.designated ? 1 : 0 };
      }
      if (sql.includes('FROM assignments')) {
        return {
          rows: options.departmentId ? [{ department_id: options.departmentId }] : [],
          rowCount: options.departmentId ? 1 : 0,
        };
      }
      if (sql.includes('FROM docutracker_receive_requests')) {
        return {
          rows: options.priorReceipt ? [options.priorReceipt] : [],
          rowCount: options.priorReceipt ? 1 : 0,
        };
      }
      if (sql.includes('FROM docutracker_receiving_exceptions')) {
        return {
          rows: options.approvedException ? [options.approvedException] : [],
          rowCount: options.approvedException ? 1 : 0,
        };
      }
      if (sql.includes('FROM docutracker_physical_handoffs')) {
        const handoff = options.handoff;
        return { rows: handoff ? [handoff] : [], rowCount: handoff ? 1 : 0 };
      }
      if (sql.includes('UPDATE docutracker_physical_handoffs')) {
        return {
          rows: [{ ...options.handoff, status: 'received', receiving_method: params[2] }],
          rowCount: options.updateRowCount ?? 1,
        };
      }
      if (sql.includes('INSERT INTO docutracker_receiving_exceptions')) {
        return { rows: [{ id: '66666666-6666-4666-8666-666666666666' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {
      released = true;
    },
  };
  return {
    queries,
    db: { async connect() { return client; } },
    released: () => released,
  };
}

const activeUser = { id: USER_ID, role: 'admin', is_active: true };

test('confirm receipt locks the document before the handoff and does not approve it', async () => {
  const harness = fakeCustodyDb({
    handoff: handoffRow(),
    userRow: activeUser,
    designated: true,
  });
  const result = await confirmPhysicalReceipt(harness.db, { id: USER_ID, role: 'admin' }, DOC_ID, HANDOFF_ID, {
    confirmedOriginalInHand: true,
    method: 'manual',
    reason: 'qr_unreadable',
    idempotencyKey: 'recv-1',
  });
  const documentLock = harness.queries.findIndex((query) => query.sql.includes('SELECT id FROM docutracker_documents'));
  const handoffLock = harness.queries.findIndex((query) => query.sql.includes('FOR UPDATE OF h'));
  assert.ok(documentLock >= 0 && handoffLock > documentLock);
  assert.equal(harness.queries.at(-1).sql, 'COMMIT');
  assert.equal(harness.released(), true);
  assert.equal(result.status, 'received');
  assert.equal(harness.queries.some((query) => query.sql.includes("status = 'approved'")), false);
  assert.equal(harness.queries.some((query) => query.sql.includes('SET current_step')), false);
  assert.equal(result.also_approved, false);
  assert.equal(
    harness.queries.some((query) => query.sql.includes('physical_receipt_gate_handoff_id = NULL')),
    true,
  );
  const audit = harness.queries.find((query) => query.sql.includes('INSERT INTO docutracker_custody_events'));
  assert.equal(audit.params[2], 'receipt_confirmed');
});

test('unauthorized, inactive, and wrong-department receivers roll back', async () => {
  for (const options of [
    { designated: false, departmentId: null, userRow: activeUser },
    { designated: true, userRow: { id: USER_ID, role: 'admin', is_active: false } },
    { designated: false, departmentId: OTHER_ID, userRow: { id: USER_ID, role: 'employee', is_active: true } },
  ]) {
    const harness = fakeCustodyDb({ handoff: handoffRow(), ...options });
    await assert.rejects(
      () => confirmPhysicalReceipt(harness.db, { id: USER_ID, role: options.userRow.role }, DOC_ID, HANDOFF_ID, {
        confirmedOriginalInHand: true,
        method: 'qr',
      }),
      (error) => error.status === 403,
    );
    assert.equal(harness.queries.some((query) => query.sql === 'ROLLBACK'), true);
    assert.equal(harness.queries.some((query) => query.sql.includes('UPDATE docutracker_physical_handoffs')), false);
    assert.equal(harness.released(), true);
  }
});

test('disputed, missing, and already-received handoffs do not receive again', async () => {
  for (const status of ['disputed', 'missing', 'cancelled']) {
    const harness = fakeCustodyDb({
      handoff: handoffRow({ status }),
      userRow: activeUser,
      designated: true,
    });
    await assert.rejects(
      () => confirmPhysicalReceipt(harness.db, { id: USER_ID }, DOC_ID, HANDOFF_ID, {
        confirmedOriginalInHand: true,
        method: 'search',
      }),
      (error) => error.status === 409,
    );
    assert.equal(harness.queries.some((query) => query.sql === 'ROLLBACK'), true);
  }
  const replay = fakeCustodyDb({
    handoff: handoffRow({ status: 'received', received_by: USER_ID }),
    userRow: activeUser,
    designated: true,
  });
  const existing = await confirmPhysicalReceipt(replay.db, { id: USER_ID }, DOC_ID, HANDOFF_ID, {
    confirmedOriginalInHand: true,
    method: 'qr',
  });
  assert.equal(existing.already_received, true);
  assert.equal(replay.queries.some((query) => query.sql.includes('UPDATE docutracker_physical_handoffs')), false);
});

test('exception receipt still requires approval, sender confirmation, and possession', async () => {
  const missingApproval = fakeCustodyDb({
    handoff: handoffRow(),
    userRow: activeUser,
    designated: true,
  });
  await assert.rejects(
    () => confirmPhysicalReceipt(missingApproval.db, { id: USER_ID }, DOC_ID, HANDOFF_ID, {
      confirmedOriginalInHand: true,
      method: 'exception',
    }),
    (error) => error.status === 409 && /approved receiving exception/.test(error.message),
  );
  const restricted = fakeCustodyDb({
    handoff: handoffRow({ confidentiality_level: 'restricted' }),
    userRow: activeUser,
    designated: true,
    approvedException: { id: 'exc', problem: 'damaged_document', sender_confirmed_at: null },
  });
  await assert.rejects(
    () => confirmPhysicalReceipt(restricted.db, { id: USER_ID }, DOC_ID, HANDOFF_ID, {
      confirmedOriginalInHand: true,
      method: 'exception',
    }),
    (error) => error.status === 409 && /sender must confirm/.test(error.message),
  );
});

test('a failed custody insert rolls back the receipt', async () => {
  const harness = fakeCustodyDb({
    handoff: handoffRow(),
    userRow: activeUser,
    designated: true,
    failOn: 'INSERT INTO docutracker_custody_events',
  });
  await assert.rejects(
    () => confirmPhysicalReceipt(harness.db, { id: USER_ID }, DOC_ID, HANDOFF_ID, {
      confirmedOriginalInHand: true,
      method: 'qr',
    }),
    /forced failure/,
  );
  assert.equal(harness.queries.some((query) => query.sql === 'COMMIT'), false);
  assert.equal(harness.queries.some((query) => query.sql === 'ROLLBACK'), true);
  assert.equal(harness.released(), true);
});

test('the same idempotency key returns the stored receipt without a second update', async () => {
  const harness = fakeCustodyDb({
    handoff: handoffRow(),
    userRow: activeUser,
    designated: true,
    priorReceipt: {
      response_payload: {
        id: HANDOFF_ID,
        status: 'received',
        already_received: false,
        request_fingerprint: receiveRequestFingerprint({ method: 'qr', reason: null, explanation: null }),
      },
    },
  });
  const result = await confirmPhysicalReceipt(harness.db, { id: USER_ID }, DOC_ID, HANDOFF_ID, {
    confirmedOriginalInHand: true,
    method: 'qr',
    idempotencyKey: 'same',
  });
  assert.equal(result.status, 'received');
  assert.equal(harness.queries.some((query) => query.sql.includes('UPDATE docutracker_physical_handoffs')), false);
  assert.equal(harness.queries.at(-1).sql, 'COMMIT');
});

test('qr reissue revokes the old token and stores only its hash', async () => {
  const harness = fakeCustodyDb({
    handoff: handoffRow(),
    userRow: activeUser,
    designated: true,
  });
  const label = await reissueQrLabel(harness.db, { id: USER_ID }, HANDOFF_ID);
  const revoke = harness.queries.findIndex((query) => query.sql.includes('UPDATE docutracker_document_qr_tokens'));
  const insert = harness.queries.find((query) => query.sql.includes('INSERT INTO docutracker_document_qr_tokens'));
  assert.ok(revoke >= 0);
  assert.equal(insert.params[1], hashToken(label.qr_token));
  assert.notEqual(insert.params[1], label.qr_token);
  const audit = harness.queries.find((query) => query.sql.includes('INSERT INTO docutracker_custody_events'));
  assert.equal(audit.params.includes(label.qr_token), false);
  assert.equal(audit.params[2], 'qr_reissued');
});

test('an unauthorized user cannot file a receiving exception', async () => {
  const harness = fakeCustodyDb({
    handoff: handoffRow({ physical_receipt_gate_handoff_id: HANDOFF_ID }),
    userRow: activeUser,
    designated: false,
    departmentId: OTHER_ID,
  });
  await assert.rejects(
    () => reportException(harness.db, { id: USER_ID, role: 'admin' }, HANDOFF_ID, {
      problem: 'missing_pages',
      idempotencyKey: 'report-unauth',
    }),
    (error) => error.status === 403,
  );
  assert.equal(harness.queries.some((query) => query.sql.includes('INSERT INTO docutracker_receiving_exceptions')), false);
  assert.equal(harness.queries.some((query) => query.sql === 'ROLLBACK'), true);
});

const EXC_ID = '66666666-6666-4666-8666-666666666666';
const NEW_HANDOFF = '77777777-7777-4777-8777-777777777777';
const REPLACEMENT = '88888888-8888-4888-8888-888888888888';

function recoveryDb(handoff, { role = 'supervisor', departmentId = DEPT_ID, stored = null, duplicateProblem = false, returnAuthorized = false } = {}) {
  const queries = [];
  let released = false;
  const client = {
    async query(sql, params = []) {
        queries.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
      if (sql.includes('SELECT h.id AS handoff_id')) {
        return { rows: [{ handoff_id: HANDOFF_ID, document_id: DOC_ID }], rowCount: 1 };
      }
      if (sql.includes('FROM users')) return { rows: [{ id: USER_ID, role, is_active: true }], rowCount: 1 };
      if (sql.includes('FROM assignments')) {
        return { rows: [{ department_id: departmentId }], rowCount: 1 };
      }
      if (sql.includes('docutracker_physical_handoff_receivers')) return { rows: [{}], rowCount: 1 };
      if (sql.includes('FROM docutracker_receive_requests')) {
        return { rows: stored ? [{ response_payload: stored }] : [], rowCount: stored ? 1 : 0 };
      }
      if (sql.includes('FROM docutracker_receiving_exceptions') && sql.includes('h.document_id')) {
        return {
          rows: [{
            document_id: DOC_ID,
            handoff_id: HANDOFF_ID,
            problem: handoff.problem || 'wrong_office',
            status: 'pending',
            destination_department_id: handoff.destination_department_id || DEPT_ID,
            sending_department_id: handoff.sending_department_id || DEPT_ID,
            sending_user_id: handoff.sending_user_id || USER_ID,
            handoff_status: handoff.status || 'awaiting_receipt',
            reported_by: USER_ID,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM docutracker_receiving_exceptions') && sql.includes('problem =')) {
        return duplicateProblem
          ? { rows: [{ id: EXC_ID }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM docutracker_receiving_exceptions')) {
        return { rows: [{ id: EXC_ID, handoff_id: HANDOFF_ID, problem: handoff.problem || 'original_missing', status: 'pending' }], rowCount: 1 };
      }
      if (sql.includes('FROM docutracker_custody_events') && sql.includes('return_to_custodian')) {
        return returnAuthorized
          ? { rows: [{ ok: 1 }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (sql.includes('WITH RECURSIVE')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM docutracker_physical_handoffs') && sql.includes('count(*)')) {
        return { rows: [{ count: 0 }], rowCount: 1 };
      }
      if (sql.includes('FROM docutracker_physical_handoffs') || sql.includes('SELECT document_id FROM docutracker_physical_handoffs') || sql.includes('SELECT h.id AS handoff_id')) {
        return { rows: [handoff], rowCount: 1 };
      }
      if (sql.includes('UPDATE docutracker_physical_handoffs')) return { rows: [{ status: params[1] || 'cancelled', id: HANDOFF_ID }], rowCount: 1 };
      if (sql.includes('INSERT INTO docutracker_physical_handoffs')) return { rows: [{ id: NEW_HANDOFF }], rowCount: 1 };
      if (sql.includes('INSERT INTO docutracker_receiving_exceptions')) return { rows: [{ id: EXC_ID }], rowCount: 1 };
      if (sql.includes('UPDATE docutracker_receiving_exceptions') && sql.includes('RETURNING *')) {
        return { rows: [{ id: EXC_ID, handoff_id: HANDOFF_ID, status: params[1] }], rowCount: 1 };
      }
      if (sql.includes('FROM docutracker_documents WHERE id') && sql.includes('created_by')) {
        return { rows: [{ id: REPLACEMENT, created_by: USER_ID, current_holder_id: null }], rowCount: 1 };
      }
      if (sql.includes('UPDATE docutracker_documents') && sql.includes('physical_receipt_gate')) {
        return { rows: [{ id: DOC_ID }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO docutracker_custody_events') && params.includes('forced-fail')) {
        throw new Error('forced failure');
      }
      return { rows: [], rowCount: 1 };
    },
    release() { released = true; },
  };
  return { queries, released: () => released, db: { async connect() { return client; } } };
}

test('an authorized missing report preserves the gate and does not receive', async () => {
  const harness = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    sending_user_id: USER_ID,
  }));
  const result = await reportIncident(harness.db, { id: USER_ID, role: 'employee' }, HANDOFF_ID, {
    problem: 'original_missing',
    idempotencyKey: 'missing-report-1',
  });
  assert.equal(result.handoff_status, 'missing');
  assert.equal(result.received, false);
  const update = harness.queries.find((query) => query.sql.includes('UPDATE docutracker_physical_handoffs'));
  assert.equal(update.params[1], 'missing');
  const event = harness.queries.find((query) => query.sql.includes('INSERT INTO docutracker_custody_events'));
  assert.equal(event.params[2], 'missing');
  assert.equal(harness.queries.some((query) => query.sql.includes('receipt_confirmed')), false);
  assert.equal(harness.queries.some((query) => query.sql.includes('physical_receipt_gate_handoff_id = NULL')), false);
});

test('wrong-office and wrong-document reports dispute the handoff', async () => {
  for (const problem of ['wrong_office', 'wrong_document']) {
    const harness = recoveryDb(handoffRow({
      physical_receipt_gate_handoff_id: HANDOFF_ID,
      sending_user_id: USER_ID,
    }));
    const result = await reportIncident(harness.db, { id: USER_ID }, HANDOFF_ID, {
      problem,
      idempotencyKey: `dispute-${problem}`,
    });
    assert.equal(result.handoff_status, 'disputed');
    const event = harness.queries.find((query) => query.sql.includes('INSERT INTO docutracker_custody_events'));
    assert.equal(event.params[2], 'disputed');
  }
});

test('found, cancel, and received-cancel keep receipt distinct', async () => {
  const missing = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'missing',
    problem: 'original_missing',
  }));
  const found = await resolveIncident(missing.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
    action: 'found',
    reason: 'Original identified',
    identityVerified: true,
    condition: 'intact',
    idempotencyKey: 'found-original',
  });
  assert.equal(found.received, false);
  assert.equal(found.gate_cleared, false);
  assert.equal(found.handoff_status, 'awaiting_receipt');
  const foundEvent = missing.queries.find((query) => query.sql.includes('INSERT INTO docutracker_custody_events'));
  assert.equal(foundEvent.params[2], 'found');

  const open = recoveryDb(handoffRow({ physical_receipt_gate_handoff_id: HANDOFF_ID, status: 'disputed' }));
  const cancelled = await resolveIncident(open.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
    action: 'cancel_transfer',
    reason: 'Transfer withdrawn',
    idempotencyKey: 'cancel-transfer',
  });
  assert.equal(cancelled.handoff_status, 'cancelled');
  assert.equal(cancelled.gate_cleared, false);

  const received = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'received',
    received_at: '2026-12-01T00:00:00Z',
  }));
  await assert.rejects(
    () => resolveIncident(received.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
      action: 'cancel_transfer',
      reason: 'Try to undo receipt',
      idempotencyKey: 'cancel-received',
    }),
    (error) => error.status === 409,
  );
});

test('redispatch moves the gate and revokes the old token without storing it', async () => {
  const harness = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'missing',
  }));
  const result = await resolveIncident(harness.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
    action: 'redispatch',
    reason: 'Send to the correct office',
    receiverIds: [OTHER_ID],
    idempotencyKey: 'redispatch-once',
  });
  assert.equal(result.gate_cleared, false);
  assert.equal(result.handoff_id, NEW_HANDOFF);
  const gate = harness.queries.find((query) => query.sql.includes('physical_receipt_gate_handoff_id = $2'));
  assert.equal(gate.params[1], NEW_HANDOFF);
  assert.equal(gate.params[2], HANDOFF_ID);
  assert.equal(harness.queries.some((query) => query.sql.includes('UPDATE docutracker_document_qr_tokens')), true);
  const stored = harness.queries.find((query) => query.sql.includes('INSERT INTO docutracker_receive_requests'));
  assert.equal(JSON.parse(stored.params[3]).qr_token, undefined);
  const replayBody = {
    action: 'redispatch',
    reason: 'Send to the correct office',
    receiverIds: [OTHER_ID],
    idempotencyKey: 'redispatch-once',
  };
  const replay = recoveryDb(handoffRow({ physical_receipt_gate_handoff_id: HANDOFF_ID, status: 'missing' }), {
    stored: {
      action: 'redispatch',
      handoff_id: NEW_HANDOFF,
      qr_token: 'must-not-replay',
      request_fingerprint: resolveRequestFingerprint('redispatch', replayBody.reason, replayBody),
    },
  });
  const again = await resolveIncident(replay.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, replayBody);
  assert.equal(again.handoff_id, NEW_HANDOFF);
  assert.equal(again.qr_token, undefined);
  assert.equal(replay.queries.some((query) => query.sql.includes('INSERT INTO docutracker_physical_handoffs')), false);
});

test('replacement links reject self links and a failed audit rolls back', async () => {
  const self = recoveryDb(handoffRow({ physical_receipt_gate_handoff_id: HANDOFF_ID, status: 'missing' }));
  await assert.rejects(
    () => resolveIncident(self.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
      action: 'link_replacement',
      reason: 'Use another copy',
      replacementDocumentId: DOC_ID,
      idempotencyKey: 'replace-self',
    }),
    (error) => error.status === 400,
  );
  const harness = recoveryDb(handoffRow({ physical_receipt_gate_handoff_id: HANDOFF_ID, status: 'missing' }));
  const linked = await resolveIncident(harness.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
    action: 'link_replacement',
    reason: 'Separate replacement document',
    replacementDocumentId: REPLACEMENT,
    idempotencyKey: 'replace-ok',
  });
  assert.equal(linked.gate_cleared, false);
  assert.equal(linked.received, false);
  const documentLocks = harness.queries.filter((query) => query.sql.includes('SELECT id FROM docutracker_documents') && query.sql.includes('FOR UPDATE'));
  assert.equal(documentLocks.length, 2);
  assert.ok(String(documentLocks[0].params[0]) < String(documentLocks[1].params[0]));
  const failed = recoveryDb(handoffRow({ physical_receipt_gate_handoff_id: HANDOFF_ID, status: 'missing' }));
  await assert.rejects(
    () => resolveIncident(failed.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
      action: 'continue_search',
      reason: 'forced-fail',
      idempotencyKey: 'continue-fails',
    }),
    /forced failure/,
  );
  assert.equal(failed.queries.some((query) => query.sql === 'ROLLBACK'), true);
  assert.equal(failed.queries.some((query) => query.sql === 'COMMIT'), false);
});

test('physical overdue notifies once per handoff threshold and skips closed handoffs', async () => {
  const queries = [];
  const db = {
    async connect() {
      return {
        async query(sql, params = []) {
          queries.push({ sql, params });
          if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }], rowCount: 1 };
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
          if (sql.includes('FROM docutracker_physical_handoffs')) {
            return {
              rows: [{
                id: HANDOFF_ID,
                document_id: DOC_ID,
                document_number: 'DOC-2026-000128',
                status: 'awaiting_receipt',
                sending_user_id: USER_ID,
                destination_department_id: null,
                dispatched_at: '2026-12-01T00:00:00Z',
                expected_receipt_at: '2026-12-01T01:00:00Z',
              }],
              rowCount: 1,
            };
          }
          if (sql.includes('docutracker_physical_handoff_receivers')) return { rows: [{ user_id: OTHER_ID }], rowCount: 1 };
          return { rows: [], rowCount: 1 };
        },
        async release() {},
      };
    },
  };
  await processPhysicalOverdueOnce(db);
  const notices = queries.filter((query) => query.sql.includes('INSERT INTO docutracker_notifications'));
  assert.equal(notices.length, 2);
  assert.equal(notices.every((query) => query.params[2] === 'physical_receipt_overdue'), true);
  assert.equal(notices.every((query) => query.params[5] === `physical_receipt_overdue:${HANDOFF_ID}`), true);
  assert.equal(queries.some((query) => query.sql.includes('UPDATE docutracker_documents')), false);
});

test('legacy exception routes cannot leave a disputed original receivable', async () => {
  const reported = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    sending_user_id: USER_ID,
  }));
  await reportException(reported.db, { id: USER_ID }, HANDOFF_ID, {
    problem: 'original_missing',
    idempotencyKey: 'legacy-missing',
  });
  const missingUpdate = reported.queries.find((query) => query.sql.includes('UPDATE docutracker_physical_handoffs'));
  assert.equal(missingUpdate.params[1], 'missing');

  const decided = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    problem: 'wrong_office',
  }));
  await decideException(decided.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
    decision: 'approved',
    notes: 'Wrong office',
  });
  const dispute = decided.queries.find((query) => query.sql.includes('UPDATE docutracker_physical_handoffs'));
  assert.equal(dispute.params[1], 'disputed');
  assert.match(dispute.sql, /status = 'awaiting_receipt'/);
});

test('duplicate reports and unauthorized recovery do not change custody', async () => {
  const duplicate = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    sending_user_id: USER_ID,
  }), { duplicateProblem: true });
  await assert.rejects(
    () => reportIncident(duplicate.db, { id: USER_ID }, HANDOFF_ID, {
      problem: 'original_missing',
      idempotencyKey: 'missing-report-1',
    }),
    (error) => error.status === 409,
  );
  assert.equal(duplicate.queries.some((query) => query.sql.includes('INSERT INTO docutracker_receiving_exceptions')), false);

  const outsider = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'missing',
  }), { role: 'admin', departmentId: OTHER_ID });
  await assert.rejects(
    () => resolveIncident(outsider.db, { id: USER_ID, role: 'admin' }, EXC_ID, {
      action: 'cancel_transfer',
      reason: 'Outside both departments',
      idempotencyKey: 'cancel-outsider',
    }),
    (error) => error.status === 403,
  );
  assert.equal(outsider.queries.some((query) => query.sql.includes('UPDATE docutracker_physical_handoffs')), false);

  const continueBody = {
    action: 'continue_search',
    reason: 'Keep looking',
    idempotencyKey: 'continue-once',
  };
  const replay = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'missing',
  }), {
    stored: {
      action: 'continue_search',
      handoff_status: 'missing',
      received: false,
      request_fingerprint: resolveRequestFingerprint('continue_search', continueBody.reason, continueBody),
    },
  });
  const again = await resolveIncident(replay.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, continueBody);
  const mismatched = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'missing',
  }), {
    stored: {
      action: 'continue_search',
      handoff_status: 'missing',
      received: false,
      request_fingerprint: resolveRequestFingerprint('continue_search', continueBody.reason, continueBody),
    },
  });
  await assert.rejects(
    () => resolveIncident(mismatched.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
      action: 'cancel_transfer',
      reason: 'Different decision',
      idempotencyKey: 'continue-once',
    }),
    (error) => error.status === 409,
  );
  assert.equal(mismatched.queries.some((query) => query.sql.includes('UPDATE docutracker_physical_handoffs')), false);
  assert.equal(again.action, 'continue_search');
  assert.equal(replay.queries.some((query) => query.sql.includes('INSERT INTO docutracker_custody_events')), false);
  const documentLock = replay.queries.findIndex((query) => query.sql.includes('FROM docutracker_documents') && query.sql.includes('FOR UPDATE'));
  const handoffLock = replay.queries.findIndex((query) => query.sql.includes('FOR UPDATE OF h'));
  assert.ok(documentLock >= 0 && handoffLock > documentLock);
});

test('return authorization does not claim possession and only the custodian can acknowledge it', async () => {
  const officer = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'missing',
    last_confirmed_custodian_id: OTHER_ID,
  }));
  const authorized = await resolveIncident(officer.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
    action: 'return_to_custodian',
    reason: 'Send it back to the last custodian',
    possessionAcknowledged: true,
    idempotencyKey: 'authorize-return',
  });
  assert.equal(authorized.possession_acknowledged, false);
  assert.equal(authorized.handoff_status, 'missing');
  assert.equal(authorized.gate_cleared, false);
  const decision = officer.queries.find((query) => query.sql.includes('INSERT INTO docutracker_custody_events'));
  assert.equal(decision.params[2], 'recovery_decided');
  assert.equal(officer.queries.some((query) => query.sql.includes("status = 'returned_to_sender'")), false);

  const impostor = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'missing',
    last_confirmed_custodian_id: OTHER_ID,
  }), { returnAuthorized: true });
  await assert.rejects(
    () => resolveIncident(impostor.db, { id: USER_ID, role: 'admin' }, EXC_ID, {
      action: 'acknowledge_return',
      reason: 'I am not holding it',
      idempotencyKey: 'ack-impostor',
    }),
    (error) => error.status === 403,
  );

  const early = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'missing',
    last_confirmed_custodian_id: USER_ID,
  }));
  await assert.rejects(
    () => resolveIncident(early.db, { id: USER_ID, role: 'employee' }, EXC_ID, {
      action: 'acknowledge_return',
      reason: 'I have it',
      idempotencyKey: 'ack-early',
    }),
    (error) => error.status === 409,
  );

  const custodian = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'missing',
    last_confirmed_custodian_id: USER_ID,
  }), { role: 'employee', returnAuthorized: true });
  const acknowledged = await resolveIncident(custodian.db, { id: USER_ID, role: 'employee' }, EXC_ID, {
    action: 'acknowledge_return',
    reason: 'The original is in my possession',
    idempotencyKey: 'ack-custodian',
  });
  assert.equal(acknowledged.handoff_status, 'returned_to_sender');
  assert.equal(acknowledged.possession_acknowledged, true);
  assert.equal(acknowledged.gate_cleared, false);
  assert.equal(acknowledged.received, false);
  const returned = custodian.queries.find((query) => query.sql.includes('INSERT INTO docutracker_custody_events'));
  assert.equal(returned.params[2], 'returned');
  assert.equal(returned.params[3], USER_ID);
});

test('a cancelled handoff can be redispatched after identity verification without rewriting the receipt', async () => {
  const cancelled = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'cancelled',
  }));
  const again = await resolveIncident(cancelled.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
    action: 'redispatch',
    reason: 'Original recovered in the sending office',
    receiverIds: [OTHER_ID],
    identityVerified: true,
    condition: 'pages intact',
    idempotencyKey: 'redispatch-cancelled',
  });
  assert.equal(again.handoff_id, NEW_HANDOFF);
  assert.equal(again.gate_cleared, false);
  assert.equal(again.received, false);
  assert.equal(cancelled.queries.some((query) => query.sql.includes('SET status = \'cancelled\'')), false);
  const event = cancelled.queries.find((query) => query.sql.includes('INSERT INTO docutracker_custody_events'));
  assert.equal(event.params[2], 'recovery_decided');
  const gate = cancelled.queries.find((query) => query.sql.includes('physical_receipt_gate_handoff_id = $2'));
  assert.equal(gate.params[1], NEW_HANDOFF);
  assert.equal(gate.params[2], HANDOFF_ID);

  const received = recoveryDb(handoffRow({
    physical_receipt_gate_handoff_id: HANDOFF_ID,
    status: 'received',
    received_at: '2026-12-01T00:00:00Z',
  }));
  await assert.rejects(
    () => resolveIncident(received.db, { id: USER_ID, role: 'supervisor' }, EXC_ID, {
      action: 'redispatch',
      reason: 'Try to reopen a receipt',
      receiverIds: [OTHER_ID],
      identityVerified: true,
      condition: 'pages intact',
      idempotencyKey: 'redispatch-received',
    }),
    (error) => error.status === 409,
  );
});

test('physical overdue uses a separate lock from digital escalation', () => {
  const source = require('node:fs').readFileSync(
    require.resolve('../src/services/docutrackerEscalationWorker.js'),
    'utf8',
  );
  const once = source.slice(source.indexOf('async function processEscalationsOnce'));
  assert.ok(once.indexOf('runEscalationPass') >= 0);
  assert.ok(once.indexOf('processPhysicalOverdueOnce') > once.indexOf('runEscalationPass'));
  assert.equal(source.includes('907531'), true);
  assert.equal(source.includes('907532'), false);
});

function lookupDb({ handoff = null, designated = false, trackingDocumentId = null } = {}) {
  return {
    async query(sql, params) {
      if (sql.includes('d.id = $1::uuid') && sql.includes("d.registration_mode = 'external'")) {
        assert.deepEqual(params, [trackingDocumentId]);
        assert.match(sql, /h\.status = 'awaiting_receipt'/);
        return { rows: handoff ? [handoff] : [], rowCount: handoff ? 1 : 0 };
      }
      if (sql.includes('docutracker_document_qr_tokens') || sql.includes('token_hash')) {
        return { rows: handoff ? [handoff] : [], rowCount: handoff ? 1 : 0 };
      }
      if (sql.includes('FROM users')) {
        return {
          rows: [{ id: USER_ID, role: 'employee', is_active: true }],
          rowCount: 1,
        };
      }
      if (sql.includes('docutracker_permissions')) return { rows: [], rowCount: 0 };
      if (sql.includes('docutracker_physical_handoff_receivers')) {
        return { rows: designated ? [{ user_id: USER_ID }] : [], rowCount: designated ? 1 : 0 };
      }
      if (sql.includes('FROM assignments')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    },
  };
}

test('sender, revoked, and unknown QR lookups share one 404', async () => {
  const sender = lookupDb({
    handoff: handoffRow({
      sending_user_id: USER_ID,
      destination_department_id: null,
      physical_receipt_gate_handoff_id: HANDOFF_ID,
    }),
  });
  await assert.rejects(
    () => lookupHandoff(sender, { id: USER_ID, role: 'admin' }, { token: 'active-label' }),
    (error) => error.status === 404 && error.message === HANDOFF_LOOKUP_MISS,
  );
  const missing = lookupDb();
  await assert.rejects(
    () => lookupHandoff(missing, { id: USER_ID, role: 'employee' }, { token: 'revoked-or-unknown' }),
    (error) => error.status === 404 && error.message === HANDOFF_LOOKUP_MISS,
  );
});

test('an authorized receiver can identify a handoff without receiving it', async () => {
  const db = lookupDb({
    designated: true,
    handoff: handoffRow({ physical_receipt_gate_handoff_id: HANDOFF_ID }),
  });
  const identified = await lookupHandoff(db, { id: USER_ID, role: 'employee' }, { token: 'active-label' });
  assert.equal(identified.document_number, 'DOC-2026-000128');
  assert.equal(identified.status, 'awaiting_receipt');
  assert.equal(Object.hasOwn(identified, 'qr_token'), false);
});

test('a permanent tracking label only identifies an authorized pending handoff', async () => {
  const receiver = { id: USER_ID, role: 'employee' };
  const trackingDocumentId = DOC_ID;
  const handoff = handoffRow({ physical_receipt_gate_handoff_id: HANDOFF_ID });
  const authorized = lookupDb({ designated: true, handoff, trackingDocumentId });
  const result = await lookupHandoff(authorized, receiver, { trackingDocumentId });
  assert.equal(result.status, 'awaiting_receipt');
  assert.equal(Object.hasOwn(result, 'qr_token'), false);
  for (const [db, id] of [
    [lookupDb({ handoff, trackingDocumentId }), trackingDocumentId],
    [lookupDb({ designated: true, trackingDocumentId }), trackingDocumentId],
    [{ query() { assert.fail('Malformed QR reached the database'); } }, 'invalid'],
  ]) {
    await assert.rejects(() => lookupHandoff(db, receiver, { trackingDocumentId: id }),
      (error) => error.status === 404 && error.message === HANDOFF_LOOKUP_MISS);
  }
});

test('handoff creation stores the workflow destination and does not invent one', async () => {
  function openingDb() {
    const queries = [];
    const client = {
      async query(sql, params = []) {
        queries.push({ sql, params });
        if (sql.includes('INSERT INTO docutracker_physical_handoffs')) {
          return { rows: [{ id: HANDOFF_ID }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };
    return { queries, client };
  }

  const withDestination = openingDb();
  await openPhysicalHandoffForTransition(withDestination.client, {
    document: { id: DOC_ID, document_number: 'DOC-2026-000062' },
    actorId: OTHER_ID,
    receiverIds: [USER_ID],
    destinationDepartmentId: DEPT_ID,
    workflowTransitionAction: 'submitted',
  });
  const stored = withDestination.queries.find((query) => query.sql.includes('INSERT INTO docutracker_physical_handoffs'));
  assert.equal(stored.params[3], DEPT_ID);

  const withoutDestination = openingDb();
  await openPhysicalHandoffForTransition(withoutDestination.client, {
    document: { id: DOC_ID, document_number: 'DOC-2026-000063' },
    actorId: OTHER_ID,
    receiverIds: [USER_ID],
    destinationDepartmentId: null,
    workflowTransitionAction: 'submitted',
  });
  const empty = withoutDestination.queries.find((query) => query.sql.includes('INSERT INTO docutracker_physical_handoffs'));
  assert.equal(empty.params[3], null);
});
