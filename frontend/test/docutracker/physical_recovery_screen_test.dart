import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_physical_recovery_screen.dart';

const _exceptionId = '66666666-6666-4666-8666-666666666666';
const _receiverId = '33333333-3333-4333-8333-333333333333';

Map<String, dynamic> _incident({
  String status = 'missing',
  String problem = 'original_missing',
  bool canResolve = true,
  bool canAcknowledge = false,
  String number = 'DOC-2026-000128',
  String eventType = 'missing',
}) {
  return {
    'id': '22222222-2222-4222-8222-222222222222',
    'exception_id': _exceptionId,
    'document_number': number,
    'document_title': 'Budget request',
    'digital_status': 'in_review',
    'status': status,
    'problem': problem,
    'details': 'The envelope did not arrive',
    'can_resolve': canResolve,
    'can_acknowledge_return': canAcknowledge,
    'custody_events': [
      {
        'event_type': eventType,
        'created_at': '2026-12-07T00:00:00Z',
        'reason': 'original_missing',
      },
    ],
  };
}

class _FakeRecovery {
  _FakeRecovery(this.incidents);

  final List<Map<String, dynamic>> incidents;
  final List<Map<String, dynamic>> calls = [];
  Object? failure;
  Map<String, dynamic> result = const {};
  Completer<Map<String, dynamic>>? gate;

  DocuTrackerPhysicalRecoveryApi get api => DocuTrackerPhysicalRecoveryApi(
    listIncidents: () async => incidents,
    resolveIncident:
        ({
          required String exceptionId,
          required String action,
          required String reason,
          required String idempotencyKey,
          bool possessionAcknowledged = false,
          bool identityVerified = false,
          String? condition,
          String? replacementDocumentId,
          List<String>? receiverIds,
        }) async {
          calls.add({
            'exceptionId': exceptionId,
            'action': action,
            'reason': reason,
            'idempotencyKey': idempotencyKey,
            'identityVerified': identityVerified,
            'condition': condition,
            'receiverIds': receiverIds,
          });
          final pending = gate;
          if (pending != null) return pending.future;
          if (failure != null) throw failure!;
          return result;
        },
  );
}

Future<void> _pump(
  WidgetTester tester,
  DocuTrackerPhysicalRecoveryApi api, {
  ThemeData? theme,
  Size size = const Size(1280, 900),
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    MaterialApp(
      theme: theme ?? ThemeData.light(),
      home: DocuTrackerPhysicalRecoveryScreen(api: api),
    ),
  );
  await tester.pumpAndSettle();
}

Future<void> _confirm(WidgetTester tester) async {
  await tester.tap(find.widgetWithText(FilledButton, 'Confirm'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('missing and disputed incidents stay visible', (tester) async {
    final fake = _FakeRecovery([
      _incident(),
      _incident(
        status: 'disputed',
        problem: 'wrong_document',
        number: 'DOC-2026-000129',
        eventType: 'disputed',
      ),
    ]);
    await _pump(tester, fake.api);
    expect(find.text('DOC-2026-000128'), findsOneWidget);
    expect(find.text('DOC-2026-000129'), findsOneWidget);
    expect(find.text('Physical status: missing'), findsOneWidget);
    expect(find.text('Physical status: disputed'), findsOneWidget);
    expect(find.textContaining('missing ·'), findsOneWidget);
    expect(find.textContaining('disputed ·'), findsOneWidget);
  });

  testWidgets('an unauthorized incident shows no recovery controls', (
    tester,
  ) async {
    final fake = _FakeRecovery([
      _incident(canResolve: false, canAcknowledge: false),
    ]);
    await _pump(tester, fake.api);
    expect(find.text('cancel transfer'), findsNothing);
    expect(find.text('acknowledge return'), findsNothing);
    expect(fake.calls, isEmpty);
  });

  testWidgets('a short reason is rejected before the request', (tester) async {
    final fake = _FakeRecovery([_incident()]);
    await _pump(tester, fake.api);
    await tester.enterText(find.byType(TextField).at(0), 'no');
    await tester.tap(find.text('cancel transfer'));
    await tester.pump();
    expect(find.text('A recovery reason is required.'), findsOneWidget);
    expect(fake.calls, isEmpty);
  });

  testWidgets('backing out of cancellation sends nothing', (tester) async {
    final fake = _FakeRecovery([_incident()]);
    await _pump(tester, fake.api);
    await tester.enterText(find.byType(TextField).at(0), 'Stop the transfer');
    await tester.tap(find.text('cancel transfer'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Back'));
    await tester.pumpAndSettle();
    expect(fake.calls, isEmpty);
  });

  testWidgets('cancellation, return, and acknowledgment call the repository', (
    tester,
  ) async {
    final fake = _FakeRecovery([
      _incident(canResolve: true, canAcknowledge: true),
    ]);
    await _pump(tester, fake.api);
    await tester.enterText(find.byType(TextField).at(0), 'Stop the transfer');
    await tester.tap(find.text('cancel transfer'));
    await tester.pumpAndSettle();
    await _confirm(tester);
    expect(fake.calls.single['action'], 'cancel_transfer');

    fake.calls.clear();
    await tester.tap(find.text('return to custodian'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('does not confirm that the original is back'),
      findsOneWidget,
    );
    await _confirm(tester);
    expect(fake.calls.single['action'], 'return_to_custodian');

    fake.calls.clear();
    await tester.tap(find.text('acknowledge return'));
    await tester.pumpAndSettle();
    expect(find.textContaining('signed-in custodian'), findsOneWidget);
    await _confirm(tester);
    expect(fake.calls.single['action'], 'acknowledge_return');
    expect(
      fake.calls.map((call) => call['idempotencyKey']).toSet(),
      hasLength(1),
    );
  });

  testWidgets('redispatch requires a receiver and shows the new QR token', (
    tester,
  ) async {
    final fake = _FakeRecovery([_incident(status: 'cancelled')]);
    fake.result = {'qr_token': 'new-label-token'};
    await _pump(tester, fake.api);
    await tester.enterText(
      find.byType(TextField).at(0),
      'Send the recovered original',
    );
    await tester.enterText(find.byType(TextField).at(1), 'pages intact');
    await tester.tap(find.text('redispatch'));
    await tester.pump();
    expect(
      find.text('Enter the user who should receive the redispatched original.'),
      findsOneWidget,
    );
    expect(fake.calls, isEmpty);

    await tester.enterText(find.byType(TextField).at(2), _receiverId);
    await tester.tap(find.text('redispatch'));
    await tester.pumpAndSettle();
    await _confirm(tester);
    expect(fake.calls.single['receiverIds'], [_receiverId]);
    expect(fake.calls.single['identityVerified'], isTrue);
    expect(find.text('new-label-token'), findsOneWidget);
    expect(find.text('New QR label'), findsOneWidget);
  });

  testWidgets('a second tap is disabled while the first request is open', (
    tester,
  ) async {
    final fake = _FakeRecovery([_incident()]);
    fake.gate = Completer<Map<String, dynamic>>();
    await _pump(tester, fake.api);
    await tester.enterText(find.byType(TextField).at(0), 'Stop the transfer');
    await tester.tap(find.text('cancel transfer'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Confirm'));
    await tester.pump();
    final button = tester.widget<TextButton>(
      find.widgetWithText(TextButton, 'cancel transfer'),
    );
    expect(button.onPressed, isNull);
    expect(fake.calls, hasLength(1));
    fake.gate!.complete(const {});
    await tester.pumpAndSettle();
  });

  testWidgets('a failed recovery request shows the server message', (
    tester,
  ) async {
    final fake = _FakeRecovery([_incident()]);
    fake.failure = DioException(
      requestOptions: RequestOptions(path: '/physical-incidents'),
      response: Response(
        requestOptions: RequestOptions(path: '/physical-incidents'),
        statusCode: 409,
        data: {'error': 'This incident is already closed.'},
      ),
    );
    await _pump(tester, fake.api);
    await tester.enterText(find.byType(TextField).at(0), 'Stop the transfer');
    await tester.tap(find.text('cancel transfer'));
    await tester.pumpAndSettle();
    await _confirm(tester);
    expect(find.text('This incident is already closed.'), findsOneWidget);
  });

  testWidgets('the review screen builds in light, dark, and narrow layouts', (
    tester,
  ) async {
    final fake = _FakeRecovery(const []);
    await _pump(tester, fake.api, theme: ThemeData.light());
    expect(
      find.text('No missing or disputed originals require your review.'),
      findsOneWidget,
    );
    await _pump(tester, fake.api, theme: ThemeData.dark());
    expect(find.text('Physical recovery review'), findsOneWidget);
    await _pump(tester, fake.api, size: const Size(390, 844));
    expect(find.text('Physical recovery review'), findsOneWidget);
  });
}
