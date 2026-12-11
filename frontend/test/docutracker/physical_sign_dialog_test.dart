import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/models/workflow_step.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_physical_sign_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_register_document_dialog.dart';

DocuTrackerDocument _sampleDoc({
  String title =
      'Municipal Ordinance Implementing Comprehensive Physical and Digital Accountability Procedures',
}) {
  return DocuTrackerDocument.fromJson({
    'id': '11111111-1111-4111-8111-111111111111',
    'document_number': 'DOC-2026-000071',
    'official_document_number': 'ORD-2026-019',
    'document_type': 'custom_letter',
    'title': title,
    'status': 'in_review',
    'registration_mode': 'external',
    'document_format': 'physical_only',
  });
}

DocuTrackerDocumentSignatureStatus _status({
  DocuTrackerSignatureEvidencePolicy evidencePolicy =
      DocuTrackerSignatureEvidencePolicy.optional,
  bool canApprove = true,
  bool canForward = false,
  bool canStandalone = true,
}) {
  return DocuTrackerDocumentSignatureStatus(
    documentId: '11111111-1111-4111-8111-111111111111',
    registrationMode: 'external',
    documentFormat: 'physical_only',
    currentStep: 1,
    currentStepLabel: 'Mayor Final Approval',
    signaturePolicy: DocuTrackerSignaturePolicy.physical,
    signatureEvidencePolicy: evidencePolicy,
    requiresSignature: true,
    inAppCompleted: false,
    physicalCompleted: false,
    satisfied: false,
    completedCount: 0,
    requiredCount: 1,
    availableMethods: const ['physical'],
    hasConfirmedCustody: true,
    canRecordPhysical: true,
    canRecordStandalone: canStandalone,
    canSignAndApprove: canApprove,
    canSignAndForward: canForward,
    isFinalStep: canApprove && !canForward,
  );
}

void main() {
  testWidgets(
    'optional evidence allows completing physical Sign & Approve without uploading a file',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(1024, 900));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      DocuTrackerPhysicalSignSubmission? captured;
      DocuTrackerPhysicalSignResult? completed;

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 500,
                child: DocuTrackerPhysicalSignForm(
                  document: _sampleDoc(),
                  signatureStatus: _status(
                    evidencePolicy: DocuTrackerSignatureEvidencePolicy.optional,
                  ),
                  onSubmit: (submission) async {
                    captured = submission;
                    return const DocuTrackerPhysicalSignResult.success(
                      workflowAction: 'approve',
                      transitioned: true,
                    );
                  },
                  onClose: () {},
                  onSuccess: (res) => completed = res,
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Confirm physical signature'), findsOneWidget);
      expect(
        find.textContaining('Attach signed copy (optional)'),
        findsWidgets,
      );

      // Submit button disabled before personal acknowledgment.
      final approveBtn = find.byKey(const Key('physical-sign-and-approve'));
      expect(tester.widget<FilledButton>(approveBtn).onPressed, isNull);

      await tester.tap(find.byKey(const Key('physical-sign-ack-checkbox')));
      await tester.pumpAndSettle();
      expect(tester.widget<FilledButton>(approveBtn).onPressed, isNotNull);

      await tester.tap(approveBtn);
      await tester.pumpAndSettle();

      expect(captured, isNotNull);
      expect(captured!.acknowledgedPersonalSignature, isTrue);
      expect(captured!.workflowAction, 'approve');
      expect(captured!.evidenceBytes, isNull);
      expect(completed?.isSuccess, isTrue);
    },
  );

  testWidgets(
    'required evidence blocks submit until a file is chosen and preserves remarks on recoverable error',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(1024, 900));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      var attempts = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 500,
                child: DocuTrackerPhysicalSignForm(
                  document: _sampleDoc(),
                  signatureStatus: _status(
                    evidencePolicy: DocuTrackerSignatureEvidencePolicy.required,
                    canApprove: false,
                    canForward: true,
                  ),
                  filePicker: () async => const DocuTrackerPickedEvidenceFile(
                    name: 'signed-ordinance.pdf',
                    bytes: [37, 80, 68, 70],
                  ),
                  onSubmit: (submission) async {
                    attempts += 1;
                    return const DocuTrackerPhysicalSignResult.failure(
                      'Temporary network error. Retry recording.',
                    );
                  },
                  onClose: () {},
                  onSuccess: (_) {},
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final forwardBtn = find.byKey(const Key('physical-sign-and-forward'));
      await tester.tap(find.byKey(const Key('physical-sign-ack-checkbox')));
      await tester.pumpAndSettle();
      // Still disabled because required evidence is missing.
      expect(tester.widget<FilledButton>(forwardBtn).onPressed, isNull);

      await tester.enterText(
        find.byKey(const Key('physical-sign-remarks')),
        'Signed in blue ink',
      );
      await tester.tap(find.byKey(const Key('physical-sign-pick-evidence')));
      await tester.pumpAndSettle();

      expect(find.text('signed-ordinance.pdf'), findsOneWidget);
      expect(tester.widget<FilledButton>(forwardBtn).onPressed, isNotNull);

      await tester.tap(forwardBtn);
      await tester.pumpAndSettle();

      expect(attempts, 1);
      expect(
        find.text('Temporary network error. Retry recording.'),
        findsOneWidget,
      );
      // Preserves entered remarks & file after recoverable error.
      expect(find.text('Signed in blue ink'), findsOneWidget);
      expect(find.text('signed-ordinance.pdf'), findsOneWidget);
    },
  );

  testWidgets('notRequired evidence hides file picker cleanly', (tester) async {
    await tester.binding.setSurfaceSize(const Size(1024, 900));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: DocuTrackerPhysicalSignForm(
            document: _sampleDoc(),
            signatureStatus: _status(
              evidencePolicy: DocuTrackerSignatureEvidencePolicy.notRequired,
            ),
            onSubmit: (_) async => const DocuTrackerPhysicalSignResult.success(
              workflowAction: 'standalone',
              transitioned: false,
            ),
            onClose: () {},
            onSuccess: (_) {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('physical-sign-pick-evidence')), findsNothing);
  });

  for (final width in <double>[320, 390, 600, 768, 1024, 1440]) {
    testWidgets(
      'physical sign modal fits cleanly at ${width.toInt()}px in dark theme with 1.3x text scale',
      (tester) async {
        await tester.binding.setSurfaceSize(Size(width, 900));
        addTearDown(() => tester.binding.setSurfaceSize(null));

        await tester.pumpWidget(
          MaterialApp(
            theme: ThemeData.dark(),
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(
                context,
              ).copyWith(textScaler: const TextScaler.linear(1.3)),
              child: child!,
            ),
            home: Builder(
              builder: (context) => Scaffold(
                body: TextButton(
                  onPressed: () => showDocuTrackerPhysicalSignDialog(
                    context: context,
                    document: _sampleDoc(),
                    signatureStatus: _status(),
                    onSubmit: (_) async =>
                        const DocuTrackerPhysicalSignResult.success(
                          workflowAction: 'approve',
                          transitioned: true,
                        ),
                  ),
                  child: const Text('Open'),
                ),
              ),
            ),
          ),
        );
        await tester.tap(find.text('Open'));
        await tester.pumpAndSettle();

        expect(find.text('Confirm physical signature'), findsOneWidget);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets(
    'registration form shows upfront workflow compatibility warning before submitting',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(800, 960));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: DocuTrackerRegisterDocumentForm(
              typeOptions: const [DocumentType.memo],
              loadContext: () async => {
                'originating_department_name': 'Accounting',
              },
              loadCompatibility:
                  ({
                    required String documentType,
                    required String documentFormat,
                  }) async => const DocuTrackerWorkflowCompatibility(
                    documentType: 'memo',
                    workflowVersion: 18,
                    compatible: false,
                    issues: [
                      DocuTrackerWorkflowCompatibilityIssue(
                        code: 'EXTERNAL_IN_APP_SIGNATURE_UNSUPPORTED',
                        message:
                            'This workflow requires an in-app digital signature.',
                      ),
                    ],
                  ),
              onSubmit: (_) async =>
                  const DocuTrackerRegistrationSubmitResult.failure('skip'),
              onSuccess: (_) {},
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(
        find.byKey(const ValueKey('register-workflow-incompatible')),
        findsOneWidget,
      );
      expect(
        find.text('This workflow requires an in-app digital signature.'),
        findsOneWidget,
      );
    },
  );
}
