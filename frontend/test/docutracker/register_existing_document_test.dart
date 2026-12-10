import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_documents_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_create_mode_selector.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_physical_verification_summary.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_register_document_dialog.dart';

void main() {
  const responsiveWidths = <double>[320, 390, 768, 1024, 1440];

  group('DocuTrackerCreateModeSelector responsive & interaction', () {
    for (final width in responsiveWidths) {
      testWidgets('renders compact selector cleanly at ${width.toInt()}px', (
        tester,
      ) async {
        tester.view.devicePixelRatio = 1.0;
        tester.view.physicalSize = Size(width, 840);
        addTearDown(() {
          tester.view.resetDevicePixelRatio();
          tester.view.resetPhysicalSize();
        });

        DocuTrackerCreationMode? chosen;
        await tester.pumpWidget(
          MaterialApp(
            theme: width == 390 ? ThemeData.dark() : ThemeData.light(),
            home: Scaffold(
              body: Center(
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    maxWidth: width < 600 ? width : 460,
                  ),
                  child: DocuTrackerCreateModeSelector(
                    onSelected: (m) => chosen = m,
                    onClose: () {},
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('Create New Document'), findsOneWidget);
        expect(find.text('Register Existing Document'), findsOneWidget);
        await tester.tap(
          find.byKey(const ValueKey('docutracker-mode-register-existing')),
        );
        await tester.pumpAndSettle();
        expect(chosen, DocuTrackerCreationMode.registerExisting);
        expect(tester.takeException(), isNull);
      });
    }
  });

  group('DocuTrackerRegisterDocumentForm responsive matrix', () {
    for (final width in responsiveWidths) {
      for (final brightness in Brightness.values) {
        testWidgets(
          'renders cleanly at ${width.toInt()}px (${brightness.name}) with text scaling & keyboard inset',
          (tester) async {
            tester.view.devicePixelRatio = 1.0;
            tester.view.physicalSize = Size(width, 900);
            addTearDown(() {
              tester.view.resetDevicePixelRatio();
              tester.view.resetPhysicalSize();
            });

            await tester.pumpWidget(
              MaterialApp(
                theme: brightness == Brightness.dark
                    ? ThemeData.dark()
                    : ThemeData.light(),
                home: MediaQuery(
                  data: MediaQueryData(
                    size: Size(width, 900),
                    viewInsets: const EdgeInsets.only(bottom: 280),
                    textScaler: const TextScaler.linear(1.3),
                  ),
                  child: Scaffold(
                    body: Center(
                      child: ConstrainedBox(
                        constraints: BoxConstraints(
                          maxWidth: width < 600 ? width : 640,
                          maxHeight: 900 * 0.9,
                        ),
                        child: DocuTrackerRegisterDocumentForm(
                          typeOptions: const [
                            DocumentType.memo,
                            DocumentType.purchaseRequest,
                          ],
                          loadContext: () async => {
                            'originating_department_id': 'dept-1',
                            'originating_department_name': 'Accounting Office',
                          },
                          checkDuplicate:
                              ({
                                required String officialDocumentNumber,
                                String? documentType,
                              }) async => {
                                'has_matches': false,
                                'match_count': 0,
                                'visible_matches': const [],
                              },
                          onSubmit: (_) async =>
                              const DocuTrackerRegistrationSubmitResult.failure(
                                'unused',
                              ),
                          onSuccess: (_) {},
                          onClose: () {},
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            );
            await tester.pumpAndSettle();

            expect(find.text('Register existing document'), findsOneWidget);
            expect(find.text('Accounting Office'), findsOneWidget);
            expect(
              find.byKey(const ValueKey('register-submit-button')),
              findsOneWidget,
            );
            expect(tester.takeException(), isNull);
          },
        );
      }
    }
  });

  group('DocuTrackerRegisterDocumentForm behavior & safety', () {
    testWidgets(
      'toggles format fields, warns on duplicate ref, preserves values on error, and prevents double submit',
      (tester) async {
        tester.view.devicePixelRatio = 1.0;
        tester.view.physicalSize = const Size(1024, 960);
        addTearDown(() {
          tester.view.resetDevicePixelRatio();
          tester.view.resetPhysicalSize();
        });

        var submitCalls = 0;
        var failFirst = true;
        final secondCompleter =
            Completer<DocuTrackerRegistrationSubmitResult>();
        DocuTrackerDocument? registeredDoc;
        DocuTrackerRegistrationDraft? lastDraft;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(
                    maxWidth: 640,
                    maxHeight: 860,
                  ),
                  child: DocuTrackerRegisterDocumentForm(
                    typeOptions: const [DocumentType.memo],
                    loadContext: () async => {
                      'originating_department_id': 'dept-1',
                      'originating_department_name': 'Accounting',
                    },
                    checkDuplicate:
                        ({
                          required String officialDocumentNumber,
                          String? documentType,
                        }) async => {
                          'has_matches': true,
                          'match_count': 1,
                          'visible_matches': [
                            {
                              'id': 'doc-existing',
                              'document_number': 'DOC-2026-000050',
                              'official_document_number':
                                  officialDocumentNumber,
                              'title': 'Prior Circular',
                            },
                          ],
                        },
                    pickFile: () async => const DocuTrackerPickedReferenceFile(
                      name: 'external_memo_scan.pdf',
                      bytes: [1, 2, 3, 4],
                    ),
                    onSubmit: (draft) async {
                      submitCalls += 1;
                      lastDraft = draft;
                      if (failFirst) {
                        failFirst = false;
                        return const DocuTrackerRegistrationSubmitResult.failure(
                          'Temporary network error. Please retry.',
                        );
                      }
                      return secondCompleter.future;
                    },
                    onSuccess: (doc) => registeredDoc = doc,
                    onClose: () {},
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Default Physical shows Physical Verification and hides Reference Attachment
        expect(find.text('PHYSICAL VERIFICATION'), findsOneWidget);
        expect(find.text('REFERENCE ATTACHMENT'), findsNothing);

        // Submit button disabled until valid
        FilledButton submitButton() => tester.widget<FilledButton>(
          find.byKey(const ValueKey('register-submit-button')),
        );
        expect(submitButton().onPressed, isNull);

        // Switch to Digital -> hides physical verification, shows attachment
        await tester.tap(
          find.byKey(const ValueKey('register-format-digital_only')),
        );
        await tester.pumpAndSettle();
        expect(find.text('PHYSICAL VERIFICATION'), findsNothing);
        expect(find.text('REFERENCE ATTACHMENT'), findsOneWidget);

        // Switch to Both -> shows both sections
        await tester.tap(
          find.byKey(const ValueKey('register-format-physical_and_digital')),
        );
        await tester.pumpAndSettle();
        expect(find.text('PHYSICAL VERIFICATION'), findsOneWidget);
        expect(find.text('REFERENCE ATTACHMENT'), findsOneWidget);

        // Fill long official number & long title
        const longRef = 'MEMO-2026-015-LGU-PLARIDEL-BUDGET-CIRCULAR-EXTENDED';
        const longTitle =
            'Annual Municipal Budget Implementation Guidelines and Supplemental Appropriations Notice for Fiscal Year 2026';
        await tester.enterText(
          find.byKey(const ValueKey('register-official-number')),
          longRef,
        );
        await tester.enterText(
          find.byKey(const ValueKey('register-title')),
          longTitle,
        );
        await tester.enterText(
          find.byKey(const ValueKey('register-page-count')),
          '6',
        );
        await tester.pump(const Duration(milliseconds: 450));
        await tester.pumpAndSettle();

        // Duplicate warning appears non-blockingly
        expect(
          find.byKey(const ValueKey('register-duplicate-warning')),
          findsOneWidget,
        );
        expect(
          find.textContaining('1 existing record uses this reference number'),
          findsOneWidget,
        );

        // Attach reference file
        await tester.ensureVisible(
          find.byKey(const ValueKey('register-pick-file')),
        );
        await tester.tap(find.byKey(const ValueKey('register-pick-file')));
        await tester.pumpAndSettle();
        expect(find.text('external_memo_scan.pdf'), findsOneWidget);

        // Check acknowledgment
        await tester.ensureVisible(
          find.byKey(const ValueKey('register-acknowledgment')),
        );
        await tester.tap(find.byKey(const ValueKey('register-acknowledgment')));
        await tester.pumpAndSettle();
        expect(submitButton().onPressed, isNotNull);

        // First submit fails recoverably -> preserves form values & idempotency key
        await tester.tap(find.byKey(const ValueKey('register-submit-button')));
        await tester.pumpAndSettle();
        expect(submitCalls, 1);
        final firstKey = lastDraft!.idempotencyKey;
        expect(
          find.text('Temporary network error. Please retry.'),
          findsOneWidget,
        );
        expect(find.text(longTitle), findsOneWidget);
        expect(find.text('external_memo_scan.pdf'), findsOneWidget);

        // Second submit stays locked while in-flight (duplicate click ignored)
        await tester.tap(find.byKey(const ValueKey('register-submit-button')));
        await tester.pump();
        await tester.tap(find.byKey(const ValueKey('register-submit-button')));
        await tester.pump();
        expect(submitCalls, 2);
        expect(lastDraft!.idempotencyKey, firstKey);

        secondCompleter.complete(
          DocuTrackerRegistrationSubmitResult.success(
            DocuTrackerDocument.fromJson({
              'id': 'doc-71',
              'document_number': 'DOC-2026-000071',
              'official_document_number': longRef,
              'registration_mode': 'external',
              'document_type': 'memo',
              'title': longTitle,
              'status': 'pending',
            }),
          ),
        );
        await tester.pumpAndSettle();
        expect(registeredDoc?.documentNumber, 'DOC-2026-000071');
        expect(registeredDoc?.isExternalRegistration, isTrue);
        expect(tester.takeException(), isNull);
      },
    );
  });

  group('Dual-ID search & compact physical verification summary', () {
    test(
      'docuTrackerDocumentMatchesSearch matches official ref and tracking number',
      () {
        final doc = DocuTrackerDocument.fromJson({
          'id': 'doc-71',
          'document_number': 'DOC-2026-000071',
          'official_document_number': 'MEMO-2026-015',
          'registration_mode': 'external',
          'originating_department_name': 'Accounting',
          'document_type': 'memo',
          'title': 'Budget Notice',
          'status': 'pending',
        });
        expect(docuTrackerDocumentMatchesSearch(doc, 'MEMO-2026-015'), isTrue);
        expect(
          docuTrackerDocumentMatchesSearch(doc, 'DOC-2026-000071'),
          isTrue,
        );
        expect(docuTrackerDocumentMatchesSearch(doc, 'Accounting'), isTrue);
        expect(docuTrackerDocumentMatchesSearch(doc, 'UNRELATED-999'), isFalse);
      },
    );

    for (final width in <double>[320, 768]) {
      testWidgets(
        'DocuTrackerPhysicalVerificationSummary renders cleanly at ${width.toInt()}px',
        (tester) async {
          tester.view.devicePixelRatio = 1.0;
          tester.view.physicalSize = Size(width, 700);
          addTearDown(() {
            tester.view.resetDevicePixelRatio();
            tester.view.resetPhysicalSize();
          });

          await tester.pumpWidget(
            MaterialApp(
              home: MediaQuery(
                data: MediaQueryData(
                  size: Size(width, 700),
                  textScaler: const TextScaler.linear(1.3),
                ),
                child: const Scaffold(
                  body: SingleChildScrollView(
                    padding: EdgeInsets.all(12),
                    child: DocuTrackerPhysicalVerificationSummary(
                      trackingNumber: 'DOC-2026-000071',
                      officialDocumentNumber:
                          'MEMO-2026-015-LONG-OFFICIAL-REFERENCE-NUMBER',
                      title:
                          'Municipal Budget Implementation Guidelines for Fiscal Year 2026 with Physical Enclosures',
                      pageCount: 6,
                      physicalCondition: 'damaged',
                      physicalConditionNotes: 'Minor tear on page 2 corner',
                      supportingAttachmentsSummary:
                          '2 signed annexes, 1 original voucher',
                      hasReferenceAttachment: true,
                    ),
                  ),
                ),
              ),
            ),
          );
          await tester.pumpAndSettle();

          expect(find.text('DOC-2026-000071'), findsOneWidget);
          expect(find.text('6 pages'), findsOneWidget);
          expect(
            find.textContaining('Damaged — Minor tear on page 2 corner'),
            findsOneWidget,
          );
          expect(
            find.text('2 signed annexes, 1 original voucher'),
            findsOneWidget,
          );
          expect(find.text('Attached in DocuTracker'), findsOneWidget);
          expect(tester.takeException(), isNull);
        },
      );
    }
  });
}
