import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_transition_signature.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_supplemental_preview.dart';

void main() {
  test(
    'supplemental request identifies the official slot without sending ink',
    () {
      final request = const DocuTrackerTransitionSignature(
        supplementalOriginalFieldId: 'original-slot',
      ).toJson();
      expect(request['supplemental_original_field_id'], 'original-slot');
      expect(request['field_id'], isNull);
      expect(request.containsKey('image_base64'), isFalse);
    },
  );

  testWidgets(
    'supplemental evidence has separate pages on a narrow dark display',
    (tester) async {
      tester.view.physicalSize = const Size(350, 600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final signatures = [
        for (final name in ['First signer', 'Second signer'])
          DocuTrackerSupplementalSignature.fromJson({
            'integrity_status': 'verified',
            'signer_name': name,
            'responsibility': 'Approved by',
            'step_label': 'Final review',
            'signed_at': '2026-12-14T00:00:00Z',
            'action': 'supplemental_sign_and_approve',
          }),
      ];
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData.dark(),
          home: Scaffold(
            body: DocuTrackerSupplementalPreview(
              reference: 'MEMO-1',
              signatures: signatures,
            ),
          ),
        ),
      );
      expect(find.text('MEMO-1'), findsOneWidget);
      expect(find.text('First signer'), findsOneWidget);
      expect(find.text('Second signer'), findsNothing);
      await tester.tap(find.byTooltip('Next supplemental page'));
      await tester.pumpAndSettle();
      expect(find.text('Second signer'), findsOneWidget);
      expect(find.text('2 of 2'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );
}
