const test = require('node:test');
const assert = require('node:assert/strict');
const createControllers = require('../src/modules/dtr/controllers/create.controller');
const recalculateControllers = require('../src/modules/dtr/controllers/recalculate.controller');
const { getShiftType } = require('../src/services/shiftAttendance');

// A shift with no AM half (PM-only, single-session) never has an AM In, so a
// manual entry with only PM punches is a normal day: its status comes from the
// PM In like biometric records, never "absent".
const ID = '11111111-1111-4111-8111-111111111111';
const DATE = '2026-10-01';
const at = (time) => `${DATE}T${time}:00+08:00`;
const PM_SHIFT = { startMinutes: 780, endMinutes: 1020, punchMode: 'pm_only', graceMinutes: 0 };
const DAY_SHIFT = { startMinutes: 480, endMinutes: 1020, breakStartMinutes: 720,
  breakEndMinutes: 780, punchMode: 'full_day', graceMinutes: 0 };

// Stub: a late arrival is any punch after 1:00 PM, so the result shows which punch was used.
async function statusFromShift(_employeeId, _date, punch) {
  if (!punch) return 'present';
  return punch > at('13:00') ? 'late' : 'present';
}

function response() {
  return { code: 200, status(n) { this.code = n; return this; }, json(body) { this.body = body; return this; } };
}

async function createEntry(shift, punches) {
  let insertedStatus = null;
  const query = async (sql, params = []) => {
    if (sql.includes('INSERT INTO dtr_daily_summary')) {
      insertedStatus = params[9];
      return { rows: [{ id: 'row', employee_id: ID, attendance_date_iso: DATE, status: params[9] }] };
    }
    return { rows: [] };
  };
  const { createRecord } = createControllers({
    pool: { query }, HRMS_TIMEZONE: 'Asia/Manila', todayInHrmsTimezone: () => '2026-11-02',
    validateDtrPunchDates: () => ({ valid: true }),
    inclusiveIsoDateRangeDays: () => 1,
    getAssignmentShiftForDate: async () => shift,
    getApprovedLeaveCoverageForDate: async () => null, getHolidayByDate: async () => null,
    resolveShiftType: getShiftType,
    computeTotalHours: () => 4, computeStatusFromShift: statusFromShift,
    computePmLateStatus: async () => 'present',
    computeLateMinutes: async () => 0, computeUndertimeMinutes: async () => 0,
    applyAttendancePolicyPenalties: async () => ({ lateMinutes: 0, undertimeMinutes: 0 }),
    minutesFromMidnightInTimeZone: () => 780, minutesToTimeStr: () => '17:00',
    broadcastBiometricUpdate: () => {},
  });
  const res = response();
  await createRecord({ user: { id: ID }, body: { employee_id: ID, attendance_date: DATE, ...punches } }, res);
  assert.equal(res.code, 201, JSON.stringify(res.body));
  return insertedStatus;
}

async function recalculate(shift, row) {
  let savedStatus = null;
  const query = async (sql, params = []) => {
    if (sql.includes('FOR UPDATE OF d')) {
      return { rows: [{ id: 'row', employee_id: ID, attendance_date_iso: DATE, shift_snapshot: shift,
        time_in: null, break_out: null, break_in: null, time_out: null, ...row }] };
    }
    if (sql.includes('UPDATE dtr_daily_summary')) {
      savedStatus = params[4];
      return { rows: [{ id: 'row', employee_id: ID, status: params[4] }] };
    }
    return { rows: [] };
  };
  const { recalculateRecord } = recalculateControllers({
    pool: { connect: async () => ({ query, release() {} }) },
    _holidaysHasCoverageColumn: async () => true,
    loadHolidayOverlayMap: async () => new Map(),
    getAssignmentShiftForDate: async () => shift,
    resolveShiftType: getShiftType,
    computeStatusFromShift: statusFromShift, computePmLateStatus: async () => 'present',
    computeTotalHoursFromRecord: () => 4,
    computeLateMinutes: async () => 0, computeUndertimeMinutes: async () => 0,
    applyAttendancePolicyPenalties: async () => ({ lateMinutes: 0, undertimeMinutes: 0 }),
    computeAttendanceRemark: async () => 'On Time',
    dtrAuditSnapshot: (r) => r, toIsoDateStr: (v) => String(v).slice(0, 10),
    broadcastBiometricUpdate: () => {},
  });
  const res = response();
  await recalculateRecord({ params: { id: 'row' }, user: { id: ID } }, res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  return savedStatus;
}

test('manual PM-shift entry on time is present, not absent', async () => {
  assert.equal(await createEntry(PM_SHIFT, { break_in: at('13:00'), time_out: at('17:00') }), 'present');
});

test('manual PM-shift entry after the PM start is late', async () => {
  assert.equal(await createEntry(PM_SHIFT, { break_in: at('13:20'), time_out: at('17:00') }), 'late');
});

test('manual full-day entry with only PM punches stays absent for the missing AM', async () => {
  assert.equal(await createEntry(DAY_SHIFT, { break_in: at('13:00'), time_out: at('17:00') }), 'absent');
});

test('recalculate repairs a PM-shift row saved as absent', async () => {
  const status = await recalculate(PM_SHIFT, {
    status: 'absent', break_in: at('13:00'), time_out: at('17:00'),
  });
  assert.equal(status, 'present');
});
