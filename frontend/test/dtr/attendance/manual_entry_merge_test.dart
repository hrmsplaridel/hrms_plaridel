import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/dtr/attendance/models/time_record.dart';

void main() {
  final date = DateTime(2026, 10, 1);
  DateTime at(int hour) => DateTime(2026, 10, 1, hour);

  final existing = TimeRecord(
    id: 'summary-1',
    userId: 'employee-1',
    recordDate: date,
    timeIn: at(8),
    breakOut: at(12),
    breakIn: at(13),
    status: 'incomplete',
    source: 'system',
  );

  test('adding only a missing punch keeps the punches already saved', () {
    final entry = TimeRecord(
      userId: 'employee-1',
      recordDate: date,
      timeOut: at(17),
      status: 'present',
    );

    final merged = mergeManualEntryIntoExisting(existing: existing, entry: entry);

    expect(merged.id, 'summary-1');
    expect(merged.timeIn, at(8));
    expect(merged.breakOut, at(12));
    expect(merged.breakIn, at(13));
    expect(merged.timeOut, at(17));
  });

  test('a punch entered in the dialog replaces the saved one', () {
    final entry = TimeRecord(
      userId: 'employee-1',
      recordDate: date,
      timeIn: at(7),
      status: 'present',
    );

    final merged = mergeManualEntryIntoExisting(existing: existing, entry: entry);

    expect(merged.timeIn, at(7));
    expect(merged.breakOut, at(12));
    expect(merged.breakIn, at(13));
    expect(merged.timeOut, isNull);
  });
}
