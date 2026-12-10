import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:qr_flutter/qr_flutter.dart';

import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_physical_recovery_screen.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// User-facing camera failure. Scanning never confirms possession.
String physicalScanFailureMessage(MobileScannerException error) {
  final details = (error.errorDetails?.message ?? '').toLowerCase();
  switch (error.errorCode) {
    case MobileScannerErrorCode.permissionDenied:
      return 'Camera permission was denied. Enter the tracking number instead.';
    case MobileScannerErrorCode.unsupported:
      if (details.contains('browser') || details.contains('https')) {
        return 'This browser cannot use the camera. Enter the tracking number instead.';
      }
      return 'No camera is available. Enter the tracking number instead.';
    case MobileScannerErrorCode.controllerUninitialized:
    case MobileScannerErrorCode.controllerInitializing:
    case MobileScannerErrorCode.controllerNotAttached:
      return 'The camera did not finish starting. Enter the tracking number instead.';
    default:
      return 'The scanner failed. Enter the tracking number instead.';
  }
}

/// Employee-facing receiving failure. A lookup miss stays indistinguishable
/// from an invalid or revoked code.
class PhysicalReceivingNotice {
  const PhysicalReceivingNotice({
    required this.title,
    required this.message,
    this.lookupUnavailable = false,
  });

  final String title;
  final String message;
  final bool lookupUnavailable;
}

const physicalLookupUnavailableNotice = PhysicalReceivingNotice(
  title: 'Unable to receive document',
  message:
      'This code is invalid, no longer active, or unavailable to your account.',
  lookupUnavailable: true,
);

PhysicalReceivingNotice physicalReceivingNotice(
  Object error, {
  required bool lookup,
}) {
  if (error is DioException) {
    final status = error.response?.statusCode;
    if (lookup && status == 404) return physicalLookupUnavailableNotice;
    if (status == 401) {
      return const PhysicalReceivingNotice(
        title: 'Sign in required',
        message:
            'Your session has expired. Sign in again before receiving a document.',
      );
    }
    if (status == 403) {
      return const PhysicalReceivingNotice(
        title: 'Receiving not allowed',
        message: 'Your account cannot complete this receiving action.',
      );
    }
    if (status == 409) {
      return PhysicalReceivingNotice(
        title: 'Receipt was not recorded',
        message:
            _safeConflictMessage(error) ??
            'This handoff changed before the receipt could be recorded. Look it up again.',
      );
    }
    if (status != null && status >= 500) {
      return const PhysicalReceivingNotice(
        title: 'Receiving is unavailable',
        message: 'The receiving service had a problem. Try again shortly.',
      );
    }
    if (error.response == null ||
        error.type == DioExceptionType.connectionError ||
        error.type == DioExceptionType.connectionTimeout ||
        error.type == DioExceptionType.sendTimeout ||
        error.type == DioExceptionType.receiveTimeout) {
      return const PhysicalReceivingNotice(
        title: 'Connection problem',
        message:
            'The receiving service could not be reached. Check your connection and try again.',
      );
    }
  }
  return const PhysicalReceivingNotice(
    title: 'Receiving was not completed',
    message: 'Could not complete physical receiving. Try again.',
  );
}

String? _safeConflictMessage(DioException error) {
  final data = error.response?.data;
  final raw = data is Map ? data['error']?.toString().trim() : null;
  if (raw == null || raw.isEmpty || raw.length > 180) return null;
  final lowered = raw.toLowerCase();
  const blocked = [
    'sql',
    'stack',
    'token',
    'dio',
    'exception',
    'postgres',
    '{',
  ];
  if (blocked.any(lowered.contains)) return null;
  return raw;
}

class PhysicalScanFailure extends StatelessWidget {
  const PhysicalScanFailure({
    super.key,
    required this.message,
    required this.onManual,
  });

  final String message;
  final VoidCallback onManual;

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Text(message, textAlign: TextAlign.center),
        const SizedBox(height: 12),
        TextButton(
          key: const Key('physical-scan-manual-fallback'),
          onPressed: onManual,
          child: const Text('Switch to manual receive'),
        ),
      ],
    );
  }
}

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
  bool _approvalAcknowledged = false;
  PhysicalReceivingNotice? _notice;
  String? _lastToken;
  String? _lastNumber;
  String _lastMethod = 'manual';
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

  void _showError(Object error, {required bool lookup}) {
    _notice = physicalReceivingNotice(error, lookup: lookup);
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
    _lastToken = token;
    _lastNumber = number;
    _lastMethod = method;
    setState(() {
      _busy = true;
      _notice = null;
      _handoff = null;
      _inHand = false;
      _approvalAcknowledged = false;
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
      if (mounted) setState(() => _showError(error, lookup: true));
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
      _notice = null;
      _searchHits = const [];
    });
    try {
      final rows = await _repo.searchPhysicalHandoffs(const {});
      if (mounted) setState(() => _searchHits = rows);
    } catch (error) {
      if (mounted) setState(() => _showError(error, lookup: false));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _confirm({required bool alsoApprove}) async {
    final handoff = _handoff;
    if (handoff == null || !_inHand) return;
    if (alsoApprove && !_approvalAcknowledged) return;
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final version = int.tryParse('${handoff['workflow_version'] ?? ''}');
      final result = await _repo.confirmPhysicalReceipt(
        documentId: handoff['document_id'].toString(),
        handoffId: handoff['id'].toString(),
        method: _method,
        reason: _method == 'manual' ? _reason : null,
        explanation: _reason == 'other' ? _explanation.text.trim() : null,
        idempotencyKey: alsoApprove
            ? 'receive-approve:${handoff['id']}'
            : 'receive:${handoff['id']}',
        alsoApprove: alsoApprove,
        approvalAcknowledged: alsoApprove,
        workflowVersion: version,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            physicalReceiptResultMessage(
              result,
              requestedApproval: alsoApprove,
            ),
          ),
        ),
      );
      setState(() {
        _mode = 'home';
        _handoff = null;
        _inHand = false;
        _approvalAcknowledged = false;
      });
      await _loadPending();
    } catch (error) {
      if (mounted) setState(() => _showError(error, lookup: false));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _report() async {
    final handoff = _handoff;
    if (handoff == null) {
      setState(
        () => _notice = const PhysicalReceivingNotice(
          title: 'Look up the document first',
          message: 'Look up the pending handoff before reporting a problem.',
        ),
      );
      return;
    }
    if ((_problem == 'other' || _problem == 'not_received') &&
        _problemDetails.text.trim().length < 3) {
      setState(
        () => _notice = const PhysicalReceivingNotice(
          title: 'Describe the problem',
          message: 'Describe the receiving problem.',
        ),
      );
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
      if (mounted) setState(() => _showError(error, lookup: false));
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
      if (mounted) setState(() => _showError(error, lookup: false));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _returnToPending() {
    setState(() {
      _mode = 'home';
      _notice = null;
      _handoff = null;
      _inHand = false;
      _approvalAcknowledged = false;
    });
  }

  void _tryLookupAgain() {
    final token = _lastToken;
    final number = _lastNumber;
    if ((token == null || token.isEmpty) &&
        (number == null || number.isEmpty)) {
      setState(() {
        _notice = null;
        _mode = 'scan';
      });
      return;
    }
    _lookup(token: token, number: number, method: _lastMethod);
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
          if (_notice != null)
            PhysicalReceivingNoticeView(
              notice: _notice!,
              onTryAgain: _tryLookupAgain,
              onManual: () => setState(() {
                _mode = 'manual';
                _notice = null;
              }),
              onPending: _returnToPending,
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
                errorBuilder: (context, error) => PhysicalScanFailure(
                  message: physicalScanFailureMessage(error),
                  onManual: () => setState(() => _mode = 'manual'),
                ),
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
      PhysicalReceiptDecision(
        handoff: handoff,
        inHand: _inHand,
        approvalAcknowledged: _approvalAcknowledged,
        busy: _busy,
        onInHand: (value) => setState(() => _inHand = value),
        onApprovalAcknowledged: (value) =>
            setState(() => _approvalAcknowledged = value),
        onReceiptOnly: () => _confirm(alsoApprove: false),
        onReceiptAndApprove: () => _confirm(alsoApprove: true),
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

class PhysicalReceivingNoticeView extends StatelessWidget {
  const PhysicalReceivingNoticeView({
    super.key,
    required this.notice,
    required this.onTryAgain,
    required this.onManual,
    required this.onPending,
  });

  final PhysicalReceivingNotice notice;
  final VoidCallback onTryAgain;
  final VoidCallback onManual;
  final VoidCallback onPending;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            notice.title,
            style: const TextStyle(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          Text(notice.message),
          if (notice.lookupUnavailable) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                TextButton(
                  key: const Key('physical-lookup-try-again'),
                  onPressed: onTryAgain,
                  child: const Text('Try again'),
                ),
                TextButton(
                  key: const Key('physical-lookup-manual'),
                  onPressed: onManual,
                  child: const Text('Switch to manual receive'),
                ),
                TextButton(
                  key: const Key('physical-lookup-pending'),
                  onPressed: onPending,
                  child: const Text('Return to pending documents'),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

String physicalReceiptResultMessage(
  Map<String, dynamic> result, {
  bool requestedApproval = false,
}) {
  final status = result['document_status']?.toString().trim() ?? '';
  if (result['also_approved'] == true) {
    final recorded = status.isEmpty
        ? 'The workflow approval was recorded.'
        : 'Workflow status: $status.';
    if (result['release_required'] == true) {
      return 'Physical receipt confirmed. $recorded Release is still required.';
    }
    return 'Physical receipt confirmed. $recorded';
  }
  if (requestedApproval) {
    final recorded = status.isEmpty
        ? 'Final approval was not recorded.'
        : 'Final approval was not recorded. Workflow status: $status.';
    return 'Physical receipt confirmed. $recorded';
  }
  if (status.isNotEmpty) {
    return 'Physical receipt confirmed. Workflow status: $status.';
  }
  return 'Physical receipt confirmed.';
}

/// Combined approval is offered only when this response explicitly allows it.
/// An older API that omits the flag stays receipt-only.
bool physicalReceiptCanCombine(Map<String, dynamic> handoff) {
  return handoff['combined_action_available'] == true;
}

class PhysicalReceiptDecision extends StatelessWidget {
  const PhysicalReceiptDecision({
    super.key,
    required this.handoff,
    required this.inHand,
    required this.approvalAcknowledged,
    required this.busy,
    required this.onInHand,
    required this.onApprovalAcknowledged,
    required this.onReceiptOnly,
    required this.onReceiptAndApprove,
  });

  final Map<String, dynamic> handoff;
  final bool inHand;
  final bool approvalAcknowledged;
  final bool busy;
  final ValueChanged<bool> onInHand;
  final ValueChanged<bool> onApprovalAcknowledged;
  final VoidCallback onReceiptOnly;
  final VoidCallback onReceiptAndApprove;

  @override
  Widget build(BuildContext context) {
    final combined = physicalReceiptCanCombine(handoff);
    final finalStep = handoff['final_step'] == true;
    final signatureMissing =
        handoff['signature_required'] == true &&
        handoff['signature_complete'] != true;
    final receiptLabel = finalStep
        ? 'Confirm Receipt Only'
        : 'Confirm Physical Receipt';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (!finalStep)
          const Text(
            'Receiving the original does not forward this document. The authorized reviewer chooses the next workflow action after receipt.',
          ),
        if (finalStep && !combined && signatureMissing)
          const Text(
            'A required signature is still missing. Confirm receipt only, then sign and approve from the document.',
          ),
        if (finalStep && !combined && !signatureMissing)
          const Text(
            'You can confirm receipt. Approval stays with an authorized reviewer.',
          ),
        if (combined && handoff['release_follows_approval'] == true)
          const Text(
            'Approval records the workflow decision. Release stays a separate step.',
          ),
        CheckboxListTile(
          key: const Key('physical-possession-ack'),
          value: inHand,
          onChanged: busy ? null : (value) => onInHand(value == true),
          title: const Text(
            'The original physical document is in my possession',
          ),
          contentPadding: EdgeInsets.zero,
        ),
        if (combined)
          CheckboxListTile(
            key: const Key('physical-approval-ack'),
            value: approvalAcknowledged,
            onChanged: busy
                ? null
                : (value) => onApprovalAcknowledged(value == true),
            title: const Text(
              'I understand this also approves the final workflow step',
            ),
            contentPadding: EdgeInsets.zero,
          ),
        if (combined)
          FilledButton(
            key: const Key('physical-confirm-and-approve'),
            onPressed: busy || !inHand || !approvalAcknowledged
                ? null
                : onReceiptAndApprove,
            child: const Text('Confirm Receipt & Approve'),
          ),
        OutlinedButton(
          key: const Key('physical-confirm-receipt-only'),
          onPressed: busy || !inHand ? null : onReceiptOnly,
          child: Text(receiptLabel),
        ),
      ],
    );
  }
}

class PhysicalPossessionConfirmButton extends StatelessWidget {
  const PhysicalPossessionConfirmButton({
    super.key,
    required this.inHand,
    required this.busy,
    required this.onPressed,
  });

  final bool inHand;
  final bool busy;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return FilledButton(
      key: const Key('physical-confirm-receipt'),
      onPressed: busy || !inHand ? null : onPressed,
      child: const Text('Confirm receipt'),
    );
  }
}
