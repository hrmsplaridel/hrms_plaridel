import 'dart:math';

import 'package:dio/dio.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/workflow_step.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

const String docuTrackerPhysicalSignAckText =
    'I confirm that I personally signed the original physical document.';

class DocuTrackerPickedEvidenceFile {
  const DocuTrackerPickedEvidenceFile({
    required this.name,
    required this.bytes,
  });

  final String name;
  final List<int> bytes;
}

class DocuTrackerPhysicalSignSubmission {
  const DocuTrackerPhysicalSignSubmission({
    required this.acknowledgedPersonalSignature,
    required this.workflowAction,
    required this.idempotencyKey,
    this.remarks,
    this.evidenceBytes,
    this.evidenceFileName,
  });

  final bool acknowledgedPersonalSignature;
  final String workflowAction;
  final String idempotencyKey;
  final String? remarks;
  final List<int>? evidenceBytes;
  final String? evidenceFileName;
}

class DocuTrackerPhysicalSignResult {
  const DocuTrackerPhysicalSignResult.success({
    required this.workflowAction,
    required this.transitioned,
    this.payload = const {},
  }) : error = null,
       workflowChanged = false;

  const DocuTrackerPhysicalSignResult.failure(
    this.error, {
    this.workflowChanged = false,
  }) : workflowAction = 'standalone',
       transitioned = false,
       payload = const {};

  final String workflowAction;
  final bool transitioned;
  final Map<String, dynamic> payload;
  final String? error;
  final bool workflowChanged;

  bool get isSuccess => error == null;
}

typedef DocuTrackerPhysicalSignSubmitter =
    Future<DocuTrackerPhysicalSignResult> Function(
      DocuTrackerPhysicalSignSubmission submission,
    );

typedef DocuTrackerEvidenceFilePicker =
    Future<DocuTrackerPickedEvidenceFile?> Function();

/// Opens the compact physical signing confirmation dialog on desktop/tablet
/// (max 500px) or a responsive bottom sheet on mobile (< 600px).
Future<DocuTrackerPhysicalSignResult?> showDocuTrackerPhysicalSignDialog({
  required BuildContext context,
  required DocuTrackerDocument document,
  required DocuTrackerDocumentSignatureStatus signatureStatus,
  String? preferredAction,
  String? onlyAction,
  String? expectedWorkflowState,
  DocuTrackerPhysicalSignSubmitter? onSubmit,
  DocuTrackerEvidenceFilePicker? filePicker,
}) {
  final submitter =
      onSubmit ??
      (submission) async {
        final docId = document.id ?? '';
        if (docId.isEmpty) {
          return const DocuTrackerPhysicalSignResult.failure(
            'Document identifier is missing.',
          );
        }
        try {
          final data = await DocuTrackerRepository.instance
              .recordPhysicalSignature(
                documentId: docId,
                acknowledgedPersonalSignature:
                    submission.acknowledgedPersonalSignature,
                workflowAction: submission.workflowAction,
                remarks: submission.remarks,
                idempotencyKey: submission.idempotencyKey,
                evidenceBytes: submission.evidenceBytes,
                evidenceFileName: submission.evidenceFileName,
                expectedWorkflowState: expectedWorkflowState,
              );
          return DocuTrackerPhysicalSignResult.success(
            workflowAction:
                data['workflow_action']?.toString() ??
                submission.workflowAction,
            transitioned: data['transitioned'] == true,
            payload: data,
          );
        } on DioException catch (err) {
          final changed =
              expectedWorkflowState != null &&
              const [403, 404, 409].contains(err.response?.statusCode);
          return DocuTrackerPhysicalSignResult.failure(
            changed
                ? 'The workflow changed. Review the available actions again.'
                : (err.response?.data is Map
                          ? (err.response!.data as Map)['error']?.toString()
                          : null) ??
                      'Could not record your physical signature.',
            workflowChanged: changed,
          );
        } catch (err) {
          return DocuTrackerPhysicalSignResult.failure(
            err.toString().replaceFirst('Exception: ', ''),
          );
        }
      };

  final size = MediaQuery.sizeOf(context);
  final isMobile = size.width < 600;

  Widget buildContent(BuildContext ctx) => DocuTrackerPhysicalSignForm(
    document: document,
    signatureStatus: signatureStatus,
    preferredAction: preferredAction,
    onlyAction: onlyAction,
    onSubmit: submitter,
    filePicker: filePicker,
    onClose: () => Navigator.of(ctx).pop(),
    onSuccess: (res) => Navigator.of(ctx).pop(res),
  );

  if (isMobile) {
    return showModalBottomSheet<DocuTrackerPhysicalSignResult>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      clipBehavior: Clip.antiAlias,
      backgroundColor: DocuTrackerTokens.surfaceOf(context),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (ctx) {
        final viewInsets = MediaQuery.viewInsetsOf(ctx).bottom;
        final maxHeight = MediaQuery.sizeOf(ctx).height * 0.90;
        return Padding(
          padding: EdgeInsets.only(bottom: viewInsets),
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: maxHeight),
            child: buildContent(ctx),
          ),
        );
      },
    );
  }

  return showDialog<DocuTrackerPhysicalSignResult>(
    context: context,
    barrierDismissible: true,
    builder: (ctx) {
      final vp = MediaQuery.sizeOf(ctx);
      return Dialog(
        backgroundColor: DocuTrackerTokens.surfaceOf(ctx),
        surfaceTintColor: Colors.transparent,
        clipBehavior: Clip.antiAlias,
        insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 20),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
          side: BorderSide(color: DocuTrackerTokens.borderSubtleOf(ctx)),
        ),
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: 500,
            maxHeight: vp.height * 0.88,
          ),
          child: buildContent(ctx),
        ),
      );
    },
  );
}

class DocuTrackerPhysicalSignForm extends StatefulWidget {
  const DocuTrackerPhysicalSignForm({
    super.key,
    required this.document,
    required this.signatureStatus,
    required this.onSubmit,
    required this.onClose,
    required this.onSuccess,
    this.preferredAction,
    this.onlyAction,
    this.filePicker,
  });

  final DocuTrackerDocument document;
  final DocuTrackerDocumentSignatureStatus signatureStatus;
  final String? preferredAction;
  final String? onlyAction;
  final DocuTrackerPhysicalSignSubmitter onSubmit;
  final DocuTrackerEvidenceFilePicker? filePicker;
  final VoidCallback onClose;
  final ValueChanged<DocuTrackerPhysicalSignResult> onSuccess;

  @override
  State<DocuTrackerPhysicalSignForm> createState() =>
      _DocuTrackerPhysicalSignFormState();
}

class _DocuTrackerPhysicalSignFormState
    extends State<DocuTrackerPhysicalSignForm> {
  final _remarksController = TextEditingController();
  bool _acknowledged = false;
  bool _submitting = false;
  bool _pickingFile = false;
  String? _activeAction;
  String? _error;
  DocuTrackerPickedEvidenceFile? _evidenceFile;
  late String _idempotencyKey;

  @override
  void initState() {
    super.initState();
    _idempotencyKey = _generateIdempotencyKey();
  }

  @override
  void dispose() {
    _remarksController.dispose();
    super.dispose();
  }

  String _generateIdempotencyKey() {
    final rng = Random.secure();
    final bytes = List<int>.generate(16, (_) => rng.nextInt(256));
    return 'psig-${bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join()}';
  }

  DocuTrackerSignatureEvidencePolicy get _evidencePolicy =>
      widget.signatureStatus.signatureEvidencePolicy;

  bool get _showEvidenceControl =>
      _evidencePolicy == DocuTrackerSignatureEvidencePolicy.optional ||
      _evidencePolicy == DocuTrackerSignatureEvidencePolicy.required;

  bool get _evidenceRequired =>
      _evidencePolicy == DocuTrackerSignatureEvidencePolicy.required;

  bool get _hasEvidence =>
      _evidenceFile != null && _evidenceFile!.bytes.isNotEmpty;

  bool get _canSubmitNow =>
      !_submitting && _acknowledged && (!_evidenceRequired || _hasEvidence);

  Future<void> _pickEvidence() async {
    if (_submitting || _pickingFile) return;
    setState(() {
      _pickingFile = true;
      _error = null;
    });
    try {
      DocuTrackerPickedEvidenceFile? picked;
      if (widget.filePicker != null) {
        picked = await widget.filePicker!();
      } else {
        final result = await FilePicker.platform.pickFiles(
          type: FileType.custom,
          allowedExtensions: const ['pdf', 'jpg', 'jpeg', 'png'],
          withData: true,
        );
        final file = result?.files.single;
        if (file != null && file.bytes != null) {
          picked = DocuTrackerPickedEvidenceFile(
            name: file.name,
            bytes: file.bytes!,
          );
        }
      }
      if (!mounted) return;
      if (picked != null) {
        if (picked.bytes.length > 10 * 1024 * 1024) {
          setState(() {
            _error = 'Evidence file must be 10 MB or smaller.';
          });
        } else {
          setState(() {
            _evidenceFile = picked;
            _idempotencyKey = _generateIdempotencyKey();
          });
        }
      }
    } catch (err) {
      if (!mounted) return;
      setState(() => _error = 'Could not read selected file: $err');
    } finally {
      if (mounted) setState(() => _pickingFile = false);
    }
  }

  Future<void> _handleSubmit(String workflowAction) async {
    if (!_canSubmitNow) return;
    setState(() {
      _submitting = true;
      _activeAction = workflowAction;
      _error = null;
    });
    try {
      final result = await widget.onSubmit(
        DocuTrackerPhysicalSignSubmission(
          acknowledgedPersonalSignature: _acknowledged,
          workflowAction: workflowAction,
          idempotencyKey: _idempotencyKey,
          remarks: _remarksController.text.trim().isEmpty
              ? null
              : _remarksController.text.trim(),
          evidenceBytes: _evidenceFile?.bytes,
          evidenceFileName: _evidenceFile?.name,
        ),
      );
      if (!mounted) return;
      if (result.isSuccess || result.workflowChanged) {
        setState(() {
          _submitting = false;
          _activeAction = null;
        });
        widget.onSuccess(result);
      } else {
        setState(() {
          _error =
              result.error ??
              'Could not record your physical signature. Please try again.';
          _submitting = false;
          _activeAction = null;
        });
      }
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = err.toString().replaceFirst('Exception: ', '');
        _submitting = false;
        _activeAction = null;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final primary = DocuTrackerTokens.textPrimaryOf(context);
    final secondary = DocuTrackerTokens.textSecondaryOf(context);
    final muted = DocuTrackerTokens.textMutedOf(context);
    final border = DocuTrackerTokens.borderSubtleOf(context);
    final narrow = MediaQuery.sizeOf(context).width < 600;
    final pad = narrow ? 16.0 : 22.0;

    final status = widget.signatureStatus;
    final doc = widget.document;
    final officialRef = (doc.officialDocumentNumber ?? '').trim();
    final trackingNo = (doc.documentNumber ?? '').trim();
    final stepLabel = (status.currentStepLabel ?? '').trim();

    final selected = widget.onlyAction;
    final showApprove =
        status.canSignAndApprove && (selected == null || selected == 'approve');
    final showForward =
        status.canSignAndForward && (selected == null || selected == 'forward');
    final showStandalone =
        status.canRecordStandalone &&
        (selected == null || selected == 'standalone');

    final footer = Container(
      color: DocuTrackerTokens.insetOf(context).withValues(alpha: 0.45),
      padding: EdgeInsets.fromLTRB(pad, 12, pad, narrow ? 16 : 14),
      child: Wrap(
        alignment: WrapAlignment.end,
        spacing: 8,
        runSpacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          TextButton(
            onPressed: _submitting ? null : widget.onClose,
            style: TextButton.styleFrom(
              foregroundColor: secondary,
              minimumSize: Size(0, narrow ? 44 : 40),
            ),
            child: const Text('Cancel'),
          ),
          if (showStandalone)
            OutlinedButton(
              key: const Key('physical-sign-record-only'),
              onPressed: _canSubmitNow
                  ? () => _handleSubmit('standalone')
                  : null,
              style: OutlinedButton.styleFrom(
                foregroundColor: primary,
                side: BorderSide(
                  color: DocuTrackerTokens.borderStrongOf(context),
                ),
                minimumSize: Size(0, narrow ? 44 : 40),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              child: _submitting && _activeAction == 'standalone'
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Text(
                      'Record Physical Signature',
                      style: TextStyle(fontWeight: FontWeight.w600),
                    ),
            ),
          if (showForward &&
              (widget.preferredAction == 'forward' || !showApprove))
            FilledButton(
              key: const Key('physical-sign-and-forward'),
              onPressed: _canSubmitNow ? () => _handleSubmit('forward') : null,
              style: FilledButton.styleFrom(
                backgroundColor: DocuTrackerTokens.brand,
                foregroundColor: Colors.white,
                minimumSize: Size(0, narrow ? 44 : 40),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              child: _submitting && _activeAction == 'forward'
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Text(
                      'Sign & Forward',
                      style: TextStyle(fontWeight: FontWeight.w700),
                    ),
            ),
          if (showApprove)
            FilledButton(
              key: const Key('physical-sign-and-approve'),
              onPressed: _canSubmitNow ? () => _handleSubmit('approve') : null,
              style: FilledButton.styleFrom(
                backgroundColor: DocuTrackerTokens.brand,
                foregroundColor: Colors.white,
                minimumSize: Size(0, narrow ? 44 : 40),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                ),
              ),
              child: _submitting && _activeAction == 'approve'
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Text(
                      'Sign & Approve',
                      style: TextStyle(fontWeight: FontWeight.w700),
                    ),
            ),
        ],
      ),
    );
    final scrollFooterWithBody = narrow;

    return Material(
      color: DocuTrackerTokens.surfaceOf(context),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: EdgeInsets.fromLTRB(pad, narrow ? 14 : 18, pad - 8, 12),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 34,
                  height: 34,
                  decoration: BoxDecoration(
                    color: DocuTrackerTokens.brandSoftOf(context),
                    borderRadius: BorderRadius.circular(9),
                  ),
                  child: const Icon(
                    Icons.draw_outlined,
                    size: 18,
                    color: DocuTrackerTokens.brand,
                  ),
                ),
                const SizedBox(width: 11),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Confirm physical signature',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: narrow ? 16.5 : 18,
                          fontWeight: FontWeight.w800,
                          color: primary,
                          height: 1.2,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'Record that you personally signed the original paper document.',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12.5,
                          height: 1.35,
                          color: muted,
                        ),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  tooltip: 'Close',
                  visualDensity: VisualDensity.compact,
                  onPressed: _submitting ? null : widget.onClose,
                  icon: Icon(Icons.close_rounded, size: 20, color: muted),
                ),
              ],
            ),
          ),
          Divider(height: 1, color: border),
          Flexible(
            child: SingleChildScrollView(
              padding: EdgeInsets.fromLTRB(
                pad,
                14,
                pad,
                scrollFooterWithBody ? 8 : 16,
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: DocuTrackerTokens.insetOf(context),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: border),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          doc.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w700,
                            color: primary,
                          ),
                        ),
                        const SizedBox(height: 6),
                        Wrap(
                          spacing: 12,
                          runSpacing: 4,
                          children: [
                            if (trackingNo.isNotEmpty)
                              _SummaryMeta(
                                label: 'Tracking',
                                value: trackingNo,
                              ),
                            if (officialRef.isNotEmpty)
                              _SummaryMeta(
                                label: 'Official ref',
                                value: officialRef,
                              ),
                            if (stepLabel.isNotEmpty)
                              _SummaryMeta(label: 'Step', value: stepLabel),
                            _SummaryMeta(
                              label: 'Custody',
                              value: status.hasConfirmedCustody
                                  ? 'Confirmed in hand'
                                  : 'Not confirmed',
                              highlightGreen: status.hasConfirmedCustody,
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: 12),
                    DocuTrackerErrorBanner(
                      message: _error!,
                      onDismiss: () => setState(() => _error = null),
                    ),
                  ],
                  const SizedBox(height: 12),
                  Material(
                    color: _acknowledged
                        ? DocuTrackerTokens.brandSoftOf(context)
                        : DocuTrackerTokens.surfaceOf(context),
                    borderRadius: BorderRadius.circular(10),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(10),
                      onTap: _submitting
                          ? null
                          : () =>
                                setState(() => _acknowledged = !_acknowledged),
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 8,
                        ),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(
                            color: _acknowledged
                                ? DocuTrackerTokens.brand
                                : border,
                          ),
                        ),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.center,
                          children: [
                            Checkbox(
                              key: const Key('physical-sign-ack-checkbox'),
                              value: _acknowledged,
                              activeColor: DocuTrackerTokens.brand,
                              onChanged: _submitting
                                  ? null
                                  : (value) => setState(
                                      () => _acknowledged = value == true,
                                    ),
                            ),
                            const SizedBox(width: 4),
                            Expanded(
                              child: Text(
                                docuTrackerPhysicalSignAckText,
                                style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                  height: 1.35,
                                  color: primary,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  if (_showEvidenceControl) ...[
                    const SizedBox(height: 14),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            _evidenceRequired
                                ? 'Attach signed copy (required)'
                                : 'Attach signed copy (optional)',
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w700,
                              color: primary,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      _evidenceRequired
                          ? 'This workflow step requires uploading a photo, scan, or signed PDF before completing.'
                          : 'Optional. You can complete signing without uploading a photo or scan.',
                      style: TextStyle(
                        fontSize: 11.5,
                        height: 1.35,
                        color: muted,
                      ),
                    ),
                    const SizedBox(height: 8),
                    if (_hasEvidence)
                      Container(
                        key: const Key('physical-sign-evidence-chip'),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 8,
                        ),
                        decoration: BoxDecoration(
                          color: DocuTrackerTokens.insetOf(context),
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: border),
                        ),
                        child: Row(
                          children: [
                            const Icon(
                              Icons.attach_file_rounded,
                              size: 17,
                              color: DocuTrackerTokens.brand,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                _evidenceFile!.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 12.5,
                                  fontWeight: FontWeight.w600,
                                  color: primary,
                                ),
                              ),
                            ),
                            IconButton(
                              key: const Key('physical-sign-remove-evidence'),
                              tooltip: 'Remove file',
                              visualDensity: VisualDensity.compact,
                              onPressed: _submitting
                                  ? null
                                  : () => setState(() {
                                      _evidenceFile = null;
                                      _idempotencyKey =
                                          _generateIdempotencyKey();
                                    }),
                              icon: Icon(
                                Icons.close_rounded,
                                size: 17,
                                color: muted,
                              ),
                            ),
                          ],
                        ),
                      )
                    else
                      Align(
                        alignment: Alignment.centerLeft,
                        child: OutlinedButton.icon(
                          key: const Key('physical-sign-pick-evidence'),
                          onPressed: _submitting || _pickingFile
                              ? null
                              : _pickEvidence,
                          style: OutlinedButton.styleFrom(
                            minimumSize: const Size(0, 40),
                            foregroundColor: primary,
                            side: BorderSide(
                              color: DocuTrackerTokens.borderStrongOf(context),
                            ),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(10),
                            ),
                          ),
                          icon: _pickingFile
                              ? const SizedBox(
                                  width: 15,
                                  height: 15,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : const Icon(Icons.upload_file_rounded, size: 18),
                          label: Text(
                            _evidenceRequired
                                ? 'Choose signed file (PDF, JPG, PNG)'
                                : 'Attach signed copy (optional)',
                            style: const TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ),
                  ],
                  const SizedBox(height: 14),
                  Text(
                    'Remarks (optional)',
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w700,
                      color: secondary,
                    ),
                  ),
                  const SizedBox(height: 6),
                  TextField(
                    key: const Key('physical-sign-remarks'),
                    controller: _remarksController,
                    enabled: !_submitting,
                    maxLines: 2,
                    minLines: 1,
                    maxLength: 1000,
                    style: TextStyle(fontSize: 13, color: primary),
                    decoration:
                        DocuTrackerTokens.warmSearchDecoration(
                          context,
                          'Optional note about physical signing…',
                        ).copyWith(
                          prefixIcon: null,
                          counterText: '',
                          isDense: true,
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 10,
                          ),
                        ),
                  ),
                  if (scrollFooterWithBody) ...[
                    const SizedBox(height: 14),
                    Divider(height: 1, color: border),
                    footer,
                  ],
                ],
              ),
            ),
          ),
          if (!scrollFooterWithBody) ...[
            Divider(height: 1, color: border),
            footer,
          ],
        ],
      ),
    );
  }
}

class _SummaryMeta extends StatelessWidget {
  const _SummaryMeta({
    required this.label,
    required this.value,
    this.highlightGreen = false,
  });

  final String label;
  final String value;
  final bool highlightGreen;

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    final valueColor = highlightGreen
        ? DocuTrackerTokens.toneOf(context, const Color(0xFF15803D))
        : DocuTrackerTokens.textSecondaryOf(context);
    return RichText(
      text: TextSpan(
        style: TextStyle(fontSize: 12, color: muted),
        children: [
          TextSpan(text: '$label: '),
          TextSpan(
            text: value,
            style: TextStyle(fontWeight: FontWeight.w700, color: valueColor),
          ),
        ],
      ),
    );
  }
}
