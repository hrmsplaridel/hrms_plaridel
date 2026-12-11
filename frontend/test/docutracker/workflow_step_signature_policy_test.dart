import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/models/workflow_step.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/widgets/simplified_workflow_step_editor.dart';

void main() {
  test('WorkflowStep maps legacy requires_signature backward-compatibly', () {
    final legacyRequired = WorkflowStep.fromJson({
      'step_order': 1,
      'assignee_type': 'user',
      'requires_signature': true,
    });
    expect(legacyRequired.signaturePolicy, DocuTrackerSignaturePolicy.inApp);
    expect(
      legacyRequired.signatureEvidencePolicy,
      DocuTrackerSignatureEvidencePolicy.notRequired,
    );
    expect(legacyRequired.requiresSignature, isTrue);

    final legacyNone = WorkflowStep.fromJson({
      'step_order': 2,
      'assignee_type': 'user',
      'requires_signature': false,
    });
    expect(legacyNone.signaturePolicy, DocuTrackerSignaturePolicy.none);
    expect(legacyNone.requiresSignature, isFalse);

    final physical = WorkflowStep.fromJson({
      'step_order': 3,
      'assignee_type': 'user',
      'signature_policy': 'physical',
      'requires_physical_receipt': true,
    });
    expect(physical.signaturePolicy, DocuTrackerSignaturePolicy.physical);
    expect(
      physical.signatureEvidencePolicy,
      DocuTrackerSignatureEvidencePolicy.optional,
    );
    expect(physical.requiresSignature, isTrue);

    final serialized = physical.toJson();
    expect(serialized['signature_policy'], 'physical');
    expect(serialized['signature_evidence_policy'], 'optional');
    expect(serialized['requires_signature'], isTrue);
  });

  testWidgets(
    'SimplifiedWorkflowStepEditor reveals evidence dropdown and custody warning for physical signature policy',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(900, 1200));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SimplifiedWorkflowStepEditor(
              title: 'Edit Step 1',
              initial: const WorkflowStep(
                stepOrder: 1,
                assigneeType: 'user',
                label: 'Mayor',
                signaturePolicy: DocuTrackerSignaturePolicy.none,
                requiresPhysicalReceipt: false,
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Initially no signature => evidence policy dropdown hidden.
      final policyDropdown = find.byKey(
        const Key('workflow-step-signature-policy'),
      );
      expect(policyDropdown, findsOneWidget);
      expect(
        find.byKey(const Key('workflow-step-signature-evidence-policy')),
        findsNothing,
      );
      expect(
        find.byKey(const Key('workflow-step-physical-sign-custody-warning')),
        findsNothing,
      );

      // Select Physical signature -> reveals evidence dropdown (defaulting to Optional upload)
      // and warns because Physical receipt required is off.
      await tester.ensureVisible(policyDropdown);
      await tester.tap(policyDropdown);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Physical signature').last);
      await tester.pumpAndSettle();

      expect(
        find.byKey(const Key('workflow-step-signature-evidence-policy')),
        findsOneWidget,
      );
      expect(find.text('Optional upload'), findsOneWidget);
      expect(
        find.byKey(const Key('workflow-step-physical-sign-custody-warning')),
        findsOneWidget,
      );

      // Turning on Physical receipt required clears the warning.
      final physicalSwitch = find.byKey(
        const Key('workflow-step-requires-physical-receipt'),
      );
      await tester.ensureVisible(physicalSwitch);
      await tester.tap(physicalSwitch);
      await tester.pumpAndSettle();
      expect(
        find.byKey(const Key('workflow-step-physical-sign-custody-warning')),
        findsNothing,
      );

      // Switching to In-app signature hides evidence dropdown again.
      await tester.ensureVisible(policyDropdown);
      await tester.tap(policyDropdown);
      await tester.pumpAndSettle();
      await tester.tap(find.text('In-app signature').last);
      await tester.pumpAndSettle();
      expect(
        find.byKey(const Key('workflow-step-signature-evidence-policy')),
        findsNothing,
      );
    },
  );
}
