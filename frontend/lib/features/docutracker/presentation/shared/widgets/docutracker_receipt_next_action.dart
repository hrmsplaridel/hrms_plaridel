import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/dto/docutracker_api_result.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_transition_signature.dart';
import 'package:hrms_plaridel/features/docutracker/models/workflow_step.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_physical_sign_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_step_action_dialogs.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_release_text.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_return_text.dart';
import 'package:hrms_plaridel/providers/auth_provider.dart';

enum ReceiptActionMethod { workflow, inApp, physical }

typedef ReceiptAction = ({String action, ReceiptActionMethod method});
typedef ReceiptActionResult = ({bool transitioned, String? message});

class ReceiptWorkflowOptions {
  const ReceiptWorkflowOptions({
    required this.document,
    required this.status,
    this.signing = const {},
  });

  final DocuTrackerDocument document;
  final DocuTrackerDocumentSignatureStatus status;
  final Map<String, DocuTrackerStepSigning> signing;

  String get workflowState => status.receiptContinuation!.workflowState;

  List<ReceiptAction> get actions {
    final granted =
        status.receiptContinuation?.actions ??
        const <String, DocuTrackerReceiptActionAuthority>{};
    if (granted.isEmpty) return const [];
    if (!status.requiresSignature || status.satisfied) {
      return [
        for (final action in granted.keys)
          (action: action, method: ReceiptActionMethod.workflow),
      ];
    }
    final physicalActions = [
      for (final action in granted.keys)
        if (status.canRecordPhysical &&
            (status.signaturePolicy != DocuTrackerSignaturePolicy.both ||
                status.inAppCompleted) &&
            (action == 'approve'
                ? status.canSignAndApprove
                : status.canSignAndForward))
          (action: action, method: ReceiptActionMethod.physical),
    ];
    return [
      for (final action in granted.keys)
        if (granted[action]?.canSignInApp == true &&
            signing.containsKey(action) &&
            _canCompleteInApp(status))
          (action: action, method: ReceiptActionMethod.inApp),
      ...physicalActions,
      if (status.canRecordStandalone && physicalActions.isEmpty)
        (action: 'standalone', method: ReceiptActionMethod.physical),
    ];
  }
}

bool _canCompleteInApp(DocuTrackerDocumentSignatureStatus status) =>
    status.requiresSignature &&
    !status.satisfied &&
    status.supportsInApp &&
    !status.inAppCompleted &&
    (status.signaturePolicy != DocuTrackerSignaturePolicy.both ||
        status.physicalCompleted);

Future<void> showDocuTrackerReceiptNextAction(
  BuildContext context, {
  required DocuTrackerRepository repository,
  required String documentId,
  required String receiptMessage,
  required bool alreadyApproved,
}) {
  Future<ReceiptWorkflowOptions?> load() async {
    try {
      final status = await repository.getDocumentSignatureStatus(
        documentId,
        receiptContinuation: true,
      );
      final continuation = status.receiptContinuation;
      if (continuation == null || continuation.actions.isEmpty) return null;
      final result = await repository.getDocument(documentId);
      if (result is! DocuTrackerSuccess<DocuTrackerDocument>) return null;
      final document = result.value;
      final signing = <String, DocuTrackerStepSigning>{};
      if (_canCompleteInApp(status) &&
          continuation.actions.values.any(
            (authority) => authority.canSignInApp,
          )) {
        final builder = await repository.getDocumentBuilder(documentId);
        if (builder is DocuTrackerSuccess<DocuTrackerDocumentBuilderData>) {
          for (final entry in continuation.actions.entries) {
            if (!entry.value.canSignInApp) continue;
            final prepared = prepareDocuTrackerStepSigning(
              document: document,
              builder: builder.value,
              userId: builder.value.currentUserId,
              finalApproval: status.isFinalStep,
              currentOccurrenceSigned: status.inAppCompleted,
              actingAsOic: entry.value.actingAsOic,
              requireServerFieldPermission: true,
            );
            if (prepared != null) signing[entry.key] = prepared;
          }
        }
      }
      return ReceiptWorkflowOptions(
        document: document,
        status: status,
        signing: signing,
      );
    } on DioException catch (error) {
      if (const [403, 404].contains(error.response?.statusCode)) return null;
      rethrow;
    }
  }

  return showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => ReceiptNextActionDialog(
      receiptMessage: receiptMessage,
      load: alreadyApproved ? null : load,
      run: _runReceiptAction,
    ),
  );
}

Future<ReceiptActionResult> _runReceiptAction(
  BuildContext context,
  ReceiptWorkflowOptions options,
  ReceiptAction action,
) async {
  const cancelled = (transitioned: false, message: null);
  final provider = context.read<DocuTrackerProvider>();
  final userId = context.read<AuthProvider>().user?.id;
  final document = options.document;
  final id = document.id;
  if (id == null || userId == null || !provider.tryBeginWorkflowAction(id)) {
    return (
      transitioned: false,
      message: 'The workflow action is unavailable or already in progress.',
    );
  }
  try {
    if (action.method == ReceiptActionMethod.physical) {
      final result = await showDocuTrackerPhysicalSignDialog(
        context: context,
        document: document,
        signatureStatus: options.status,
        onlyAction: action.action,
        preferredAction: action.action,
        expectedWorkflowState: options.workflowState,
      );
      if (result == null) return cancelled;
      if (!result.isSuccess) {
        return (transitioned: false, message: result.error);
      }
      if (context.mounted) {
        await provider.refreshDocument(id, reloadHistory: true);
      }
      return (
        transitioned: result.transitioned,
        message: result.transitioned ? null : 'Physical signature recorded.',
      );
    }

    final approve = action.action == 'approve';
    DocuTrackerTransitionSignature? signature;
    if (action.method == ReceiptActionMethod.inApp) {
      signature = await showDocuTrackerStepSigning(
        context,
        provider: provider,
        signing: options.signing[action.action]!,
        approve: approve,
      );
      if (signature == null || !context.mounted) return cancelled;
    } else {
      final finalCopy = approve && options.status.isFinalStep
          ? docuTrackerFinalApproveConfirmCopy(
              typeRequiresRelease:
                  options.status.receiptContinuation?.typeRequiresRelease,
            )
          : null;
      final confirmed = await confirmDocuTrackerWorkflowAction(
        context,
        title:
            finalCopy?.title ??
            (approve
                ? docuTrackerApproveContinueTitle
                : docuTrackerForwardConfirmTitle),
        message:
            finalCopy?.message ??
            (approve
                ? docuTrackerApproveContinueMessage
                : docuTrackerForwardConfirmMessage),
        confirmLabel:
            finalCopy?.confirmLabel ??
            (approve
                ? docuTrackerApproveContinueLabel
                : docuTrackerForwardConfirmLabel),
      );
      if (!confirmed || !context.mounted) return cancelled;
    }
    if (context.read<AuthProvider>().user?.id != userId) return cancelled;
    final ok = approve
        ? await provider.approveDocument(
            document,
            actionBy: userId,
            signature: signature,
            expectedWorkflowState: options.workflowState,
            workflowLockHeld: true,
          )
        : await provider.forwardDocument(
            document,
            actionBy: userId,
            signature: signature,
            expectedWorkflowState: options.workflowState,
            workflowLockHeld: true,
          );
    return (transitioned: ok, message: ok ? null : provider.error);
  } finally {
    provider.endWorkflowAction(id);
  }
}

class ReceiptNextActionDialog extends StatefulWidget {
  const ReceiptNextActionDialog({
    super.key,
    required this.receiptMessage,
    required this.load,
    required this.run,
  });

  final String receiptMessage;
  final Future<ReceiptWorkflowOptions?> Function()? load;
  final Future<ReceiptActionResult> Function(
    BuildContext,
    ReceiptWorkflowOptions,
    ReceiptAction,
  )
  run;

  @override
  State<ReceiptNextActionDialog> createState() =>
      _ReceiptNextActionDialogState();
}

class _ReceiptNextActionDialogState extends State<ReceiptNextActionDialog> {
  ReceiptWorkflowOptions? _options;
  String? _message;
  bool _busy = false;
  bool _completed = false;

  @override
  void initState() {
    super.initState();
    if (widget.load != null) _refresh();
  }

  Future<void> _refresh([ReceiptAction? selected]) async {
    if (_busy || widget.load == null) return;
    final previous = _options;
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      _options = await widget.load!();
      if (!mounted || selected == null) return;
      final fresh = _options;
      if (fresh == null ||
          fresh.workflowState != previous?.workflowState ||
          !fresh.actions.contains(selected)) {
        _message = 'The workflow changed. Review the available actions again.';
        return;
      }
      final result = await widget.run(context, fresh, selected);
      if (!mounted) return;
      _message = result.message;
      _completed = result.transitioned;
      _options = _completed ? null : await widget.load!();
    } catch (_) {
      _options = null;
      _message =
          'Receipt is recorded. Workflow actions could not be refreshed.';
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String _actionLabel(ReceiptWorkflowOptions options, ReceiptAction action) {
    if (action.action == 'standalone') return 'Confirm physical signature';
    final label = action.action == 'approve' ? 'Approve' : 'Forward';
    return switch (action.method) {
      ReceiptActionMethod.workflow => label,
      ReceiptActionMethod.physical => 'Physically Sign & $label',
      ReceiptActionMethod.inApp =>
        options.signing[action.action]?.supplementalFieldId != null
            ? 'Supplemental Sign-off & $label'
            : 'Sign & $label in app',
    };
  }

  @override
  Widget build(BuildContext context) {
    final options = _options;
    final actions = options?.actions ?? const <ReceiptAction>[];
    final status = options?.status;
    return PopScope(
      canPop: !_busy,
      child: AlertDialog(
        icon: const Icon(Icons.check_circle_outline),
        title: const Text('Receipt Complete'),
        scrollable: true,
        content: SizedBox(
          width: 360,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(widget.receiptMessage),
              if (_busy)
                const Padding(
                  padding: EdgeInsets.only(top: 12),
                  child: LinearProgressIndicator(),
                ),
              if (_completed) const Text('Workflow action completed.'),
              if (_message != null) Text(_message!),
              if (!_busy && options != null && actions.isEmpty)
                const Text('No workflow action is currently available.'),
              if (status != null &&
                  status.requiresSignature &&
                  !status.satisfied) ...[
                const SizedBox(height: 12),
                Text(
                  status.signaturePolicy != DocuTrackerSignaturePolicy.both
                      ? status.statusLabel
                      : status.physicalCompleted
                      ? 'Physical signature recorded. In-app signature required.'
                      : status.inAppCompleted
                      ? 'In-app signature recorded. Physical signature required.'
                      : status.statusLabel,
                ),
                if (status.signaturePolicy == DocuTrackerSignaturePolicy.both &&
                    !status.physicalCompleted &&
                    !status.inAppCompleted &&
                    status.canRecordStandalone)
                  const Text(
                    'Confirm your physical signature first, then sign in app to continue.',
                  ),
              ],
              if (options != null)
                for (final action in actions)
                  OutlinedButton(
                    onPressed: _busy ? null : () => _refresh(action),
                    child: Text(_actionLabel(options, action)),
                  ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: _busy ? null : () => Navigator.of(context).pop(),
            child: const Text('Done for now'),
          ),
        ],
      ),
    );
  }
}
