import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/dtr/attendance/models/time_record.dart';
import 'package:hrms_plaridel/features/dtr/attendance/presentation/widgets/attendance_display.dart';

DateTime _utc(int h, int m) => DateTime.utc(2026, 12, 9, h - 8, m);

TimeRecord _record({
  String mode = 'auto',
  DateTime? timeIn,
  DateTime? breakOut,
  DateTime? breakIn,
  DateTime? timeOut,
}) => TimeRecord(
  userId: 'u1',
  recordDate: DateTime(2026, 12, 9),
  shiftPunchMode: mode,
  timeIn: timeIn,
  breakOut: breakOut,
  breakIn: breakIn,
  timeOut: timeOut,
);

void main() {
  group('isShiftPunchComplete', () {
    test('PM-only shift is complete with PM In and PM Out', () {
      final r = _record(mode: 'pm_only', breakIn: _utc(13, 0), timeOut: _utc(17, 0));
      expect(isShiftPunchComplete(r), isTrue);
    });

    test('AM-only shift is complete with AM In and AM Out', () {
      final r = _record(mode: 'am_only', timeIn: _utc(8, 0), breakOut: _utc(12, 0));
      expect(isShiftPunchComplete(r), isTrue);
    });

    test('single-session shift is complete with one in and one out', () {
      final r = _record(
        mode: 'single_session',
        timeIn: _utc(8, 0),
        timeOut: _utc(17, 0),
      );
      expect(isShiftPunchComplete(r), isTrue);
    });

    test('full-day shift still needs all four punches', () {
      final r = _record(mode: 'full_day', timeIn: _utc(8, 0), breakOut: _utc(12, 0));
      expect(isShiftPunchComplete(r), isFalse);
    });
  });

  group('todayPunchSummary', () {
    test('PM-only shift does not show AM as absent', () {
      final r = _record(mode: 'pm_only', breakIn: _utc(13, 0), timeOut: _utc(17, 0));
      final text = todayPunchSummary(r)!;
      expect(text, isNot(contains('Absent')));
      expect(text, contains('PM In'));
      expect(text, contains('PM Out'));
    });

    test('AM-only shift shows only AM punches', () {
      final r = _record(mode: 'am_only', timeIn: _utc(8, 0));
      final text = todayPunchSummary(r)!;
      expect(text, contains('AM In'));
      expect(text, isNot(contains('PM')));
    });

    test('single-session shift shows In and Out', () {
      final r = _record(mode: 'single_session', breakIn: _utc(9, 0));
      final text = todayPunchSummary(r)!;
      expect(text, startsWith('In:'));
      expect(text, contains('Out:'));
    });

    test('full-day shift keeps the four-punch line', () {
      final r = _record(mode: 'full_day', timeIn: _utc(8, 0));
      expect(todayPunchSummary(r), contains('PM Out'));
    });

    test('no punches yet returns null', () {
      expect(todayPunchSummary(_record(mode: 'pm_only')), isNull);
    });
  });
}
