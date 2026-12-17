import 'package:excel/excel.dart';

/// One row per line of the employee's paper leave card, in card order.
const paperCardImportHeader =
    'employee_number,period_from,period_to,particulars,vl_earned,vl_used,vl_without_pay,vl_balance,sl_earned,sl_used,sl_without_pay,sl_balance,qualifying_leave_days';
const _labels = [
  'Employee No.',
  'Period From',
  'Period To',
  'Particulars',
  'VL Earned',
  'VL Used (with pay)',
  'VL Without Pay',
  'VL Balance',
  'SL Earned',
  'SL Used (with pay)',
  'SL Without Pay',
  'SL Balance',
  'Mandatory Leave Days',
];
const _cardSheet = 'Leave cards';
const _formattedLines = 500;
const _guideSheet = 'How to fill';
final _keys = paperCardImportHeader.split(',');

CellStyle _style({
  required String background,
  String font = 'FF1F1F1F',
  bool bold = true,
}) => CellStyle(
  bold: bold,
  fontColorHex: ExcelColor.fromHexString(font),
  backgroundColorHex: ExcelColor.fromHexString(background),
  horizontalAlign: HorizontalAlign.Center,
  verticalAlign: VerticalAlign.Center,
  leftBorder: Border(borderStyle: BorderStyle.Thin),
  rightBorder: Border(borderStyle: BorderStyle.Thin),
  topBorder: Border(borderStyle: BorderStyle.Thin),
  bottomBorder: Border(borderStyle: BorderStyle.Thin),
);

/// Excel template: friendly labels, the exact column row the importer reads,
/// and a guide sheet. No example data on the import sheet, so nothing sample
/// can be imported by mistake.
List<int> buildLeaveCardImportTemplate() {
  final excel = Excel.createExcel();
  excel.rename(excel.getDefaultSheet() ?? 'Sheet1', _cardSheet);
  final sheet = excel[_cardSheet];
  final labelStyle = _style(background: 'FFE85D04', font: 'FFFFFFFF');
  final keyStyle = _style(background: 'FFFDE3D0', font: 'FF7A3000');
  for (var c = 0; c < _keys.length; c++) {
    sheet.updateCell(
      CellIndex.indexByColumnRow(columnIndex: c, rowIndex: 0),
      TextCellValue(_labels[c]),
      cellStyle: labelStyle,
    );
    sheet.updateCell(
      CellIndex.indexByColumnRow(columnIndex: c, rowIndex: 1),
      TextCellValue(_keys[c]),
      cellStyle: keyStyle,
    );
    sheet.setColumnAutoFit(c);
  }
  sheet.setRowHeight(0, 24);
  // Pre-format the data area so 0.125 shows as 0.125 (not 0.13) and dates
  // look the same on every computer. Empty cells: nothing is imported.
  final days = CellStyle(
    numberFormat: NumFormat.custom(formatCode: '0.000'),
    horizontalAlign: HorizontalAlign.Right,
  );
  final date = CellStyle(
    numberFormat: NumFormat.custom(formatCode: 'yyyy-mm-dd'),
    horizontalAlign: HorizontalAlign.Center,
  );
  for (var r = 2; r < 2 + _formattedLines; r++) {
    for (var c = 1; c < _keys.length; c++) {
      final style = c <= 2
          ? date
          : c == 3
          ? null
          : days;
      if (style == null) continue;
      sheet.updateCell(
        CellIndex.indexByColumnRow(columnIndex: c, rowIndex: r),
        null,
        cellStyle: style,
      );
    }
  }
  sheet.setColumnWidth(1, 13);
  sheet.setColumnWidth(2, 13);
  sheet.setColumnWidth(3, 45);

  final guide = excel[_guideSheet];
  final title = CellStyle(bold: true, fontSize: 14);
  final bold = CellStyle(bold: true);
  final rows = <(String, CellStyle?)>[
    ('How to fill the leave card import', title),
    ('', null),
    (
      'Copy each employee’s paper leave card into the "Leave cards" sheet, one row per card line, in card order.',
      null,
    ),
    ('Keep rows 1 and 2 as they are. Start typing on row 3.', bold),
    ('', null),
    (
      '1. First line of each employee: the balance forward. Fill in only VL Balance and SL Balance.',
      null,
    ),
    (
      '   If you only know the final balance, this one line dated the cutoff is enough.',
      null,
    ),
    (
      '2. Each later line: days earned / used, and the balance after the line.',
      null,
    ),
    (
      '   Balance = previous balance + earned − used. A balance formula (for example =H3+E4-F4) is fine.',
      null,
    ),
    (
      '3. Last line: ends on the cutoff, the last day of a completed month (for example 2026-11-30).',
      null,
    ),
    ('   Its VL and SL balances become the opening balance.', null),
    (
      '4. Mandatory Leave Days: only on Vacation / Forced Leave lines, the days that count toward the 5-day mandatory leave.',
      null,
    ),
    (
      '5. Dates as dates or as text YYYY-MM-DD. Days up to 3 decimals (for example 1.250).',
      null,
    ),
    (
      '6. Save, then use Upload in the Import opening balances dialog. CSV and Excel files are both accepted.',
      null,
    ),
    ('', null),
    ('Example (do not paste into the Leave cards sheet as-is):', bold),
  ];
  for (final (i, (text, style)) in rows.indexed) {
    guide.updateCell(
      CellIndex.indexByColumnRow(columnIndex: 0, rowIndex: i),
      TextCellValue(text),
      cellStyle: style,
    );
  }
  const example = [
    [
      '24',
      '2026-01-01',
      '2026-01-01',
      'Balance forward',
      '',
      '',
      '',
      '40.500',
      '',
      '',
      '',
      '50.000',
      '',
    ],
    [
      '24',
      '2026-01-01',
      '2026-01-31',
      'Monthly earning',
      '1.250',
      '',
      '',
      '41.750',
      '1.250',
      '',
      '',
      '51.250',
      '',
    ],
    [
      '24',
      '2026-03-09',
      '2026-03-11',
      'Vacation leave',
      '',
      '3.000',
      '',
      '38.750',
      '',
      '',
      '',
      '51.250',
      '3',
    ],
  ];
  final start = rows.length;
  for (var c = 0; c < _keys.length; c++) {
    guide.updateCell(
      CellIndex.indexByColumnRow(columnIndex: c, rowIndex: start),
      TextCellValue(_labels[c]),
      cellStyle: labelStyle,
    );
    for (final (r, values) in example.indexed) {
      guide.updateCell(
        CellIndex.indexByColumnRow(columnIndex: c, rowIndex: start + 1 + r),
        TextCellValue(values[c]),
      );
    }
  }
  guide.setColumnWidth(0, 16);
  for (var c = 1; c < _keys.length; c++) {
    guide.setColumnAutoFit(c);
  }
  excel.setDefaultSheet(_cardSheet);
  return excel.encode()!;
}

String _two(int v) => v.toString().padLeft(2, '0');

/// Reads a filled template and returns the paper card CSV the importer expects.
/// Throws [FormatException] with an HR-readable message.
String leaveCardCsvFromXlsx(List<int> bytes) {
  final Excel excel;
  try {
    excel = Excel.decodeBytes(bytes);
  } catch (_) {
    throw const FormatException('Upload a valid Excel (.xlsx) or CSV file.');
  }
  final names = [
    if (excel.tables.containsKey(_cardSheet)) _cardSheet,
    ...excel.tables.keys.where((n) => n != _cardSheet && n != _guideSheet),
  ];
  for (final name in names) {
    final sheet = excel.tables[name]!;
    final header = _headerRow(sheet);
    if (header == null) continue;
    return _toCsv(sheet, header);
  }
  throw const FormatException(
    'Use the leave card template: the column names row (employee_number, period_from, …) was not found.',
  );
}

int? _headerRow(Sheet sheet) {
  for (var r = 0; r < sheet.maxRows && r < 20; r++) {
    final cells = sheet.row(r);
    final values = [
      for (var c = 0; c < _keys.length; c++)
        c < cells.length
            ? (cells[c]?.value?.toString() ?? '').trim().toLowerCase()
            : '',
    ];
    if (values.join(',') == paperCardImportHeader) return r;
  }
  return null;
}

String _toCsv(Sheet sheet, int headerRow) {
  final out = [paperCardImportHeader];
  final vlBalance = _keys.indexOf('vl_balance');
  final slBalance = _keys.indexOf('sl_balance');
  final previous = <String, Map<int, int>>{};
  for (var r = headerRow + 1; r < sheet.maxRows; r++) {
    final cells = sheet.row(r);
    CellValue? cell(int c) => c < cells.length ? cells[c]?.value : null;
    final values = List.generate(_keys.length, (c) => _text(cell(c), c));
    if (values.every((v) => v == null || v.isEmpty)) continue;
    final employee = values[0] ?? '';
    // Balance formulas cannot be read back from the file: recompute them.
    for (final (col, earned, used) in [
      (vlBalance, vlBalance - 3, vlBalance - 2),
      (slBalance, slBalance - 3, slBalance - 2),
    ]) {
      if (values[col] != null) continue;
      final before = previous[employee]?[col];
      if (before == null) {
        throw FormatException(
          'Excel row ${r + 1}: type the ${_keys[col]} of the first line as a number, not a formula.',
        );
      }
      final change = _units(values[earned]) - _units(values[used]);
      values[col] = _days(before + change);
    }
    for (final (c, value) in values.indexed) {
      if (value == null) {
        throw FormatException(
          'Excel row ${r + 1}, column ${_keys[c]} uses a formula. Copy the sheet and paste values only, then upload again.',
        );
      }
    }
    previous[employee] = {
      vlBalance: _units(values[vlBalance]),
      slBalance: _units(values[slBalance]),
    };
    out.add(values.map((v) => _quote(v!)).join(','));
  }
  return '${out.join('\r\n')}\r\n';
}

/// Null means a formula the converter cannot evaluate.
String? _text(CellValue? value, int column) => switch (value) {
  null => '',
  FormulaCellValue() => null,
  IntCellValue(:final value) => '$value',
  DoubleCellValue(:final value) => _number(value, column),
  DateCellValue(:final year, :final month, :final day) =>
    '$year-${_two(month)}-${_two(day)}',
  DateTimeCellValue(:final year, :final month, :final day) =>
    '$year-${_two(month)}-${_two(day)}',
  _ => value.toString().trim(),
};

String _number(double value, int column) {
  if (column == 0 && value == value.roundToDouble()) {
    return value.toInt().toString();
  }
  final thousandths = value * 1000;
  // Exact to three decimals: format; otherwise pass it on so the import
  // reports the extra decimals instead of silently rounding.
  return (thousandths - thousandths.round()).abs() < 1e-6
      ? (thousandths.round() / 1000).toStringAsFixed(3)
      : value.toString();
}

int _units(String? text) => ((double.tryParse(text ?? '') ?? 0) * 1000).round();

String _days(int units) => (units / 1000).toStringAsFixed(3);

String _quote(String value) => RegExp(r'[",\r\n]').hasMatch(value)
    ? '"${value.replaceAll('"', '""')}"'
    : value;
