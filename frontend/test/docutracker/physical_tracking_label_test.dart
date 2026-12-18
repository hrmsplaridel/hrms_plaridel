import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_tracking_label.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_tracking_scanner.dart';

void main() {
  test(
    'tracking labels generate compact and A4 PDFs from the same payload',
    () async {
      const payload =
          'docutracker:document:v1:6124fa13-eb38-4deb-9dd1-b9b6d5b362fc';
      const reference = 'DOC-2026-000073';
      final output = Platform.environment['DOCUTRACKER_QR_FIXTURE_OUTPUT'];
      for (final compact in [true, false]) {
        final bytes = await buildDocuTrackerTrackingLabel(
          reference: reference,
          payload: payload,
          compact: compact,
        );
        expect(ascii.decode(bytes.take(4).toList()), '%PDF');
        if (output != null) {
          final name = compact ? 'compact' : 'a4';
          await File('$output/$name.pdf').writeAsBytes(bytes);
        }
      }
    },
  );

  testWidgets(
    'scanner can return the printed reference without opening a camera',
    (tester) async {
      String? found;
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) {
              return Scaffold(
                body: TextButton(
                  onPressed: () async {
                    found = await scanDocuTrackerTrackingCode(context);
                  },
                  child: const Text('Scan QR Code'),
                ),
              );
            },
          ),
        ),
      );
      await tester.tap(find.text('Scan QR Code'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'DOC-2026-000073');
      await tester.tap(find.text('Find document'));
      await tester.pumpAndSettle();
      expect(found, 'DOC-2026-000073');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.windows),
  );
}
