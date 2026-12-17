import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_status.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_receive_physical_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_receipt_next_action.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_step_action_dialogs.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_step_signature.dart';

ReceiptWorkflowOptions options(
  String policy, {
  String state = 'first-visit',
  String action = 'approve',
  bool authorized = true,
  bool inAppAuthorized = true,
  bool inAppDone = false,
  bool physicalDone = false,
  bool supplemental = false,
}) {
  final inApp = const ['in_app', 'either', 'both'].contains(policy);
  final physical = const ['physical', 'either', 'both'].contains(policy);
  final satisfied = switch (policy) {
    'none' => true,
    'in_app' => inAppDone,
    'physical' => physicalDone,
    'both' => inAppDone && physicalDone,
    _ => inAppDone || physicalDone,
  };
  final status = DocuTrackerDocumentSignatureStatus.fromJson({
    'document_id': 'fixture',
    'signature_policy': policy,
    'requires_signature': policy != 'none',
    'satisfied': satisfied,
    'in_app_completed': inAppDone,
    'physical_completed': physicalDone,
    'available_methods': [if (inApp) 'in_app', if (physical) 'physical'],
    'can_record_physical': physical && !physicalDone,
    'can_record_standalone': physical && !physicalDone,
    'can_sign_and_approve':
        physical && !physicalDone && (policy != 'both' || inAppDone),
    'can_sign_and_forward':
        physical && !physicalDone && (policy != 'both' || inAppDone),
    'receipt_continuation': {
      'workflow_state': state,
      'actions': [
        if (authorized) {'action': action, 'can_sign_in_app': inAppAuthorized},
      ],
    },
  });
  return ReceiptWorkflowOptions(
    document: DocuTrackerDocument(
      id: 'fixture',
      title: 'Fixture',
      documentType: 'memo',
      status: DocumentStatus.inReview,
    ),
    status: status,
    signing: {
      if (inApp)
        action: DocuTrackerStepSigning(
          plan: const DocuTrackerStepSignaturePlan.existingField('field'),
          requiresVerified: supplemental,
          supplementalFieldId: supplemental ? 'old-field' : null,
        ),
    },
  );
}

Widget host({
  required Future<ReceiptWorkflowOptions?> Function()? load,
  required Future<ReceiptActionResult> Function() run,
}) => MaterialApp(
  home: Builder(
    builder: (context) => TextButton(
      onPressed: () => showDialog<void>(
        context: context,
        builder: (_) => ReceiptNextActionDialog(
          receiptMessage: 'Physical receipt confirmed.',
          load: load,
          run: (_, _, _) => run(),
        ),
      ),
      child: const Text('Open'),
    ),
  ),
);

Future<void> open(WidgetTester tester, Widget widget) async {
  await tester.pumpWidget(widget);
  await tester.tap(find.text('Open'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'one receipt submission opens one receipt-only dialog after success',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1000, 1500);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final api = ApiClient.instance;
      api.init();
      api.dio.interceptors.clear();
      addTearDown(api.dio.interceptors.clear);
      final received = Completer<void>();
      var receipts = 0;
      var capabilityReads = 0;
      const handoff = {
        'id': 'handoff',
        'document_id': 'doc',
        'document_number': 'DT-FIXTURE',
        'document_title': 'Fixture',
        'status': 'awaiting_receipt',
      };
      api.dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (request, handler) async {
            void respond(Map<String, dynamic> body) => handler.resolve(
              Response(requestOptions: request, statusCode: 200, data: body),
            );
            final path = request.path;
            if (path.endsWith('/pending')) {
              respond({
                'handoffs': [if (!received.isCompleted) handoff],
              });
            } else if (path.endsWith('/incidents')) {
              respond({'incidents': []});
            } else if (path.endsWith('/lookup')) {
              respond({'handoff': handoff});
            } else if (path.endsWith('/receive')) {
              receipts++;
              expectSync(
                (request.data as Map)['idempotencyKey'],
                'receive:handoff',
              );
              await received.future;
              respond({
                'handoff': {'document_status': 'in_review'},
              });
            } else if (path.endsWith('/signature-status')) {
              capabilityReads++;
              expectSync(received.isCompleted, isTrue);
              expectSync(
                request.queryParameters['receipt_continuation'],
                'true',
              );
              respond({'document_id': 'doc'});
            } else {
              fail('Unexpected request ${request.method} $path');
            }
          },
        ),
      );
      await tester.pumpWidget(
        const MaterialApp(home: DocuTrackerReceivePhysicalScreen()),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('DT-FIXTURE'));
      await tester.pumpAndSettle();
      final possession = find.byKey(const Key('physical-possession-ack'));
      await tester.ensureVisible(possession);
      await tester.tap(possession);
      await tester.pumpAndSettle();
      final confirm = find.byKey(const Key('physical-confirm-receipt-only'));
      final submit = tester.widget<OutlinedButton>(confirm).onPressed!;
      submit();
      submit();
      for (var frame = 0; frame < 5 && receipts == 0; frame++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
      expect(receipts, 1);
      expect(capabilityReads, 0);
      expect(find.text('Receipt Complete'), findsNothing);
      received.complete();
      await tester.pumpAndSettle();
      expect(receipts, 1);
      expect(capabilityReads, 1);
      expect(find.text('Receipt Complete'), findsOneWidget);
      expect(find.text('Approve'), findsNothing);
      await tester.tap(find.text('Done for now'));
      await tester.pumpAndSettle();
      expect(find.text('Receipt Complete'), findsNothing);
    },
  );

  test('no signature exposes the authorized action only', () {
    expect(options('none', action: 'forward').actions, [
      (action: 'forward', method: ReceiptActionMethod.workflow),
    ]);
  });

  test(
    'electronic and physical policies select their corresponding dialog',
    () {
      expect(options('in_app').actions, [
        (action: 'approve', method: ReceiptActionMethod.inApp),
      ]);
      expect(options('physical').actions, [
        (action: 'approve', method: ReceiptActionMethod.physical),
      ]);
    },
  );

  test('either policy offers both authorized methods', () {
    expect(options('either', action: 'forward').actions, [
      (action: 'forward', method: ReceiptActionMethod.inApp),
      (action: 'forward', method: ReceiptActionMethod.physical),
    ]);
    expect(options('either', physicalDone: true).actions, [
      (action: 'approve', method: ReceiptActionMethod.workflow),
    ]);
  });

  test('both requires all outstanding methods before a workflow action', () {
    expect(options('both').actions, [
      (action: 'standalone', method: ReceiptActionMethod.physical),
    ]);
    expect(options('both', physicalDone: true).actions, [
      (action: 'approve', method: ReceiptActionMethod.inApp),
    ]);
    expect(options('both', inAppDone: true).actions, [
      (action: 'approve', method: ReceiptActionMethod.physical),
    ]);
    expect(options('both', physicalDone: true, inAppDone: true).actions, [
      (action: 'approve', method: ReceiptActionMethod.workflow),
    ]);
  });

  test(
    'review and electronic-signing grants are independent for a delegate',
    () {
      expect(options('in_app', inAppAuthorized: false).actions, isEmpty);
      expect(options('physical', authorized: false).actions, isEmpty);
      expect(
        options('in_app', inAppAuthorized: true).actions.single.method,
        ReceiptActionMethod.inApp,
      );
    },
  );

  testWidgets('receiver-only and combined completion show no next action', (
    tester,
  ) async {
    for (final load in <Future<ReceiptWorkflowOptions?> Function()?>[
      () async => null,
      null,
    ]) {
      await open(
        tester,
        host(
          load: load,
          run: () async => throw StateError('Unexpected action'),
        ),
      );
      expect(find.text('Receipt Complete'), findsOneWidget);
      expect(find.text('Physical receipt confirmed.'), findsOneWidget);
      expect(find.byType(OutlinedButton), findsNothing);
      await tester.tap(find.text('Done for now'));
      await tester.pumpAndSettle();
    }
  });

  testWidgets('supplemental sign-off uses the authorized original field', (
    tester,
  ) async {
    final supplemental = options('in_app', supplemental: true);
    expect(supplemental.signing['approve']?.supplementalFieldId, 'old-field');
    await open(
      tester,
      host(
        load: () async => supplemental,
        run: () async => (transitioned: false, message: null),
      ),
    );
    expect(find.text('Supplemental Sign-off & Approve'), findsOneWidget);
  });

  testWidgets(
    'cancelling a next action keeps the receipt and rechecks options',
    (tester) async {
      var reads = 0;
      var attempts = 0;
      await open(
        tester,
        host(
          load: () async {
            reads++;
            return options('none');
          },
          run: () async {
            attempts++;
            return (transitioned: false, message: null);
          },
        ),
      );
      await tester.tap(find.text('Approve'));
      await tester.pumpAndSettle();
      expect(reads, 3);
      expect(attempts, 1);
      expect(find.text('Receipt Complete'), findsOneWidget);
      expect(find.text('Workflow action completed.'), findsNothing);
      expect(find.text('Approve'), findsOneWidget);
    },
  );

  testWidgets(
    'a stale workflow visit is refreshed without opening the action',
    (tester) async {
      var reads = 0;
      await open(
        tester,
        host(
          load: () async => options('none', state: 'visit-${reads++}'),
          run: () async => throw StateError('Stale action opened'),
        ),
      );
      await tester.tap(find.text('Approve'));
      await tester.pumpAndSettle();
      expect(reads, 2);
      expect(
        find.text('The workflow changed. Review the available actions again.'),
        findsOneWidget,
      );
    },
  );

  testWidgets('rapid taps open one workflow action', (tester) async {
    var reads = 0;
    var attempts = 0;
    final pending = Completer<ReceiptWorkflowOptions?>();
    await open(
      tester,
      host(
        load: () async => reads++ == 0 ? options('none') : pending.future,
        run: () async {
          attempts++;
          return (transitioned: true, message: null);
        },
      ),
    );
    await tester.tap(find.text('Approve'));
    await tester.tap(find.text('Approve'));
    pending.complete(options('none'));
    await tester.pumpAndSettle();
    expect(reads, 2);
    expect(attempts, 1);
    expect(find.text('Workflow action completed.'), findsOneWidget);
    expect(find.text('Approve'), findsNothing);
  });
}
