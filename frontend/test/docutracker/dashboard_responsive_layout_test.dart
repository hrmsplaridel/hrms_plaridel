import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/core/api/app_user.dart';
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_dashboard_screen.dart';
import 'package:hrms_plaridel/providers/auth_provider.dart';
import 'package:provider/provider.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const secureStorage = MethodChannel(
    'plugins.it_nomads.com/flutter_secure_storage',
  );
  const packageInfo = MethodChannel('dev.fluttercommunity.plus/package_info');

  setUpAll(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(secureStorage, (call) async {
          if (call.method == 'containsKey') return false;
          return null;
        });
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(packageInfo, (call) async {
          if (call.method != 'getAll') return null;
          return <String, dynamic>{
            'appName': 'HRMS Test',
            'packageName': 'hrms_plaridel',
            'version': '1.0.0',
            'buildNumber': '1',
            'buildSignature': '',
            'installerStore': null,
          };
        });

    ApiClient.instance.init();
    ApiClient.instance.dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          final path = options.uri.path;
          final data = switch (path) {
            '/api/docutracker/permission-explain' => <String, dynamic>{
              'final_decision': true,
            },
            '/api/docutracker/routing-configs' => <dynamic>[],
            '/api/docutracker/documents' => <dynamic>[
              <String, dynamic>{
                'id': '00000000-0000-4000-8000-000000000011',
                'document_number': 'DOC-2026-000069',
                'document_type': 'memo',
                'title': 'TEST ONLY destination verification',
                'status': 'overdue',
                'current_step': 1,
                'current_holder_id': '00000000-0000-4000-8000-000000000099',
                'assignee_name': 'Emma Reyes',
                'needs_admin_intervention': true,
              },
              <String, dynamic>{
                'id': '00000000-0000-4000-8000-000000000012',
                'document_number': 'DOC-2026-000068',
                'document_type': 'memo',
                'title': 'Routine office memorandum',
                'status': 'in_review',
                'current_step': 1,
                'created_by': '00000000-0000-4000-8000-000000000099',
                'current_holder_id': '00000000-0000-4000-8000-000000000099',
                'assignee_name': 'Emma Reyes',
              },
            ],
            '/api/docutracker/notifications' => <dynamic>[
              <String, dynamic>{
                'id': 'notif-1',
                'type': 'overdue',
                'title': 'Admin intervention required',
                'body':
                    'Document "QR Code Testing" cannot auto-route and requires admin review.',
                'created_at': DateTime.now().toIso8601String(),
              },
              <String, dynamic>{
                'id': 'notif-2',
                'type': 'deadline_near',
                'title': 'Physical receipt overdue',
                'body': 'DOC-2026-000069 is still awaiting the original copy.',
                'created_at': DateTime.now().toIso8601String(),
              },
            ],
            '/api/docutracker/department-queue' => <dynamic>[],
            _ => <String, dynamic>{},
          };
          handler.resolve(
            Response<dynamic>(
              requestOptions: options,
              statusCode: 200,
              data: data,
            ),
          );
        },
      ),
    );
  });

  Future<void> pumpDashboard(
    WidgetTester tester, {
    required bool isAdmin,
    required double width,
  }) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = Size(width, 1000);
    addTearDown(() {
      tester.view.resetDevicePixelRatio();
      tester.view.resetPhysicalSize();
    });

    final auth = AuthProvider()
      ..replaceUser(
        AppUser(
          id: '00000000-0000-4000-8000-000000000099',
          email: isAdmin ? 'admin@test.local' : 'employee@test.local',
          fullName: 'Emma Reyes',
          role: isAdmin ? 'admin' : 'employee',
        ),
      );
    final provider = DocuTrackerProvider();

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<AuthProvider>.value(value: auth),
          ChangeNotifierProvider<DocuTrackerProvider>.value(value: provider),
        ],
        child: MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: DocuTrackerDashboardScreen(
                isAdmin: isAdmin,
                showTitle: false,
                embedded: true,
              ),
            ),
          ),
        ),
      ),
    );
    for (var i = 0; i < 40; i++) {
      await tester.pump(const Duration(milliseconds: 25));
      if (find.text('Recent Activity').evaluate().isNotEmpty &&
          provider.documents.isNotEmpty) {
        break;
      }
    }
    await tester.pump();
  }

  for (final width in <double>[360, 768, 1280]) {
    testWidgets(
      'admin embedded dashboard renders cleanly at ${width.toInt()}px',
      (tester) async {
        await pumpDashboard(tester, isAdmin: true, width: width);

        expect(find.text('All Documents'), findsWidgets);
        expect(find.text('Recent Activity'), findsOneWidget);
        expect(find.text('TEST ONLY destination verification'), findsWidgets);
        expect(tester.takeException(), isNull);
      },
    );

    testWidgets(
      'employee embedded dashboard renders cleanly at ${width.toInt()}px',
      (tester) async {
        await pumpDashboard(tester, isAdmin: false, width: width);

        expect(find.text('Drafts'), findsOneWidget);
        expect(find.text('Recent Activity'), findsOneWidget);
        expect(tester.takeException(), isNull);
      },
    );
  }
}
