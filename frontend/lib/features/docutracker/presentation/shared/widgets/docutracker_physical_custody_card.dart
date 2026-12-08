import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_receive_physical_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_document_detail_ui.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_permission_reason_label.dart';

String physicalQrLabelStatus(bool active) =>
    active ? 'Active' : 'No active label';

String physicalStatusLabel(Object? status) {
  switch (status?.toString()) {
    case 'received':
      return 'Received';
    case 'awaiting_receipt':
      return 'Awaiting receipt';
    case null:
    case '':
      return 'No pending transfer';
    default:
      return status.toString();
  }
}

String physicalReceiptGateLabel({
  required bool gateActive,
  required bool received,
}) {
  if (gateActive) return 'Waiting for the original';
  if (received) return 'Cleared';
  return 'Not waiting';
}

List<String> physicalCustodyDetailLines(Map<String, dynamic> summary) {
  final status = summary['physical_status'];
  final received = status == 'received';
  final gateActive = summary['receipt_gate_active'] == true;
  final message = gateActive
      ? docuTrackerPhysicalReceiptRequiredMessage
      : summary['custody_message']?.toString();
  return [
    'Digital status: ${summary['digital_status'] ?? '—'}',
    'Physical status: ${physicalStatusLabel(status)}',
    'Last confirmed custodian: ${summary['last_confirmed_custodian_name'] ?? 'Not confirmed'}',
    if (summary['received_at'] != null)
      'Receipt date and time: ${summary['received_at']}',
    'Expected destination: ${summary['expected_destination_name'] ?? 'Not assigned'}',
    'QR label: ${physicalQrLabelStatus(summary['qr_label_active'] == true)}',
    'Designated receivers: ${physicalReceiverNames(summary['designated_receiver_names'])}',
    'Dispatched: ${summary['dispatched_at'] ?? '—'}',
    'Physical receipt deadline: ${summary['expected_receipt_at'] ?? '—'}',
    'Receipt gate: ${physicalReceiptGateLabel(gateActive: gateActive, received: received)}',
    if (message != null && message.isNotEmpty) message,
    if (summary['signature_required'] == true)
      summary['signature_complete'] == true
          ? 'Required signature: Complete'
          : 'Required signature: Still needed',
    if (summary['release_required'] == true) 'Release: Still required',
  ];
}

String physicalReceiverNames(Object? names) {
  final values = names is List
      ? names
            .map((name) => name.toString().trim())
            .where((name) => name.isNotEmpty)
      : const Iterable<String>.empty();
  final joined = values.join(', ');
  return joined.isEmpty ? 'Not assigned' : joined;
}

/// Shows physical custody separately from the digital workflow status.
class DocuTrackerPhysicalCustodyCard extends StatefulWidget {
  const DocuTrackerPhysicalCustodyCard({super.key, required this.documentId});

  final String? documentId;

  @override
  State<DocuTrackerPhysicalCustodyCard> createState() =>
      _DocuTrackerPhysicalCustodyCardState();
}

class _DocuTrackerPhysicalCustodyCardState
    extends State<DocuTrackerPhysicalCustodyCard> {
  Map<String, dynamic>? _summary;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final id = widget.documentId;
    if (id == null || id.isEmpty) return;
    try {
      final summary = await DocuTrackerRepository.instance
          .getPhysicalCustodySummary(id);
      if (mounted) setState(() => _summary = summary);
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final summary = _summary;
    if (summary == null) return const SizedBox.shrink();
    final events = summary['events'];
    final history = events is List
        ? events.whereType<Map>().toList()
        : const [];
    return Padding(
      padding: const EdgeInsets.only(top: 24),
      child: DocuTrackerDetailSectionCard(
        icon: Icons.inventory_2_outlined,
        title: 'Physical custody',
        subtitle: 'Confirmed possession is separate from the digital workflow',
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final line in physicalCustodyDetailLines(summary)) Text(line),
            if (summary['receipt_gate_active'] == true)
              TextButton(
                key: const Key('custody-card-receive-physical'),
                onPressed: () {
                  Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => const DocuTrackerReceivePhysicalScreen(),
                    ),
                  );
                },
                child: const Text('Receive Physical'),
              ),
            if (summary['incident'] is Map)
              Text(
                'Incident: ${(summary['incident'] as Map)['problem'] ?? ''}',
              ),
            if (history.isNotEmpty) ...[
              const SizedBox(height: 8),
              const Text('Recovery history'),
              for (final event in history.take(8))
                Text(
                  '${event['event_type'] ?? ''} · ${event['created_at'] ?? ''}',
                ),
            ],
          ],
        ),
      ),
    );
  }
}
