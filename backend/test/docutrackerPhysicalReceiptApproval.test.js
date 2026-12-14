const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { withMockedModule } = require('./helpers/moduleMocks');
const {
  describePhysicalApproval,
  transitionDocument,
} = require('../src/services/docutrackerWorkflowService');
const {
  combinedActionAvailable,
  confirmPhysicalReceipt,
  receiveRequestFingerprint,
} = require('../src/services/docutrackerPhysicalCustodyService');

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const HANDOFF_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ID = '55555555-5555-4555-8555-555555555555';

function finalSteps(extra = {}) {
  return [{
    step_order: 1,
    assignee_source: 'specific_users',
    enabled: true,
    requires_signature: false,
    user_ids: [USER_ID],
    allowed_actions: ['approve', 'forward', 'return', 'reject'],
    ...extra,
  }];
}

function approvalClient({
  steps = finalSteps(),
  assignee = {
    is_enabled: true,
    is_primary: true,
    allowed_actions: ['approve', 'forward', 'return', 'reject'],
  },
  signed = false,
  release = false,
} = {}) {
  return {
    async query(sql) {
      if (sql.includes('FROM docutracker_routing_config_versions') && sql.includes('AND version = $2')) {
        return {
          rows: [{
            document_type: 'custody_acceptance',
            version: 3,
            steps,
            review_deadline_hours: 24,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('a.user_id')) {
        return { rows: assignee ? [assignee] : [], rowCount: assignee ? 1 : 0 };
      }
      if (sql.includes('FROM docutracker_workflow_steps')) {
        return { rows: [{ id: 'stored-step' }], rowCount: 1 };
      }
      if (sql.includes('docutracker_signature_fields')) {
        return { rows: signed ? [{}] : [], rowCount: signed ? 1 : 0 };
      }
      if (sql.includes('requires_release')) {
        return { rows: [{ requires_release: release }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

const document = {
  id: DOC_ID,
  document_type: 'custody_acceptance',
  workflow_version: 3,
  current_step: 1,
  status: 'in_review',
};

describe('physical receipt and final approval', { concurrency: 1 }, () => {
  test('combined approval is available only from an explicit server result', () => {
    const row = {
      id: HANDOFF_ID,
      status: 'awaiting_receipt',
      physical_receipt_gate_handoff_id: HANDOFF_ID,
    };
    const ready = {
      final_step: true,
      can_approve: true,
      signature_required: false,
      signature_complete: true,
    };
    assert.equal(combinedActionAvailable(row, ready), true);
    assert.equal(combinedActionAvailable(row, { ...ready, can_approve: false }), false);
    assert.equal(combinedActionAvailable(row, { ...ready, final_step: false }), false);
    assert.equal(combinedActionAvailable(row, {
      ...ready,
      signature_required: true,
      signature_complete: false,
    }), false);
    assert.equal(combinedActionAvailable({ ...row, status: 'received' }, ready), false);
    assert.equal(combinedActionAvailable({
      ...row,
      physical_receipt_gate_handoff_id: null,
    }, ready), false);
  });

  test('final-step eligibility comes from the stored workflow version', async () => {
    const eligible = await describePhysicalApproval(
      approvalClient(),
      { id: USER_ID, role: 'employee' },
      document,
    );
    assert.equal(eligible.final_step, true);
    assert.equal(eligible.can_approve, true);
    assert.equal(eligible.release_follows_approval, false);

    const middle = await describePhysicalApproval(
      approvalClient({
        steps: [
          ...finalSteps(),
          { step_order: 2, assignee_source: 'specific_users', enabled: true, user_ids: [OTHER_ID] },
        ],
      }),
      { id: USER_ID, role: 'admin' },
      document,
    );
    assert.equal(middle.final_step, false);
    assert.equal(middle.can_approve, true);

    const stranger = await describePhysicalApproval(
      approvalClient({ assignee: null }),
      { id: USER_ID, role: 'admin' },
      document,
    );
    assert.equal(stranger.can_approve, false);
    assert.equal(stranger.approval_block, 'not_reviewer');

    const unsigned = await describePhysicalApproval(
      approvalClient({ steps: finalSteps({ requires_signature: true }) }),
      { id: USER_ID, role: 'employee' },
      document,
    );
    assert.equal(unsigned.signature_required, true);
    assert.equal(unsigned.signature_complete, false);
    assert.equal(unsigned.approval_block, 'signature');

    const releasing = await describePhysicalApproval(
      approvalClient({ release: true }),
      { id: USER_ID, role: 'employee' },
      document,
    );
    assert.equal(releasing.can_approve, true);
    assert.equal(releasing.release_follows_approval, true);
  });

  test('a joined approval uses the caller transaction', async () => {
    const queries = [];
    let released = false;
    const client = {
      async query(sql) {
        queries.push(sql);
        if (queries.length === 1) {
          return {
            rows: [{
              id: DOC_ID,
              status: 'in_review',
              document_type: 'custody_acceptance',
              current_step: 1,
              workflow_version: 3,
            }],
            rowCount: 1,
          };
        }
        const error = new Error('stop');
        error.code = 'VALIDATION';
        throw error;
      },
      release() {
        released = true;
      },
    };
    await assert.rejects(
      () => transitionDocument(
        {},
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        'approve',
        {},
        { joinTransaction: true, client },
      ),
      (error) => error.code === 'VALIDATION',
    );
    assert.equal(queries.includes('BEGIN'), false);
    assert.equal(queries.includes('COMMIT'), false);
    assert.equal(queries.includes('ROLLBACK'), false);
    assert.equal(released, false);
  });

  test('combined receipt approves only inside the same transaction', async () => {
    const transitions = [];
    const restore = withMockedModule('../src/services/docutrackerWorkflowService', {
      canUserPerformDocumentAction: async () => true,
      describePhysicalApproval: async () => ({
        final_step: true,
        can_approve: true,
        approval_block: null,
        signature_required: false,
        signature_complete: true,
        release_follows_approval: true,
      }),
      transitionDocument: async (_pool, _user, _documentId, action, payload, options) => {
        transitions.push({ action, payload, joined: options.joinTransaction === true, client: options.client });
        if (options.failApproval) {
          const error = new Error('approval failed');
          error.code = 'VALIDATION';
          throw error;
        }
        return { status: 'approved', release_required: true };
      },
    });
    try {
      const harness = receiptDb();
      const result = await confirmPhysicalReceipt(
        harness.db,
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        HANDOFF_ID,
        combinedBody(),
      );
      assert.equal(result.also_approved, true);
      assert.equal(result.document_status, 'approved');
      assert.equal(result.release_required, true);
      assert.equal(result.status, 'received');
      assert.equal(transitions.length, 1);
      assert.equal(transitions[0].action, 'approve');
      assert.equal(transitions[0].joined, true);
      assert.equal(transitions[0].client, harness.client);
      assert.equal(harness.queries.filter((query) => query.sql.includes('INSERT INTO docutracker_custody_events')).length, 1);
      assert.equal(harness.queries.filter((query) => query.sql.includes('INSERT INTO docutracker_notifications')).length, 1);
      assert.equal(harness.queries.filter((query) => query.sql.includes('INSERT INTO docutracker_receive_requests')).length, 1);
      assert.equal(harness.queries.at(-1).sql, 'COMMIT');
      assert.equal(harness.queries.includesBeginBeforeApprove(transitions[0]), true);

      const receiptOnly = receiptDb();
      transitions.length = 0;
      const only = await confirmPhysicalReceipt(
        receiptOnly.db,
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        HANDOFF_ID,
        { confirmedOriginalInHand: true, method: 'qr', idempotencyKey: 'receipt-only-1' },
      );
      assert.equal(only.also_approved, false);
      assert.equal(transitions.length, 0);
      assert.equal(only.status, 'received');
    } finally {
      restore();
    }
  });

  test('combined approval is refused without both authorities', async () => {
    const cases = [
      {
        name: 'receiver cannot approve',
        approval: { final_step: true, can_approve: false, approval_block: 'not_reviewer' },
        status: 403,
      },
      {
        name: 'signature is missing',
        approval: {
          final_step: true,
          can_approve: false,
          approval_block: 'signature',
          signature_required: true,
          signature_complete: false,
        },
        status: 409,
      },
      {
        name: 'step is not final',
        approval: { final_step: false, can_approve: true, approval_block: null },
        status: 409,
      },
    ];
    for (const item of cases) {
      const transitions = [];
      const restore = withMockedModule('../src/services/docutrackerWorkflowService', {
      canUserPerformDocumentAction: async () => true,
        describePhysicalApproval: async () => item.approval,
        transitionDocument: async () => {
          transitions.push('approve');
          return { status: 'approved' };
        },
      });
      try {
        const harness = receiptDb();
        await assert.rejects(
          () => confirmPhysicalReceipt(
            harness.db,
            { id: USER_ID, role: 'admin' },
            DOC_ID,
            HANDOFF_ID,
            combinedBody(),
          ),
          (error) => error.status === item.status,
        );
        assert.equal(transitions.length, 0, item.name);
        assert.equal(harness.queries.some((query) => query.sql.includes('UPDATE docutracker_physical_handoffs')), false);
        assert.equal(harness.queries.some((query) => query.sql === 'ROLLBACK'), true);
      } finally {
        restore();
      }
    }

    const restore = withMockedModule('../src/services/docutrackerWorkflowService', {
      canUserPerformDocumentAction: async () => true,
      describePhysicalApproval: async () => {
        throw new Error('approval must not be considered');
      },
      transitionDocument: async () => {
        throw new Error('approval must not run');
      },
    });
    try {
      const reviewer = receiptDb({ designated: false });
      await assert.rejects(
        () => confirmPhysicalReceipt(
          reviewer.db,
          { id: USER_ID, role: 'employee' },
          DOC_ID,
          HANDOFF_ID,
          combinedBody(),
        ),
        (error) => error.status === 403,
      );
      const admin = receiptDb({ designated: false });
      await assert.rejects(
        () => confirmPhysicalReceipt(
          admin.db,
          { id: USER_ID, role: 'admin' },
          DOC_ID,
          HANDOFF_ID,
          combinedBody(),
        ),
        (error) => error.status === 403,
      );
    } finally {
      restore();
    }
  });

  test('failed approval or custody insert rolls the receipt back', async () => {
    const restore = withMockedModule('../src/services/docutrackerWorkflowService', {
      canUserPerformDocumentAction: async () => true,
      describePhysicalApproval: async () => ({
        final_step: true,
        can_approve: true,
        approval_block: null,
      }),
      transitionDocument: async () => {
        const error = new Error('The next assignee is missing.');
        error.code = 'VALIDATION';
        throw error;
      },
    });
    try {
      const failedApproval = receiptDb();
      await assert.rejects(
        () => confirmPhysicalReceipt(
          failedApproval.db,
          { id: USER_ID, role: 'employee' },
          DOC_ID,
          HANDOFF_ID,
          combinedBody(),
        ),
        (error) => error.status === 409 && /next assignee/.test(error.message),
      );
      assert.equal(failedApproval.queries.some((query) => query.sql === 'COMMIT'), false);
      assert.equal(failedApproval.queries.some((query) => query.sql === 'ROLLBACK'), true);
      assert.equal(failedApproval.queries.some((query) => query.sql.includes('INSERT INTO docutracker_receive_requests')), false);

      const failedEvent = receiptDb({ failOn: 'INSERT INTO docutracker_custody_events' });
      let approved = false;
      restore();
      const restoreEvent = withMockedModule('../src/services/docutrackerWorkflowService', {
      canUserPerformDocumentAction: async () => true,
        describePhysicalApproval: async () => ({
          final_step: true,
          can_approve: true,
          approval_block: null,
        }),
        transitionDocument: async () => {
          approved = true;
          return { status: 'approved' };
        },
      });
      try {
        await assert.rejects(
          () => confirmPhysicalReceipt(
            failedEvent.db,
            { id: USER_ID, role: 'employee' },
            DOC_ID,
            HANDOFF_ID,
            combinedBody(),
          ),
          /forced failure/,
        );
        assert.equal(approved, false);
        assert.equal(failedEvent.queries.some((query) => query.sql === 'ROLLBACK'), true);
        assert.equal(failedEvent.queries.some((query) => query.sql === 'COMMIT'), false);
      } finally {
        restoreEvent();
      }
    } finally {
      restore();
    }
  });

  test('retries, stale versions, and closed handoffs do not approve twice', async () => {
    const transitions = [];
    const restore = withMockedModule('../src/services/docutrackerWorkflowService', {
      canUserPerformDocumentAction: async () => true,
      describePhysicalApproval: async () => ({
        final_step: true,
        can_approve: true,
        approval_block: null,
      }),
      transitionDocument: async () => {
        transitions.push('approve');
        return { status: 'approved', release_required: false };
      },
    });
    try {
      const stored = {
        id: HANDOFF_ID,
        status: 'received',
        also_approved: true,
        document_status: 'approved',
        request_fingerprint: receiveRequestFingerprint({
          method: 'qr',
          reason: null,
          explanation: null,
          alsoApprove: true,
          approvalAcknowledged: true,
        }),
      };
      const replay = receiptDb({ prior: stored });
      const again = await confirmPhysicalReceipt(
        replay.db,
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        HANDOFF_ID,
        combinedBody(),
      );
      assert.equal(again.document_status, 'approved');
      assert.equal(transitions.length, 0);
      assert.equal(replay.queries.some((query) => query.sql.includes('UPDATE docutracker_physical_handoffs')), false);

      const changed = receiptDb({ prior: stored });
      await assert.rejects(
        () => confirmPhysicalReceipt(
          changed.db,
          { id: USER_ID, role: 'employee' },
          DOC_ID,
          HANDOFF_ID,
          { ...combinedBody(), method: 'manual', reason: 'qr_missing' },
        ),
        (error) => error.status === 409,
      );

      const stale = receiptDb();
      await assert.rejects(
        () => confirmPhysicalReceipt(
          stale.db,
          { id: USER_ID, role: 'employee' },
          DOC_ID,
          HANDOFF_ID,
          { ...combinedBody(), workflowVersion: 1 },
        ),
        (error) => error.status === 409 && /workflow version/.test(error.message),
      );
      assert.equal(transitions.length, 0);

      for (const status of ['missing', 'disputed']) {
        const closed = receiptDb({ status });
        await assert.rejects(
          () => confirmPhysicalReceipt(
            closed.db,
            { id: USER_ID, role: 'employee' },
            DOC_ID,
            HANDOFF_ID,
            combinedBody(),
          ),
          (error) => error.status === 409,
        );
      }

      const already = receiptDb({ status: 'received', receivedBy: USER_ID });
      await assert.rejects(
        () => confirmPhysicalReceipt(
          already.db,
          { id: USER_ID, role: 'employee' },
          DOC_ID,
          HANDOFF_ID,
          combinedBody(),
        ),
        (error) => error.status === 409 && /already confirmed/.test(error.message),
      );

      const otherReceiver = receiptDb({ status: 'received', receivedBy: OTHER_ID });
      await assert.rejects(
        () => confirmPhysicalReceipt(
          otherReceiver.db,
          { id: USER_ID, role: 'employee' },
          DOC_ID,
          HANDOFF_ID,
          combinedBody(),
        ),
        (error) => error.status === 409,
      );
      assert.equal(transitions.length, 0);
    } finally {
      restore();
    }
  });

  test('a receipt-only result wins the race against combined approval', async () => {
    const shared = { status: 'awaiting_receipt', receivedBy: null };
    const transitions = [];
    const restore = withMockedModule('../src/services/docutrackerWorkflowService', {
      canUserPerformDocumentAction: async () => true,
      describePhysicalApproval: async () => ({
        final_step: true,
        can_approve: true,
        approval_block: null,
      }),
      transitionDocument: async () => {
        transitions.push('approve');
        return { status: 'approved' };
      },
    });
    try {
      const first = receiptDb({ shared });
      const received = await confirmPhysicalReceipt(
        first.db,
        { id: USER_ID, role: 'employee' },
        DOC_ID,
        HANDOFF_ID,
        { confirmedOriginalInHand: true, method: 'qr', idempotencyKey: 'race-receipt' },
      );
      assert.equal(received.status, 'received');
      const second = receiptDb({ shared });
      await assert.rejects(
        () => confirmPhysicalReceipt(
          second.db,
          { id: USER_ID, role: 'employee' },
          DOC_ID,
          HANDOFF_ID,
          combinedBody('race-approve'),
        ),
        (error) => error.status === 409,
      );
      assert.equal(transitions.length, 0);
      assert.equal(shared.status, 'received');
    } finally {
      restore();
    }
  });
});

function combinedBody(key = 'approve-key-1') {
  return {
    confirmedOriginalInHand: true,
    method: 'qr',
    idempotencyKey: key,
    alsoApprove: true,
    approvalAcknowledged: true,
    workflowVersion: 3,
  };
}

function receiptDb({
  designated = true,
  failOn = '',
  prior = null,
  status = 'awaiting_receipt',
  receivedBy = null,
  shared = null,
} = {}) {
  const queries = [];
  const state = shared || { status, receivedBy };
  const client = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (failOn && sql.includes(failOn)) throw new Error('forced failure');
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM users')) {
        return {
          rows: [{ id: USER_ID, role: 'employee', is_active: true }],
          rowCount: 1,
        };
      }
      if (sql.includes('docutracker_physical_handoff_receivers')) {
        return { rows: designated ? [{}] : [], rowCount: designated ? 1 : 0 };
      }
      if (sql.includes('FROM assignments')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM docutracker_receive_requests')) {
        return { rows: prior ? [{ response_payload: prior }] : [], rowCount: prior ? 1 : 0 };
      }
      if (sql.includes('FROM docutracker_physical_handoffs')) {
        return {
          rows: [{
            id: HANDOFF_ID,
            document_id: DOC_ID,
            document_number: 'DOC-2026-000128',
            title: 'Synthetic',
            document_type: 'custody_acceptance',
            digital_status: 'in_review',
            status: state.status,
            sending_user_id: OTHER_ID,
            destination_department_id: null,
            confidentiality_level: 'internal',
            received_by: state.receivedBy,
            physical_receipt_gate_handoff_id: HANDOFF_ID,
            workflow_version: 3,
            current_step: 1,
            source_module: null,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('UPDATE docutracker_physical_handoffs')) {
        if (state.status !== 'awaiting_receipt') return { rows: [], rowCount: 0 };
        state.status = 'received';
        state.receivedBy = USER_ID;
        return {
          rows: [{ id: HANDOFF_ID, status: 'received', receiving_method: params[2] }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  queries.includesBeginBeforeApprove = (call) => {
    const begin = queries.findIndex((query) => query.sql === 'BEGIN');
    const commit = queries.findIndex((query) => query.sql === 'COMMIT');
    return begin >= 0 && commit > begin && call.client === client;
  };
  return { db: { async connect() { return client; } }, client, queries };
}
