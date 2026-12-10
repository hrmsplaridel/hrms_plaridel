import 'package:dio/dio.dart';
import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Repository calls used by the recovery review screen.
class DocuTrackerPhysicalRecoveryApi {
  const DocuTrackerPhysicalRecoveryApi({
    required this.listIncidents,
    required this.resolveIncident,
  });

  factory DocuTrackerPhysicalRecoveryApi.fromRepository([
    DocuTrackerRepository? repository,
  ]) {
    final repo = repository ?? DocuTrackerRepository.instance;
    return DocuTrackerPhysicalRecoveryApi(
      listIncidents: repo.listPhysicalIncidents,
      resolveIncident:
          ({
            required String exceptionId,
            required String action,
            required String reason,
            required String idempotencyKey,
            bool possessionAcknowledged = false,
            bool identityVerified = false,
            String? condition,
            String? replacementDocumentId,
            List<String>? receiverIds,
          }) {
            return repo.resolvePhysicalIncident(
              exceptionId: exceptionId,
              action: action,
              reason: reason,
              idempotencyKey: idempotencyKey,
              possessionAcknowledged: possessionAcknowledged,
              identityVerified: identityVerified,
              condition: condition,
              replacementDocumentId: replacementDocumentId,
              receiverIds: receiverIds,
            );
          },
    );
  }

  final Future<List<Map<String, dynamic>>> Function() listIncidents;
  final Future<Map<String, dynamic>> Function({
    required String exceptionId,
    required String action,
    required String reason,
    required String idempotencyKey,
    bool possessionAcknowledged,
    bool identityVerified,
    String? condition,
    String? replacementDocumentId,
    List<String>? receiverIds,
  })
  resolveIncident;
}

/// Opens Physical Recovery Review as a centered modal popup on desktop/tablet,
/// or a full-screen route on mobile. Returns `true` if a recovery action ran.
Future<bool> openDocuTrackerPhysicalRecovery(
  BuildContext context, {
  DocuTrackerPhysicalRecoveryApi? api,
}) async {
  final size = MediaQuery.sizeOf(context);
  if (size.width >= 600) {
    final changed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) {
        final dialogSize = MediaQuery.sizeOf(dialogContext);
        return Dialog(
          backgroundColor: Colors.transparent,
          elevation: 0,
          insetPadding: const EdgeInsets.symmetric(
            horizontal: 24,
            vertical: 24,
          ),
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxWidth: 840,
              maxHeight: dialogSize.height * 0.86,
            ),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(18),
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: DocuTrackerTokens.canvasOf(dialogContext),
                  borderRadius: BorderRadius.circular(18),
                  border: Border.all(
                    color: DocuTrackerTokens.borderStrongOf(dialogContext),
                  ),
                  boxShadow: [
                    BoxShadow(
                      color: Colors.black.withValues(alpha: 0.22),
                      blurRadius: 28,
                      offset: const Offset(0, 12),
                    ),
                  ],
                ),
                child: DocuTrackerPhysicalRecoveryScreen(
                  api: api,
                  asDialog: true,
                ),
              ),
            ),
          ),
        );
      },
    );
    return changed == true;
  }
  final changed = await Navigator.of(context).push<bool>(
    MaterialPageRoute<bool>(
      builder: (_) => DocuTrackerPhysicalRecoveryScreen(api: api),
    ),
  );
  return changed == true;
}

/// Authorized review of missing and disputed physical handoffs.
class DocuTrackerPhysicalRecoveryScreen extends StatefulWidget {
  const DocuTrackerPhysicalRecoveryScreen({
    super.key,
    this.api,
    this.asDialog = false,
  });

  final DocuTrackerPhysicalRecoveryApi? api;
  final bool asDialog;

  @override
  State<DocuTrackerPhysicalRecoveryScreen> createState() =>
      _DocuTrackerPhysicalRecoveryScreenState();
}

class _DocuTrackerPhysicalRecoveryScreenState
    extends State<DocuTrackerPhysicalRecoveryScreen> {
  DocuTrackerPhysicalRecoveryApi get _api =>
      widget.api ?? DocuTrackerPhysicalRecoveryApi.fromRepository();
  final _reason = TextEditingController();
  final _condition = TextEditingController();
  final _receiverId = TextEditingController();
  final _replacementId = TextEditingController();
  List<Map<String, dynamic>> _incidents = const [];
  String? _error;
  bool _busy = false;
  bool _loading = false;
  bool _changed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _reason.dispose();
    _condition.dispose();
    _receiverId.dispose();
    _replacementId.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (mounted) setState(() => _loading = true);
    try {
      final rows = await _api.listIncidents();
      if (mounted) {
        setState(() {
          _incidents = rows;
          _error = null;
        });
      }
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String _message(Object error) {
    if (error is DioException) {
      final data = error.response?.data;
      if (data is Map && data['error'] != null) return data['error'].toString();
    }
    return 'Could not update the physical incident.';
  }

  List<Map<String, dynamic>> _eventRows(Object? raw) {
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .toList();
  }

  String _humanizeProblem(Object? raw) {
    switch (raw?.toString()) {
      case 'original_missing':
        return 'Original paper missing';
      case 'wrong_office':
        return 'Delivered to wrong office';
      case 'wrong_document':
        return 'Wrong document delivered';
      case 'conflicting_custody':
        return 'Conflicting custody record';
      case 'damaged_document':
        return 'Damaged document';
      case 'missing_pages':
        return 'Missing pages or attachments';
      case 'no_qr':
        return 'No readable QR label';
      case 'no_tracking_number':
        return 'No tracking number';
      case 'ambiguous_identity':
        return 'Unclear document identity';
      case 'suspected_duplicate':
        return 'Suspected duplicate original';
      case 'not_received':
        return 'Document not received';
      case 'other':
        return 'Other issue';
      case null:
      case '':
        return '—';
      default:
        return raw
            .toString()
            .split('_')
            .where((part) => part.isNotEmpty)
            .map((part) => '${part[0].toUpperCase()}${part.substring(1)}')
            .join(' ');
    }
  }

  String _humanizeDigitalStatus(Object? raw) {
    final value = raw?.toString().trim() ?? '';
    if (value.isEmpty) return '—';
    return value
        .split('_')
        .where((part) => part.isNotEmpty)
        .map((part) => '${part[0].toUpperCase()}${part.substring(1)}')
        .join(' ');
  }

  String _formatDate(Object? raw) {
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

  String _actionTooltip(String action) {
    switch (action) {
      case 'continue_search':
        return 'Log an update while the office keeps looking for the paper';
      case 'return_to_custodian':
        return 'Approve sending the paper back to the last person who held it';
      case 'acknowledge_return':
        return 'Confirm you are holding the returned paper again';
      case 'cancel_transfer':
        return 'Cancel this failed delivery so a new one can be arranged';
      case 'found':
        return 'Mark the missing paper as found (fill in Paper condition first)';
      case 'redispatch':
        return 'Send the found paper out again with a fresh QR label';
      case 'link_replacement':
        return 'Attach a replacement document record while keeping the original history';
      case 'escalate':
        return 'Alert the assigned reviewers about this delivery problem';
      default:
        return '';
    }
  }

  String _confirmCopy(String action) {
    switch (action) {
      case 'return_to_custodian':
        return 'Authorize a return to the last confirmed custodian. This does not confirm that the original is back in their hands.';
      case 'acknowledge_return':
        return 'Confirm that you, the signed-in custodian, have the original. This is not a receipt and does not clear the gate.';
      case 'cancel_transfer':
        return 'Cancel this unresolved transfer. The receipt gate stays in place and a completed receipt cannot be rewritten.';
      case 'found':
        return 'Record that the original was found. It still must be received through Confirm Receipt.';
      case 'redispatch':
        return 'Open a new physical transfer and move the receipt gate to it. A cancelled or returned record stays in history. The document is not marked received.';
      case 'link_replacement':
        return 'Link a separate replacement document. The original stays unchanged and its receipt gate stays closed until a real receipt.';
      case 'escalate':
        return 'Notify the designated reviewers. This does not grant approval, signing, or receiving authority.';
      default:
        return 'Record the decision and keep the current missing or disputed state. The receipt gate stays closed.';
    }
  }

  Color _statusAccent(Object? status) {
    switch (status?.toString()) {
      case 'missing':
        return DocuTrackerTokens.overdueAccent;
      case 'disputed':
        return const Color(0xFFD97706);
      case 'cancelled':
      case 'returned_to_sender':
        return DocuTrackerTokens.escalatedBlue;
      default:
        return DocuTrackerTokens.brand;
    }
  }

  InputDecoration _fieldDecoration(
    BuildContext context, {
    required String label,
    String? hint,
    IconData? prefixIcon,
  }) {
    return InputDecoration(
      labelText: label,
      hintText: hint,
      prefixIcon: prefixIcon == null
          ? null
          : Icon(
              prefixIcon,
              size: 18,
              color: DocuTrackerTokens.textMutedOf(context),
            ),
      filled: true,
      fillColor: DocuTrackerTokens.insetOf(context),
      isDense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        borderSide: BorderSide(
          color: DocuTrackerTokens.borderSubtleOf(context),
        ),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        borderSide: BorderSide(
          color: DocuTrackerTokens.borderSubtleOf(context),
        ),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        borderSide: const BorderSide(
          color: DocuTrackerTokens.brand,
          width: 1.5,
        ),
      ),
    );
  }

  ButtonStyle _actionButtonStyle(
    BuildContext context, {
    bool highlight = false,
    bool danger = false,
  }) {
    final accent = danger
        ? DocuTrackerTokens.overdueAccent
        : (highlight
              ? DocuTrackerTokens.brand
              : DocuTrackerTokens.textSecondaryOf(context));
    return TextButton.styleFrom(
      foregroundColor: highlight || danger
          ? DocuTrackerTokens.toneOf(context, accent)
          : DocuTrackerTokens.textPrimaryOf(context),
      backgroundColor: highlight || danger
          ? DocuTrackerTokens.tintOf(
              context,
              light: accent.withValues(alpha: 0.08),
              accent: accent,
            )
          : DocuTrackerTokens.insetOf(context),
      side: BorderSide(
        color: highlight || danger
            ? accent.withValues(alpha: 0.35)
            : DocuTrackerTokens.borderSubtleOf(context),
      ),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
      ),
      textStyle: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
    );
  }

  Future<void> _resolve(Map<String, dynamic> incident, String action) async {
    final canResolve = incident['can_resolve'] == true;
    final canAcknowledge = incident['can_acknowledge_return'] == true;
    if (action == 'acknowledge_return' ? !canAcknowledge : !canResolve) return;
    final reason = _reason.text.trim();
    if (reason.length < 3) {
      setState(() => _error = 'A recovery reason is required.');
      return;
    }
    final receiverId = _receiverId.text.trim();
    final replacementId = _replacementId.text.trim();
    final condition = _condition.text.trim();
    final closedHandoff =
        incident['status'] == 'cancelled' ||
        incident['status'] == 'returned_to_sender';
    if ((action == 'found' || (action == 'redispatch' && closedHandoff)) &&
        condition.length < 3) {
      setState(
        () => _error = 'Describe the physical condition of the original.',
      );
      return;
    }
    if (action == 'redispatch' && receiverId.length < 32) {
      setState(
        () => _error =
            'Enter the user who should receive the redispatched original.',
      );
      return;
    }
    if (action == 'link_replacement' && replacementId.length < 32) {
      setState(() => _error = 'Enter the existing replacement document.');
      return;
    }
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        backgroundColor: DocuTrackerTokens.surfaceOf(context),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusLg),
        ),
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: DocuTrackerTokens.brandSoftOf(context),
                borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
              ),
              child: const Icon(
                Icons.gavel_rounded,
                size: 19,
                color: DocuTrackerTokens.brand,
              ),
            ),
            const SizedBox(width: 10),
            const Expanded(
              child: Text(
                'Confirm recovery decision',
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
              ),
            ),
          ],
        ),
        content: Text(
          '${_confirmCopy(action)}\n\nDocument: ${incident['document_number'] ?? 'this document'}',
          style: DocuTrackerTokens.subtitleStyle(context),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Back'),
          ),
          FilledButton(
            style: DocuTrackerTokens.brandFilledStyle(context),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Confirm'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await _api.resolveIncident(
        exceptionId: incident['exception_id'].toString(),
        action: action,
        reason: reason,
        idempotencyKey:
            'resolve-${incident['exception_id']}-$action-${action == 'redispatch'
                ? receiverId
                : action == 'link_replacement'
                ? replacementId
                : 'once'}',
        identityVerified:
            action == 'found' || (action == 'redispatch' && closedHandoff),
        condition:
            action == 'found' || (action == 'redispatch' && closedHandoff)
            ? condition
            : null,
        possessionAcknowledged: false,
        replacementDocumentId: action == 'link_replacement'
            ? replacementId
            : null,
        receiverIds: action == 'redispatch' ? [receiverId] : null,
      );
      if (!mounted) return;
      final token = result['qr_token']?.toString();
      if (action == 'redispatch' && token != null && token.isNotEmpty) {
        await showDialog<void>(
          context: context,
          builder: (context) => AlertDialog(
            backgroundColor: DocuTrackerTokens.surfaceOf(context),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusLg),
            ),
            title: Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(8),
                  decoration: BoxDecoration(
                    color: DocuTrackerTokens.brandSoftOf(context),
                    borderRadius: BorderRadius.circular(
                      DocuTrackerTokens.radiusSm,
                    ),
                  ),
                  child: const Icon(
                    Icons.qr_code_2_rounded,
                    size: 19,
                    color: DocuTrackerTokens.brand,
                  ),
                ),
                const SizedBox(width: 10),
                const Expanded(
                  child: Text(
                    'New QR label',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
                  ),
                ),
              ],
            ),
            content: Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: DocuTrackerTokens.insetOf(context),
                borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
                border: Border.all(
                  color: DocuTrackerTokens.borderSubtleOf(context),
                ),
              ),
              child: SelectableText(
                token,
                style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5),
              ),
            ),
            actions: [
              FilledButton(
                style: DocuTrackerTokens.brandFilledStyle(context),
                onPressed: () => Navigator.pop(context),
                child: const Text('Done'),
              ),
            ],
          ),
        );
      }
      if (!mounted) return;
      _changed = true;
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        const SnackBar(
          content: Text(
            'Recovery decision recorded. The document was not marked received.',
          ),
        ),
      );
      await _load();
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _buildInputFields(BuildContext context, bool wide) {
    final reasonField = TextField(
      controller: _reason,
      decoration: _fieldDecoration(
        context,
        label: 'Notes / Reason (required)',
        hint: 'Why are you taking this step?',
        prefixIcon: Icons.notes_rounded,
      ),
    );
    final conditionField = TextField(
      controller: _condition,
      decoration: _fieldDecoration(
        context,
        label: 'Paper condition (if found)',
        hint: 'e.g. All pages complete and readable',
        prefixIcon: Icons.fact_check_outlined,
      ),
    );
    final receiverField = TextField(
      controller: _receiverId,
      decoration: _fieldDecoration(
        context,
        label: 'Send again to (employee ID)',
        hint: 'Only needed when re-sending a found paper',
        prefixIcon: Icons.person_outline_rounded,
      ),
    );
    final replacementField = TextField(
      controller: _replacementId,
      decoration: _fieldDecoration(
        context,
        label: 'Replacement document ID',
        hint: 'Only needed when linking a replacement copy',
        prefixIcon: Icons.link_rounded,
      ),
    );

    if (!wide) {
      return Column(
        children: [
          reasonField,
          const SizedBox(height: 10),
          conditionField,
          const SizedBox(height: 10),
          receiverField,
          const SizedBox(height: 10),
          replacementField,
        ],
      );
    }
    return Column(
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: reasonField),
            const SizedBox(width: 10),
            Expanded(child: conditionField),
          ],
        ),
        const SizedBox(height: 10),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: receiverField),
            const SizedBox(width: 10),
            Expanded(child: replacementField),
          ],
        ),
      ],
    );
  }

  Widget _summaryPill(
    BuildContext context,
    String label,
    int count,
    Color accent,
  ) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.tintOf(
          context,
          light: accent.withValues(alpha: 0.10),
          accent: accent,
        ),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: accent.withValues(alpha: 0.30)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            '$count',
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w800,
              color: DocuTrackerTokens.toneOf(context, accent),
            ),
          ),
          const SizedBox(width: 6),
          Text(
            label,
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: DocuTrackerTokens.textSecondaryOf(context),
            ),
          ),
        ],
      ),
    );
  }

  Widget _metaItem(BuildContext context, String text) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Text(
        text,
        style: TextStyle(
          fontSize: 12,
          color: DocuTrackerTokens.textSecondaryOf(context),
        ),
      ),
    );
  }

  Widget _buildIncidentCard(
    BuildContext context,
    Map<String, dynamic> incident,
  ) {
    final accent = _statusAccent(incident['status']);
    final events = _eventRows(incident['custody_events']);
    final canResolve = incident['can_resolve'] == true;
    final canAcknowledge = incident['can_acknowledge_return'] == true;

    return Container(
      margin: const EdgeInsets.only(top: 14),
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 4,
                height: 38,
                decoration: BoxDecoration(
                  color: accent,
                  borderRadius: BorderRadius.circular(4),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      incident['document_number']?.toString() ?? 'Document',
                      style: TextStyle(
                        fontSize: 15.5,
                        fontWeight: FontWeight.w800,
                        color: DocuTrackerTokens.textPrimaryOf(context),
                      ),
                    ),
                    if ((incident['document_title']?.toString() ?? '')
                        .isNotEmpty) ...[
                      const SizedBox(height: 2),
                      Text(
                        incident['document_title'].toString(),
                        style: DocuTrackerTokens.subtitleStyle(context),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                alignment: WrapAlignment.end,
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 5,
                    ),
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
                      'Physical status: ${incident['status'] ?? ''}',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w700,
                        color: DocuTrackerTokens.toneOf(context, accent),
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 12),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: DocuTrackerTokens.tintOf(
                context,
                light: accent.withValues(alpha: 0.07),
                accent: accent,
              ),
              borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
              border: Border.all(color: accent.withValues(alpha: 0.25)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Reported issue: ${_humanizeProblem(incident['problem'])}',
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w700,
                    color: DocuTrackerTokens.textPrimaryOf(context),
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  'Notes: ${incident['details'] ?? '—'}',
                  style: DocuTrackerTokens.subtitleStyle(context),
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              _metaItem(
                context,
                'Workflow status: ${_humanizeDigitalStatus(incident['digital_status'])}',
              ),
              _metaItem(
                context,
                'Sent on: ${_formatDate(incident['dispatched_at'])}',
              ),
              _metaItem(
                context,
                'Destination office: ${incident['destination_department_name'] ?? incident['destination_department_id'] ?? 'Not assigned'}',
              ),
              _metaItem(
                context,
                'Last held by: ${incident['last_confirmed_custodian_name'] ?? incident['last_confirmed_custodian_id'] ?? 'Not confirmed'}',
              ),
            ],
          ),
          if (events.isNotEmpty) ...[
            const SizedBox(height: 12),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: DocuTrackerTokens.insetOf(context),
                borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
                border: Border.all(
                  color: DocuTrackerTokens.borderSubtleOf(context),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Custody history',
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w800,
                      color: DocuTrackerTokens.textPrimaryOf(context),
                    ),
                  ),
                  const SizedBox(height: 6),
                  for (final event in events)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 4),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Padding(
                            padding: EdgeInsets.only(top: 5),
                            child: Icon(
                              Icons.fiber_manual_record,
                              size: 7,
                              color: DocuTrackerTokens.brand,
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              '${event['event_type'] ?? ''} · ${event['created_at'] ?? ''} · ${event['reason'] ?? ''}',
                              style: DocuTrackerTokens.metaStyle(context),
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ],
          if (canResolve || canAcknowledge) ...[
            const SizedBox(height: 12),
            Divider(
              height: 1,
              color: DocuTrackerTokens.borderSubtleOf(context),
            ),
            const SizedBox(height: 10),
            Text(
              'NEXT STEP (ENTER A REASON ABOVE, THEN CHOOSE AN ACTION)',
              style: TextStyle(
                fontSize: 10.5,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.5,
                color: DocuTrackerTokens.textMutedOf(context),
              ),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (canResolve)
                  for (final action in const [
                    'continue_search',
                    'return_to_custodian',
                    'cancel_transfer',
                    'found',
                    'redispatch',
                    'link_replacement',
                    'escalate',
                  ])
                    Tooltip(
                      message: _actionTooltip(action),
                      child: TextButton(
                        style: _actionButtonStyle(
                          context,
                          highlight:
                              action == 'found' || action == 'redispatch',
                          danger: action == 'cancel_transfer',
                        ),
                        onPressed: _busy
                            ? null
                            : () => _resolve(incident, action),
                        child: Text(action.replaceAll('_', ' ')),
                      ),
                    ),
                if (canAcknowledge)
                  Tooltip(
                    message: _actionTooltip('acknowledge_return'),
                    child: TextButton(
                      style: _actionButtonStyle(context, highlight: true),
                      onPressed: _busy
                          ? null
                          : () => _resolve(incident, 'acknowledge_return'),
                      child: const Text('acknowledge return'),
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildBodyColumn(BuildContext context, bool wide) {
    final missingCount = _incidents
        .where((row) => row['status'] == 'missing')
        .length;
    final disputedCount = _incidents
        .where((row) => row['status'] == 'disputed')
        .length;
    final actionableCount = _incidents
        .where(
          (row) =>
              row['can_resolve'] == true ||
              row['can_acknowledge_return'] == true,
        )
        .length;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Container(
              padding: const EdgeInsets.all(12),
              decoration: DocuTrackerTokens.errorBannerDecoration(context),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    Icons.error_outline_rounded,
                    size: 20,
                    color: DocuTrackerTokens.errorBannerIcon(context),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      _error!,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: DocuTrackerTokens.errorBannerForeground(context),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        Container(
          padding: const EdgeInsets.all(14),
          decoration: DocuTrackerTokens.cardDecoration(context: context),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                spacing: 8,
                runSpacing: 6,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(
                    'Decision notes',
                    style: DocuTrackerTokens.titleStyle(context),
                  ),
                  _summaryPill(
                    context,
                    'Open',
                    _incidents.length,
                    DocuTrackerTokens.brand,
                  ),
                  _summaryPill(
                    context,
                    'Missing',
                    missingCount,
                    DocuTrackerTokens.overdueAccent,
                  ),
                  _summaryPill(
                    context,
                    'Disputed',
                    disputedCount,
                    const Color(0xFFD97706),
                  ),
                  _summaryPill(
                    context,
                    'Needs your action',
                    actionableCount,
                    DocuTrackerTokens.escalatedBlue,
                  ),
                ],
              ),
              const SizedBox(height: 4),
              Text(
                'Handle missing, damaged, or wrong-office paper deliveries reported by staff.',
                style: DocuTrackerTokens.metaStyle(context),
              ),
              const SizedBox(height: 10),
              _buildInputFields(context, wide),
            ],
          ),
        ),
        if (_incidents.isEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 14),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 28),
              decoration: DocuTrackerTokens.cardDecoration(context: context),
              child: Column(
                children: [
                  Icon(
                    Icons.verified_outlined,
                    size: 36,
                    color: DocuTrackerTokens.textMutedOf(context),
                  ),
                  const SizedBox(height: 10),
                  Text(
                    'No missing or disputed originals require your review.',
                    textAlign: TextAlign.center,
                    style: DocuTrackerTokens.titleStyle(context),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Reported lost, damaged, or wrong-office paper deliveries for your office will appear here.',
                    textAlign: TextAlign.center,
                    style: DocuTrackerTokens.subtitleStyle(context),
                  ),
                ],
              ),
            ),
          )
        else
          for (final incident in _incidents)
            _buildIncidentCard(context, incident),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    final narrow = width < 600;
    final wide = width >= 680;
    if (widget.asDialog) {
      return Material(
        color: DocuTrackerTokens.canvasOf(context),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
              decoration: BoxDecoration(
                color: DocuTrackerTokens.surfaceOf(context),
                border: Border(
                  bottom: BorderSide(
                    color: DocuTrackerTokens.borderSubtleOf(context),
                  ),
                ),
              ),
              child: Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(
                      color: DocuTrackerTokens.brandSoftOf(context),
                      borderRadius: BorderRadius.circular(
                        DocuTrackerTokens.radiusSm,
                      ),
                    ),
                    child: const Icon(
                      Icons.assignment_late_outlined,
                      size: 19,
                      color: DocuTrackerTokens.brand,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      'Physical recovery review',
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                        color: DocuTrackerTokens.textPrimaryOf(context),
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: 'Refresh incidents',
                    onPressed: _loading ? null : _load,
                    icon: const Icon(Icons.refresh_rounded, size: 20),
                    visualDensity: VisualDensity.compact,
                  ),
                  IconButton(
                    key: const Key('recovery-dialog-close'),
                    tooltip: 'Close',
                    onPressed: () => Navigator.of(context).pop(_changed),
                    icon: const Icon(Icons.close_rounded, size: 20),
                    visualDensity: VisualDensity.compact,
                  ),
                ],
              ),
            ),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(18),
                child: _buildBodyColumn(context, wide),
              ),
            ),
          ],
        ),
      );
    }
    return Scaffold(
      backgroundColor: DocuTrackerTokens.canvasOf(context),
      appBar: AppBar(
        backgroundColor: DocuTrackerTokens.surfaceOf(context),
        foregroundColor: DocuTrackerTokens.textPrimaryOf(context),
        elevation: 0,
        scrolledUnderElevation: 0,
        leading: IconButton(
          tooltip: 'Back',
          icon: const Icon(Icons.arrow_back_rounded),
          onPressed: () => Navigator.of(context).maybePop(_changed),
        ),
        title: Text(
          'Physical recovery review',
          style: TextStyle(
            fontSize: 17,
            fontWeight: FontWeight.w800,
            color: DocuTrackerTokens.textPrimaryOf(context),
          ),
        ),
        actions: [
          IconButton(
            tooltip: 'Refresh incidents',
            onPressed: _loading ? null : _load,
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(1),
          child: Divider(
            height: 1,
            color: DocuTrackerTokens.borderSubtleOf(context),
          ),
        ),
      ),
      body: SingleChildScrollView(
        padding: EdgeInsets.symmetric(
          horizontal: narrow ? 14 : 24,
          vertical: narrow ? 14 : 20,
        ),
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 960),
            child: _buildBodyColumn(context, wide),
          ),
        ),
      ),
    );
  }
}
