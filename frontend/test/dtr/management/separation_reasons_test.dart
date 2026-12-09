import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/features/dtr/management/employees/data/employment_status_options.dart';
import 'package:hrms_plaridel/features/dtr/management/employees/widgets/separation_reasons_dialog.dart';

Map<String, dynamic> _status(
  String code,
  String label, {
  String kind = 'separation',
  bool allowsReturn = true,
  bool enabled = true,
}) => {
  'code': code,
  'label': label,
  'kind': kind,
  'allows_return': allowsReturn,
  'is_enabled': enabled,
  'sort_order': 0,
};

void main() {
  final requests = <RequestOptions>[];
  late List<Map<String, dynamic>> statuses;
  bool failList = false;

  setUpAll(() => ApiClient.instance.init());
  setUp(() {
    requests.clear();
    failList = false;
    statuses = [
      _status('active', 'Active', kind: 'active'),
      _status('inactive', 'Inactive', kind: 'inactive'),
      _status('resigned', 'Resigned'),
      _status('deceased', 'Deceased', allowsReturn: false),
      _status('awol', 'AWOL', enabled: false),
    ];
    for (var i = 0; i < statuses.length; i++) {
      statuses[i]['sort_order'] = i * 10;
    }
    EmploymentStatusCatalog.resetForTest();
    ApiClient.instance.dio.interceptors.clear();
    ApiClient.instance.dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          requests.add(options);
          if (options.method == 'GET') {
            if (failList) {
              return handler.reject(
                DioException(requestOptions: options, message: 'offline'),
              );
            }
            return handler.resolve(
              Response(requestOptions: options, statusCode: 200, data: statuses),
            );
          }
          final body = Map<String, dynamic>.from(options.data as Map);
          if (options.method == 'POST') {
            final created = _status(
              'dropped_from_rolls',
              body['label'] as String,
              allowsReturn: body['allows_return'] as bool,
            );
            created['sort_order'] = 100;
            statuses.add(created);
            return handler.resolve(
              Response(requestOptions: options, statusCode: 201, data: created),
            );
          }
          final code = options.path.split('/').last;
          final row = statuses.firstWhere((s) => s['code'] == code);
          row.addAll(body);
          handler.resolve(
            Response(requestOptions: options, statusCode: 200, data: row),
          );
        },
      ),
    );
  });
  tearDown(() => ApiClient.instance.dio.interceptors.clear());

  group('EmploymentStatusCatalog', () {
    test('built-in reasons are available before loading', () {
      expect(EmploymentStatusCatalog.labelFor('contract_expired'), 'Contract expired');
      expect(EmploymentStatusCatalog.allowsReturn('deceased'), isFalse);
      expect(
        EmploymentStatusCatalog.selectableSeparationReasons().map((s) => s.code),
        ['resigned', 'retired', 'terminated', 'deceased', 'contract_expired'],
      );
    });

    test('loads reasons from the server and hides disabled ones', () async {
      await EmploymentStatusCatalog.load();
      expect(EmploymentStatusCatalog.labelFor('awol'), 'AWOL');
      expect(
        EmploymentStatusCatalog.selectableSeparationReasons().map((s) => s.code),
        ['resigned', 'deceased'],
      );
      // A disabled reason stays listed for an employee who already has it.
      expect(
        EmploymentStatusCatalog.selectableSeparationReasons(keep: 'awol')
            .map((s) => s.code),
        ['resigned', 'deceased', 'awol'],
      );
    });

    test('keeps the built-in reasons when loading fails', () async {
      failList = true;
      await EmploymentStatusCatalog.load();
      expect(EmploymentStatusCatalog.labelFor('retired'), 'Retired');
    });

    test('unknown codes get a readable label and count as separations', () {
      expect(EmploymentStatusCatalog.labelFor('end_of_term'), 'End of term');
      expect(isSeparationEmploymentStatus('end_of_term'), isTrue);
      expect(isSeparationEmploymentStatus('active'), isFalse);
      expect(isSeparationEmploymentStatus('inactive'), isFalse);
      expect(isSeparationEmploymentStatus(null), isFalse);
    });
  });

  Future<void> openDialog(WidgetTester tester, double width) async {
    tester.view.physicalSize = Size(width, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => showSeparationReasonsDialog(context),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
  }

  for (final width in [360.0, 1280.0]) {
    testWidgets('dialog lists only separation reasons at width $width', (
      tester,
    ) async {
      await openDialog(tester, width);
      expect(find.text('Resigned'), findsOneWidget);
      expect(find.text('AWOL'), findsOneWidget);
      expect(find.text('Active'), findsNothing);
      expect(find.text('Final, no return'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('adding a reason posts it and shows it in the list', (
    tester,
  ) async {
    await openDialog(tester, 1280);
    await tester.tap(find.widgetWithText(FilledButton, 'Add'));
    await tester.pumpAndSettle();
    expect(find.text('Reason name is required'), findsOneWidget);
    expect(requests.where((r) => r.method == 'POST'), isEmpty);

    await tester.enterText(
      find.byKey(const Key('separation_reason_label')),
      'Dropped from rolls',
    );
    await tester.tap(find.byKey(const Key('separation_reason_allows_return')));
    await tester.tap(find.widgetWithText(FilledButton, 'Add'));
    await tester.pumpAndSettle();

    final post = requests.singleWhere((r) => r.method == 'POST');
    expect(post.path, '/api/employment-statuses');
    expect(post.data, {'label': 'Dropped from rolls', 'allows_return': false});
    expect(find.text('Dropped from rolls'), findsOneWidget);
    expect(EmploymentStatusCatalog.labelFor('dropped_from_rolls'), 'Dropped from rolls');
  });

  testWidgets('switching a reason off disables it', (tester) async {
    await openDialog(tester, 1280);
    await tester.tap(find.byKey(const Key('separation_reason_enabled_resigned')));
    await tester.pumpAndSettle();
    final patch = requests.singleWhere((r) => r.method == 'PATCH');
    expect(patch.path, '/api/employment-statuses/resigned');
    expect(patch.data, {'is_enabled': false});
    expect(
      EmploymentStatusCatalog.selectableSeparationReasons().map((s) => s.code),
      isNot(contains('resigned')),
    );
  });

  testWidgets('renaming a reason saves the new label', (tester) async {
    await openDialog(tester, 1280);
    await tester.tap(find.byTooltip('Rename Resigned'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('separation_reason_rename')),
      'Voluntary resignation',
    );
    await tester.tap(find.widgetWithText(FilledButton, 'Save'));
    await tester.pumpAndSettle();
    final patch = requests.singleWhere((r) => r.method == 'PATCH');
    expect(patch.data, {'label': 'Voluntary resignation'});
    expect(find.text('Voluntary resignation'), findsOneWidget);
  });

  testWidgets('a load failure shows the error with a retry', (tester) async {
    failList = true;
    await openDialog(tester, 1280);
    expect(find.text('Retry'), findsOneWidget);
    failList = false;
    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();
    expect(find.text('Resigned'), findsOneWidget);
  });
}
