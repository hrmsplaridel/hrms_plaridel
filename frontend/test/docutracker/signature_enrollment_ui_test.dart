import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_enrollment.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_signature_verification_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_my_signature_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_signature_dialog.dart';

const _samplePngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

void main() {
  Widget wrap(
    Widget child, {
    Size size = const Size(1024, 800),
    bool dark = false,
  }) {
    return MediaQuery(
      data: MediaQueryData(size: size),
      child: MaterialApp(
        theme: ThemeData.light(useMaterial3: true),
        darkTheme: ThemeData.dark(useMaterial3: true),
        themeMode: dark ? ThemeMode.dark : ThemeMode.light,
        home: Scaffold(body: Center(child: child)),
      ),
    );
  }

  testWidgets(
    'strict signing uses the server-selected specimen on a compact screen',
    (tester) async {
      tester.view.physicalSize = const Size(360, 620);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final provider = DocuTrackerProvider();
      addTearDown(provider.dispose);
      DocuTrackerSignatureChoice? choice;
      await tester.pumpWidget(
        wrap(
          Builder(
            builder: (context) {
              return TextButton(
                onPressed: () async {
                  choice = await showDocuTrackerSignatureDialog(
                    context,
                    provider: provider,
                    nativeSigning: true,
                    title: 'Sign and Approve',
                    loadEnrollment: () async =>
                        DocuTrackerSignatureEnrollmentState(
                          schemaReady: true,
                          enforcementMode: 'enforce',
                          allowUploadedEnrollment: false,
                          status: 'active',
                          canVerify: false,
                          active: DocuTrackerSignatureEnrollmentRecord(
                            id: 'enr-1',
                            userId: 'me',
                            versionNo: 2,
                            assetId: 'active-asset',
                            status: 'active',
                            isReplacement: true,
                            imageBase64: _samplePngB64,
                          ),
                        ),
                  );
                },
                child: const Text('Open'),
              );
            },
          ),
        ),
      );
      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();
      expect(find.text('Verified signature · v2'), findsOneWidget);
      for (final option in ['Draw', 'Upload', 'Saved']) {
        expect(find.text(option), findsNothing);
      }
      await tester.tap(find.widgetWithText(FilledButton, 'Sign and Approve'));
      await tester.pumpAndSettle();
      expect(choice?.previewBytes, isNotEmpty);
      expect(choice?.signatureAssetId, isNull);
      expect(choice?.imageBytes, isNull);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'delegated signing in warn mode sends pending employees to My Signature',
    (tester) async {
      final provider = DocuTrackerProvider();
      addTearDown(provider.dispose);
      await tester.pumpWidget(
        wrap(
          Builder(
            builder: (context) {
              return TextButton(
                onPressed: () => showDocuTrackerSignatureDialog(
                  context,
                  provider: provider,
                  nativeSigning: true,
                  requiresVerified: true,
                  title: 'Sign and Forward',
                  loadEnrollment: () async =>
                      const DocuTrackerSignatureEnrollmentState(
                        schemaReady: true,
                        enforcementMode: 'warn',
                        allowUploadedEnrollment: false,
                        status: 'pending_verification',
                        canVerify: false,
                      ),
                ),
                child: const Text('Open'),
              );
            },
          ),
          dark: true,
        ),
      );
      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('awaiting independent verification'),
        findsOneWidget,
      );
      expect(find.text('Draw'), findsNothing);
      expect(
        find.widgetWithText(FilledButton, 'Sign and Forward'),
        findsNothing,
      );
      await tester.tap(find.widgetWithText(FilledButton, 'My Signature'));
      await tester.pumpAndSettle();
      expect(find.byType(DocuTrackerMySignaturePanel), findsOneWidget);
    },
  );

  testWidgets(
    'My Signature displays Verified & active status with replacement and revoke actions',
    (tester) async {
      final activeState = DocuTrackerSignatureEnrollmentState(
        schemaReady: true,
        enforcementMode: 'warn',
        allowUploadedEnrollment: false,
        status: 'active',
        canVerify: false,
        active: DocuTrackerSignatureEnrollmentRecord(
          id: 'enr-1',
          userId: 'u-1',
          versionNo: 1,
          assetId: 'asset-1',
          status: 'active',
          isReplacement: false,
          verifiedByName: 'HR Officer',
          verifiedAt: DateTime(2026, 12, 11, 10, 0),
          verificationMethod: 'hr_signature_card',
          imageBase64: _samplePngB64,
        ),
      );

      await tester.pumpWidget(
        wrap(
          SizedBox(
            width: 480,
            child: DocuTrackerMySignaturePanel(
              loadState: () async => activeState,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Verified & active'), findsOneWidget);
      expect(find.text('Version 1'), findsOneWidget);
      expect(find.text('Request replacement'), findsOneWidget);
      expect(find.text('Revoke signature'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'My Signature shows draw-only enrollment form and validates empty canvas',
    (tester) async {
      const notEnrolled = DocuTrackerSignatureEnrollmentState(
        schemaReady: true,
        enforcementMode: 'warn',
        allowUploadedEnrollment: false,
        status: 'not_enrolled',
        canVerify: false,
      );

      await tester.pumpWidget(
        wrap(
          SizedBox(
            width: 480,
            child: DocuTrackerMySignaturePanel(
              loadState: () async => notEnrolled,
              onSubmitEnrollment:
                  ({
                    required Uint8List imageBytes,
                    String? requestReason,
                  }) async => DocuTrackerSignatureEnrollmentRecord(
                    id: 'enr-new',
                    userId: 'u-1',
                    versionNo: 1,
                    assetId: 'a-1',
                    status: 'pending_verification',
                    isReplacement: false,
                    imageBase64: base64Encode(imageBytes),
                  ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('my-signature-enroll-btn')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('my-signature-canvas')), findsOneWidget);
      // No upload button should exist in draw-only enrollment mode.
      expect(find.textContaining('Upload'), findsNothing);

      final submitBtn = find.byKey(const ValueKey('my-signature-submit-btn'));
      await tester.ensureVisible(submitBtn);
      await tester.pumpAndSettle();
      await tester.tap(submitBtn);
      await tester.pumpAndSettle();
      expect(find.text('Draw your personal signature first.'), findsOneWidget);
    },
  );

  testWidgets(
    'Signature verification queue blocks self-verification and supports independent approval',
    (tester) async {
      String? verifiedId;
      final items = [
        const DocuTrackerSignatureEnrollmentRecord(
          id: 'enr-self',
          userId: 'u-me',
          versionNo: 1,
          assetId: 'a-self',
          status: 'pending_verification',
          isReplacement: false,
          employeeName: 'Self Officer',
          employeeDepartment: 'HR Office',
          imageBase64: _samplePngB64,
          canVerifyThis: false,
        ),
        const DocuTrackerSignatureEnrollmentRecord(
          id: 'enr-other',
          userId: 'u-other',
          versionNo: 1,
          assetId: 'a-other',
          status: 'pending_verification',
          isReplacement: false,
          employeeName: 'Juan Dela Cruz',
          employeeDepartment: 'Accounting Office',
          imageBase64: _samplePngB64,
          canVerifyThis: true,
        ),
      ];

      await tester.pumpWidget(
        wrap(
          DocuTrackerSignatureVerificationScreen(
            embedded: true,
            loadQueue: (_) async => items,
            onVerify:
                ({
                  required String enrollmentId,
                  required String verificationMethod,
                  String? verificationRemarks,
                }) async {
                  verifiedId = enrollmentId;
                },
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Tap self item -> independent verification block shown, no approve button
      await tester.tap(find.text('Self Officer'));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Independent verification is required'),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('sig-verify-approve-btn')),
        findsNothing,
      );
      await tester.tap(find.byIcon(Icons.close_rounded));
      await tester.pumpAndSettle();

      // Tap other employee -> verify & activate succeeds
      await tester.tap(find.text('Juan Dela Cruz'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('sig-verify-approve-btn')));
      await tester.pumpAndSettle();
      expect(verifiedId, 'enr-other');
    },
  );

  testWidgets('Verification screen shows access-required guidance on HTTP 403', (
    tester,
  ) async {
    await tester.pumpWidget(
      wrap(
        DocuTrackerSignatureVerificationScreen(
          embedded: true,
          loadQueue: (_) async {
            throw const DocuTrackerRequestException(
              'You are not authorized to verify personal signature enrollments.',
              statusCode: 403,
              code: 'FORBIDDEN',
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Signature verification access required'), findsOneWidget);
    expect(find.textContaining('Verify personal signatures'), findsWidgets);
    expect(find.textContaining('Check your connection'), findsNothing);
    expect(find.text('Check again'), findsOneWidget);
  });

  testWidgets(
    'My Signature shows Verify employee signatures button only when canVerify is true',
    (tester) async {
      var opened = false;
      await tester.pumpWidget(
        wrap(
          DocuTrackerMySignaturePanel(
            key: const ValueKey('verifier'),
            loadState: () async => const DocuTrackerSignatureEnrollmentState(
              schemaReady: true,
              enforcementMode: 'warn',
              allowUploadedEnrollment: false,
              status: 'not_enrolled',
              canVerify: true,
            ),
            onOpenVerificationQueue: () => opened = true,
          ),
        ),
      );
      await tester.pumpAndSettle();

      final btn = find.byKey(const ValueKey('my-signature-open-queue-btn'));
      expect(btn, findsOneWidget);
      await tester.tap(btn);
      await tester.pumpAndSettle();
      expect(opened, isTrue);

      await tester.pumpWidget(
        wrap(
          DocuTrackerMySignaturePanel(
            key: const ValueKey('non-verifier'),
            loadState: () async => const DocuTrackerSignatureEnrollmentState(
              schemaReady: true,
              enforcementMode: 'warn',
              allowUploadedEnrollment: false,
              status: 'not_enrolled',
              canVerify: false,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('my-signature-open-queue-btn')),
        findsNothing,
      );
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
        'My Signature renders cleanly without overflow at ${size.width.toInt()}px (${dark ? 'dark' : 'light'})',
        (tester) async {
          tester.view.physicalSize = size;
          tester.view.devicePixelRatio = 1.0;
          addTearDown(tester.view.resetPhysicalSize);
          addTearDown(tester.view.resetDevicePixelRatio);

          await tester.pumpWidget(
            wrap(
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 480),
                child: DocuTrackerMySignaturePanel(
                  loadState: () async =>
                      const DocuTrackerSignatureEnrollmentState(
                        schemaReady: true,
                        enforcementMode: 'warn',
                        allowUploadedEnrollment: false,
                        status: 'not_enrolled',
                        canVerify: false,
                      ),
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
