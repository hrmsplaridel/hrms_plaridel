import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/features/dtr/leave/presentation/admin/widgets/admin_leave_opening_import_dialog.dart';

Map<String, dynamic> _employee({
  String number = '24',
  String name = 'Lorna Villamor',
  String mode = 'opening',
  int lines = 16,
  String? error,
}) => {
  'employee_number': number,
  'employee_name': name,
  'mode': mode,
  'cutoff_date': '2026-11-30',
  'vacation_leave_days': '46.125',
  'sick_leave_days': '58.750',
  'qualifying_leave_days': '8.000',
  'lines': lines,
  'error': error,
};

/// Answers every request with [body] (or [bodyFor] when given) and records it.
List<RequestOptions> _mockApi(
  WidgetTester tester, {
  Map<String, dynamic>? body,
  Map<String, dynamic> Function(RequestOptions)? bodyFor,
  double width = 1100,
  double height = 1000,
}) {
  tester.view.physicalSize = Size(width, height);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  ApiClient.instance.dio.interceptors.clear();
  addTearDown(() => ApiClient.instance.dio.interceptors.clear());
  final requests = <RequestOptions>[];
  ApiClient.instance.dio.interceptors.add(
    InterceptorsWrapper(
      onRequest: (o, h) {
        requests.add(o);
        h.resolve(
          Response(
            requestOptions: o,
            statusCode: 200,
            data: bodyFor?.call(o) ?? body,
          ),
        );
      },
    ),
  );
  return requests;
}

Future<void> _preview(
  WidgetTester tester, [
  String csv = '$paperCardImportHeader\n24',
]) async {
  await tester.enterText(find.byKey(const ValueKey('opening-import-csv')), csv);
  await tester.pump();
  await tester.tap(find.text('Validate preview'));
  await tester.pumpAndSettle();
}

FilledButton _importButton(WidgetTester tester) => tester.widget<FilledButton>(
  find.widgetWithText(FilledButton, 'Import leave cards'),
);

void main() {
  setUpAll(() {
    FlutterSecureStorage.setMockInitialValues({});
    ApiClient.instance.init();
  });

  test('template header is the paper leave card layout', () {
    expect(
      paperCardImportHeader,
      'employee_number,period_from,period_to,particulars,vl_earned,vl_used,vl_without_pay,vl_balance,sl_earned,sl_used,sl_without_pay,sl_balance,qualifying_leave_days',
    );
  });

  for (final width in [390.0, 1100.0]) {
    testWidgets(
      'import at $width requires valid preview and confirmation; editing clears both',
      (tester) async {
        final requests = _mockApi(
          tester,
          width: width,
          body: {
            'valid': true,
            'total': 1,
            'imported': 0,
            'history_imported': 0,
            'employees': [_employee()],
            'line_errors': [],
          },
        );
        await tester.pumpWidget(
          const MaterialApp(
            home: Scaffold(body: AdminLeaveOpeningImportDialog()),
          ),
        );
        expect(find.text('Download template'), findsOneWidget);
        expect(find.text('Upload CSV or Excel'), findsOneWidget);
        expect(_importButton(tester).onPressed, isNull);
        await _preview(tester);
        expect(
          (requests.single.data as Map)['csv'],
          startsWith('employee_number,period_from'),
        );
        expect((requests.single.data as Map)['mode'], 'preview');
        expect(find.textContaining('Lorna Villamor'), findsOneWidget);
        expect(find.textContaining('New opening balance'), findsOneWidget);
        expect(find.textContaining('VL 46.125 · SL 58.750'), findsOneWidget);
        expect(_importButton(tester).onPressed, isNull);
        await tester.ensureVisible(find.byType(CheckboxListTile));
        await tester.tap(find.byType(CheckboxListTile));
        await tester.pump();
        expect(_importButton(tester).onPressed, isNotNull);
        await tester.enterText(
          find.byKey(const ValueKey('opening-import-csv')),
          '$paperCardImportHeader\nChanged',
        );
        await tester.pump();
        expect(_importButton(tester).onPressed, isNull);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('employees with a recorded balance are shown as history only', (
    tester,
  ) async {
    _mockApi(
      tester,
      body: {
        'valid': true,
        'employees': [_employee(mode: 'history')],
        'line_errors': [],
      },
    );
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: AdminLeaveOpeningImportDialog())),
    );
    await _preview(tester);
    expect(
      find.textContaining('Adds history to the recorded balance'),
      findsOneWidget,
    );
  });

  testWidgets('successful import closes dialog and shows success snackbar', (
    tester,
  ) async {
    _mockApi(
      tester,
      bodyFor: (o) {
        final commit = (o.data as Map)['mode'] == 'import';
        return {
          'valid': true,
          'imported': commit ? 2 : 0,
          'history_imported': commit ? 16 : 0,
          'employees': [
            _employee(),
            _employee(number: '25', name: 'Arnel Cabrera', lines: 1),
          ],
          'line_errors': [],
        };
      },
    );
    bool? result;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () async => result = await showDialog<bool>(
                context: context,
                builder: (_) => const AdminLeaveOpeningImportDialog(),
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await _preview(tester);
    await tester.ensureVisible(find.byType(CheckboxListTile));
    await tester.tap(find.byType(CheckboxListTile));
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, 'Import leave cards'));
    await tester.pumpAndSettle();
    expect(result, isTrue);
    expect(find.byType(AdminLeaveOpeningImportDialog), findsNothing);
    expect(
      find.text('Imported 2 opening balances and 16 leave card lines.'),
      findsOneWidget,
    );
  });

  testWidgets('line errors are listed and keep import disabled', (
    tester,
  ) async {
    _mockApi(
      tester,
      width: 360,
      height: 800,
      body: {
        'valid': false,
        'employees': [
          _employee(error: 'Fix the listed lines on this leave card.'),
          _employee(
            number: '99',
            name: '',
            lines: 1,
            error: 'Employee number not found or not unique.',
          ),
        ],
        'line_errors': [
          {
            'row': 6,
            'employee_number': '24',
            'particulars': 'Vacation leave',
            'error':
                'VL balance should be 41.250 (44.250 + 0.000 − 3.000), not 42.250.',
          },
        ],
      },
    );
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: AdminLeaveOpeningImportDialog())),
    );
    await tester.enterText(
      find.byKey(const ValueKey('opening-import-csv')),
      '$paperCardImportHeader\na\nb',
    );
    await tester.pump();
    expect(find.text('2 card lines · max 3000'), findsOneWidget);
    await tester.tap(find.text('Validate preview'));
    await tester.pumpAndSettle();
    expect(
      find.text('2 of 2 employees need fixes. No changes saved.'),
      findsOneWidget,
    );
    expect(find.textContaining('should be 41.250'), findsOneWidget);
    expect(find.textContaining('not found or not unique'), findsOneWidget);
    expect(
      tester.widget<CheckboxListTile>(find.byType(CheckboxListTile)).onChanged,
      isNull,
    );
    expect(_importButton(tester).onPressed, isNull);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a rejected import shows the server details', (tester) async {
    tester.view.physicalSize = const Size(1100, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    ApiClient.instance.dio.interceptors.clear();
    addTearDown(() => ApiClient.instance.dio.interceptors.clear());
    ApiClient.instance.dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (o, h) => h.reject(
          DioException(
            requestOptions: o,
            response: Response(
              requestOptions: o,
              statusCode: 422,
              data: {
                'error': 'Import rejected. Fix the listed leave cards.',
                'employees': [_employee(error: 'The card ends 2026-11-28.')],
                'line_errors': [],
              },
            ),
            type: DioExceptionType.badResponse,
          ),
        ),
      ),
    );
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: AdminLeaveOpeningImportDialog())),
    );
    await _preview(tester);
    expect(find.textContaining('The card ends 2026-11-28.'), findsOneWidget);
    expect(_importButton(tester).onPressed, isNull);
  });

  testWidgets('a CSV with other columns is stopped before it is sent', (
    tester,
  ) async {
    final requests = _mockApi(tester, body: {'valid': true});
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: AdminLeaveOpeningImportDialog())),
    );
    await _preview(
      tester,
      'employee_number,cutoff_date,sick_leave_days,vacation_leave_days,qualifying_leave_days,reason\n1,2026-11-30,1,1,0,Card',
    );
    expect(requests, isEmpty);
    expect(find.textContaining('Use the leave card template'), findsOneWidget);
  });
}
