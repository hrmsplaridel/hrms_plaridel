import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_memo_template.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_print_layout.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_memo_pdf.dart';
import 'package:hrms_plaridel/features/dtr/locator/models/locator_print_layout.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_form_signatories.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_layout_pdf.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/print_layout_fonts.dart';

/// Saved printed-form config for a DocuTracker document (null = none).
class DocuTrackerDocumentPrintConfig {
  const DocuTrackerDocumentPrintConfig({
    required this.versionId,
    required this.layout,
    required this.hasBackground,
    this.printFormSelection,
    this.printSnapshotLegacy = false,
  });

  final String? versionId;
  final LocatorPrintLayout layout;
  final bool hasBackground;

  /// Server snapshot: official | custom | unset (legacy).
  final String? printFormSelection;
  final bool printSnapshotLegacy;
}

const _months = <String>[
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

String? _formatDate(DateTime? value) {
  if (value == null) return null;
  final local = value.toLocal();
  return '${_months[local.month - 1]} ${local.day}, ${local.year}';
}

/// Maps a DocuTracker document (+ optional Memo fields) into print sources.
Map<String, dynamic> docuTrackerPrintFormFromDocument(
  DocuTrackerDocument document, {
  DocuTrackerMemoTemplate? memo,
}) {
  final created = _formatDate(document.createdAt);
  final body = (document.description ?? '').trim();
  final subject = (memo?.subject.trim().isNotEmpty ?? false)
      ? memo!.subject.trim()
      : document.title;
  final date = (memo?.date.trim().isNotEmpty ?? false)
      ? memo!.date.trim()
      : (created ?? '');
  final to = memo?.to.trim() ?? '';
  final cc = memo?.cc.trim() ?? '';
  return {
    'title': document.title,
    'subject': subject,
    'document_number': document.documentNumber ?? '',
    // Keep legacy combined description for older layouts that still use it.
    'description': memo == null
        ? body
        : [
            if (to.isNotEmpty) 'To:\n$to',
            if (subject.isNotEmpty) 'Subject: $subject',
            if (body.isNotEmpty) body,
          ].join('\n\n'),
    'to': to,
    'cc': cc,
    'body': body,
    'memorandum_heading': 'MEMORANDUM',
    'document_type': document.documentType,
    'status': document.status.value,
    'created_by_name': document.creatorName ?? '',
    'created_at': created ?? '',
    'department_name': document.releasedToDepartmentName ?? '',
    'date': date,
  };
}

String _signatureSourceForLabel(String label) {
  final key = label.trim().toLowerCase().replaceAll(RegExp(r'[^a-z0-9]+'), '_');
  if (key.contains('prepared') || key.contains('requested')) {
    return 'prepared_by';
  }
  if (key.contains('noted')) return 'noted_by';
  if (key.contains('approved')) return 'approved_by';
  if (key.contains('mayor')) return 'mayor';
  if (key.contains('department') || key.contains('head')) {
    return 'department_head';
  }
  if (key.contains('review')) return 'reviewer';
  if (key.contains('applicant') || key.contains('creator')) return 'applicant';
  if (docuTrackerPrintLayoutSignatures().containsKey(key)) return key;
  return 'reviewer';
}

LocatorPrintedSignatory docuTrackerPrintSignatoryFromField(
  DocuTrackerSignatureField field,
) => LocatorPrintedSignatory(
  name: (field.signerName ?? field.assignedSignerName ?? '').trim(),
  positionTitle:
      (field.signerPositionSnapshot ?? field.assignedSignerPosition ?? '')
          .trim(),
  signatureBytes: field.isSigned ? field.signatureImageBytes : null,
);

Map<String, LocatorPrintedSignatory> docuTrackerPrintSignatoriesFromFields(
  List<DocuTrackerSignatureField> fields,
) {
  final mapped = <String, LocatorPrintedSignatory>{};
  for (final field in fields) {
    mapped[_signatureSourceForLabel(field.label)] =
        docuTrackerPrintSignatoryFromField(field);
  }
  return mapped;
}

Future<DocuTrackerDocumentPrintConfig?> loadDocuTrackerDocumentPrintConfig(
  String documentId, {
  void Function(bool)? onSupplemental,
}) async {
  final response = await ApiClient.instance.get(
    '/api/docutracker/print/documents/${Uri.encodeComponent(documentId)}',
  );
  final data = Map<String, dynamic>.from(response.data as Map? ?? const {});
  onSupplemental?.call(data['has_supplemental'] == true);
  if (data['has_custom_print'] != true || data['print_layout'] is! Map) {
    return null;
  }
  return DocuTrackerDocumentPrintConfig(
    versionId: data['version_id']?.toString(),
    layout: LocatorPrintLayout.fromJson(
      Map<String, dynamic>.from(data['print_layout'] as Map),
    ),
    hasBackground: data['has_background'] == true,
    printFormSelection: data['print_form_selection']?.toString(),
    printSnapshotLegacy: data['print_snapshot_legacy'] == true,
  );
}

/// Builds the designed printed PDF for [document], or null when no layout.
Future<Uint8List?> buildDocuTrackerDesignedPrintPdf({
  required DocuTrackerDocument document,
  List<DocuTrackerSignatureField> signatureFields = const [],
  DocuTrackerMemoTemplate? memo,
  List<DocuTrackerDocumentPage> pages = const [],
  void Function(bool)? onSupplemental,
}) async {
  final documentId = document.id;
  if (documentId == null || documentId.isEmpty) return null;
  final DocuTrackerDocumentPrintConfig? config;
  try {
    config = await loadDocuTrackerDocumentPrintConfig(
      documentId,
      onSupplemental: onSupplemental,
    );
  } on DioException catch (error) {
    final code = error.response?.statusCode ?? 0;
    // Route not loaded yet, or this document has no saved form.
    if (document.printFormSelection != 'custom' && (code == 404 || code == 0)) {
      return null;
    }
    rethrow;
  }
  if (config == null) {
    if (document.printFormSelection == 'custom') {
      throw StateError('The saved Printed Form could not be loaded.');
    }
    return null;
  }

  final form = docuTrackerPrintFormFromDocument(document, memo: memo);
  form['request_type_label'] = document.title;
  final continuation = await buildDocuTrackerFormattedContinuation(
    layout: config.layout,
    title: document.title,
    pages: pages,
  );
  if (continuation != null) {
    const pointer = 'See formatted content on the continuation pages.';
    form['body'] = pointer;
    form['description'] = pointer;
  }
  final extras = docuTrackerPrintSignatoriesFromFields(signatureFields);
  final overlay = await buildLocatorLayoutPdf(
    layout: docuTrackerPdfLayout(config.layout),
    form: form,
    signatories: LocatorFormSignatories(
      applicant:
          extras['applicant'] ??
          extras['prepared_by'] ??
          const LocatorPrintedSignatory(),
      departmentHead:
          extras['noted_by'] ??
          extras['department_head'] ??
          const LocatorPrintedSignatory(),
      finalApprover:
          extras['approved_by'] ??
          extras['mayor'] ??
          const LocatorPrintedSignatory(),
    ),
    extraSignatories: extras,
  );

  final response = await ApiClient.instance.post<List<int>>(
    '/api/docutracker/print/documents/${Uri.encodeComponent(documentId)}/render',
    data: FormData.fromMap({
      if (config.versionId != null) 'version_id': config.versionId,
      'file': MultipartFile.fromBytes(
        overlay,
        filename: 'docutracker-document.pdf',
      ),
      if (continuation != null)
        'continuation': MultipartFile.fromBytes(
          continuation,
          filename: 'docutracker-continuation.pdf',
        ),
    }),
    options: Options(responseType: ResponseType.bytes),
  );
  return Uint8List.fromList(response.data ?? const <int>[]);
}

/// The shared renderer's legacy continuation default is portrait A4.
LocatorPrintLayout docuTrackerPdfLayout(LocatorPrintLayout layout) =>
    layout.orientation == 'landscape' &&
        layout.paperSize == 'a4' &&
        layout.margins.isEmpty &&
        layout.fontFamily == null
    ? layout.copyWith(fontFamily: 'sans')
    : layout;

Future<Uint8List?> buildDocuTrackerFormattedContinuation({
  required LocatorPrintLayout layout,
  required String title,
  required List<DocuTrackerDocumentPage> pages,
}) async {
  if (!pages.any(
    (page) => page.delta.any(
      (op) =>
          op['insert'] is Map ||
          (op['attributes'] is Map && (op['attributes'] as Map).isNotEmpty),
    ),
  )) {
    return null;
  }
  final body = [
    for (final page in pages)
      ...docuTrackerMemoBodyWidgets(page.delta, includePurchaseItems: true),
  ];
  if (body.isEmpty) return null;
  final (regular, bold) = await loadPrintLayoutFonts(
    layout.fontFamily ?? 'sans',
  );
  final doc = pw.Document(
    theme: pw.ThemeData.withFont(
      base: regular,
      bold: bold,
      italic: regular,
      boldItalic: bold,
    ),
  );
  final margins = layout.margins;
  doc.addPage(
    pw.MultiPage(
      pageFormat: PdfPageFormat(layout.pageWidth, layout.pageHeight),
      margin: pw.EdgeInsets.fromLTRB(
        margins.left == 0 ? 30 : margins.left,
        margins.top == 0 ? 30 : margins.top,
        margins.right == 0 ? 30 : margins.right,
        margins.bottom == 0 ? 30 : margins.bottom,
      ),
      maxPages: 100,
      header: (_) => pw.Padding(
        padding: const pw.EdgeInsets.only(bottom: 12),
        child: pw.Text(
          '$title · continuation',
          maxLines: 2,
          style: pw.TextStyle(font: bold, fontSize: 11),
        ),
      ),
      build: (_) => body,
    ),
  );
  return doc.save();
}

Future<Uint8List> appendDocuTrackerSupplementalPdf(
  String documentId,
  Uint8List original,
) async {
  final response = await ApiClient.instance.post<List<int>>(
    '/api/docutracker/print/documents/${Uri.encodeComponent(documentId)}/append-supplemental',
    data: FormData.fromMap({
      'file': MultipartFile.fromBytes(
        original,
        filename: 'docutracker-document.pdf',
      ),
    }),
    options: Options(responseType: ResponseType.bytes),
  );
  final bytes = response.data;
  if (bytes == null || bytes.isEmpty) {
    throw StateError('The supplemental print page could not be prepared.');
  }
  return Uint8List.fromList(bytes);
}
