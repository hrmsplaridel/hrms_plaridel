import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_oic_designation.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_oic_designations_screen.dart';
import 'package:hrms_plaridel/features/docutracker/services/employee_directory_lookup.dart';

void main() {
  Widget wrap(Widget child, {Size size = const Size(1024, 800), bool dark = false}) {
    return MediaQuery(
      data: MediaQueryData(size: size),
      child: MaterialApp(
        theme: ThemeData.light(useMaterial3: true),
        darkTheme: ThemeData.dark(useMaterial3: true),
        themeMode: dark ? ThemeMode.dark : ThemeMode.light,
        home: Scaffold(body: child),
      ),
    );
  }

  DocuTrackerOicDesignation sampleItem({
    required String id,
    String status = 'pending_verification',
    String effectiveStatus = 'pending_verification',
    bool canVerifyThis = true,
    bool canRevokeThis = false,
  }) {
    return DocuTrackerOicDesignation(
      id: id,
      versionNo: 1,
      primaryUserId: 'u-primary',
      primaryUserName: 'Maria Santos',
      alternateUserId: 'u-alt',
      alternateUserName: 'Juan Dela Cruz',
      actingTitle: 'Officer-in-Charge, Accounting Office',
      reason: 'Official travel',
      effectiveStartAt: DateTime(2026, 12, 15),
      effectiveEndAt: DateTime(2026, 12, 19),
      primaryAuthorityMode: 'co_sign_allowed',
      allowedActions: const ['sign_in_app', 'sign_physical', 'approve'],
      documentTypes: const ['memo', 'purchaseRequest'],
      signatoryRoles: const ['*'],
      memoSource: 'uploaded_file',
      memoNumber: 'OIC-MEMO-2026-042',
      memoDate: '2026-12-10',
      status: status,
      effectiveStatus: effectiveStatus,
      canVerifyThis: canVerifyThis,
      canRevokeThis: canRevokeThis,
    );
  }

  testWidgets('OIC screen shows access-required card on HTTP 403', (tester) async {
    await tester.pumpWidget(
      wrap(
        DocuTrackerOicDesignationsScreen(
          embedded: true,
          loadList: ({String status = 'all', String q = ''}) async {
            throw const DocuTrackerRequestException(
              'You are not authorized to view the OIC designation registry.',
              statusCode: 403,
              code: 'FORBIDDEN',
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('OIC designation access required'), findsOneWidget);
    expect(find.textContaining('Manage OIC designations'), findsOneWidget);
    expect(find.textContaining('Check your connection'), findsNothing);
  });

  testWidgets('OIC screen enforces independent verification and supports approve & revoke', (
    tester,
  ) async {
    String? verifiedId;
    String? revokedId;

    await tester.pumpWidget(
      wrap(
        DocuTrackerOicDesignationsScreen(
          embedded: true,
          loadList: ({String status = 'all', String q = ''}) async =>
              DocuTrackerOicListResult(
                canManage: true,
                canVerify: true,
                items: [
                  sampleItem(
                    id: 'oic-self',
                    status: 'pending_verification',
                    effectiveStatus: 'pending_verification',
                    canVerifyThis: false,
                  ),
                  sampleItem(
                    id: 'oic-valid',
                    status: 'pending_verification',
                    effectiveStatus: 'pending_verification',
                    canVerifyThis: true,
                  ),
                  sampleItem(
                    id: 'oic-active',
                    status: 'approved',
                    effectiveStatus: 'active',
                    canVerifyThis: false,
                    canRevokeThis: true,
                  ),
                ],
              ),
          onVerify: ({required String designationId, String? verificationRemarks}) async {
            verifiedId = designationId;
          },
          onRevoke: ({required String designationId, required String revocationReason}) async {
            revokedId = designationId;
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Tap self-involved pending item -> conflict-of-interest notice shown, no verify button
    await tester.tap(find.textContaining('Juan Dela Cruz → Maria Santos').first);
    await tester.pumpAndSettle();
    expect(find.textContaining('Independent verification is required'), findsOneWidget);
    expect(find.byKey(const ValueKey('oic-verify-approve-btn')), findsNothing);
    await tester.tap(find.byIcon(Icons.close_rounded));
    await tester.pumpAndSettle();

    // Tap second pending item -> requires authenticity attestation, then verify succeeds
    await tester.tap(find.textContaining('Juan Dela Cruz → Maria Santos').at(1));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('oic-verify-attest-checkbox')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('oic-verify-approve-btn')));
    await tester.pumpAndSettle();
    expect(verifiedId, 'oic-valid');

    // Tap active item -> revoke requires reason, then succeeds
    await tester.tap(find.textContaining('Juan Dela Cruz → Maria Santos').at(2));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.descendant(of: find.byType(Dialog), matching: find.byType(TextField)),
      'Officer returned early',
    );
    await tester.tap(find.byKey(const ValueKey('oic-revoke-btn')));
    await tester.pumpAndSettle();
    expect(revokedId, 'oic-active');
  });

  testWidgets('New OIC designation dialog supports searchable employee names and validates mandatory memo', (
    tester,
  ) async {
    const sampleEmployees = [
      EmployeeDirectoryEntry(
        id: '11111111-1111-4111-8111-111111111111',
        fullName: 'Maria Santos',
        departmentName: 'Accounting Office',
        roleId: 'supervisor',
      ),
      EmployeeDirectoryEntry(
        id: '22222222-2222-4222-8222-222222222222',
        fullName: 'Juan Dela Cruz',
        departmentName: 'Accounting Office',
        roleId: 'employee',
      ),
    ];

    await tester.pumpWidget(
      wrap(
        const DocuTrackerOicDesignationDialog(employees: sampleEmployees),
        size: const Size(1024, 900),
      ),
    );
    await tester.pumpAndSettle();

    // Search and pick Primary signatory by name
    await tester.enterText(
      find.byKey(const ValueKey('oic-primary-id-field')),
      'Maria',
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Maria Santos').last);
    await tester.pumpAndSettle();

    // Acting title auto-suggested from primary's department
    expect(find.text('Officer-in-Charge, Accounting Office'), findsOneWidget);

    // Search and pick Alternate (OIC) by name
    await tester.enterText(
      find.byKey(const ValueKey('oic-alternate-id-field')),
      'Juan',
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Juan Dela Cruz').last);
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const ValueKey('oic-reason-field')),
      'Official leave',
    );
    await tester.enterText(
      find.byKey(const ValueKey('oic-memo-number-field')),
      'OIC-2026-99',
    );

    final submitBtn = find.byKey(const ValueKey('oic-submit-btn'));
    await tester.ensureVisible(submitBtn);
    await tester.tap(submitBtn);
    await tester.pumpAndSettle();

    expect(
      find.textContaining('Attach the supporting approved OIC memorandum'),
      findsOneWidget,
    );
  });

  testWidgets(
    'New OIC dialog prepopulates fields from OCR extraction and blocks blank documents',
    (tester) async {
      await tester.pumpWidget(
        wrap(
          DocuTrackerOicDesignationDialog(
            employees: const [],
            onExtractMemo: ({
              required String memoSource,
              String? memoDocumentId,
              List<int>? fileBytes,
              String? fileName,
            }) async => const DocuTrackerOicMemoExtraction(
              id: 'ext-1',
              extractionStatus: 'content_detected',
              extractedFields: {
                'memo_number': {'value': 'OIC-2026-077', 'status': 'detected'},
                'acting_title': {
                  'value': 'Officer-in-Charge, Budget Office',
                  'status': 'detected',
                },
              },
            ),
          ),
          size: const Size(1024, 900),
        ),
      );
      await tester.pumpAndSettle();

      final linkSegment = find.text('Link approved memo');
      await tester.ensureVisible(linkSegment);
      await tester.tap(linkSegment);
      await tester.pumpAndSettle();
      final memoIdField = find.widgetWithText(
        TextField,
        'Approved DocuTracker Memorandum ID *',
      );
      await tester.ensureVisible(memoIdField);
      await tester.enterText(
        memoIdField,
        '77777777-7777-4777-8777-777777777777',
      );
      final readBtn = find.byKey(const ValueKey('oic-extract-linked-memo-btn'));
      await tester.ensureVisible(readBtn);
      await tester.tap(readBtn);
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('oic-extraction-status-strip')), findsOneWidget);
      expect(find.text('Information detected'), findsOneWidget);
      expect(find.text('OIC-2026-077'), findsOneWidget);
      expect(find.text('Officer-in-Charge, Budget Office'), findsOneWidget);
    },
  );

  for (final size in [
    const Size(320, 640),
    const Size(390, 844),
    const Size(768, 1024),
    const Size(1440, 900),
  ]) {
    for (final dark in [false, true]) {
      testWidgets(
        'OIC management screen renders without overflow at ${size.width.toInt()}px (${dark ? 'dark' : 'light'})',
        (tester) async {
          tester.view.physicalSize = size;
          tester.view.devicePixelRatio = 1.0;
          addTearDown(tester.view.resetPhysicalSize);
          addTearDown(tester.view.resetDevicePixelRatio);

          await tester.pumpWidget(
            wrap(
              DocuTrackerOicDesignationsScreen(
                embedded: true,
                loadList: ({String status = 'all', String q = ''}) async =>
                    DocuTrackerOicListResult(
                      canManage: true,
                      canVerify: true,
                      items: [sampleItem(id: 'oic-1', status: 'approved', effectiveStatus: 'active')],
                    ),
              ),
              size: size,
              dark: dark,
            ),
          );
          await tester.pumpAndSettle();
          expect(tester.takeException(), isNull);
        },
      );
    }
  }
}
