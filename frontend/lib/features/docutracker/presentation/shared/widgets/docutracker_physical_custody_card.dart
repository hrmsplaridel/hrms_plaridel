import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_receive_physical_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_document_detail_ui.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';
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

String _formatCustodyDate(Object? raw) {
  final value = raw?.toString().trim() ?? '';
  if (value.isEmpty) return '—';
  final parsed = DateTime.tryParse(value)?.toLocal();
  if (parsed == null) return value;
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  final hour12 = parsed.hour % 12 == 0 ? 12 : parsed.hour % 12;
  final minute = parsed.minute.toString().padLeft(2, '0');
  final period = parsed.hour >= 12 ? 'PM' : 'AM';
  return '${months[parsed.month - 1]} ${parsed.day}, ${parsed.year} · $hour12:$minute $period';
}

String _humanizeEventType(Object? raw) {
  final value = raw?.toString().trim() ?? '';
  if (value.isEmpty) return 'Event';
  return value
      .split('_')
      .where((part) => part.isNotEmpty)
      .map((part) => '${part[0].toUpperCase()}${part.substring(1)}')
      .join(' ');
}

/// Shows physical custody separately from the digital workflow status.
class DocuTrackerPhysicalCustodyCard extends StatefulWidget {
  const DocuTrackerPhysicalCustodyCard({
    super.key,
    required this.documentId,
    this.margin = const EdgeInsets.only(top: 24),
    this.onReceiptChanged,
  });

  final String? documentId;
  final EdgeInsetsGeometry margin;
  final VoidCallback? onReceiptChanged;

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

  Widget _statusPill(BuildContext context, String label, Color accent) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.tintOf(
          context,
          light: accent.withValues(alpha: 0.12),
          accent: accent,
        ),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: accent.withValues(alpha: 0.35)),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w700,
          color: DocuTrackerTokens.toneOf(context, accent),
        ),
      ),
    );
  }

  Widget _fieldCell(BuildContext context, String label, String value) {
    return Container(
      constraints: const BoxConstraints(minWidth: 160),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(label, style: DocuTrackerTokens.metaStyle(context)),
          const SizedBox(height: 2),
          Text(
            value,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              color: DocuTrackerTokens.textPrimaryOf(context),
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final summary = _summary;
    if (summary == null) return const SizedBox.shrink();
    final status = summary['physical_status'];
    final received = status == 'received';
    final gateActive = summary['receipt_gate_active'] == true;
    final message = gateActive
        ? docuTrackerPhysicalReceiptRequiredMessage
        : summary['custody_message']?.toString();
    final events = summary['events'];
    final history = events is List
        ? events.whereType<Map>().toList()
        : const [];
    final statusColor = received
        ? const Color(0xFF16A34A)
        : (gateActive
              ? DocuTrackerTokens.brand
              : DocuTrackerTokens.textMutedOf(context));
    final gateColor = gateActive
        ? DocuTrackerTokens.brand
        : (received
              ? const Color(0xFF16A34A)
              : DocuTrackerTokens.textMutedOf(context));

    return Padding(
      padding: widget.margin,
      child: DocuTrackerDetailSectionCard(
        icon: Icons.inventory_2_outlined,
        title: 'Physical custody',
        subtitle: 'Confirmed possession is separate from the digital workflow',
        trailing: _statusPill(
          context,
          physicalStatusLabel(status),
          statusColor,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _statusPill(
                  context,
                  'Receipt gate: ${physicalReceiptGateLabel(gateActive: gateActive, received: received)}',
                  gateColor,
                ),
                _statusPill(
                  context,
                  'QR label: ${physicalQrLabelStatus(summary['qr_label_active'] == true)}',
                  summary['qr_label_active'] == true
                      ? DocuTrackerTokens.escalatedBlue
                      : DocuTrackerTokens.textMutedOf(context),
                ),
                if (summary['signature_required'] == true)
                  _statusPill(
                    context,
                    summary['signature_complete'] == true
                        ? 'Required signature: Complete'
                        : 'Required signature: Still needed',
                    summary['signature_complete'] == true
                        ? const Color(0xFF16A34A)
                        : const Color(0xFFD97706),
                  ),
                if (summary['release_required'] == true)
                  _statusPill(
                    context,
                    'Release: Still required',
                    DocuTrackerTokens.brand,
                  ),
              ],
            ),
            if (message != null && message.isNotEmpty) ...[
              const SizedBox(height: 14),
              DocuTrackerDetailActionBanner(
                icon: gateActive
                    ? Icons.pan_tool_outlined
                    : Icons.info_outline_rounded,
                title: gateActive
                    ? 'Physical receipt required'
                    : 'Custody status',
                subtitle: message,
              ),
            ],
            const SizedBox(height: 14),
            Wrap(
              spacing: 10,
              runSpacing: 10,
              children: [
                _fieldCell(
                  context,
                  'Digital status',
                  summary['digital_status']?.toString() ?? '—',
                ),
                _fieldCell(
                  context,
                  'Last confirmed custodian',
                  summary['last_confirmed_custodian_name']?.toString() ??
                      'Not confirmed',
                ),
                if (summary['received_at'] != null)
                  _fieldCell(
                    context,
                    'Receipt date and time',
                    _formatCustodyDate(summary['received_at']),
                  ),
                _fieldCell(
                  context,
                  'Expected destination',
                  summary['expected_destination_name']?.toString() ??
                      'Not assigned',
                ),
                _fieldCell(
                  context,
                  'Designated receivers',
                  physicalReceiverNames(summary['designated_receiver_names']),
                ),
                _fieldCell(
                  context,
                  'Dispatched',
                  _formatCustodyDate(summary['dispatched_at']),
                ),
                _fieldCell(
                  context,
                  'Physical receipt deadline',
                  _formatCustodyDate(summary['expected_receipt_at']),
                ),
              ],
            ),
            if (gateActive) ...[
              const SizedBox(height: 14),
              FilledButton.icon(
                key: const Key('custody-card-receive-physical'),
                style: DocuTrackerTokens.brandFilledStyle(context),
                onPressed: () async {
                  final changed = await openDocuTrackerReceivePhysical(context);
                  if (!changed || !mounted) return;
                  await _load();
                  widget.onReceiptChanged?.call();
                },
                icon: const Icon(Icons.qr_code_scanner_rounded, size: 18),
                label: const Text('Receive Physical'),
              ),
            ],
            if (summary['incident'] is Map) ...[
              const SizedBox(height: 14),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: DocuTrackerTokens.errorBannerDecoration(context),
                child: Row(
                  children: [
                    Icon(
                      Icons.warning_amber_rounded,
                      size: 18,
                      color: DocuTrackerTokens.errorBannerIcon(context),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Incident: ${_humanizeEventType((summary['incident'] as Map)['problem'])}',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w700,
                          color: DocuTrackerTokens.errorBannerForeground(
                            context,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            if (history.isNotEmpty) ...[
              const SizedBox(height: 16),
              Divider(
                height: 1,
                color: DocuTrackerTokens.borderSubtleOf(context),
              ),
              const SizedBox(height: 12),
              Text(
                'Recovery history',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: DocuTrackerTokens.textPrimaryOf(context),
                ),
              ),
              const SizedBox(height: 8),
              for (final event in history.take(8))
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Row(
                    children: [
                      const Icon(
                        Icons.fiber_manual_record,
                        size: 8,
                        color: DocuTrackerTokens.brand,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          '${_humanizeEventType(event['event_type'])} · ${_formatCustodyDate(event['created_at'])}',
                          style: DocuTrackerTokens.metaStyle(context),
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ],
        ),
      ),
    );
  }
}
