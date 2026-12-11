import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_admin_settings_screen.dart';

void main() {
  Widget wrap(Widget child, {Size size = const Size(1280, 800), bool dark = false}) {
    return MediaQuery(
      data: MediaQueryData(size: size),
      child: MaterialApp(
        theme: ThemeData.light(useMaterial3: true),
        darkTheme: ThemeData.dark(useMaterial3: true),
        themeMode: dark ? ThemeMode.dark : ThemeMode.light,
        home: child,
      ),
    );
  }

  testWidgets('opens on requested initial tab, lazy-mounts tabs, and switches without going back', (tester) async {
    tester.view.physicalSize = const Size(1280, 800);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final built = <DocuTrackerAdminSettingsTab>[];
    Map<DocuTrackerAdminSettingsTab, WidgetBuilder> builders() => {
      for (final tab in DocuTrackerAdminSettingsTab.values)
        tab: (_) {
          if (!built.contains(tab)) built.add(tab);
          return Center(child: Text('Pane: ${tab.label}'));
        },
    };

    await tester.pumpWidget(
      wrap(
        DocuTrackerAdminSettingsScreen(
          initialTab: DocuTrackerAdminSettingsTab.auditLog,
          tabBuilders: builders(),
        ),
      ),
    );

    expect(find.text('Pane: Audit log'), findsOneWidget);
    expect(built, [DocuTrackerAdminSettingsTab.auditLog]);

    // Switch directly to Escalation rules
    await tester.tap(
      find.byKey(const ValueKey('admin-settings-tab-escalationRules')),
    );
    await tester.pumpAndSettle();
    expect(find.text('Pane: Escalation rules'), findsOneWidget);
    expect(
      built,
      containsAll([
        DocuTrackerAdminSettingsTab.auditLog,
        DocuTrackerAdminSettingsTab.escalationRules,
      ]),
    );

    // Switch directly to Official signatories
    await tester.tap(
      find.byKey(const ValueKey('admin-settings-tab-officialSignatories')),
    );
    await tester.pumpAndSettle();
    expect(find.text('Pane: Official signatories'), findsOneWidget);

    // Switch directly to System access
    await tester.tap(
      find.byKey(const ValueKey('admin-settings-tab-systemAccess')),
    );
    await tester.pumpAndSettle();
    expect(find.text('Pane: System access'), findsOneWidget);
  });

  for (final size in [
    const Size(320, 640),
    const Size(390, 844),
    const Size(768, 1024),
    const Size(1280, 800),
  ]) {
    for (final dark in [false, true]) {
      testWidgets(
        'renders cleanly without overflow at ${size.width.toInt()}px (${dark ? 'dark' : 'light'})',
        (tester) async {
          tester.view.physicalSize = size;
          tester.view.devicePixelRatio = 1.0;
          addTearDown(tester.view.resetPhysicalSize);
          addTearDown(tester.view.resetDevicePixelRatio);

          await tester.pumpWidget(
            wrap(
              DocuTrackerAdminSettingsScreen(
                initialTab: DocuTrackerAdminSettingsTab.systemAccess,
                tabBuilders: {
                  for (final tab in DocuTrackerAdminSettingsTab.values)
                    tab: (_) => Center(child: Text('Body ${tab.label}')),
                },
              ),
              size: size,
              dark: dark,
            ),
          );
          await tester.pumpAndSettle();

          expect(find.byKey(const ValueKey('admin-settings-back')), findsOneWidget);
          for (final tab in DocuTrackerAdminSettingsTab.values) {
            expect(
              find.byKey(ValueKey('admin-settings-tab-${tab.name}')),
              findsOneWidget,
            );
          }
          expect(tester.takeException(), isNull);
        },
      );
    }
  }
}
