const test = require('node:test');
const assert = require('node:assert/strict');

const {
  EmploymentStatusError,
  listEmploymentStatuses,
  findSelectableEmploymentStatus,
  createSeparationReason,
  updateSeparationReason,
  separationReasonCodeFromLabel,
} = require('../src/services/employmentStatuses');
const { isSeparationEmploymentStatus } = require('../src/utils/employeeStatus');

function fakeDb(handler) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      return (await handler(sql, params)) || { rows: [], rowCount: 0 };
    },
  };
}

const row = (over = {}) => ({
  code: 'awol', label: 'AWOL', kind: 'separation', allows_return: true,
  is_enabled: true, sort_order: 60, ...over,
});

test('every well-formed status other than active or inactive is a separation', () => {
  for (const code of ['resigned', 'deceased', 'contract_expired', 'awol']) {
    assert.equal(isSeparationEmploymentStatus(code), true, code);
  }
  for (const code of ['active', 'inactive', '', 'AWOL', ' awol', null, undefined, 1]) {
    assert.equal(isSeparationEmploymentStatus(code), false, String(code));
  }
});

test('list returns enabled statuses in order unless disabled ones are requested', async () => {
  const db = fakeDb(() => ({ rows: [row()] }));
  assert.deepEqual(await listEmploymentStatuses(db), [row()]);
  assert.match(db.calls[0].sql, /is_enabled = true/);
  assert.match(db.calls[0].sql, /ORDER BY sort_order, label/);
  await listEmploymentStatuses(db, { includeDisabled: true });
  assert.doesNotMatch(db.calls[1].sql, /is_enabled = true/);
});

test('selectable status lookup rejects unknown and disabled codes', async () => {
  const db = fakeDb((sql, [code]) => ({
    rows: code === 'awol' ? [row({ is_enabled: false })] : code === 'resigned' ? [row({ code })] : [],
  }));
  assert.equal((await findSelectableEmploymentStatus(db, 'resigned')).code, 'resigned');
  for (const code of ['resgined', 'awol']) {
    await assert.rejects(findSelectableEmploymentStatus(db, code),
      (e) => e instanceof EmploymentStatusError && e.statusCode === 400 && /employment status/i.test(e.message));
  }
  // An employee may keep a status that was disabled after it was assigned.
  assert.equal((await findSelectableEmploymentStatus(db, 'awol', { currentCode: 'awol' })).code, 'awol');
  await assert.rejects(findSelectableEmploymentStatus(db, 'Bad Code'), EmploymentStatusError);
});

test('reason codes are derived from labels', () => {
  assert.equal(separationReasonCodeFromLabel('AWOL'), 'awol');
  assert.equal(separationReasonCodeFromLabel('  Dropped from the Rolls! '), 'dropped_from_the_rolls');
  assert.equal(separationReasonCodeFromLabel('2024 rule'), 'r_2024_rule');
  assert.equal(separationReasonCodeFromLabel('!!'), null);
});

test('creating a reason inserts a separation status and returns it', async () => {
  const db = fakeDb((sql, params) => {
    if (sql.includes('INSERT INTO employment_statuses')) {
      return { rows: [row({ code: params[0], label: params[1], allows_return: params[2] })], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO audit_logs')) return { rows: [], rowCount: 1 };
    return null;
  });
  const created = await createSeparationReason(db, { label: ' Dropped from the rolls ', allows_return: false }, 'actor');
  assert.equal(created.code, 'dropped_from_the_rolls');
  assert.equal(created.label, 'Dropped from the rolls');
  assert.equal(created.allows_return, false);
  const insert = db.calls.find((c) => c.sql.includes('INSERT INTO employment_statuses'));
  assert.match(insert.sql, /'separation'/);
  assert.ok(db.calls.some((c) => c.sql.includes('INSERT INTO audit_logs')));
});

test('creating a reason validates the label and return flag', async () => {
  const db = fakeDb(() => null);
  for (const body of [{}, { label: 'x' }, { label: 'a'.repeat(61) }, { label: '!!' },
    { label: 'AWOL', allows_return: 'yes' }, null]) {
    await assert.rejects(createSeparationReason(db, body, 'actor'),
      (e) => e instanceof EmploymentStatusError && e.statusCode === 400);
  }
  assert.equal(db.calls.length, 0);
});

test('duplicate codes or labels are reported as conflicts', async () => {
  const db = fakeDb(() => { throw Object.assign(new Error('dup'), { code: '23505' }); });
  await assert.rejects(createSeparationReason(db, { label: 'Resigned' }, 'actor'),
    (e) => e instanceof EmploymentStatusError && e.statusCode === 409);
});

test('updating a reason changes only allowed fields of separation statuses', async () => {
  const db = fakeDb((sql, params) => {
    if (sql.startsWith('UPDATE employment_statuses')) {
      return { rows: [row({ label: params[1], is_enabled: params[3] })], rowCount: 1 };
    }
    return null;
  });
  const updated = await updateSeparationReason(db, 'awol', { label: 'Absent without leave', is_enabled: false }, 'actor');
  assert.equal(updated.label, 'Absent without leave');
  assert.equal(updated.is_enabled, false);
  const update = db.calls.find((c) => c.sql.startsWith('UPDATE employment_statuses'));
  assert.match(update.sql, /kind = 'separation'/);
  assert.deepEqual(update.params, ['awol', 'Absent without leave', null, false, null]);
});

test('updating rejects bad input, core statuses and unknown codes', async () => {
  const db = fakeDb(() => ({ rows: [], rowCount: 0 }));
  await assert.rejects(updateSeparationReason(db, 'awol', {}, 'actor'), (e) => e.statusCode === 400);
  await assert.rejects(updateSeparationReason(db, 'awol', { is_enabled: 'no' }, 'actor'), (e) => e.statusCode === 400);
  await assert.rejects(updateSeparationReason(db, 'awol', { sort_order: 1.5 }, 'actor'), (e) => e.statusCode === 400);
  await assert.rejects(updateSeparationReason(db, 'active', { label: 'Working' }, 'actor'), (e) => e.statusCode === 404);
  await assert.rejects(updateSeparationReason(db, 'missing', { label: 'Missing' }, 'actor'), (e) => e.statusCode === 404);
});

test('routes require login to read and employee-management admins to change', () => {
  const { authMiddleware } = require('../src/middleware/auth');
  const { requireAdmin } = require('../src/middleware/rbac');
  const router = require('../src/routes/employmentStatuses');
  const route = (method, path) => router.stack.find(
    (l) => l.route?.path === path && l.route.methods[method],
  ).route.stack.map((s) => s.handle);
  const get = route('get', '/');
  assert.equal(get[0], authMiddleware);
  assert.ok(!get.includes(requireAdmin));
  for (const [method, path] of [['post', '/'], ['patch', '/:code']]) {
    const chain = route(method, path);
    assert.equal(chain[0], authMiddleware, `${method} auth`);
    assert.equal(chain[1], requireAdmin, `${method} admin`);
    assert.equal(chain.length, 4, `${method} has the employees feature guard`);
  }
});
