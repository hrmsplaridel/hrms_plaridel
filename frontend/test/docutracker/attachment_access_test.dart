import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';

import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_document_attachment_panel.dart';

void main() {
  const document = DocuTrackerDocument(
    id: 'synthetic-doc',
    documentType: 'memo',
    title: 'Attachment test',
    filePath: 'docutracker-attachments/synthetic.pdf',
    fileName: 'synthetic.pdf',
  );

  Widget panel({required bool canDownload}) => MaterialApp(
    home: Scaffold(
      body: DocuTrackerDocumentAttachmentPanel(
        document: document,
        canDownload: canDownload,
        canModify: true,
      ),
    ),
  );

  testWidgets('a files editor without download access cannot open the file', (
    tester,
  ) async {
    await tester.pumpWidget(panel(canDownload: false));
    expect(find.byTooltip('Open'), findsNothing);
    expect(find.byTooltip('Remove'), findsOneWidget);
  });

  testWidgets('a fresh HTTP 403 shows an attachment access denial', (
    tester,
  ) async {
    ApiClient.instance.init();
    final dio = ApiClient.instance.dio;
    final originalInterceptors = dio.interceptors.toList();
    final provider = DocuTrackerProvider();
    addTearDown(() {
      dio.interceptors.clear(keepImplyContentTypeInterceptor: false);
      dio.interceptors.addAll(originalInterceptors);
      provider.dispose();
    });
    dio.interceptors.clear();
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) {
          expect(
            request.path,
            '/api/docutracker/documents/synthetic-doc/attachment',
          );
          handler.reject(
            DioException(
              requestOptions: request,
              response: Response(requestOptions: request, statusCode: 403),
            ),
          );
        },
      ),
    );

    await tester.pumpWidget(
      ChangeNotifierProvider.value(
        value: provider,
        child: panel(canDownload: true),
      ),
    );
    await tester.tap(find.byTooltip('Open'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining(
        'You do not have permission to open this attachment.',
      ),
      findsOneWidget,
    );
  });
}
