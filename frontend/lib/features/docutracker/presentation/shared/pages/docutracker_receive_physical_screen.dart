import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:qr_flutter/qr_flutter.dart';

import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_physical_recovery_screen.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Receive a paper original. Scanning and lookup never confirm receipt.
class DocuTrackerReceivePhysicalScreen extends StatefulWidget {
  const DocuTrackerReceivePhysicalScreen({super.key});

  @override
  State<DocuTrackerReceivePhysicalScreen> createState() =>
      _DocuTrackerReceivePhysicalScreenState();
}

class _DocuTrackerReceivePhysicalScreenState
    extends State<DocuTrackerReceivePhysicalScreen> {
  static const _reasons = <String, String>{
    'qr_damaged': 'QR damaged',
    'qr_unreadable': 'QR unreadable',
    'qr_missing': 'QR missing',
    'qr_link_broken': 'QR link broken',
    'scanner_unavailable': 'Camera or scanner unavailable',
    'other': 'Other',
  };
  static const _problems = <String, String>{
    'no_qr': 'No readable QR',
    'no_tracking_number': 'No tracking number',
    'ambiguous_identity': 'Ambiguous document',
    'wrong_office': 'Wrong-office delivery',
    'suspected_duplicate': 'Suspected duplicate original',
    'damaged_document': 'Damaged document',
    'missing_pages': 'Missing pages or attachments',
    'conflicting_custody': 'Conflicting custody information',
    'original_missing': 'Original missing',
    'wrong_document': 'Wrong document delivered',
    'not_received': 'Document not received',
    'other': 'Other',
  };

  final _repo = DocuTrackerRepository.instance;
  final _number = TextEditingController();
  final _explanation = TextEditingController();
  final _problemDetails = TextEditingController();
  String _mode = 'home';
  String _reason = 'qr_unreadable';
  String _problem = 'no_qr';
  bool _busy = false;
  bool _inHand = false;
  String? _error;
  Map<String, dynamic>? _handoff;
  String _method = 'manual';
  List<Map<String, dynamic>> _pending = const [];
  List<Map<String, dynamic>> _incidents = const [];
  List<Map<String, dynamic>> _searchHits = const [];
  List<Map<String, dynamic>> _events = const [];

  @override
  void initState() {
    super.initState();
    _loadPending();
  }

  @override
  void dispose() {
    _number.dispose();
    _explanation.dispose();
    _problemDetails.dispose();
    super.dispose();
  }

  String _message(Object error) {
    if (error is DioException) {
      final data = error.response?.data;
      if (data is Map && data['error'] != null) return data['error'].toString();
    }
    return 'Could not complete physical receiving.';
  }

  Future<void> _loadPending() async {
    try {
      final rows = await _repo.listPendingPhysicalHandoffs();
      final incidents = await _repo.listPhysicalIncidents();
      if (mounted) {
        setState(() {
          _pending = rows;
          _incidents = incidents;
        });
      }
    } catch (_) {}
  }

  Future<void> _lookup({
    String? token,
    String? number,
    required String method,
  }) async {
    setState(() {
      _busy = true;
      _error = null;
      _handoff = null;
      _inHand = false;
    });
    try {
      final handoff = await _repo.lookupPhysicalHandoff(
        token: token,
        documentNumber: number,
      );
      if (!mounted) return;
      setState(() {
        _handoff = handoff;
        _method = method;
        _mode = 'confirm';
      });
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _search() async {
    final number = _number.text.trim();
    if (number.isNotEmpty) {
      await _lookup(number: number, method: 'search');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _searchHits = const [];
    });
    try {
      final rows = await _repo.searchPhysicalHandoffs(const {});
      if (mounted) setState(() => _searchHits = rows);
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _confirm() async {
    final handoff = _handoff;
    if (handoff == null || !_inHand) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await _repo.confirmPhysicalReceipt(
        documentId: handoff['document_id'].toString(),
        handoffId: handoff['id'].toString(),
        method: _method,
        reason: _method == 'manual' ? _reason : null,
        explanation: _reason == 'other' ? _explanation.text.trim() : null,
        idempotencyKey: 'receive:${handoff['id']}',
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Physical receipt confirmed.')),
      );
      setState(() {
        _mode = 'home';
        _handoff = null;
        _inHand = false;
      });
      await _loadPending();
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _report() async {
    final handoff = _handoff;
    if (handoff == null) {
      setState(
        () =>
            _error = 'Look up the pending handoff before reporting a problem.',
      );
      return;
    }
    if ((_problem == 'other' || _problem == 'not_received') &&
        _problemDetails.text.trim().length < 3) {
      setState(() => _error = 'Describe the receiving problem.');
      return;
    }
    setState(() => _busy = true);
    try {
      await _repo.reportPhysicalException(
        handoffId: handoff['id'].toString(),
        problem: _problem,
        details: _problemDetails.text.trim(),
        idempotencyKey: 'incident-${handoff['id']}-$_problem',
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Receiving problem sent to a supervisor.'),
        ),
      );
      setState(() => _mode = 'home');
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _history(String documentId) async {
    setState(() => _busy = true);
    try {
      final events = await _repo.listCustodyEvents(documentId);
      if (mounted) {
        setState(() {
          _events = events;
          _mode = 'history';
        });
      }
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  List<Widget> _pendingSection(
    String title,
    Iterable<Map<String, dynamic>> rows, {
    bool tappable = true,
  }) {
    final items = rows.toList();
    return [
      const SizedBox(height: 16),
      Text(title, style: DocuTrackerTokens.metaStyle(context)),
      const SizedBox(height: 8),
      if (items.isEmpty)
        Text('None in $title.')
      else
        for (final row in items)
          ListTile(
            title: Text(row['document_number']?.toString() ?? 'Document'),
            subtitle: Text(
              row['document_title']?.toString() ??
                  row['problem']?.toString() ??
                  '',
            ),
            trailing: tappable ? const Icon(Icons.chevron_right) : null,
            onTap: tappable
                ? () => _lookup(
                    number: row['document_number']?.toString(),
                    method: 'search',
                  )
                : null,
          ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Receive physical document')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_error!, style: const TextStyle(color: Colors.red)),
            ),
          if (_mode == 'home') ...[
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton.icon(
                  onPressed: () => setState(() => _mode = 'scan'),
                  icon: const Icon(Icons.qr_code_scanner),
                  label: const Text('Scan QR'),
                ),
                FilledButton.tonalIcon(
                  onPressed: () => setState(() => _mode = 'manual'),
                  icon: const Icon(Icons.pin_outlined),
                  label: const Text('Manual receive'),
                ),
                TextButton(
                  onPressed: () => setState(() => _mode = 'search'),
                  child: const Text('Search pending documents'),
                ),
                TextButton(
                  onPressed: () => setState(() => _mode = 'problem'),
                  child: const Text('Report receiving problem'),
                ),
                TextButton(
                  onPressed: () {
                    Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            const DocuTrackerPhysicalRecoveryScreen(),
                      ),
                    );
                  },
                  child: const Text('Review incidents'),
                ),
              ],
            ),
            const SizedBox(height: 16),
            ..._pendingSection(
              'Overdue',
              _pending.where((row) {
                final due = DateTime.tryParse(
                  row['expected_receipt_at']?.toString() ?? '',
                );
                return due != null && due.isBefore(DateTime.now());
              }),
            ),
            ..._pendingSection(
              'Awaiting receipt',
              _pending.where((row) {
                final due = DateTime.tryParse(
                  row['expected_receipt_at']?.toString() ?? '',
                );
                return due == null || !due.isBefore(DateTime.now());
              }),
            ),
            ..._pendingSection(
              'Missing',
              _pending.where((row) => row['status'] == 'missing'),
              tappable: false,
            ),
            ..._pendingSection(
              'Disputed',
              _pending.where((row) => row['status'] == 'disputed'),
              tappable: false,
            ),
            ..._pendingSection(
              'Requiring authorized review',
              _incidents.where((row) => row['can_resolve'] == true),
              tappable: false,
            ),
          ],
          if (_mode == 'scan') ...[
            const Text(
              'Scanning shows the document. It does not confirm receipt.',
            ),
            const SizedBox(height: 8),
            SizedBox(
              height: 280,
              child: MobileScanner(
                onDetect: (capture) {
                  if (_busy || _handoff != null) return;
                  final raw = capture.barcodes.isEmpty
                      ? null
                      : capture.barcodes.first.rawValue;
                  if (raw == null || raw.isEmpty) return;
                  final token = raw.contains('token=')
                      ? Uri.tryParse(raw)?.queryParameters['token'] ?? raw
                      : raw;
                  _lookup(token: token, method: 'qr');
                },
              ),
            ),
            TextButton(
              onPressed: () => setState(() => _mode = 'manual'),
              child: const Text('Switch to manual receive'),
            ),
          ],
          if (_mode == 'manual') ...[
            TextField(
              controller: _number,
              decoration: const InputDecoration(
                labelText: 'Tracking number',
                hintText: 'DOC-2026-000128',
              ),
            ),
            const SizedBox(height: 8),
            DropdownButtonFormField<String>(
              initialValue: _reason,
              decoration: const InputDecoration(
                labelText: 'Why manual receive',
              ),
              items: [
                for (final entry in _reasons.entries)
                  DropdownMenuItem(value: entry.key, child: Text(entry.value)),
              ],
              onChanged: (value) => setState(() => _reason = value ?? _reason),
            ),
            if (_reason == 'other')
              TextField(
                controller: _explanation,
                decoration: const InputDecoration(labelText: 'Explanation'),
              ),
            const SizedBox(height: 8),
            FilledButton(
              onPressed: _busy
                  ? null
                  : () =>
                        _lookup(number: _number.text.trim(), method: 'manual'),
              child: const Text('Look up document'),
            ),
          ],
          if (_mode == 'search') ...[
            TextField(
              controller: _number,
              decoration: const InputDecoration(
                labelText: 'Tracking number, if known',
              ),
            ),
            const SizedBox(height: 8),
            FilledButton(
              onPressed: _busy ? null : _search,
              child: const Text('Find pending handoff'),
            ),
            for (final row in _searchHits)
              ListTile(
                title: Text(row['document_number']?.toString() ?? 'Document'),
                subtitle: Text(row['document_title']?.toString() ?? ''),
                onTap: () => _lookup(
                  number: row['document_number']?.toString(),
                  method: 'search',
                ),
              ),
          ],
          if (_mode == 'confirm' && _handoff != null) ..._confirmChildren(),
          if (_mode == 'problem') ...[
            DropdownButtonFormField<String>(
              initialValue: _problem,
              items: [
                for (final entry in _problems.entries)
                  DropdownMenuItem(value: entry.key, child: Text(entry.value)),
              ],
              onChanged: (value) =>
                  setState(() => _problem = value ?? _problem),
            ),
            TextField(
              controller: _problemDetails,
              decoration: const InputDecoration(
                labelText: 'What you can see on the paper',
              ),
            ),
            FilledButton(
              onPressed: _busy ? null : _report,
              child: const Text('Send to supervisor'),
            ),
          ],
          if (_mode == 'history')
            for (final event in _events)
              ListTile(
                title: Text(event['event_type']?.toString() ?? ''),
                subtitle: Text(event['created_at']?.toString() ?? ''),
              ),
          if (_handoff?['qr_token'] != null)
            QrImageView(data: _handoff!['qr_token'].toString(), size: 160),
        ],
      ),
    );
  }

  List<Widget> _confirmChildren() {
    final handoff = _handoff!;
    return [
      Text(
        handoff['document_number']?.toString() ?? '',
        style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 18),
      ),
      Text(handoff['document_title']?.toString() ?? ''),
      Text('Digital status: ${handoff['digital_status'] ?? ''}'),
      Text('Physical status: ${handoff['status'] ?? ''}'),
      Text('Dispatched: ${handoff['dispatched_at'] ?? ''}'),
      CheckboxListTile(
        value: _inHand,
        onChanged: (value) => setState(() => _inHand = value == true),
        title: const Text('The original physical document is in my possession'),
        contentPadding: EdgeInsets.zero,
      ),
      FilledButton(
        onPressed: _busy || !_inHand ? null : _confirm,
        child: const Text('Confirm receipt'),
      ),
      TextButton(
        onPressed: () => _history(handoff['document_id'].toString()),
        child: const Text('Custody history'),
      ),
      TextButton(
        onPressed: () => setState(() => _mode = 'problem'),
        child: const Text('Report receiving problem'),
      ),
    ];
  }
}
