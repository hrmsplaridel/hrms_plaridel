const test = require('node:test');
const assert = require('node:assert/strict');
const { withMockedModule, clearModule } = require('./helpers/moduleMocks');

const assigned = {
  id: 'john',
  employee_number: '1001',
  full_name: 'John Cruz',
  role: 'employee',
  email: 'john@example.test',
  is_active: true,
  employment_status: 'active',
  leave_credit_eligible: true,
  current_department_id: 'accounting-dept',
  current_department_name: 'Accounting',
  current_position_id: 'accountant-position',
  current_position_name: 'Accountant',
  current_shift_punch_mode: 'auto',
  password_hash: 'DO_NOT_EXPOSE',
};

const unassigned = {
  ...assigned,
  id: 'unassigned',
  full_name: 'No Department',
  email: 'none@example.test',
  current_department_id: null,
  current_department_name: null,
  current_position_id: null,
  current_position_name: null,
};

function loadRoutes(query) {
  const queries = [];
  const restore = withMockedModule('../src/config/db', {
    pool: {
      query: async (sql) => {
        queries.push(sql);
        return query(sql);
      },
    },
  });
  clearModule('../src/routes/employees');
  const router = require('../src/routes/employees');
  return { router, queries, restore };
}

function cleanup(restore) {
  clearModule('../src/routes/employees');
  restore();
}

function findGet(router, path) {
  const layer = router.stack.find(
    (entry) => entry.route?.path === path && entry.route.methods.get,
  );
  assert.ok(layer, `missing GET ${path}`);
  return layer.route;
}

async function dispatch(route, req) {
  const res = {
    code: 200,
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
  async function next(index) {
    if (index >= route.stack.length) return;
    let downstream;
    await route.stack[index].handle(req, res, () => {
      downstream = next(index + 1);
      return downstream;
    });
    if (downstream) await downstream;
  }
  await next(1);
  return res;
}

function assertCurrentAssignmentSql(sql) {
  assert.match(sql, /cur\.current_department_id/);
  assert.match(sql, /cur\.current_position_id/);
  assert.match(sql, /a\.effective_from <= CURRENT_DATE/);
  assert.match(sql, /a\.effective_to IS NULL OR a\.effective_to >= CURRENT_DATE/);
  assert.match(sql, /ORDER BY a\.effective_from DESC/);
  assert.match(sql, /LIMIT 1/);
  assert.doesNotMatch(sql, /password_hash/);
}

test('employee list includes the current assignment identifiers', async () => {
  const loaded = loadRoutes((sql) => {
    if (sql.includes('FROM users')) return { rows: [assigned, unassigned], rowCount: 2 };
    return { rows: [], rowCount: 0 };
  });
  try {
    const res = await dispatch(findGet(loaded.router, '/'), {
      user: { id: 'admin', role: 'admin' },
      query: {},
    });
    assert.equal(res.code, 200);
    assert.equal(Array.isArray(res.body), true);
    const john = res.body.find((row) => row.id === 'john');
    const none = res.body.find((row) => row.id === 'unassigned');
    assert.equal(john.current_department_id, 'accounting-dept');
    assert.equal(john.current_position_id, 'accountant-position');
    assert.equal(john.current_department_name, 'Accounting');
    assert.equal(john.email, 'john@example.test');
    assert.equal(john.full_name, 'John Cruz');
    assert.equal(none.current_department_id, null);
    assert.equal(none.current_position_id, null);
    assert.equal(none.current_department_name, null);
    assert.equal(JSON.stringify(res.body).includes('DO_NOT_EXPOSE'), false);
    const select = loaded.queries.find((sql) => sql.includes('FROM users') || sql.includes('${fromSql}') || sql.includes('cur.current_department_id'));
    assert.ok(select);
    assertCurrentAssignmentSql(select);
  } finally {
    cleanup(loaded.restore);
  }
});

test('employee list keeps the reduced response for a non-privileged requester', async () => {
  const loaded = loadRoutes((sql) => {
    if (sql.includes('cur.current_department_id')) return { rows: [assigned], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  try {
    const res = await dispatch(findGet(loaded.router, '/'), {
      user: { id: 'employee', role: 'employee' },
      query: {},
    });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, [
      {
        id: 'john',
        full_name: 'John Cruz',
        avatar_path: undefined,
        current_department_name: 'Accounting',
        current_position_name: 'Accountant',
      },
    ]);
  } finally {
    cleanup(loaded.restore);
  }
});

test('single-employee response includes the current assignment identifiers', async () => {
  const loaded = loadRoutes((sql) => {
    if (sql.includes('WHERE u.id = $1')) return { rows: [assigned], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  try {
    const res = await dispatch(findGet(loaded.router, '/:id'), {
      user: { id: 'admin', role: 'admin' },
      params: { id: 'john' },
      query: {},
    });
    assert.equal(res.code, 200);
    assert.equal(res.body.id, 'john');
    assert.equal(res.body.full_name, 'John Cruz');
    assert.equal(res.body.email, 'john@example.test');
    assert.equal(res.body.current_department_id, 'accounting-dept');
    assert.equal(res.body.current_department_name, 'Accounting');
    assert.equal(res.body.current_position_id, 'accountant-position');
    assert.equal(res.body.current_position_name, 'Accountant');
    assert.equal(Object.hasOwn(res.body, 'password_hash'), false);
    assertCurrentAssignmentSql(loaded.queries[0]);
  } finally {
    cleanup(loaded.restore);
  }
});

test('single-employee response keeps null when there is no current department', async () => {
  const loaded = loadRoutes((sql) => {
    if (sql.includes('WHERE u.id = $1')) return { rows: [unassigned], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  try {
    const res = await dispatch(findGet(loaded.router, '/:id'), {
      user: { id: 'unassigned', role: 'employee' },
      params: { id: 'unassigned' },
      query: {},
    });
    assert.equal(res.code, 200);
    assert.equal(res.body.current_department_id, null);
    assert.equal(res.body.current_position_id, null);
    assert.equal(res.body.current_department_name, null);
    assert.equal(res.body.full_name, 'No Department');
  } finally {
    cleanup(loaded.restore);
  }
});

test('single-employee response stays limited for another employee', async () => {
  const loaded = loadRoutes((sql) => {
    if (sql.includes('WHERE u.id = $1')) return { rows: [assigned], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  try {
    const res = await dispatch(findGet(loaded.router, '/:id'), {
      user: { id: 'someone-else', role: 'employee' },
      params: { id: 'john' },
      query: {},
    });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, {
      id: 'john',
      full_name: 'John Cruz',
      avatar_path: undefined,
      current_department_name: 'Accounting',
      current_position_name: 'Accountant',
    });
  } finally {
    cleanup(loaded.restore);
  }
});
