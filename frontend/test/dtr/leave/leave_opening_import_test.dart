import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/features/dtr/leave/presentation/admin/widgets/admin_leave_opening_import_dialog.dart';

void main() {
  setUpAll(() {
    FlutterSecureStorage.setMockInitialValues({});
    ApiClient.instance.init();
  });
  for (final width in [390.0, 1100.0]) {
    testWidgets(
      'import at $width requires valid preview and confirmation; editing clears both',
      (tester) async {
        tester.view.physicalSize = Size(width, 1000);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        ApiClient.instance.dio.interceptors.clear();
        addTearDown(() => ApiClient.instance.dio.interceptors.clear());
        final posts = <Map>[];
        ApiClient.instance.dio.interceptors.add(
          InterceptorsWrapper(
            onRequest: (o, h) {
              posts.add(Map.from(o.data as Map));
              h.resolve(
                Response(
                  requestOptions: o,
                  statusCode: 200,
                  data: {
                    'valid': true,
                    'total': 1,
                    'imported': 0,
                    'rows': [
                      {
                        'row': 2,
                        'employee_number': '3',
                        'employee_name': 'Test Employee',
                        'sick_leave_days': '12',
                        'vacation_leave_days': '10',
                        'qualifying_leave_days': '0',
                        'cutoff_date': '2026-10-31',
                      },
                    ],
                  },
                ),
              );
            },
          ),
        );
        await tester.pumpWidget(
          const MaterialApp(
            home: Scaffold(body: AdminLeaveOpeningImportDialog()),
          ),
        );
        final import = find.widgetWithText(FilledButton, 'Import balances');
        expect(tester.widget<FilledButton>(import).onPressed, isNull);
        await tester.enterText(
          find.byKey(const ValueKey('opening-import-csv')),
          'CSV content',
        );
        await tester.pump();
        await tester.tap(find.text('Validate preview'));
        await tester.pumpAndSettle();
        expect(find.textContaining('Test Employee'), findsOneWidget);
        expect(tester.widget<FilledButton>(import).onPressed, isNull);
        await tester.ensureVisible(find.byType(CheckboxListTile));
        await tester.tap(find.byType(CheckboxListTile));
        await tester.pump();
        expect(tester.widget<FilledButton>(import).onPressed, isNotNull);
        await tester.enterText(
          find.byKey(const ValueKey('opening-import-csv')),
          'Changed CSV',
        );
        await tester.pump();
        expect(tester.widget<FilledButton>(import).onPressed, isNull);
        expect(posts.single['mode'], 'preview');
        expect(tester.takeException(), isNull);
      },
    );
  }
  testWidgets('successful import closes dialog and shows success snackbar', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1100, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    ApiClient.instance.dio.interceptors.clear();
    addTearDown(() => ApiClient.instance.dio.interceptors.clear());
    ApiClient.instance.dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (o, h) {
          final commit = (o.data as Map)['mode'] == 'import';
          h.resolve(
            Response(
              requestOptions: o,
              statusCode: 200,
              data: {
                'valid': true,
                'total': 2,
                'imported': commit ? 2 : 0,
                'rows': [
                  {'row': 2, 'employee_number': '3', 'employee_name': 'A'},
                  {'row': 3, 'employee_number': '4', 'employee_name': 'B'},
                ],
              },
            ),
          );
        },
      ),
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
    await tester.enterText(
      find.byKey(const ValueKey('opening-import-csv')),
      'CSV',
    );
    await tester.pump();
    await tester.tap(find.text('Validate preview'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byType(CheckboxListTile));
    await tester.tap(find.byType(CheckboxListTile));
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, 'Import balances'));
    await tester.pumpAndSettle();
    expect(result, isTrue);
    expect(find.byType(AdminLeaveOpeningImportDialog), findsNothing);
    expect(
      find.text('Imported opening balances for 2 employees.'),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
  });
  testWidgets('preview shows error summary and one card per row', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    ApiClient.instance.dio.interceptors.clear();
    addTearDown(() => ApiClient.instance.dio.interceptors.clear());
    ApiClient.instance.dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (o, h) => h.resolve(
          Response(
            requestOptions: o,
            statusCode: 200,
            data: {
              'valid': false,
              'total': 2,
              'imported': 0,
              'rows': [
                {
                  'row': 2,
                  'employee_number': '2',
                  'employee_name': 'Maria Santos',
                  'cutoff_date': '2026-11-30',
                  'sick_leave_days': '10',
                  'vacation_leave_days': '9',
                  'qualifying_leave_days': '0',
                  'reason': 'Leave card',
                },
                {
                  'row': 3,
                  'employee_number': 'JUAN',
                  'error': 'Enter a valid positive employee number.',
                },
              ],
            },
          ),
        ),
      ),
    );
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: AdminLeaveOpeningImportDialog())),
    );
    await tester.enterText(
      find.byKey(const ValueKey('opening-import-csv')),
      'h\na\nb',
    );
    await tester.pump();
    expect(find.text('2 data rows · max 200'), findsOneWidget);
    await tester.tap(find.text('Validate preview'));
    await tester.pumpAndSettle();
    expect(find.text('1 of 2 rows need fixes. No changes saved.'), findsOne);
    expect(find.byKey(const ValueKey('opening-import-row-2')), findsOne);
    expect(find.byKey(const ValueKey('opening-import-row-3')), findsOne);
    expect(find.text('Source: Leave card'), findsOne);
    expect(tester.takeException(), isNull);
  });
  testWidgets('invalid preview shows row errors and keeps import disabled', (
    tester,
  ) async {
    ApiClient.instance.dio.interceptors.clear();
    addTearDown(() => ApiClient.instance.dio.interceptors.clear());
    ApiClient.instance.dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (o, h) {
          h.resolve(
            Response(
              requestOptions: o,
              statusCode: 200,
              data: {
                'valid': false,
                'total': 1,
                'imported': 0,
                'rows': [
                  {
                    'row': 2,
                    'employee_number': '3',
                    'error': 'Opening balances are already recorded.',
                  },
                ],
              },
            ),
          );
        },
      ),
    );
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: AdminLeaveOpeningImportDialog())),
    );
    await tester.enterText(
      find.byKey(const ValueKey('opening-import-csv')),
      'CSV',
    );
    await tester.pump();
    await tester.tap(find.text('Validate preview'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('Opening balances are already recorded.'),
      findsOneWidget,
    );
    expect(
      tester.widget<CheckboxListTile>(find.byType(CheckboxListTile)).onChanged,
      isNull,
    );
    expect(
      tester
          .widget<FilledButton>(
            find.widgetWithText(FilledButton, 'Import balances'),
          )
          .onPressed,
      isNull,
    );
    expect(tester.takeException(), isNull);
  });
}
