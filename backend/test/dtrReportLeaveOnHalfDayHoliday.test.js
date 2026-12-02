const test = require('node:test');
const assert = require('node:assert/strict');
const shiftAttendance = require('../src/services/shiftAttendance');
const { isOvernight } = require('../src/services/shiftTimeline');

// Approved leave on a half-day holiday or suspension must show as leave in
// the DTR report, not as the holiday with the remaining half charged.
const EMP = 'emp-1';
const DATE = '2026-10-15';
const KEY = `${EMP}|${DATE}`;
const SHIFT = { startMinutes: 480, endMinutes: 1020, breakStartMinutes: 720,
  breakEndMinutes: 780, punchMode: 'full_day', workingDays: [1, 2, 3, 4, 5] };

const deps = {
  getExpectedWorkMinutesForCoverage: shiftAttendance.getExpectedWorkMinutesForCoverage,
  getShiftInfoForDateFromAssignments: () => SHIFT,
  isOvernight,
  resolveShiftType: shiftAttendance.getShiftType,
  resolvedWorkingDay: () => true,
};
const { addHolidayReportRows } = require('../src/modules/dtr/services/reportHolidays')(deps);
const { addLeaveReportRows } = require('../src/modules/dtr/services/reportLeave')(deps);

// Same order as completeReport: holiday rows, then leave rows.
async function reportRows(coverage, { leaveKeys, leaveCoverageByKey = new Map() }) {
  const rows = [];
  const existingKeys = new Set();
  const common = { assignmentsByEmployee: new Map(), existingKeys, rows,
    scopedDepartmentId: null, userIdToName: {} };
  await addHolidayReportRows({ ...common, employeeIds: [EMP], leaveKeys,
    holidaysInRange: [{ id: 'h1', name: 'Suspension', dateStr: DATE, coverage }],
    scheduleOverrides: new Map() });
  await addLeaveReportRows({ ...common, leaveCoverageByKey });
  return rows;
}

const exactLeave = new Map([[KEY, { leave_request_id: 'leave-1', leave_coverage_id: 'cov-1',
  leave_type_name: 'Vacation Leave' }]]);

for (const coverage of ['am_only', 'pm_only']) {
  test(`approved leave on a ${coverage} suspension shows the leave with no undertime`, async () => {
    const rows = await reportRows(coverage, { leaveKeys: new Set([KEY]), leaveCoverageByKey: exactLeave });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'on_leave');
    assert.equal(rows[0].attendance_remark, 'Vacation Leave');
    assert.equal(rows[0].undertime_minutes, 0);
  });
}

test('legacy leave on a half-day suspension is not charged the remaining half', async () => {
  const rows = await reportRows('pm_only', { leaveKeys: new Set([KEY]) });
  assert.deepEqual(rows, []);
});

test('a half-day suspension without leave still charges the working half', async () => {
  const rows = await reportRows('pm_only', { leaveKeys: new Set() });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'holiday');
  assert.equal(rows[0].undertime_minutes, 240);
});

test('a whole-day holiday keeps its holiday row even with leave', async () => {
  const rows = await reportRows('whole_day', { leaveKeys: new Set([KEY]), leaveCoverageByKey: exactLeave });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'holiday');
  assert.equal(rows[0].undertime_minutes, 0);
});
