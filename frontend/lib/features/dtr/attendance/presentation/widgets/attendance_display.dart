import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/dtr/attendance/models/time_record.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/features/dtr/reports/data/official_time.dart';

/// Attendance display helpers shared by admin DTR Time Logs and employee My Attendance.

/// Single attendance remark. Prefer record.attendanceRemark (backend); fallback for hardcoded/preview.
/// For holidays, uses holiday name when available.
String getAttendanceRemark(TimeRecord r) {
  if(r.status=='not_tracked') return 'Not tracked';
  if (r.attendanceRemark != null && r.attendanceRemark!.isNotEmpty) {
    return normalizeAttendanceRemark(r.attendanceRemark!);
  }
  if (r.status == 'holiday' || r.holidayId != null) {
    return r.holidayName ?? 'Holiday';
  }
  if (r.status == 'on_leave' || r.leaveRequestId != null) {
    return r.leaveTypeName ?? 'Leave';
  }
  if (r.status == 'on_field' || r.locatorSlipId != null) {
    return r.locatorSlipDisplayLabel;
  }
  final hasAnyLog =
      r.timeIn != null ||
      r.breakOut != null ||
      r.breakIn != null ||
      r.timeOut != null;
  if (!hasAnyLog) return 'Absent';
  if (r.status == 'invalid') return 'Invalid Log';
  if (!isShiftPunchComplete(r)) return 'Incomplete';
  final late = (r.lateMinutes ?? 0) > 0;
  final under = (r.undertimeMinutes ?? 0) > 0;
  if (late && under) return 'Late + Undertime';
  if (late) return 'Late';
  if (under) return 'Undertime';
  return 'On Time';
}

/// Whether every punch the record's shift requires is present.
bool isShiftPunchComplete(TimeRecord r) => switch (r.shiftPunchMode) {
  'single_session' =>
    (r.timeIn ?? r.breakIn) != null && (r.timeOut ?? r.breakOut) != null,
  'am_only' => r.timeIn != null && r.breakOut != null,
  'pm_only' => r.breakIn != null && r.timeOut != null,
  _ =>
    r.timeIn != null &&
        r.breakOut != null &&
        r.breakIn != null &&
        r.timeOut != null,
};

/// One-line punch summary for today's attendance card, showing only the
/// punches the shift uses. Null when no punch has been recorded yet.
String? todayPunchSummary(TimeRecord r) {
  if (r.timeIn == null &&
      r.breakOut == null &&
      r.breakIn == null &&
      r.timeOut == null) {
    return null;
  }
  String t(DateTime? dt) => formatOfficialPhilippineTime(dt);
  return switch (r.shiftPunchMode) {
    'pm_only' => 'PM In: ${t(r.breakIn)}  PM Out: ${t(r.timeOut)}',
    'am_only' => 'AM In: ${t(r.timeIn)}  AM Out: ${t(r.breakOut)}',
    'single_session' =>
      'In: ${t(r.timeIn ?? r.breakIn)}  Out: ${t(r.timeOut ?? r.breakOut)}',
    _ =>
      r.timeIn != null
          ? 'AM In: ${t(r.timeIn)}  AM Out: ${t(r.breakOut)}  PM In: ${t(r.breakIn)}  PM Out: ${t(r.timeOut)}'
          : 'AM: Absent  PM In: ${t(r.breakIn)}  PM Out: ${t(r.timeOut)}',
  };
}

String normalizeAttendanceRemark(String remark) {
  final value = remark.trim();
  if (value.toLowerCase().startsWith('work from home')) return 'WFH';
  return value;
}

String compactLocatorRemark(String remark) {
  // Strip only a trailing list of DTR slots, preserving other parentheses
  // in custom locator names and unrelated attendance remarks.
  return remark.replaceFirst(
    RegExp(
      r'\s+\((?:AM IN|AM OUT|PM IN|PM OUT|IN|OUT)(?:,\s*(?:AM IN|AM OUT|PM IN|PM OUT|IN|OUT))*\)$',
    ),
    '',
  );
}

/// Whether a record represents a completed workday attendance. Late and/or
/// undertime employees were still present; incomplete and invalid logs were not.
bool isCompletedAttendanceRecord(TimeRecord record) {
  if (record.status == 'not_tracked') return false;
  if (record.status == 'on_field' || record.locatorSlipId != null) {
    // Approved locator coverage replaces punches. Uncovered absence and
    // incomplete/invalid sessions still do not count as a completed workday.
    final remark = getAttendanceRemark(record);
    if ((record.reportDeduction?.absenceMinutes ?? 0) > 0 ||
        remark == 'Absent' ||
        remark == 'Incomplete' ||
        remark == 'Invalid Log' ||
        record.status == 'holiday' ||
        record.status == 'on_leave' ||
        record.holidayId != null ||
        record.leaveRequestId != null) {
      return false;
    }
    return record.status == 'on_field' || record.undertimeMinutes != null;
  }
  return switch (getAttendanceRemark(record)) {
    'On Time' || 'Late' || 'Undertime' || 'Late + Undertime' => true,
    _ => false,
  };
}

String formatWorkedHours(TimeRecord record) {
  if (record.totalHours == null || record.totalHours! < 0) return '-';
  final minutes = (record.totalHours! * 60).round();
  final hours = minutes ~/ 60;
  final remainder = minutes % 60;
  return remainder == 0 ? '$hours h' : '$hours h $remainder min';
}

/// Display late minutes: "X min", "0 min", or "—" for holiday/leave.
String formatLateMinutes(TimeRecord r) {
  if(r.status=='not_tracked') return '—';
  if (r.status == 'holiday' ||
      r.holidayId != null ||
      r.status == 'on_leave' ||
      r.leaveRequestId != null) {
    return '—';
  }
  final m = r.lateMinutes ?? 0;
  return m == 0 ? '0 min' : '$m min';
}

/// Text color for an attendance remark (for plain text display, e.g. DTR reports table).
Color colorForRemarkText(
  BuildContext context,
  String remark, {
  bool isHoliday = false,
}) {
  final (color, _) = AttendanceRemarksChip.colorsForRemark(
    remark,
    isHoliday: isHoliday,
    dark: AppTheme.dashIsDark(context),
  );
  return color;
}

/// Display undertime minutes: "X min", "0 min", or "—" for holiday/leave.
String formatUndertimeMinutes(TimeRecord r) {
  if(r.status=='not_tracked') return '—';
  if (r.status == 'holiday' ||
      r.holidayId != null ||
      r.status == 'on_leave' ||
      r.leaveRequestId != null) {
    return '—';
  }
  final m = r.undertimeMinutes ?? 0;
  return m == 0 ? '0 min' : '$m min';
}

/// Badge/chip for attendance remark. Government-style clean styling.
class AttendanceRemarksChip extends StatelessWidget {
  const AttendanceRemarksChip({
    super.key,
    required this.remark,
    this.isHoliday = false,
  });

  final String remark;
  final bool isHoliday;

  @override
  Widget build(BuildContext context) {
    final dark = AppTheme.dashIsDark(context);
    final displayRemark = compactLocatorRemark(remark);
    final (color, bg) = colorsForRemark(
      displayRemark,
      isHoliday: isHoliday,
      dark: dark,
    );
    final chip = Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: color.withValues(alpha: 0.5), width: 1),
      ),
      child: Text(
        displayRemark,
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.w600,
          color: color,
        ),
        overflow: TextOverflow.ellipsis,
      ),
    );
    return displayRemark == remark
        ? chip
        : Tooltip(message: remark, child: chip);
  }

  static (Color color, Color bg) _chipPair(
    Color fg,
    Color lightBg, {
    required bool dark,
  }) => dark
      ? (fg.withValues(alpha: 0.92), fg.withValues(alpha: 0.24))
      : (fg, lightBg);

  static (Color color, Color bg) colorsForRemark(
    String r, {
    bool isHoliday = false,
    bool dark = false,
  }) {
    if (isHoliday) {
      return _chipPair(
        Colors.purple.shade700,
        Colors.purple.shade50,
        dark: dark,
      );
    }
    switch (r) {
      case 'On Time':
        return _chipPair(
          Colors.green.shade800,
          Colors.green.shade50,
          dark: dark,
        );
      case 'Late':
        return _chipPair(Colors.red.shade800, Colors.red.shade50, dark: dark);
      case 'Undertime':
        return _chipPair(
          Colors.orange.shade800,
          Colors.orange.shade50,
          dark: dark,
        );
      case 'Late + Undertime':
        return _chipPair(
          Colors.deepOrange.shade800,
          Colors.deepOrange.shade50,
          dark: dark,
        );
      case 'Absent':
        return _chipPair(
          Colors.orange.shade700,
          Colors.orange.shade50,
          dark: dark,
        );
      case 'Holiday':
        return _chipPair(
          Colors.purple.shade700,
          Colors.purple.shade50,
          dark: dark,
        );
      case 'Leave':
        return _chipPair(Colors.blue.shade700, Colors.blue.shade50, dark: dark);
      case 'Locator / Official Business':
      case 'On Field':
      case 'Pass Slip':
      case 'Work From Home':
      case 'WFH':
        return _chipPair(Colors.teal.shade700, Colors.teal.shade50, dark: dark);
      case 'Incomplete':
        return _chipPair(
          Colors.amber.shade800,
          Colors.amber.shade50,
          dark: dark,
        );
      case 'Invalid Log':
        return _chipPair(Colors.red.shade900, Colors.red.shade100, dark: dark);
      default:
        if (r.toLowerCase().contains('leave')) {
          return _chipPair(
            Colors.blue.shade700,
            Colors.blue.shade50,
            dark: dark,
          );
        }
        return dark
            ? (const Color(0xFFB0B8C4), const Color(0xFF343B4A))
            : (AppTheme.textPrimary, AppTheme.lightGray.withValues(alpha: 0.5));
    }
  }
}
