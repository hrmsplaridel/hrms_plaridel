import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_enrollment.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_signature_verification_screen.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Opens the compact "My Signature" dialog (max width ~480px on desktop).
Future<void> showDocuTrackerMySignatureDialog(
  BuildContext context, {
  Future<DocuTrackerSignatureEnrollmentState> Function()? loadState,
  Future<DocuTrackerSignatureEnrollmentRecord> Function({
    required Uint8List imageBytes,
    String? requestReason,
  })?
  onSubmitEnrollment,
  Future<DocuTrackerSignatureEnrollmentRecord> Function({
    required String revocationReason,
  })?
  onRevoke,
}) async {
  await showDialog<void>(
    context: context,
    builder: (ctx) {
      final vp = MediaQuery.sizeOf(ctx);
      return Dialog(
        backgroundColor: DocuTrackerTokens.surfaceOf(ctx),
        surfaceTintColor: Colors.transparent,
        insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
          side: BorderSide(color: DocuTrackerTokens.borderSubtleOf(ctx)),
        ),
        clipBehavior: Clip.antiAlias,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: 480,
            maxHeight: vp.height * 0.9,
          ),
          child: DocuTrackerMySignaturePanel(
            loadState: loadState,
            onSubmitEnrollment: onSubmitEnrollment,
            onRevoke: onRevoke,
            onClose: () => Navigator.of(ctx).pop(),
            onOpenVerificationQueue: () {
              final navigator = Navigator.of(ctx);
              navigator.pop();
              navigator.push(
                MaterialPageRoute<void>(
                  builder: (_) =>
                      const DocuTrackerSignatureVerificationScreen(),
                ),
              );
            },
          ),
        ),
      );
    },
  );
}

class DocuTrackerMySignaturePanel extends StatefulWidget {
  const DocuTrackerMySignaturePanel({
    super.key,
    this.loadState,
    this.onSubmitEnrollment,
    this.onRevoke,
    this.onClose,
    this.onOpenVerificationQueue,
  });

  final Future<DocuTrackerSignatureEnrollmentState> Function()? loadState;
  final Future<DocuTrackerSignatureEnrollmentRecord> Function({
    required Uint8List imageBytes,
    String? requestReason,
  })?
  onSubmitEnrollment;
  final Future<DocuTrackerSignatureEnrollmentRecord> Function({
    required String revocationReason,
  })?
  onRevoke;
  final VoidCallback? onClose;
  final VoidCallback? onOpenVerificationQueue;

  @override
  State<DocuTrackerMySignaturePanel> createState() =>
      _DocuTrackerMySignaturePanelState();
}

class _DocuTrackerMySignaturePanelState
    extends State<DocuTrackerMySignaturePanel> {
  DocuTrackerSignatureEnrollmentState? _state;
  bool _loading = true;
  bool _submitting = false;
  String? _error;

  bool _drawingMode = false;
  bool _revokeMode = false;
  bool _acknowledged = false;
  final List<List<Offset>> _strokes = [];
  Size _canvasSize = const Size(400, 150);
  final _reasonCtrl = TextEditingController();
  final _revokeReasonCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _reasonCtrl.dispose();
    _revokeReasonCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final loader =
          widget.loadState ??
          DocuTrackerRepository.instance.getMySignatureEnrollment;
      final s = await loader();
      if (!mounted) return;
      setState(() {
        _state = s;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString().replaceFirst('Exception: ', '');
        _loading = false;
      });
    }
  }

  Future<Uint8List?> _renderPngBytes() async {
    if (_strokes.isEmpty) return null;
    final w = _canvasSize.width.clamp(240.0, 600.0);
    final h = _canvasSize.height.clamp(120.0, 220.0);
    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder);
    final paint = Paint()
      ..color = const Color(0xFF111827)
      ..strokeWidth = 2.6
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..style = PaintingStyle.stroke;

    for (final stroke in _strokes) {
      if (stroke.length == 1) {
        canvas.drawCircle(stroke.first, 1.4, paint..style = PaintingStyle.fill);
        paint.style = PaintingStyle.stroke;
      } else if (stroke.length > 1) {
        final path = Path()..moveTo(stroke.first.dx, stroke.first.dy);
        for (var i = 1; i < stroke.length; i++) {
          path.lineTo(stroke[i].dx, stroke[i].dy);
        }
        canvas.drawPath(path, paint);
      }
    }
    final picture = recorder.endRecording();
    final img = await picture.toImage(w.round(), h.round());
    final data = await img.toByteData(format: ui.ImageByteFormat.png);
    return data?.buffer.asUint8List();
  }

  Future<void> _submitDrawn() async {
    final s = _state;
    if (_submitting || s == null) return;
    if (_strokes.isEmpty) {
      setState(() => _error = 'Draw your personal signature first.');
      return;
    }
    if (s.hasActive && _reasonCtrl.text.trim().length < 3) {
      setState(
        () => _error = 'Enter a brief reason for replacing your signature.',
      );
      return;
    }
    if (!_acknowledged) {
      setState(
        () => _error = 'Confirm that this is your personal signature specimen.',
      );
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final png = await _renderPngBytes();
      if (png == null || png.isEmpty) {
        throw Exception('Could not capture drawn signature.');
      }
      final submitFn =
          widget.onSubmitEnrollment ??
          ({required Uint8List imageBytes, String? requestReason}) =>
              DocuTrackerRepository.instance.submitSignatureEnrollment(
                imageBytes: imageBytes,
                requestReason: requestReason,
              );
      await submitFn(
        imageBytes: png,
        requestReason: _reasonCtrl.text.trim().isEmpty
            ? null
            : _reasonCtrl.text.trim(),
      );
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _drawingMode = false;
        _strokes.clear();
        _reasonCtrl.clear();
        _acknowledged = false;
      });
      await _load();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  Future<void> _submitRevoke() async {
    if (_submitting) return;
    final reason = _revokeReasonCtrl.text.trim();
    if (reason.length < 3) {
      setState(() => _error = 'Enter a reason (at least 3 characters).');
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final fn =
          widget.onRevoke ??
          ({required String revocationReason}) =>
              DocuTrackerRepository.instance.revokeMySignatureEnrollment(
                revocationReason: revocationReason,
              );
      await fn(revocationReason: reason);
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _revokeMode = false;
        _revokeReasonCtrl.clear();
      });
      await _load();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  (String, Color) _statusBadge(String status) {
    return switch (status) {
      'active' => ('Verified & active', const Color(0xFF15803D)),
      'pending_verification' => ('Pending verification', const Color(0xFFB45309)),
      'replacement_pending' => ('Replacement pending', const Color(0xFF1D4ED8)),
      'revoked' => ('Revoked', const Color(0xFFB91C1C)),
      'rejected' => ('Returned for re-enrollment', const Color(0xFFB45309)),
      _ => ('Not enrolled', const Color(0xFF6B7280)),
    };
  }

  String _fmtDate(DateTime? dt) {
    if (dt == null) return '—';
    final l = dt.toLocal();
    String p(int n) => n.toString().padLeft(2, '0');
    return '${l.year}-${p(l.month)}-${p(l.day)} ${p(l.hour)}:${p(l.minute)}';
  }

  @override
  Widget build(BuildContext context) {
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final textSecondary = DocuTrackerTokens.textSecondaryOf(context);
    final border = DocuTrackerTokens.borderSubtleOf(context);
    final inset = DocuTrackerTokens.insetOf(context);

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 16, 12, 12),
          child: Row(
            children: [
              Icon(
                Icons.verified_user_outlined,
                size: 20,
                color: DocuTrackerTokens.brand,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  'My Signature',
                  style: TextStyle(
                    fontSize: 18,
                    fontWeight: FontWeight.w700,
                    color: textPrimary,
                  ),
                ),
              ),
              IconButton(
                tooltip: 'Close',
                onPressed: _submitting ? null : widget.onClose,
                icon: const Icon(Icons.close_rounded, size: 20),
              ),
            ],
          ),
        ),
        Divider(height: 1, color: border),
        Flexible(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: _loading
                ? const Padding(
                    padding: EdgeInsets.symmetric(vertical: 32),
                    child: Center(child: CircularProgressIndicator()),
                  )
                : _buildContent(textPrimary, textSecondary, border, inset),
          ),
        ),
      ],
    );
  }

  Widget _buildContent(
    Color textPrimary,
    Color textSecondary,
    Color border,
    Color inset,
  ) {
    final s = _state;
    if (s == null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(_error ?? 'Could not load signature status.', style: TextStyle(color: textSecondary, fontSize: 13)),
          const SizedBox(height: 12),
          Align(
            alignment: Alignment.centerLeft,
            child: OutlinedButton(onPressed: _load, child: const Text('Retry')),
          ),
        ],
      );
    }

    if (!s.schemaReady) {
      return Text(
        'Personal signature enrollment is not activated on the server yet. '
        'Existing document signing continues to work normally.',
        style: TextStyle(fontSize: 13.5, color: textSecondary, height: 1.4),
      );
    }

    final (badgeLabel, badgeTone) = _statusBadge(s.status);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 6,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: badgeTone.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(999),
                border: Border.all(color: badgeTone.withValues(alpha: 0.35)),
              ),
              child: Text(
                badgeLabel,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: badgeTone,
                ),
              ),
            ),
            if (s.active != null)
              Text(
                'Version ${s.active!.versionNo}',
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: textSecondary,
                ),
              ),
          ],
        ),
        if (s.enforcementMode == 'warn') ...[
          const SizedBox(height: 8),
          Text(
            'Transition mode: verified signatures are used automatically once approved; strict enforcement is not yet enabled.',
            style: TextStyle(fontSize: 12, color: textSecondary, height: 1.35),
          ),
        ],
        const SizedBox(height: 12),
        if (_error != null) ...[
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: const Color(0xFFB91C1C).withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(
                color: const Color(0xFFB91C1C).withValues(alpha: 0.35),
              ),
            ),
            child: Text(
              _error!,
              style: const TextStyle(fontSize: 12.5, color: Color(0xFFB91C1C)),
            ),
          ),
          const SizedBox(height: 12),
        ],
        if (_drawingMode)
          _buildDrawForm(s, textPrimary, textSecondary, border, inset)
        else if (_revokeMode)
          _buildRevokeForm(textPrimary, textSecondary, border)
        else
          _buildSummaryView(s, textPrimary, textSecondary, border, inset),
      ],
    );
  }

  Widget _buildSummaryView(
    DocuTrackerSignatureEnrollmentState s,
    Color textPrimary,
    Color textSecondary,
    Color border,
    Color inset,
  ) {
    final active = s.active;
    final pending = s.pending;
    final terminal = s.latestTerminal;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (active != null) ...[
          _specimenBox(active.imageBytes, border),
          const SizedBox(height: 10),
          Text(
            'Verified by ${active.verifiedByName ?? 'Authorized officer'} · ${_fmtDate(active.verifiedAt)}',
            style: TextStyle(fontSize: 12.5, color: textSecondary),
          ),
          if (active.verificationMethod != null)
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Text(
                DocuTrackerVerificationMethod.labelFor(active.verificationMethod),
                style: TextStyle(fontSize: 12, color: textSecondary),
              ),
            ),
        ] else if (pending != null) ...[
          _specimenBox(pending.imageBytes, border),
          const SizedBox(height: 10),
          Text(
            'Submitted ${_fmtDate(pending.requestedAt)}. Waiting for independent verification by an authorized officer.',
            style: TextStyle(fontSize: 13, color: textSecondary, height: 1.35),
          ),
        ] else ...[
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: inset,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: border),
            ),
            child: Text(
              'You do not have a verified personal signature yet. Draw your signature specimen once and submit it for independent verification.',
              style: TextStyle(fontSize: 13, color: textSecondary, height: 1.4),
            ),
          ),
          if (terminal != null &&
              (terminal.rejectionReason != null ||
                  terminal.revocationReason != null)) ...[
            const SizedBox(height: 10),
            Text(
              terminal.status == 'rejected'
                  ? 'Last submission returned: ${terminal.rejectionReason}'
                  : 'Previous signature revoked: ${terminal.revocationReason}',
              style: TextStyle(fontSize: 12.5, color: textSecondary),
            ),
          ],
        ],
        if (active != null && pending != null) ...[
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: inset,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: border),
            ),
            child: Text(
              'Replacement v${pending.versionNo} is pending verification. Your active v${active.versionNo} signature continues working until approved.',
              style: TextStyle(fontSize: 12.5, color: textSecondary, height: 1.35),
            ),
          ),
        ],
        const SizedBox(height: 16),
        Wrap(
          spacing: 10,
          runSpacing: 8,
          children: [
            if (!s.hasPending)
              FilledButton.icon(
                key: const ValueKey('my-signature-enroll-btn'),
                onPressed: _submitting
                    ? null
                    : () => setState(() {
                        _drawingMode = true;
                        _revokeMode = false;
                        _error = null;
                      }),
                icon: const Icon(Icons.draw_outlined, size: 18),
                label: Text(
                  s.hasActive ? 'Request replacement' : 'Enroll signature',
                ),
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, 42),
                ),
              ),
            if (s.hasActive || s.hasPending)
              OutlinedButton.icon(
                key: const ValueKey('my-signature-revoke-btn'),
                onPressed: _submitting
                    ? null
                    : () => setState(() {
                        _revokeMode = true;
                        _drawingMode = false;
                        _error = null;
                      }),
                icon: const Icon(Icons.block_outlined, size: 18),
                label: Text(
                  s.hasActive ? 'Revoke signature' : 'Withdraw request',
                ),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, 42),
                ),
              ),
            if (s.canVerify)
              OutlinedButton.icon(
                key: const ValueKey('my-signature-open-queue-btn'),
                onPressed: _submitting
                    ? null
                    : () {
                        final cb = widget.onOpenVerificationQueue;
                        if (cb != null) {
                          cb();
                        } else {
                          Navigator.of(context).push(
                            MaterialPageRoute<void>(
                              builder: (_) =>
                                  const DocuTrackerSignatureVerificationScreen(),
                            ),
                          );
                        }
                      },
                icon: const Icon(Icons.how_to_reg_outlined, size: 18),
                label: const Text('Verify employee signatures'),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, 42),
                ),
              ),
          ],
        ),
      ],
    );
  }

  Widget _specimenBox(Uint8List? bytes, Color border) {
    return Container(
      height: 112,
      alignment: Alignment.center,
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: border),
      ),
      child: bytes != null
          ? Image.memory(bytes, fit: BoxFit.contain)
          : const Text(
              'Signature preview unavailable',
              style: TextStyle(fontSize: 12, color: Colors.black54),
            ),
    );
  }

  Widget _buildDrawForm(
    DocuTrackerSignatureEnrollmentState s,
    Color textPrimary,
    Color textSecondary,
    Color border,
    Color inset,
  ) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          s.hasActive
              ? 'Draw your replacement signature specimen'
              : 'Draw your personal signature specimen',
          style: TextStyle(
            fontSize: 13.5,
            fontWeight: FontWeight.w600,
            color: textPrimary,
          ),
        ),
        const SizedBox(height: 8),
        LayoutBuilder(
          builder: (context, constraints) {
            _canvasSize = Size(constraints.maxWidth, 148);
            return Container(
              height: 148,
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: border, width: 1.2),
              ),
              child: GestureDetector(
                key: const ValueKey('my-signature-canvas'),
                onPanStart: (d) => setState(() {
                  _strokes.add([d.localPosition]);
                  _error = null;
                }),
                onPanUpdate: (d) => setState(() {
                  if (_strokes.isEmpty) _strokes.add([]);
                  _strokes.last.add(d.localPosition);
                }),
                child: CustomPaint(
                  size: _canvasSize,
                  painter: _EnrollmentInkPainter(_strokes),
                ),
              ),
            );
          },
        ),
        Align(
          alignment: Alignment.centerRight,
          child: TextButton(
            onPressed: _submitting ? null : () => setState(_strokes.clear),
            child: const Text('Clear canvas'),
          ),
        ),
        if (s.hasActive) ...[
          TextField(
            key: const ValueKey('my-signature-reason-field'),
            controller: _reasonCtrl,
            enabled: !_submitting,
            maxLength: 500,
            decoration: const InputDecoration(
              labelText: 'Reason for replacement *',
              hintText: 'e.g., Signature updated after name change',
              isDense: true,
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 8),
        ],
        CheckboxListTile(
          key: const ValueKey('my-signature-ack-checkbox'),
          value: _acknowledged,
          onChanged: _submitting
              ? null
              : (v) => setState(() => _acknowledged = v == true),
          controlAffinity: ListTileControlAffinity.leading,
          contentPadding: EdgeInsets.zero,
          dense: true,
          title: Text(
            'I confirm this is my own personal signature specimen. Password confirmation will be requested to submit.',
            style: TextStyle(fontSize: 12.5, color: textPrimary),
          ),
        ),
        const SizedBox(height: 12),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          alignment: WrapAlignment.end,
          children: [
            TextButton(
              onPressed: _submitting
                  ? null
                  : () => setState(() {
                      _drawingMode = false;
                      _error = null;
                    }),
              child: const Text('Cancel'),
            ),
            FilledButton(
              key: const ValueKey('my-signature-submit-btn'),
              onPressed: _submitting ? null : _submitDrawn,
              style: FilledButton.styleFrom(minimumSize: const Size(0, 42)),
              child: Text(
                _submitting
                    ? 'Submitting…'
                    : (s.hasActive
                          ? 'Submit replacement'
                          : 'Submit for verification'),
              ),
            ),
          ],
        ),
      ],
    );
  }

  Widget _buildRevokeForm(
    Color textPrimary,
    Color textSecondary,
    Color border,
  ) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          'Revoking immediately disables your signature for future documents. Previously signed documents remain unchanged.',
          style: TextStyle(fontSize: 13, color: textSecondary, height: 1.4),
        ),
        const SizedBox(height: 12),
        TextField(
          key: const ValueKey('my-signature-revoke-reason'),
          controller: _revokeReasonCtrl,
          enabled: !_submitting,
          maxLength: 500,
          decoration: const InputDecoration(
            labelText: 'Reason for revocation *',
            hintText: 'e.g., Suspected account compromise or specimen error',
            isDense: true,
            border: OutlineInputBorder(),
          ),
        ),
        const SizedBox(height: 12),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          alignment: WrapAlignment.end,
          children: [
            TextButton(
              onPressed: _submitting
                  ? null
                  : () => setState(() {
                      _revokeMode = false;
                      _error = null;
                    }),
              child: const Text('Cancel'),
            ),
            FilledButton(
              key: const ValueKey('my-signature-confirm-revoke-btn'),
              onPressed: _submitting ? null : _submitRevoke,
              style: FilledButton.styleFrom(
                backgroundColor: const Color(0xFFB91C1C),
                minimumSize: const Size(0, 42),
              ),
              child: Text(_submitting ? 'Revoking…' : 'Confirm revoke'),
            ),
          ],
        ),
      ],
    );
  }
}

class _EnrollmentInkPainter extends CustomPainter {
  const _EnrollmentInkPainter(this.strokes);

  final List<List<Offset>> strokes;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = const Color(0xFF111827)
      ..strokeWidth = 2.6
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..style = PaintingStyle.stroke;

    for (final stroke in strokes) {
      if (stroke.length == 1) {
        canvas.drawCircle(stroke.first, 1.4, paint..style = PaintingStyle.fill);
        paint.style = PaintingStyle.stroke;
      } else if (stroke.length > 1) {
        final path = Path()..moveTo(stroke.first.dx, stroke.first.dy);
        for (var i = 1; i < stroke.length; i++) {
          path.lineTo(stroke[i].dx, stroke[i].dy);
        }
        canvas.drawPath(path, paint);
      }
    }
  }

  @override
  bool shouldRepaint(covariant _EnrollmentInkPainter oldDelegate) => true;
}
