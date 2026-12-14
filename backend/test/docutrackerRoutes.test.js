const test = require('node:test');
const assert = require('node:assert/strict');

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    set() { return this; },
    setHeader() { return this; },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.payload = body;
      return this;
    },
  };
}

function withMockedModule(modulePath, exportsValue) {
  const resolved = require.resolve(modulePath);
  const previous = require.cache[resolved];
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsValue,
  };
  return () => {
    if (previous) {
      require.cache[resolved] = previous;
    } else {
      delete require.cache[resolved];
    }
  };
}

function getRouteHandler(router, method, path) {
  const layer = router.stack.find(
    (entry) => entry?.route?.path === path && entry.route.methods?.[method]
  );
  assert.ok(layer, `Route ${method.toUpperCase()} ${path} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function workflowServiceMock(overrides = {}) {
  return {
    DOC_ACTIONS: new Set(['view', 'approve', 'submit']),
    hasPermission: async () => null,
    canUserPerformTypeAction: async () => false,
    canUserPerformDocumentAction: async () => true,
    createDocumentViewBatch: (db, user) => async (rows) => new Map(await Promise.all(
      rows.filter(Boolean).map(async (document) => [
        document.id, await (overrides.canUserPerformDocumentAction || (() => true))(db, { user, document, action: 'view' }),
      ]),
    )),
    canEditClassification: async () => false,
    listDocuments: async () => [],
    getDocumentBundle: async () => null,
    createDocument: async () => ({}),
    transitionDocument: async () => ({}),
    updateDocumentMetadata: async () => ({}),
    recoverDocumentAssignment: async () => ({}),
    listRecoveryCandidates: async () => ({ candidates: [] }),
    addDocumentRemark: async () => true,
    getEffectivePermissionExplanation: async () => ({}),
    describeViewerReleaseAccess: async () => ({
      viewer_release_access: false,
      viewer_can_release: false,
    }),
    typeRequiresRelease: async () => false,
    ...overrides,
  };
}

test('PATCH signed signature position is rejected without reading or updating a document', () => {
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'patch', '/documents/:id/signature-fields/:fieldId/position');
  const response = createMockResponse();
  handler({}, response);
  assert.equal(response.statusCode, 409);
  assert.match(response.payload.error, /Signed signature fields cannot be moved/);
});

test('protected audit state cannot be searched and denied history never reaches its count query', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const document = { id, confidentiality_level: 'restricted', document_type: 'memo' };
  const audit = {
    id: 'audit-entry', entity_type: 'document', entity_id: id, access_document: document,
    document_type: 'memo', event_type: 'document_classification_changed',
    reason: 'Sensitive case name', before_state: { confidentiality_level: 'confidential' },
    after_state: { confidentiality_level: 'restricted' },
  };
  const restoreWorkflow = withMockedModule('../src/services/docutrackerWorkflowService',
    workflowServiceMock({ canUserPerformDocumentAction: async () => false }));
  const restoreDb = withMockedModule('../src/config/db', { pool: { async query(sql) {
    if (sql.includes('FROM docutracker_governance_audit a')) return { rows: [audit], rowCount: 1 };
    if (sql.includes('FROM docutracker_documents WHERE id')) return { rows: [document], rowCount: 1 };
    assert.fail(`A denied request must not query history or count hidden results: ${sql}`);
  } } });
  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  try {
    const router = require(routePath);
    const admin = { id: '33333333-3333-4333-8333-333333333333', role: 'admin' };
    const governance = getRouteHandler(router, 'get', '/governance-audit');
    const all = createMockResponse();
    await governance({ query: {}, user: admin }, all);
    assert.equal(all.statusCode, 200);
    assert.equal(all.payload[0].entity_id, null);
    assert.equal(all.payload[0].after_state, null);
    assert.doesNotMatch(JSON.stringify(all.payload), /Sensitive case name|access_document/);
    const search = createMockResponse();
    await governance({ query: { q: 'Sensitive case name' }, user: admin }, search);
    assert.deepEqual(search.payload, []);
    const history = createMockResponse();
    await getRouteHandler(router, 'get', '/documents/:id/history')(
      { params: { id }, query: { limit: '10' }, user: admin }, history,
    );
    assert.equal(history.statusCode, 403);
  } finally {
    delete require.cache[routePath];
    restoreDb();
    restoreWorkflow();
  }
});

test('GET /permission-explain returns explanation payload', async () => {
  const workflowService = {
    DOC_ACTIONS: new Set(['view', 'approve', 'submit']),
    hasPermission: async () => null,
    canUserPerformTypeAction: async () => false,
    canUserPerformDocumentAction: async () => true,
    listDocuments: async () => [],
    getDocumentBundle: async () => null,
    createDocument: async () => ({}),
    transitionDocument: async () => ({}),
    updateDocumentMetadata: async () => ({}),
    addDocumentRemark: async () => true,
    getEffectivePermissionExplanation: async () => ({
      scope: 'type',
      action: 'view',
      document_type: 'memo',
      explicit_matches: [],
      explicit_decision: null,
      fallback_decision: false,
      final_decision: false,
      reason: 'fallback_rule',
    }),
  };
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowService
  );
  const restoreDb = withMockedModule('../src/config/db', {
    pool: { query: async () => ({ rowCount: 0, rows: [] }) },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });

  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'get', '/permission-explain');

  const req = {
    query: { document_type: 'memo', action: 'view' },
    user: { id: 'user-1', role: 'employee' },
    headers: {},
  };
  const res = createMockResponse();
  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload?.scope, 'type');
  assert.equal(res.payload?.final_decision, false);

  restoreWorkflow();
  restoreDb();
  restoreAuth();
  restoreRbac();
  delete require.cache[routePath];
});

test('GET /governance-audit preserves entries for deleted actors', async () => {
  const queries = [];
  const auditRow = {
    id: 'audit-1',
    actor_id: '33333333-3333-4333-8333-333333333333',
    actor_name: null,
    event_type: 'workflow_published',
    entity_type: 'workflow_version',
    document_type: 'memo',
  };
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock()
  );
  const restoreDb = withMockedModule('../src/config/db', {
    pool: {
      query: async (sql, params) => {
        queries.push({ sql, params });
        if (params.at(-1) === 0) {
          return {
            rowCount: 50,
            rows: Array.from({ length: 50 }, (_, index) => ({ ...auditRow, id: `preceding-${index}` })),
          };
        }
        return { rowCount: 1, rows: [auditRow] };
      },
    },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });

  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'get', '/governance-audit');
  const req = {
    query: {
      document_type: 'memo',
      event_type: 'workflow_published, step_assignees_updated',
      actor_id: '33333333-3333-4333-8333-333333333333',
      limit: '25',
      offset: '50',
    },
    user: { id: 'admin-1', role: 'admin' },
  };
  const res = createMockResponse();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.payload, [
    {
      ...auditRow,
      before_state: undefined,
      resolved_names: {},
      resolved_departments: {},
    },
  ]);
  assert.equal(queries.length, 2);
  assert.match(queries[0].sql, /LEFT JOIN users u ON u\.id = a\.actor_id/);
  assert.match(queries[0].sql, /LEFT JOIN users t ON t\.id = a\.target_user_id/);
  assert.match(queries[0].sql, /a\.event_type = ANY\(\$2::text\[\]\)/);
  assert.deepEqual(queries[1].params, [
    'memo',
    ['workflow_published', 'step_assignees_updated'],
    '33333333-3333-4333-8333-333333333333',
    50,
    50,
  ]);

  restoreWorkflow();
  restoreDb();
  restoreAuth();
  restoreRbac();
  delete require.cache[routePath];
});

test('GET /governance-audit filters permission history by target employee or role', async () => {
  const queries = [];
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock()
  );
  const restoreDb = withMockedModule('../src/config/db', {
    pool: {
      query: async (sql, params) => {
        queries.push({ sql, params });
        return { rowCount: 0, rows: [] };
      },
    },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });

  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'get', '/governance-audit');
  const userId = '22222222-2222-4222-8222-222222222222';

  const res = createMockResponse();
  await handler({ query: { target_user_id: userId, target_role_id: ' Employee ' } }, res);
  assert.equal(res.statusCode, 200);
  assert.match(queries[0].sql, /a\.target_user_id = \$1::uuid AND a\.target_role_id = \$2/);
  assert.deepEqual(queries[0].params.slice(0, 2), [userId, 'employee']);

  const invalid = createMockResponse();
  await handler({ query: { target_user_id: 'not-a-uuid' } }, invalid);
  assert.equal(invalid.statusCode, 400);
  assert.equal(queries.length, 1);

  const invalidActor = createMockResponse();
  await handler({ query: { actor_id: 'not-a-uuid' } }, invalidActor);
  assert.equal(invalidActor.statusCode, 400);
  assert.equal(queries.length, 1);

  restoreWorkflow();
  restoreDb();
  restoreAuth();
  restoreRbac();
  delete require.cache[routePath];
});

test('GET /documents/:id returns the current holder name for detail summaries', async () => {
  const documentId = '11111111-1111-4111-8111-111111111111';
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock()
  );
  const queries = [];
  const restoreDb = withMockedModule('../src/config/db', {
    pool: {
      query: async (sql) => {
        queries.push(sql);
        if (sql.includes('LEFT JOIN users holder ON holder.id = d.current_holder_id')) {
          return {
            rowCount: 1,
            rows: [
              {
                id: documentId,
                document_type: 'memo',
                title: 'Holder detail test',
                created_by: 'creator-1',
                creator_name: 'Creator User',
                current_holder_id: 'holder-1',
                assignee_name: 'Primary Reviewer',
                current_step: 1,
                status: 'in_review',
              },
            ],
          };
        }
        if (sql.includes('FROM docutracker_routing_records rr')) {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes('FROM docutracker_document_history h')) {
          return { rowCount: 0, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      },
    },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });

  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'get', '/documents/:id');
  const req = {
    params: { id: documentId },
    user: { id: 'admin-1', role: 'admin' },
  };
  const res = createMockResponse();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload?.document?.assignee_name, 'Primary Reviewer');
  assert.equal(
    queries.some((sql) => sql.includes('LEFT JOIN users holder ON holder.id = d.current_holder_id')),
    true
  );

  restoreWorkflow();
  restoreDb();
  restoreAuth();
  restoreRbac();
  delete require.cache[routePath];
});

test('GET /documents keeps RSP/L&D source metadata for Flutter', async () => {
  const sourceRow = {
    id: 'source:ld:11111111-1111-4111-8111-111111111111',
    document_type: 'ld',
    title: 'Day 1 report',
    status: 'pending',
    source_module: 'ld',
    source_table: 'training_daily_reports',
    source_record_id: '11111111-1111-4111-8111-111111111111',
    source_status: 'submitted',
    source_action: 'review_report_in_ld',
    source_action_label: 'Review training report in L&D',
    source_only: true,
    viewer_participated_in_source: false,
  };
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock({ listDocuments: async () => ({ documents: [sourceRow] }) })
  );
  const restoreDb = withMockedModule('../src/config/db', {
    pool: { query: async () => ({ rowCount: 0, rows: [] }) },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });

  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'get', '/documents');
  const res = createMockResponse();
  await handler({ query: {}, user: { id: 'admin-1', role: 'admin' } }, res);

  assert.equal(res.statusCode, 200);
  const [doc] = res.payload;
  assert.equal(doc.source_status, 'submitted');
  assert.equal(doc.source_action, 'review_report_in_ld');
  assert.equal(doc.source_action_label, 'Review training report in L&D');
  assert.equal(doc.source_only, true);

  restoreWorkflow();
  restoreDb();
  restoreAuth();
  restoreRbac();
  delete require.cache[routePath];
});

test('POST /documents/:id/transition forwards idempotency key in body', async () => {
  let capturedPayload = null;
  const workflowService = {
    DOC_ACTIONS: new Set(['view', 'approve', 'submit']),
    hasPermission: async () => null,
    canUserPerformTypeAction: async () => true,
    canUserPerformDocumentAction: async () => true,
    listDocuments: async () => [],
    getDocumentBundle: async () => null,
    createDocument: async () => ({}),
    transitionDocument: async (_pool, _user, _id, _action, payload) => {
      capturedPayload = payload;
      return { ok: true };
    },
    updateDocumentMetadata: async () => ({}),
    addDocumentRemark: async () => true,
    getEffectivePermissionExplanation: async () => ({}),
  };
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowService
  );
  const restoreDb = withMockedModule('../src/config/db', {
    pool: { query: async () => ({ rowCount: 0, rows: [] }) },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });

  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'post', '/documents/:id/transition');

  const req = {
    params: { id: '00000000-0000-4000-8000-000000000099' },
    body: { action: 'approve', remarks: 'ok', idempotency_key: 'idem-99' },
    headers: {},
    user: { id: 'user-2', role: 'admin' },
  };
  const res = createMockResponse();
  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload?.ok, true);
  assert.equal(capturedPayload?.idempotency_key, 'idem-99');
  assert.equal(capturedPayload?.remarks, 'ok');

  restoreWorkflow();
  restoreDb();
  restoreAuth();
  restoreRbac();
  delete require.cache[routePath];
});

test('POST /permissions normalizes create to create_draft', async () => {
  const queries = [];
  const userId = '00000000-0000-4000-8000-000000000002';
  const adminId = '00000000-0000-4000-8000-000000000001';
  const restoreWorkflow = withMockedModule('../src/services/docutrackerWorkflowService', {
    DOC_ACTIONS: new Set(['view', 'approve', 'submit']),
    hasPermission: async () => null,
    canUserPerformTypeAction: async () => true,
    canUserPerformDocumentAction: async () => true,
    listDocuments: async () => [],
    getDocumentBundle: async () => null,
    createDocument: async () => ({}),
    transitionDocument: async () => ({}),
    updateDocumentMetadata: async () => ({}),
    addDocumentRemark: async () => true,
    getEffectivePermissionExplanation: async () => ({}),
  });
  const client = {
    query: async (sql, params = []) => {
      queries.push({ sql, params });
      if (sql.includes('FROM users')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: userId,
              full_name: 'Test User',
              role: 'employee',
              is_active: true,
            },
          ],
        };
      }
      if (sql.includes('SELECT * FROM docutracker_permissions')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('INSERT INTO docutracker_permissions')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: '00000000-0000-4000-8000-000000000003',
              user_id: userId,
              role_id: null,
              document_type: 'memo',
              action: 'create_draft',
              granted: true,
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const restoreDb = withMockedModule('../src/config/db', {
    pool: {
      query: client.query,
      connect: async () => client,
    },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });

  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'post', '/permissions');

  const req = {
    body: {
      user_id: userId,
      document_type: 'memo',
      action: 'create',
      granted: true,
    },
    headers: {},
    user: { id: adminId, role: 'admin' },
  };
  const res = createMockResponse();
  await handler(req, res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.payload?.action, 'create_draft');
  const insertCall = queries.find((q) => q.sql.includes('INSERT INTO docutracker_permissions'));
  assert.ok(insertCall);
  assert.equal(insertCall.params[3], 'create_draft');

  restoreWorkflow();
  restoreDb();
  restoreAuth();
  restoreRbac();
  delete require.cache[routePath];
});

test('PUT /workflow-steps/:stepId/assignees accepts an empty replacement set', async () => {
  const queries = [];
  let auditedAfterState = null;
  const client = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (sql.includes('SELECT id, department_id')) {
        return {
          rowCount: 1,
          rows: [{ id: 'step-1', department_id: null }],
        };
      }
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const restoreWorkflow = withMockedModule('../src/services/docutrackerWorkflowService', {
    DOC_ACTIONS: new Set(['view', 'approve', 'submit']),
  });
  const restoreAudit = withMockedModule('../src/services/docutrackerGovernanceAudit', {
    writeGovernanceAudit: async (_client, entry) => {
      auditedAfterState = entry.afterState;
    },
  });
  const restoreDb = withMockedModule('../src/config/db', {
    pool: {
      connect: async () => client,
      query: async () => ({ rowCount: 0, rows: [] }),
    },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });

  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'put', '/workflow-steps/:stepId/assignees');

  const req = {
    params: { stepId: 'step-1' },
    body: { assignees: [] },
    headers: {},
    user: { id: 'admin-1', role: 'admin' },
  };
  const res = createMockResponse();
  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload?.updated, 0);
  assert.deepEqual(auditedAfterState, {
    step_order: null,
    step_label: null,
    assignees: [],
  });
  assert.ok(
    queries.some((q) => q.sql.includes('DELETE FROM docutracker_workflow_step_assignees'))
  );
  assert.equal(
    queries.some((q) => q.sql.includes('INSERT INTO docutracker_workflow_step_assignees')),
    false
  );
  assert.ok(queries.some((q) => q.sql === 'COMMIT'));

  restoreWorkflow();
  restoreAudit();
  restoreDb();
  restoreAuth();
  restoreRbac();
  delete require.cache[routePath];
});

test('POST /documents/:id/history rejects client-authored audit entries', async () => {
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService', workflowServiceMock()
  );
  const restoreDb = withMockedModule('../src/config/db', {
    pool: { query: async () => { throw new Error('history route must not query'); } },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });
  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'post', '/documents/:id/history');
  const res = createMockResponse();

  await handler({ params: { id: 'doc-1' }, body: { action: 'approved' } }, res);

  assert.equal(res.statusCode, 405);
  assert.match(res.payload?.error, /server-side workflow operations/i);
  restoreWorkflow(); restoreDb(); restoreAuth(); restoreRbac();
  delete require.cache[routePath];
});

test('GET /documents/:id/history paginates without changing the full list or access check', async () => {
  const docId = '11111111-1111-4111-8111-111111111111';
  const queries = [];
  let allowView = true;
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock({
      canUserPerformDocumentAction: async () => allowView,
    })
  );
  const restoreDb = withMockedModule('../src/config/db', {
    pool: {
      query: async (sql, params) => {
        queries.push({ sql: String(sql), params });
        if (String(sql).includes('COUNT(*)')) {
          return { rows: [{ total: 25 }] };
        }
        if (String(sql).includes('FROM docutracker_documents')) {
          return { rows: [{ id: docId, status: 'pending' }] };
        }
        return {
          rows: [
            {
              id: '22222222-2222-4222-8222-222222222222',
              action: 'signed',
              created_at: '2026-10-02T00:00:00.000Z',
              actor_name: 'Ada',
            },
          ],
        };
      },
    },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });
  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'get', '/documents/:id/history');

  const full = createMockResponse();
  await handler(
    { params: { id: docId }, query: {}, user: { id: 'admin-1', role: 'admin' } },
    full
  );
  assert.equal(full.statusCode, 200);
  assert.ok(Array.isArray(full.payload));
  assert.equal(full.payload[0].action, 'signed');
  assert.equal(queries.some((query) => query.sql.includes('COUNT(*)')), false);
  assert.equal(queries.some((query) => query.sql.includes('LIMIT')), false);

  queries.length = 0;
  const page = createMockResponse();
  await handler(
    {
      params: { id: docId },
      query: { limit: '10', offset: '10', action: 'signed' },
      user: { id: 'admin-1', role: 'admin' },
    },
    page
  );
  assert.equal(page.statusCode, 200);
  assert.equal(page.payload.total, 25);
  assert.equal(page.payload.limit, 10);
  assert.equal(page.payload.offset, 10);
  assert.equal(page.payload.items[0].action, 'signed');
  const limited = queries.find((query) => query.sql.includes('LIMIT'));
  assert.ok(limited);
  assert.deepEqual(limited.params, [docId, 'signed', 10, 10]);

  const invalid = createMockResponse();
  await handler(
    {
      params: { id: docId },
      query: { limit: '0' },
      user: { id: 'admin-1', role: 'admin' },
    },
    invalid
  );
  assert.equal(invalid.statusCode, 400);

  allowView = false;
  queries.length = 0;
  const denied = createMockResponse();
  await handler(
    {
      params: { id: docId },
      query: { limit: '10' },
      user: { id: 'employee-1', role: 'employee' },
    },
    denied
  );
  assert.equal(denied.statusCode, 403);
  assert.equal(queries.some((query) => query.sql.includes('docutracker_document_history')), false);

  restoreWorkflow();
  restoreDb();
  restoreAuth();
  restoreRbac();
  delete require.cache[routePath];
});

test('PUT /documents/:id sends metadata through the transactional service', async () => {
  let captured = null;
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock({
      updateDocumentMetadata: async (_pool, user, id, payload) => {
        captured = { user, id, payload };
        return { id, title: payload.title };
      },
    })
  );
  const restoreDb = withMockedModule('../src/config/db', { pool: {} });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });
  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'put', '/documents/:id');
  const req = {
    params: { id: 'doc-2' }, body: { title: 'Revised memo' },
    user: { id: 'creator-1', role: 'employee' },
  };
  const res = createMockResponse();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(captured?.id, 'doc-2');
  assert.deepEqual(captured?.payload, { title: 'Revised memo' });
  restoreWorkflow(); restoreDb(); restoreAuth(); restoreRbac();
  delete require.cache[routePath];
});

test('PUT /documents/:id rejects workflow fields even for administrators', async () => {
  let called = false;
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock({ updateDocumentMetadata: async () => { called = true; } })
  );
  const restoreDb = withMockedModule('../src/config/db', { pool: {} });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });
  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'put', '/documents/:id');
  const res = createMockResponse();

  await handler({
    params: { id: 'doc-3' }, body: { status: 'approved' },
    user: { id: 'admin-1', role: 'admin' },
  }, res);

  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
  restoreWorkflow(); restoreDb(); restoreAuth(); restoreRbac();
  delete require.cache[routePath];
});

test('PATCH /documents/:id only forwards recovery reassignment fields', async () => {
  let captured = null;
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock({
      recoverDocumentAssignment: async (_pool, user, id, payload) => {
        captured = { user, id, payload };
        return { id, current_holder_id: payload.current_holder_id, status: 'returned' };
      },
    })
  );
  const restoreDb = withMockedModule('../src/config/db', { pool: {} });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });
  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'patch', '/documents/:id');
  const req = {
    params: { id: 'doc-4' },
    body: { current_holder_id: 'backup-1', remarks: 'Primary unavailable' },
    user: { id: 'admin-1', role: 'admin' },
  };
  const res = createMockResponse();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(captured?.id, 'doc-4');
  assert.deepEqual(captured?.payload, req.body);
  const rejected = createMockResponse();
  await handler({ ...req, body: { ...req.body, current_step: 2 } }, rejected);
  assert.equal(rejected.statusCode, 400);
  restoreWorkflow(); restoreDb(); restoreAuth(); restoreRbac();
  delete require.cache[routePath];
});

test('GET /documents/:id/recovery-candidates is admin-only and read-only', async () => {
  let captured = null;
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock({
      listRecoveryCandidates: async (_pool, user, id) => {
        captured = { user, id };
        return {
          document_id: id,
          department_name: 'Engineering',
          candidates: [{ user_id: 'backup-1', name: 'Ben Cruz', role_label: 'Backup 1' }],
          message: null,
        };
      },
    })
  );
  const restoreDb = withMockedModule('../src/config/db', { pool: {} });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  let adminChecked = false;
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (req, res, next) => {
      adminChecked = true;
      if (req.user?.role !== 'admin') {
        res.status(403).json({ error: 'Admin access required' });
        return;
      }
      next();
    },
  });
  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const layer = router.stack.find(
    (entry) => entry?.route?.path === '/documents/:id/recovery-candidates'
      && entry.route.methods?.get
  );
  const handles = layer.route.stack.map((entry) => entry.handle);
  const guard = handles[handles.length - 2];
  const handler = handles[handles.length - 1];

  const denied = createMockResponse();
  let deniedContinued = false;
  guard(
    { params: { id: 'doc-4' }, user: { id: 'employee-1', role: 'employee' } },
    denied,
    () => { deniedContinued = true; }
  );
  assert.equal(adminChecked, true);
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.payload.error, 'Admin access required');
  assert.equal(deniedContinued, false);

  const allowed = createMockResponse();
  let allowedContinued = false;
  guard(
    { params: { id: 'doc-4' }, user: { id: 'admin-1', role: 'admin' } },
    allowed,
    () => { allowedContinued = true; }
  );
  assert.equal(allowedContinued, true);
  await handler({
    params: { id: 'doc-4' },
    user: { id: 'admin-1', role: 'admin' },
  }, allowed);
  assert.equal(allowed.statusCode, 200);
  assert.equal(captured.id, 'doc-4');
  assert.equal(allowed.payload.department_name, 'Engineering');

  restoreWorkflow(); restoreDb(); restoreAuth(); restoreRbac();
  delete require.cache[routePath];
});

test('POST /routing-configs rejects duplicate primary and backup IDs before saving', async () => {
  let connected = false;
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService', workflowServiceMock()
  );
  const restoreDb = withMockedModule('../src/config/db', {
    pool: { connect: async () => { connected = true; throw new Error('must not connect'); } },
  });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (_req, _res, next) => next?.(),
  });
  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const handler = getRouteHandler(router, 'post', '/routing-configs');
  const res = createMockResponse();

  await handler({
    body: {
      document_type: 'memo',
      steps: [{
        step_order: 1, assignee_type: 'user', assignee_source: 'specific_users',
        user_ids: ['same-user', 'same-user'], allowed_actions: ['approve'],
      }],
    },
    user: { id: 'admin-1', role: 'admin' },
  }, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.payload?.error, /same user as both primary and backup/i);
  assert.equal(connected, false);
  restoreWorkflow(); restoreDb(); restoreAuth(); restoreRbac();
  delete require.cache[routePath];
});

test('GET /permission-policy/preview is admin-only and does not save', async () => {
  let previewCalls = 0;
  let saveCalls = 0;
  const restoreWorkflow = withMockedModule(
    '../src/services/docutrackerWorkflowService',
    workflowServiceMock()
  );
  const restoreDb = withMockedModule('../src/config/db', { pool: {} });
  const restoreAuth = withMockedModule('../src/middleware/auth', {
    authMiddleware: (_req, _res, next) => next?.(),
  });
  const restoreRbac = withMockedModule('../src/middleware/rbac', {
    requireAdmin: (req, res, next) => {
      if (req.user?.role !== 'admin') {
        res.status(403).json({ error: 'Admin access required' });
        return;
      }
      next();
    },
  });
  const restorePermissions = withMockedModule(
    '../src/services/docutrackerPermissionAdminService',
    {
      PermissionAdminError: class PermissionAdminError extends Error {
        constructor(message, status = 400) {
          super(message);
          this.status = status;
        }
      },
      getPermissionPolicy: async () => ({}),
      listPermissionRecords: async () => [],
      resetPermissionRules: async () => ({ deleted: 0 }),
      savePermissionChanges: async () => {
        saveCalls += 1;
        return {};
      },
      saveSinglePermission: async () => {
        saveCalls += 1;
        return {};
      },
      validateDocumentType: async (_pool, value) => value,
      previewEffectiveAccess: async () => {
        previewCalls += 1;
        return { basis: 'saved_policy', read_only: true, actions: [] };
      },
    }
  );
  const routePath = require.resolve('../src/routes/docutracker');
  delete require.cache[routePath];
  const router = require('../src/routes/docutracker');
  const layer = router.stack.find(
    (entry) => entry?.route?.path === '/permission-policy/preview' && entry.route.methods?.get
  );
  assert.ok(layer);
  const handles = layer.route.stack.map((entry) => entry.handle);
  const guard = handles[handles.length - 2];
  const handler = handles[handles.length - 1];

  const denied = createMockResponse();
  let continued = false;
  guard({ user: { id: 'employee-1', role: 'employee' } }, denied, () => {
    continued = true;
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(continued, false);
  assert.equal(previewCalls, 0);

  const res = createMockResponse();
  await handler({
    query: { user_id: '00000000-0000-4000-8000-000000000002', document_type: 'memo' },
    user: { id: 'admin-1', role: 'admin' },
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.basis, 'saved_policy');
  assert.equal(res.payload.read_only, true);
  assert.equal(previewCalls, 1);
  assert.equal(saveCalls, 0);

  restoreWorkflow();
  restoreDb();
  restoreAuth();
  restoreRbac();
  restorePermissions();
  delete require.cache[routePath];
});
