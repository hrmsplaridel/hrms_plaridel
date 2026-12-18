import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';

const _compactLabel = PdfPageFormat(
  62 * PdfPageFormat.mm,
  58 * PdfPageFormat.mm,
);

Future<Uint8List> buildDocuTrackerTrackingLabel({
  required String reference,
  required String payload,
  required bool compact,
}) {
  final doc = pw.Document();
  final trackingReference = pw.Text(
    reference,
    style: pw.TextStyle(
      fontSize: 11,
      fontWeight: compact ? pw.FontWeight.bold : pw.FontWeight.normal,
    ),
  );
  doc.addPage(
    pw.Page(
      pageFormat: compact ? _compactLabel : PdfPageFormat.a4,
      margin: pw.EdgeInsets.all((compact ? 3 : 15) * PdfPageFormat.mm),
      build: (_) => pw.Align(
        alignment: pw.Alignment.topCenter,
        child: pw.Column(
          mainAxisSize: pw.MainAxisSize.min,
          children: [
            pw.Text(
              'DocuTracker',
              style: pw.TextStyle(fontWeight: pw.FontWeight.bold, fontSize: 13),
            ),
            if (compact) ...[pw.SizedBox(height: 3), trackingReference],
            pw.SizedBox(height: 7),
            pw.Container(
              // More than four white QR modules on every side.
              padding: const pw.EdgeInsets.all(12),
              color: PdfColors.white,
              child: pw.BarcodeWidget(
                barcode: pw.Barcode.qrCode(),
                data: payload,
                width: 82,
                height: 82,
              ),
            ),
            if (!compact) ...[pw.SizedBox(height: 5), trackingReference],
          ],
        ),
      ),
    ),
  );
  return doc.save();
}

class DocuTrackerPrintTrackingLabel extends StatefulWidget {
  const DocuTrackerPrintTrackingLabel({super.key, required this.documentId});

  final String documentId;

  @override
  State<DocuTrackerPrintTrackingLabel> createState() =>
      _DocuTrackerPrintTrackingLabelState();
}

class _DocuTrackerPrintTrackingLabelState
    extends State<DocuTrackerPrintTrackingLabel> {
  bool _busy = false;

  Future<void> _print() async {
    final compact = await showDialog<bool>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: const Text('Print QR Code'),
        children: [
          SimpleDialogOption(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Compact label (62 × 58 mm)'),
          ),
          SimpleDialogOption(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('A4 sheet'),
          ),
        ],
      ),
    );
    if (compact == null || !mounted) return;
    setState(() => _busy = true);
    try {
      final label = await DocuTrackerRepository.instance
          .loadPhysicalTrackingLabel(widget.documentId);
      if (!mounted) return;
      await Printing.layoutPdf(
        name: '${label.reference} QR label',
        format: compact ? _compactLabel : PdfPageFormat.a4,
        dynamicLayout: false,
        onLayout: (_) => buildDocuTrackerTrackingLabel(
          reference: label.reference,
          payload: label.payload,
          compact: compact,
        ),
      );
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Could not print this tracking label. Check document access and printer settings.',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => OutlinedButton.icon(
    onPressed: _busy ? null : _print,
    icon: const Icon(Icons.qr_code_2),
    label: const Text('Print QR Code'),
  );
}
