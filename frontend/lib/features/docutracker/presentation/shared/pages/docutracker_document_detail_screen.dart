import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_classification.dart';
import 'dart:async';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/providers/auth_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/styles/docutracker_styles.dart';
import 'package:hrms_plaridel/features/docutracker/data/dto/docutracker_api_result.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_receive_physical_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_physical_custody_card.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_physical_verification_summary.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_oic_designation.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_transition_signature.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_action.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_history.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_routing_config.dart';
import 'package:hrms_plaridel/features/docutracker/data/navigation/docutracker_document_navigation.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_routing_record.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/models/linked_leave_workflow.dart';
import 'package:hrms_plaridel/features/docutracker/models/workflow_step.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_document_visibility.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_permission_service.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_open_attachment.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_permission_reason_label.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_workflow_step_choice.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_source_status_text.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_workflow_phase.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_activity_timeline.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_document_attachment_panel.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_slide_in_panel.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_document_detail_ui.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_release_section.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_reject_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_content_lock.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_signature_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_physical_sign_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_step_signature.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_action_feedback.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_release_text.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_return_text.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_returned_info_card.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_content_lock_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_admin_recovery_card.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_admin_recovery.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_workflow_step_strip.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_workflow_progress.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_responsive_body.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_status_badge.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_viewer_oic_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_source_signature_card.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_delete_draft_button.dart';
import 'package:hrms_plaridel/core/utils/responsive_right_side_panel.dart';
import 'package:hrms_plaridel/core/widgets/form_pdf_preview.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_slip_print.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_form_signatories.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/open_locator_attachment_io.dart'
    if (dart.library.html) 'package:hrms_plaridel/features/dtr/locator/utils/open_locator_attachment_web.dart'
    as locator_attachment;
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_linked_source_document_screen.dart';
import 'package:hrms_plaridel/features/dtr/leave/data/providers/leave_provider.dart';
import 'package:hrms_plaridel/features/dtr/leave/models/leave_request.dart';
import 'package:hrms_plaridel/features/dtr/leave/presentation/admin/widgets/admin_leave_details_side_sheet.dart';
import 'package:hrms_plaridel/features/dtr/leave/presentation/employee/shared/utils/employee_leave_actions.dart';

/// Step 9: Document detail with audit trail timeline.
/// Step 8: Document actions - Review, Approve, Reject, Return, Forward, Add remarks.
class DocuTrackerDocumentDetailScreen extends StatefulWidget {
  const DocuTrackerDocumentDetailScreen({
    super.key,
    required this.document,
    this.isAdmin = false,
  });

  final DocuTrackerDocument document;
  final bool isAdmin;

  @override
  State<DocuTrackerDocumentDetailScreen> createState() =>
      _DocuTrackerDocumentDetailScreenState();
}

class _DocuTrackerDocumentDetailScreenState
    extends State<DocuTrackerDocumentDetailScreen> {
  final _remarkController = TextEditingController();
  final _noteController = TextEditingController();
  bool _postingNote = false;

  Timer? _pollTimer;
  DocuTrackerDocument? _authorizedDocument;
  String? _accessError;
  List<DocumentRoutingRecord> _routingRecords = const [];
  bool _routingLoading = true;
  bool? _typeRequiresRelease;
  DocuTrackerViewerOicContext? _viewerOicContext;
  DocumentRoutingConfig? _documentWorkflow;
  DocuTrackerDocumentSignatureStatus? _signatureStatus;
  int _custodyRefreshSeed = 0;

  Future<void> _loadSignatureStatus(String docId) async {
    if (widget.document.sourceOnly) return;
    try {
      final status = await DocuTrackerRepository.instance
          .getDocumentSignatureStatus(docId);
      if (!mounted) return;
      setState(() => _signatureStatus = status);
    } catch (_) {
      // Gracefully keep existing detail behavior if endpoint is unavailable.
    }
  }

  Future<void> _openPhysicalSignDialog({
    required DocuTrackerDocument doc,
    String? preferredAction,
  }) async {
    final status = _signatureStatus;
    if (status == null) return;
    final res = await showDocuTrackerPhysicalSignDialog(
      context: context,
      document: doc,
      signatureStatus: status,
      preferredAction: preferredAction,
    );
    if (!mounted || res == null || !res.isSuccess) return;
    final msg = res.transitioned
        ? res.workflowAction == 'approve'
              ? 'Physical signature recorded and document approved.'
              : 'Physical signature recorded and document forwarded.'
        : 'Physical signature recorded.';
    await _refreshAfterPhysicalReceipt();
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  }

  Future<void> _openPhysicalSignatureEvidence(
    DocuTrackerDocument doc,
    DocuTrackerPhysicalSignatureRecord record, {
    bool download = false,
  }) async {
    final docId = doc.id;
    if (docId == null || docId.isEmpty) return;
    try {
      final file = await DocuTrackerRepository.instance
          .downloadPhysicalSignatureEvidence(
            documentId: docId,
            signatureId: record.id,
            download: download,
          );
      if (!mounted) return;
      await locator_attachment.openLocatorAttachmentBytes(
        Uint8List.fromList(file.bytes),
        record.evidenceFileName ?? 'signed-evidence',
      );
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Could not open signing evidence: ${err.toString().replaceFirst('Exception: ', '')}',
          ),
        ),
      );
    }
  }

  Future<void> _refreshAfterPhysicalReceipt() async {
    final docId = widget.document.id;
    if (!mounted || docId == null || docId.isEmpty) return;
    final provider = context.read<DocuTrackerProvider>();
    final auth = context.read<AuthProvider>();
    final repo = DocuTrackerRepository.instance;
    await provider.refreshDocument(docId, reloadHistory: true);
    try {
      final routingView = await repo.getDocumentRoutingView(docId);
      if (!mounted) return;
      _authorizedDocument = routingView.document;
      if (routingView.accessDenied) {
        provider.discardDocumentContent(docId);
        setState(
          () => _accessError = 'You do not have access to this document.',
        );
        return;
      }
      _routingRecords = routingView.routing;
      _typeRequiresRelease = routingView.typeRequiresRelease;
      _viewerOicContext = routingView.viewerOicContext;
    } catch (_) {}
    if (!mounted) return;
    final refreshed = _resolveDocForView(provider);
    await _refreshEffectivePermissions(
      doc: refreshed,
      auth: auth,
      isAdmin: widget.isAdmin,
    );
    if (!mounted) return;
    await _loadSignatureStatus(docId);
    if (!mounted) return;
    setState(() => _custodyRefreshSeed += 1);
  }

  DocuTrackerDocument _resolveDocForView(DocuTrackerProvider provider) {
    final docId = widget.document.id;
    if (docId == null) return widget.document;
    final authorized = _authorizedDocument;
    for (final d in provider.documents) {
      if (d.id != docId) continue;
      if (authorized == null ||
          (authorized.updatedAt != null &&
              d.updatedAt?.isAfter(authorized.updatedAt!) == true)) {
        return d;
      }
    }
    return authorized ?? widget.document;
  }

  bool _permissionsLoading = true;
  String? _workflowConfigIssue;
  bool _canViewAuditTrail = false;
  bool _canEdit = false; // Candidate documents / remark ability
  bool _canSubmitAction = false;
  bool _canApproveAction = false;
  bool _canForwardAction = false;
  bool _canRejectAction = false;
  bool _canReturnAction = false;
  bool _canDownloadAttachment = false;
  bool _canModifyAttachment = false;
  Map<String, DocuTrackerPermissionExplanation> _permissionExplanations = {};

  LinkedLeaveWorkflow? _linkedDtrWorkflow;
  bool _linkedDtrLoading = false;
  String? _linkedDtrError;
  DocuTrackerSourceSignatureBundle? _locatorSignatures;
  int _locatorSignatureEpoch = 0;

  bool _isLinkedLeave(DocuTrackerDocument doc) =>
      doc.sourceModule == 'dtr' &&
      doc.sourceTable == 'leave_requests' &&
      (doc.sourceRecordId ?? '').isNotEmpty;

  bool _isLinkedLocator(DocuTrackerDocument doc) =>
      doc.sourceModule == 'dtr' &&
      doc.sourceTable == 'locator_slips' &&
      (doc.sourceRecordId ?? '').isNotEmpty;

  String get _linkedDtrKind =>
      _isLinkedLocator(widget.document) ? 'locator' : 'leave';

  /// Source-only DTR rows have no DocuTracker routing/history of their own;
  /// their workflow and audit trail come from DTR.
  bool _usesLinkedDtrWorkflow(DocuTrackerDocument doc) =>
      doc.sourceOnly && (_isLinkedLeave(doc) || _isLinkedLocator(doc));

  Future<void> _loadLinkedDtrWorkflow(DocuTrackerDocument doc) async {
    final signatureProvider = _isLinkedLocator(doc)
        ? context.read<DocuTrackerProvider>()
        : null;
    setState(() {
      _linkedDtrLoading = true;
      _linkedDtrError = null;
    });
    try {
      final repo = DocuTrackerRepository.instance;
      final workflow = _isLinkedLocator(doc)
          ? await repo.getLinkedLocatorWorkflow(doc.sourceRecordId!)
          : await repo.getLinkedLeaveWorkflow(doc.sourceRecordId!);
      final signatures = signatureProvider == null
          ? null
          : await signatureProvider.loadSourceSignatures(
              sourceModule: 'dtr',
              sourceTable: 'locator_slips',
              sourceRecordId: doc.sourceRecordId!,
            );
      if (!mounted) return;
      setState(() {
        _linkedDtrWorkflow = workflow;
        _locatorSignatures = signatures;
        _locatorSignatureEpoch++;
        _linkedDtrLoading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _linkedDtrError = error.toString().replaceFirst('Exception: ', '');
        _linkedDtrLoading = false;
      });
    }
  }

  bool _isSupportedLinkedSource(DocuTrackerDocument doc) {
    final module = doc.sourceModule;
    final table = doc.sourceTable;
    return module == 'ld' && table == 'training_daily_reports';
  }

  Future<void> _openPrimaryDocument(DocuTrackerDocument doc) async {
    if (_isLinkedLocator(doc)) {
      await _openLinkedLocatorForm(doc);
      return;
    }
    if (_isLinkedLeave(doc)) {
      await _openLinkedLeaveForm(doc);
      return;
    }
    if (doc.sourceOnly) {
      if (!_isSupportedLinkedSource(doc)) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('This source document cannot be opened here yet.'),
          ),
        );
        return;
      }
      await Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => DocuTrackerLinkedSourceDocumentScreen(document: doc),
        ),
      );
      return;
    }
    if (doc.isExternalRegistration) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Registered existing documents preserve their original content and are viewed here instead of the draft editor.',
          ),
        ),
      );
      return;
    }
    final provider = context.read<DocuTrackerProvider>();
    await openDocuTrackerDocumentEditor(context, document: doc);
    if (mounted && doc.id != null) {
      provider.refreshDocument(doc.id!);
    }
  }

  Future<void> _openLinkedLeaveForm(DocuTrackerDocument doc) async {
    final sourceRecordId = doc.sourceRecordId;
    if (sourceRecordId == null || sourceRecordId.isEmpty) return;
    final leaveProvider = context.read<LeaveProvider>();
    final request = await leaveProvider.loadRequestById(sourceRecordId);
    if (!mounted) return;
    if (request == null) {
      final error =
          leaveProvider.error?.replaceFirst('Exception: ', '') ??
          'The linked leave request could not be opened.';
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error)));
      return;
    }
    final currentUserId = context.read<AuthProvider>().user?.id;
    final isApplicant =
        currentUserId != null &&
        currentUserId.isNotEmpty &&
        request.userId == currentUserId;
    if (isApplicant && request.status.canEmployeeEdit) {
      await EmployeeLeaveActions(
        context: context,
        isMounted: () => mounted,
      ).editRequest(request);
      return;
    }
    final leaveActions = EmployeeLeaveActions(
      context: context,
      isMounted: () => mounted,
    );
    Future<void> readOnly(LeaveRequest _) async {}
    await openResponsiveRightSidePanel<void>(
      context: context,
      barrierLabel: 'Close request details',
      minWidth: 400,
      initialWidthFraction: 0.46,
      builder: (_) => AdminLeaveDetailsSideSheet(
        initial: request,
        isDepartmentHead: false,
        canReviewPending: false,
        currentReviewerId: currentUserId,
        onApprove: readOnly,
        onReturn: readOnly,
        onReject: readOnly,
        onPreview: leaveActions.previewLeaveForm,
        onPrint: leaveActions.printLeaveForm,
      ),
    );
  }

  Future<void> _openLinkedLocatorForm(DocuTrackerDocument doc) async {
    try {
      final bytes = await LocatorSlipPrint.loadPreview(context, () async {
        final people = await loadLocatorFormSignatories(doc.sourceRecordId);
        final form = people.form;
        return LocatorSlipPrint.buildPdf(
          id: doc.sourceRecordId,
          employeeName:
              form['employee_name']?.toString() ?? doc.creatorName ?? '',
          dateText: form['slip_date']?.toString() ?? '',
          requestTypeLabel: form['request_type_label']?.toString() ?? 'Locator',
          locationLabel:
              form['location_label']?.toString() ?? 'Office / Destination',
          office: form['office']?.toString() ?? '',
          remarks: form['reason']?.toString() ?? '',
          amIn: form['am_in'] == true,
          amOut: form['am_out'] == true,
          pmIn: form['pm_in'] == true,
          pmOut: form['pm_out'] == true,
          signatories: people,
        );
      });
      if (!mounted || bytes == null) return;
      await showFormPdfPreview(
        context: context,
        bytes: bytes,
        title: 'Locator Form Preview',
        filename: 'Locator_${doc.sourceRecordId}.pdf',
      );
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'The linked Locator form could not be opened. Please retry.',
          ),
        ),
      );
    }
  }

  Widget _buildLinkedLocatorSection(DocuTrackerDocument doc) {
    final workflow = _linkedDtrWorkflow;
    final data = workflow?.requestData ?? const <String, dynamic>{};
    final current = workflow?.steps
        .where((s) => s.stepOrder == workflow.currentStep)
        .firstOrNull;
    return DocuTrackerDetailSectionCard(
      icon: Icons.pin_drop_outlined,
      title: 'Linked Locator Form',
      subtitle: 'One Locator request with its original workflow and signatures',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final field in const {
            'employee_name': 'Employee',
            'slip_date': 'Locator date',
            'office': 'Destination',
            'reason': 'Purpose',
          }.entries)
            if (data[field.key]?.toString().trim().isNotEmpty == true)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text('${field.value}: ${data[field.key]}'),
              ),
          if (workflow != null && _locatorSignatures != null) ...[
            DocuTrackerSourceSignatureCard(
              key: ValueKey('locator-applicant-$_locatorSignatureEpoch'),
              initialBundle: _locatorSignatures,
              sourceModule: 'dtr',
              sourceTable: 'locator_slips',
              sourceRecordId: doc.sourceRecordId!,
              onChanged: (_) => _loadLinkedDtrWorkflow(doc),
            ),
            if (data['uses_shared_workflow'] != true) ...[
              const SizedBox(height: 12),
              DocuTrackerSourceSignatureCard(
                key: ValueKey('locator-department-$_locatorSignatureEpoch'),
                initialBundle: _locatorSignatures,
                sourceModule: 'dtr',
                sourceTable: 'locator_slips',
                sourceRecordId: doc.sourceRecordId!,
                slotKey: 'department_head',
                title: 'Department reviewer signature',
                unsignedMessage: 'No department reviewer signature yet',
                waitingMessage: 'Waiting for the assigned department reviewer.',
                onChanged: (_) => _loadLinkedDtrWorkflow(doc),
              ),
            ],
            const SizedBox(height: 12),
            DocuTrackerSourceSignatureCard(
              key: ValueKey('locator-final-$_locatorSignatureEpoch'),
              initialBundle: _locatorSignatures,
              sourceModule: 'dtr',
              sourceTable: 'locator_slips',
              sourceRecordId: doc.sourceRecordId!,
              slotKey: 'hr_approver',
              title: current == null
                  ? 'Final approver signature'
                  : '${current.label} signature',
              unsignedMessage: 'No reviewer signature yet',
              waitingMessage: 'Waiting for the assigned reviewer.',
              onChanged: (_) => _loadLinkedDtrWorkflow(doc),
            ),
          ],
          if (workflow != null && _locatorSignatures == null)
            const Text(
              'Signatures could not be loaded. Refresh the source workflow to retry.',
            ),
          const SizedBox(height: 12),
          if (data['attachment_name']?.toString().isNotEmpty == true)
            TextButton.icon(
              icon: const Icon(Icons.attach_file),
              label: Text(data['attachment_name'].toString()),
              onPressed: () => _openLocatorAttachment(
                doc,
                data['attachment_name'].toString(),
              ),
            ),
          OutlinedButton.icon(
            onPressed: () => _openLinkedLocatorForm(doc),
            icon: const Icon(Icons.visibility_outlined),
            label: const Text('Preview Locator Form'),
          ),
          const SizedBox(height: 8),
          const Text(
            'Approval decisions and corrections are handled in Locator Slip Management.',
          ),
        ],
      ),
    );
  }

  Future<void> _openLocatorAttachment(
    DocuTrackerDocument doc,
    String filename,
  ) async {
    try {
      final response = await ApiClient.instance.get<List<int>>(
        '/api/locator-slips/${doc.sourceRecordId}/attachment',
        options: Options(responseType: ResponseType.bytes),
      );
      if (!mounted) return;
      final bytes = response.data;
      if (bytes == null || bytes.isEmpty) throw StateError('Empty attachment');
      await locator_attachment.openLocatorAttachmentBytes(bytes, filename);
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'The supporting document could not be opened. Please retry.',
          ),
        ),
      );
    }
  }

  Widget _buildLinkedLeaveSection(
    DocuTrackerDocument doc,
    String currentUserId,
  ) {
    final sourceRecordId = doc.sourceRecordId!;
    final isApplicant = doc.createdBy == currentUserId;
    return DocuTrackerDetailSectionCard(
      icon: Icons.event_note_rounded,
      title: 'Linked Leave Form',
      subtitle: 'One DTR request, tracked and signed through DocuTracker',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          DocuTrackerSourceSignatureCard(
            sourceModule: 'dtr',
            sourceTable: 'leave_requests',
            sourceRecordId: sourceRecordId,
          ),
          const SizedBox(height: 12),
          DocuTrackerSourceSignatureCard(
            sourceModule: 'dtr',
            sourceTable: 'leave_requests',
            sourceRecordId: sourceRecordId,
            slotKey: 'department_head',
            title: 'Department Head E-Signature',
            unsignedMessage: 'No department head signature yet',
            waitingMessage: 'Waiting for the assigned department head to sign.',
            savedMessage: 'Department head signature saved.',
          ),
          const SizedBox(height: 12),
          DocuTrackerSourceSignatureCard(
            sourceModule: 'dtr',
            sourceTable: 'leave_requests',
            sourceRecordId: sourceRecordId,
            slotKey: 'hr_approver',
            title: 'HR/Admin E-Signature',
            unsignedMessage: 'No final approver signature yet',
            waitingMessage: 'Waiting for an authorized HR reviewer to sign.',
            savedMessage: 'Final approver signature saved.',
          ),
          const SizedBox(height: 12),
          if (isApplicant)
            FilledButton.icon(
              onPressed: () => _openLinkedLeaveForm(doc),
              icon: const Icon(Icons.open_in_new_rounded),
              label: const Text('Open, Edit, or Submit Leave Form'),
            )
          else
            Text(
              'The leave details and approval decision remain controlled by '
              'the DTR Leave workflow.',
              style: TextStyle(
                color: DocuTrackerTokens.textMutedOf(context),
                fontSize: 12,
              ),
            ),
        ],
      ),
    );
  }

  Future<void> _refreshEffectivePermissions({
    required DocuTrackerDocument doc,
    required AuthProvider auth,
    required bool isAdmin,
  }) async {
    final repo = DocuTrackerRepository.instance;
    final userId = auth.user?.id ?? '';
    final roleId = auth.user?.role;
    final documentId = doc.id;
    if (doc.sourceOnly || documentId == null || documentId.isEmpty) {
      if (!mounted) return;
      setState(() {
        _canViewAuditTrail = false;
        _canEdit = false;
        _canSubmitAction = false;
        _canApproveAction = false;
        _canForwardAction = false;
        _canRejectAction = false;
        _canReturnAction = false;
        _canDownloadAttachment = false;
        _canModifyAttachment = false;
        _permissionsLoading = false;
      });
      return;
    }

    final actions = <String>[
      DocumentAction.view.value,
      DocumentAction.download.value,
      DocumentAction.edit.value,
      DocumentAction.submit.value,
      DocumentAction.approve.value,
      DocumentAction.forward.value,
      DocumentAction.reject.value,
      DocumentAction.returnDoc.value,
    ];
    final explanationEntries = await Future.wait(
      actions.map((action) async {
        final explanation = await repo.explainPermission(
          userId: userId,
          roleId: roleId,
          documentType: doc.documentType,
          action: action,
          documentId: documentId,
          isAdmin: isAdmin,
        );
        return MapEntry(action, explanation);
      }),
    );
    final explanationDetails =
        Map<String, DocuTrackerPermissionExplanation>.fromEntries(
          explanationEntries,
        );
    bool granted(String action) => explanationDetails[action]?.granted == true;
    if (!mounted) return;
    setState(() {
      _permissionExplanations = explanationDetails;
      _canViewAuditTrail = granted(DocumentAction.view.value);
      _canEdit = isAdmin || granted(DocumentAction.edit.value);
      _canSubmitAction =
          granted(DocumentAction.submit.value) &&
          doc.createdBy == userId &&
          DocuTrackerDocumentVisibility.isWorkInProgressDraft(doc);
      _canApproveAction = granted(DocumentAction.approve.value);
      _canForwardAction = granted(DocumentAction.forward.value);
      _canRejectAction = granted(DocumentAction.reject.value);
      _canReturnAction = granted(DocumentAction.returnDoc.value);
      _canDownloadAttachment = granted(DocumentAction.download.value);
      _canModifyAttachment =
          !docuTrackerNativeContentIsLocked(doc) &&
          (isAdmin ||
              (DocuTrackerDocumentVisibility.isWorkInProgressDraft(doc) &&
                  doc.createdBy == userId) ||
              granted(DocumentAction.edit.value));
      _permissionsLoading = false;
    });
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final provider = context.read<DocuTrackerProvider>();
      final auth = context.read<AuthProvider>();
      final repo = DocuTrackerRepository.instance;
      final userId = auth.user?.id ?? '';
      final docId = widget.document.id!;

      if (widget.document.sourceOnly) {
        if (mounted) {
          setState(() {
            _routingLoading = false;
            _workflowConfigIssue = null;
          });
        }
        if (_usesLinkedDtrWorkflow(widget.document)) {
          unawaited(_loadLinkedDtrWorkflow(widget.document));
        }
        await _refreshEffectivePermissions(
          doc: widget.document,
          auth: auth,
          isAdmin: widget.isAdmin,
        );
        return;
      }

      final routingView = await repo.getDocumentRoutingView(docId);
      if (!mounted) return;
      _authorizedDocument = routingView.document;
      if (routingView.accessDenied) {
        provider.discardDocumentContent(docId);
        setState(
          () => _accessError = 'You do not have access to this document.',
        );
        return;
      }
      _routingRecords = routingView.routing;
      _typeRequiresRelease = routingView.typeRequiresRelease;
      _viewerOicContext = routingView.viewerOicContext;
      if (mounted) setState(() => _routingLoading = false);

      if (!widget.isAdmin &&
          !(_viewerOicContext?.isActingAsOic ?? false) &&
          !DocuTrackerDocumentVisibility.isVisible(
            doc: _resolveDocForView(provider),
            userId: userId,
            routingForDocument: _routingRecords,
          )) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'You do not have access to this document. '
              'Only the creator, current assignee, or step reviewers can open it.',
            ),
          ),
        );
        Navigator.of(context).pop();
        return;
      }

      // Load audit trail eagerly; we'll still hide it if permissions deny access.
      provider.loadDocumentHistory(docId);
      // List rows do not say whether this viewer may release; the detail
      // response does.
      if (widget.document.releaseRequired) {
        await provider.refreshDocument(docId);
      }
      await provider.loadRoutingConfigs();
      await _loadPinnedWorkflow(_resolveDocForView(provider));
      // Keep shared notification badges in sync while this screen is open.
      await provider.loadNotifications();
      final effectiveDoc = _resolveDocForView(provider);
      final docType = documentTypeFromString(effectiveDoc.documentType);
      final workflowIssue = provider.workflowConfigIssueForType(docType);
      if (mounted) setState(() => _workflowConfigIssue = workflowIssue);
      await _refreshEffectivePermissions(
        doc: effectiveDoc,
        auth: auth,
        isAdmin: widget.isAdmin,
      );
      unawaited(_loadSignatureStatus(docId));

      // Poll for server-side workflow changes (escalation, overdue transitions).
      _pollTimer?.cancel();
      _pollTimer = Timer.periodic(const Duration(seconds: 60), (_) async {
        if (!mounted) return;
        final provider = context.read<DocuTrackerProvider>();
        final auth = context.read<AuthProvider>();
        final docId = widget.document.id!;

        await provider.refreshDocument(docId, reloadHistory: true);
        final routingView = await repo.getDocumentRoutingView(docId);
        if (!mounted) return;
        if (routingView.accessDenied) {
          _pollTimer?.cancel();
          setState(() {
            _authorizedDocument = null;
            _accessError = 'You no longer have access to this document.';
          });
          return;
        }
        _authorizedDocument = routingView.document ?? _authorizedDocument;
        _routingRecords = routingView.routing;
        _typeRequiresRelease = routingView.typeRequiresRelease;
        _viewerOicContext = routingView.viewerOicContext;
        if (!mounted) return;
        DocuTrackerDocument? updatedDoc;
        for (final d in provider.documents) {
          if (d.id == docId) {
            updatedDoc = d;
            break;
          }
        }
        if (!mounted) return;
        if (updatedDoc == null) return;

        await _refreshEffectivePermissions(
          doc: updatedDoc,
          auth: auth,
          isAdmin: widget.isAdmin,
        );
      });
    });
  }

  @override
  void dispose() {
    _remarkController.dispose();
    _noteController.dispose();
    _pollTimer?.cancel();
    super.dispose();
  }

  void _showActionError(
    DocuTrackerProvider provider, {
    required String fallback,
  }) {
    showDocuTrackerProviderError(context, provider, fallback: fallback);
  }

  void _showSignatureError(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(message)));
  }

  /// Collects ink for a signature-required step without writing it.
  ///
  /// Cancel and a failed plan return [proceed] false and leave the document
  /// unchanged. An existing signature returns [proceed] true with no new ink.
  Future<({bool proceed, DocuTrackerTransitionSignature? signature})>
  _collectStepSignature({
    required DocuTrackerDocument doc,
    required DocuTrackerProvider provider,
    required String userId,
    required String dialogTitle,
    required bool finalApproval,
  }) async {
    final documentId = doc.id;
    if (documentId == null || documentId.isEmpty) {
      _showSignatureError('The signature could not be prepared.');
      return (proceed: false, signature: null);
    }
    final builder = await provider.loadDocumentBuilder(documentId);
    if (!mounted) return (proceed: false, signature: null);
    if (builder == null) {
      _showSignatureError(
        provider.builderError ?? 'The signature could not be prepared.',
      );
      return (proceed: false, signature: null);
    }
    final supplemental = builder.supplementalSignOff;
    if (supplemental != null && _signatureStatus?.inAppCompleted != true) {
      final choice = await showDocuTrackerSignatureDialog(
        context,
        provider: provider,
        title: dialogTitle == 'Sign and Approve'
            ? 'Supplemental Sign & Approve'
            : 'Supplemental Sign & Forward',
        nativeSigning: true,
        requiresVerified: true,
        supplemental: true,
      );
      if (!mounted || choice == null) return (proceed: false, signature: null);
      return (
        proceed: true,
        signature: DocuTrackerTransitionSignature(
          supplementalOriginalFieldId: supplemental.originalFieldId,
        ),
      );
    }
    final actorId = builder.currentUserId.trim().isNotEmpty
        ? builder.currentUserId.trim()
        : userId;
    final actingAsOic =
        _viewerOicContext?.isActingAsOic == true ||
        builder.canAddOwnSignatureAsOic;
    final plan = docuTrackerStepSignaturePlan(
      userId: actorId,
      fields: builder.signatureFields,
      canAddOwnSignature: builder.canAddOwnSignature,
      memo: doc.documentType == 'memo',
      signatories: builder.memoSignatories,
      purchaseRequest: doc.documentType == 'purchaseRequest',
      finalApproval: finalApproval,
      currentOccurrenceSigned: _signatureStatus?.inAppCompleted == true,
      actingAsOic: actingAsOic,
    );
    if (plan.kind == DocuTrackerStepSignatureKind.alreadySigned) {
      return (proceed: true, signature: null);
    }
    if (plan.kind == DocuTrackerStepSignatureKind.unavailable) {
      _showSignatureError(
        'This step needs a new signature, but no authorized signature field is available. Ask a DocuTracker administrator to review the document.',
      );
      return (proceed: false, signature: null);
    }
    final choice = await showDocuTrackerSignatureDialog(
      context,
      provider: provider,
      title: dialogTitle,
      nativeSigning: true,
      requiresVerified:
          actingAsOic ||
          builder.signatureFields.any(
            (field) => field.id == plan.fieldId && field.canSignAsOic,
          ),
    );
    if (!mounted || choice == null) return (proceed: false, signature: null);
    final signature = docuTrackerTransitionSignatureForPlan(
      plan: plan,
      signatureAssetId: choice.signatureAssetId,
      imageBytes: choice.imageBytes,
      mimeType: choice.mimeType,
      sourceType: choice.sourceType,
      saveForReuse: choice.saveForReuse,
    );
    if (signature == null) {
      _showSignatureError(
        'This step needs your signature, and it could not be placed.',
      );
      return (proceed: false, signature: null);
    }
    return (proceed: true, signature: signature);
  }

  /// Locks Approve and Forward from the first tap through cancel or the server
  /// response. A required signature is sent with the workflow step.
  Future<void> _runApproveOrForward({
    required DocuTrackerDocument doc,
    required DocuTrackerProvider provider,
    required String userId,
    required bool approve,
    required bool requiresSignature,
    required bool isFinalStep,
  }) async {
    final documentId = doc.id;
    if (documentId == null || documentId.isEmpty) {
      _showSignatureError('The signature could not be prepared.');
      return;
    }
    if (!provider.tryBeginWorkflowAction(documentId)) {
      _showSignatureError('This action is already in progress. Please wait.');
      return;
    }
    try {
      DocuTrackerTransitionSignature? signature;
      final signatureStatus = _signatureStatus;
      final needsInApp = signatureStatus == null
          ? requiresSignature
          : signatureStatus.requiresSignature &&
                !signatureStatus.satisfied &&
                signatureStatus.supportsInApp &&
                !signatureStatus.inAppCompleted;
      if (needsInApp) {
        final collected = await _collectStepSignature(
          doc: doc,
          provider: provider,
          userId: userId,
          dialogTitle: approve ? 'Sign and Approve' : 'Sign and Forward',
          finalApproval: isFinalStep,
        );
        if (!collected.proceed || !mounted) return;
        signature = collected.signature;
      } else if (approve) {
        final finalCopy = isFinalStep
            ? docuTrackerFinalApproveConfirmCopy(
                typeRequiresRelease: _typeRequiresRelease,
              )
            : null;
        final confirmed = await _confirmWorkflowAction(
          title: finalCopy?.title ?? docuTrackerApproveContinueTitle,
          message: finalCopy?.message ?? docuTrackerApproveContinueMessage,
          confirmLabel:
              finalCopy?.confirmLabel ?? docuTrackerApproveContinueLabel,
        );
        if (!confirmed || !mounted) return;
      } else {
        final confirmed = await _confirmWorkflowAction(
          title: docuTrackerForwardConfirmTitle,
          message: docuTrackerForwardConfirmMessage,
          confirmLabel: docuTrackerForwardConfirmLabel,
        );
        if (!confirmed || !mounted) return;
      }

      final trimmedRemarks = _remarkController.text.trim();
      final ok = approve
          ? await provider.approveDocument(
              doc,
              actionBy: userId,
              remarks: _remarkController.text,
              signature: signature,
              workflowLockHeld: true,
            )
          : await provider.forwardDocument(
              doc,
              actionBy: userId,
              remarks: trimmedRemarks.isEmpty ? null : trimmedRemarks,
              signature: signature,
              workflowLockHeld: true,
            );
      if (!mounted) return;
      if (ok) {
        await _onWorkflowActionSuccess(
          docuTrackerWorkflowActionMessage(
            action: approve ? 'approve' : 'forward',
            document: _resolveDocForView(provider),
          ),
        );
      } else {
        _showActionError(
          provider,
          fallback: approve
              ? 'Failed to approve document.'
              : 'Failed to forward document.',
        );
      }
    } finally {
      provider.endWorkflowAction(documentId);
    }
  }

  Future<void> _onWorkflowActionSuccess(
    String message, {
    bool leaveScreen = false,
  }) async {
    if (!mounted) return;
    final provider = context.read<DocuTrackerProvider>();
    final auth = context.read<AuthProvider>();
    final docId = widget.document.id;
    if (docId != null && !leaveScreen) {
      final routingView = await DocuTrackerRepository.instance
          .getDocumentRoutingView(docId);
      if (!mounted) return;
      _routingRecords = routingView.routing;
      _typeRequiresRelease = routingView.typeRequiresRelease;
      _viewerOicContext = routingView.viewerOicContext;
      await _refreshEffectivePermissions(
        doc: _resolveDocForView(provider),
        auth: auth,
        isAdmin: widget.isAdmin,
      );
      await _loadSignatureStatus(docId);
    }
    if (!mounted) return;
    setState(() {});
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(message)));
    if (leaveScreen) Navigator.of(context).pop();
  }

  DocuTrackerWorkflowPhase _workflowPhaseFor(
    DocuTrackerDocument doc,
    DocuTrackerProvider provider,
  ) {
    final cfg = _routingConfigFor(provider, doc);
    final steps = (cfg?.steps ?? const <WorkflowStep>[])
        .where((s) => s.enabled)
        .toList();
    final current = doc.currentStep ?? 1;
    String? stepLabel;
    for (final s in steps) {
      if (s.stepOrder == current) {
        stepLabel = s.label;
        break;
      }
    }
    return DocuTrackerWorkflowPhase.forDocument(
      doc: doc,
      totalEnabledSteps: steps.isEmpty ? null : steps.length,
      currentStepLabel: stepLabel,
    );
  }

  Widget _buildWorkflowConfigBanner(String message) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.overduePinkOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
        border: Border.all(
          color: DocuTrackerTokens.overdueAccent.withValues(alpha: 0.35),
        ),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            Icons.account_tree_outlined,
            color: DocuTrackerTokens.terracotta,
            size: 22,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              message,
              style: DocuTrackerTokens.subtitleStyle(context).copyWith(
                color: DocuTrackerTokens.textPrimaryOf(context),
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget? _buildWorkflowGuidance({
    required DocuTrackerDocument doc,
    required String userId,
    required bool showYourTurn,
    required bool isAssignedReviewer,
    List<String> assigneeNames = const [],
  }) {
    final sourceModule = _isLinkedLocator(doc)
        ? 'Locator'
        : docuTrackerSourceModuleLabel(doc.sourceModule);
    if (doc.sourceOnly && sourceModule != null) {
      final rawStatus = doc.sourceStatus?.trim() ?? '';
      final statusText = rawStatus.isEmpty
          ? null
          : docuTrackerLinkedSourceStatusText(
              sourceModule: doc.sourceModule!.trim().toLowerCase(),
              status: rawStatus,
            );
      final nextStep = doc.sourceActionLabel?.trim() ?? '';
      return Padding(
        padding: const EdgeInsets.only(top: 16),
        child: DocuTrackerDetailActionBanner(
          key: const ValueKey('docutracker-source-workflow-banner'),
          title: 'Managed in $sourceModule',
          subtitle: [
            if (statusText != null)
              '$sourceModule status: ${statusText.label}. ${statusText.description}',
            nextStep.isNotEmpty
                ? 'Next step: $nextStep.'
                : 'No action is needed from you in DocuTracker.',
            'Approvals and status changes happen in the $sourceModule module.',
          ].join('\n'),
          icon: Icons.open_in_new_rounded,
        ),
      );
    }
    final terminal =
        doc.status == DocumentStatus.approved ||
        doc.status == DocumentStatus.rejected ||
        doc.status == DocumentStatus.cancelled;
    if (terminal || _permissionsLoading) return null;

    final phase = _workflowPhaseFor(doc, context.read<DocuTrackerProvider>());
    final isWip = DocuTrackerDocumentVisibility.isWorkInProgressDraft(doc);
    final isCreator = doc.createdBy == userId;
    final messages = <String>[];

    if (isWip && isCreator) {
      if (_canSubmitAction) {
        messages.add('Submit this draft to start the approval workflow.');
      } else {
        final exp = _permissionExplanations[DocumentAction.submit.value];
        if (exp != null) {
          messages.add(
            docuTrackerPermissionReasonLabel(
              exp,
              action: DocumentAction.submit,
            ),
          );
        }
      }
    } else if (!showYourTurn) {
      if (assigneeNames.isNotEmpty) {
        messages.add('Waiting on: ${assigneeNames.join(', ')}.');
      } else if (doc.creatorName != null && doc.creatorName!.isNotEmpty) {
        messages.add('With ${doc.creatorName} or the assigned reviewer.');
      } else {
        messages.add('Waiting for the assigned reviewer on this step.');
      }
    }

    if (isAssignedReviewer && !showYourTurn && !_canApproveAction) {
      final exp = _permissionExplanations[DocumentAction.approve.value];
      if (exp != null && !exp.granted) {
        messages.add(
          docuTrackerPermissionReasonLabel(exp, action: DocumentAction.approve),
        );
      }
    }

    if (messages.isEmpty && phase.detail == null) return null;

    final receiptRequired =
        _permissionExplanations[DocumentAction.approve.value]?.reason ==
        'physical_receipt_required';

    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          DocuTrackerDetailActionBanner(
            title: phase.label,
            subtitle: [
              if (phase.detail != null) phase.detail!,
              ...messages,
            ].join('\n'),
            icon: receiptRequired
                ? Icons.pan_tool_outlined
                : Icons.route_rounded,
          ),
          if (receiptRequired) ...[
            const SizedBox(height: 10),
            FilledButton.icon(
              key: const Key('detail-receive-physical'),
              style: DocuTrackerTokens.brandFilledStyle(context),
              onPressed: () async {
                final changed = await openDocuTrackerReceivePhysical(context);
                if (!changed || !mounted) return;
                await _refreshAfterPhysicalReceipt();
              },
              icon: const Icon(Icons.qr_code_scanner_rounded, size: 18),
              label: const Text('Receive Physical'),
            ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_accessError case final message?) {
      return Scaffold(
        appBar: AppBar(title: const Text('Document')),
        body: Center(child: Text(message)),
      );
    }
    final provider = context.watch<DocuTrackerProvider>();
    final auth = context.watch<AuthProvider>();
    final docId = widget.document.id;
    final doc = docId != null ? _resolveDocForView(provider) : widget.document;
    final userId = auth.user?.id ?? '';
    final isPending = doc.status == DocumentStatus.pending;
    final isCreator = doc.createdBy == userId;
    final isWip = DocuTrackerDocumentVisibility.isWorkInProgressDraft(doc);
    final canAct =
        doc.status != DocumentStatus.approved &&
        doc.status != DocumentStatus.rejected &&
        doc.status != DocumentStatus.cancelled;

    final currentStep = doc.currentStep ?? 1;
    final currentRouting = _routingRecords
        .where((r) => r.stepOrder == currentStep)
        .cast<DocumentRoutingRecord?>()
        .firstWhere((_) => true, orElse: () => null);

    // isAssignedReviewer is true when:
    // 1. current_holder matches this user, OR
    // 2. user appears in routing_record_assignees snapshot (primary + backup),
    //    except on department review steps, where only the holder reviews.
    // We gate on !_routingLoading so buttons don't flash-hide before data loads.
    final singleReviewerStep = _isSingleReviewerStep(provider, doc);
    final isAssignedReviewer =
        !_routingLoading &&
        docuTrackerIsCurrentStepReviewer(
          document: doc,
          userId: userId,
          snapshotAssigneeIds: currentRouting?.assigneeIds ?? const [],
          singleReviewerStep: singleReviewerStep,
        );

    final workflowReady = _workflowConfigIssue == null;
    final reassignmentRequired = docuTrackerReassignmentRequired(
      _permissionExplanations,
    );
    final canSubmit =
        workflowReady && canAct && _canSubmitAction && isCreator && isWip;

    // Review actions follow permission-explain. When the server reports
    // reassignment_required, hide actions the backend will reject.
    final canApprove =
        workflowReady &&
        !isPending &&
        canAct &&
        _canApproveAction &&
        !reassignmentRequired;
    final canForward =
        workflowReady &&
        !isPending &&
        canAct &&
        _canForwardAction &&
        !reassignmentRequired;
    final canReject =
        workflowReady &&
        !isPending &&
        canAct &&
        _canRejectAction &&
        !reassignmentRequired;
    final canReturn =
        workflowReady &&
        !isPending &&
        canAct &&
        _canReturnAction &&
        !reassignmentRequired;

    // "Your turn" only when the viewer can actually take a workflow action.
    final showYourTurn =
        canAct &&
        !_permissionsLoading &&
        userId.isNotEmpty &&
        (canSubmit || canApprove || canForward || canReject || canReturn);

    final showActions =
        _shouldShowActionsPanel(
          doc,
          canApprove: canApprove,
          canForward: canForward,
          canReject: canReject,
          canReturn: canReturn,
        ) ||
        canSubmit;

    final isNarrowViewport = MediaQuery.sizeOf(context).width < 600;
    return Scaffold(
      backgroundColor: DocuTrackerTokens.canvasOf(context),
      body: SingleChildScrollView(
        child: DocuTrackerResponsiveBody(
          maxWidth: double.infinity,
          padding: EdgeInsets.symmetric(
            horizontal: isNarrowViewport ? 14 : 28,
            vertical: isNarrowViewport ? 16 : 20,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _buildHeroHeader(
                doc,
                showYourTurn,
                userId: userId,
                isAssignedReviewer: isAssignedReviewer,
                hasActiveAction:
                    showYourTurn ||
                    canSubmit ||
                    canApprove ||
                    canForward ||
                    canReject ||
                    canReturn ||
                    (doc.isAwaitingRelease && doc.viewerCanRelease),
                assigneeNames: _currentReviewerNames(
                  doc,
                  currentRouting,
                  singleReviewerStep: singleReviewerStep,
                ),
              ),
              if (_viewerOicContext != null &&
                  (_viewerOicContext!.isActingAsOic ||
                      _viewerOicContext!.isBlocked)) ...[
                const SizedBox(height: 16),
                DocuTrackerViewerOicBanner(contextData: _viewerOicContext!),
              ],
              if (_workflowConfigIssue != null) ...[
                const SizedBox(height: 16),
                _buildWorkflowConfigBanner(_workflowConfigIssue!),
              ],
              if (provider.error != null) ...[
                const SizedBox(height: 16),
                DocuTrackerErrorBanner(
                  message: provider.error!,
                  onDismiss: () => provider.clearError(),
                ),
              ],
              const SizedBox(height: 24),
              LayoutBuilder(
                builder: (context, constraints) {
                  final isDesktop = constraints.maxWidth > 720;
                  final actionsCard = showActions
                      ? _buildActionsCard(
                          doc,
                          provider,
                          userId,
                          canAct,
                          canSubmit,
                          canApprove: canApprove,
                          canForward: canForward,
                          canReject: canReject,
                          canReturn: canReturn,
                        )
                      : null;

                  final leftColumn = Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (_buildAdminRecoveryCard(doc, provider)
                          case final recoveryCard?)
                        recoveryCard,
                      _buildWorkflowSection(doc, provider, userId),
                      const SizedBox(height: 24),
                      _buildHistorySection(provider, doc, userId),
                    ],
                  );

                  final rightColumn = Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (actionsCard != null) ...[
                        actionsCard,
                        const SizedBox(height: 20),
                      ],
                      if (doc.isExternalRegistration) ...[
                        DocuTrackerDetailSectionCard(
                          icon: Icons.fact_check_outlined,
                          title: 'Registered document details',
                          subtitle:
                              'Captured at registration. Original content is preserved.',
                          child: DocuTrackerPhysicalVerificationSummary(
                            trackingNumber: doc.documentNumber ?? '',
                            title: doc.title,
                            officialDocumentNumber: doc.officialDocumentNumber,
                            documentFormat: doc.documentFormat,
                            originalDocumentDate: doc.originalDocumentDate,
                            pageCount: doc.physicalPageCount,
                            physicalCondition: doc.physicalCondition,
                            physicalConditionNotes: doc.physicalConditionNotes,
                            supportingAttachmentsSummary:
                                doc.supportingAttachmentsSummary,
                            hasReferenceAttachment: (doc.filePath ?? '')
                                .trim()
                                .isNotEmpty,
                            referenceFileName: doc.fileName,
                            extraItems: [
                              if ((doc.originatingDepartmentName ?? '')
                                  .trim()
                                  .isNotEmpty)
                                (
                                  label: 'Originating office',
                                  value: doc.originatingDepartmentName!.trim(),
                                ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 20),
                      ],
                      if (!doc.sourceOnly)
                        DocuTrackerPhysicalCustodyCard(
                          key: ValueKey(
                            'custody-${doc.id}-$_custodyRefreshSeed',
                          ),
                          documentId: doc.id,
                          margin: const EdgeInsets.only(bottom: 20),
                          onReceiptChanged: _refreshAfterPhysicalReceipt,
                        ),
                      if (doc.releaseRequired) ...[
                        _buildReleaseSection(doc),
                        const SizedBox(height: 20),
                      ],
                      if (_isLinkedLeave(doc)) ...[
                        _buildLinkedLeaveSection(doc, userId),
                        const SizedBox(height: 20),
                      ],
                      if (_isLinkedLocator(doc)) ...[
                        _buildLinkedLocatorSection(doc),
                        const SizedBox(height: 20),
                      ],
                      if (!_isLinkedLocator(doc)) _buildAttachmentSection(doc),
                      const SizedBox(height: 20),
                      _buildDocumentInfoSection(doc),
                    ],
                  );

                  if (isDesktop) {
                    if (constraints.maxWidth >= 1200) {
                      final rightWidth = constraints.maxWidth >= 1520
                          ? 480.0
                          : 420.0;
                      return Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(child: leftColumn),
                          const SizedBox(width: 24),
                          SizedBox(width: rightWidth, child: rightColumn),
                        ],
                      );
                    }
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(flex: 7, child: leftColumn),
                        const SizedBox(width: 24),
                        Expanded(flex: 4, child: rightColumn),
                      ],
                    );
                  }

                  return Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (actionsCard != null) ...[
                        actionsCard,
                        const SizedBox(height: 20),
                      ],
                      if (doc.isExternalRegistration) ...[
                        DocuTrackerDetailSectionCard(
                          icon: Icons.fact_check_outlined,
                          title: 'Registered document details',
                          subtitle:
                              'Captured at registration. Original content is preserved.',
                          child: DocuTrackerPhysicalVerificationSummary(
                            trackingNumber: doc.documentNumber ?? '',
                            title: doc.title,
                            officialDocumentNumber: doc.officialDocumentNumber,
                            documentFormat: doc.documentFormat,
                            originalDocumentDate: doc.originalDocumentDate,
                            pageCount: doc.physicalPageCount,
                            physicalCondition: doc.physicalCondition,
                            physicalConditionNotes: doc.physicalConditionNotes,
                            supportingAttachmentsSummary:
                                doc.supportingAttachmentsSummary,
                            hasReferenceAttachment: (doc.filePath ?? '')
                                .trim()
                                .isNotEmpty,
                            referenceFileName: doc.fileName,
                            extraItems: [
                              if ((doc.originatingDepartmentName ?? '')
                                  .trim()
                                  .isNotEmpty)
                                (
                                  label: 'Originating office',
                                  value: doc.originatingDepartmentName!.trim(),
                                ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 20),
                      ],
                      if (!doc.sourceOnly)
                        DocuTrackerPhysicalCustodyCard(
                          key: ValueKey(
                            'custody-mobile-${doc.id}-$_custodyRefreshSeed',
                          ),
                          documentId: doc.id,
                          margin: const EdgeInsets.only(bottom: 20),
                          onReceiptChanged: _refreshAfterPhysicalReceipt,
                        ),
                      if (_buildAdminRecoveryCard(doc, provider)
                          case final recoveryCard?)
                        recoveryCard,
                      _buildWorkflowSection(doc, provider, userId),
                      const SizedBox(height: 20),
                      if (doc.releaseRequired) ...[
                        _buildReleaseSection(doc),
                        const SizedBox(height: 20),
                      ],
                      if (_isLinkedLeave(doc)) ...[
                        _buildLinkedLeaveSection(doc, userId),
                        const SizedBox(height: 20),
                      ],
                      if (_isLinkedLocator(doc)) ...[
                        _buildLinkedLocatorSection(doc),
                        const SizedBox(height: 20),
                      ],
                      if (!_isLinkedLocator(doc)) _buildAttachmentSection(doc),
                      const SizedBox(height: 20),
                      _buildDocumentInfoSection(doc),
                      const SizedBox(height: 20),
                      _buildHistorySection(provider, doc, userId),
                    ],
                  );
                },
              ),
              const SizedBox(height: 32),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildHeroHeader(
    DocuTrackerDocument doc,
    bool showYourTurn, {
    required String userId,
    required bool isAssignedReviewer,
    bool hasActiveAction = false,
    List<String> assigneeNames = const [],
  }) {
    final typeName = documentTypeFromString(doc.documentType).displayName;
    final isDraft = DocuTrackerDocumentVisibility.isWorkInProgressDraft(doc);
    final isTerminal =
        doc.status == DocumentStatus.approved ||
        doc.status == DocumentStatus.rejected ||
        doc.status == DocumentStatus.cancelled;
    final currentStepValue = switch (doc.status) {
      DocumentStatus.approved =>
        doc.isReleased
            ? 'Released'
            : doc.isAwaitingRelease
            ? 'Approved · Awaiting release'
            : 'Completed at Step ${doc.currentStep ?? 1}',
      DocumentStatus.rejected => 'Stopped at Step ${doc.currentStep ?? 1}',
      DocumentStatus.cancelled => 'Cancelled',
      DocumentStatus.returned => 'Returned to Step ${doc.currentStep ?? 1}',
      _ => isDraft ? 'Not submitted' : 'Step ${doc.currentStep ?? 1}',
    };
    final currentAssigneeValue = isTerminal
        ? 'No active assignee'
        : doc.assigneeName?.trim().isNotEmpty == true
        ? doc.assigneeName!.trim()
        : (isDraft ? 'Not submitted' : 'Unassigned');
    final backupNames = isTerminal
        ? const <String>[]
        : assigneeNames
              .where(
                (name) => name.trim().isNotEmpty && name != doc.assigneeName,
              )
              .toList();
    final phase = _workflowPhaseFor(doc, context.read<DocuTrackerProvider>());
    final guidance = _buildWorkflowGuidance(
      doc: doc,
      userId: userId,
      showYourTurn: showYourTurn,
      isAssignedReviewer: isAssignedReviewer,
      assigneeNames: assigneeNames,
    );

    final sourceModuleLabel = doc.sourceOnly
        ? _isLinkedLocator(doc)
              ? 'Locator'
              : docuTrackerSourceModuleLabel(doc.sourceModule)
        : null;
    final sourceRawStatus = doc.sourceStatus?.trim() ?? '';
    final sourceStatusText =
        sourceModuleLabel == null || sourceRawStatus.isEmpty
        ? null
        : docuTrackerLinkedSourceStatusText(
            sourceModule: doc.sourceModule!.trim().toLowerCase(),
            status: sourceRawStatus,
          );

    String deadlineLabel = '';
    Color deadlineColor = const Color(0xFF6B7280);
    IconData deadlineIcon = Icons.schedule_rounded;
    if (sourceModuleLabel != null) {
      // RSP/L&D records have no DocuTracker deadline; their module owns timing.
    } else if (doc.deadlineTime == null &&
        doc.status == DocumentStatus.pending) {
      deadlineLabel = 'Awaiting submission';
      deadlineColor = const Color(0xFF9CA3AF);
      deadlineIcon = Icons.edit_note_rounded;
    } else if (doc.deadlineTime != null &&
        doc.status != DocumentStatus.approved &&
        doc.status != DocumentStatus.rejected) {
      final diff = doc.deadlineTime!.difference(DateTime.now());
      if (diff.isNegative) {
        deadlineLabel = 'Overdue';
        deadlineColor = const Color(0xFFDC2626);
        deadlineIcon = Icons.warning_amber_rounded;
      } else {
        final d = diff.inDays;
        final h = diff.inHours % 24;
        deadlineLabel = d > 0
            ? '$d days left'
            : (h > 0
                  ? '${diff.inHours}h left'
                  : '${diff.inMinutes % 60}m left');
        if (diff.inHours < 24) {
          deadlineColor = const Color(0xFFEA580C);
        }
      }
    }
    deadlineColor = DocuTrackerTokens.toneOf(context, deadlineColor);

    final provider = context.read<DocuTrackerProvider>();
    final currentStep = doc.currentStep ?? 1;
    final currentStepLabel =
        (_routingConfigFor(provider, doc)?.steps ?? const <WorkflowStep>[])
            .where((s) => s.enabled && s.stepOrder == currentStep)
            .map((s) => s.label?.trim() ?? '')
            .firstWhere((label) => label.isNotEmpty, orElse: () => '');
    final stepValue = !isDraft && !isTerminal && currentStepLabel.isNotEmpty
        ? '$currentStep. $currentStepLabel'
        : currentStepValue;
    final stepSub = isDraft
        ? 'Draft stage'
        : doc.isReleased
        ? 'Approved'
        : doc.isAwaitingRelease
        ? 'Approval complete'
        : isTerminal
        ? doc.status.displayName
        : phase.label;
    final creatorName = doc.creatorName?.trim().isNotEmpty == true
        ? doc.creatorName!.trim()
        : null;
    final assigneeValue = isDraft
        ? (creatorName ?? currentAssigneeValue)
        : currentAssigneeValue;
    final assigneeSub = isDraft
        ? 'Document owner'
        : doc.isReleased
        ? 'Released'
        : doc.isAwaitingRelease
        ? 'Awaiting release'
        : backupNames.isNotEmpty
        ? 'Backup: ${backupNames.join(', ')}'
        : (isTerminal ? 'Workflow finished' : 'Current reviewer');
    final lastSaved = doc.updatedAt ?? doc.createdAt;
    final versionSub = doc.workflowVersion == null
        ? ''
        : 'Workflow version ${doc.workflowVersion}${isDraft ? ' (Draft)' : ''}';
    final busy = provider.loading;

    final actionButtons = Wrap(
      spacing: 8,
      runSpacing: 8,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        if (!doc.sourceOnly)
          OutlinedButton.icon(
            key: const ValueKey('docutracker-detail-preview'),
            onPressed: busy ? null : () => _openPrimaryDocument(doc),
            icon: const Icon(Icons.visibility_outlined, size: 18),
            label: const Text('Preview'),
            style: DocuTrackerStyles.outlinedButtonStyle(context),
          ),
        if (DocuTrackerDocumentVisibility.canDeleteDraft(
          doc,
          userId: userId,
          isAdmin: widget.isAdmin,
        ))
          OutlinedButton.icon(
            key: const ValueKey('docutracker-detail-delete-draft'),
            onPressed: busy
                ? null
                : () async {
                    final deleted = await confirmDeleteDocuTrackerDraft(
                      context,
                      doc,
                    );
                    if (!deleted || !mounted) return;
                    Navigator.of(context).pop();
                  },
            icon: const Icon(Icons.delete_outline_rounded, size: 18),
            label: const Text('Delete draft'),
            style: DocuTrackerStyles.outlinedButtonStyle(context),
          ),
        FilledButton.icon(
          onPressed: busy ? null : () => _openPrimaryDocument(doc),
          icon: const Icon(Icons.article_rounded, size: 19),
          label: Text(
            doc.sourceOnly ? 'Open Source Document' : 'Open Document',
          ),
          style: DocuTrackerStyles.primaryBrandButtonStyle(context),
        ),
      ],
    );

    final titleBlock = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            DocuTrackerDetailTag(label: typeName.toUpperCase()),
            if (doc.documentNumber != null)
              DocuTrackerDetailTag(label: doc.documentNumber!),
            DocuTrackerStatusBadge(
              status: doc.status,
              compact: true,
              dotStyle: true,
              label: doc.status == DocumentStatus.pending && isDraft
                  ? 'Draft'
                  : docuTrackerReleaseBadgeLabel(doc) ??
                        docuTrackerSourceBadgeLabel(doc),
            ),
            if (deadlineLabel.isNotEmpty)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: deadlineColor.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(
                    color: deadlineColor.withValues(alpha: 0.25),
                  ),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(deadlineIcon, size: 12, color: deadlineColor),
                    const SizedBox(width: 4),
                    Text(
                      deadlineLabel,
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        color: deadlineColor,
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
        const SizedBox(height: 12),
        Text(
          doc.title,
          style: TextStyle(
            fontSize: 23,
            fontWeight: FontWeight.w800,
            color: DocuTrackerTokens.textPrimaryOf(context),
            height: 1.18,
            letterSpacing: -0.4,
          ),
        ),
        if (creatorName != null) ...[
          const SizedBox(height: 6),
          Text(
            'Initiated by $creatorName',
            style: DocuTrackerTokens.subtitleStyle(context),
          ),
        ],
      ],
    );

    final sourceNextStep = doc.sourceActionLabel?.trim() ?? '';
    final summaryCells = <Widget>[
      _HeroSummaryCell(
        label: sourceModuleLabel == null
            ? 'CURRENT STEP'
            : '$sourceModuleLabel STATUS',
        value: sourceModuleLabel == null
            ? stepValue
            : sourceStatusText?.label ?? 'Not available',
        sub: sourceModuleLabel == null
            ? stepSub
            : 'Managed in $sourceModuleLabel',
        leading: Container(
          width: 8,
          height: 8,
          decoration: const BoxDecoration(
            color: DocuTrackerTokens.brand,
            shape: BoxShape.circle,
          ),
        ),
      ),
      if (sourceModuleLabel != null)
        _HeroSummaryCell(
          label: 'NEXT STEP',
          value: sourceNextStep.isEmpty
              ? 'No action needed in DocuTracker'
              : sourceNextStep,
          sub: 'Done in the $sourceModuleLabel module',
        )
      else ...[
        _HeroSummaryCell(
          label: 'PRIMARY ASSIGNEE',
          value: assigneeValue,
          sub: assigneeSub,
          leading: CircleAvatar(
            radius: 11,
            backgroundColor: DocuTrackerTokens.brandSoftOf(context),
            child: Text(
              _getInitials(assigneeValue),
              style: const TextStyle(
                fontSize: 9,
                fontWeight: FontWeight.w800,
                color: DocuTrackerTokens.brand,
              ),
            ),
          ),
        ),
        _HeroSummaryCell(
          label: 'TARGET DEADLINE',
          value: doc.deadlineTime == null
              ? 'No deadline'
              : _formatDateTime(doc.deadlineTime!),
          sub: deadlineLabel,
          subColor: deadlineLabel.isEmpty ? null : deadlineColor,
        ),
      ],
      _HeroSummaryCell(
        label: 'LAST SAVED',
        value: lastSaved == null ? 'Not available' : _formatDateTime(lastSaved),
        sub: versionSub,
      ),
    ];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          key: const ValueKey('docutracker-detail-breadcrumbs'),
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 8,
          runSpacing: 4,
          children: [
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(
                foregroundColor: DocuTrackerTokens.textPrimaryOf(context),
                backgroundColor: DocuTrackerTokens.surfaceOf(context),
                side: BorderSide(
                  color: DocuTrackerTokens.borderStrongOf(context),
                ),
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 8,
                ),
                visualDensity: VisualDensity.compact,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(
                    DocuTrackerTokens.radiusSm,
                  ),
                ),
              ),
              onPressed: () => Navigator.of(context).pop(),
              icon: const Icon(Icons.arrow_back_rounded, size: 16),
              label: const Text(
                'Back to documents',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
              ),
            ),
            Text(
              '/',
              style: TextStyle(
                color: DocuTrackerTokens.borderStrongOf(context),
              ),
            ),
            Text(
              typeName,
              style: TextStyle(
                color: DocuTrackerTokens.textMutedOf(context),
                fontSize: 13,
              ),
            ),
            if (doc.documentNumber != null) ...[
              Text(
                '/',
                style: TextStyle(
                  color: DocuTrackerTokens.borderStrongOf(context),
                ),
              ),
              DocuTrackerDetailTag(label: doc.documentNumber!),
            ],
          ],
        ),
        const SizedBox(height: 16),
        if (docuTrackerNativeContentLockMessage(doc)
            case final lockMessage?) ...[
          DocuTrackerContentLockBanner(message: lockMessage),
          const SizedBox(height: 16),
        ],
        Container(
          width: double.infinity,
          padding: const EdgeInsets.all(24),
          decoration: DocuTrackerTokens.cardDecoration(context: context),
          child: LayoutBuilder(
            builder: (context, constraints) {
              final wide = constraints.maxWidth >= 720;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (wide)
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(child: titleBlock),
                        const SizedBox(width: 16),
                        actionButtons,
                      ],
                    )
                  else ...[
                    titleBlock,
                    const SizedBox(height: 14),
                    actionButtons,
                  ],
                  const SizedBox(height: 20),
                  if (constraints.maxWidth >= 900)
                    IntrinsicHeight(
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          for (var i = 0; i < summaryCells.length; i++) ...[
                            if (i > 0) const SizedBox(width: 12),
                            Expanded(child: summaryCells[i]),
                          ],
                        ],
                      ),
                    )
                  else
                    Wrap(
                      spacing: 12,
                      runSpacing: 12,
                      children: [
                        for (final cell in summaryCells)
                          SizedBox(
                            width: wide
                                ? (constraints.maxWidth - 12) / 2
                                : constraints.maxWidth,
                            child: cell,
                          ),
                      ],
                    ),
                ],
              );
            },
          ),
        ),
        if (doc.status == DocumentStatus.returned && !doc.sourceOnly) ...[
          const SizedBox(height: 16),
          DocuTrackerReturnedInfoCard(
            returnEntry: docuTrackerLatestReturnEntry(
              provider.documentHistory.where((e) => e.documentId == doc.id),
            ),
            returnedTo: doc.assigneeName,
            currentStep: currentStepLabel.isNotEmpty
                ? 'Step $currentStep - $currentStepLabel'
                : 'Step $currentStep',
            nextAction: docuTrackerReturnedNextAction(
              isResponsibleReviewer: isAssignedReviewer,
              isCreator: doc.createdBy == userId,
            ),
          ),
        ],
        if (doc.status == DocumentStatus.approved ||
            doc.status == DocumentStatus.rejected) ...[
          const SizedBox(height: 16),
          DocuTrackerStyles.stateMessage(
            icon: doc.status == DocumentStatus.approved
                ? Icons.verified_rounded
                : Icons.gpp_bad_rounded,
            color: DocuTrackerTokens.toneOf(
              context,
              doc.status == DocumentStatus.approved
                  ? const Color(0xFF047857)
                  : const Color(0xFFB91C1C),
            ),
            message: doc.status == DocumentStatus.approved
                ? docuTrackerApprovedWorkflowMessage(doc)
                : 'This document was rejected and cannot move forward.',
            detail: doc.status == DocumentStatus.approved
                ? docuTrackerApprovedWorkflowDetail(doc)
                : null,
          ),
        ],
        if (showYourTurn) ...[
          const SizedBox(height: 20),
          DocuTrackerDetailActionBanner(
            title: 'Action required: Your turn',
            subtitle: phase.detail != null
                ? 'You are the assigned reviewer for this step. ${phase.detail}'
                : 'You are the assigned reviewer — submit your decision or add a remark.',
          ),
        ] else if (docuTrackerShowReleasedViewOnlyMessage(
          document: doc,
          userId: userId,
          hasActiveAction: hasActiveAction || isAssignedReviewer,
        )) ...[
          const SizedBox(height: 20),
          const DocuTrackerDetailActionBanner(
            key: ValueKey('docutracker-released-view-only-banner'),
            title: 'Released to your department — view only',
            subtitle:
                'You can view this released document, but no action is required from you.',
            icon: Icons.visibility_outlined,
          ),
        ] else if (guidance != null)
          guidance,
      ],
    );
  }

  Future<void> _loadPinnedWorkflow(DocuTrackerDocument doc) async {
    final version = doc.workflowVersion;
    if (version == null) {
      if (mounted) setState(() => _documentWorkflow = null);
      return;
    }
    try {
      final config = await DocuTrackerRepository.instance
          .getRoutingConfigVersion(
            documentType: doc.documentType,
            version: version,
          );
      if (!mounted) return;
      setState(() => _documentWorkflow = config);
    } catch (_) {
      if (mounted) setState(() => _documentWorkflow = null);
    }
  }

  DocumentRoutingConfig? _routingConfigFor(
    DocuTrackerProvider provider,
    DocuTrackerDocument doc,
  ) {
    final dt = documentTypeFromString(doc.documentType);
    if (doc.workflowVersion != null) {
      final pinned = _documentWorkflow;
      if (pinned != null &&
          pinned.version == doc.workflowVersion &&
          pinned.documentType.value == dt.value) {
        return pinned;
      }
      return null;
    }
    final fromProvider = provider.getRoutingConfigForType(dt);
    if (fromProvider != null) return fromProvider;
    for (final c in DocumentRoutingConfig.defaults) {
      if (c.documentType == dt) return c;
    }
    return null;
  }

  bool _isSingleReviewerStep(
    DocuTrackerProvider provider,
    DocuTrackerDocument doc,
  ) => docuTrackerIsSingleReviewerStep(
    _routingConfigFor(provider, doc),
    doc.currentStep ?? 1,
  );

  /// Department review steps show only the persisted holder; older routing
  /// snapshots may still list backups who are not active reviewers.
  List<String> _currentReviewerNames(
    DocuTrackerDocument doc,
    DocumentRoutingRecord? currentRouting, {
    required bool singleReviewerStep,
  }) {
    if (!singleReviewerStep) return currentRouting?.assigneeNames ?? const [];
    final holderName = doc.assigneeName?.trim();
    return holderName == null || holderName.isEmpty ? const [] : [holderName];
  }

  bool _shouldShowActionsPanel(
    DocuTrackerDocument doc, {
    required bool canApprove,
    required bool canForward,
    required bool canReject,
    required bool canReturn,
  }) {
    if (_permissionsLoading) return false;
    final quickAccess =
        (_canEdit &&
            DocuTrackerDocumentVisibility.isWorkInProgressDraft(doc)) ||
        _canDownloadAttachment;
    final terminal =
        doc.status == DocumentStatus.approved ||
        doc.status == DocumentStatus.rejected;
    if (terminal) return _canDownloadAttachment;
    return canApprove || canReject || canReturn || canForward || quickAccess;
  }

  Widget _buildReleaseSection(DocuTrackerDocument doc) {
    return DocuTrackerReleaseSection(
      document: doc,
      onRelease: doc.isAwaitingRelease && doc.viewerCanRelease
          ? () => _releaseDocument(doc)
          : null,
    );
  }

  Future<void> _releaseDocument(DocuTrackerDocument doc) async {
    final provider = context.read<DocuTrackerProvider>();
    final released = await showDocuTrackerReleaseDialog(context, document: doc);
    if (released == null || !mounted || doc.id == null) return;
    await provider.refreshDocument(doc.id!, reloadHistory: true);
    if (!mounted) return;
    final department = released.releasedToDepartmentName;
    _onWorkflowActionSuccess(
      department == null ? 'Document released' : 'Released to $department',
      leaveScreen: true,
    );
  }

  Widget _buildAttachmentSection(DocuTrackerDocument doc) {
    if (_permissionsLoading) return const SizedBox.shrink();
    return DocuTrackerDocumentAttachmentPanel(
      document: doc,
      canDownload: _canDownloadAttachment,
      canModify: _canModifyAttachment,
    );
  }

  Future<void> _tightenClassification(DocuTrackerDocument doc) async {
    final current = doc.classification;
    final documentId = doc.id;
    if (current == null ||
        documentId == null ||
        !doc.viewerCanEditClassification) {
      return;
    }
    final provider = context.read<DocuTrackerProvider>();
    var selected = current;
    var reason = '';
    final accepted = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: const Text('Tighten classification'),
          content: SizedBox(
            width: 360,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                DocuTrackerClassificationSelector(
                  value: selected,
                  minimum: current,
                  onChanged: (level) => setDialogState(() => selected = level),
                ),
                const SizedBox(height: 12),
                TextField(
                  maxLength: 300,
                  decoration: const InputDecoration(labelText: 'Reason'),
                  onChanged: (value) =>
                      setDialogState(() => reason = value.trim()),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: selected == current || reason.isEmpty
                  ? null
                  : () => Navigator.pop(dialogContext, true),
              child: const Text('Save'),
            ),
          ],
        ),
      ),
    );
    if (accepted != true || !mounted) return;
    final updated = await provider.updateDocumentMetadata(
      documentId: documentId,
      classification: selected,
      classificationReason: reason,
    );
    if (!mounted) return;
    if (updated == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(provider.error ?? 'Could not change classification.'),
        ),
      );
      return;
    }
    final view = await DocuTrackerRepository.instance.getDocumentRoutingView(
      documentId,
    );
    if (!mounted) return;
    setState(() {
      _authorizedDocument = view.document ?? updated;
      if (view.accessDenied) {
        _accessError = 'You no longer have access to this document.';
      }
    });
  }

  Widget _buildDocumentInfoSection(DocuTrackerDocument doc) {
    return DocuTrackerDetailSectionCard(
      icon: Icons.description_outlined,
      title: 'Document Details',
      subtitle: 'Reference and audit metadata',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _InfoRow(label: 'Reference', value: doc.documentNumber ?? '—'),
          _InfoRow(
            label: 'Type',
            value: documentTypeFromString(doc.documentType).displayName,
          ),
          if (!doc.sourceOnly && doc.classification != null)
            Wrap(
              spacing: 12,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                DocuTrackerClassificationLabel(doc.classification!),
                if (doc.viewerCanEditClassification)
                  TextButton(
                    onPressed: () => _tightenClassification(doc),
                    child: const Text('Change classification'),
                  )
                else if (!DocuTrackerDocumentVisibility.isWorkInProgressDraft(
                  doc,
                ))
                  Text(
                    'Locked after submission',
                    style: Theme.of(context).textTheme.labelSmall,
                  ),
              ],
            ),
          _InfoRow(
            label: 'Sender',
            value: doc.creatorName ?? doc.createdBy ?? '—',
          ),
          _InfoRow(
            label: 'Created',
            value: doc.createdAt != null
                ? _formatDateTime(doc.createdAt!)
                : '—',
          ),
          if (doc.workflowVersion != null)
            _InfoRow(label: 'Version', value: '${doc.workflowVersion}'),
          if (doc.description != null && doc.description!.isNotEmpty) ...[
            const SizedBox(height: 16),
            Text(
              'DESCRIPTION',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.6,
                color: DocuTrackerTokens.textMutedOf(context),
              ),
            ),
            const SizedBox(height: 8),
            DocuTrackerPeachDashedBox(
              padding: const EdgeInsets.all(14),
              child: SelectableText(
                doc.description!,
                style: TextStyle(
                  fontSize: 14,
                  height: 1.4,
                  color: DocuTrackerTokens.textPrimaryOf(context),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  void _showWorkflowMapDialog(List<DocuTrackerStepProgress> progress) {
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Workflow map'),
        content: SizedBox(
          width: 420,
          child: SingleChildScrollView(
            child: DocuTrackerWorkflowMapList(progress: progress),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }

  Widget? _buildAdminRecoveryCard(
    DocuTrackerDocument doc,
    DocuTrackerProvider provider,
  ) {
    if (!docuTrackerShowAdminRecoveryNotice(doc)) return null;
    final currentStep = doc.currentStep ?? 1;
    final stepName =
        (_routingConfigFor(provider, doc)?.steps ?? const <WorkflowStep>[])
            .where((step) => step.enabled && step.stepOrder == currentStep)
            .map((step) => step.label?.trim() ?? '')
            .firstWhere((label) => label.isNotEmpty, orElse: () => '');
    final reviewer = doc.assigneeName?.trim();
    final workflowBlocked = docuTrackerReassignmentRequired(
      _permissionExplanations,
    );
    return Padding(
      padding: const EdgeInsets.only(bottom: 24),
      child: DocuTrackerAdminRecoveryCard(
        showAction: docuTrackerShowAdminRecoveryAction(
          doc: doc,
          isAdmin: widget.isAdmin,
        ),
        documentNumber: doc.documentNumber?.trim() ?? '',
        documentTitle: doc.title,
        stepLabel: stepName.isEmpty
            ? 'Step $currentStep'
            : 'Step $currentStep · $stepName',
        currentReviewer: reviewer == null || reviewer.isEmpty
            ? 'Unassigned'
            : reviewer,
        body: docuTrackerAdminRecoveryBody(workflowBlocked: workflowBlocked),
        reason: docuTrackerAdminRecoveryReason(
          provider.documentHistory.where((entry) => entry.documentId == doc.id),
        ),
        loadOptions: () => _loadRecoveryOptions(doc),
        onSubmit: (candidate, remarks) =>
            _submitRecovery(doc, candidate, remarks),
      ),
    );
  }

  Future<DocuTrackerRecoveryOptions> _loadRecoveryOptions(
    DocuTrackerDocument doc,
  ) async {
    final documentId = doc.id?.trim() ?? '';
    if (documentId.isEmpty) {
      return const DocuTrackerRecoveryOptions(
        candidates: [],
        message: 'This document cannot be recovered.',
      );
    }
    final result = await DocuTrackerRepository.instance.getRecoveryCandidates(
      documentId,
    );
    return switch (result) {
      DocuTrackerFailure(:final message) => DocuTrackerRecoveryOptions(
        candidates: const [],
        message: message.isEmpty
            ? 'Eligible reviewers could not be loaded.'
            : message,
      ),
      DocuTrackerSuccess(:final value) => docuTrackerRecoveryOptionsFromJson(
        value,
      ),
    };
  }

  Future<String?> _submitRecovery(
    DocuTrackerDocument doc,
    DocuTrackerRecoveryCandidate candidate,
    String remarks,
  ) async {
    final documentId = doc.id?.trim() ?? '';
    if (documentId.isEmpty) return 'This document cannot be recovered.';
    final provider = context.read<DocuTrackerProvider>();
    final error = await provider.recoverDocumentAssignment(
      documentId: documentId,
      assigneeId: candidate.userId,
      remarks: remarks,
    );
    if (error != null) {
      if (!mounted) return error;
      try {
        await provider.refreshDocument(documentId, reloadHistory: true);
        if (!mounted) return error;
        _routingRecords = await DocuTrackerRepository.instance
            .getDocumentRoutingRecords(documentId);
      } catch (_) {
        // The dialog still shows the recovery error and reloads candidates.
      }
      if (mounted) setState(() {});
      return error;
    }
    if (!mounted) return null;
    final auth = context.read<AuthProvider>();
    final isAdmin = widget.isAdmin;
    try {
      _routingRecords = await DocuTrackerRepository.instance
          .getDocumentRoutingRecords(documentId);
      if (!mounted) return null;
      await _refreshEffectivePermissions(
        doc: _resolveDocForView(provider),
        auth: auth,
        isAdmin: isAdmin,
      );
    } catch (refreshError) {
      if (!mounted) return null;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Assignment recovered, but the workflow view could not refresh: $refreshError',
          ),
        ),
      );
    }
    if (mounted) setState(() {});
    return null;
  }

  Widget _buildWorkflowSection(
    DocuTrackerDocument doc,
    DocuTrackerProvider provider,
    String currentUserId,
  ) {
    if (_usesLinkedDtrWorkflow(doc)) {
      return _buildLinkedDtrWorkflowSection(currentUserId);
    }
    final cfg = _routingConfigFor(provider, doc);
    final steps =
        (cfg?.steps ?? const <WorkflowStep>[]).where((s) => s.enabled).toList()
          ..sort((a, b) => a.stepOrder.compareTo(b.stepOrder));
    final current = doc.currentStep ?? 1;
    final currentRouting = _routingRecords
        .where((r) => r.stepOrder == current)
        .cast<DocumentRoutingRecord?>()
        .firstWhere((_) => true, orElse: () => null);
    final singleReviewerStep = _isSingleReviewerStep(provider, doc);
    final assigneeNames = _currentReviewerNames(
      doc,
      currentRouting,
      singleReviewerStep: singleReviewerStep,
    );
    // Same logic as the build() permission gate.
    final isAssignedReviewer =
        !_routingLoading &&
        docuTrackerIsCurrentStepReviewer(
          document: doc,
          userId: currentUserId,
          snapshotAssigneeIds: currentRouting?.assigneeIds ?? const [],
          singleReviewerStep: singleReviewerStep,
        );
    final progress = docuTrackerWorkflowProgress(
      doc: doc,
      steps: steps,
      history: provider.documentHistory,
      currentReviewerName: doc.assigneeName,
    );

    return DocuTrackerDetailSectionCard(
      icon: Icons.account_tree_outlined,
      title: 'Workflow & Routing',
      subtitle: 'Recorded progress for each workflow step',
      trailing: steps.isEmpty
          ? null
          : TextButton(
              onPressed: () => _showWorkflowMapDialog(progress),
              style: TextButton.styleFrom(
                foregroundColor: DocuTrackerTokens.brand,
                textStyle: const TextStyle(
                  fontWeight: FontWeight.w700,
                  fontSize: 13,
                ),
              ),
              child: const Text('View full map'),
            ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (progress.isNotEmpty) ...[
            DocuTrackerWorkflowStepStrip(progress: progress),
            const SizedBox(height: 20),
          ],
          _CurrentAssignmentCard(
            reviewers: assigneeNames,
            youAreAssigned: isAssignedReviewer,
            primaryHolderName: doc.assigneeName,
            primaryHolderId: doc.currentHolderId,
          ),
        ],
      ),
    );
  }

  Widget _buildActionsCard(
    DocuTrackerDocument doc,
    DocuTrackerProvider provider,
    String userId,
    bool canAct,
    bool canSubmit, {
    required bool canApprove,
    required bool canForward,
    required bool canReject,
    required bool canReturn,
  }) {
    final routed = _routingConfigFor(provider, doc);
    final choice = docuTrackerWorkflowStepChoice(
      documentVersion: doc.workflowVersion,
      loadedVersion: routed?.version,
      currentStep: doc.currentStep ?? 1,
      steps: routed?.steps ?? const <WorkflowStep>[],
    );
    final isFinalStep = choice.finalStep;
    final currentStepRequiresSignature = choice.requiresSignature;
    final enabledStepCount = choice.configKnown
        ? (routed?.steps.where((step) => step.enabled).length ?? 0)
        : 0;
    final actionBusy =
        provider.loading || provider.isWorkflowActionLocked(doc.id);
    final sigStatus = _signatureStatus;
    final requiresPhysicalOnlySign =
        sigStatus != null &&
        sigStatus.requiresSignature &&
        !sigStatus.satisfied &&
        sigStatus.supportsPhysical &&
        !sigStatus.supportsInApp;
    final primaryActions = <Widget>[
      if (canAct && canSubmit)
        Tooltip(
          message: 'Submit document to start the workflow',
          child: FilledButton.icon(
            onPressed: actionBusy
                ? null
                : () async {
                    final confirmed = await _confirmWorkflowAction(
                      title: 'Submit draft?',
                      message:
                          'This starts the workflow and sends the document to the first assignee.',
                      confirmLabel: 'Submit Draft',
                    );
                    if (!confirmed || !mounted) return;
                    final ok = await provider.submitDocument(
                      doc,
                      actionBy: userId,
                      remarks: _remarkController.text,
                    );
                    if (!mounted) return;
                    if (ok) {
                      await _onWorkflowActionSuccess(
                        docuTrackerWorkflowActionMessage(
                          action: 'submit',
                          document: _resolveDocForView(provider),
                        ),
                      );
                    } else {
                      _showActionError(
                        provider,
                        fallback: 'Failed to submit document.',
                      );
                    }
                  },
            icon: const Icon(Icons.play_arrow_rounded, size: 20),
            label: const Text('Submit Draft'),
            style: DocuTrackerStyles.primaryBrandButtonStyle(context).copyWith(
              minimumSize: WidgetStateProperty.all(
                const Size(double.infinity, 48),
              ),
              padding: WidgetStateProperty.all(
                const EdgeInsets.symmetric(vertical: 14),
              ),
            ),
          ),
        ),
      if (canAct && canApprove)
        Tooltip(
          message: 'Approve this document to advance workflow',
          child: FilledButton.icon(
            onPressed: actionBusy
                ? null
                : () => requiresPhysicalOnlySign && sigStatus.canSignAndApprove
                      ? _openPhysicalSignDialog(
                          doc: doc,
                          preferredAction: 'approve',
                        )
                      : _runApproveOrForward(
                          doc: doc,
                          provider: provider,
                          userId: userId,
                          approve: true,
                          requiresSignature: currentStepRequiresSignature,
                          isFinalStep: isFinalStep,
                        ),
            icon: const Icon(Icons.check_circle_rounded, size: 18),
            label: Text(
              requiresPhysicalOnlySign && sigStatus.canSignAndApprove
                  ? 'Sign & Approve'
                  : docuTrackerApproveActionLabel(choice),
            ),
            style: DocuTrackerStyles.approveButtonStyle().copyWith(
              padding: WidgetStateProperty.all(
                const EdgeInsets.symmetric(vertical: 14),
              ),
            ),
          ),
        ),
      if (canAct &&
          sigStatus != null &&
          sigStatus.canRecordPhysical &&
          !sigStatus.physicalCompleted)
        OutlinedButton.icon(
          key: const Key('docutracker-detail-physical-sign-btn'),
          onPressed: actionBusy
              ? null
              : () => _openPhysicalSignDialog(
                  doc: doc,
                  preferredAction: sigStatus.canSignAndApprove
                      ? 'approve'
                      : sigStatus.canSignAndForward
                      ? 'forward'
                      : 'standalone',
                ),
          icon: const Icon(Icons.draw_outlined, size: 18),
          label: const Text('Confirm physical signature'),
          style: OutlinedButton.styleFrom(
            foregroundColor: DocuTrackerTokens.brand,
            side: BorderSide(
              color: DocuTrackerTokens.brand.withValues(alpha: 0.45),
            ),
            minimumSize: const Size(double.infinity, 44),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(10),
            ),
          ),
        ),
    ];

    final showForward =
        canAct &&
        docuTrackerShowForward(canForward: canForward, choice: choice);
    final secondaryActions = <Widget>[
      if (showForward)
        Tooltip(
          message: 'Send document to the next recipient',
          child: OutlinedButton.icon(
            onPressed: actionBusy
                ? null
                : () => requiresPhysicalOnlySign && sigStatus.canSignAndForward
                      ? _openPhysicalSignDialog(
                          doc: doc,
                          preferredAction: 'forward',
                        )
                      : _runApproveOrForward(
                          doc: doc,
                          provider: provider,
                          userId: userId,
                          approve: false,
                          requiresSignature: currentStepRequiresSignature,
                          isFinalStep: isFinalStep,
                        ),
            icon: const Icon(Icons.arrow_forward_rounded, size: 18),
            label: Text(
              requiresPhysicalOnlySign && sigStatus.canSignAndForward
                  ? 'Sign & Forward'
                  : 'Forward to Next Step',
            ),
            style: DocuTrackerStyles.secondaryButtonStyle(),
          ),
        ),
      if (canAct && canReturn)
        Tooltip(
          message: docuTrackerReturnTooltip,
          child: OutlinedButton.icon(
            onPressed: actionBusy
                ? null
                : () async {
                    final returnCtrl = TextEditingController();
                    try {
                      await showDialog<void>(
                        context: context,
                        builder: (ctx) => AlertDialog(
                          title: const Text(docuTrackerReturnDialogTitle),
                          content: Column(
                            mainAxisSize: MainAxisSize.min,
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                docuTrackerReturnDialogExplanation,
                                style: DocuTrackerTokens.subtitleStyle(
                                  ctx,
                                ).copyWith(fontSize: 13),
                              ),
                              const SizedBox(height: 12),
                              TextField(
                                controller: returnCtrl,
                                decoration: DocuTrackerStyles.inputDecoration(
                                  context,
                                  docuTrackerReturnReasonLabel,
                                  Icons.reply_rounded,
                                ),
                                maxLines: 3,
                              ),
                            ],
                          ),
                          actions: [
                            OutlinedButton(
                              onPressed: () => Navigator.of(ctx).pop(),
                              style: DocuTrackerStyles.outlinedButtonStyle(
                                context,
                              ),
                              child: const Text('Cancel'),
                            ),
                            FilledButton(
                              onPressed: () async {
                                final remarks = returnCtrl.text.trim();
                                Navigator.of(ctx).pop();
                                final ok = await provider.returnDocument(
                                  doc,
                                  remarks: remarks.isEmpty ? null : remarks,
                                  actionBy: userId,
                                );
                                if (!mounted) return;
                                if (ok) {
                                  await _onWorkflowActionSuccess(
                                    docuTrackerWorkflowActionMessage(
                                      action: 'return',
                                      document: _resolveDocForView(provider),
                                    ),
                                  );
                                } else {
                                  _showActionError(
                                    provider,
                                    fallback: 'Failed to return document.',
                                  );
                                }
                              },
                              style: DocuTrackerStyles.primaryButtonStyle(),
                              child: const Text('Return'),
                            ),
                          ],
                        ),
                      );
                    } finally {
                      returnCtrl.dispose();
                    }
                  },
            icon: const Icon(Icons.undo_rounded, size: 18),
            label: const Text(docuTrackerReturnButtonLabel),
            style: DocuTrackerStyles.warningButtonStyle(),
          ),
        ),
      if (canAct && canReject)
        Tooltip(
          message: 'Terminate document workflow permanently',
          child: FilledButton.icon(
            onPressed: actionBusy
                ? null
                : () async {
                    final rejected = await showDialog<bool>(
                      context: context,
                      barrierDismissible: false,
                      builder: (_) => DocuTrackerRejectDialog(
                        onConfirm: (remarks) async {
                          final ok = await provider.rejectDocument(
                            doc,
                            remarks: remarks,
                            actionBy: userId,
                          );
                          if (!mounted) return false;
                          if (!ok) {
                            _showActionError(
                              provider,
                              fallback: 'Failed to reject document.',
                            );
                          }
                          return ok;
                        },
                      ),
                    );
                    if (!mounted || rejected != true) return;
                    await _onWorkflowActionSuccess(
                      docuTrackerWorkflowActionMessage(
                        action: 'reject',
                        document: _resolveDocForView(provider),
                      ),
                    );
                  },
            icon: const Icon(Icons.cancel_rounded, size: 18),
            label: const Text('Reject and Stop'),
            style: DocuTrackerStyles.destructiveButtonStyle(),
          ),
        ),
    ];

    final isDraft = DocuTrackerDocumentVisibility.isWorkInProgressDraft(doc);
    final showQuickAccess = (_canEdit && isDraft) || _canDownloadAttachment;
    final forwardActions = showForward
        ? secondaryActions.take(1).toList(growable: false)
        : const <Widget>[];
    final moreWorkflowActions = secondaryActions
        .skip(forwardActions.length)
        .toList(growable: false);
    final hasMoreActions = showQuickAccess || moreWorkflowActions.isNotEmpty;

    Widget fullWidth(Widget child) =>
        SizedBox(width: double.infinity, child: child);

    return DocuTrackerDetailSectionCard(
      icon: Icons.touch_app_outlined,
      title: 'Workflow Actions',
      subtitle: 'Available actions for this workflow step',
      trailing: enabledStepCount == 0 || isDraft
          ? null
          : Text(
              'Step ${doc.currentStep ?? 1}/$enabledStepCount',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
                color: DocuTrackerTokens.textMutedOf(context),
              ),
            ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (provider.loading) ...[
            DocuTrackerStyles.stateMessage(
              icon: Icons.hourglass_top_rounded,
              color: DocuTrackerTokens.brand,
              message: 'Processing action… please wait.',
            ),
            const SizedBox(height: 12),
          ],
          if (sigStatus != null &&
              (sigStatus.requiresSignature ||
                  sigStatus.physicalSignatures.isNotEmpty)) ...[
            _DynamicSignatureStatusStrip(
              status: sigStatus,
              onOpenEvidence: (record) =>
                  _openPhysicalSignatureEvidence(doc, record),
            ),
            const SizedBox(height: 12),
          ] else if (canAct &&
              (canApprove || canForward) &&
              currentStepRequiresSignature) ...[
            KeyedSubtree(
              key: const Key('docutracker-detail-signature-required'),
              child: DocuTrackerStyles.stateMessage(
                icon: Icons.draw_outlined,
                color: DocuTrackerTokens.toneOf(
                  context,
                  const Color(0xFF7C3AED),
                ),
                message:
                    'This step requires your signature. Approve or forward '
                    'opens the signature window. The signature is saved only '
                    'when that step moves.',
              ),
            ),
            const SizedBox(height: 12),
          ],
          if (canAct && (canApprove || canForward)) ...[
            TextField(
              controller: _remarkController,
              maxLines: 2,
              decoration: DocuTrackerStyles.inputDecoration(
                context,
                'Optional note for next recipient…',
                Icons.notes_rounded,
              ),
            ),
            const SizedBox(height: 14),
          ],
          for (final w in primaryActions)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: fullWidth(w),
            ),
          for (final w in forwardActions)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: fullWidth(w),
            ),
          if (hasMoreActions)
            ExpansionTile(
              tilePadding: EdgeInsets.zero,
              childrenPadding: const EdgeInsets.only(bottom: 4),
              title: const Text('More'),
              children: [
                if (showQuickAccess)
                  Row(
                    children: [
                      if (_canEdit && isDraft)
                        Expanded(
                          child: _QuickAccessChip(
                            label: 'Edit Draft',
                            icon: Icons.edit_outlined,
                            onTap: actionBusy
                                ? null
                                : () => _showEditDraftDialog(
                                    doc,
                                    provider,
                                    userId,
                                  ),
                          ),
                        ),
                      if (_canEdit && isDraft && _canDownloadAttachment)
                        const SizedBox(width: 8),
                      if (_canDownloadAttachment)
                        Expanded(
                          child: _QuickAccessChip(
                            label: 'Download Attachment',
                            icon: Icons.download_rounded,
                            onTap: actionBusy || doc.filePath == null
                                ? null
                                : () => _downloadAttachment(doc, provider),
                          ),
                        ),
                    ],
                  ),
                for (final w in moreWorkflowActions)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: fullWidth(w),
                  ),
              ],
            ),
        ],
      ),
    );
  }

  Future<bool> _confirmWorkflowAction({
    required String title,
    required String message,
    required String confirmLabel,
  }) async {
    return await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(title),
            content: Text(message),
            actions: [
              OutlinedButton(
                onPressed: () => Navigator.of(ctx).pop(false),
                child: const Text('Cancel'),
              ),
              FilledButton(
                onPressed: () => Navigator.of(ctx).pop(true),
                style: DocuTrackerStyles.primaryBrandButtonStyle(ctx),
                child: Text(confirmLabel),
              ),
            ],
          ),
        ) ??
        false;
  }

  Future<void> _downloadAttachment(
    DocuTrackerDocument doc,
    DocuTrackerProvider provider,
  ) async {
    final docId = doc.id;
    if (docId == null) return;
    try {
      final bytes = await provider.getAttachmentBytes(docId, download: true);
      if (!mounted) return;
      if (bytes == null || bytes.isEmpty) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'The attachment is missing or could not be verified.',
            ),
          ),
        );
        return;
      }
      final name = doc.fileName?.trim().isNotEmpty == true
          ? doc.fileName!.trim()
          : 'document.pdf';
      await openDocuTrackerAttachmentBytes(bytes, name);
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Could not open attachment. $error')),
      );
    }
  }

  void _showEditDraftDialog(
    DocuTrackerDocument doc,
    DocuTrackerProvider provider,
    String userId,
  ) {
    final remarkCtrl = TextEditingController();
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Edit draft'),
        content: SizedBox(
          width: 400,
          child: TextField(
            controller: remarkCtrl,
            autofocus: true,
            maxLines: 4,
            decoration: DocuTrackerStyles.inputDecoration(
              context,
              'Add a note about your draft changes',
              Icons.edit_outlined,
            ),
          ),
        ),
        actions: [
          OutlinedButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () async {
              final remarks = remarkCtrl.text.trim();
              if (remarks.isEmpty) return;
              Navigator.of(ctx).pop();
              final ok = await provider.addRemark(
                doc,
                actorId: userId,
                remarks: remarks,
              );
              if (!mounted) return;
              if (ok) {
                provider.loadDocumentHistory(doc.id!);
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(content: Text('Remark saved to history.')),
                );
              } else {
                _showActionError(provider, fallback: 'Could not save remark.');
              }
            },
            style: DocuTrackerStyles.primaryBrandButtonStyle(ctx),
            child: const Text('Save'),
          ),
        ],
      ),
    ).whenComplete(remarkCtrl.dispose);
  }

  Future<void> _openAllActivities({
    String? documentId,
    List<DocumentHistoryEntry> localEntries = const [],
  }) {
    return showDocuTrackerSlideInPanel<void>(
      context: context,
      title: 'Activity history',
      width: 520,
      child: DocuTrackerActivityHistoryPanel(
        loadPage: documentId == null
            ? null
            : ({required limit, required offset, String? action}) {
                return DocuTrackerRepository.instance.listDocumentHistoryPage(
                  documentId,
                  limit: limit,
                  offset: offset,
                  action: action,
                );
              },
        localEntries: documentId == null ? localEntries : const [],
      ),
    );
  }

  Future<bool> _postNote(
    DocuTrackerProvider provider,
    DocuTrackerDocument doc,
    String userId,
  ) async {
    final remarks = _noteController.text.trim();
    if (remarks.isEmpty || _postingNote) return false;
    setState(() => _postingNote = true);
    final ok = await provider.addRemark(doc, actorId: userId, remarks: remarks);
    if (!mounted) return false;
    setState(() => _postingNote = false);
    if (ok) {
      _noteController.clear();
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Note posted.')));
      provider.loadDocumentHistory(doc.id!);
      return true;
    }
    _showActionError(provider, fallback: 'Failed to post note.');
    return false;
  }

  Widget _buildNoteComposer(
    DocuTrackerProvider provider,
    DocuTrackerDocument doc,
    String userId,
  ) {
    return DocuTrackerInternalNoteComposer(
      controller: _noteController,
      busy: _postingNote || provider.loading,
      onPost: () => _postNote(provider, doc, userId),
    );
  }

  Widget _buildHistorySection(
    DocuTrackerProvider provider,
    DocuTrackerDocument doc,
    String userId,
  ) {
    if (_usesLinkedDtrWorkflow(doc)) {
      return _buildLinkedDtrHistorySection();
    }
    final history = provider.documentHistory;
    final showCount = !_permissionsLoading && _canViewAuditTrail;

    return DocuTrackerDetailSectionCard(
      icon: Icons.history_rounded,
      title: 'Activity & Audit Trail',
      subtitle: 'Document updates, status changes, and decisions in order',
      trailing: showCount
          ? Text(
              '${history.length} ${history.length == 1 ? 'event' : 'events'} logged',
              style: DocuTrackerTokens.metaStyle(context),
            )
          : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (!_permissionsLoading &&
              _canViewAuditTrail &&
              userId.isNotEmpty) ...[
            _buildNoteComposer(provider, doc, userId),
            const SizedBox(height: 16),
          ],
          if (_permissionsLoading)
            const Center(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: CircularProgressIndicator(),
              ),
            )
          else if (!_canViewAuditTrail)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(
                'You do not have access to view this activity.',
                style: TextStyle(
                  color: AppTheme.dashTextSecondaryOf(context),
                  fontSize: 14,
                ),
              ),
            )
          else if (history.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(
                'No history yet.',
                style: TextStyle(
                  color: AppTheme.dashTextSecondaryOf(context),
                  fontSize: 14,
                ),
              ),
            )
          else
            DocuTrackerActivityPreview(
              entries: history,
              onViewAll: () => _openAllActivities(documentId: doc.id),
            ),
        ],
      ),
    );
  }

  Widget _linkedDtrStatusMessage({required bool forHistory}) {
    if (_linkedDtrLoading ||
        (_linkedDtrWorkflow == null && _linkedDtrError == null)) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: CircularProgressIndicator(),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Text(
        forHistory
            ? '${_linkedDtrKind == 'locator' ? 'Locator' : 'Leave'} history could not be loaded: $_linkedDtrError'
            : '${_linkedDtrKind == 'locator' ? 'Locator' : 'Leave'} workflow could not be loaded: $_linkedDtrError',
        style: TextStyle(
          color: AppTheme.dashTextSecondaryOf(context),
          fontSize: 14,
        ),
      ),
    );
  }

  Widget _buildLinkedDtrWorkflowSection(String currentUserId) {
    final workflow = _linkedDtrWorkflow;
    final steps = workflow?.steps ?? const <LinkedLeaveWorkflowStep>[];
    return DocuTrackerDetailSectionCard(
      icon: Icons.account_tree_outlined,
      title: 'Workflow & Routing',
      subtitle: 'Follows the DTR $_linkedDtrKind workflow',
      trailing: IconButton(
        tooltip: 'Refresh source workflow',
        onPressed: () => _loadLinkedDtrWorkflow(widget.document),
        icon: const Icon(Icons.refresh),
      ),
      child: workflow == null
          ? _linkedDtrStatusMessage(forHistory: false)
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      vertical: 8,
                      horizontal: 4,
                    ),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        for (var i = 0; i < steps.length; i++) ...[
                          DocuTrackerWorkflowStepNode(
                            step: DocuTrackerStepProgress(
                              order: steps[i].stepOrder,
                              name: steps[i].label,
                              indicator: steps[i].indicator,
                            ),
                          ),
                          if (i < steps.length - 1)
                            Container(
                              margin: const EdgeInsets.only(
                                top: 14,
                                left: 4,
                                right: 4,
                              ),
                              width: 40,
                              height: 2,
                              color: steps[i].indicator.isCompleted
                                  ? DocuTrackerTokens.brand
                                  : DocuTrackerTokens.borderStrongOf(context),
                            ),
                        ],
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 20),
                for (final step in steps) ...[
                  _LinkedLeaveStepReviewers(
                    step: step,
                    isCurrent:
                        step.stepOrder == workflow.currentStep &&
                        step.indicator.kind ==
                            DocuTrackerStepIndicatorKind.current,
                    currentUserId: currentUserId,
                  ),
                  if (step != steps.last) const SizedBox(height: 12),
                ],
              ],
            ),
    );
  }

  Widget _buildLinkedDtrHistorySection() {
    final workflow = _linkedDtrWorkflow;
    final history = workflow?.history ?? const <DocumentHistoryEntry>[];
    return DocuTrackerDetailSectionCard(
      icon: Icons.history_rounded,
      title: 'Activity & Audit Trail',
      subtitle:
          'DTR $_linkedDtrKind history: submissions, signatures, and decisions',
      trailing: workflow == null
          ? null
          : Text(
              '${history.length} ${history.length == 1 ? 'event' : 'events'} logged',
              style: DocuTrackerTokens.metaStyle(context),
            ),
      child: workflow == null
          ? _linkedDtrStatusMessage(forHistory: true)
          : history.isEmpty
          ? Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(
                'No history yet.',
                style: TextStyle(
                  color: AppTheme.dashTextSecondaryOf(context),
                  fontSize: 14,
                ),
              ),
            )
          : DocuTrackerActivityPreview(
              entries: history,
              onViewAll: () => _openAllActivities(localEntries: history),
            ),
    );
  }

  static String _formatDateTime(DateTime dt) {
    final local = dt.toLocal();
    return '${local.year}-${local.month.toString().padLeft(2, '0')}-${local.day.toString().padLeft(2, '0')} '
        '${local.hour.toString().padLeft(2, '0')}:${local.minute.toString().padLeft(2, '0')}';
  }
}

String _getInitials(String name) {
  if (name.isEmpty) return '??';
  final parts = name.trim().split(' ');
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return parts[0][0].toUpperCase();
}

class _CurrentAssignmentCard extends StatelessWidget {
  const _CurrentAssignmentCard({
    required this.reviewers,
    required this.youAreAssigned,
    this.primaryHolderName,
    this.primaryHolderId,
  });

  final List<String> reviewers;
  final bool youAreAssigned;
  final String? primaryHolderName;
  final String? primaryHolderId;

  @override
  Widget build(BuildContext context) {
    final primaryName = primaryHolderName?.trim().isNotEmpty == true
        ? primaryHolderName!.trim()
        : (reviewers.isNotEmpty ? reviewers.first : null);
    final backupNames = reviewers
        .where((name) => name.trim().isNotEmpty && name != primaryName)
        .toList();
    final hasLegacyHolder =
        (primaryHolderName != null && primaryHolderName!.trim().isNotEmpty) ||
        (primaryHolderId != null && primaryHolderId!.isNotEmpty);

    if (reviewers.isEmpty && !hasLegacyHolder) {
      return DocuTrackerPeachDashedBox(
        child: Text(
          'No reviewers recorded for this step.',
          style: DocuTrackerTokens.subtitleStyle(context),
        ),
      );
    }

    return DocuTrackerPeachDashedBox(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (youAreAssigned)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Row(
                children: [
                  Icon(
                    Icons.person_pin_circle_rounded,
                    size: 18,
                    color: DocuTrackerTokens.brand,
                  ),
                  const SizedBox(width: 8),
                  Text(
                    'You are assigned to this step',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: DocuTrackerTokens.brand,
                    ),
                  ),
                ],
              ),
            ),
          if (primaryName != null) ...[
            Text(
              'Primary assignee',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w700,
                color: DocuTrackerTokens.textMutedOf(context),
              ),
            ),
            const SizedBox(height: 8),
            Chip(
              avatar: CircleAvatar(
                backgroundColor: DocuTrackerTokens.brandSoftOf(context),
                child: Text(
                  primaryName[0].toUpperCase(),
                  style: const TextStyle(
                    fontSize: 10,
                    fontWeight: FontWeight.w800,
                    color: DocuTrackerTokens.brand,
                  ),
                ),
              ),
              label: Text(
                primaryName,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: DocuTrackerTokens.textPrimaryOf(context),
                ),
              ),
              backgroundColor: DocuTrackerTokens.surfaceOf(context),
              side: BorderSide(
                color: DocuTrackerTokens.borderSubtleOf(context),
              ),
              visualDensity: VisualDensity.compact,
            ),
            if (backupNames.isNotEmpty) ...[
              const SizedBox(height: 12),
              Text(
                'Backup assignee',
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w700,
                  color: DocuTrackerTokens.textMutedOf(context),
                ),
              ),
              const SizedBox(height: 8),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: backupNames
                    .map(
                      (name) => Chip(
                        label: Text(
                          name,
                          style: TextStyle(
                            color: DocuTrackerTokens.textPrimaryOf(context),
                          ),
                        ),
                        backgroundColor: DocuTrackerTokens.surfaceOf(context),
                        side: BorderSide(
                          color: DocuTrackerTokens.borderSubtleOf(context),
                        ),
                      ),
                    )
                    .toList(),
              ),
            ],
          ],
          if (hasLegacyHolder && reviewers.isEmpty) ...[
            Row(
              children: [
                CircleAvatar(
                  radius: 16,
                  backgroundColor: DocuTrackerTokens.brandSoftOf(context),
                  child: Icon(
                    Icons.person,
                    size: 16,
                    color: DocuTrackerTokens.brand,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        primaryHolderName ?? 'Unknown user',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w700,
                          color: DocuTrackerTokens.textPrimaryOf(context),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _LinkedLeaveStepReviewers extends StatelessWidget {
  const _LinkedLeaveStepReviewers({
    required this.step,
    required this.isCurrent,
    required this.currentUserId,
  });

  final LinkedLeaveWorkflowStep step;
  final bool isCurrent;
  final String currentUserId;

  @override
  Widget build(BuildContext context) {
    final youAreAssigned =
        isCurrent &&
        currentUserId.isNotEmpty &&
        step.reviewers.any((r) => r.id == currentUserId);
    final emptyMessage = step.stepOrder == 1
        ? 'No department reviewer recorded for this request.'
        : 'No final HR reviewer is configured.';
    return DocuTrackerPeachDashedBox(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Step ${step.stepOrder} · ${step.label}',
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w800,
              color: DocuTrackerTokens.textPrimaryOf(context),
            ),
          ),
          if (youAreAssigned) ...[
            const SizedBox(height: 6),
            Text(
              'You are assigned to this step',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
                color: DocuTrackerTokens.toneOf(
                  context,
                  DocuTrackerTokens.brand,
                ),
              ),
            ),
          ],
          const SizedBox(height: 10),
          if (step.reviewers.isEmpty)
            Text(emptyMessage, style: DocuTrackerTokens.subtitleStyle(context))
          else
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final reviewer in step.reviewers)
                  Chip(
                    label: Text(
                      reviewer.isBackup
                          ? '${reviewer.name} (backup)'
                          : reviewer.name,
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: DocuTrackerTokens.textPrimaryOf(context),
                      ),
                    ),
                    backgroundColor: DocuTrackerTokens.surfaceOf(context),
                    side: BorderSide(
                      color: DocuTrackerTokens.borderSubtleOf(context),
                    ),
                    visualDensity: VisualDensity.compact,
                  ),
              ],
            ),
        ],
      ),
    );
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 120,
            child: Text(
              label,
              style: DocuTrackerTokens.metaStyle(
                context,
              ).copyWith(fontSize: 13),
            ),
          ),
          Expanded(
            child: Text(
              value,
              textAlign: TextAlign.right,
              style: TextStyle(
                color: DocuTrackerTokens.textPrimaryOf(context),
                fontSize: 14,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _HeroSummaryCell extends StatelessWidget {
  const _HeroSummaryCell({
    required this.label,
    required this.value,
    this.sub = '',
    this.subColor,
    this.leading,
  });

  final String label;
  final String value;
  final String sub;
  final Color? subColor;
  final Widget? leading;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.isDark(context)
            ? DocuTrackerTokens.insetOf(context)
            : DocuTrackerTokens.surfaceOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w700,
              letterSpacing: 0.6,
              color: DocuTrackerTokens.textMutedOf(context),
            ),
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              if (leading != null) ...[leading!, const SizedBox(width: 8)],
              Expanded(
                child: Text(
                  value,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: DocuTrackerTokens.textPrimaryOf(context),
                    fontSize: 14,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            ],
          ),
          if (sub.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              sub,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: subColor == null
                    ? FontWeight.w500
                    : FontWeight.w700,
                color: subColor ?? DocuTrackerTokens.textMutedOf(context),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _QuickAccessChip extends StatelessWidget {
  const _QuickAccessChip({required this.label, required this.icon, this.onTap});

  final String label;
  final IconData icon;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final dark = DocuTrackerTokens.isDark(context);
    return Material(
      color: dark
          ? DocuTrackerTokens.insetOf(context)
          : DocuTrackerTokens.highlightPeachOf(context),
      borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
            border: Border.all(
              color: dark
                  ? DocuTrackerTokens.borderStrongOf(context)
                  : DocuTrackerTokens.highlightPeachBorderOf(context),
            ),
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 16, color: DocuTrackerTokens.brand),
              const SizedBox(width: 6),
              Flexible(
                child: Text(
                  label,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: DocuTrackerTokens.textPrimaryOf(context),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DynamicSignatureStatusStrip extends StatelessWidget {
  const _DynamicSignatureStatusStrip({
    required this.status,
    required this.onOpenEvidence,
  });

  final DocuTrackerDocumentSignatureStatus status;
  final ValueChanged<DocuTrackerPhysicalSignatureRecord> onOpenEvidence;

  @override
  Widget build(BuildContext context) {
    final primary = DocuTrackerTokens.textPrimaryOf(context);
    final secondary = DocuTrackerTokens.textSecondaryOf(context);
    final muted = DocuTrackerTokens.textMutedOf(context);
    final border = DocuTrackerTokens.borderSubtleOf(context);
    final evidenceLabel = status.evidenceStatusLabel;
    final evidenceMissing = evidenceLabel == 'Required evidence missing';
    final statusAccent = status.satisfied
        ? DocuTrackerTokens.toneOf(context, const Color(0xFF15803D))
        : DocuTrackerTokens.toneOf(context, const Color(0xFF7C3AED));
    final activeSignatures = status.physicalSignatures
        .where((s) => !s.isInvalidated)
        .toList(growable: false);

    return Container(
      key: const Key('docutracker-detail-signature-required'),
      padding: const EdgeInsets.all(11),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                status.satisfied
                    ? Icons.verified_outlined
                    : Icons.draw_outlined,
                size: 16,
                color: statusAccent,
              ),
              const SizedBox(width: 7),
              Expanded(
                child: Text(
                  status.statusLabel,
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w700,
                    color: primary,
                  ),
                ),
              ),
            ],
          ),
          if (evidenceLabel != null) ...[
            const SizedBox(height: 4),
            Row(
              children: [
                Icon(
                  evidenceMissing
                      ? Icons.upload_file_rounded
                      : Icons.attach_file_rounded,
                  size: 14,
                  color: evidenceMissing ? const Color(0xFFB45309) : muted,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    evidenceLabel,
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: evidenceMissing
                          ? FontWeight.w600
                          : FontWeight.w500,
                      color: evidenceMissing ? const Color(0xFFB45309) : muted,
                    ),
                  ),
                ),
              ],
            ),
          ],
          if (!status.satisfied &&
              status.supportsPhysical &&
              !status.hasConfirmedCustody &&
              (status.custodyBlockMessage ?? '').isNotEmpty) ...[
            const SizedBox(height: 5),
            Text(
              status.custodyBlockMessage!,
              style: TextStyle(fontSize: 11.5, height: 1.35, color: secondary),
            ),
          ],
          if (activeSignatures.isNotEmpty) ...[
            Divider(height: 14, color: border),
            for (final sig in activeSignatures) ...[
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    Icon(
                      Icons.check_circle_outline_rounded,
                      size: 14,
                      color: DocuTrackerTokens.toneOf(
                        context,
                        const Color(0xFF15803D),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        '${sig.signerNameSnapshot} · Physical signature',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.w600,
                          color: secondary,
                        ),
                      ),
                    ),
                    if (sig.hasEvidence) ...[
                      const SizedBox(width: 6),
                      InkWell(
                        borderRadius: BorderRadius.circular(6),
                        onTap: () => onOpenEvidence(sig),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 6,
                            vertical: 2,
                          ),
                          child: Text(
                            'View evidence',
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w700,
                              color: DocuTrackerTokens.brand,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }
}
