import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_enrollment.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_responsive_body.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Authorized officer queue for independently verifying, rejecting, or revoking
/// employee personal signature enrollments.
class DocuTrackerSignatureVerificationScreen extends StatefulWidget {
  const DocuTrackerSignatureVerificationScreen({
    super.key,
    this.embedded = false,
    this.loadQueue,
    this.onVerify,
    this.onReject,
  });

  final bool embedded;
  final Future<List<DocuTrackerSignatureEnrollmentRecord>> Function(
    String status,
  )?
  loadQueue;
  final Future<void> Function({
    required String enrollmentId,
    required String verificationMethod,
    String? verificationRemarks,
  })?
  onVerify;
  final Future<void> Function({
    required String enrollmentId,
    required String rejectionReason,
  })?
  onReject;

  @override
  State<DocuTrackerSignatureVerificationScreen> createState() =>
      _DocuTrackerSignatureVerificationScreenState();
}

class _DocuTrackerSignatureVerificationScreenState
    extends State<DocuTrackerSignatureVerificationScreen> {
  String _filter = 'pending_verification';
  List<DocuTrackerSignatureEnrollmentRecord> _items = const [];
  bool _loading = true;
  bool _accessDenied = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _accessDenied = false;
      _error = null;
    });
    try {
      final loader =
          widget.loadQueue ??
          (status) => DocuTrackerRepository.instance
              .listSignatureVerificationQueue(status: status);
      final list = await loader(_filter);
      if (!mounted) return;
      setState(() {
        _items = list;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      final isForbidden =
          (e is DocuTrackerRequestException && e.isForbidden) ||
          e.toString().toLowerCase().contains('not authorized to verify');
      setState(() {
        _accessDenied = isForbidden;
        _error = isForbidden
            ? null
            : e.toString().replaceFirst('Exception: ', '');
        _loading = false;
      });
    }
  }

  Future<void> _openReviewDialog(
    DocuTrackerSignatureEnrollmentRecord item,
  ) async {
    final changed = await showDialog<bool>(
      context: context,
      builder: (ctx) => _VerificationReviewDialog(
        item: item,
        onVerify: widget.onVerify,
        onReject: widget.onReject,
      ),
    );
    if (changed == true && mounted) {
      await _load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final isPhone = MediaQuery.sizeOf(context).width < 600;
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final textSecondary = DocuTrackerTokens.textSecondaryOf(context);
    final border = DocuTrackerTokens.borderSubtleOf(context);

    return Scaffold(
      backgroundColor: DocuTrackerTokens.canvasOf(context),
      appBar: widget.embedded
          ? null
          : AppBar(
              title: const Text('Signature verification'),
              backgroundColor: DocuTrackerTokens.surfaceOf(context),
              foregroundColor: textPrimary,
              surfaceTintColor: Colors.transparent,
            ),
      body: DocuTrackerResponsiveBody(
        maxWidth: double.infinity,
        padding: EdgeInsets.fromLTRB(
          isPhone ? 12 : 28,
          isPhone ? 12 : 16,
          isPhone ? 12 : 28,
          16,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Wrap(
              spacing: 12,
              runSpacing: 8,
              alignment: WrapAlignment.spaceBetween,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Personal signature verification',
                      style: TextStyle(
                        fontSize: 19,
                        fontWeight: FontWeight.w800,
                        color: textPrimary,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'Independently verify employee signature specimens before activation.',
                      style: TextStyle(fontSize: 12.5, color: textSecondary),
                    ),
                  ],
                ),
                Wrap(
                  spacing: 8,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    SegmentedButton<String>(
                      segments: const [
                        ButtonSegment(
                          value: 'pending_verification',
                          label: Text('Pending'),
                        ),
                        ButtonSegment(value: 'all', label: Text('All')),
                      ],
                      selected: {_filter},
                      onSelectionChanged: (s) {
                        setState(() => _filter = s.first);
                        _load();
                      },
                    ),
                    IconButton(
                      tooltip: 'Refresh',
                      onPressed: _loading ? null : _load,
                      icon: const Icon(Icons.refresh_rounded),
                    ),
                  ],
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (_error != null) ...[
              DocuTrackerErrorBanner(
                message: _error!,
                onDismiss: () => setState(() => _error = null),
              ),
              const SizedBox(height: 12),
            ],
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _accessDenied
                  ? Center(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 480),
                        child: Container(
                          padding: const EdgeInsets.all(20),
                          decoration: BoxDecoration(
                            color: DocuTrackerTokens.surfaceOf(context),
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(color: border),
                          ),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Icon(
                                    Icons.verified_user_outlined,
                                    size: 20,
                                    color: DocuTrackerTokens.brand,
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      'Signature verification access required',
                                      style: TextStyle(
                                        fontSize: 15,
                                        fontWeight: FontWeight.w700,
                                        color: textPrimary,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 8),
                              Text(
                                'Your account does not currently have the "Verify personal signatures" permission. For security, the Administrator role does not include this permission by default.',
                                style: TextStyle(
                                  fontSize: 13,
                                  height: 1.4,
                                  color: textSecondary,
                                ),
                              ),
                              const SizedBox(height: 8),
                              Text(
                                'To review signature enrollments, grant "Verify personal signatures" to an authorized officer under System access → Individual staff, then refresh.',
                                style: TextStyle(
                                  fontSize: 12.5,
                                  height: 1.4,
                                  color: textSecondary,
                                ),
                              ),
                              const SizedBox(height: 14),
                              OutlinedButton.icon(
                                onPressed: _load,
                                icon: const Icon(
                                  Icons.refresh_rounded,
                                  size: 16,
                                ),
                                label: const Text('Check again'),
                              ),
                            ],
                          ),
                        ),
                      ),
                    )
                  : _items.isEmpty
                  ? Center(
                      child: Text(
                        _filter == 'pending_verification'
                            ? 'No signature enrollments awaiting verification.'
                            : 'No signature enrollment records found.',
                        style: TextStyle(fontSize: 13.5, color: textSecondary),
                      ),
                    )
                  : ListView.separated(
                      itemCount: _items.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 8),
                      itemBuilder: (context, index) {
                        final item = _items[index];
                        return Material(
                          color: DocuTrackerTokens.surfaceOf(context),
                          borderRadius: BorderRadius.circular(10),
                          child: InkWell(
                            borderRadius: BorderRadius.circular(10),
                            onTap: () => _openReviewDialog(item),
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 12,
                              ),
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(10),
                                border: Border.all(color: border),
                              ),
                              child: Row(
                                children: [
                                  Icon(
                                    Icons.draw_outlined,
                                    size: 19,
                                    color: DocuTrackerTokens.brand,
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          item.employeeName ?? 'Employee',
                                          style: TextStyle(
                                            fontSize: 14,
                                            fontWeight: FontWeight.w700,
                                            color: textPrimary,
                                          ),
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          [
                                            if (item.employeeDepartment != null)
                                              item.employeeDepartment!,
                                            'v${item.versionNo}${item.isReplacement ? ' · Replacement' : ''}',
                                            item.status.replaceAll('_', ' '),
                                          ].join(' · '),
                                          style: TextStyle(
                                            fontSize: 12,
                                            color: textSecondary,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  const Icon(
                                    Icons.chevron_right_rounded,
                                    size: 18,
                                  ),
                                ],
                              ),
                            ),
                          ),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

class _VerificationReviewDialog extends StatefulWidget {
  const _VerificationReviewDialog({
    required this.item,
    this.onVerify,
    this.onReject,
  });

  final DocuTrackerSignatureEnrollmentRecord item;
  final Future<void> Function({
    required String enrollmentId,
    required String verificationMethod,
    String? verificationRemarks,
  })?
  onVerify;
  final Future<void> Function({
    required String enrollmentId,
    required String rejectionReason,
  })?
  onReject;

  @override
  State<_VerificationReviewDialog> createState() =>
      _VerificationReviewDialogState();
}

class _VerificationReviewDialogState extends State<_VerificationReviewDialog> {
  String _method = DocuTrackerVerificationMethod.all.first.value;
  final _remarksCtrl = TextEditingController();
  final _rejectCtrl = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _remarksCtrl.dispose();
    _rejectCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final bytes = item.imageBytes;
    return Dialog(
      backgroundColor: DocuTrackerTokens.surfaceOf(context),
      surfaceTintColor: Colors.transparent,
      insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
        side: BorderSide(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxWidth: 500,
          maxHeight: MediaQuery.sizeOf(context).height * 0.9,
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      item.employeeName ?? 'Employee signature',
                      style: TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w700,
                        color: DocuTrackerTokens.textPrimaryOf(context),
                      ),
                    ),
                  ),
                  IconButton(
                    onPressed: _busy ? null : () => Navigator.of(context).pop(false),
                    icon: const Icon(Icons.close_rounded, size: 20),
                  ),
                ],
              ),
              Text(
                [
                  if (item.employeePosition != null) item.employeePosition!,
                  if (item.employeeDepartment != null) item.employeeDepartment!,
                  'v${item.versionNo}${item.isReplacement ? ' (Replacement)' : ''}',
                ].join(' · '),
                style: TextStyle(
                  fontSize: 12.5,
                  color: DocuTrackerTokens.textSecondaryOf(context),
                ),
              ),
              if (item.requestReason != null && item.requestReason!.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(
                  'Reason: ${item.requestReason}',
                  style: TextStyle(
                    fontSize: 12.5,
                    color: DocuTrackerTokens.textPrimaryOf(context),
                  ),
                ),
              ],
              const SizedBox(height: 12),
              Container(
                height: 120,
                alignment: Alignment.center,
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: DocuTrackerTokens.borderSubtleOf(context),
                  ),
                ),
                child: bytes != null
                    ? Image.memory(bytes, fit: BoxFit.contain)
                    : const Text('Specimen preview unavailable'),
              ),
              const SizedBox(height: 14),
              if (!item.canVerifyThis)
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: const Color(0xFFB45309).withValues(alpha: 0.10),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: const Text(
                    'Independent verification is required. Another authorized officer must verify your own signature.',
                    style: TextStyle(fontSize: 12.5, color: Color(0xFFB45309)),
                  ),
                )
              else if (item.status == 'pending_verification') ...[
                DropdownButtonFormField<String>(
                  initialValue: _method,
                  isExpanded: true,
                  decoration: const InputDecoration(
                    labelText: 'Verification method *',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                  items: [
                    for (final m in DocuTrackerVerificationMethod.all)
                      DropdownMenuItem(
                        value: m.value,
                        child: Text(
                          m.label,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 13),
                        ),
                      ),
                  ],
                  onChanged: _busy
                      ? null
                      : (v) {
                          if (v != null) setState(() => _method = v);
                        },
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _remarksCtrl,
                  enabled: !_busy,
                  decoration: const InputDecoration(
                    labelText: 'Verification remarks (optional)',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _rejectCtrl,
                  enabled: !_busy,
                  decoration: const InputDecoration(
                    labelText: 'Rejection reason (required only if rejecting)',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                ),
                if (_error != null) ...[
                  const SizedBox(height: 8),
                  Text(
                    _error!,
                    style: const TextStyle(
                      fontSize: 12.5,
                      color: Color(0xFFB91C1C),
                    ),
                  ),
                ],
                const SizedBox(height: 14),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  alignment: WrapAlignment.end,
                  children: [
                    OutlinedButton(
                      onPressed: _busy ? null : _handleReject,
                      child: const Text('Reject'),
                    ),
                    FilledButton(
                      key: const ValueKey('sig-verify-approve-btn'),
                      onPressed: _busy ? null : _handleVerify,
                      child: Text(_busy ? 'Saving…' : 'Verify & activate'),
                    ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _handleReject() async {
    final reason = _rejectCtrl.text.trim();
    if (reason.length < 3) {
      setState(() => _error = 'Enter a rejection reason (at least 3 characters).');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final fn =
          widget.onReject ??
          ({required String enrollmentId, required String rejectionReason}) =>
              DocuTrackerRepository.instance.rejectSignatureEnrollment(
                enrollmentId: enrollmentId,
                rejectionReason: rejectionReason,
              );
      await fn(enrollmentId: widget.item.id, rejectionReason: reason);
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  Future<void> _handleVerify() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final fn =
          widget.onVerify ??
          ({
            required String enrollmentId,
            required String verificationMethod,
            String? verificationRemarks,
          }) => DocuTrackerRepository.instance.verifySignatureEnrollment(
            enrollmentId: enrollmentId,
            verificationMethod: verificationMethod,
            verificationRemarks: verificationRemarks,
          );
      await fn(
        enrollmentId: widget.item.id,
        verificationMethod: _method,
        verificationRemarks: _remarksCtrl.text.trim().isEmpty
            ? null
            : _remarksCtrl.text.trim(),
      );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }
}
