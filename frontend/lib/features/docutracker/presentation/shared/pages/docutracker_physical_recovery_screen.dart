import 'package:dio/dio.dart';
import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';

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

/// Authorized review of missing and disputed physical handoffs.
class DocuTrackerPhysicalRecoveryScreen extends StatefulWidget {
  const DocuTrackerPhysicalRecoveryScreen({super.key, this.api});

  final DocuTrackerPhysicalRecoveryApi? api;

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
    try {
      final rows = await _api.listIncidents();
      if (mounted) setState(() => _incidents = rows);
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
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
        title: const Text('Confirm recovery decision'),
        content: Text(
          '${_confirmCopy(action)}\n\nDocument: ${incident['document_number'] ?? 'this document'}',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Back'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Confirm'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    setState(() => _busy = true);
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
            title: const Text('New QR label'),
            content: SelectableText(token),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Done'),
              ),
            ],
          ),
        );
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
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

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Physical recovery review')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (_error != null)
            Text(
              _error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          TextField(
            controller: _reason,
            decoration: const InputDecoration(labelText: 'Reason (required)'),
          ),
          TextField(
            controller: _condition,
            decoration: const InputDecoration(
              labelText: 'Physical condition (required to mark found)',
            ),
          ),
          TextField(
            controller: _receiverId,
            decoration: const InputDecoration(
              labelText: 'Redispatch receiver user id',
            ),
          ),
          TextField(
            controller: _replacementId,
            decoration: const InputDecoration(
              labelText: 'Existing replacement document id',
            ),
          ),
          const SizedBox(height: 12),
          if (_incidents.isEmpty)
            const Text('No missing or disputed originals require your review.'),
          for (final incident in _incidents) ...[
            Text(
              incident['document_number']?.toString() ?? 'Document',
              style: const TextStyle(fontWeight: FontWeight.w800),
            ),
            Text(incident['document_title']?.toString() ?? ''),
            Text('Digital status: ${incident['digital_status'] ?? '—'}'),
            Text('Physical status: ${incident['status'] ?? ''}'),
            Text('Problem: ${incident['problem'] ?? ''}'),
            Text('Details: ${incident['details'] ?? '—'}'),
            Text('Handoff: ${incident['id'] ?? ''}'),
            Text('Dispatched: ${incident['dispatched_at'] ?? '—'}'),
            Text(
              'Expected destination department: ${incident['destination_department_id'] ?? '—'}',
            ),
            Text(
              'Last confirmed custodian: ${incident['last_confirmed_custodian_id'] ?? 'Not confirmed'}',
            ),
            const Text('Custody history'),
            for (final event in _eventRows(incident['custody_events']))
              Text(
                '${event['event_type'] ?? ''} · ${event['created_at'] ?? ''} · ${event['reason'] ?? ''}',
              ),
            Wrap(
              spacing: 8,
              children: [
                if (incident['can_resolve'] == true)
                  for (final action in const [
                    'continue_search',
                    'return_to_custodian',
                    'cancel_transfer',
                    'found',
                    'redispatch',
                    'link_replacement',
                    'escalate',
                  ])
                    TextButton(
                      onPressed: _busy
                          ? null
                          : () => _resolve(incident, action),
                      child: Text(action.replaceAll('_', ' ')),
                    ),
                if (incident['can_acknowledge_return'] == true)
                  TextButton(
                    onPressed: _busy
                        ? null
                        : () => _resolve(incident, 'acknowledge_return'),
                    child: const Text('acknowledge return'),
                  ),
              ],
            ),
            const Divider(),
          ],
        ],
      ),
    );
  }
}
