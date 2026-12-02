const NOON_MINUTES = 12 * 60;
const ONE_PM_MINUTES = 13 * 60;
const { isOvernight, timeline, expectedNightMinutes } = require('./shiftTimeline');
const { localTimestampParts, addIsoDays, isValidIsoDate } = require('./dtrPunchDateValidation');
const HRMS_TIMEZONE = process.env.HRMS_TIMEZONE || 'Asia/Manila';
const VALID_PUNCH_MODES = new Set([
  'auto',
  'full_day',
  'am_only',
  'pm_only',
  'single_session',
]);

function normalizePunchMode(value) {
  const raw = value == null ? 'auto' : String(value).trim().toLowerCase();
  return VALID_PUNCH_MODES.has(raw) ? raw : 'auto';
}

function getShiftType(shiftInfo) {
  if (!shiftInfo) return null;
  const explicit = normalizePunchMode(shiftInfo.punchMode ?? shiftInfo.punch_mode);
  if (explicit !== 'auto') return explicit;

  const { startMinutes, endMinutes, breakEndMinutes } = shiftInfo;
  if (startMinutes == null) return null;
  if (isOvernight(shiftInfo)) return 'single_session';
  if (startMinutes >= NOON_MINUTES) return 'pm_only';
  if (breakEndMinutes == null && endMinutes != null && endMinutes <= ONE_PM_MINUTES) {
    return 'am_only';
  }
  return 'full_day';
}

/**
 * Flexi-time: the arrival window runs from startMinutes to flexiLatestStartMinutes.
 * Returns the day's effective schedule with start and end moved by the arrival
 * offset (clamped to the window); lunch stays fixed. Fixed shifts, overnight
 * shifts, and days without an arrival punch keep the configured schedule.
 */
function applyFlexiArrival(shiftInfo, { timeIn = null, breakIn = null } = {}, timeZone = HRMS_TIMEZONE) {
  const latest = shiftInfo?.flexiLatestStartMinutes;
  if (latest == null || shiftInfo.startMinutes == null || shiftInfo.endMinutes == null) {
    return shiftInfo;
  }
  if (isOvernight(shiftInfo)) return shiftInfo;
  const type = getShiftType(shiftInfo);
  if (type !== 'full_day' && type !== 'single_session') return shiftInfo;
  const arrivalIso = type === 'single_session' ? timeIn || breakIn : timeIn;
  const arrival = minutesFromMidnightInTimeZone(arrivalIso, timeZone);
  if (arrival == null) return shiftInfo;
  const offset = Math.min(
    Math.max(arrival - shiftInfo.startMinutes, 0),
    Math.max(latest - shiftInfo.startMinutes, 0)
  );
  if (offset <= 0) return shiftInfo;
  return {
    ...shiftInfo,
    startMinutes: shiftInfo.startMinutes + offset,
    endMinutes: shiftInfo.endMinutes + offset,
  };
}

function getExpectedPmStartMinutes(shiftInfo) {
  const type = getShiftType(shiftInfo);
  if (type === 'pm_only') return shiftInfo?.startMinutes ?? null;
  if (type === 'full_day') {
    return shiftInfo?.breakEndMinutes ?? ONE_PM_MINUTES;
  }
  return null;
}

function getExpectedWorkMinutes(shiftInfo) {
  if (!shiftInfo || shiftInfo.startMinutes == null || shiftInfo.endMinutes == null) {
    return 0;
  }
  const schedule = timeline(shiftInfo);
  const spanMinutes = Math.max(0, schedule.endMinutes - shiftInfo.startMinutes);
  const type = getShiftType(shiftInfo);
  if (isOvernight(shiftInfo)) {
    return Math.max(0, spanMinutes - (type === 'full_day'
      ? schedule.breakEndMinutes - schedule.breakStartMinutes : 0));
  }
  if (type !== 'full_day') return spanMinutes;
  const lunchMinutes = Math.max(0,
    (shiftInfo.breakEndMinutes ?? ONE_PM_MINUTES) - getExpectedAmEndMinutes(shiftInfo));
  return Math.max(0, spanMinutes - lunchMinutes);
}

/** Expected work minutes that remain after a whole- or partial-day holiday. */
function getExpectedWorkMinutesForCoverage(shiftInfo, coverage) {
  const fullMinutes = getExpectedWorkMinutes(shiftInfo);
  const normalizedCoverage = String(coverage || '').trim().toLowerCase();
  if (!normalizedCoverage || normalizedCoverage === 'none') return fullMinutes;
  if (normalizedCoverage === 'whole_day') return 0;
  if (isOvernight(shiftInfo)) return expectedNightMinutes(shiftInfo, normalizedCoverage);

  const type = getShiftType(shiftInfo);
  if (normalizedCoverage === 'am_only') {
    if (type === 'am_only') return 0;
    if (type === 'pm_only') return fullMinutes;
    if (type === 'full_day') {
      const pmStart = getExpectedPmStartMinutes(shiftInfo) ?? ONE_PM_MINUTES;
      return Math.max(0, (shiftInfo.endMinutes ?? pmStart) - pmStart);
    }
    if (type === 'single_session') {
      const start = shiftInfo.startMinutes ?? NOON_MINUTES;
      const end = shiftInfo.endMinutes ?? start;
      return Math.max(0, end - Math.max(start, NOON_MINUTES));
    }
  }

  if (normalizedCoverage === 'pm_only') {
    if (type === 'pm_only') return 0;
    if (type === 'am_only') return fullMinutes;
    if (type === 'full_day') {
      return Math.max(0, getExpectedAmEndMinutes(shiftInfo) - shiftInfo.startMinutes);
    }
    if (type === 'single_session') {
      const start = shiftInfo.startMinutes ?? NOON_MINUTES;
      const end = shiftInfo.endMinutes ?? start;
      return Math.max(0, Math.min(end, NOON_MINUTES) - start);
    }
  }

  return fullMinutes;
}

function getExpectedAmEndMinutes(shiftInfo) {
  if (!shiftInfo) return NOON_MINUTES;
  const configured =
    shiftInfo.breakStartMinutes ??
    shiftInfo.break_start_minutes ??
    shiftInfo.breakStart ??
    shiftInfo.break_start;
  const parsed = Number(configured);
  return Number.isFinite(parsed) ? parsed : NOON_MINUTES;
}

/**
 * Calculate undertime from completed clock-out segments.
 *
 * Full-day shifts have two possible early departures:
 * AM Out before the expected AM end, and PM Out before shift end.
 * Older shifts without a scheduled break start retain the noon default.
 */
function computeClockOutUndertimeMinutes({
  shiftInfo,
  breakOutMinutes = null,
  timeOutMinutes = null,
  evaluateAm = true,
  evaluatePm = true,
  coveredSegments = [],
} = {}) {
  if (!shiftInfo || shiftInfo.endMinutes == null) return 0;

  const type = getShiftType(shiftInfo);
  const covered = new Set(
    (Array.isArray(coveredSegments) ? coveredSegments : [])
      .map((segment) => String(segment).trim().toUpperCase())
  );
  const breakOut = breakOutMinutes == null ? null : Number(breakOutMinutes);
  const timeOut = timeOutMinutes == null ? null : Number(timeOutMinutes);
  const hasBreakOut = breakOut != null && Number.isFinite(breakOut);
  const hasTimeOut = timeOut != null && Number.isFinite(timeOut);
  let total = 0;

  if (type === 'full_day') {
    if (evaluateAm && !covered.has('AM OUT') && hasBreakOut) {
      total += Math.max(0, getExpectedAmEndMinutes(shiftInfo) - breakOut);
    }
    if (evaluatePm && !covered.has('PM OUT') && hasTimeOut) {
      total += Math.max(0, shiftInfo.endMinutes - timeOut);
    }
    return total;
  }

  if (type === 'am_only') {
    if (evaluateAm && !covered.has('AM OUT') && hasBreakOut) {
      total += Math.max(0, shiftInfo.endMinutes - breakOut);
    }
    return total;
  }

  if (evaluatePm && !covered.has('PM OUT') && hasTimeOut) {
    total += Math.max(0, shiftInfo.endMinutes - timeOut);
  }
  return total;
}

/**
 * A closed day (past, or today after shift end) that has some punches but is
 * missing a required one counts as an absence: callers charge the expected work
 * minutes and no late minutes. Overnight shifts keep their own timeline rules.
 */
function isIncompleteClosedDay({
  shiftInfo,
  dateStr,
  todayStr,
  nowMinutes,
  timeIn = null,
  breakOut = null,
  breakIn = null,
  timeOut = null,
  evaluateAm = true,
  evaluatePm = true,
  coveredSegments = [],
} = {}) {
  if (!shiftInfo || shiftInfo.endMinutes == null || isOvernight(shiftInfo)) return false;
  if (timeIn == null && breakOut == null && breakIn == null && timeOut == null) return false;
  const closed =
    dateStr < todayStr || (dateStr === todayStr && nowMinutes > shiftInfo.endMinutes);
  if (!closed) return false;
  const covered = new Set(
    (Array.isArray(coveredSegments) ? coveredSegments : [])
      .map((segment) => String(segment).trim().toUpperCase())
  );
  const has = (punch, segment) => punch != null || covered.has(segment);
  if (getShiftType(shiftInfo) === 'single_session') {
    const evaluate = shiftInfo.startMinutes >= NOON_MINUTES ? evaluatePm : evaluateAm;
    const hasIn = has(timeIn ?? breakIn, 'AM IN') || covered.has('PM IN');
    const hasOut = has(timeOut ?? breakOut, 'PM OUT') || covered.has('AM OUT');
    return evaluate && !(hasIn && hasOut);
  }
  const expected = getShiftExpectedLogs(shiftInfo);
  const amComplete = has(timeIn, 'AM IN') && has(breakOut, 'AM OUT');
  const pmComplete = has(breakIn, 'PM IN') && has(timeOut, 'PM OUT');
  return (
    (expected.needsAm && evaluateAm && !amComplete) ||
    (expected.needsPm && evaluatePm && !pmComplete)
  );
}

function getShiftExpectedLogs(shiftInfo) {
  const type = getShiftType(shiftInfo);
  if (!type) return { needsAm: true, needsPm: true, needsInOut: false };
  if (type === 'pm_only') return { needsAm: false, needsPm: true, needsInOut: false };
  if (type === 'am_only') return { needsAm: true, needsPm: false, needsInOut: false };
  if (type === 'single_session') return { needsAm: false, needsPm: false, needsInOut: true };
  return { needsAm: true, needsPm: true, needsInOut: false };
}

function getExpectedLogsForDay(shiftInfo, holidayInfo) {
  if (!holidayInfo || !holidayInfo.coverage) return getShiftExpectedLogs(shiftInfo);
  const cov = holidayInfo.coverage;
  if (cov === 'whole_day') return { needsAm: false, needsPm: false, needsInOut: false };
  if (isOvernight(shiftInfo)) return getShiftExpectedLogs(shiftInfo);
  if (cov === 'am_only') return { needsAm: false, needsPm: true, needsInOut: false };
  if (cov === 'pm_only') return { needsAm: true, needsPm: false, needsInOut: false };
  return getShiftExpectedLogs(shiftInfo);
}

function minutesFromMidnightInTimeZone(val, timeZone) {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(d);
  const hh = parseInt(parts.find((p) => p.type === 'hour')?.value ?? '0', 10);
  const mm = parseInt(parts.find((p) => p.type === 'minute')?.value ?? '0', 10);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  return hh * 60 + mm;
}

function computeTotalHours(timeIn, timeOut, breakOut, breakIn, shiftType) {
  let workMs;
  if (shiftType === 'single_session') {
    if (!timeIn || !timeOut) return 0;
    workMs = new Date(timeOut) - new Date(timeIn);
  } else if (shiftType === 'am_only') {
    if (!timeIn || !breakOut) return 0;
    workMs = new Date(breakOut) - new Date(timeIn);
  } else if (!timeOut) {
    return 0;
  } else if (shiftType === 'pm_only' && !timeIn && breakIn) {
    workMs = new Date(timeOut) - new Date(breakIn);
  } else if (!timeIn) {
    return 0;
  } else {
    workMs = new Date(timeOut) - new Date(timeIn);
    if (breakOut && breakIn) {
      const breakMs = new Date(breakIn) - new Date(breakOut);
      if (breakMs > 0) workMs -= breakMs;
    }
  }
  const hours = workMs / (1000 * 60 * 60);
  return Math.max(0, Math.round(hours * 100) / 100);
}

/**
 * A historical assignment correction can change a row from AM/PM slot semantics
 * to a single session. Preserve the punches and treat either complete slot pair
 * as the session boundaries instead of rewriting manual attendance evidence.
 */
function resolveSingleSessionPunches(record) {
  return {
    timeIn:
      record?.time_in ??
      record?.timeIn ??
      record?.break_in ??
      record?.breakIn ??
      null,
    timeOut:
      record?.time_out ??
      record?.timeOut ??
      record?.break_out ??
      record?.breakOut ??
      null,
  };
}

function workDate(first, shiftInfo, attendanceDate) {
  if (attendanceDate instanceof Date) attendanceDate = attendanceDate.toISOString().slice(0, 10);
  if (isValidIsoDate(attendanceDate)) return attendanceDate;
  // Historical PM-only night records can begin after midnight. Prefer an
  // explicit attendance date; otherwise mirror the night-punch date resolver.
  if (isOvernight(shiftInfo) &&
      first.minutes <= shiftInfo.endMinutes + (shiftInfo.captureWindowMinutes ?? 120) &&
      Math.abs(first.minutes - shiftInfo.startMinutes) >= Math.abs(first.minutes - shiftInfo.endMinutes)) {
    return addIsoDays(first.date, -1);
  }
  return first.date;
}

// Intersect completed punch sessions with scheduled work periods. Keep original
// timestamps intact; early arrival, extra time and scheduled lunch earn no hours.
function computeScheduledHours(record, configuredShiftInfo, timeZone) {
  const shiftInfo = applyFlexiArrival(configuredShiftInfo, {
    timeIn: record.time_in ?? record.timeIn ?? null,
    breakIn: record.break_in ?? record.breakIn ?? null,
  }, timeZone);
  if (shiftInfo?.startMinutes == null || shiftInfo?.endMinutes == null) return null;
  const shiftType = getShiftType(shiftInfo);
  if (!shiftType) return null;
  const timeIn = record.time_in ?? record.timeIn ?? null;
  const breakOut = record.break_out ?? record.breakOut ?? null;
  const breakIn = record.break_in ?? record.breakIn ?? null;
  const timeOut = record.time_out ?? record.timeOut ?? null;
  const first = localTimestampParts(timeIn || breakIn, timeZone);
  if (!first) return 0;

  const date = workDate(first, shiftInfo,
    record.attendance_date_iso || record.record_date || record.attendance_date);
  function minute(value) {
    const parts = localTimestampParts(value, timeZone);
    if (!parts) return null;
    const parsed = new Date(value);
    return (Date.parse(parts.date) - Date.parse(date)) / 86400000 * 1440 +
      parts.minutes + parsed.getUTCSeconds() / 60 + parsed.getUTCMilliseconds() / 60000;
  }
  function overlap(start, end, scheduledStart, scheduledEnd) {
    const from = minute(start);
    const to = minute(end);
    if (from == null || to == null || to <= from) return 0;
    return Math.max(0, Math.min(to, scheduledEnd) - Math.max(from, scheduledStart));
  }
  const schedule = timeline(shiftInfo);
  let minutes = 0;
  if (shiftType === 'single_session') {
    const session = resolveSingleSessionPunches(record);
    minutes = overlap(session.timeIn, session.timeOut, shiftInfo.startMinutes, schedule.endMinutes);
  } else if (shiftType === 'am_only') {
    minutes = overlap(timeIn, breakOut, shiftInfo.startMinutes, schedule.endMinutes);
  } else if (shiftType === 'pm_only') {
    minutes = overlap(breakIn || timeIn, timeOut, shiftInfo.startMinutes, schedule.endMinutes);
  } else if (timeOut) {
    const amEnd = isOvernight(shiftInfo) ? schedule.breakStartMinutes : getExpectedAmEndMinutes(shiftInfo);
    const pmStart = schedule.breakEndMinutes;
    if (timeIn && !breakOut && !breakIn) {
      // Legacy two-punch full-day records still exclude the scheduled break.
      minutes = overlap(timeIn, timeOut, shiftInfo.startMinutes, amEnd) +
        overlap(timeIn, timeOut, pmStart, schedule.endMinutes);
    } else {
      minutes = overlap(timeIn, breakOut, shiftInfo.startMinutes, amEnd) +
        overlap(breakIn, timeOut, pmStart, schedule.endMinutes);
    }
  }
  return Math.max(0, Math.round(minutes / 60 * 100) / 100);
}

function computeTotalHoursFromRecord(record, shiftInfo = null, timeZone = HRMS_TIMEZONE) {
  const scheduledHours = computeScheduledHours(record, shiftInfo, timeZone);
  if (scheduledHours != null) return scheduledHours;
  const timeIn = record.time_in ?? record.timeIn ?? null;
  const breakOut = record.break_out ?? record.breakOut ?? null;
  const breakIn = record.break_in ?? record.breakIn ?? null;
  const timeOut = record.time_out ?? record.timeOut ?? null;
  const shiftType = getShiftType(shiftInfo);
  if (shiftType === 'full_day' && isOvernight(shiftInfo) && !timeIn && breakIn && timeOut) {
    return computeTotalHours(null, timeOut, null, breakIn, 'pm_only');
  }
  if (shiftType === 'single_session') {
    const session = resolveSingleSessionPunches(record);
    return computeTotalHours(session.timeIn, session.timeOut, null, null, shiftType);
  }
  if (shiftType) return computeTotalHours(timeIn, timeOut, breakOut, breakIn, shiftType);

  if (timeIn && breakOut && breakIn && timeOut) {
    return computeTotalHours(timeIn, timeOut, breakOut, breakIn, 'full_day');
  }
  if (timeIn && timeOut && !breakOut && !breakIn) {
    return computeTotalHours(timeIn, timeOut, breakOut, breakIn, 'single_session');
  }
  if (timeIn && breakOut && !breakIn && !timeOut) {
    return computeTotalHours(timeIn, timeOut, breakOut, breakIn, 'am_only');
  }
  if (!timeIn && breakIn && timeOut) {
    return computeTotalHours(timeIn, timeOut, breakOut, breakIn, 'pm_only');
  }
  if (timeIn && timeOut) {
    return computeTotalHours(timeIn, timeOut, breakOut, breakIn, 'full_day');
  }
  return 0;
}

function interpretPunchesForShift(punches, shiftInfo = null, timeZone = HRMS_TIMEZONE, attendanceDate = null) {
  const shiftType = getShiftType(shiftInfo) ?? 'full_day';
  const n = punches.length;
  if (n === 0) return null;

  let timeIn = null;
  let breakOut = null;
  let breakIn = null;
  let timeOut = null;
  let status;

  if (shiftType === 'single_session') {
    timeIn = punches[0];
    if (n >= 2) timeOut = punches[n - 1];
    status = n >= 2 ? 'present' : 'incomplete';
  } else if (shiftType === 'pm_only') {
    if (n >= 1) breakIn = punches[0];
    if (n >= 2) timeOut = punches[1];
    status = n >= 2 ? 'present' : 'incomplete';
  } else if (shiftType === 'am_only') {
    if (n >= 1) timeIn = punches[0];
    if (n >= 2) breakOut = punches[1];
    status = n >= 2 ? 'present' : 'incomplete';
  } else {
    const firstPunchMins = minutesFromMidnightInTimeZone(punches[0], timeZone);
    const pmStartThreshold =
      getExpectedPmStartMinutes(shiftInfo) ?? ONE_PM_MINUTES;
    const overnight = isOvernight(shiftInfo);
    const firstLocal = overnight ? localTimestampParts(punches[0], timeZone) : null;
    const firstScheduledMinute = firstLocal
      ? (Date.parse(firstLocal.date) - Date.parse(workDate(firstLocal, shiftInfo, attendanceDate))) / 86400000 * 1440 + firstPunchMins
      : firstPunchMins;
    const isAfternoonFirstPunch = firstPunchMins != null && (overnight
      ? firstScheduledMinute >= timeline(shiftInfo).breakEndMinutes
      : firstPunchMins >= pmStartThreshold);

    if (isAfternoonFirstPunch) {
      breakIn = punches[0];
      if (n >= 2) timeOut = punches[n - 1];
      // A completed second session does not supply the missing first session.
      status = !overnight && n >= 2 ? 'present' : 'incomplete';
      return {
        timeIn,
        breakOut,
        breakIn,
        timeOut,
        status,
        totalHours: computeTotalHoursFromRecord({ timeIn, timeOut, breakOut, breakIn,
          attendance_date_iso: attendanceDate }, shiftInfo, timeZone),
        punchCount: n,
        shiftType: overnight ? 'full_day' : 'pm_only',
      };
    }

    if (n === 1) {
      timeIn = punches[0];
      status = 'incomplete';
    } else if (n === 2) {
      timeIn = punches[0];
      breakOut = punches[1];
      status = 'incomplete';
    } else if (n === 3) {
      timeIn = punches[0];
      breakOut = punches[1];
      breakIn = punches[2];
      status = 'incomplete';
    } else {
      timeIn = punches[0];
      breakOut = punches[1];
      breakIn = punches[2];
      timeOut = punches[n - 1];
      status = 'present';
    }
  }

  return {
    timeIn,
    breakOut,
    breakIn,
    timeOut,
    status,
    totalHours: computeTotalHoursFromRecord({ timeIn, timeOut, breakOut, breakIn,
      attendance_date_iso: attendanceDate }, shiftInfo, timeZone),
    punchCount: n,
    shiftType,
  };
}

module.exports = {
  NOON_MINUTES,
  ONE_PM_MINUTES,
  VALID_PUNCH_MODES,
  normalizePunchMode,
  getShiftType,
  applyFlexiArrival,
  getExpectedPmStartMinutes,
  getExpectedWorkMinutes,
  getExpectedWorkMinutesForCoverage,
  getExpectedAmEndMinutes,
  computeClockOutUndertimeMinutes,
  isIncompleteClosedDay,
  getShiftExpectedLogs,
  getExpectedLogsForDay,
  minutesFromMidnightInTimeZone,
  computeTotalHours,
  computeTotalHoursFromRecord,
  resolveSingleSessionPunches,
  interpretPunchesForShift,
};
