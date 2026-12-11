// Legacy approved leave (no dtr_leave_coverage rows) must cover exactly its own
// calendar days in DTR reports, whatever the server timezone. Run in Manila,
// where the old code moved every leave day back by one.
process.env.TZ = 'Asia/Manila';

const test = require('node:test');
const assert = require('node:assert/strict');
const createCoverage = require('../src/modules/dtr/repositories/coverage');

const EMP = 'emp-1';

function leaveKeys(rows) {
  const { getApprovedLeaveKeysInRange } = createCoverage({
    pool: { query: async () => ({ rows }) },
  });
  return async (from, to) => [...(await getApprovedLeaveKeysInRange([EMP], from, to))].sort();
}

test('legacy leave covers exactly its own days', async () => {
  const keys = leaveKeys([{ employee_id: EMP, start_str: '2026-10-01', end_str: '2026-10-03' }]);
  assert.deepEqual(await keys('2026-09-01', '2026-10-31'),
    [`${EMP}|2026-10-01`, `${EMP}|2026-10-02`, `${EMP}|2026-10-03`]);
});

test('legacy leave crossing a month end keeps every day', async () => {
  const keys = leaveKeys([{ employee_id: EMP, start_str: '2026-10-30', end_str: '2026-11-02' }]);
  assert.deepEqual(await keys('2026-10-01', '2026-11-30'),
    [`${EMP}|2026-10-30`, `${EMP}|2026-10-31`, `${EMP}|2026-11-01`, `${EMP}|2026-11-02`]);
});

test('legacy leave is clipped to the report range', async () => {
  const keys = leaveKeys([{ employee_id: EMP, start_str: '2026-09-29', end_str: '2026-10-02' }]);
  assert.deepEqual(await keys('2026-10-01', '2026-10-31'),
    [`${EMP}|2026-10-01`, `${EMP}|2026-10-02`]);
});
