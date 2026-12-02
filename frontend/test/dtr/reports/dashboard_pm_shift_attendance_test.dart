import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/dtr/attendance/models/time_record.dart';
import 'package:hrms_plaridel/features/dtr/reports/data/dtr_dashboard_analytics_logic.dart';

// PM-only shifts clock in with PM In and never have an AM In; the dashboard
// must still count them as present.
void main() {
  final today = DateTime(2026, 10, 15);
  DateTime at(int hour) => DateTime(2026, 10, 15, hour);

  final pmShiftRecord = TimeRecord(
    userId: 'pm-employee',
    recordDate: today,
    breakIn: at(13),
    timeOut: at(17),
    status: 'present',
    employeeName: 'Ben',
  );

  test('a PM-shift employee with PM In counts as present in the trend', () {
    final snapshot = computeDashboardAnalytics(
      records: [pmShiftRecord],
      userIdToDepartment: const {},
      windowEnd: today,
    );

    expect(snapshot.presentByDay.last, 1);
  });

  test('a PM-shift employee shows as Present in recent activity', () {
    final snapshot = computeDashboardAnalytics(
      records: [pmShiftRecord],
      userIdToDepartment: const {},
      windowEnd: today,
    );

    expect(snapshot.recentRows.single.status, 'Present');
  });

  test('a record without an employee name shows a dash instead of crashing', () {
    final snapshot = computeDashboardAnalytics(
      records: [
        TimeRecord(userId: 'e', recordDate: today, timeIn: at(8), status: 'present'),
      ],
      userIdToDepartment: const {},
      windowEnd: today,
    );

    expect(snapshot.recentRows.single.employeeName, '—');
  });

  test('a day with no arrival punch is not counted as present', () {
    final snapshot = computeDashboardAnalytics(
      records: [
        TimeRecord(
          userId: 'e',
          recordDate: today,
          timeOut: at(17),
          status: 'present',
          employeeName: 'Ana',
        ),
      ],
      userIdToDepartment: const {},
      windowEnd: today,
    );

    expect(snapshot.presentByDay.last, 0);
  });
}
