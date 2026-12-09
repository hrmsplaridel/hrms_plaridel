import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/dashboard/presentation/employee/shared/widgets/attendance_overview/attendance_overview_data.dart';
import 'package:hrms_plaridel/features/dtr/attendance/models/time_record.dart';

// The backend returns an "Absent" row for every missed working day, so the
// overview must not invent absences for past days it has no row for (rest
// days, days before assignment) or for days before attendance tracking.
void main() {
  // Monday Oct 12 2026; "now" is later that month.
  final now = DateTime(2026, 10, 20, 9);

  MonthlyAttendanceSummary summarize(List<TimeRecord> records) =>
      aggregateMonthlyAttendance(
        records: records,
        year: 2026,
        month: 10,
        now: now,
        todayShiftEndMinutes: 17 * 60,
      );

  TimeRecord row(int day, {required String status, String? remark}) =>
      TimeRecord(
        userId: 'employee',
        recordDate: DateTime(2026, 10, day),
        status: status,
        attendanceRemark: remark,
      );

  test('a past weekday without a record (rest day) is not an absence', () {
    // Only Tuesday Oct 13 is a scheduled, missed working day.
    final summary = summarize([row(13, status: 'absent', remark: 'Absent')]);

    expect(summary.absent, 1);
  });

  test('a day before attendance tracking started is not an absence', () {
    final summary = summarize([
      row(1, status: 'not_tracked', remark: 'Not tracked'),
      row(2, status: 'not_tracked', remark: 'Not tracked'),
    ]);

    expect(summary.absent, 0);
    expect(summary.daysSkippedHoliday, 0);
  });

  test('a backend absent row is still counted as an absence', () {
    final summary = summarize([row(14, status: 'absent', remark: 'Absent')]);

    expect(summary.absent, 1);
  });
}
