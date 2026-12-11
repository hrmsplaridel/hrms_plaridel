'use strict';
/**
 * READ-ONLY. Lists past DTR records whose saved late/undertime minutes differ
 * from what "Recalculate" would save now, after the incomplete-day (absent)
 * and biometric Manila-clock fixes. Nothing is written to the database.
 *
 * Usage: node scripts/_readonly_dtr_undertime_audit.js [from YYYY-MM-DD] [to YYYY-MM-DD] [--csv file]
 * Default range: Jan 1 of the current year through yesterday (Manila).
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const { loadDtrDependencies } = require('../src/modules/dtr/dependencies');
const { createDtrRuntime } = require('../src/modules/dtr/dtr.runtime');
const { todayInHrmsTimezone, addDays } = require('../src/utils/dateRangeParser');

const args = process.argv.slice(2);
const csvIndex = args.indexOf('--csv');
const csvPath = csvIndex >= 0 ? args[csvIndex + 1] : null;
const positional = args.filter((_, i) => i !== csvIndex && i !== csvIndex + 1);
const today = todayInHrmsTimezone();
const from = positional[0] || `${today.slice(0, 4)}-01-01`;
const to = positional[1] || addDays(today, -1);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
if (!ISO.test(from) || !ISO.test(to) || from > to) {
  console.error('Usage: node scripts/_readonly_dtr_undertime_audit.js [from YYYY-MM-DD] [to YYYY-MM-DD] [--csv file]');
  process.exit(1);
}

const rt = createDtrRuntime(loadDtrDependencies());
const { pool } = rt;

function manilaTime(value) {
  if (!value) return '';
  const minutes = rt.minutesFromMidnightInTimeZone(value);
  return minutes == null ? '?' : rt.minutesToTimeStr(minutes);
}

// Same rules as the Recalculate action (recalculate.controller.js), minus the write.
async function recalculated(row, dateStr) {
  const holidayInfo = (await rt.loadHolidayOverlayMap(pool, dateStr, dateStr)).get(dateStr) || null;
  const holidayId = holidayInfo?.id || null;
  const coverage = holidayInfo?.coverage || null;
  const shiftInfo = row.shift_snapshot || (await rt.getAssignmentShiftForDate(row.employee_id, dateStr));
  const statusTimeIn = rt.resolveShiftType(shiftInfo) === 'single_session'
    ? row.time_in || row.break_in : row.time_in;
  let status = row.status;
  if (holidayId != null && coverage === 'whole_day') status = 'holiday';
  else if (status !== 'on_leave') {
    status = statusTimeIn
      ? await rt.computeStatusFromShift(row.employee_id, dateStr, statusTimeIn)
      : row.status === 'holiday' ? 'absent' : row.status;
  }
  const isHolidayOrLeave = holidayId != null || status === 'holiday' || status === 'on_leave';
  const isPartial = isHolidayOrLeave && (coverage === 'am_only' || coverage === 'pm_only');
  if (isHolidayOrLeave && !isPartial) return { late: 0, undertime: 0 };
  const rawLate = await rt.computeLateMinutes(row.employee_id, dateStr, row.time_in, row.break_in,
    status, holidayId, coverage, null, { breakOut: row.break_out, timeOut: row.time_out });
  const rawUnder = await rt.computeUndertimeMinutes(row.employee_id, dateStr, row.time_out,
    row.break_out, status, holidayId, coverage, row.time_in, row.break_in);
  const adjusted = await rt.applyAttendancePolicyPenalties(row.employee_id, dateStr, rawLate, rawUnder);
  return { late: adjusted.lateMinutes, undertime: adjusted.undertimeMinutes };
}

(async () => {
  const db = (await pool.query('SELECT current_database() AS d')).rows[0].d;
  // Candidates: past days with at least one punch and at least one missing punch.
  const { rows } = await pool.query(
    `SELECT d.id, d.employee_id, d.attendance_date::text AS attendance_date_iso, d.source,
            d.status, d.time_in, d.break_out, d.break_in, d.time_out, d.shift_snapshot,
            COALESCE(d.late_minutes, 0) AS late_minutes,
            COALESCE(d.undertime_minutes, 0) AS undertime_minutes,
            u.full_name AS employee_name,
            EXISTS (SELECT 1 FROM locator_slips ls
                    WHERE ls.employee_id = d.employee_id AND ls.slip_date = d.attendance_date
                      AND ls.status = 'approved') AS has_locator
     FROM dtr_daily_summary d
     LEFT JOIN users u ON u.id = d.employee_id
     WHERE d.attendance_date BETWEEN $1::date AND $2::date
       AND COALESCE(d.status, '') <> 'on_leave'
       AND num_nonnulls(d.time_in, d.break_out, d.break_in, d.time_out) BETWEEN 1 AND 3
     ORDER BY d.attendance_date, u.full_name`,
    [from, to]
  );

  const changed = [];
  for (const row of rows) {
    const dateStr = row.attendance_date_iso.slice(0, 10);
    const next = await recalculated(row, dateStr);
    const late = Number(row.late_minutes);
    const undertime = Number(row.undertime_minutes);
    if (next.late === late && next.undertime === undertime) continue;
    changed.push({
      date: dateStr,
      employee: row.employee_name || row.employee_id,
      source: row.source,
      am_in: manilaTime(row.time_in),
      am_out: manilaTime(row.break_out),
      pm_in: manilaTime(row.break_in),
      pm_out: manilaTime(row.time_out),
      saved_late: late,
      new_late: next.late,
      saved_undertime: undertime,
      new_undertime: next.undertime,
      locator: row.has_locator ? 'CHECK (has locator)' : '',
      summary_id: row.id,
    });
  }

  console.log(`Database: ${db}`);
  console.log(`Range: ${from} to ${to}`);
  console.log(`Incomplete records checked: ${rows.length}`);
  console.log(`Records whose saved minutes differ: ${changed.length}`);
  if (changed.length) console.table(changed.map(({ summary_id, ...rest }) => rest));
  if (csvPath) {
    const header = Object.keys(changed[0] || { date: '' });
    const quote = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [header.join(','), ...changed.map((r) => header.map((k) => quote(r[k])).join(','))];
    fs.writeFileSync(csvPath, `${lines.join('\n')}\n`);
    console.log(`CSV written to ${csvPath}`);
  }
  await pool.end();
})().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => {});
  process.exit(1);
});
