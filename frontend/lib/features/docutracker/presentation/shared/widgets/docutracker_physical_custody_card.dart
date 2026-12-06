import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_document_detail_ui.dart';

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
            Text('Digital status: ${summary['digital_status'] ?? '—'}'),
            Text(
              'Physical status: ${summary['physical_status'] ?? 'No pending transfer'}',
            ),
            Text(
              'Last confirmed custodian: ${summary['last_confirmed_custodian_name'] ?? 'Not confirmed'}',
            ),
            Text(
              'Expected destination: ${summary['expected_destination_name'] ?? 'Not assigned'}',
            ),
            Text('Dispatched: ${summary['dispatched_at'] ?? '—'}'),
            Text(
              'Physical receipt deadline: ${summary['expected_receipt_at'] ?? '—'}',
            ),
            Text(
              'Receipt gate: ${summary['receipt_gate_active'] == true ? 'Waiting for the original' : 'Not waiting'}',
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
