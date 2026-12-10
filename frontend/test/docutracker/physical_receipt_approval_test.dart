import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_action.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_receive_physical_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_physical_custody_card.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_permission_service.dart';
import 'package:hrms_plaridel/features/docutracker/models/workflow_step.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_permission_reason_label.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_workflow_step_choice.dart';

void main() {
  test('receipt gate copy names Receive Physical', () {
    final label = docuTrackerPermissionReasonLabel(
      const DocuTrackerPermissionExplanation(
        granted: false,
        source: DocuTrackerPermissionSource.stepAssignee,
        matchedDocumentType: 'custody_acceptance',
        matchedRoleId: null,
        reason: 'physical_receipt_required',
      ),
      action: DocumentAction.approve,
    );
    expect(
      label,
      'Physical receipt required. Confirm possession of the original document under Receive Physical before performing workflow actions.',
    );
  });

  test('custody lines keep receipt separate from the remaining decision', () {
    final waiting = physicalCustodyDetailLines({
      'digital_status': 'in_review',
      'physical_status': 'awaiting_receipt',
      'receipt_gate_active': true,
      'last_confirmed_custodian_name': null,
    });
    expect(waiting, contains('Physical status: Awaiting receipt'));
    expect(waiting, contains('Receipt gate: Waiting for the original'));
    expect(
      waiting.any((line) => line.startsWith('Physical receipt required.')),
      isTrue,
    );

    final pendingApproval = physicalCustodyDetailLines({
      'digital_status': 'in_review',
      'physical_status': 'received',
      'receipt_gate_active': false,
      'last_confirmed_custodian_name': 'Tope Zapitan',
      'received_at': '2026-12-09T02:00:00Z',
      'custody_message':
          'Physical original received. Final approval is still required.',
      'signature_required': true,
      'signature_complete': false,
    });
    expect(pendingApproval, contains('Physical status: Received'));
    expect(pendingApproval, contains('Last confirmed custodian: Tope Zapitan'));
    expect(
      pendingApproval,
      contains('Receipt date and time: 2026-12-09T02:00:00Z'),
    );
    expect(pendingApproval, contains('Receipt gate: Cleared'));
    expect(
      pendingApproval,
      contains('Physical original received. Final approval is still required.'),
    );
    expect(pendingApproval, contains('Required signature: Still needed'));

    final complete = physicalCustodyDetailLines({
      'digital_status': 'approved',
      'physical_status': 'received',
      'receipt_gate_active': false,
      'custody_message':
          'Physical original received. The workflow is approved. Release is still required.',
      'release_required': true,
    });
    expect(complete, contains('Digital status: approved'));
    expect(complete, contains('Release: Still required'));
    expect(
      complete.any((line) => line.contains('Final approval is still required')),
      isFalse,
    );
  });

  testWidgets('final and middle receipt actions follow the server flags', (
    tester,
  ) async {
    Future<void> pump(Map<String, dynamic> handoff, ThemeData theme) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: theme,
          home: Scaffold(
            body: PhysicalReceiptDecision(
              handoff: handoff,
              inHand: false,
              approvalAcknowledged: false,
              busy: false,
              onInHand: (_) {},
              onApprovalAcknowledged: (_) {},
              onReceiptOnly: () {},
              onReceiptAndApprove: () {},
            ),
          ),
        ),
      );
    }

    for (final theme in [AppTheme.lightTheme, AppTheme.darkTheme]) {
      await pump({
        'final_step': true,
        'can_approve_current_step': true,
        'combined_action_available': true,
        'signature_required': false,
      }, theme);
      expect(find.text('Confirm Receipt & Approve'), findsOneWidget);
      expect(find.text('Confirm Receipt Only'), findsOneWidget);
      expect(tester.takeException(), isNull);
    }

    await pump({
      'final_step': true,
      'can_approve_current_step': false,
      'signature_required': false,
    }, AppTheme.lightTheme);
    expect(find.text('Confirm Receipt & Approve'), findsNothing);
    expect(find.text('Confirm Receipt Only'), findsOneWidget);
    expect(find.textContaining('authorized reviewer'), findsOneWidget);

    await pump({
      'final_step': false,
      'can_approve_current_step': true,
    }, AppTheme.lightTheme);
    expect(find.text('Confirm Physical Receipt'), findsOneWidget);
    expect(find.text('Confirm Receipt & Approve'), findsNothing);
    expect(find.textContaining('does not forward'), findsOneWidget);

    await pump({
      'final_step': true,
      'can_approve_current_step': true,
      'combined_action_available': false,
      'signature_required': true,
      'signature_complete': false,
    }, AppTheme.lightTheme);
    expect(find.text('Confirm Receipt & Approve'), findsNothing);
    expect(find.textContaining('signature'), findsOneWidget);
  });

  testWidgets(
    'both acknowledgements are required and a busy request cannot repeat',
    (tester) async {
      var inHand = false;
      var approvedAck = false;
      var busy = false;
      var receipts = 0;
      var approvals = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StatefulBuilder(
              builder: (context, setState) {
                return PhysicalReceiptDecision(
                  handoff: const {
                    'final_step': true,
                    'can_approve_current_step': true,
                    'combined_action_available': true,
                  },
                  inHand: inHand,
                  approvalAcknowledged: approvedAck,
                  busy: busy,
                  onInHand: (value) => setState(() => inHand = value),
                  onApprovalAcknowledged: (value) =>
                      setState(() => approvedAck = value),
                  onReceiptOnly: () => setState(() {
                    receipts += 1;
                    busy = true;
                  }),
                  onReceiptAndApprove: () => setState(() {
                    approvals += 1;
                    busy = true;
                  }),
                );
              },
            ),
          ),
        ),
      );

      await tester.tap(find.text('Confirm Receipt & Approve'));
      await tester.tap(find.text('Confirm Receipt Only'));
      await tester.pump();
      expect(receipts, 0);
      expect(approvals, 0);

      await tester.tap(find.byKey(const Key('physical-possession-ack')));
      await tester.pump();
      await tester.tap(find.text('Confirm Receipt & Approve'));
      await tester.pump();
      expect(approvals, 0);

      await tester.tap(find.byKey(const Key('physical-approval-ack')));
      await tester.pump();
      await tester.tap(find.text('Confirm Receipt & Approve'));
      await tester.pump();
      expect(approvals, 1);

      await tester.tap(find.text('Confirm Receipt & Approve'));
      await tester.tap(find.text('Confirm Receipt Only'));
      await tester.pump();
      expect(approvals, 1);
      expect(receipts, 0);
    },
  );

  testWidgets('receipt choices fit a narrow layout', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: PhysicalReceiptDecision(
              handoff: {
                'final_step': true,
                'can_approve_current_step': true,
                'combined_action_available': true,
                'release_follows_approval': true,
              },
              inHand: true,
              approvalAcknowledged: true,
              busy: false,
              onInHand: _ignoreBool,
              onApprovalAcknowledged: _ignoreBool,
              onReceiptOnly: _ignore,
              onReceiptAndApprove: _ignore,
            ),
          ),
        ),
      ),
    );
    expect(find.text('Confirm Receipt & Approve'), findsOneWidget);
    expect(
      find.textContaining('Release stays a separate step'),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
  });

  test('result copy uses the workflow status the server returned', () {
    expect(
      physicalReceiptResultMessage(const {}),
      'Physical receipt confirmed.',
    );
    expect(
      physicalReceiptResultMessage(const {
        'also_approved': true,
        'document_status': 'approved',
      }),
      'Physical receipt confirmed. Workflow status: approved.',
    );
    expect(
      physicalReceiptResultMessage(const {
        'document_status': 'in_review',
      }, requestedApproval: true),
      'Physical receipt confirmed. Final approval was not recorded. Workflow status: in_review.',
    );
    expect(
      physicalReceiptResultMessage(const {
        'also_approved': true,
        'document_status': 'approved',
        'release_required': true,
      }),
      'Physical receipt confirmed. Workflow status: approved. Release is still required.',
    );
  });

  test('an older handoff without the capability flag stays receipt-only', () {
    expect(
      physicalReceiptCanCombine(const {
        'final_step': true,
        'can_approve_current_step': true,
      }),
      isFalse,
    );
    expect(
      physicalReceiptCanCombine(const {'combined_action_available': false}),
      isFalse,
    );
    expect(
      physicalReceiptCanCombine(const {'combined_action_available': true}),
      isTrue,
    );
  });

  test('action labels follow the document workflow version', () {
    const stored = [
      WorkflowStep(stepOrder: 1, assigneeType: 'user', requiresSignature: true),
    ];
    const newer = [
      WorkflowStep(stepOrder: 1, assigneeType: 'user'),
      WorkflowStep(stepOrder: 2, assigneeType: 'user'),
    ];
    final historical = docuTrackerWorkflowStepChoice(
      documentVersion: 1,
      loadedVersion: 1,
      currentStep: 1,
      steps: stored,
    );
    expect(historical.finalStep, isTrue);
    expect(historical.hasNextStep, isFalse);
    expect(historical.requiresSignature, isTrue);
    expect(docuTrackerApproveActionLabel(historical), 'Approve and Complete');
    expect(
      docuTrackerShowForward(canForward: true, choice: historical),
      isFalse,
    );

    final publishedLater = docuTrackerWorkflowStepChoice(
      documentVersion: 1,
      loadedVersion: 2,
      currentStep: 1,
      steps: newer,
    );
    expect(publishedLater.configKnown, isFalse);
    expect(publishedLater.hasNextStep, isFalse);
    expect(publishedLater.finalStep, isFalse);
    expect(docuTrackerApproveActionLabel(publishedLater), 'Approve');
    expect(
      docuTrackerShowForward(canForward: true, choice: publishedLater),
      isTrue,
    );
    expect(
      docuTrackerShowForward(canForward: false, choice: publishedLater),
      isFalse,
    );

    final middle = docuTrackerWorkflowStepChoice(
      documentVersion: 2,
      loadedVersion: 2,
      currentStep: 1,
      steps: newer,
    );
    expect(middle.finalStep, isFalse);
    expect(middle.hasNextStep, isTrue);
    expect(docuTrackerApproveActionLabel(middle), 'Approve and Continue');
    expect(docuTrackerShowForward(canForward: true, choice: middle), isTrue);
  });

  testWidgets('a failed receipt notice stays on the receiving screen', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PhysicalReceivingNoticeView(
            notice: const PhysicalReceivingNotice(
              title: 'Receipt was not confirmed',
              message: 'The physical receipt could not be saved.',
            ),
            onTryAgain: () {},
            onManual: () {},
            onPending: () {},
          ),
        ),
      ),
    );
    expect(find.text('Receipt was not confirmed'), findsOneWidget);
    expect(find.text('Try again'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}

void _ignore() {}

void _ignoreBool(bool value) {}
