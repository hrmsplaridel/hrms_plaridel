// Holidays inside a leave are not working days. node-pg returns DATE columns
// as JavaScript Date objects, so the holiday lookup must read them as calendar
// dates (the old code parsed "Thu Oct 01 2026 ..." text and lost the date).
process.env.TZ = 'Asia/Manila';

const test = require('node:test');
const assert = require('node:assert/strict');
const { types } = require('pg');

const dates = require('../src/modules/leave/policies/dates')({});
const workingDays = require('../src/modules/leave/services/workingDays')({
  ...dates,
  ...require('../src/services/holidayRangeUtils'),
});

const pgDate = types.getTypeParser(1082);

function clientWith({ fixed = [], recurring = [] }) {
  const asRows = (list) => list.map(([from, to = from]) => ({
    date_from: pgDate(from),
    date_to: pgDate(to),
  }));
  return {
    query: async (sql) => ({
      rows: /recurring = false/.test(sql) ? asRows(fixed) : asRows(recurring),
    }),
  };
}

test('a Thursday holiday inside a leave is not counted', async () => {
  const client = clientWith({ fixed: [['2026-10-01']] });
  assert.equal(await workingDays.computeNumberOfDays('2026-09-28', '2026-10-02', client), 4);
});

test('a Monday holiday inside a leave is not counted', async () => {
  const client = clientWith({ fixed: [['2026-09-28']] });
  assert.equal(await workingDays.computeNumberOfDays('2026-09-28', '2026-10-02', client), 4);
});

test('a multi-day holiday removes every covered day', async () => {
  const client = clientWith({ fixed: [['2026-09-29', '2026-09-30']] });
  assert.equal(await workingDays.computeNumberOfDays('2026-09-28', '2026-10-02', client), 3);
});

test('a recurring holiday inside a leave is not counted', async () => {
  // Recurring templates keep their original year; Dec 25 repeats every year.
  const client = clientWith({ recurring: [['2020-12-25']] });
  assert.equal(await workingDays.computeNumberOfDays('2026-12-21', '2026-12-25', client), 4);
});
