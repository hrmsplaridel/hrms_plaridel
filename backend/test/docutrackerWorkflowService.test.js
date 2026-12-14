const test = require('node:test');
require('./helpers/docutrackerSigningUnitDependencies');
const assert = require('node:assert/strict');
const {
  VALID_STATUSES,
  mapDocumentRow,
  sourceActionForRow,
  mapSourceStatusToDocuTracker,
  ensureValidWorkflowConfig,
  permissionPriority,
  resolvePermissionDecisionFromRows,
  hasPermission,
  canUserPerformDocumentAction,
  filterDocumentsViewableByUser,
  transitionDocument,
  insertNotificationIfNotRecent,
  getEffectivePermissionExplanation,
  updateDocumentMetadata,
  hasUserSignedDocument,
  recoverDocumentAssignment,
  listDocuments,
  canUserPerformTypeAction,
} = require('../src/services/docutrackerWorkflowService');
const {
  GENERAL_PERMISSION_ACTIONS,
  SYSTEM_ACCESS_ACTIONS,
} = require('../src/services/docutrackerSystemAccessActions');

function permissionRowsClient(rowsByAction) {
  return {
    query: async (sql, params = []) => {
      if (!sql.includes('FROM docutracker_permissions')) return { rowCount: 0, rows: [] };
      const rows = params[0].flatMap((action) => rowsByAction[action] || []);
      return { rowCount: rows.length, rows };
    },
  };
}

test('System Access actions are shared and exclude workflow-step actions', () => {
  assert.deepEqual(
    [...SYSTEM_ACCESS_ACTIONS].sort(),
    ['create_draft', 'download', 'release', 'submit', 'view']
  );
  assert.equal(GENERAL_PERMISSION_ACTIONS.has('create'), true);
  for (const action of ['approve', 'forward', 'reject', 'return']) {
    assert.equal(GENERAL_PERMISSION_ACTIONS.has(action), false);
  }
});

test('canUserPerformTypeAction honours submit grants like other System Access actions', async () => {
  const user = { id: 'u-pr-clerk', role: 'employee' };
  const roleDenied = permissionRowsClient({
    submit: [{ user_id: null, role_id: 'employee', document_type: 'purchaseRequest', granted: false }],
  });
  assert.equal(
    await canUserPerformTypeAction(roleDenied, { user, documentType: 'purchaseRequest', action: 'submit' }),
    false
  );

  const userOverride = permissionRowsClient({
    submit: [
      { user_id: null, role_id: 'employee', document_type: 'purchaseRequest', granted: false },
      { user_id: 'u-pr-clerk', role_id: null, document_type: 'purchaseRequest', granted: true },
    ],
  });
  assert.equal(
    await canUserPerformTypeAction(userOverride, { user, documentType: 'purchaseRequest', action: 'submit' }),
    true
  );

  assert.equal(
    await canUserPerformTypeAction(permissionRowsClient({}), { user, documentType: 'purchaseRequest', action: 'submit' }),
    false
  );
});

test('canUserPerformTypeAction never grants workflow-step actions from permission rows', async () => {
  const client = permissionRowsClient({
    approve: [{ user_id: 'u-1', role_id: null, document_type: '*', granted: true }],
  });
  assert.equal(
    await canUserPerformTypeAction(client, {
      user: { id: 'u-1', role: 'employee' },
      documentType: 'memo',
      action: 'approve',
    }),
    false
  );
});

test('VALID_STATUSES includes workflow statuses', () => {
  const expected = [
    'pending',
    'in_review',
    'approved',
    'rejected',
    'returned',
    'forwarded',
    'overdue',
    'escalated',
    'cancelled',
  ];
  for (const status of expected) {
    assert.equal(VALID_STATUSES.has(status), true);
  }
});

test('mapDocumentRow normalizes inReview status', () => {
  const row = {
    id: '1',
    document_type: 'memo',
    title: 'Memo',
    status: 'inReview',
    current_step: 1,
  };
  const mapped = mapDocumentRow(row);
  assert.equal(mapped.status, 'in_review');
});

test('sourceActionForRow exposes only the viewer current DTR leave action', () => {
  const base = {
    source_module: 'dtr',
    source_table: 'leave_requests',
    source_owner_id: 'employee-1',
    assigned_department_head_id: 'head-1',
    viewer_is_department_reviewer: false,
  };

  assert.deepEqual(
    sourceActionForRow(
      { ...base, source_status: 'draft' },
      { id: 'employee-1', role: 'employee' }
    ),
    { action: 'complete_in_dtr', label: 'Complete and submit in DTR' }
  );
  assert.deepEqual(
    sourceActionForRow(
      { ...base, source_status: 'pending_department_head' },
      { id: 'head-1', role: 'employee' }
    ),
    {
      action: 'department_review_in_dtr',
      label: 'Sign here, then review in DTR',
    }
  );
  assert.deepEqual(
    sourceActionForRow(
      { ...base, source_status: 'pending_hr' },
      { id: 'hr-1', role: 'hr' }
    ),
    { action: 'hr_review_in_dtr', label: 'Sign here, then review in DTR' }
  );
  assert.equal(
    sourceActionForRow(
      { ...base, source_status: 'pending_department_head' },
      { id: 'previous-reviewer', role: 'employee' }
    ),
    null
  );
  assert.equal(
    sourceActionForRow(
      { ...base, source_status: 'approved' },
      { id: 'admin-1', role: 'admin' }
    ),
    null
  );
});

test('Required Actions omits discarded leave drafts and keeps active ones', async () => {
  const ownerId = '22222222-2222-4222-8222-222222222222';
  const records = [
    {
      source_record_id: 'active-oct-21',
      source_module: 'dtr',
      source_table: 'leave_requests',
      source_title: 'Leave 2026-10-21',
      description: 'Leave request',
      created_by: ownerId,
      creator_name: 'Owner',
      created_at: '2026-10-21T00:00:00.000Z',
      updated_at: '2026-10-21T00:00:00.000Z',
      source_status: 'draft',
      source_owner_id: ownerId,
      assigned_department_head_id: null,
      viewer_is_department_reviewer: false,
      discarded_at: null,
    },
    {
      source_record_id: 'discarded-sept',
      source_module: 'dtr',
      source_table: 'leave_requests',
      source_title: 'Leave 2026-09-14 to 2026-09-15',
      description: 'Leave request',
      created_by: ownerId,
      creator_name: 'Owner',
      created_at: '2026-09-14T00:00:00.000Z',
      updated_at: '2026-09-20T00:00:00.000Z',
      source_status: 'draft',
      source_owner_id: ownerId,
      assigned_department_head_id: null,
      viewer_is_department_reviewer: false,
      discarded_at: '2026-09-20T00:00:00.000Z',
    },
    {
      source_record_id: 'approved-leave',
      source_module: 'dtr',
      source_table: 'leave_requests',
      source_title: 'Leave 2026-09-16 to 2026-09-17',
      description: 'Leave request',
      created_by: ownerId,
      creator_name: 'Owner',
      created_at: '2026-09-16T00:00:00.000Z',
      updated_at: '2026-09-18T00:00:00.000Z',
      source_status: 'approved',
      source_owner_id: ownerId,
      assigned_department_head_id: null,
      viewer_is_department_reviewer: false,
      discarded_at: null,
    },
  ];

  async function listedIds(user) {
    let leaveSql = '';
    const pool = {
      query: async (sql, params = []) => {
        if (sql.includes('FROM docutracker_permissions')) {
          return params[1] === 'dtr'
            ? {
                rows: [
                  {
                    user_id: ownerId,
                    role_id: null,
                    document_type: 'dtr',
                    granted: true,
                  },
                ],
              }
            : { rows: [] };
        }
        if (sql.includes('FROM leave_requests')) {
          leaveSql = sql;
          const visible = sql.includes('l.discarded_at IS NULL')
            ? records.filter((row) => row.discarded_at == null)
            : records;
          return { rows: visible };
        }
        return { rows: [] };
      },
    };
    const result = await listDocuments(pool, user, {});
    return { leaveSql, documents: result.documents };
  }

  for (const user of [
    { id: ownerId, role: 'employee' },
    { id: ownerId, role: 'admin' },
  ]) {
    const { leaveSql, documents } = await listedIds(user);
    assert.match(leaveSql, /l\.discarded_at IS NULL/);
    const leaveDocs = documents.filter((doc) => doc.source_table === 'leave_requests');
    const ids = leaveDocs.map((doc) => doc.source_record_id);
    assert.deepEqual(ids.sort(), ['active-oct-21', 'approved-leave']);
    const active = leaveDocs.find((doc) => doc.source_record_id === 'active-oct-21');
    assert.equal(active.source_status, 'draft');
    assert.equal(active.source_action, 'complete_in_dtr');
    assert.equal(active.source_action_label, 'Complete and submit in DTR');
  }
});

test('sourceActionForRow points L&D admins to the owning module step', () => {
  const admin = { id: 'admin-1', role: 'admin' };
  // Hiring steps belong to RSP; DocuTracker never offers them as actions.
  const rsp = { source_module: 'rsp', source_table: 'recruitment_applications' };
  for (const status of ['submitted', 'exam_taken', 'passed', 'registered']) {
    assert.equal(sourceActionForRow({ ...rsp, source_status: status }, admin), null);
  }

  const ld = { source_module: 'ld', source_table: 'training_daily_reports' };
  assert.deepEqual(sourceActionForRow({ ...ld, source_status: 'submitted' }, admin), {
    action: 'review_report_in_ld',
    label: 'Review training report in L&D',
  });
  assert.equal(sourceActionForRow({ ...ld, source_status: 'seen' }, admin), null);
  assert.equal(
    sourceActionForRow({ ...ld, source_status: 'submitted' }, { id: 'emp-1', role: 'employee' }),
    null
  );
});

test('L&D daily report statuses map to the report review lifecycle', () => {
  const expected = {
    submitted: 'pending',
    seen: 'approved',
    reviewed: 'approved',
    approved: 'approved',
    needs_revision: 'returned',
  };
  for (const [status, mapped] of Object.entries(expected)) {
    assert.equal(mapSourceStatusToDocuTracker('ld', status), mapped, status);
  }
});

test('recruitment records are never listed, counted or paged as DocuTracker documents', async () => {
  const queries = [];
  const pool = {
    query: async (sql) => {
      queries.push(sql);
      if (sql.includes('recruitment_applications')) {
        return {
          rows: [{
            source_record_id: 'app-1',
            source_module: 'rsp',
            source_table: 'recruitment_applications',
            source_title: 'Administrative Aide',
            created_at: '2026-09-09T00:00:00.000Z',
            source_status: 'exam_taken',
          }],
        };
      }
      if (sql.includes('FROM docutracker_documents d')) {
        return {
          rows: [
            { id: 'memo-new', document_type: 'memo', title: 'Memo', status: 'pending', created_at: '2026-09-03T00:00:00.000Z' },
            { id: 'memo-old', document_type: 'memo', title: 'Memo', status: 'pending', created_at: '2026-09-01T00:00:00.000Z' },
          ],
        };
      }
      if (sql.includes('FROM training_daily_reports r')) {
        return {
          rows: [{
            source_record_id: 'report-1',
            source_module: 'ld',
            source_table: 'training_daily_reports',
            source_title: 'Report',
            created_at: '2026-09-02T00:00:00.000Z',
            source_status: 'submitted',
          }],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };
  const admin = { id: 'admin-1', role: 'admin' };

  const all = await listDocuments(pool, admin, {});
  assert.deepEqual(all.documents.map((d) => d.id), ['memo-new', 'source:ld:report-1', 'memo-old']);
  const secondPage = await listDocuments(pool, admin, { limit: 2, offset: 2 });
  assert.deepEqual(secondPage.documents.map((d) => d.id), ['memo-old']);
  for (const filters of [{ type: 'rsp' }, { sourceModule: 'rsp' }, { q: 'Administrative' }]) {
    const result = await listDocuments(pool, admin, filters);
    assert.equal(result.documents.some((d) => d.source_module === 'rsp'), false);
  }
  assert.equal(queries.some((sql) => sql.includes('recruitment_applications')), false);
});

test('Approved filter keeps approved documents but not reviewed L&D reports', async () => {
  const sourceRow = (module, table, id, status) => ({
    source_record_id: id,
    source_module: module,
    source_table: table,
    source_title: id,
    created_by: null,
    creator_name: 'Someone',
    created_at: '2026-09-01T00:00:00.000Z',
    source_status: status,
  });
  const pool = {
    query: async (sql) => {
      if (sql.includes('FROM docutracker_documents d')) {
        return {
          rows: [{
            id: 'memo-1', document_type: 'memo', title: 'Memo', status: 'approved',
            created_at: '2026-09-02T00:00:00.000Z',
          }],
        };
      }
      if (sql.includes('FROM training_daily_reports r')) {
        return {
          rows: [
            sourceRow('ld', 'training_daily_reports', 'report-seen', 'seen'),
            sourceRow('ld', 'training_daily_reports', 'report-reviewed', 'reviewed'),
            sourceRow('ld', 'training_daily_reports', 'report-approved', 'approved'),
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };
  const admin = { id: 'admin-1', role: 'admin' };

  const approved = await listDocuments(pool, admin, { status: 'approved' });
  assert.deepEqual(
    approved.documents.map((d) => d.id).sort(),
    ['memo-1', 'source:ld:report-approved']
  );

  const all = await listDocuments(pool, admin, {});
  const seen = all.documents.find((d) => d.id === 'source:ld:report-seen');
  assert.equal(seen.status, 'approved');
  assert.equal(seen.source_status, 'seen');
});

test('mapDocumentRow preserves server-owned source action metadata', () => {
  const mapped = mapDocumentRow({
    id: 'source:dtr:leave-1',
    document_type: 'dtr',
    title: 'Leave request',
    status: 'in_review',
    source_module: 'dtr',
    source_table: 'leave_requests',
    source_record_id: 'leave-1',
    source_status: 'pending_department_head',
    source_action: 'department_review_in_dtr',
    source_action_label: 'Sign here, then review in DTR',
    source_only: true,
  });

  assert.equal(mapped.source_status, 'pending_department_head');
  assert.equal(mapped.source_action, 'department_review_in_dtr');
  assert.equal(mapped.source_action_label, 'Sign here, then review in DTR');
});

test('ensureValidWorkflowConfig rejects missing config', () => {
  assert.throws(
    () => ensureValidWorkflowConfig(null, 'memo'),
    /Missing workflow config/
  );
});

test('ensureValidWorkflowConfig rejects incorrect step order', () => {
  assert.throws(
    () =>
      ensureValidWorkflowConfig(
        { steps: [{ step_order: 1 }, { step_order: 3 }] },
        'memo'
      ),
    /incorrect step order/
  );
});

test('permissionPriority favors user-specific over role and wildcard', () => {
  const ctx = { userId: 'u1', roleIds: ['hr', 'hr_staff'], documentType: 'memo' };
  const userSpecific = permissionPriority(
    { user_id: 'u1', role_id: null, document_type: 'memo' },
    ctx
  );
  const roleSpecific = permissionPriority(
    { user_id: null, role_id: 'hr', document_type: 'memo' },
    ctx
  );
  const roleWildcard = permissionPriority(
    { user_id: null, role_id: 'hr', document_type: '*' },
    ctx
  );
  assert.equal(userSpecific > roleSpecific, true);
  assert.equal(roleSpecific > roleWildcard, true);
});

test('resolvePermissionDecisionFromRows applies conflict precedence', () => {
  const rows = [
    { user_id: null, role_id: 'hr', document_type: 'memo', granted: true },
    { user_id: 'u1', role_id: null, document_type: 'memo', granted: false },
  ];
  const decision = resolvePermissionDecisionFromRows(rows, {
    userId: 'u1',
    roleIds: ['hr', 'hr_staff'],
    documentType: 'memo',
  });
  assert.equal(decision, false);
});

test('purchase request is denied to unauthorized employees despite wildcard grants', () => {
  const rows = [
    { user_id: null, role_id: 'employee', document_type: '*', granted: true },
    { user_id: null, role_id: 'employee', document_type: 'purchaseRequest', granted: false },
  ];
  const ctx = { userId: 'emp-1', roleIds: ['employee'], documentType: 'purchaseRequest' };
  assert.equal(resolvePermissionDecisionFromRows(rows, ctx), false);
  assert.equal(
    resolvePermissionDecisionFromRows(rows, { ...ctx, documentType: 'travel_order' }),
    true
  );
});

test('admin-authorized user may create and submit purchase requests', () => {
  for (const roleIds of [['employee'], ['supervisor', 'dept_head'], ['hr', 'hr_staff']]) {
    const rows = [
      { user_id: null, role_id: roleIds[0], document_type: '*', granted: true },
      { user_id: null, role_id: roleIds[0], document_type: 'purchaseRequest', granted: false },
      { user_id: 'buyer-1', role_id: null, document_type: 'purchaseRequest', granted: true },
    ];
    assert.equal(
      resolvePermissionDecisionFromRows(rows, {
        userId: 'buyer-1',
        roleIds,
        documentType: 'purchaseRequest',
      }),
      true
    );
    assert.equal(
      resolvePermissionDecisionFromRows(rows, {
        userId: 'someone-else',
        roleIds,
        documentType: 'purchaseRequest',
      }),
      false
    );
  }
});

test('permissionPriority honors role aliases via roleIds', () => {
  const ctx = { userId: 'u9', roleIds: ['hr', 'hr_staff'], documentType: 'memo' };
  const aliasSpecific = permissionPriority(
    { user_id: null, role_id: 'hr_staff', document_type: 'memo' },
    ctx
  );
  assert.equal(aliasSpecific > 0, true);
});

test('hasPermission accepts legacy create rows for create_draft checks', async () => {
  let capturedParams = null;
  const mockClient = {
    query: async (_sql, params) => {
      capturedParams = params;
      return {
        rowCount: 1,
        rows: [
          {
            user_id: null,
            role_id: 'employee',
            document_type: 'memo',
            granted: true,
          },
        ],
      };
    },
  };
  const granted = await hasPermission(mockClient, {
    role: 'employee',
    userId: 'user-1',
    documentType: 'memo',
    action: 'create_draft',
  });
  assert.equal(granted, true);
  assert.deepEqual(capturedParams?.[0], ['create_draft', 'create']);
});

function createMockPool(handler) {
  const calls = [];
  const client = {
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      return handler(sql, params, calls);
    },
    release: () => {},
  };
  return {
    calls,
    pool: {
      connect: async () => client,
    },
  };
}

test('transitionDocument replays previous response for same idempotency key', async () => {
  const replayPayload = {
    id: 'doc-1',
    status: 'in_review',
    current_step: 1,
  };
  const { pool, calls } = createMockPool((sql) => {
    if (sql.includes('SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE')) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 'doc-1',
            document_type: 'memo',
            status: 'in_review',
            current_step: 1,
            created_by: 'creator-1',
            current_holder_id: 'holder-1',
          },
        ],
      };
    }
    if (sql.includes('FROM docutracker_transition_requests')) {
      return {
        rowCount: 1,
        rows: [{ actor_id: 'admin-1', response_payload: replayPayload }],
      };
    }
    if (sql.includes('FROM docutracker_workflow_steps s') && sql.includes('allowed_actions')) {
      return {
        rowCount: 1,
        rows: [{ is_enabled: true, allowed_actions: ['approve'], is_primary: true }],
      };
    }
    return { rowCount: 0, rows: [] };
  });

  const result = await transitionDocument(
    pool,
    { id: 'admin-1', role: 'admin' },
    'doc-1',
    'approve',
    { idempotency_key: 'idem-001' }
  );

  assert.deepEqual(result, replayPayload);
  assert.equal(
    calls.some((c) => c.sql.includes('UPDATE docutracker_documents')),
    false
  );
});

test('distinct notification event keys are not suppressed by matching content', async () => {
  const calls = [];
  const client = {
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.includes('event_key = $4')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('INSERT INTO docutracker_notifications')) {
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('created_at >= now()')) {
        throw new Error('Explicit event keys must not use content-based deduplication');
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const inserted = await insertNotificationIfNotRecent(client, {
    document_id: 'doc-returned',
    user_id: 'reviewer-1',
    type: 'assigned',
    event_key: 'assigned:doc:doc-returned:step:2:req:resume-cycle-2',
    title: 'Document requires your review',
    body: 'The document was forwarded and requires your review.',
  });

  assert.equal(inserted, true);
  assert.equal(
    calls.some((call) => call.sql.includes('created_at >= now()')),
    false
  );
  const insert = calls.find((call) =>
    call.sql.includes('INSERT INTO docutracker_notifications')
  );
  assert.equal(insert.params[3], 'assigned:doc:doc-returned:step:2:req:resume-cycle-2');
});

test('transitionDocument enforces invalid action from status', async () => {
  const { pool } = createMockPool((sql) => {
    if (sql.includes('SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE')) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 'doc-2',
            document_type: 'memo',
            status: 'pending',
            current_step: 1,
            created_by: 'creator-2',
            current_holder_id: 'holder-2',
          },
        ],
      };
    }
    return { rowCount: 0, rows: [] };
  });

  await assert.rejects(
    () =>
      transitionDocument(
        pool,
        { id: 'admin-2', role: 'admin' },
        'doc-2',
        'forward',
        {}
      ),
    (err) => {
      assert.equal(err.code, 'VALIDATION');
      assert.match(err.message, /forward is not allowed while the document is pending/);
      return true;
    }
  );
});

test('getEffectivePermissionExplanation shows explicit deny precedence', async () => {
  const mockClient = {
    query: async () => ({
      rowCount: 2,
      rows: [
        { user_id: null, role_id: 'hr_staff', document_type: 'memo', granted: true },
        { user_id: 'user-1', role_id: null, document_type: 'memo', granted: false },
      ],
    }),
  };

  // Use a general permission action (not approve/forward/etc.); workflow actions
  // bypass the permission table when a document is supplied.
  const result = await getEffectivePermissionExplanation(mockClient, {
    user: { id: 'user-1', role: 'hr_staff' },
    action: 'view',
    documentType: 'memo',
    document: {
      id: 'doc-3',
      document_type: 'memo',
      created_by: 'creator-3',
      current_holder_id: 'user-1',
    },
  });

  assert.equal(result.explicit_decision, false);
  assert.equal(result.fallback_decision, true);
  assert.equal(result.final_decision, false);
  assert.equal(result.reason, 'explicit_permission');
  assert.equal(result.explicit_matches.length > 0, true);
});

test('getEffectivePermissionExplanation denies assigned user when allowed_actions excludes action', async () => {
  const mockClient = {
    query: async (sql) => {
      if (sql.includes('FROM docutracker_routing_records rr') && sql.includes('routing_record_assignees')) {
        return { rowCount: 1, rows: [{ ok: 1 }] };
      }
      if (sql.includes('FROM docutracker_workflow_steps s') && sql.includes('docutracker_workflow_step_assignees')) {
        return {
          rowCount: 1,
          rows: [
            {
              is_enabled: true,
              allowed_actions: ['forward'],
              is_primary: false,
              backup_rank: 1,
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const result = await getEffectivePermissionExplanation(mockClient, {
    user: { id: 'backup-1', role: 'employee' },
    action: 'approve',
    documentType: 'memo',
    document: {
      id: 'doc-77',
      document_type: 'memo',
      status: 'in_review',
      current_step: 1,
      current_holder_id: 'holder-1',
      workflow_version: 2,
      created_by: 'creator-1',
    },
  });

  assert.equal(result.final_decision, false);
  assert.equal(result.reason, 'assigned_but_action_not_allowed');
});

test('transitionDocument blocks non-holder even with explicit approve grant', async () => {
  const actor = { id: 'user-actor', role: 'employee' };
  const { pool } = createMockPool((sql, params = []) => {
    if (sql.includes('SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE')) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 'doc-holder',
            document_type: 'memo',
            status: 'in_review',
            current_step: 1,
            created_by: actor.id,
            current_holder_id: 'actual-holder',
          },
        ],
      };
    }
    if (sql.includes('FROM docutracker_permissions')) {
      const action = params[0];
      if (action === 'view' || action === 'approve') {
        return {
          rowCount: 1,
          rows: [
            {
              user_id: actor.id,
              role_id: null,
              document_type: 'memo',
              granted: true,
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes('FROM docutracker_routing_configs')) {
      return {
        rowCount: 1,
        rows: [
          {
            document_type: 'memo',
            review_deadline_hours: 24,
            steps: [
              { step_order: 1, user_ids: ['actual-holder'] },
              { step_order: 2, user_ids: ['next-holder'] },
            ],
          },
        ],
      };
    }
    return { rowCount: 0, rows: [] };
  });

  await assert.rejects(
    () => transitionDocument(pool, actor, 'doc-holder', 'approve', {}),
    (err) => {
      assert.equal(err.code, 'FORBIDDEN');
      assert.match(
        err.message,
        /You do not have permission to approve this document|Only an assigned primary reviewer or authorized Officer-in-Charge/
      );
      return true;
    }
  );
});

test('canUserPerformDocumentAction view denies unrelated employee despite role view *', async () => {
  const mockClient = {
    query: async (sql) => {
      if (sql.includes('FROM docutracker_permissions')) {
        return {
          rowCount: 1,
          rows: [
            {
              user_id: null,
              role_id: 'employee',
              document_type: '*',
              granted: true,
            },
          ],
        };
      }
      if (sql.includes('docutracker_routing_records')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('docutracker_document_history')) {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const allowed = await canUserPerformDocumentAction(mockClient, {
    user: { id: 'employee-a', role: 'employee' },
    document: {
      id: 'doc-other',
      document_type: 'memo',
      status: 'in_review',
      created_by: 'employee-b',
      current_holder_id: 'employee-b',
      current_step: 1,
    },
    action: 'view',
  });

  assert.equal(allowed, false);
});

test('canUserPerformDocumentAction view allows creator on WIP draft', async () => {
  const mockClient = { query: async () => ({ rowCount: 0, rows: [] }) };

  const allowed = await canUserPerformDocumentAction(mockClient, {
    user: { id: 'creator-1', role: 'employee' },
    document: {
      id: 'doc-draft',
      document_type: 'memo',
      status: 'pending',
      created_by: 'creator-1',
      current_holder_id: null,
      current_step: null,
      sent_time: null,
    },
    action: 'view',
  });

  assert.equal(allowed, true);
});

test('filterDocumentsViewableByUser excludes unrelated rows when role view is granted', async () => {
  const rows = [
    {
      id: 'doc-mine',
      document_type: 'memo',
      status: 'pending',
      created_by: 'user-a',
      current_holder_id: null,
      current_step: null,
      sent_time: null,
    },
    {
      id: 'doc-other',
      document_type: 'memo',
      status: 'in_review',
      created_by: 'user-b',
      current_holder_id: 'user-b',
      current_step: 1,
    },
  ];

  const pool = {
    query: async (sql, params) => {
      if (sql.includes('rr.step_order = d.current_step')) {
        return { rows: [] };
      }
      if (sql.includes('FROM docutracker_document_history')) {
        return { rows: [] };
      }
      if (sql.includes('ON rr.document_id = d.id') && !sql.includes('current_step')) {
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const filtered = await filterDocumentsViewableByUser(
    pool,
    { id: 'user-a', role: 'employee' },
    rows
  );

  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'doc-mine');
});

test('listDocuments returns the current holder name', async () => {
  let documentListSql = '';
  const pool = {
    query: async (sql) => {
      if (sql.includes('FROM docutracker_documents d')) {
        documentListSql = sql;
        return {
          rowCount: 1,
          rows: [{
            id: 'doc-holder-name', document_type: 'memo', title: 'Memo',
            status: 'in_review', current_holder_id: 'holder-1',
            creator_name: 'Sender Name', assignee_name: 'Department Head',
          }],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  const result = await listDocuments(pool, { id: 'admin-1', role: 'admin' });

  assert.match(documentListSql, /LEFT JOIN users holder ON holder\.id = d\.current_holder_id/);
  assert.equal(result.documents[0].assignee_name, 'Department Head');
});

test('current primary assignee can use a step-enabled action while backup without OIC is blocked', async () => {
  const mockClient = {
    query: async (sql, params = []) => {
      if (sql.includes('FROM docutracker_workflow_steps s') && sql.includes('allowed_actions')) {
        const userId = params[3];
        if (userId === 'primary-1' || userId === 'backup-1') {
          return {
            rowCount: 1,
            rows: [
              {
                is_enabled: true,
                allowed_actions: ['approve', 'return'],
                is_primary: userId === 'primary-1',
                backup_rank: userId === 'backup-1' ? 1 : null,
              },
            ],
          };
        }
      }
      return { rowCount: 0, rows: [] };
    },
  };
  const document = {
    id: 'doc-current',
    document_type: 'memo',
    workflow_version: 2,
    current_step: 2,
    current_holder_id: 'primary-1',
    created_by: 'creator-1',
    status: 'in_review',
  };

  const primaryAllowed = await canUserPerformDocumentAction(mockClient, {
    user: { id: 'primary-1', role: 'employee' },
    document,
    action: 'approve',
  });
  assert.equal(primaryAllowed, true);

  const backupWithoutOicAllowed = await canUserPerformDocumentAction(mockClient, {
    user: { id: 'backup-1', role: 'employee' },
    document,
    action: 'approve',
  });
  assert.equal(backupWithoutOicAllowed, false);
});

test('current step assignee can resume a returned document', async () => {
  const client = {
    query: async (sql) => {
      if (sql.includes('FROM docutracker_workflow_steps s') && sql.includes('allowed_actions')) {
        return {
          rowCount: 1,
          rows: [{ is_enabled: true, allowed_actions: ['approve'], is_primary: true }],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  assert.equal(await canUserPerformDocumentAction(client, {
    user: { id: 'step-one-primary', role: 'employee' },
    action: 'approve',
    document: {
      id: 'returned-doc',
      document_type: 'memo',
      workflow_version: 3,
      current_step: 1,
      current_holder_id: 'step-one-primary',
      created_by: 'creator',
      status: 'returned',
    },
  }), true);
});

test('a returned document at step one still cannot be returned further', async () => {
  const client = { query: async () => { throw new Error('must not query'); } };
  assert.equal(await canUserPerformDocumentAction(client, {
    user: { id: 'step-one-primary', role: 'employee' },
    action: 'return',
    document: {
      id: 'returned-doc', document_type: 'memo', workflow_version: 3,
      current_step: 1, current_holder_id: 'step-one-primary',
      created_by: 'creator', status: 'returned',
    },
  }), false);
});

function createRecoveryPool({ failHistory = false } = {}) {
  const calls = [];
  const client = {
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT * FROM docutracker_documents')) {
        return {
          rowCount: 1,
          rows: [{
            id: 'doc-recovery', document_type: 'memo', workflow_version: 2,
            current_step: 1, current_holder_id: 'old-holder', created_by: 'creator',
            status: 'returned', title: 'Returned memo',
          }],
        };
      }
      if (sql.includes('FROM users') && sql.includes('is_active')) {
        return { rowCount: 1, rows: [{ id: params[0] }] };
      }
      if (sql.includes('FROM docutracker_routing_config_versions')) {
        return {
          rowCount: 1,
          rows: [{
            document_type: 'memo', version: 2, review_deadline_hours: 24,
            steps: [{
              step_order: 1, assignee_type: 'user', assignee_source: 'specific_users',
              user_ids: ['new-holder', 'backup-holder'], allowed_actions: ['approve'],
              deadline_hours: 12, enabled: true,
            }],
          }],
        };
      }
      if (sql.includes('FROM docutracker_workflow_steps s') && sql.includes('allowed_actions')) {
        return {
          rowCount: 1,
          rows: [{ is_enabled: true, is_primary: true, allowed_actions: ['approve'] }],
        };
      }
      if (sql.includes('SELECT id') && sql.includes('FROM docutracker_routing_records')) {
        return { rowCount: 1, rows: [{ id: 'routing-1' }] };
      }
      if (sql.includes('UPDATE docutracker_documents')) {
        return {
          rowCount: 1,
          rows: [{
            id: 'doc-recovery', document_type: 'memo', workflow_version: 2,
            current_step: 1, current_holder_id: 'new-holder', status: 'returned',
            needs_admin_intervention: false,
          }],
        };
      }
      if (sql.includes('SELECT a.user_id::text AS user_id')) {
        return {
          rowCount: 2,
          rows: [{ user_id: 'new-holder' }, { user_id: 'backup-holder' }],
        };
      }
      if (failHistory && sql.includes('INSERT INTO docutracker_document_history')) {
        const error = new Error('history failed');
        error.code = '23514';
        throw error;
      }
      return { rowCount: 1, rows: [{ id: 'row-1' }] };
    },
    release: () => {},
  };
  return { pool: { connect: async () => client }, calls };
}

test('admin recovery atomically reassigns the current step without changing status', async () => {
  const { pool, calls } = createRecoveryPool();
  const result = await recoverDocumentAssignment(
    pool,
    { id: 'admin-1', role: 'admin' },
    'doc-recovery',
    { current_holder_id: 'new-holder', remarks: 'Recover overdue assignment' }
  );

  assert.equal(result.status, 'returned');
  assert.equal(result.current_holder_id, 'new-holder');
  assert.ok(calls.some((call) => call.sql.includes('UPDATE docutracker_routing_records')));
  assert.equal(
    calls.filter((call) => call.sql.includes('INSERT INTO docutracker_routing_record_assignees')).length,
    2
  );
  assert.ok(calls.some((call) =>
    call.sql.includes('INSERT INTO docutracker_document_history') && call.params[1] === 'assigned'
  ));
  assert.ok(calls.some((call) => call.sql === 'COMMIT'));
});

test('admin recovery rolls back when audit history cannot be written', async () => {
  const { pool, calls } = createRecoveryPool({ failHistory: true });
  await assert.rejects(
    () => recoverDocumentAssignment(
      pool,
      { id: 'admin-1', role: 'admin' },
      'doc-recovery',
      { current_holder_id: 'new-holder', remarks: 'Recover assignment' }
    ),
    (error) => error.code === 'DB_FAILURE'
  );
  assert.ok(calls.some((call) => call.sql === 'ROLLBACK'));
  assert.equal(calls.some((call) => call.sql === 'COMMIT'), false);
});

test('non-admin callers cannot invoke assignment recovery through the service', async () => {
  const { pool, calls } = createRecoveryPool();
  await assert.rejects(
    () => recoverDocumentAssignment(
      pool,
      { id: 'employee-1', role: 'employee' },
      'doc-recovery',
      { current_holder_id: 'new-holder', remarks: 'Unauthorized' }
    ),
    (error) => error.code === 'FORBIDDEN'
  );
  assert.ok(calls.some((call) => call.sql === 'ROLLBACK'));
  assert.equal(calls.some((call) => call.sql.includes('SELECT * FROM docutracker_documents')), false);
});

test('admin cannot perform a workflow action unless assigned to the current step', async () => {
  const mockClient = {
    query: async () => ({ rowCount: 0, rows: [] }),
  };
  const allowed = await canUserPerformDocumentAction(mockClient, {
    user: { id: 'admin-unassigned', role: 'admin' },
    document: {
      id: 'doc-secure',
      document_type: 'memo',
      workflow_version: 1,
      current_step: 2,
      current_holder_id: 'primary-2',
      created_by: 'creator-2',
      status: 'in_review',
    },
    action: 'approve',
  });

  assert.equal(allowed, false);
});

test('permission explanation denies an unassigned admin workflow action', async () => {
  const result = await getEffectivePermissionExplanation(
    { query: async () => ({ rowCount: 0, rows: [] }) },
    {
      user: { id: 'admin', role: 'admin' }, action: 'approve', documentType: 'memo',
      document: { id: 'doc', document_type: 'memo', workflow_version: 1,
        current_step: 2, current_holder_id: 'primary', status: 'in_review' },
    }
  );
  assert.equal(result.final_decision, false);
  assert.equal(result.reason, 'not_assigned_to_step');
});

test('permission explanation does not call a blocked step assignee unassigned', async () => {
  const mockClient = {
    query: async (sql) => {
      if (sql.includes('FROM docutracker_workflow_steps s') && sql.includes('docutracker_workflow_step_assignees')) {
        return {
          rowCount: 1,
          rows: [{ is_enabled: true, allowed_actions: ['approve'], is_primary: true, backup_rank: null }],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };
  const result = await getEffectivePermissionExplanation(mockClient, {
    user: { id: 'assignee-1', role: 'employee' },
    action: 'approve',
    documentType: 'memo',
    document: {
      id: 'doc-closed',
      document_type: 'memo',
      status: 'approved',
      current_step: 1,
      current_holder_id: 'holder-1',
      workflow_version: 2,
      created_by: 'creator-1',
    },
  });
  assert.equal(result.final_decision, false);
  assert.equal(result.reason, 'blocked_by_workflow_rule');
});

test('removed normalized assignee is not restored from legacy workflow JSON', async () => {
  const client = {
    query: async (sql) => {
      if (sql.includes('SELECT id FROM docutracker_workflow_steps')) {
        return { rowCount: 1, rows: [{ id: 'step' }] };
      }
      if (sql.includes('routing_config')) {
        return { rowCount: 1, rows: [{ version: 1, steps: [
          { step_order: 1, assignee_type: 'user', user_ids: ['removed-user'] },
        ] }] };
      }
      if (sql.includes('FROM users')) throw new Error('Must not validate stale assignment');
      return { rowCount: 0, rows: [] };
    },
  };
  assert.equal(await canUserPerformDocumentAction(client, {
    user: { id: 'removed-user', role: 'employee' }, action: 'approve',
    document: { id: 'doc', document_type: 'memo', workflow_version: 1,
      current_step: 1, current_holder_id: 'primary', status: 'in_review' },
  }), false);
});

test('previous and future assignees cannot act on the current step', async () => {
  for (const userId of ['previous-user', 'future-user']) {
    const client = {
      query: async (sql, params) => {
        if (sql.includes('a.allowed_actions')) {
          assert.equal(params[2], 2);
          assert.equal(params[3], userId);
        }
        return { rowCount: 0, rows: [] };
      },
    };
    assert.equal(await canUserPerformDocumentAction(client, {
      user: { id: userId, role: 'employee' }, action: 'approve',
      document: { id: 'doc', document_type: 'memo', workflow_version: 1,
        current_step: 2, current_holder_id: 'primary', status: 'in_review' },
    }), false);
  }
});

test('filterDocumentsViewableByUser marks a routing assignee for the client', async () => {
  const row = {
    id: 'doc-assigned',
    document_type: 'memo',
    status: 'in_review',
    created_by: 'creator-id',
    current_holder_id: 'primary-id',
    current_step: 1,
  };
  const pool = {
    query: async (sql) => {
      if (sql.includes('docutracker_permissions')) return { rows: [] };
      if (sql.includes('rr.step_order = d.current_step')) {
        return { rows: [{ id: row.id }] };
      }
      return { rows: [] };
    },
  };

  const filtered = await filterDocumentsViewableByUser(
    pool,
    { id: 'backup-id', role: 'employee' },
    [row]
  );

  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].viewer_is_routing_assignee, true);
  assert.equal(mapDocumentRow(filtered[0]).viewer_is_routing_assignee, true);
});

test('filterDocumentsViewableByUser does not expose a future-step assignee', async () => {
  const row = {
    id: 'doc-future',
    document_type: 'memo',
    status: 'in_review',
    created_by: 'creator-id',
    current_holder_id: 'step-one-primary',
    current_step: 1,
  };
  const pool = {
    query: async (sql) => {
      if (sql.includes('docutracker_permissions')) return { rows: [] };
      if (sql.includes('docutracker_document_history')) return { rows: [] };
      if (sql.includes('docutracker_signature_fields')) return { rows: [] };
      return { rows: [] };
    },
  };

  const filtered = await filterDocumentsViewableByUser(
    pool,
    { id: 'step-three-primary', role: 'employee' },
    [row]
  );

  assert.deepEqual(filtered, []);
});

test('filterDocumentsViewableByUser shows department reviewers submitted documents from their department only', async () => {
  const rows = [
    {
      id: 'doc-dept-submitted', document_type: 'memo', status: 'in_review',
      created_by: 'staff-1', current_holder_id: 'hr-reviewer', current_step: 2,
      originating_department_id: 'dept-accounting',
    },
    {
      id: 'doc-dept-draft', document_type: 'memo', status: 'draft',
      created_by: 'staff-1', current_holder_id: null, current_step: null,
      originating_department_id: 'dept-accounting',
    },
    {
      id: 'doc-other-dept', document_type: 'memo', status: 'in_review',
      created_by: 'staff-2', current_holder_id: 'hr-reviewer', current_step: 1,
      originating_department_id: 'dept-engineering',
    },
  ];
  const pool = {
    query: async (sql) => {
      if (sql.includes('FROM department_reviewer_backups b')) {
        return { rows: [{ id: 'dept-accounting', name: 'Accounting' }] };
      }
      return { rows: [] };
    },
  };

  const user = { id: 'accounting-backup', role: 'employee' };
  const filtered = await filterDocumentsViewableByUser(pool, user, rows, {
    includeDepartmentQueue: true,
  });

  assert.deepEqual(filtered.map((r) => r.id), ['doc-dept-submitted']);
  assert.notEqual(filtered[0].viewer_is_routing_assignee, true);
  assert.deepEqual(await filterDocumentsViewableByUser(pool, user, rows), []);
});

test('department queue viewers cannot act on a step they are not assigned to', async () => {
  const document = {
    id: 'doc-dept', document_type: 'memo', status: 'in_review',
    created_by: 'staff-1', current_holder_id: 'hr-reviewer', current_step: 2,
    originating_department_id: 'dept-accounting', workflow_version: 1,
  };
  const client = {
    query: async (sql) => {
      if (sql.includes('FROM department_reviewer_backups b')) {
        return { rowCount: 1, rows: [{ id: 'dept-accounting', name: 'Accounting' }] };
      }
      return { rowCount: 0, rows: [] };
    },
  };
  const user = { id: 'accounting-head', role: 'employee' };

  assert.equal(
    await canUserPerformDocumentAction(client, { user, document, action: 'view' }),
    true
  );
  assert.equal(
    await canUserPerformDocumentAction(client, { user, document, action: 'approve' }),
    false
  );
});

function signatureStepPool({ requiresSignature, signed }) {
  return createMockPool((sql) => {
    if (sql.includes('SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE')) {
      return {
        rowCount: 1,
        rows: [{
          id: 'doc-sign',
          document_type: 'memo',
          workflow_version: 1,
          current_step_occurrence_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',
          status: 'in_review',
          current_step: 1,
          created_by: 'creator-1',
          current_holder_id: 'head-1',
        }],
      };
    }
    if (sql.includes('a.allowed_actions')) {
      return {
        rowCount: 1,
        rows: [{ is_enabled: true, allowed_actions: ['approve', 'forward'], is_primary: true }],
      };
    }
    if (sql.includes('routing_config')) {
      return {
        rowCount: 1,
        rows: [{
          document_type: 'memo',
          version: 1,
          review_deadline_hours: 24,
          steps: [
            { step_order: 1, assignee_type: 'user', requires_signature: requiresSignature },
            { step_order: 2, assignee_type: 'user' },
          ],
        }],
      };
    }
    if (sql.includes('FROM docutracker_signature_enrollment_events')) {
      return { rowCount: signed ? 1 : 0, rows: signed ? [{ '?column?': 1 }] : [] };
    }
    return { rowCount: 0, rows: [] };
  });
}

test('signature-required step blocks approve and forward until the reviewer signs', async () => {
  for (const action of ['approve', 'forward']) {
    const { pool, calls } = signatureStepPool({ requiresSignature: true, signed: false });
    await assert.rejects(
      () => transitionDocument(pool, { id: 'head-1', role: 'employee' }, 'doc-sign', action, {}),
      (err) => {
        assert.equal(err.code, 'VALIDATION');
        assert.match(err.message, /This step requires your signature/);
        return true;
      }
    );
    assert.equal(calls.some((c) => c.sql.includes('UPDATE docutracker_documents')), false);
  }
});

test('the same reviewer must sign separate workflow steps and returned occurrences', async () => {
  const document = {
    id: '11111111-1111-4111-8111-111111111111', document_type: 'memo', workflow_version: 4,
    current_step: 1, current_step_occurrence_id: '22222222-2222-4222-8222-222222222222',
  };
  const userId = '33333333-3333-4333-8333-333333333333';
  const client = { query: async (sql, params) => {
    assert.match(sql, /FROM docutracker_signature_enrollment_events/);
    assert.match(sql, /f.signed_by = \$2/);
    assert.match(sql, /s.step_order = \$5/);
    assert.match(sql, /step_occurrence_id.*= \$6/);
    const fulfilled = params[1] === userId && params[4] === document.current_step &&
      params[5] === document.current_step_occurrence_id;
    return { rows: fulfilled ? [{ id: 'native-field' }] : [] };
  } };
  assert.equal(await hasUserSignedDocument(client, { document, userId }), true);
  assert.equal(await hasUserSignedDocument(client, { document: { ...document, current_step: 2 }, userId }), false);
  assert.equal(await hasUserSignedDocument(client, {
    document: { ...document, current_step_occurrence_id: '44444444-4444-4444-8444-444444444444' }, userId,
  }), false);
  assert.equal(await hasUserSignedDocument(client, { document: { ...document, current_step_occurrence_id: null }, userId }), false);
});

test('signature gate passes once signed and is skipped for steps that do not require it', async () => {
  for (const scenario of [
    { requiresSignature: true, signed: true },
    { requiresSignature: false, signed: false },
  ]) {
    const { pool, calls } = signatureStepPool(scenario);
    try {
      await transitionDocument(pool, { id: 'head-1', role: 'employee' }, 'doc-sign', 'approve', {});
    } catch (err) {
      assert.doesNotMatch(String(err.message), /requires your signature/);
    }
    const checkedSignature = calls.some(
      (c) => c.sql.includes('FROM docutracker_signature_enrollment_events')
    );
    assert.equal(checkedSignature, scenario.requiresSignature);
  }
});

function mayorMemoPool({
  documentType = 'memo',
  currentStep = 2,
  signed = true,
  holder = 'assignee-1',
} = {}) {
  return createMockPool((sql) => {
    if (sql.includes('SELECT * FROM docutracker_documents WHERE id = $1 FOR UPDATE')) {
      return {
        rowCount: 1,
        rows: [{
          id: 'doc-memo',
          current_step_occurrence_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',
          document_type: documentType,
          workflow_version: 1,
          status: 'in_review',
          current_step: currentStep,
          created_by: 'staff-1',
          current_holder_id: holder,
        }],
      };
    }
    if (sql.includes('a.allowed_actions')) {
      return {
        rowCount: 1,
        rows: [{
          is_enabled: true,
          allowed_actions: ['approve', 'forward', 'return', 'reject'],
          is_primary: true,
        }],
      };
    }
    if (sql.includes('routing_config')) {
      return {
        rowCount: 1,
        rows: [{
          document_type: documentType,
          version: 1,
          review_deadline_hours: 24,
          steps: [
            { step_order: 1, assignee_type: 'user' },
            { step_order: 2, assignee_type: 'user' },
          ],
        }],
      };
    }
    if (sql.includes("LOWER(COALESCE(u.role, '')) = 'mayor'")) {
      return { rowCount: 1, rows: [{ employee_id: 'mayor-1', name: 'Mayor' }] };
    }
    if (sql.includes('FROM docutracker_signature_enrollment_events')) {
      return { rowCount: signed ? 1 : 0, rows: signed ? [{ '?column?': 1 }] : [] };
    }
    return { rowCount: 0, rows: [] };
  });
}

function memoDocument(overrides = {}) {
  return {
    id: 'doc-memo',
    document_type: 'memo',
    workflow_version: 1,
    status: 'in_review',
    current_step: 2,
    created_by: 'staff-1',
    current_holder_id: 'assignee-1',
    ...overrides,
  };
}

test('only the active Mayor may give final approval on a Memo', async () => {
  const { pool } = mayorMemoPool();
  const client = await pool.connect();
  const staff = { id: 'staff-2', role: 'employee' };
  const mayor = { id: 'mayor-1', role: 'mayor' };
  const admin = { id: 'admin-1', role: 'admin' };

  for (const user of [staff, admin]) {
    assert.equal(
      await canUserPerformDocumentAction(client, { user, document: memoDocument(), action: 'approve' }),
      false
    );
  }
  assert.equal(
    await canUserPerformDocumentAction(client, { user: mayor, document: memoDocument(), action: 'approve' }),
    true
  );
  for (const action of ['return', 'reject']) {
    assert.equal(
      await canUserPerformDocumentAction(client, { user: staff, document: memoDocument(), action }),
      true
    );
  }
});

test('Mayor rule leaves earlier Memo steps and other document types alone', async () => {
  const { pool } = mayorMemoPool();
  const client = await pool.connect();
  const staff = { id: 'staff-2', role: 'employee' };
  assert.equal(
    await canUserPerformDocumentAction(client, {
      user: staff,
      document: memoDocument({ current_step: 1 }),
      action: 'approve',
    }),
    true
  );
  assert.equal(
    await canUserPerformDocumentAction(client, {
      user: staff,
      document: memoDocument({ document_type: 'purchaseRequest' }),
      action: 'approve',
    }),
    true
  );
});

test('issuing a Memo is refused for staff and requires the Mayor signature', async () => {
  const staffRun = mayorMemoPool();
  await assert.rejects(
    () => transitionDocument(staffRun.pool, { id: 'assignee-1', role: 'employee' }, 'doc-memo', 'approve', {}),
    (err) => {
      assert.equal(err.code, 'FORBIDDEN');
      assert.match(
        err.message,
        /Only the Mayor (or an authorized Officer-in-Charge )?can give final approval/
      );
      return true;
    }
  );
  assert.equal(staffRun.calls.some((c) => c.sql.includes('UPDATE docutracker_documents')), false);

  const unsignedRun = mayorMemoPool({ signed: false, holder: 'mayor-1' });
  await assert.rejects(
    () => transitionDocument(unsignedRun.pool, { id: 'mayor-1', role: 'mayor' }, 'doc-memo', 'approve', {}),
    (err) => {
      assert.equal(err.code, 'VALIDATION');
      assert.match(err.message, /Sign the Memo before giving final approval/);
      return true;
    }
  );
  assert.equal(unsignedRun.calls.some((c) => c.sql.includes('UPDATE docutracker_documents')), false);
});

test('return and reject never require a signature', async () => {
  const { pool, calls } = signatureStepPool({ requiresSignature: true, signed: false });
  try {
    await transitionDocument(pool, { id: 'head-1', role: 'employee' }, 'doc-sign', 'reject', {});
  } catch (err) {
    assert.doesNotMatch(String(err.message), /requires your signature/);
  }
  assert.equal(
    calls.some((c) => c.sql.includes('FROM docutracker_signature_fields') && c.sql.includes('signed_by')),
    false
  );
});

function lockedDocument(status, extra = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    document_type: 'memo',
    status,
    created_by: 'creator-1',
    current_holder_id: 'holder-1',
    current_step: 1,
    sent_time: '2026-10-01T00:00:00.000Z',
    title: 'Original title',
    ...extra,
  };
}

test('native content stays editable for the draft owner and locks after draft', async () => {
  const admin = { id: 'admin-1', role: 'admin' };
  const creator = { id: 'creator-1', role: 'employee' };
  const draft = {
    id: '22222222-2222-4222-8222-222222222222',
    document_type: 'memo',
    status: 'pending',
    created_by: 'creator-1',
    current_holder_id: null,
    current_step: null,
    sent_time: null,
  };
  const client = { query: async () => ({ rowCount: 0, rows: [] }) };

  assert.equal(
    await canUserPerformDocumentAction(client, { user: creator, document: draft, action: 'edit' }),
    true
  );
  assert.equal(
    await canUserPerformDocumentAction(client, { user: admin, document: draft, action: 'edit' }),
    true
  );

  const lockedStatuses = ['in_review', 'overdue', 'approved', 'returned', 'rejected', 'cancelled', 'escalated'];
  for (const status of lockedStatuses) {
    const document = lockedDocument(status);
    assert.equal(
      await canUserPerformDocumentAction(client, { user: admin, document, action: 'edit' }),
      false,
      status
    );
    assert.equal(
      await canUserPerformDocumentAction(client, { user: creator, document, action: 'edit' }),
      false,
      status
    );
  }

  const awaitingRelease = lockedDocument('approved', {
    release_required: true,
    released_at: null,
    current_holder_id: null,
  });
  const released = lockedDocument('approved', {
    release_required: true,
    released_at: '2026-10-19T17:43:05.729Z',
    current_holder_id: null,
  });
  assert.equal(
    await canUserPerformDocumentAction(client, { user: admin, document: awaitingRelease, action: 'edit' }),
    false
  );
  assert.equal(
    await canUserPerformDocumentAction(client, { user: admin, document: released, action: 'delete' }),
    false
  );

  const sourceOwned = lockedDocument('in_review', { source_module: 'rsp' });
  assert.equal(
    await canUserPerformDocumentAction(client, { user: admin, document: sourceOwned, action: 'edit' }),
    true
  );
});

test('permission explanation denies edit on locked native documents before the admin override', async () => {
  const client = { query: async () => ({ rowCount: 0, rows: [] }) };
  const inReview = await getEffectivePermissionExplanation(client, {
    user: { id: 'admin-1', role: 'admin' },
    action: 'edit',
    documentType: 'memo',
    document: lockedDocument('in_review'),
  });
  assert.equal(inReview.final_decision, false);
  assert.equal(inReview.reason, 'content_locked');

  const released = await getEffectivePermissionExplanation(client, {
    user: { id: 'admin-1', role: 'admin' },
    action: 'edit',
    documentType: 'memo',
    document: lockedDocument('approved', { released_at: '2026-10-19T17:43:05.729Z' }),
  });
  assert.equal(released.final_decision, false);
  assert.equal(released.reason, 'released_content_locked');

  const returned = await getEffectivePermissionExplanation(client, {
    user: { id: 'creator-1', role: 'employee' },
    action: 'edit',
    documentType: 'memo',
    document: lockedDocument('returned'),
  });
  assert.equal(returned.final_decision, false);
  assert.equal(returned.reason, 'content_locked');
});

test('updateDocumentMetadata lets a draft owner save and rejects a released edit without writing', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const creatorId = '33333333-3333-4333-8333-333333333333';

  async function run(document, user, title) {
    const statements = [];
    const client = {
      async query(sql) {
        statements.push(sql);
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes('FOR UPDATE')) return { rowCount: 1, rows: [document] };
        if (sql.includes('UPDATE docutracker_documents')) {
          return { rowCount: 1, rows: [{ ...document, title }] };
        }
        if (sql.includes('INSERT INTO docutracker_document_history')) {
          return { rowCount: 1, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      },
      release() {},
    };
    const pool = { connect: async () => client };
    return {
      statements,
      result: updateDocumentMetadata(pool, user, documentId, { title }),
    };
  }

  const draft = {
    id: documentId,
    document_type: 'memo',
    status: 'pending',
    created_by: creatorId,
    current_holder_id: null,
    current_step: null,
    sent_time: null,
    title: 'Draft title',
  };
  const saved = await run(draft, { id: creatorId, role: 'employee' }, 'Updated title');
  const savedRow = await saved.result;
  assert.equal(savedRow.title, 'Updated title');
  assert.equal(saved.statements.some((sql) => sql.includes('UPDATE docutracker_documents')), true);
  assert.equal(saved.statements.some((sql) => sql.includes('metadata_updated') || sql.includes('docutracker_document_history')), true);

  const released = lockedDocument('approved', {
    id: documentId,
    release_required: true,
    released_at: '2026-10-19T17:43:05.729Z',
    title: 'Released title',
  });
  const blocked = await run(released, { id: 'admin-1', role: 'admin' }, 'Tampered title');
  await assert.rejects(blocked.result, (err) => {
    assert.equal(err.code, 'FORBIDDEN');
    assert.match(err.message, /finalized and read-only/);
    return true;
  });
  assert.equal(blocked.statements.some((sql) => sql.includes('UPDATE docutracker_documents')), false);
  assert.equal(blocked.statements.some((sql) => sql.includes('docutracker_document_history')), false);
});

const SIGNATURE_REVIEWER = '11111111-1111-4111-8111-111111111111';
const SIGNATURE_OTHER = '22222222-2222-4222-8222-222222222222';
const SIGNATURE_FIELD = '33333333-3333-4333-8333-333333333333';
const SIGNATURE_NEXT = '44444444-4444-4444-8444-444444444444';
const VERIFIED_ASSET = '55555555-5555-4555-8555-555555555555';
const VERIFIED_ENROLLMENT = '66666666-6666-4666-8666-666666666666';
const SIGNATURE_PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.from('docutracker-signature'),
]).toString('base64');

function officialTransitionSignature(extra = {}) {
  return {
    field_id: SIGNATURE_FIELD,
    image_base64: SIGNATURE_PNG,
    mime_type: 'image/png',
    source_type: 'drawn',
    is_saved: false,
    ...extra,
  };
}

function freeTransitionSignature(extra = {}) {
  return {
    page_number: 1,
    position_x: 0.56,
    position_y: 0.73,
    width: 0.28,
    height: 0.08,
    label: 'Signature',
    image_base64: SIGNATURE_PNG,
    mime_type: 'image/png',
    source_type: 'drawn',
    ...extra,
  };
}

function createAtomicSignaturePool({
  requiresSignature = true,
  signed = false,
  fieldOwner = SIGNATURE_REVIEWER,
  pendingOfficial = false,
  revokeAssignment = false,
  failDocumentUpdate = false,
  reviewerSpotTaken = false,
  documentType = 'memo',
  enforce = false,
  verified = false,
  occupiedOfficial = false,
  status = 'in_review',
  finalMemo = false,
} = {}) {
  const events = [];
  let signatureInsert = null;
  let committed = {
    doc: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac',
      document_type: documentType,
      workflow_version: 1,
          current_step_occurrence_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',
      status,
      current_step: finalMemo ? 2 : 1,
      created_by: 'creator-1',
      current_holder_id: SIGNATURE_REVIEWER,
      title: 'Memo',
    },
    signed,
    fieldSigned: signed,
    signatureWrites: 0,
    requests: {},
    history: [],
  };
  let tail = Promise.resolve();
  function beginLock() {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const wait = tail;
    tail = wait.then(() => gate);
    return { wait, release };
  }

  function makeClient() {
    let draft = null;
    let releaseHeld = null;
    return {
      query: async (sql, params = []) => {
        if (sql === 'BEGIN') {
          events.push('BEGIN');
          return { rowCount: 0, rows: [] };
        }
        if (sql === 'COMMIT') {
          if (draft) committed = draft;
          draft = null;
          if (releaseHeld) releaseHeld();
          releaseHeld = null;
          events.push('COMMIT');
          return { rowCount: 0, rows: [] };
        }
        if (sql === 'ROLLBACK') {
          draft = null;
          if (releaseHeld) releaseHeld();
          releaseHeld = null;
          events.push('ROLLBACK');
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes('SELECT * FROM docutracker_documents WHERE id = $1') && sql.includes('FOR UPDATE')) {
          const slot = beginLock();
          releaseHeld = slot.release;
          await slot.wait;
          draft = structuredClone(committed);
          return { rowCount: 1, rows: [{ ...draft.doc }] };
        }
        const state = draft || committed;
        if (sql.includes('SELECT * FROM docutracker_documents WHERE id = $1')) {
          return { rowCount: 1, rows: [{ ...state.doc }] };
        }
        if (sql.includes('FROM docutracker_routing_records') && sql.includes('FOR UPDATE')) {
          return { rowCount: 1, rows: [{
            id: 'routing-1', assignee_id: state.doc.current_holder_id,
            status: state.doc.status, occurrence_id: state.doc.current_step_occurrence_id,
          }] };
        }
        if (sql.includes('FROM docutracker_transition_requests') && sql.trim().startsWith('SELECT')) {
          const saved = state.requests[`${params[1]}:${params[2]}`];
          return saved
            ? { rowCount: 1, rows: [saved] }
            : { rowCount: 0, rows: [] };
        }
        if (sql.includes('INSERT INTO docutracker_transition_requests')) {
          state.requests[`${params[1]}:${params[2]}`] = {
            actor_id: params[3],
            response_payload: JSON.parse(params[4]),
          };
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes('a.allowed_actions')) {
          if (revokeAssignment || Number(params[2]) !== (finalMemo ? 2 : 1)) {
            return { rowCount: 0, rows: [] };
          }
          return {
            rowCount: 1,
            rows: [{
              user_id: finalMemo ? SIGNATURE_REVIEWER : undefined,
              is_enabled: true,
              allowed_actions: ['approve', 'forward', 'reject', 'return'],
              is_primary: true,
            }],
          };
        }
        if (finalMemo && sql.includes("LOWER(COALESCE(u.role, '')) = 'mayor'")) {
          return { rowCount: 1, rows: [{ employee_id: SIGNATURE_REVIEWER, name: 'Acting test reviewer' }] };
        }
        if (sql.includes('to_regclass') && sql.includes('docutracker_signature_enrollments')) {
          return { rows: [{ ready: true }], rowCount: 1 };
        }
        if (sql.includes('FROM docutracker_signature_enrollment_settings')) {
          return { rows: [{ enforcement_mode: enforce ? 'enforce' : 'warn' }], rowCount: 1 };
        }
        if (sql.includes('SELECT e.id') && sql.includes('FROM docutracker_signature_enrollments e')) {
          return { rows: verified ? [{ status: 'active', asset_id: VERIFIED_ASSET, id: VERIFIED_ENROLLMENT, version_no: 2 }] : [] };
        }
        if (sql.includes('SELECT a.id, a.mime_type, a.image_bytes')) {
          assert.equal(params[0], VERIFIED_ASSET);
          assert.equal(params[1], SIGNATURE_REVIEWER);
          const { encryptSignature } = require('../src/services/signatureSecurity');
          const image = encryptSignature(Buffer.from(SIGNATURE_PNG, 'base64'), {
            assetId: VERIFIED_ASSET, ownerId: SIGNATURE_REVIEWER, mimeType: 'image/png',
          });
          return { rows: [{ id: VERIFIED_ASSET, image_bytes: image, mime_type: 'image/png' }], rowCount: 1 };
        }
        if (sql.includes('FROM docutracker_workflow_steps') && !sql.includes('JOIN')) {
          return { rows: [{ id: SIGNATURE_FIELD, enabled: true }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO docutracker_signature_enrollment_events')) {
          const record = JSON.parse(params[6]).fulfillment;
          state.signed = Boolean(record?.step_occurrence_id === state.doc.current_step_occurrence_id);
          state.fulfillment = record;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('docutracker_routing_config_versions')) {
          return {
            rowCount: 1,
            rows: [{
              document_type: 'memo',
              version: 1,
              review_deadline_hours: 24,
              steps: [
                {
                  step_order: 1,
                  assignee_type: 'user',
                  requires_signature: requiresSignature,
                },
                { step_order: 2, assignee_type: 'user', requires_signature: finalMemo },
              ],
            }],
          };
        }
        if (
          sql.includes('FROM docutracker_signature_enrollment_events')
        ) {
          return state.signed
            ? { rowCount: 1, rows: [{ '?column?': 1 }] }
            : { rowCount: 0, rows: [] };
        }
        if (
          sql.includes('label = ANY($3::text[])')
        ) {
          return occupiedOfficial ? { rowCount: 1, rows: [{
            id: SIGNATURE_FIELD, document_id: state.doc.id, assigned_signer_id: SIGNATURE_REVIEWER,
            label: finalMemo ? 'Approved by' : 'Requested by', signed_at: '2026-01-01T00:00:00Z',
            locked_at: '2026-01-01T00:00:00Z', signature_asset_id: VERIFIED_ASSET,
          }] } : { rowCount: 0, rows: [] };
        }
        if (
          sql.includes('SELECT * FROM docutracker_signature_fields') &&
          sql.includes('FOR UPDATE')
        ) {
          if (String(params[0]) !== SIGNATURE_FIELD) return { rowCount: 0, rows: [] };
          return {
            rowCount: 1,
            rows: [{
              id: SIGNATURE_FIELD,
              document_id: state.doc.id,
              assigned_signer_id: fieldOwner,
              label: 'Noted by',
              signed_at: state.fieldSigned ? '2026-01-01T00:00:00.000Z' : null,
              signature_asset_id: state.fieldSigned ? 'asset-existing' : null,
              locked_at: state.fieldSigned ? '2026-01-01T00:00:00.000Z' : null,
              signed_by: state.fieldSigned ? fieldOwner : null,
            }],
          };
        }
        if (
          sql.includes('FROM docutracker_signature_fields') &&
          sql.includes('signed_at IS NULL')
        ) {
          return pendingOfficial
            ? { rowCount: 1, rows: [{ id: SIGNATURE_FIELD }] }
            : { rowCount: 0, rows: [] };
        }
        if (
          sql.includes('FROM docutracker_signature_fields') &&
          sql.includes('assigned_signer_id')
        ) {
          return state.signed
            ? { rowCount: 1, rows: [{ '?column?': 1 }] }
            : { rowCount: 0, rows: [] };
        }
        if (sql.includes('FROM users signer') || sql.includes('signer.full_name')) {
          return {
            rowCount: 1,
            rows: [{
              full_name: 'Reviewer',
              signer_position: 'Department Head',
              signer_role: 'employee',
            }],
          };
        }
        if (sql.includes('INSERT INTO docutracker_signature_assets')) {
          return {
            rowCount: 1,
            rows: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
          };
        }
        if (
          sql.includes('SELECT position_x, position_y, width, height') &&
          sql.includes('docutracker_signature_fields')
        ) {
          return reviewerSpotTaken
            ? {
                rowCount: 1,
                rows: [{
                  position_x: 0.56,
                  position_y: 0.802,
                  width: 0.28,
                  height: 0.044,
                }],
              }
            : { rowCount: 0, rows: [] };
        }
        if (sql.includes('INSERT INTO docutracker_signature_fields')) {
          events.push('signature-insert');
          signatureInsert = params;
          return {
            rowCount: 1,
            rows: [{
              id: params[0],
              label: params[8],
              assigned_signer_id: params[7],
              signed_at: null,
              signature_asset_id: null,
              locked_at: null,
            }],
          };
        }
        if (sql.includes('UPDATE docutracker_signature_fields')) {
          events.push('signature-update');
          state.fieldSigned = true;
          state.signatureWrites += 1;
          return { rowCount: 1, rows: [{ id: params[3], signed_at: '2026-01-02T00:00:00Z',
            signed_by: params[1], signature_asset_id: params[0] }] };
        }
        if (
          sql.includes('INSERT INTO docutracker_document_history') &&
          sql.includes('actor_name')
        ) {
          events.push('signature-history');
          state.history.push({ action: 'signed', remarks: params[3] });
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes('a.user_id::text AS user_id')) {
          return { rowCount: 1, rows: [{ user_id: SIGNATURE_NEXT }] };
        }
        if (sql.includes('UPDATE docutracker_documents') && sql.includes('SET status')) {
          if (failDocumentUpdate) {
            const error = new Error('workflow update failed');
            error.code = '23514';
            throw error;
          }
          events.push('document-update');
          state.doc = {
            ...state.doc,
            status: params[0],
            current_step: params[1],
            current_holder_id: params[2],
          };
          return { rowCount: 1, rows: [{ ...state.doc }] };
        }
        if (sql.includes('INSERT INTO docutracker_routing_records')) {
          return { rowCount: 1, rows: [{ id: 'routing-1' }] };
        }
        if (sql.includes('INSERT INTO docutracker_document_history')) {
          events.push('workflow-history');
          state.history.push({ action: params[1], remarks: params[7] });
          return { rowCount: 1, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      },
      release: () => {},
    };
  }

  return {
    events,
    pool: { connect: async () => makeClient(), query: (...args) => makeClient().query(...args) },
    snapshot() {
      return committed;
    },
    signatureInsert() {
      return signatureInsert;
    },
  };
}

const signatureReviewer = { id: SIGNATURE_REVIEWER, role: 'employee' };

test('sign and approve saves the official signature and moves the step together', async () => {
  const harness = createAtomicSignaturePool();
  const result = await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'approve',
    { idempotency_key: 'approve-1', signature: officialTransitionSignature() }
  );
  const saved = harness.snapshot();
  assert.equal(result.status, 'in_review');
  assert.equal(result.current_step, 2);
  assert.equal(saved.signatureWrites, 1);
  assert.equal(saved.history.some((row) => String(row.remarks).startsWith('Signed field:')), true);
  assert.equal(saved.history.some((row) => row.action === 'approved'), true);
  assert.equal(harness.events.includes('COMMIT'), true);
  assert.ok(harness.events.indexOf('signature-update') < harness.events.indexOf('COMMIT'));
  assert.ok(harness.events.indexOf('workflow-history') < harness.events.indexOf('COMMIT'));
});

test('sign and forward saves a free signature and moves the step together', async () => {
  const harness = createAtomicSignaturePool();
  const result = await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'forward',
    { idempotency_key: 'forward-1', signature: freeTransitionSignature() }
  );
  const saved = harness.snapshot();
  assert.equal(result.current_step, 2);
  assert.equal(saved.signatureWrites, 1);
  assert.equal(harness.events.includes('signature-insert'), true);
  assert.equal(harness.signatureInsert()[3], 0.56);
  assert.equal(harness.signatureInsert()[4], 0.802);
  assert.equal(harness.signatureInsert()[5], 0.28);
  assert.equal(harness.signatureInsert()[6], 0.044);
  assert.equal(saved.history.some((row) => row.action === 'forwarded'), true);
  assert.equal(saved.history.some((row) => String(row.remarks).includes('Signature')), true);
});

test('strict Sign & Approve and Sign & Forward require and record the current verified specimen', async () => {
  for (const action of ['approve', 'forward']) {
    const signature = action === 'approve'
      ? officialTransitionSignature({ image_base64: undefined })
      : freeTransitionSignature({ image_base64: undefined });
    const unenrolled = createAtomicSignaturePool({ enforce: true });
    await assert.rejects(transitionDocument(unenrolled.pool, signatureReviewer,
      'doc-sign', action, { signature }), /verify your personal signature/);
    assert.equal(unenrolled.snapshot().signatureWrites, 0);
    assert.equal(unenrolled.snapshot().doc.current_step, 1);

    const enrolled = createAtomicSignaturePool({ enforce: true, verified: true });
    await transitionDocument(enrolled.pool, signatureReviewer, 'doc-sign', action, { signature });
    const saved = enrolled.snapshot();
    assert.equal(saved.signatureWrites, 1);
    assert.equal(saved.doc.current_step, 2);
    assert.equal(saved.fulfillment.enrollment_id, VERIFIED_ENROLLMENT);
    assert.equal(saved.fulfillment.asset.id, VERIFIED_ASSET);
    assert.equal(saved.fulfillment.action, `sign_and_${action}`);
  }
});

test('occupied Purchase Request slots append a linked signature for either workflow action', async () => {
  for (const action of ['approve', 'forward']) {
    const args = { documentType: 'purchaseRequest', occupiedOfficial: true, verified: true };
    const harness = createAtomicSignaturePool(args);
    const signature = { supplemental_original_field_id: SIGNATURE_FIELD };
    await transitionDocument(harness.pool, signatureReviewer, 'doc-sign', action, { signature });
    const saved = harness.snapshot();
    assert.equal(saved.signatureWrites, 1);
    assert.equal(saved.fulfillment.supplemental.original_field_id, SIGNATURE_FIELD);
    assert.equal(saved.fulfillment.supplemental.responsibility, 'Requested by');
    assert.equal(saved.fulfillment.action, `supplemental_sign_and_${action}`);
    assert.equal(saved.fulfillment.receipt_key.length, 64);
    assert.notEqual(harness.signatureInsert()[0], SIGNATURE_FIELD);

    const rollback = createAtomicSignaturePool({ ...args, failDocumentUpdate: true });
    await assert.rejects(transitionDocument(rollback.pool, signatureReviewer, 'doc-sign', action, { signature }));
    assert.equal(rollback.snapshot().signatureWrites, 0);
    assert.equal(rollback.snapshot().fulfillment, undefined);

    const wrongSlot = createAtomicSignaturePool(args);
    await assert.rejects(transitionDocument(wrongSlot.pool, signatureReviewer, 'doc-sign', action, {
      signature: { supplemental_original_field_id: SIGNATURE_OTHER },
    }), /unfulfilled supplemental signing obligation/);
    assert.equal(wrongSlot.events.includes('signature-insert'), false);

    const inactive = createAtomicSignaturePool({ ...args, verified: false });
    await assert.rejects(transitionDocument(inactive.pool, signatureReviewer, 'doc-sign', action, { signature }), /verify your personal signature/);
    assert.equal(inactive.events.includes('signature-insert'), false);
  }
});

test('standalone supplemental signing records current fulfillment without transitioning', async () => {
  const builder = require('../src/services/docutrackerDocumentBuilderService');
  const options = { documentType: 'purchaseRequest', occupiedOfficial: true, verified: true, status: 'returned' };
  const documentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
  const signature = { supplemental_original_field_id: SIGNATURE_FIELD };
  const harness = createAtomicSignaturePool(options);
  await builder.addOwnSignatureField(harness.pool, signatureReviewer, documentId, signature);
  const saved = harness.snapshot();
  assert.equal(saved.doc.status, 'returned');
  assert.equal(saved.signatureWrites, 1);
  assert.equal(saved.fulfillment.action, 'supplemental_sign');
  assert.equal(saved.fulfillment.supplemental.original_field_id, SIGNATURE_FIELD);
  await assert.rejects(builder.addOwnSignatureField(harness.pool, signatureReviewer, documentId, signature), /unfulfilled/);
  assert.equal(harness.snapshot().signatureWrites, 1);

  for (const variant of [{ occupiedOfficial: false }, { requiresSignature: false }, { status: 'approved' }]) {
    const denied = createAtomicSignaturePool({ ...options, ...variant });
    await assert.rejects(builder.addOwnSignatureField(denied.pool, signatureReviewer, documentId, signature));
    assert.equal(denied.events.includes('signature-insert'), false);
  }
});

test('a returned Memorandum preserves the occupied Approved by slot', async () => {
  const harness = createAtomicSignaturePool({ finalMemo: true, occupiedOfficial: true, verified: true, status: 'returned' });
  await transitionDocument(harness.pool, { ...signatureReviewer, role: 'mayor' }, 'doc-sign', 'approve', {
    signature: { supplemental_original_field_id: SIGNATURE_FIELD },
  });
  assert.equal(harness.snapshot().fulfillment.supplemental.responsibility, 'Approved by');
  assert.equal(harness.snapshot().fulfillment.supplemental.original_field_id, SIGNATURE_FIELD);
  assert.notEqual(harness.signatureInsert()[0], SIGNATURE_FIELD);
});

test('a second reviewer signature is refused when the Memorandum band is taken', async () => {
  const harness = createAtomicSignaturePool({ reviewerSpotTaken: true });
  await assert.rejects(
    () => transitionDocument(
      harness.pool,
      signatureReviewer,
      'doc-sign',
      'forward',
      { idempotency_key: 'forward-crowded', signature: freeTransitionSignature() }
    ),
    (err) => {
      assert.equal(err.code, 'VALIDATION');
      assert.match(err.message, /no open space/);
      return true;
    }
  );
  assert.equal(harness.events.includes('signature-insert'), false);
  assert.equal(harness.snapshot().signatureWrites, 0);
  assert.equal(harness.snapshot().doc.current_step, 1);
  assert.equal(harness.events.includes('ROLLBACK'), true);
});

test('a workflow failure after signature preparation rolls the signature back', async () => {
  const harness = createAtomicSignaturePool({ failDocumentUpdate: true });
  await assert.rejects(
    () => transitionDocument(
      harness.pool,
      signatureReviewer,
      'doc-sign',
      'approve',
      { idempotency_key: 'approve-fail', signature: officialTransitionSignature() }
    ),
    (err) => {
      assert.equal(err.code, 'DB_FAILURE');
      return true;
    }
  );
  assert.equal(harness.snapshot().signatureWrites, 0);
  assert.equal(harness.snapshot().doc.current_step, 1);
  assert.equal(harness.events.includes('signature-update'), true);
  assert.equal(harness.events.includes('signature-history'), true);
  assert.equal(harness.events.includes('COMMIT'), false);
  assert.equal(harness.events.includes('ROLLBACK'), true);
  assert.ok(harness.events.indexOf('signature-update') < harness.events.indexOf('ROLLBACK'));
});

test('signature validation failure does not move the document', async () => {
  const harness = createAtomicSignaturePool({ fieldOwner: SIGNATURE_OTHER });
  await assert.rejects(
    () => transitionDocument(
      harness.pool,
      signatureReviewer,
      'doc-sign',
      'approve',
      { idempotency_key: 'approve-other', signature: officialTransitionSignature() }
    ),
    (err) => {
      assert.equal(err.code, 'FORBIDDEN');
      assert.match(err.message, /assigned signer/);
      return true;
    }
  );
  assert.equal(harness.snapshot().signatureWrites, 0);
  assert.equal(harness.snapshot().doc.current_step, 1);
  assert.equal(harness.events.includes('signature-update'), false);
  assert.equal(harness.events.includes('COMMIT'), false);
});

test('approve ink is written onto the assigned Memorandum line', async () => {
  const harness = createAtomicSignaturePool({ pendingOfficial: true });
  const result = await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'forward',
    { idempotency_key: 'forward-official', signature: freeTransitionSignature() }
  );
  assert.equal(result.current_step, 2);
  assert.equal(harness.events.includes('signature-insert'), false);
  assert.equal(harness.events.includes('signature-update'), true);
  assert.equal(harness.snapshot().signatureWrites, 1);
});

test('a Memorandum uses the reviewer band when the client coordinate is invalid', async () => {
  const harness = createAtomicSignaturePool();
  const result = await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'forward',
    {
      idempotency_key: 'forward-bad-coordinate',
      signature: freeTransitionSignature({ position_x: 4 }),
    }
  );
  assert.equal(result.current_step, 2);
  assert.equal(harness.signatureInsert()[3], 0.56);
  assert.equal(harness.signatureInsert()[4], 0.802);
  assert.equal(harness.signatureInsert()[5], 0.28);
  assert.equal(harness.signatureInsert()[6], 0.044);
});

test('invalid free-signature placement does not write a signature', async () => {
  const harness = createAtomicSignaturePool({ documentType: 'letter' });
  await assert.rejects(
    () => transitionDocument(
      harness.pool,
      signatureReviewer,
      'doc-sign',
      'approve',
      {
        idempotency_key: 'approve-placement',
        signature: freeTransitionSignature({ position_x: 4 }),
      }
    ),
    (err) => {
      assert.equal(err.code, 'VALIDATION');
      return true;
    }
  );
  assert.equal(harness.snapshot().signatureWrites, 0);
  assert.equal(harness.events.includes('COMMIT'), false);
});

test('a previously signed reviewer moves forward without a second signature', async () => {
  const harness = createAtomicSignaturePool({ signed: true });
  const result = await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'approve',
    { idempotency_key: 'approve-signed', signature: officialTransitionSignature() }
  );
  assert.equal(result.current_step, 2);
  assert.equal(harness.snapshot().signatureWrites, 0);
  assert.equal(harness.events.includes('signature-update'), false);
  assert.equal(harness.events.includes('signature-insert'), false);
});

test('an expired workflow assignment does not save a signature', async () => {
  const harness = createAtomicSignaturePool({ revokeAssignment: true });
  await assert.rejects(
    () => transitionDocument(
      harness.pool,
      signatureReviewer,
      'doc-sign',
      'approve',
      { idempotency_key: 'approve-revoked', signature: officialTransitionSignature() }
    ),
    (err) => {
      assert.equal(err.code, 'FORBIDDEN');
      return true;
    }
  );
  assert.equal(harness.snapshot().signatureWrites, 0);
  assert.equal(harness.events.includes('signature-update'), false);
});

test('the same idempotency key signs once and replays the stored result', async () => {
  const harness = createAtomicSignaturePool();
  const payload = {
    idempotency_key: 'approve-retry',
    signature: officialTransitionSignature(),
  };
  const first = await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'approve',
    payload
  );
  const second = await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'approve',
    payload
  );
  assert.equal(second.id, first.id);
  assert.equal(second.status, first.status);
  assert.equal(second.current_step, first.current_step);
  assert.equal(second.current_holder_id, first.current_holder_id);
  assert.equal(harness.snapshot().signatureWrites, 1);
  assert.equal(harness.events.filter((event) => event === 'signature-update').length, 1);
});

test('a later key cannot sign again or move a step that already changed', async () => {
  const harness = createAtomicSignaturePool();
  await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'approve',
    { idempotency_key: 'approve-first', signature: officialTransitionSignature() }
  );
  await assert.rejects(
    () => transitionDocument(
      harness.pool,
      signatureReviewer,
      'doc-sign',
      'forward',
      { idempotency_key: 'forward-second', signature: freeTransitionSignature() }
    ),
    (err) => {
      assert.equal(err.code, 'FORBIDDEN');
      return true;
    }
  );
  assert.equal(harness.snapshot().signatureWrites, 1);
  assert.equal(harness.snapshot().doc.current_step, 2);
});

test('concurrent requests with one key sign once', async () => {
  const harness = createAtomicSignaturePool();
  const payload = {
    idempotency_key: 'approve-race',
    signature: officialTransitionSignature(),
  };
  const [first, second] = await Promise.all([
    transitionDocument(harness.pool, signatureReviewer, 'doc-sign', 'approve', payload),
    transitionDocument(harness.pool, signatureReviewer, 'doc-sign', 'approve', payload),
  ]);
  assert.equal(first.id, second.id);
  assert.equal(first.status, second.status);
  assert.equal(first.current_step, second.current_step);
  assert.equal(harness.snapshot().signatureWrites, 1);
});

test('concurrent approve and forward cannot both sign or both move the step', async () => {
  const harness = createAtomicSignaturePool();
  const results = await Promise.allSettled([
    transitionDocument(harness.pool, signatureReviewer, 'doc-sign', 'approve', {
      idempotency_key: 'race-approve',
      signature: officialTransitionSignature(),
    }),
    transitionDocument(harness.pool, signatureReviewer, 'doc-sign', 'forward', {
      idempotency_key: 'race-forward',
      signature: officialTransitionSignature(),
    }),
  ]);
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'FORBIDDEN');
  assert.equal(harness.snapshot().signatureWrites, 1);
  assert.equal(harness.snapshot().doc.current_step, 2);
});

test('return and reject ignore a signature payload', async () => {
  const harness = createAtomicSignaturePool();
  const result = await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'reject',
    { idempotency_key: 'reject-1', signature: officialTransitionSignature() }
  );
  assert.equal(result.status, 'rejected');
  assert.equal(harness.snapshot().signatureWrites, 0);
  assert.equal(harness.events.includes('signature-update'), false);
  assert.equal(harness.snapshot().history.some((row) => row.action === 'rejected'), true);
});

test('a step that does not require a signature ignores a signature payload', async () => {
  const harness = createAtomicSignaturePool({ requiresSignature: false });
  const result = await transitionDocument(
    harness.pool,
    signatureReviewer,
    'doc-sign',
    'approve',
    { idempotency_key: 'approve-plain', signature: officialTransitionSignature() }
  );
  assert.equal(result.current_step, 2);
  assert.equal(harness.snapshot().signatureWrites, 0);
  assert.equal(harness.events.includes('signature-update'), false);
});
