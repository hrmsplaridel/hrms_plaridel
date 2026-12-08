import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_documents_screen.dart';
import 'package:provider/provider.dart';

DocuTrackerDocument _document({
  required String id,
  required String module,
  String? sourceTable,
}) {
  return DocuTrackerDocument.fromJson({
    'id': id,
    'document_type': module == 'dtr' ? 'dtr' : 'memo',
    'title': 'Required $id',
    'status': 'pending',
    'source_module': module,
    'source_table': sourceTable,
    'source_record_id': id,
    'source_only': module != 'docutracker',
  });
}

DocuTrackerRspSignatureRequest _longFormRequest() {
  return DocuTrackerRspSignatureRequest.fromJson({
    'source_module': 'rsp',
    'source_table': 'individual_development_plans',
    'source_record_id': 'idp-1',
    'form_name': 'Individual Development Plan for Department Heads',
    'title': 'Long form',
    'signature_bundle': {
      'source_module': 'rsp',
      'source_table': 'individual_development_plans',
      'source_record_id': 'idp-1',
      'signatures': [
        {'assigned_signer_id': 'me', 'can_sign': true},
      ],
    },
  });
}

Future<void> _pumpNarrow(WidgetTester tester, double width) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = Size(width, 900);
  addTearDown(() {
    tester.view.resetDevicePixelRatio();
    tester.view.resetPhysicalSize();
  });
  final panel = DocuTrackerRequiredActionsPanel(
    documents: [
      _document(id: 'dtr-1', module: 'dtr', sourceTable: 'leave_requests'),
      _document(id: 'ld-1', module: 'ld', sourceTable: 'training_reports'),
      _document(id: 'memo-1', module: 'docutracker'),
    ],
    sourceRequests: [_longFormRequest()],
    loading: false,
    hasPartialError: false,
    onRefreshSignatures: () async {},
    onDocumentTap: (_) async => false,
  );
  await tester.pumpWidget(
    ChangeNotifierProvider<DocuTrackerProvider>.value(
      value: DocuTrackerProvider(),
      child: MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: width,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 20),
              child: SingleChildScrollView(child: panel),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pump();
}

void main() {
  testWidgets('required-action filters stay inside a 390-wide page', (
    tester,
  ) async {
    await _pumpNarrow(tester, 390);
    expect(tester.takeException(), isNull);
    expect(find.text('All modules'), findsOneWidget);
    expect(find.text('All form types'), findsWidgets);
    expect(find.textContaining('overflowed'), findsNothing);
  });

  testWidgets('required-action filters stay inside a 320-wide page', (
    tester,
  ) async {
    await _pumpNarrow(tester, 320);
    expect(tester.takeException(), isNull);
    expect(find.textContaining('overflowed'), findsNothing);
  });
}
