import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:qr_flutter/qr_flutter.dart';

import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_physical_recovery_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_document_detail_ui.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_physical_verification_summary.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_receipt_next_action.dart';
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

String _formatPhysicalTimestamp(Object? raw) {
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

String _formatEnumLabel(Object? raw) {
  final value = raw?.toString().trim() ?? '';
  if (value.isEmpty) return '—';
  return value
      .split('_')
      .where((part) => part.isNotEmpty)
      .map((part) => '${part[0].toUpperCase()}${part.substring(1)}')
      .join(' ');
}

InputDecoration _physicalInputDecoration(
  BuildContext context, {
  required String labelText,
  String? hintText,
  IconData? prefixIcon,
}) {
  return InputDecoration(
    labelText: labelText,
    hintText: hintText,
    prefixIcon: prefixIcon == null
        ? null
        : Icon(
            prefixIcon,
            size: 19,
            color: DocuTrackerTokens.textMutedOf(context),
          ),
    filled: true,
    fillColor: DocuTrackerTokens.insetOf(context),
    isDense: true,
    contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
    border: OutlineInputBorder(
      borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
      borderSide: BorderSide(color: DocuTrackerTokens.borderSubtleOf(context)),
    ),
    enabledBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
      borderSide: BorderSide(color: DocuTrackerTokens.borderSubtleOf(context)),
    ),
    focusedBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
      borderSide: const BorderSide(color: DocuTrackerTokens.brand, width: 1.5),
    ),
  );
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
    return Container(
      padding: const EdgeInsets.all(20),
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            Icons.videocam_off_outlined,
            size: 32,
            color: DocuTrackerTokens.textMutedOf(context),
          ),
          const SizedBox(height: 10),
          Text(
            message,
            textAlign: TextAlign.center,
            style: DocuTrackerTokens.subtitleStyle(context),
          ),
          const SizedBox(height: 12),
          TextButton.icon(
            key: const Key('physical-scan-manual-fallback'),
            onPressed: onManual,
            icon: const Icon(Icons.pin_outlined, size: 18),
            label: const Text('Switch to manual receive'),
          ),
        ],
      ),
    );
  }
}

/// Opens Receive Physical as a centered modal popup on desktop/tablet,
/// or a full-screen route on mobile. Returns `true` if custody changed.
Future<bool> openDocuTrackerReceivePhysical(BuildContext context) async {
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
              maxWidth: 740,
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
                child: const DocuTrackerReceivePhysicalScreen(asDialog: true),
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
      builder: (_) => const DocuTrackerReceivePhysicalScreen(),
    ),
  );
  return changed == true;
}

/// Receive a paper original. Scanning and lookup never confirm receipt.
class DocuTrackerReceivePhysicalScreen extends StatefulWidget {
  const DocuTrackerReceivePhysicalScreen({super.key, this.asDialog = false});

  final bool asDialog;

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
  bool _loadingPending = false;
  bool _changed = false;
  bool _hasSearched = false;
  bool _inHand = false;
  bool _identityVerified = false;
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

  String _modeTitle() {
    switch (_mode) {
      case 'scan':
        return 'Scan QR label';
      case 'manual':
        return 'Manual receive';
      case 'search':
        return 'Search pending documents';
      case 'confirm':
        return 'Confirm physical receipt';
      case 'problem':
        return 'Report receiving problem';
      case 'history':
        return 'Custody history';
      default:
        return 'Receive physical document';
    }
  }

  String _backLabel() {
    if ((_mode == 'history' || _mode == 'problem') && _handoff != null) {
      return 'Back to handoff';
    }
    return 'Back to Receive Physical';
  }

  void _stepBack() {
    if (_mode == 'home') {
      Navigator.of(context).maybePop(_changed);
      return;
    }
    if ((_mode == 'history' || _mode == 'problem') && _handoff != null) {
      setState(() {
        _mode = 'confirm';
        _notice = null;
      });
      return;
    }
    _returnToPending();
  }

  void _closeDialog() {
    Navigator.of(context).pop(_changed);
  }

  Future<void> _loadPending() async {
    if (mounted) setState(() => _loadingPending = true);
    try {
      final rows = await _repo.listPendingPhysicalHandoffs();
      final incidents = await _repo.listPhysicalIncidents();
      if (mounted) {
        setState(() {
          _pending = rows;
          _incidents = incidents;
        });
      }
    } catch (_) {
    } finally {
      if (mounted) setState(() => _loadingPending = false);
    }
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
      _identityVerified = false;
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

  Future<void> _lookupForProblem(String number) async {
    final trimmed = number.trim();
    if (trimmed.isEmpty) {
      setState(
        () => _notice = const PhysicalReceivingNotice(
          title: 'Enter a tracking number',
          message:
              'Type a tracking number or pick a pending transfer to attach to this report.',
        ),
      );
      return;
    }
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final handoff = await _repo.lookupPhysicalHandoff(
        documentNumber: trimmed,
      );
      if (!mounted) return;
      setState(() => _handoff = handoff);
    } catch (error) {
      if (mounted) setState(() => _showError(error, lookup: true));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _search() async {
    final queryText = _number.text.trim();
    setState(() {
      _busy = true;
      _notice = null;
      _hasSearched = true;
      _searchHits = const [];
    });
    try {
      final rows = await _repo.searchPhysicalHandoffs(
        queryText.isEmpty ? const {} : {'q': queryText},
      );
      if (mounted) setState(() => _searchHits = rows);
    } catch (error) {
      if (mounted) setState(() => _showError(error, lookup: false));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _confirm({required bool alsoApprove}) async {
    if (_busy) return;
    final handoff = _handoff;
    final isExternal =
        handoff?['registration_mode']?.toString().toLowerCase() == 'external';
    if (handoff == null || !_inHand) return;
    if (isExternal && !_identityVerified) return;
    if (alsoApprove && !_approvalAcknowledged) return;
    setState(() {
      _busy = true;
      _notice = null;
    });
    var receiptRecorded = false;
    try {
      final version = int.tryParse('${handoff['workflow_version'] ?? ''}');
      final documentId = handoff['document_id'].toString();
      final result = await _repo.confirmPhysicalReceipt(
        documentId: documentId,
        handoffId: handoff['id'].toString(),
        method: _method,
        reason: _method == 'manual' ? _reason : null,
        explanation: _reason == 'other' ? _explanation.text.trim() : null,
        idempotencyKey: alsoApprove
            ? 'receive-approve:${handoff['id']}'
            : 'receive:${handoff['id']}',
        alsoApprove: alsoApprove,
        approvalAcknowledged: alsoApprove,
        identityVerified: isExternal && _identityVerified,
        workflowVersion: version,
      );
      receiptRecorded = true;
      if (!mounted) return;
      _changed = true;
      setState(() {
        _mode = 'home';
        _handoff = null;
        _inHand = false;
        _identityVerified = false;
        _approvalAcknowledged = false;
      });
      await showDocuTrackerReceiptNextAction(
        context,
        repository: _repo,
        documentId: documentId,
        receiptMessage: physicalReceiptResultMessage(
          result,
          requestedApproval: alsoApprove,
        ),
        alreadyApproved: result['also_approved'] == true,
      );
      if (!mounted) return;
      await _loadPending();
    } catch (error) {
      if (!mounted) return;
      if (!receiptRecorded) {
        setState(() => _showError(error, lookup: false));
      } else {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(
            content: Text(
              'Receipt is recorded. Workflow actions could not be opened.',
            ),
          ),
        );
        await _loadPending();
      }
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
      _changed = true;
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        const SnackBar(
          content: Text('Receiving problem sent to a supervisor.'),
        ),
      );
      setState(() => _mode = 'home');
      await _loadPending();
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
      _hasSearched = false;
      _inHand = false;
      _identityVerified = false;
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

  Widget _subviewBackBar() {
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Align(
        alignment: Alignment.centerLeft,
        child: OutlinedButton.icon(
          key: const Key('physical-subview-back'),
          style: OutlinedButton.styleFrom(
            foregroundColor: DocuTrackerTokens.textSecondaryOf(context),
            side: BorderSide(color: DocuTrackerTokens.borderStrongOf(context)),
            backgroundColor: DocuTrackerTokens.surfaceOf(context),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
            ),
          ),
          onPressed: _stepBack,
          icon: const Icon(Icons.arrow_back_rounded, size: 18),
          label: Text(_backLabel()),
        ),
      ),
    );
  }

  Widget _queueBadge(String label, int count, Color accent) {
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

  Widget _pendingQueueCard({
    required String title,
    required IconData icon,
    required Color accent,
    required List<Map<String, dynamic>> items,
    bool tappable = true,
  }) {
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: DocuTrackerDetailSectionCard(
        icon: icon,
        title: title,
        trailing: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
          decoration: BoxDecoration(
            color: DocuTrackerTokens.tintOf(
              context,
              light: accent.withValues(alpha: 0.12),
              accent: accent,
            ),
            borderRadius: BorderRadius.circular(20),
          ),
          child: Text(
            '${items.length}',
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w800,
              color: DocuTrackerTokens.toneOf(context, accent),
            ),
          ),
        ),
        child: Column(
          children: [
            for (var i = 0; i < items.length; i++) ...[
              if (i > 0) const SizedBox(height: 8),
              _handoffRowTile(items[i], accent: accent, tappable: tappable),
            ],
          ],
        ),
      ),
    );
  }

  Widget _handoffRowTile(
    Map<String, dynamic> row, {
    required Color accent,
    required bool tappable,
  }) {
    final docNo = row['document_number']?.toString() ?? 'Document';
    final title = row['document_title']?.toString().trim().isNotEmpty == true
        ? row['document_title'].toString()
        : (row['problem'] != null
              ? _formatEnumLabel(row['problem'])
              : 'Physical document');
    final destination = row['destination_department_name']?.toString().trim();
    final dispatched = _formatPhysicalTimestamp(row['dispatched_at']);

    return Material(
      color: DocuTrackerTokens.insetOf(context),
      borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
      child: InkWell(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
        onTap: tappable
            ? () => _lookup(
                number: row['document_number']?.toString(),
                method: 'search',
              )
            : null,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
            border: Border.all(
              color: DocuTrackerTokens.borderSubtleOf(context),
            ),
          ),
          child: Row(
            children: [
              Container(
                width: 4,
                height: 40,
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
                    Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(
                          docNo,
                          style: TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.w800,
                            color: DocuTrackerTokens.textPrimaryOf(context),
                          ),
                        ),
                        if (destination != null && destination.isNotEmpty)
                          DocuTrackerDetailTag(label: destination),
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DocuTrackerTokens.subtitleStyle(context),
                    ),
                    if (dispatched != '—') ...[
                      const SizedBox(height: 2),
                      Text(
                        'Dispatched $dispatched',
                        style: DocuTrackerTokens.metaStyle(context),
                      ),
                    ],
                  ],
                ),
              ),
              if (tappable) ...[
                const SizedBox(width: 8),
                Icon(
                  Icons.chevron_right_rounded,
                  color: DocuTrackerTokens.textMutedOf(context),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildHomeView() {
    final now = DateTime.now();
    final overdue = _pending.where((row) {
      final due = DateTime.tryParse(
        row['expected_receipt_at']?.toString() ?? '',
      );
      return row['status'] == 'awaiting_receipt' &&
          due != null &&
          due.isBefore(now);
    }).toList();
    final awaiting = _pending.where((row) {
      final due = DateTime.tryParse(
        row['expected_receipt_at']?.toString() ?? '',
      );
      return row['status'] == 'awaiting_receipt' &&
          (due == null || !due.isBefore(now));
    }).toList();
    final missing = _pending
        .where((row) => row['status'] == 'missing')
        .toList();
    final disputed = _pending
        .where((row) => row['status'] == 'disputed')
        .toList();
    final reviewNeeded = _incidents
        .where((row) => row['can_resolve'] == true)
        .toList();
    final hasAny =
        overdue.isNotEmpty ||
        awaiting.isNotEmpty ||
        missing.isNotEmpty ||
        disputed.isNotEmpty ||
        reviewNeeded.isNotEmpty;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        DocuTrackerDetailSectionCard(
          icon: Icons.qr_code_scanner_rounded,
          title: 'Identify physical document',
          subtitle:
              'Scan the QR label or enter a tracking number. Possession is only recorded after you confirm it.',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                spacing: 10,
                runSpacing: 10,
                children: [
                  FilledButton.icon(
                    style: DocuTrackerTokens.brandFilledStyle(context).copyWith(
                      minimumSize: const WidgetStatePropertyAll(Size(0, 42)),
                    ),
                    onPressed: () => setState(() {
                      _mode = 'scan';
                      _notice = null;
                    }),
                    icon: const Icon(Icons.qr_code_scanner_rounded, size: 18),
                    label: const Text('Scan QR'),
                  ),
                  OutlinedButton.icon(
                    style:
                        DocuTrackerTokens.brandOutlinedStyle(
                          context: context,
                        ).copyWith(
                          minimumSize: const WidgetStatePropertyAll(
                            Size(0, 42),
                          ),
                        ),
                    onPressed: () => setState(() {
                      _mode = 'manual';
                      _notice = null;
                    }),
                    icon: const Icon(Icons.pin_outlined, size: 18),
                    label: const Text('Manual receive'),
                  ),
                  OutlinedButton.icon(
                    style: DocuTrackerTokens.sectionNavStyle(context).copyWith(
                      minimumSize: const WidgetStatePropertyAll(Size(0, 42)),
                    ),
                    onPressed: () => setState(() {
                      _mode = 'search';
                      _hasSearched = false;
                      _notice = null;
                    }),
                    icon: const Icon(Icons.search_rounded, size: 18),
                    label: const Text('Search pending documents'),
                  ),
                  OutlinedButton.icon(
                    style: DocuTrackerTokens.sectionNavStyle(context).copyWith(
                      minimumSize: const WidgetStatePropertyAll(Size(0, 42)),
                    ),
                    onPressed: () => setState(() {
                      _mode = 'problem';
                      _notice = null;
                    }),
                    icon: const Icon(Icons.report_problem_outlined, size: 18),
                    label: const Text('Report receiving problem'),
                  ),
                  OutlinedButton.icon(
                    style: DocuTrackerTokens.sectionNavStyle(context).copyWith(
                      minimumSize: const WidgetStatePropertyAll(Size(0, 42)),
                    ),
                    onPressed: () {
                      openDocuTrackerPhysicalRecovery(context);
                    },
                    icon: const Icon(Icons.assignment_late_outlined, size: 18),
                    label: const Text('Review incidents'),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  _queueBadge(
                    'Overdue',
                    overdue.length,
                    DocuTrackerTokens.overdueAccent,
                  ),
                  _queueBadge(
                    'Awaiting receipt',
                    awaiting.length,
                    DocuTrackerTokens.brand,
                  ),
                  _queueBadge(
                    'Missing',
                    missing.length,
                    DocuTrackerTokens.overdueAccent,
                  ),
                  _queueBadge(
                    'Disputed',
                    disputed.length,
                    const Color(0xFFD97706),
                  ),
                  _queueBadge(
                    'Needs review',
                    reviewNeeded.length,
                    DocuTrackerTokens.escalatedBlue,
                  ),
                ],
              ),
            ],
          ),
        ),
        if (_loadingPending && !hasAny)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 32),
            child: Center(child: CircularProgressIndicator()),
          )
        else if (!hasAny)
          Padding(
            padding: const EdgeInsets.only(top: 16),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 32),
              decoration: DocuTrackerTokens.cardDecoration(context: context),
              child: Column(
                children: [
                  Icon(
                    Icons.inventory_2_outlined,
                    size: 36,
                    color: DocuTrackerTokens.textMutedOf(context),
                  ),
                  const SizedBox(height: 10),
                  Text(
                    'No pending physical transfers',
                    style: DocuTrackerTokens.titleStyle(context),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Documents assigned to you for physical receipt will appear here.',
                    textAlign: TextAlign.center,
                    style: DocuTrackerTokens.subtitleStyle(context),
                  ),
                ],
              ),
            ),
          )
        else ...[
          if (overdue.isNotEmpty)
            _pendingQueueCard(
              title: 'Overdue',
              icon: Icons.schedule_rounded,
              accent: DocuTrackerTokens.overdueAccent,
              items: overdue,
            ),
          if (awaiting.isNotEmpty)
            _pendingQueueCard(
              title: 'Awaiting receipt',
              icon: Icons.mark_email_unread_outlined,
              accent: DocuTrackerTokens.brand,
              items: awaiting,
            ),
          if (missing.isNotEmpty)
            _pendingQueueCard(
              title: 'Missing',
              icon: Icons.help_outline_rounded,
              accent: DocuTrackerTokens.overdueAccent,
              items: missing,
              tappable: false,
            ),
          if (disputed.isNotEmpty)
            _pendingQueueCard(
              title: 'Disputed',
              icon: Icons.warning_amber_rounded,
              accent: const Color(0xFFD97706),
              items: disputed,
              tappable: false,
            ),
          if (reviewNeeded.isNotEmpty)
            _pendingQueueCard(
              title: 'Requiring authorized review',
              icon: Icons.gavel_outlined,
              accent: DocuTrackerTokens.escalatedBlue,
              items: reviewNeeded,
              tappable: false,
            ),
        ],
      ],
    );
  }

  Widget _buildScanView() {
    return DocuTrackerDetailSectionCard(
      icon: Icons.qr_code_scanner_rounded,
      title: 'Scan QR label',
      subtitle: 'Scanning shows the document. It does not confirm receipt.',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
              child: Container(
                height: 300,
                decoration: BoxDecoration(
                  border: Border.all(
                    color: DocuTrackerTokens.borderStrongOf(context),
                  ),
                  borderRadius: BorderRadius.circular(
                    DocuTrackerTokens.radiusMd,
                  ),
                ),
                child: MobileScanner(
                  errorBuilder: (context, error) => PhysicalScanFailure(
                    message: physicalScanFailureMessage(error),
                    onManual: () => setState(() {
                      _mode = 'manual';
                      _notice = null;
                    }),
                  ),
                  onDetect: (capture) {
                    if (_busy || _handoff != null) return;
                    final raw = capture.barcodes.isEmpty
                        ? null
                        : capture.barcodes.first.rawValue;
                    if (raw == null || raw.isEmpty) return;
                    if (raw.startsWith('docutracker:document:v1:')) {
                      _lookup(token: raw, method: 'search');
                      return;
                    }
                    final token = raw.contains('token=')
                        ? Uri.tryParse(raw)?.queryParameters['token'] ?? raw
                        : raw;
                    _lookup(token: token, method: 'qr');
                  },
                ),
              ),
            ),
          ),
          const SizedBox(height: 16),
          Wrap(
            spacing: 10,
            runSpacing: 10,
            alignment: WrapAlignment.center,
            children: [
              OutlinedButton.icon(
                style: DocuTrackerTokens.brandOutlinedStyle(context: context),
                onPressed: () => setState(() {
                  _mode = 'manual';
                  _notice = null;
                }),
                icon: const Icon(Icons.pin_outlined, size: 18),
                label: const Text('Switch to manual receive'),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _popupPanel({required Widget child}) {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      child: child,
    );
  }

  Widget _calloutNote(
    String text, {
    IconData icon = Icons.info_outline_rounded,
  }) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.highlightPeachOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        border: Border.all(
          color: DocuTrackerTokens.highlightPeachBorderOf(context),
        ),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 18, color: DocuTrackerTokens.brand),
          const SizedBox(width: 10),
          Expanded(
            child: Text(text, style: DocuTrackerTokens.subtitleStyle(context)),
          ),
        ],
      ),
    );
  }

  Widget _buildManualView() {
    final formBody = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _calloutNote(
          'Enter the tracking number printed on the paper when QR scanning is unavailable. Lookup only identifies the transfer.',
        ),
        const SizedBox(height: 16),
        Text(
          'TRACKING NUMBER',
          style: TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w800,
            letterSpacing: 0.6,
            color: DocuTrackerTokens.textMutedOf(context),
          ),
        ),
        const SizedBox(height: 8),
        TextField(
          controller: _number,
          textInputAction: TextInputAction.search,
          onChanged: (_) => setState(() {}),
          onSubmitted: (_) {
            if (!_busy) {
              _lookup(number: _number.text.trim(), method: 'manual');
            }
          },
          decoration:
              _physicalInputDecoration(
                context,
                labelText: 'Tracking number',
                hintText: 'e.g. DOC-2026-000128',
                prefixIcon: Icons.tag_rounded,
              ).copyWith(
                suffixIcon: _number.text.isEmpty
                    ? null
                    : IconButton(
                        tooltip: 'Clear',
                        icon: const Icon(Icons.close_rounded, size: 18),
                        onPressed: () => setState(() => _number.clear()),
                      ),
              ),
        ),
        const SizedBox(height: 18),
        Text(
          'WHY MANUAL RECEIVE',
          style: TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w800,
            letterSpacing: 0.6,
            color: DocuTrackerTokens.textMutedOf(context),
          ),
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final entry in _reasons.entries)
              ChoiceChip(
                label: Text(entry.value),
                selected: _reason == entry.key,
                selectedColor: DocuTrackerTokens.brandSoftOf(context),
                checkmarkColor: DocuTrackerTokens.brand,
                labelStyle: TextStyle(
                  fontSize: 12.5,
                  fontWeight: _reason == entry.key
                      ? FontWeight.w700
                      : FontWeight.w500,
                  color: _reason == entry.key
                      ? DocuTrackerTokens.toneOf(
                          context,
                          DocuTrackerTokens.brandDark,
                        )
                      : DocuTrackerTokens.textSecondaryOf(context),
                ),
                side: BorderSide(
                  color: _reason == entry.key
                      ? DocuTrackerTokens.brand.withValues(alpha: 0.5)
                      : DocuTrackerTokens.borderSubtleOf(context),
                ),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(
                    DocuTrackerTokens.radiusSm,
                  ),
                ),
                onSelected: _busy
                    ? null
                    : (_) => setState(() => _reason = entry.key),
              ),
          ],
        ),
        if (_reason == 'other') ...[
          const SizedBox(height: 14),
          TextField(
            controller: _explanation,
            maxLines: 2,
            decoration: _physicalInputDecoration(
              context,
              labelText: 'Explanation (required)',
              hintText: 'Describe why manual receiving is needed',
            ),
          ),
        ],
        const SizedBox(height: 20),
        Divider(height: 1, color: DocuTrackerTokens.borderSubtleOf(context)),
        const SizedBox(height: 14),
        Wrap(
          spacing: 10,
          runSpacing: 10,
          alignment: WrapAlignment.end,
          children: [
            OutlinedButton(
              style: DocuTrackerTokens.sectionNavStyle(context),
              onPressed: _busy ? null : _stepBack,
              child: const Text('Cancel'),
            ),
            FilledButton.icon(
              style: DocuTrackerTokens.brandFilledStyle(context),
              onPressed: _busy
                  ? null
                  : () =>
                        _lookup(number: _number.text.trim(), method: 'manual'),
              icon: _busy
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.search_rounded, size: 18),
              label: const Text('Look up document'),
            ),
          ],
        ),
      ],
    );

    if (widget.asDialog) return _popupPanel(child: formBody);
    return DocuTrackerDetailSectionCard(
      icon: Icons.pin_outlined,
      title: 'Manual receive',
      subtitle:
          'Look up a pending transfer by tracking number when QR scanning is unavailable.',
      child: formBody,
    );
  }

  Widget _buildSearchView() {
    final query = _number.text.trim().toLowerCase();
    final awaitingPending = _pending.where((row) {
      if (row['status'] != 'awaiting_receipt') return false;
      if (query.isEmpty) return true;
      final number = row['document_number']?.toString().toLowerCase() ?? '';
      final official =
          row['official_document_number']?.toString().toLowerCase() ?? '';
      final title = row['document_title']?.toString().toLowerCase() ?? '';
      final dept =
          row['destination_department_name']?.toString().toLowerCase() ?? '';
      return number.contains(query) ||
          official.contains(query) ||
          title.contains(query) ||
          dept.contains(query);
    }).toList();
    final displayed = _hasSearched ? _searchHits : awaitingPending;
    final listHeading = _hasSearched
        ? 'Search results (${displayed.length})'
        : 'Pending transfers assigned to you (${displayed.length})';

    final searchBody = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        LayoutBuilder(
          builder: (context, constraints) {
            final inline = constraints.maxWidth >= 480;
            final field = TextField(
              controller: _number,
              textInputAction: TextInputAction.search,
              onChanged: (_) => setState(() {}),
              onSubmitted: (_) {
                if (!_busy) _search();
              },
              decoration:
                  _physicalInputDecoration(
                    context,
                    labelText: 'Tracking no., official ref, or title',
                    hintText: 'e.g. DOC-2026-000128 or MEMO-2026-015',
                    prefixIcon: Icons.search_rounded,
                  ).copyWith(
                    suffixIcon: _number.text.isEmpty
                        ? null
                        : IconButton(
                            tooltip: 'Clear',
                            icon: const Icon(Icons.close_rounded, size: 18),
                            onPressed: () => setState(() {
                              _number.clear();
                              _hasSearched = false;
                            }),
                          ),
                  ),
            );
            final actionButton = FilledButton.icon(
              style: DocuTrackerTokens.brandFilledStyle(context).copyWith(
                minimumSize: const WidgetStatePropertyAll(Size(0, 44)),
              ),
              onPressed: _busy ? null : _search,
              icon: _busy
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.find_in_page_outlined, size: 18),
              label: const Text('Find pending handoff'),
            );
            if (inline) {
              return Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Expanded(child: field),
                  const SizedBox(width: 10),
                  actionButton,
                ],
              );
            }
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [field, const SizedBox(height: 10), actionButton],
            );
          },
        ),
        const SizedBox(height: 18),
        Row(
          children: [
            Expanded(
              child: Text(
                listHeading,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: DocuTrackerTokens.textMutedOf(context),
                ),
              ),
            ),
            if (_hasSearched)
              TextButton(
                onPressed: () => setState(() => _hasSearched = false),
                child: const Text('Reset'),
              ),
          ],
        ),
        const SizedBox(height: 8),
        if (displayed.isEmpty)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
            decoration: BoxDecoration(
              color: DocuTrackerTokens.insetOf(context),
              borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
              border: Border.all(
                color: DocuTrackerTokens.borderSubtleOf(context),
              ),
            ),
            child: Column(
              children: [
                Icon(
                  Icons.search_off_rounded,
                  size: 28,
                  color: DocuTrackerTokens.textMutedOf(context),
                ),
                const SizedBox(height: 8),
                Text(
                  _hasSearched
                      ? 'No matching pending handoffs found.'
                      : 'No awaiting transfers match your filter.',
                  textAlign: TextAlign.center,
                  style: DocuTrackerTokens.subtitleStyle(context),
                ),
              ],
            ),
          )
        else
          for (var i = 0; i < displayed.length; i++) ...[
            if (i > 0) const SizedBox(height: 8),
            _handoffRowTile(
              displayed[i],
              accent: DocuTrackerTokens.brand,
              tappable: true,
            ),
          ],
        const SizedBox(height: 16),
        Divider(height: 1, color: DocuTrackerTokens.borderSubtleOf(context)),
        const SizedBox(height: 12),
        Align(
          alignment: Alignment.centerLeft,
          child: OutlinedButton(
            style: DocuTrackerTokens.sectionNavStyle(context),
            onPressed: _busy ? null : _stepBack,
            child: const Text('Cancel'),
          ),
        ),
      ],
    );

    if (widget.asDialog) return _popupPanel(child: searchBody);
    return DocuTrackerDetailSectionCard(
      icon: Icons.search_rounded,
      title: 'Search pending documents',
      subtitle:
          'Enter a tracking number or leave blank to list transfers assigned to you.',
      child: searchBody,
    );
  }

  Widget _buildProblemView() {
    final awaiting = _pending
        .where((row) => row['status'] == 'awaiting_receipt')
        .toList();
    final requiresDetails = _problem == 'other' || _problem == 'not_received';
    final problemBody = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _calloutNote(
          'Reporting a problem notifies a supervisor and keeps the receipt gate closed. It never marks the document received.',
          icon: Icons.shield_outlined,
        ),
        const SizedBox(height: 16),
        Text(
          '1. DOCUMENT TO REPORT',
          style: TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w800,
            letterSpacing: 0.6,
            color: DocuTrackerTokens.textMutedOf(context),
          ),
        ),
        const SizedBox(height: 8),
        if (_handoff != null)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              color: DocuTrackerTokens.insetOf(context),
              borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
              border: Border.all(
                color: DocuTrackerTokens.brand.withValues(alpha: 0.45),
              ),
            ),
            child: Row(
              children: [
                const Icon(
                  Icons.description_outlined,
                  size: 20,
                  color: DocuTrackerTokens.brand,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _handoff!['document_number']?.toString() ??
                            'Selected handoff',
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w800,
                          color: DocuTrackerTokens.textPrimaryOf(context),
                        ),
                      ),
                      if ((_handoff!['document_title']?.toString() ?? '')
                          .isNotEmpty)
                        Text(
                          _handoff!['document_title'].toString(),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: DocuTrackerTokens.subtitleStyle(context),
                        ),
                    ],
                  ),
                ),
                TextButton(
                  onPressed: _busy
                      ? null
                      : () => setState(() => _handoff = null),
                  child: const Text('Change'),
                ),
              ],
            ),
          )
        else
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: DocuTrackerTokens.insetOf(context),
              borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
              border: Border.all(
                color: DocuTrackerTokens.borderSubtleOf(context),
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _number,
                        textInputAction: TextInputAction.search,
                        onSubmitted: (_) {
                          if (!_busy) _lookupForProblem(_number.text);
                        },
                        decoration: _physicalInputDecoration(
                          context,
                          labelText: 'Tracking number',
                          hintText: 'DOC-2026-000128',
                          prefixIcon: Icons.tag_rounded,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton(
                      style:
                          DocuTrackerTokens.brandOutlinedStyle(
                            context: context,
                          ).copyWith(
                            minimumSize: const WidgetStatePropertyAll(
                              Size(0, 44),
                            ),
                          ),
                      onPressed: _busy
                          ? null
                          : () => _lookupForProblem(_number.text),
                      child: const Text('Select'),
                    ),
                  ],
                ),
                if (awaiting.isNotEmpty) ...[
                  const SizedBox(height: 10),
                  Text(
                    'Or pick from your pending transfers:',
                    style: DocuTrackerTokens.metaStyle(context),
                  ),
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 8,
                    runSpacing: 6,
                    children: [
                      for (final row in awaiting.take(5))
                        ActionChip(
                          avatar: const Icon(
                            Icons.description_outlined,
                            size: 16,
                            color: DocuTrackerTokens.brand,
                          ),
                          label: Text(
                            row['document_number']?.toString() ?? 'Document',
                            style: const TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          onPressed: _busy
                              ? null
                              : () => _lookupForProblem(
                                  row['document_number']?.toString() ?? '',
                                ),
                        ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        const SizedBox(height: 18),
        Text(
          '2. PROBLEM DETAILS',
          style: TextStyle(
            fontSize: 11,
            fontWeight: FontWeight.w800,
            letterSpacing: 0.6,
            color: DocuTrackerTokens.textMutedOf(context),
          ),
        ),
        const SizedBox(height: 8),
        DropdownButtonFormField<String>(
          initialValue: _problem,
          decoration: _physicalInputDecoration(
            context,
            labelText: 'Problem type',
            prefixIcon: Icons.warning_amber_rounded,
          ),
          items: [
            for (final entry in _problems.entries)
              DropdownMenuItem(value: entry.key, child: Text(entry.value)),
          ],
          onChanged: (value) => setState(() => _problem = value ?? _problem),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _problemDetails,
          maxLines: 3,
          decoration: _physicalInputDecoration(
            context,
            labelText: requiresDetails
                ? 'What you can see on the paper (required)'
                : 'What you can see on the paper',
            hintText:
                'Include visible tracking details, missing pages, or office mismatch',
          ),
        ),
        const SizedBox(height: 18),
        Divider(height: 1, color: DocuTrackerTokens.borderSubtleOf(context)),
        const SizedBox(height: 14),
        Wrap(
          spacing: 10,
          runSpacing: 10,
          alignment: WrapAlignment.end,
          children: [
            OutlinedButton(
              style: DocuTrackerTokens.sectionNavStyle(context),
              onPressed: _busy ? null : _stepBack,
              child: const Text('Cancel'),
            ),
            FilledButton.icon(
              style: DocuTrackerTokens.brandFilledStyle(context),
              onPressed: _busy ? null : _report,
              icon: _busy
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.send_rounded, size: 18),
              label: const Text('Send to supervisor'),
            ),
          ],
        ),
      ],
    );

    if (widget.asDialog) return _popupPanel(child: problemBody);
    return DocuTrackerDetailSectionCard(
      icon: Icons.report_problem_outlined,
      title: 'Report receiving problem',
      subtitle: _handoff != null
          ? 'Reporting issue for ${_handoff!['document_number'] ?? 'selected handoff'}'
          : 'Look up a pending handoff first, then describe the custody problem.',
      child: problemBody,
    );
  }

  Widget _buildHistoryView() {
    return DocuTrackerDetailSectionCard(
      icon: Icons.history_rounded,
      title: 'Custody history',
      subtitle: _handoff?['document_number']?.toString(),
      child: _events.isEmpty
          ? Text(
              'No custody events recorded yet.',
              style: DocuTrackerTokens.subtitleStyle(context),
            )
          : Column(
              children: [
                for (var i = 0; i < _events.length; i++) ...[
                  if (i > 0) const SizedBox(height: 8),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 12,
                    ),
                    decoration: BoxDecoration(
                      color: DocuTrackerTokens.insetOf(context),
                      borderRadius: BorderRadius.circular(
                        DocuTrackerTokens.radiusSm,
                      ),
                      border: Border.all(
                        color: DocuTrackerTokens.borderSubtleOf(context),
                      ),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.fiber_manual_record,
                          size: 10,
                          color: DocuTrackerTokens.brand,
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                _formatEnumLabel(_events[i]['event_type']),
                                style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w700,
                                  color: DocuTrackerTokens.textPrimaryOf(
                                    context,
                                  ),
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                _formatPhysicalTimestamp(
                                  _events[i]['created_at'],
                                ),
                                style: DocuTrackerTokens.metaStyle(context),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
    );
  }

  Widget _buildConfirmView() {
    final handoff = _handoff!;
    final docNo = handoff['document_number']?.toString() ?? '';
    final officialNo = handoff['official_document_number']?.toString();
    final docTitle = handoff['document_title']?.toString() ?? '';
    final sendingDept = handoff['sending_department_name']?.toString().trim();
    final destDept = handoff['destination_department_name']?.toString().trim();
    final pageCount = (handoff['physical_page_count'] as num?)?.toInt();
    final physicalCondition = handoff['physical_condition']?.toString();
    final physicalConditionNotes = handoff['physical_condition_notes']
        ?.toString();
    final supportingAttachments = handoff['supporting_attachments_summary']
        ?.toString();
    final hasReferenceAttachment = handoff['has_reference_attachment'] == true;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        DocuTrackerDetailSectionCard(
          icon: Icons.fact_check_outlined,
          title: 'Confirm physical receipt',
          subtitle: 'Verify the paper original matches the summary below.',
          trailing: DocuTrackerDetailTag(
            label: _formatEnumLabel(handoff['status']),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              DocuTrackerPhysicalVerificationSummary(
                trackingNumber: docNo,
                title: docTitle,
                officialDocumentNumber: officialNo,
                pageCount: pageCount,
                physicalCondition: physicalCondition,
                physicalConditionNotes: physicalConditionNotes,
                supportingAttachmentsSummary: supportingAttachments,
                hasReferenceAttachment: hasReferenceAttachment,
                extraItems: [
                  (
                    label: 'Digital status',
                    value: _formatEnumLabel(handoff['digital_status']),
                  ),
                  (
                    label: 'Dispatched',
                    value: _formatPhysicalTimestamp(handoff['dispatched_at']),
                  ),
                  if (sendingDept != null && sendingDept.isNotEmpty)
                    (label: 'From office', value: sendingDept),
                  if (destDept != null && destDept.isNotEmpty)
                    (label: 'Destination', value: destDept),
                ],
              ),
              const SizedBox(height: 16),
              PhysicalReceiptDecision(
                handoff: handoff,
                inHand: _inHand,
                identityVerified: _identityVerified,
                approvalAcknowledged: _approvalAcknowledged,
                busy: _busy,
                onInHand: (value) => setState(() => _inHand = value),
                onIdentityVerified: (value) =>
                    setState(() => _identityVerified = value),
                onApprovalAcknowledged: (value) =>
                    setState(() => _approvalAcknowledged = value),
                onReceiptOnly: () => _confirm(alsoApprove: false),
                onReceiptAndApprove: () => _confirm(alsoApprove: true),
              ),
              const SizedBox(height: 14),
              Divider(
                height: 1,
                color: DocuTrackerTokens.borderSubtleOf(context),
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 10,
                runSpacing: 8,
                children: [
                  OutlinedButton.icon(
                    style: DocuTrackerTokens.sectionNavStyle(context),
                    onPressed: () =>
                        _history(handoff['document_id'].toString()),
                    icon: const Icon(Icons.history_rounded, size: 17),
                    label: const Text('Custody history'),
                  ),
                  OutlinedButton.icon(
                    style: DocuTrackerTokens.sectionNavStyle(context),
                    onPressed: () => setState(() => _mode = 'problem'),
                    icon: const Icon(Icons.report_problem_outlined, size: 17),
                    label: const Text('Report receiving problem'),
                  ),
                ],
              ),
            ],
          ),
        ),
        if (handoff['qr_token'] != null) ...[
          const SizedBox(height: 16),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: DocuTrackerTokens.cardDecoration(context: context),
            alignment: Alignment.center,
            child: QrImageView(data: handoff['qr_token'].toString(), size: 160),
          ),
        ],
      ],
    );
  }

  Widget _buildContentColumn() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_mode != 'home' && !widget.asDialog) _subviewBackBar(),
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
        if (_mode == 'home') _buildHomeView(),
        if (_mode == 'scan') _buildScanView(),
        if (_mode == 'manual') _buildManualView(),
        if (_mode == 'search') _buildSearchView(),
        if (_mode == 'confirm' && _handoff != null) _buildConfirmView(),
        if (_mode == 'problem') _buildProblemView(),
        if (_mode == 'history') _buildHistoryView(),
      ],
    );
  }

  Widget _buildDialogHeader(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.surfaceOf(context),
        border: Border(
          bottom: BorderSide(color: DocuTrackerTokens.borderSubtleOf(context)),
        ),
      ),
      child: Row(
        children: [
          if (_mode != 'home') ...[
            IconButton(
              tooltip: _backLabel(),
              onPressed: _stepBack,
              icon: const Icon(Icons.arrow_back_rounded),
              visualDensity: VisualDensity.compact,
            ),
            const SizedBox(width: 4),
          ] else ...[
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: DocuTrackerTokens.brandSoftOf(context),
                borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
              ),
              child: const Icon(
                Icons.qr_code_scanner_rounded,
                size: 19,
                color: DocuTrackerTokens.brand,
              ),
            ),
            const SizedBox(width: 12),
          ],
          Expanded(
            child: Text(
              _modeTitle(),
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
                color: DocuTrackerTokens.textPrimaryOf(context),
              ),
            ),
          ),
          if (_mode == 'home')
            IconButton(
              tooltip: 'Refresh pending transfers',
              onPressed: _loadingPending ? null : _loadPending,
              icon: const Icon(Icons.refresh_rounded, size: 20),
              visualDensity: VisualDensity.compact,
            ),
          IconButton(
            key: const Key('physical-dialog-close'),
            tooltip: 'Close',
            onPressed: _closeDialog,
            icon: const Icon(Icons.close_rounded, size: 20),
            visualDensity: VisualDensity.compact,
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final narrow = MediaQuery.sizeOf(context).width < 600;
    if (widget.asDialog) {
      return PopScope(
        canPop: _mode == 'home',
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && _mode != 'home') {
            _stepBack();
          }
        },
        child: Material(
          color: DocuTrackerTokens.canvasOf(context),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _buildDialogHeader(context),
              Flexible(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(18),
                  child: _buildContentColumn(),
                ),
              ),
            ],
          ),
        ),
      );
    }
    return PopScope(
      canPop: _mode == 'home',
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && _mode != 'home') {
          _stepBack();
        }
      },
      child: Scaffold(
        backgroundColor: DocuTrackerTokens.canvasOf(context),
        appBar: AppBar(
          backgroundColor: DocuTrackerTokens.surfaceOf(context),
          foregroundColor: DocuTrackerTokens.textPrimaryOf(context),
          elevation: 0,
          scrolledUnderElevation: 0,
          leading: IconButton(
            tooltip: _mode == 'home' ? 'Back' : _backLabel(),
            icon: const Icon(Icons.arrow_back_rounded),
            onPressed: _stepBack,
          ),
          title: Text(
            _modeTitle(),
            style: TextStyle(
              fontSize: 17,
              fontWeight: FontWeight.w800,
              color: DocuTrackerTokens.textPrimaryOf(context),
            ),
          ),
          actions: [
            if (_mode == 'home')
              IconButton(
                tooltip: 'Refresh pending transfers',
                onPressed: _loadingPending ? null : _loadPending,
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
              constraints: const BoxConstraints(maxWidth: 880),
              child: _buildContentColumn(),
            ),
          ),
        ),
      ),
    );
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
    final fg = DocuTrackerTokens.errorBannerForeground(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: DocuTrackerTokens.errorBannerDecoration(context),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              Icons.error_outline_rounded,
              size: 20,
              color: DocuTrackerTokens.errorBannerIcon(context),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    notice.title,
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w800,
                      color: fg,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    notice.message,
                    style: TextStyle(fontSize: 13, height: 1.35, color: fg),
                  ),
                  if (notice.lookupUnavailable) ...[
                    const SizedBox(height: 10),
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
            ),
          ],
        ),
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
    this.identityVerified = false,
    required this.approvalAcknowledged,
    required this.busy,
    required this.onInHand,
    this.onIdentityVerified,
    required this.onApprovalAcknowledged,
    required this.onReceiptOnly,
    required this.onReceiptAndApprove,
  });

  final Map<String, dynamic> handoff;
  final bool inHand;
  final bool identityVerified;
  final bool approvalAcknowledged;
  final bool busy;
  final ValueChanged<bool> onInHand;
  final ValueChanged<bool>? onIdentityVerified;
  final ValueChanged<bool> onApprovalAcknowledged;
  final VoidCallback onReceiptOnly;
  final VoidCallback onReceiptAndApprove;

  Widget _guidanceBanner(BuildContext context, String text) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: DocuTrackerTokens.highlightPeachOf(context),
          borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
          border: Border.all(
            color: DocuTrackerTokens.highlightPeachBorderOf(context),
          ),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Icon(
              Icons.info_outline_rounded,
              size: 18,
              color: DocuTrackerTokens.brand,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                text,
                style: DocuTrackerTokens.subtitleStyle(context),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _ackBox(
    BuildContext context, {
    required Key checkboxKey,
    required bool value,
    required ValueChanged<bool?>? onChanged,
    required String label,
  }) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Material(
        color: DocuTrackerTokens.insetOf(context),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
          side: BorderSide(
            color: value
                ? DocuTrackerTokens.brand.withValues(alpha: 0.55)
                : DocuTrackerTokens.borderSubtleOf(context),
          ),
        ),
        clipBehavior: Clip.antiAlias,
        child: CheckboxListTile(
          key: checkboxKey,
          value: value,
          onChanged: onChanged,
          controlAffinity: ListTileControlAffinity.leading,
          activeColor: DocuTrackerTokens.brand,
          dense: true,
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 8,
            vertical: 2,
          ),
          title: Text(
            label,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              color: DocuTrackerTokens.textPrimaryOf(context),
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final combined = physicalReceiptCanCombine(handoff);
    final isExternal =
        handoff['registration_mode']?.toString().toLowerCase() == 'external';
    final identityReady = !isExternal || identityVerified;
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
          _guidanceBanner(
            context,
            'Receiving the original does not forward this document. The authorized reviewer chooses the next workflow action after receipt.',
          ),
        if (finalStep && !combined && signatureMissing)
          _guidanceBanner(
            context,
            'A required signature is still missing. Confirm receipt to see which signing actions are available.',
          ),
        if (finalStep && !combined && !signatureMissing)
          _guidanceBanner(
            context,
            'You can confirm receipt. Approval stays with an authorized reviewer.',
          ),
        if (combined && handoff['release_follows_approval'] == true)
          _guidanceBanner(
            context,
            'Approval records the workflow decision. Release stays a separate step.',
          ),
        _ackBox(
          context,
          checkboxKey: const Key('physical-possession-ack'),
          value: inHand,
          onChanged: busy ? null : (value) => onInHand(value == true),
          label: 'The original physical document is in my possession',
        ),
        if (isExternal)
          _ackBox(
            context,
            checkboxKey: const Key('physical-identity-verified-ack'),
            value: identityVerified,
            onChanged: busy || onIdentityVerified == null
                ? null
                : (value) => onIdentityVerified!(value == true),
            label:
                'I verified that the package reference, page count, and condition match the paper in hand',
          ),
        if (combined)
          _ackBox(
            context,
            checkboxKey: const Key('physical-approval-ack'),
            value: approvalAcknowledged,
            onChanged: busy
                ? null
                : (value) => onApprovalAcknowledged(value == true),
            label: 'I understand this also approves the final workflow step',
          ),
        const SizedBox(height: 6),
        Wrap(
          spacing: 10,
          runSpacing: 10,
          children: [
            if (combined)
              FilledButton.icon(
                key: const Key('physical-confirm-and-approve'),
                style: DocuTrackerTokens.brandFilledStyle(context),
                onPressed:
                    busy || !inHand || !identityReady || !approvalAcknowledged
                    ? null
                    : onReceiptAndApprove,
                icon: const Icon(Icons.check_circle_outline_rounded, size: 18),
                label: const Text('Confirm Receipt & Approve'),
              ),
            OutlinedButton.icon(
              key: const Key('physical-confirm-receipt-only'),
              style: combined
                  ? DocuTrackerTokens.brandOutlinedStyle(context: context)
                  : DocuTrackerTokens.brandFilledStyle(context),
              onPressed: busy || !inHand || !identityReady
                  ? null
                  : onReceiptOnly,
              icon: const Icon(Icons.inventory_2_outlined, size: 18),
              label: Text(receiptLabel),
            ),
          ],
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
      style: DocuTrackerTokens.brandFilledStyle(context),
      onPressed: busy || !inHand ? null : onPressed,
      child: const Text('Confirm receipt'),
    );
  }
}
