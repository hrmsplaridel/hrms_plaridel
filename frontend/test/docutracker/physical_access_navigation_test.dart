import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/core/api/app_user.dart';
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_documents_screen.dart';
import 'package:hrms_plaridel/providers/auth_provider.dart';
import 'package:provider/provider.dart';

const _me = '00000000-0000-4000-8000-000000000011';

Future<void> _pump(
  WidgetTester tester, {
  required bool showHeader,
  Size size = const Size(1280, 900),
  ThemeData? theme,
}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = size;
  addTearDown(() {
    tester.view.resetDevicePixelRatio();
    tester.view.resetPhysicalSize();
  });
  await tester.pumpWidget(
    MultiProvider(
      providers: [
        ChangeNotifierProvider(
          create: (_) => AuthProvider()
            ..replaceUser(
              AppUser(
                id: _me,
                email: 'receiver@hrms.local',
                role: 'employee',
                fullName: 'Assigned Receiver',
              ),
            ),
        ),
        ChangeNotifierProvider(create: (_) => DocuTrackerProvider()),
      ],
      child: MaterialApp(
        theme: theme ?? AppTheme.lightTheme,
        home: Scaffold(
          body: SingleChildScrollView(
            child: DocuTrackerDocumentsScreen(
              isAdmin: false,
              showHeader: showHeader,
            ),
          ),
        ),
      ),
    ),
  );
  for (var i = 0; i < 40; i++) {
    await tester.pump(const Duration(milliseconds: 20));
  }
}

void main() {
  setUpAll(() {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      const MethodChannel('plugins.it_nomads.com/flutter_secure_storage'),
      (call) async => call.method == 'containsKey' ? false : null,
    );
    messenger.setMockMethodCallHandler(
      const MethodChannel('dev.fluttercommunity.plus/package_info'),
      (call) async => call.method == 'getAll'
          ? <String, dynamic>{
              'appName': 'HRMS Test',
              'packageName': 'hrms_plaridel',
              'version': '1.0.0',
              'buildNumber': '1',
              'buildSignature': '',
              'installerStore': null,
            }
          : null,
    );
    ApiClient.instance.init();
  });

  setUp(() {
    ApiClient.instance.dio.interceptors.clear();
    ApiClient.instance.dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          final path = options.uri.path;
          final data = switch (path) {
            '/api/docutracker/documents' => <dynamic>[],
            '/api/docutracker/document-types/creatable' => <dynamic>[],
            '/api/docutracker/routing-configs' => <dynamic>[],
            '/api/docutracker/sources/rsp/signature-requests' => <dynamic>[],
            '/api/docutracker/physical-handoffs/incidents' => <String, dynamic>{
              'incidents': <dynamic>[],
            },
            _ => <String, dynamic>{},
          };
          handler.resolve(
            Response(
              requestOptions: options,
              data: data,
              statusCode: 200,
            ),
          );
        },
      ),
    );
  });

  testWidgets('embedded documents keep one receive and recovery entry', (
    tester,
  ) async {
    await _pump(tester, showHeader: false);
    expect(find.byKey(const Key('receive-physical-entry')), findsOneWidget);
    expect(find.byKey(const Key('recovery-review-entry')), findsOneWidget);
    expect(find.text('Create Draft'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('standalone documents header does not duplicate the actions', (
    tester,
  ) async {
    await _pump(tester, showHeader: true);
    expect(find.byKey(const Key('physical-custody-actions')), findsOneWidget);
    expect(find.text('Receive physical'), findsOneWidget);
    expect(find.text('Recovery review'), findsOneWidget);
  });

  testWidgets('physical actions fit a narrow dark documents page', (
    tester,
  ) async {
    await _pump(
      tester,
      showHeader: false,
      size: const Size(390, 844),
      theme: AppTheme.darkTheme,
    );
    expect(find.text('Receive physical'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('recovery review opens from the documents actions', (
    tester,
  ) async {
    await _pump(tester, showHeader: false, size: const Size(900, 1400));
    await tester.tap(find.byKey(const Key('recovery-review-entry')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Physical recovery review'), findsOneWidget);
  });
}
