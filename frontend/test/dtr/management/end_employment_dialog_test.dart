import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/dtr/management/employees/data/employment_status_options.dart';
import 'package:hrms_plaridel/features/dtr/management/employees/widgets/end_employment_dialog.dart';

void main() {
  setUp(EmploymentStatusCatalog.resetForTest);

  Future<EndEmploymentDecision? Function()> open(
    WidgetTester tester,
    double width,
  ) async {
    EndEmploymentDecision? result;
    var closed = false;
    tester.view.physicalSize = Size(width, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () async {
                result = await showEndEmploymentDialog(
                  context,
                  employeeName: 'Juan Dela Cruz',
                  subtitle: 'Accounting · Clerk',
                  dateHired: DateTime(2020, 1, 1),
                );
                closed = true;
              },
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    return () => closed ? result : null;
  }

  for (final width in [360.0, 1280.0]) {
    testWidgets('shows the employee, reason and consequences at width $width', (
      tester,
    ) async {
      await open(tester, width);
      expect(find.text('Juan Dela Cruz'), findsOneWidget);
      expect(find.text('Accounting · Clerk'), findsOneWidget);
      expect(find.byKey(const Key('end_employment_reason')), findsOneWidget);
      expect(find.text('Manage reasons'), findsOneWidget);
      expect(find.textContaining('Login will be disabled'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('confirm stays disabled until a last day is chosen', (
    tester,
  ) async {
    final result = await open(tester, 1280);

    final confirm = find.byKey(const Key('end_employment_confirm'));
    expect(tester.widget<FilledButton>(confirm).onPressed, isNull);

    await tester.tap(find.byKey(const Key('end_employment_last_day')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(confirm).onPressed, isNotNull);

    await tester.tap(confirm);
    await tester.pumpAndSettle();
    final decision = result();
    expect(decision?.status, 'resigned');
    final now = DateTime.now();
    expect(decision?.lastDay, DateTime(now.year, now.month, now.day));
  });

  testWidgets('a final reason warns that the employee cannot return', (
    tester,
  ) async {
    await open(tester, 1280);
    expect(find.textContaining('can return to service later'), findsOneWidget);

    await tester.tap(find.byKey(const Key('end_employment_reason')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Deceased').last);
    await tester.pumpAndSettle();
    expect(find.textContaining('cannot return to service'), findsOneWidget);
  });
}
