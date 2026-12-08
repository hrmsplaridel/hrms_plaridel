import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/widgets/docutracker_effective_access_preview.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/widgets/docutracker_physical_access_section.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_receive_physical_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_physical_custody_card.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_effective_access_preview.dart';
import 'package:hrms_plaridel/features/docutracker/services/employee_directory_lookup.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

void main() {
  test(
    'sender custody status names the label and receivers without a token',
    () {
      expect(physicalQrLabelStatus(true), 'Active');
      expect(physicalQrLabelStatus(false), 'No active label');
      expect(
        physicalReceiverNames(['Emma Reyes', 'John Cruz']),
        'Emma Reyes, John Cruz',
      );
      expect(physicalReceiverNames(null), 'Not assigned');
    },
  );

  test('camera failures name the manual fallback', () {
    expect(
      physicalScanFailureMessage(
        const MobileScannerException(
          errorCode: MobileScannerErrorCode.permissionDenied,
        ),
      ),
      contains('Camera permission was denied'),
    );
    expect(
      physicalScanFailureMessage(
        const MobileScannerException(
          errorCode: MobileScannerErrorCode.unsupported,
        ),
      ),
      contains('No camera is available'),
    );
    expect(
      physicalScanFailureMessage(
        const MobileScannerException(
          errorCode: MobileScannerErrorCode.unsupported,
          errorDetails: MobileScannerErrorDetails(message: 'browser blocked'),
        ),
      ),
      contains('browser'),
    );
    expect(
      physicalScanFailureMessage(
        const MobileScannerException(
          errorCode: MobileScannerErrorCode.genericError,
        ),
      ),
      contains('scanner failed'),
    );
  });

  test('lookup failures stay user-facing and do not reveal a handoff', () {
    final lookupMiss = physicalReceivingNotice(
      DioException(
        requestOptions: RequestOptions(path: '/physical-handoffs/lookup'),
        type: DioExceptionType.badResponse,
        response: Response(
          requestOptions: RequestOptions(path: '/physical-handoffs/lookup'),
          statusCode: 404,
          data: {'error': 'No pending physical handoff matches that code.'},
        ),
      ),
      lookup: true,
    );
    expect(lookupMiss, physicalLookupUnavailableNotice);
    expect(lookupMiss.message, isNot(contains('handoff')));
    expect(lookupMiss.message, isNot(contains('Dio')));

    final expired = physicalReceivingNotice(
      DioException(
        requestOptions: RequestOptions(path: '/physical-handoffs/lookup'),
        type: DioExceptionType.badResponse,
        response: Response(
          requestOptions: RequestOptions(path: '/physical-handoffs/lookup'),
          statusCode: 401,
          data: {'error': 'jwt expired'},
        ),
      ),
      lookup: true,
    );
    expect(expired.message, contains('Sign in again'));
    expect(expired.message, isNot(contains('jwt')));

    final offline = physicalReceivingNotice(
      DioException(
        requestOptions: RequestOptions(path: '/physical-handoffs/lookup'),
        type: DioExceptionType.connectionError,
        message: 'XMLHttpRequest error',
      ),
      lookup: true,
    );
    expect(offline.title, 'Connection problem');
    expect(offline.message, isNot(contains('XMLHttpRequest')));

    final conflict = physicalReceivingNotice(
      DioException(
        requestOptions: RequestOptions(path: '/receive'),
        type: DioExceptionType.badResponse,
        response: Response(
          requestOptions: RequestOptions(path: '/receive'),
          statusCode: 409,
          data: {'error': 'This handoff was received by someone else.'},
        ),
      ),
      lookup: false,
    );
    expect(conflict.message, 'This handoff was received by someone else.');

    final leaked = physicalReceivingNotice(
      DioException(
        requestOptions: RequestOptions(path: '/receive'),
        type: DioExceptionType.badResponse,
        response: Response(
          requestOptions: RequestOptions(path: '/receive'),
          statusCode: 500,
          data: {'error': 'postgres exception at token hash'},
        ),
      ),
      lookup: false,
    );
    expect(leaked.message, isNot(contains('postgres')));
    expect(leaked.message, isNot(contains('token')));
  });

  testWidgets('unavailable lookup offers retry, manual receive, and pending', (
    tester,
  ) async {
    var action = '';
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PhysicalReceivingNoticeView(
            notice: physicalLookupUnavailableNotice,
            onTryAgain: () => action = 'again',
            onManual: () => action = 'manual',
            onPending: () => action = 'pending',
          ),
        ),
      ),
    );
    expect(find.text('Unable to receive document'), findsOneWidget);
    expect(find.text('Try again'), findsOneWidget);
    expect(find.text('Switch to manual receive'), findsOneWidget);
    expect(find.text('Return to pending documents'), findsOneWidget);
    await tester.tap(find.text('Switch to manual receive'));
    expect(action, 'manual');
    expect(tester.takeException(), isNull);
  });

  testWidgets('receipt stays disabled until possession is confirmed', (
    tester,
  ) async {
    var inHand = false;
    var confirmed = false;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: StatefulBuilder(
            builder: (context, setState) {
              return Column(
                children: [
                  CheckboxListTile(
                    value: inHand,
                    onChanged: (value) =>
                        setState(() => inHand = value == true),
                    title: const Text(
                      'The original physical document is in my possession',
                    ),
                  ),
                  PhysicalPossessionConfirmButton(
                    inHand: inHand,
                    busy: false,
                    onPressed: () => confirmed = true,
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
    await tester.tap(find.text('Confirm receipt'));
    await tester.pump();
    expect(confirmed, isFalse);
    await tester.tap(find.byType(Checkbox));
    await tester.pump();
    await tester.tap(find.text('Confirm receipt'));
    await tester.pump();
    expect(confirmed, isTrue);
    expect(tester.takeException(), isNull);
  });

  testWidgets('scan failure offers manual receive in both themes', (
    tester,
  ) async {
    for (final theme in [AppTheme.lightTheme, AppTheme.darkTheme]) {
      await tester.pumpWidget(
        MaterialApp(
          theme: theme,
          home: Scaffold(
            body: PhysicalScanFailure(
              message: 'Camera permission was denied.',
              onManual: () {},
            ),
          ),
        ),
      );
      expect(find.text('Switch to manual receive'), findsOneWidget);
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('physical custody controls explain allow and relationship', (
    tester,
  ) async {
    String? changed;
    bool? granted;
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 1200);
    addTearDown(() {
      tester.view.resetDevicePixelRatio();
      tester.view.resetPhysicalSize();
    });
    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.darkTheme,
        home: Scaffold(
          body: SingleChildScrollView(
            child: DocuTrackerPhysicalAccessSection(
              values: const {'receive_physical': null},
              onChanged: (action, value) {
                changed = action;
                granted = value;
              },
            ),
          ),
        ),
      ),
    );
    expect(find.text('Receive Physical Documents'), findsOneWidget);
    expect(find.text('Resolve Custody Incidents'), findsOneWidget);
    expect(find.textContaining('not proof'), findsOneWidget);
    await tester.tap(find.widgetWithText(ChoiceChip, 'Explicit allow').first);
    await tester.pump();
    expect(changed, 'receive_physical');
    expect(granted, isTrue);
    expect(tester.takeException(), isNull);
  });

  testWidgets('effective access preview labels a physical grant as conditional', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1100, 1400);
    addTearDown(() {
      tester.view.resetDevicePixelRatio();
      tester.view.resetPhysicalSize();
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: DocuTrackerEffectiveAccessPreviewCard(
              employees: const [
                EmployeeDirectoryEntry(
                  id: '33333333-3333-4333-8333-333333333333',
                  fullName: 'Assigned Receiver',
                  roleId: 'employee',
                ),
              ],
              selectedUserId: '33333333-3333-4333-8333-333333333333',
              documentType: 'memo',
              documentTypes: const ['*', 'memo'],
              documentTypeLabel: (value) => value,
              roleLabel: (value) => value,
              hasUnsavedChanges: false,
              loading: false,
              error: null,
              preview: DocuTrackerEffectiveAccessPreview.fromJson({
                'basis': 'saved_policy',
                'document_type': 'memo',
                'user': {'full_name': 'Assigned Receiver', 'role': 'employee'},
                'actions': [
                  {
                    'action': 'receive_physical',
                    'outcome': 'conditional',
                    'type_rule': 'relationship',
                    'source_kind': 'none',
                    'precedence': 'No employee exception or role rule matches.',
                    'summary':
                        'No receive rule is saved. Designated receivers can still confirm an assigned original.',
                    'conditions': [
                      'The person is a designated receiver for this handoff.',
                    ],
                  },
                ],
              }),
              onUserChanged: (_) {},
            ),
          ),
        ),
      ),
    );
    expect(find.text('Receive Physical Documents'), findsOneWidget);
    expect(find.text('Depends on document'), findsOneWidget);
    expect(find.textContaining('Designated receivers'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
