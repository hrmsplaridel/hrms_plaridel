import 'package:excel/excel.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/dtr/leave/utils/leave_card_import_workbook.dart';

/// Fills the downloaded template's data rows (from row 3) and returns the file.
List<int> filled(List<List<CellValue?>> rows, {String sheet = 'Leave cards'}) {
  final excel = Excel.decodeBytes(buildLeaveCardImportTemplate());
  if (sheet != 'Leave cards') excel.rename('Leave cards', sheet);
  for (final (r, row) in rows.indexed) {
    for (final (c, value) in row.indexed) {
      excel[sheet].updateCell(
        CellIndex.indexByColumnRow(columnIndex: c, rowIndex: r + 2),
        value,
      );
    }
  }
  return excel.encode()!;
}

List<CellValue?> line(
  int employee,
  DateCellValue from,
  DateCellValue to,
  String particulars, {
  CellValue? vlEarned,
  CellValue? vlUsed,
  CellValue? vlBalance,
  CellValue? slEarned,
  CellValue? slBalance,
  CellValue? qualifying,
}) => [
  IntCellValue(employee),
  from,
  to,
  TextCellValue(particulars),
  vlEarned,
  vlUsed,
  null,
  vlBalance,
  slEarned,
  null,
  null,
  slBalance,
  qualifying,
];

DateCellValue d(int month, int day) =>
    DateCellValue(year: 2026, month: month, day: day);

void main() {
  test('template has styled labels, the exact column row and a guide', () {
    final excel = Excel.decodeBytes(buildLeaveCardImportTemplate());
    expect(excel.tables.keys, containsAll(['Leave cards', 'How to fill']));
    final sheet = excel['Leave cards'];
    final labels = sheet.row(0);
    final keys = sheet.row(1).map((c) => c?.value.toString()).toList();
    expect(keys.join(','), paperCardImportHeader);
    expect(labels.first?.value.toString(), 'Employee No.');
    expect(labels.first?.cellStyle?.isBold, isTrue);
    expect(labels.first?.cellStyle?.backgroundColor.colorHex, isNot('none'));
    expect(sheet.row(1).first?.cellStyle?.isBold, isTrue);
    final firstData = sheet.row(2);
    expect(
      firstData.every((c) => c?.value == null),
      isTrue,
      reason: 'no example rows that could be imported',
    );
    String? format(int row, int column) =>
        sheet.row(row)[column]?.cellStyle?.numberFormat.formatCode;
    for (final column in [4, 5, 6, 7, 8, 9, 10, 11, 12]) {
      expect(format(2, column), '0.000', reason: 'column $column');
    }
    expect(format(2, 1), 'yyyy-mm-dd');
    expect(format(2, 2), 'yyyy-mm-dd');
    expect(format(501, 4), '0.000', reason: 'formatted for 500 lines');
    expect(sheet.getColumnWidth(3), greaterThanOrEqualTo(40));
  });

  test('filled workbook converts to the paper card CSV', () {
    final csv = leaveCardCsvFromXlsx(
      filled([
        line(
          24,
          d(1, 1),
          d(1, 1),
          'Balance forward',
          vlBalance: const DoubleCellValue(40.5),
          slBalance: IntCellValue(50),
        ),
        line(
          24,
          d(3, 9),
          d(3, 11),
          'Vacation leave, 3 days',
          vlUsed: IntCellValue(3),
          vlBalance: const DoubleCellValue(37.5),
          slBalance: IntCellValue(50),
          qualifying: IntCellValue(3),
        ),
        [],
      ]),
    );
    expect(csv.split('\r\n'), [
      paperCardImportHeader,
      '24,2026-01-01,2026-01-01,Balance forward,,,,40.500,,,,50,',
      '24,2026-03-09,2026-03-11,"Vacation leave, 3 days",,3,,37.500,,,,50,3',
      '',
    ]);
  });

  test('balance formulas are recomputed from the previous line', () {
    final csv = leaveCardCsvFromXlsx(
      filled([
        line(
          24,
          d(1, 1),
          d(1, 1),
          'Balance forward',
          vlBalance: const DoubleCellValue(40.5),
          slBalance: IntCellValue(50),
        ),
        line(
          24,
          d(1, 1),
          d(1, 31),
          'Monthly earning',
          vlEarned: const DoubleCellValue(1.25),
          vlBalance: FormulaCellValue('H3+E4-F4'),
          slEarned: const DoubleCellValue(1.25),
          slBalance: FormulaCellValue('L3+I4-J4'),
        ),
      ]),
    );
    expect(csv, contains('Monthly earning,1.250,,,41.750,1.250,,,51.250,'));
  });

  test('formulas outside the balance columns must be pasted as values', () {
    expect(
      () => leaveCardCsvFromXlsx(
        filled([
          line(
            24,
            d(1, 1),
            d(1, 1),
            'Balance forward',
            vlBalance: const DoubleCellValue(40.5),
            slBalance: IntCellValue(50),
          ),
          line(
            24,
            d(1, 1),
            d(1, 31),
            'Monthly earning',
            vlEarned: FormulaCellValue('15/12'),
            vlBalance: const DoubleCellValue(41.75),
            slBalance: IntCellValue(50),
          ),
        ]),
      ),
      throwsA(
        isA<FormatException>().having(
          (e) => e.message,
          'message',
          allOf(contains('row 4'), contains('vl_earned'), contains('values')),
        ),
      ),
    );
  });

  test('a first-line balance formula cannot be computed', () {
    expect(
      () => leaveCardCsvFromXlsx(
        filled([
          line(
            24,
            d(1, 1),
            d(1, 1),
            'Balance forward',
            vlBalance: FormulaCellValue('40+0.5'),
            slBalance: IntCellValue(50),
          ),
        ]),
      ),
      throwsA(isA<FormatException>()),
    );
  });

  test(
    'a renamed sheet still works; a workbook without the columns does not',
    () {
      final csv = leaveCardCsvFromXlsx(
        filled([
          line(
            25,
            d(11, 30),
            d(11, 30),
            'Balance',
            vlBalance: const DoubleCellValue(1.167),
            slBalance: const DoubleCellValue(1.167),
          ),
        ], sheet: 'HR cards'),
      );
      expect(
        csv,
        contains('25,2026-11-30,2026-11-30,Balance,,,,1.167,,,,1.167,'),
      );
      final other = Excel.createExcel();
      other['Sheet1'].appendRow([TextCellValue('name'), TextCellValue('days')]);
      expect(
        () => leaveCardCsvFromXlsx(other.encode()!),
        throwsA(
          isA<FormatException>().having(
            (e) => e.message,
            'message',
            contains('leave card template'),
          ),
        ),
      );
    },
  );
}
