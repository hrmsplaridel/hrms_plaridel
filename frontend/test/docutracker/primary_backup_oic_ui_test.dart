import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_action.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_oic_designation.dart';
import 'package:hrms_plaridel/features/docutracker/models/workflow_step.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_oic_designations_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/widgets/simplified_workflow_step_editor.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_viewer_oic_banner.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_permission_service.dart';
import 'package:hrms_plaridel/features/docutracker/services/employee_directory_lookup.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_permission_reason_label.dart';

void main() {
  const stepId = '22222222-2222-4222-8222-222222222202';
  const primaryId = '33333333-3333-4333-8333-333333333301';
  const backupId = '33333333-3333-4333-8333-333333333302';

  const sampleEmployees = [
    EmployeeDirectoryEntry(
      id: primaryId,
      fullName: 'Maria Santos',
      departmentName: 'Budget Office',
      positionName: 'Budget Officer',
    ),
    EmployeeDirectoryEntry(
      id: backupId,
      fullName: 'Jose Reyes',
      departmentName: 'Budget Office',
      positionName: 'Senior Budget Analyst',
    ),
  ];

  final sampleWorkflowScopes = [
    const DocuTrackerOicWorkflowScope(
      documentType: 'purchaseRequest',
      workflowVersion: 2,
      steps: [
        DocuTrackerOicWorkflowStepOption(
          stepId: stepId,
          documentType: 'purchaseRequest',
          workflowVersion: 2,
          stepOrder: 2,
          stepLabel: 'Budget Review',
          signaturePolicy: 'none',
          allowedActions: ['approve', 'forward', 'return'],
          primaryAssignee: DocuTrackerOicStepAssigneeRef(
            userId: primaryId,
            fullName: 'Maria Santos',
            departmentName: 'Budget Office',
          ),
          backupAssignees: [
            DocuTrackerOicStepAssigneeRef(
              userId: backupId,
              fullName: 'Jose Reyes',
              departmentName: 'Budget Office',
              backupRank: 1,
            ),
          ],
          eligibleForOic: true,
        ),
      ],
    ),
  ];

  Widget wrap(Widget child, {Brightness brightness = Brightness.light}) {
    return MaterialApp(
      theme: ThemeData(brightness: brightness, useMaterial3: true),
      home: Scaffold(body: child),
    );
  }

  group('Workflow Step Editor OIC policy & status indicator', () {
    testWidgets(
      'shows mandatory OIC helper text and live OIC status chip on No Signature Required steps',
      (tester) async {
        tester.view.physicalSize = const Size(1280, 900);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(tester.view.resetPhysicalSize);

        await tester.pumpWidget(
          wrap(
            SimplifiedWorkflowStepEditor(
              title: 'Edit Step 2',
              initial: const WorkflowStep(
                stepId: stepId,
                stepOrder: 2,
                assigneeType: 'user',
                assigneeSource: 'specific_users',
                label: 'Budget Review',
                userIds: [primaryId, backupId],
                signaturePolicy: DocuTrackerSignaturePolicy.none,
              ),
              loadStepOicStatus: (_) async =>
                  const DocuTrackerWorkflowStepOicStatus(
                    stepId: stepId,
                    documentType: 'purchaseRequest',
                    workflowVersion: 2,
                    stepOrder: 2,
                    stepLabel: 'Budget Review',
                    oicStatus: 'active',
                    statusLabel: 'Active until 2026-12-20',
                    activeDesignations: [
                      {'memo_number': 'OM-2026-045'},
                    ],
                  ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(
          find.text(
            'Backup workflow actions require an approved and active OIC designation for this step.',
          ),
          findsOneWidget,
        );
        expect(
          find.textContaining('can act on the document if the primary assignee is unavailable'),
          findsNothing,
        );
        expect(
          find.byKey(const ValueKey('workflow-step-oic-status-chip')),
          findsOneWidget,
        );
        expect(
          find.textContaining('Active until 2026-12-20 (Memo OM-2026-045)'),
          findsOneWidget,
        );
      },
    );
  });

  group('OIC Designation Dialog workflow step scoping & responsiveness', () {
    testWidgets(
      'selecting a published No-Signature step auto-derives Primary/Backup, hides signing chips, and submits workflow_step_ids',
      (tester) async {
        tester.view.physicalSize = const Size(1280, 960);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(tester.view.resetPhysicalSize);

        Map<String, dynamic>? submittedPayload;

        await tester.pumpWidget(
          wrap(
            DocuTrackerOicDesignationDialog(
              employees: sampleEmployees,
              workflowScopes: sampleWorkflowScopes,
              onCreate: (payload) async {
                submittedPayload = payload;
              },
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Published workflow step chip is visible
        final stepChip = find.byKey(const ValueKey('oic-workflow-step-$stepId'));
        expect(stepChip, findsOneWidget);

        await tester.tap(stepChip);
        await tester.pumpAndSettle();

        // Primary & Alternate auto-populated from step
        expect(find.text('Maria Santos'), findsWidgets);
        expect(find.text('Jose Reyes'), findsWidgets);

        // No-signature step hides signing action chips
        expect(find.text('Sign in-app'), findsNothing);
        expect(find.text('Sign physical'), findsNothing);
        expect(find.text('Approve'), findsOneWidget);

        // Fill required fields and link approved memo
        await tester.enterText(
          find.byKey(const ValueKey('oic-reason-field')),
          'Primary on official seminar',
        );
        await tester.tap(find.text('Link approved memo'));
        await tester.pumpAndSettle();
        await tester.enterText(
          find.byKey(const ValueKey('oic-memo-number-field')),
          'OM-2026-045',
        );
        await tester.enterText(
          find.widgetWithText(TextField, 'Approved DocuTracker Memorandum ID *'),
          '88888888-8888-4888-8888-888888888801',
        );

        await tester.ensureVisible(find.byKey(const ValueKey('oic-submit-btn')));
        await tester.tap(find.byKey(const ValueKey('oic-submit-btn')));
        await tester.pumpAndSettle();

        expect(submittedPayload, isNotNull);
        expect(submittedPayload!['primary_user_id'], primaryId);
        expect(submittedPayload!['alternate_user_id'], backupId);
        expect(submittedPayload!['workflow_step_ids'], [stepId]);
        expect(submittedPayload!['document_types'], ['purchaseRequest']);
      },
    );

    for (final width in [360.0, 768.0, 1280.0]) {
      for (final brightness in [Brightness.light, Brightness.dark]) {
        testWidgets(
          'dialog and viewer OIC banner render without overflow at ${width.toInt()}px (${brightness.name})',
          (tester) async {
            tester.view.physicalSize = Size(width, 900);
            tester.view.devicePixelRatio = 1.0;
            addTearDown(tester.view.resetPhysicalSize);

            await tester.pumpWidget(
              wrap(
                SingleChildScrollView(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    children: [
                      DocuTrackerViewerOicBanner(
                        contextData: DocuTrackerViewerOicContext(
                          actingAs: 'oic',
                          designationId: 'oic-1',
                          actingTitle: 'Officer-in-Charge, Budget Office',
                          memoNumber: 'OM-2026-045',
                          effectiveTo: DateTime(2026, 12, 20),
                          primaryUserName: 'Maria Santos',
                          stepOrder: 2,
                          stepLabel: 'Budget Review',
                        ),
                      ),
                      const SizedBox(height: 12),
                      const DocuTrackerViewerOicBanner(
                        contextData: DocuTrackerViewerOicContext(
                          isConfiguredBackup: true,
                          blockCode: 'backup_requires_oic',
                          blockMessage:
                              'You are assigned as a Backup Assignee for this step, but an approved and active OIC designation with a verified OIC memorandum is required before you can perform this workflow action.',
                        ),
                      ),
                      const SizedBox(height: 12),
                      DocuTrackerOicDesignationDialog(
                        employees: sampleEmployees,
                        workflowScopes: sampleWorkflowScopes,
                      ),
                    ],
                  ),
                ),
                brightness: brightness,
              ),
            );
            await tester.pumpAndSettle();

            expect(
              find.byKey(const Key('docutracker-detail-oic-banner')),
              findsOneWidget,
            );
            expect(
              find.byKey(const Key('docutracker-detail-oic-block-banner')),
              findsOneWidget,
            );
            expect(tester.takeException(), isNull);
          },
        );
      }
    }
  });

  group('Permission reason labels for step-scoped OIC codes', () {
    test('maps every OIC block and allow code to clear plain language', () {
      const codes = [
        'backup_requires_oic',
        'oic_pending_verification',
        'oic_scheduled',
        'oic_expired',
        'oic_revoked',
        'oic_scope_mismatch',
        'oic_action_not_allowed',
        'primary_suspended_by_oic',
      ];
      for (final code in codes) {
        final label = docuTrackerPermissionReasonLabel(
          DocuTrackerPermissionExplanation(
            granted: false,
            source: DocuTrackerPermissionSource.stepAssignee,
            matchedDocumentType: 'purchaseRequest',
            matchedRoleId: null,
            reason: code,
          ),
          action: DocumentAction.approve,
        );
        expect(label, isNot(contains(code)), reason: 'Code $code should map to friendly text');
        expect(label.length, greaterThan(20));
      }

      final allowLabel = docuTrackerPermissionReasonLabel(
        const DocuTrackerPermissionExplanation(
          granted: true,
          source: DocuTrackerPermissionSource.stepAssignee,
          matchedDocumentType: 'purchaseRequest',
          matchedRoleId: null,
          reason: 'active_oic_designation',
        ),
        action: DocumentAction.approve,
      );
      expect(allowLabel, contains('OIC designation'));
    });
  });
}
