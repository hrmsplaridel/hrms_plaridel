const test = require('node:test');
const assert = require('node:assert/strict');

const shiftAttendance = require('../src/services/shiftAttendance');
const { isOvernight, overnightPenalties } = require('../src/services/shiftTimeline');
const createPenalties = require('../src/modules/dtr/services/penalties');

// Office policy: a closed day with some punches but a missing required punch
// counts as one absent day (the shift's work minutes), never more, with no
// late minutes added on top.
const DAY = { startMinutes: 480, endMinutes: 1020, breakStartMinutes: 720,
  breakEndMinutes: 780, punchMode: 'full_day', graceMinutes: 0 };
const PAST = '2026-10-01';
const TODAY = '2026-11-02';
const at = (time, date = PAST) => `${date}T${time}:00+08:00`;

function penalties(shiftInfo = DAY, nowMinutes = 600) {
  return createPenalties({
    ...shiftAttendance,
    minutesFromMidnightInTimeZone: (value) =>
      shiftAttendance.minutesFromMidnightInTimeZone(value, 'Asia/Manila'),
    getAssignmentShiftForDate: async () => shiftInfo,
    isOvernight,
    overnightPenalties,
    nowMinutesInHrmsTimezone: () => nowMinutes,
    todayInHrmsTimezone: () => TODAY,
    resolveExpectedWorkMinutes: shiftAttendance.getExpectedWorkMinutes,
  });
}

async function assess(punches, { date = PAST, shiftInfo = DAY, nowMinutes, holidayId = null,
  coverage = null, status = 'present' } = {}) {
  const p = penalties(shiftInfo, nowMinutes);
  const { timeIn = null, breakOut = null, breakIn = null, timeOut = null } = punches;
  return {
    late: await p.computeLateMinutes('e', date, timeIn, breakIn, status, holidayId, coverage,
      null, { breakOut, timeOut }),
    undertime: await p.computeUndertimeMinutes('e', date, timeOut, breakOut, status, holidayId,
      coverage, timeIn, breakIn),
  };
}

for (const [label, punches] of [
  ['AM In only', { timeIn: at('08:00') }],
  ['PM In only', { breakIn: at('13:00') }],
  ['AM complete + PM In, no PM Out', { timeIn: at('08:00'), breakOut: at('12:00'), breakIn: at('13:00') }],
  ['AM complete, no PM punches', { timeIn: at('08:00'), breakOut: at('12:00') }],
  ['PM complete, no AM punches', { breakIn: at('13:00'), timeOut: at('17:00') }],
  ['missing AM Out only', { timeIn: at('08:00'), breakIn: at('13:00'), timeOut: at('17:00') }],
]) {
  test(`incomplete past full-day counts as one absent day: ${label}`, async () => {
    assert.deepEqual(await assess(punches), { late: 0, undertime: 480 });
  });
}

test('incomplete day drops late minutes so the day never exceeds an absence', async () => {
  assert.deepEqual(await assess({ timeIn: at('09:30') }), { late: 0, undertime: 480 });
});

test('complete day keeps normal late and undertime', async () => {
  const punches = { timeIn: at('08:10'), breakOut: at('12:00'), breakIn: at('13:00'), timeOut: at('16:30') };
  assert.deepEqual(await assess(punches), { late: 10, undertime: 30 });
});

test('no punches at all is left to the absence rule', async () => {
  assert.deepEqual(await assess({}), { late: 0, undertime: 0 });
});

test('today before shift end is still in progress, not absent', async () => {
  const punches = { timeIn: at('08:20', TODAY), breakOut: at('12:00', TODAY) };
  assert.deepEqual(await assess(punches, { date: TODAY, nowMinutes: 840 }), { late: 20, undertime: 0 });
});

test('today after shift end with a missing punch counts as absent', async () => {
  const punches = { timeIn: at('08:00', TODAY) };
  assert.deepEqual(await assess(punches, { date: TODAY, nowMinutes: 1030 }), { late: 0, undertime: 480 });
});

test('half-day suspension charges only the working half as absent', async () => {
  const punches = { timeIn: at('08:00') };
  assert.deepEqual(await assess(punches, { holidayId: 'h', coverage: 'pm_only', status: 'holiday' }),
    { late: 0, undertime: 240 });
});

test('single-session shift without a clock-out counts as absent', async () => {
  const single = { startMinutes: 480, endMinutes: 960, punchMode: 'single_session', graceMinutes: 0 };
  assert.deepEqual(await assess({ timeIn: at('08:15') }, { shiftInfo: single }), { late: 0, undertime: 480 });
});

test('isIncompleteClosedDay treats locator-covered punches as present', () => {
  assert.equal(shiftAttendance.isIncompleteClosedDay({
    shiftInfo: DAY, dateStr: PAST, todayStr: TODAY, nowMinutes: 0,
    timeIn: at('08:00'), breakOut: at('12:00'), breakIn: at('13:00'),
    coveredSegments: ['PM OUT'],
  }), false);
});
