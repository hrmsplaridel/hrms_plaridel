import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_classification.dart';
import 'package:flutter/foundation.dart' show listEquals, visibleForTesting;
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/providers/auth_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_oic_designation.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_oic_designations_screen.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_document_visibility.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';
import 'package:hrms_plaridel/features/docutracker/data/styles/docutracker_styles.dart';
import 'package:hrms_plaridel/features/docutracker/data/navigation/docutracker_document_navigation.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_signature_verification_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_create_mode_selector.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_delete_draft_button.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_my_signature_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_rsp_signature_request_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_physical_recovery_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_receive_physical_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_module_header.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_status_badge.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_status_theme.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_release_text.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_required_action_bucket.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_source_status_text.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_workflow_phase.dart';

String _statusLabel(
  DocuTrackerDocument document,
  DocumentStatus effectiveStatus,
) {
  if (effectiveStatus == DocumentStatus.pending &&
      DocuTrackerDocumentVisibility.isWorkInProgressDraft(document)) {
    return 'Draft';
  }
  if (effectiveStatus == DocumentStatus.approved) {
    final release = docuTrackerReleaseBadgeLabel(document, short: true);
    if (release != null) return release;
  }
  return docuTrackerSourceBadgeLabel(document) ?? effectiveStatus.displayName;
}

String _assigneeLabel(DocuTrackerDocument document) {
  final name = document.assigneeName?.trim();
  if (name != null && name.isNotEmpty) return name;
  if (document.sourceOnly && document.sourceModule == 'dtr') {
    return 'Managed in DTR';
  }
  final sourceModule = docuTrackerSourceModuleLabel(document.sourceModule);
  if (document.sourceOnly && sourceModule != null) {
    return 'Managed in $sourceModule';
  }
  if (document.status == DocumentStatus.approved ||
      document.status == DocumentStatus.rejected ||
      document.status == DocumentStatus.cancelled) {
    return 'Workflow complete';
  }
  if (DocuTrackerDocumentVisibility.isWorkInProgressDraft(document)) {
    return 'Not submitted';
  }
  return 'Unassigned';
}

/// Client-side document list search. Matches title, number, sender, assignee,
/// and type label. Filters (type/status) stay server-side via the provider.
@visibleForTesting
bool docuTrackerDocumentMatchesSearch(
  DocuTrackerDocument document,
  String query,
) {
  final q = query.trim().toLowerCase();
  if (q.isEmpty) return true;
  final typeLabel = documentTypeFromString(
    document.documentType,
  ).displayName.toLowerCase();
  return document.title.toLowerCase().contains(q) ||
      (document.documentNumber?.toLowerCase().contains(q) ?? false) ||
      (document.officialDocumentNumber?.toLowerCase().contains(q) ?? false) ||
      (document.originatingDepartmentName?.toLowerCase().contains(q) ??
          false) ||
      (document.creatorName?.toLowerCase().contains(q) ?? false) ||
      (document.createdBy?.toLowerCase().contains(q) ?? false) ||
      (document.assigneeName?.toLowerCase().contains(q) ?? false) ||
      typeLabel.contains(q);
}

/// Document list screen. Step 2: Role-Based Visibility - shows only
/// documents assigned to user, their office, or department.
class DocuTrackerDocumentsScreen extends StatefulWidget {
  const DocuTrackerDocumentsScreen({
    super.key,
    this.isAdmin = false,
    this.showHeader = true,
    this.openSourceModule,
    this.openSourceTable,
    this.openSourceRecordId,
    this.onSourceDeepLinkConsumed,
  });

  final bool isAdmin;
  final bool showHeader;
  final String? openSourceModule;
  final String? openSourceTable;
  final String? openSourceRecordId;
  final VoidCallback? onSourceDeepLinkConsumed;

  @override
  State<DocuTrackerDocumentsScreen> createState() =>
      _DocuTrackerDocumentsScreenState();
}

class _DocuTrackerDocumentsScreenState
    extends State<DocuTrackerDocumentsScreen> {
  String? _filterType;
  DocumentStatus? _filterStatus;
  String _searchQuery = '';
  bool _sortByDeadline = false;
  bool _showMobileFilters = false;
  bool? _canCreateDocuments;
  bool _canVerifySignatures = false;
  DocuTrackerMyOicState? _myOicState;
  List<DocumentType> _creatableDocumentTypes = const [];
  bool _deepLinkHandled = false;
  bool _deepLinkOpening = false;
  final _documentSearchController = TextEditingController();
  late final Map<String, Object?> _viewState;

  @override
  void initState() {
    super.initState();
    final provider = context.read<DocuTrackerProvider>();
    _viewState = provider.viewState('documents:${widget.isAdmin}');
    _filterType = _viewState['filterType'] as String?;
    _filterStatus = _viewState['filterStatus'] as DocumentStatus?;
    _sortByDeadline = _viewState['sortByDeadline'] as bool? ?? false;
    _showMobileFilters = _viewState['showMobileFilters'] as bool? ?? false;
    _documentSearchController.text = _viewState['search'] as String? ?? '';
    _searchQuery = _documentSearchController.text.toLowerCase();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  @override
  void dispose() {
    _viewState
      ..['filterType'] = _filterType
      ..['filterStatus'] = _filterStatus
      ..['sortByDeadline'] = _sortByDeadline
      ..['showMobileFilters'] = _showMobileFilters
      ..['search'] = _documentSearchController.text;
    _documentSearchController.dispose();
    super.dispose();
  }

  Future<void> _refresh() => _load(forceRefresh: true);

  @override
  void didUpdateWidget(covariant DocuTrackerDocumentsScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    final deepLinkChanged =
        widget.openSourceRecordId != oldWidget.openSourceRecordId ||
        widget.openSourceTable != oldWidget.openSourceTable ||
        widget.openSourceModule != oldWidget.openSourceModule;
    if (deepLinkChanged &&
        (widget.openSourceRecordId?.trim().isNotEmpty ?? false)) {
      _deepLinkHandled = false;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _tryOpenSourceDeepLink();
      });
    }
  }

  /// Shows cached data immediately; [forceRefresh] re-fetches quietly while
  /// the current rows stay visible (manual refresh, return from detail).
  Future<void> _load({bool forceRefresh = false}) async {
    final auth = context.read<AuthProvider>();
    final provider = context.read<DocuTrackerProvider>();
    final repo = DocuTrackerRepository.instance;
    final creatableTypesRequest = repo.creatableDocumentTypes(
      forceRefresh: forceRefresh,
    );
    final canVerifySignaturesRequest = repo
        .getMySignatureEnrollment()
        .then((state) => state.schemaReady && state.canVerify)
        .catchError((_) => false);
    final myOicStateRequest = repo
        .getMyOicState()
        .then<DocuTrackerMyOicState?>((s) => s)
        .catchError((_) => null);
    await Future.wait([
      provider.loadRoutingConfigs(),
      provider.loadDocumentsForUser(
        userId: auth.user?.id ?? '',
        isAdmin: widget.isAdmin,
        documentType: _filterType,
        status: _filterStatus,
        forceRefresh: forceRefresh,
      ),
      provider.loadSourceSignatureRequests(forceRefresh: forceRefresh),
    ]);
    final creatableTypes = await creatableTypesRequest;
    final canVerifySignatures = await canVerifySignaturesRequest;
    final myOicState = await myOicStateRequest;

    if (!mounted) return;
    if (_canCreateDocuments == null ||
        !listEquals(creatableTypes, _creatableDocumentTypes) ||
        _canVerifySignatures != canVerifySignatures ||
        _myOicState?.canOpenRegistry != myOicState?.canOpenRegistry ||
        (_myOicState?.activeAsAlternate.length ?? 0) !=
            (myOicState?.activeAsAlternate.length ?? 0)) {
      setState(() {
        _creatableDocumentTypes = creatableTypes;
        _canCreateDocuments = creatableTypes.isNotEmpty;
        _canVerifySignatures = canVerifySignatures;
        _myOicState = myOicState;
      });
    }
    await _tryOpenSourceDeepLink();
  }

  Future<void> _tryOpenSourceDeepLink() async {
    final table = widget.openSourceTable?.trim() ?? '';
    final recordId = widget.openSourceRecordId?.trim() ?? '';
    if (_deepLinkHandled ||
        _deepLinkOpening ||
        table.isEmpty ||
        recordId.isEmpty) {
      return;
    }
    _deepLinkOpening = true;
    try {
      final provider = context.read<DocuTrackerProvider>();
      if (provider.sourceSignatureRequests.isEmpty) {
        await provider.loadSourceSignatureRequests();
      }
      if (!mounted) return;
      final module = widget.openSourceModule?.trim().toLowerCase();
      DocuTrackerRspSignatureRequest? match;
      for (final request in provider.sourceSignatureRequests) {
        final moduleMatches =
            module == null ||
            module.isEmpty ||
            request.sourceModule.toLowerCase() == module;
        if (moduleMatches &&
            request.sourceTable == table &&
            request.sourceRecordId == recordId) {
          match = request;
          break;
        }
      }
      _deepLinkHandled = true;
      widget.onSourceDeepLinkConsumed?.call();
      if (match == null || !mounted) return;
      await showDocuTrackerSourceSignatureRequestDialog(
        context,
        request: match,
      );
      if (!mounted) return;
      await provider.loadSourceSignatureRequests();
    } finally {
      _deepLinkOpening = false;
    }
  }

  Widget _physicalCustodyActions(BuildContext context, {bool framed = false}) {
    final buttons = Wrap(
      key: const Key('physical-custody-actions'),
      spacing: 10,
      runSpacing: 8,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        OutlinedButton.icon(
          key: const Key('receive-physical-entry'),
          style: DocuTrackerTokens.brandOutlinedStyle(
            context: context,
          ).copyWith(minimumSize: const WidgetStatePropertyAll(Size(0, 40))),
          onPressed: () async {
            final changed = await openDocuTrackerReceivePhysical(context);
            if (!changed || !mounted) return;
            await _refresh();
          },
          icon: const Icon(Icons.qr_code_scanner_rounded, size: 17),
          label: const Text('Receive physical'),
        ),
        OutlinedButton.icon(
          key: const Key('recovery-review-entry'),
          style: DocuTrackerTokens.sectionNavStyle(
            context,
          ).copyWith(minimumSize: const WidgetStatePropertyAll(Size(0, 40))),
          onPressed: () async {
            final changed = await openDocuTrackerPhysicalRecovery(context);
            if (!changed || !mounted) return;
            await _refresh();
          },
          icon: const Icon(Icons.fact_check_outlined, size: 17),
          label: const Text('Recovery review'),
        ),
      ],
    );
    if (!framed) return buttons;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.surfaceOf(context),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final label = Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                padding: const EdgeInsets.all(7),
                decoration: BoxDecoration(
                  color: DocuTrackerTokens.brandSoftOf(context),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: const Icon(
                  Icons.inventory_2_outlined,
                  size: 16,
                  color: DocuTrackerTokens.brand,
                ),
              ),
              const SizedBox(width: 10),
              Flexible(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      'Physical custody',
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w700,
                        color: DocuTrackerTokens.textPrimaryOf(context),
                      ),
                    ),
                    Text(
                      'Confirm paper receipt or review delivery issues',
                      style: DocuTrackerTokens.metaStyle(context),
                    ),
                  ],
                ),
              ),
            ],
          );
          if (constraints.maxWidth >= 680) {
            return Row(
              children: [
                Expanded(child: label),
                const SizedBox(width: 16),
                buttons,
              ],
            );
          }
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [label, const SizedBox(height: 10), buttons],
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final provider = context.watch<DocuTrackerProvider>();
    final auth = context.watch<AuthProvider>();
    final userId = auth.user?.id ?? '';
    final visibleDocuments = docuTrackerDocumentsForDisplay(
      documents: provider.documents,
      isAdmin: widget.isAdmin,
      userId: userId,
    );
    final requiredDocuments = docuTrackerRequiredActionDocuments(
      documents: visibleDocuments,
      userId: userId,
      isSingleReviewerStep: (document) => docuTrackerIsSingleReviewerStep(
        provider.getRoutingConfigForType(
          DocumentType.fromValue(document.documentType),
        ),
        document.currentStep ?? 1,
      ),
    );
    final pendingSourceRequests = provider.sourceSignatureRequests
        .where((request) => widget.isAdmin || request.isAssignedToViewer)
        .toList(growable: false);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (widget.showHeader) ...[
          DocuTrackerModuleHeader(
            title: 'Documents',
            subtitle: widget.isAdmin
                ? 'All routed documents in the organization.'
                : 'Documents you created, hold, or are assigned to review.',
            trailing: _physicalCustodyActions(context),
          ),
          const SizedBox(height: 20),
        ] else ...[
          _physicalCustodyActions(context, framed: true),
          const SizedBox(height: 20),
        ],
        if (provider.sourceSignatureRequestsLoading ||
            requiredDocuments.isNotEmpty ||
            pendingSourceRequests.isNotEmpty ||
            provider.sourceSignatureRequestsError != null) ...[
          DocuTrackerRequiredActionsPanel(
            documents: requiredDocuments,
            sourceRequests: pendingSourceRequests,
            currentUserId: userId,
            loading: provider.sourceSignatureRequestsLoading,
            hasPartialError: provider.sourceSignatureRequestsError != null,
            onRefreshSignatures: () =>
                provider.loadSourceSignatureRequests(forceRefresh: true),
            onDocumentTap: (document) => openDocuTrackerDocumentDetail(
              context,
              document: document,
              isAdmin: widget.isAdmin,
              userId: userId,
              onReturned: _refresh,
            ),
          ),
          const SizedBox(height: 20),
        ],
        if (_myOicState != null &&
            _myOicState!.activeAsAlternate.isNotEmpty) ...[
          Container(
            key: const ValueKey('docutracker-active-oic-banner'),
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: const Color(0xFF7C3AED).withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                color: const Color(0xFF7C3AED).withValues(alpha: 0.28),
              ),
            ),
            child: Wrap(
              spacing: 8,
              runSpacing: 4,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                const Icon(
                  Icons.assignment_ind_outlined,
                  size: 18,
                  color: Color(0xFF7C3AED),
                ),
                Text(
                  _myOicState!.activeAsAlternate
                      .map(
                        (d) =>
                            'Acting as ${d.actingTitle} (Memo ${d.memoNumber}, until ${d.effectiveEndAt.toLocal().toString().split(' ').first})',
                      )
                      .join(' · '),
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                    color: DocuTrackerTokens.textPrimaryOf(context),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
        ],
        _buildDocumentToolbar(provider, auth),
        if (provider.error != null) ...[
          const SizedBox(height: 14),
          DocuTrackerErrorBanner(
            message: provider.error!,
            onDismiss: () => provider.clearError(),
          ),
        ],
        const SizedBox(height: 24),
        if (provider.loading && visibleDocuments.isEmpty)
          const Center(
            child: Padding(
              padding: EdgeInsets.all(32),
              child: CircularProgressIndicator(color: AppTheme.primaryNavy),
            ),
          )
        else if (visibleDocuments.isEmpty)
          _EmptyState(
            onCreateTap: _canCreateDocuments == true
                ? () => _openCreateDialog(auth, provider)
                : null,
            hasActiveFilters: _hasActiveListControls,
            onClearFilters: _clearListControls,
          )
        else
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (provider.loading)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(999),
                    child: LinearProgressIndicator(
                      minHeight: 3,
                      color: DocuTrackerTokens.brand,
                      backgroundColor: DocuTrackerTokens.brandSoftOf(context),
                    ),
                  ),
                ),
              _DocumentList(
                documents: visibleDocuments,
                isAdmin: widget.isAdmin,
                userId: userId,
                onRefresh: _refresh,
                searchQuery: _searchQuery,
                sortByDeadline: _sortByDeadline,
                hasActiveFilters: _hasActiveListControls,
                onClearFilters: _clearListControls,
              ),
            ],
          ),
      ],
    );
  }

  bool get _hasActiveListControls =>
      _filterType != null ||
      _filterStatus != null ||
      _sortByDeadline ||
      _searchQuery.trim().isNotEmpty;

  void _clearSearch() {
    if (_documentSearchController.text.isEmpty && _searchQuery.isEmpty) {
      return;
    }
    setState(() {
      _documentSearchController.clear();
      _searchQuery = '';
    });
  }

  void _clearListControls() {
    final needsReload = _filterType != null || _filterStatus != null;
    setState(() {
      _filterType = null;
      _filterStatus = null;
      _sortByDeadline = false;
      _documentSearchController.clear();
      _searchQuery = '';
    });
    if (needsReload) _load();
  }

  Future<void> _openCreateDialog(
    AuthProvider auth,
    DocuTrackerProvider provider,
  ) => showDocuTrackerAddDocumentSelector(
    context,
    auth: auth,
    provider: provider,
    allowedDocumentTypes: _creatableDocumentTypes,
    isAdmin: widget.isAdmin,
    onCreated: _refresh,
  );

  List<DocumentType> _availableFilterTypes(DocuTrackerProvider provider) {
    final byKey = <String, DocumentType>{};
    void add(DocumentType type) {
      final key = type.value.toLowerCase().replaceAll(RegExp(r'[\s_-]'), '');
      byKey.putIfAbsent(key, () => type);
    }

    for (final type in DocumentType.values) {
      add(type);
    }
    for (final type in _creatableDocumentTypes) {
      add(type);
    }
    for (final config in provider.routingConfigs) {
      add(config.documentType);
    }
    for (final doc in provider.documents) {
      final raw = doc.documentType.trim();
      if (raw.isNotEmpty) add(DocumentType.fromValue(raw));
    }
    // Source-backed modules always appear in the documents table.
    add(DocumentType.fromValue('dtr'));
    add(DocumentType.fromValue('ld'));

    final types = byKey.values.toList(growable: false)
      ..sort(
        (a, b) =>
            a.displayName.toLowerCase().compareTo(b.displayName.toLowerCase()),
      );
    return types;
  }

  Widget _buildDocumentToolbar(
    DocuTrackerProvider provider,
    AuthProvider auth,
  ) {
    final filterTypes = _availableFilterTypes(provider);
    final filterTypeValues = filterTypes.map((type) => type.value).toSet();
    final selectedFilterType =
        _filterType != null && filterTypeValues.contains(_filterType)
        ? _filterType
        : null;
    final hasServerFilters = _filterType != null || _filterStatus != null;
    final hasClientControls = _sortByDeadline || _searchQuery.trim().isNotEmpty;
    final hasActiveControls = hasServerFilters || hasClientControls;
    final filterControls = <Widget>[
      _warmDropdown(
        context,
        key: const ValueKey('docutracker-filter-type'),
        width: 164,
        DropdownButton<String?>(
          value: selectedFilterType,
          hint: const Text('Type'),
          underline: const SizedBox.shrink(),
          isDense: true,
          isExpanded: true,
          items: [
            const DropdownMenuItem(value: null, child: Text('All types')),
            ...filterTypes.map(
              (type) => DropdownMenuItem(
                value: type.value,
                child: Text(type.displayName, overflow: TextOverflow.ellipsis),
              ),
            ),
          ],
          onChanged: (value) {
            if (value == _filterType) return;
            setState(() => _filterType = value);
            _load();
          },
        ),
      ),
      _warmDropdown(
        context,
        key: const ValueKey('docutracker-filter-status'),
        width: 152,
        DropdownButton<DocumentStatus?>(
          value: _filterStatus,
          hint: const Text('Status'),
          underline: const SizedBox.shrink(),
          isDense: true,
          isExpanded: true,
          items: [
            const DropdownMenuItem(value: null, child: Text('All statuses')),
            ...DocumentStatus.values.map(
              (status) => DropdownMenuItem(
                value: status,
                child: Text(status.displayName),
              ),
            ),
          ],
          onChanged: (value) {
            if (value == _filterStatus) return;
            setState(() => _filterStatus = value);
            _load();
          },
        ),
      ),
      _warmDropdown(
        context,
        key: const ValueKey('docutracker-sort'),
        width: 156,
        DropdownButton<bool>(
          value: _sortByDeadline,
          underline: const SizedBox.shrink(),
          isDense: true,
          isExpanded: true,
          items: const [
            DropdownMenuItem(value: false, child: Text('Newest first')),
            DropdownMenuItem(value: true, child: Text('Deadline first')),
          ],
          onChanged: (value) {
            if (value == null || value == _sortByDeadline) return;
            setState(() => _sortByDeadline = value);
          },
        ),
      ),
    ];

    final createButton = _canCreateDocuments == true
        ? FilledButton.icon(
            key: const ValueKey('docutracker-create-document'),
            onPressed: provider.loading
                ? null
                : () => _openCreateDialog(auth, provider),
            icon: const Icon(Icons.note_add_rounded, size: 18),
            label: const Text('Create Draft'),
            style: DocuTrackerStyles.primaryBrandButtonStyle(
              context,
            ).copyWith(minimumSize: const WidgetStatePropertyAll(Size(0, 42))),
          )
        : null;

    final refreshButton = IconButton.outlined(
      tooltip: 'Refresh documents',
      style: IconButton.styleFrom(
        minimumSize: const Size(42, 42),
        side: BorderSide(color: DocuTrackerTokens.borderSubtleOf(context)),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
      onPressed: provider.loading ? null : _refresh,
      icon: const Icon(Icons.refresh_rounded, size: 19),
    );
    final signaturesButton = OutlinedButton.icon(
      key: const ValueKey('docutracker-my-signatures'),
      style: DocuTrackerTokens.sectionNavStyle(
        context,
      ).copyWith(minimumSize: const WidgetStatePropertyAll(Size(0, 42))),
      onPressed: provider.loading
          ? null
          : () => showDocuTrackerMySignatureDialog(context),
      icon: const Icon(Icons.verified_user_outlined, size: 18),
      label: const Text('My Signature'),
    );
    final verifySignaturesButton = _canVerifySignatures
        ? OutlinedButton.icon(
            key: const ValueKey('docutracker-verify-signatures'),
            style: DocuTrackerTokens.brandOutlinedStyle(
              context: context,
            ).copyWith(minimumSize: const WidgetStatePropertyAll(Size(0, 42))),
            onPressed: provider.loading
                ? null
                : () {
                    Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            const DocuTrackerSignatureVerificationScreen(),
                      ),
                    );
                  },
            icon: const Icon(Icons.how_to_reg_outlined, size: 18),
            label: const Text('Verify signatures'),
          )
        : null;
    final oicDesignationsButton = (_myOicState?.canOpenRegistry ?? false)
        ? OutlinedButton.icon(
            key: const ValueKey('docutracker-oic-designations-entry'),
            style: DocuTrackerTokens.sectionNavStyle(
              context,
            ).copyWith(minimumSize: const WidgetStatePropertyAll(Size(0, 42))),
            onPressed: provider.loading
                ? null
                : () {
                    Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            const DocuTrackerOicDesignationsScreen(),
                      ),
                    );
                  },
            icon: const Icon(Icons.assignment_ind_outlined, size: 18),
            label: const Text('OIC designations'),
          )
        : null;

    final activeFilterBar = hasActiveControls
        ? Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Wrap(
              key: const ValueKey('docutracker-active-filters'),
              spacing: 8,
              runSpacing: 6,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                if (_searchQuery.trim().isNotEmpty)
                  InputChip(
                    label: Text('Search: ${_documentSearchController.text}'),
                    onDeleted: _clearSearch,
                    deleteIcon: const Icon(Icons.close_rounded, size: 16),
                  ),
                if (_filterType != null)
                  InputChip(
                    label: Text(
                      'Type: ${documentTypeFromString(_filterType).displayName}',
                    ),
                    onDeleted: () {
                      setState(() => _filterType = null);
                      _load();
                    },
                    deleteIcon: const Icon(Icons.close_rounded, size: 16),
                  ),
                if (_filterStatus != null)
                  InputChip(
                    label: Text('Status: ${_filterStatus!.displayName}'),
                    onDeleted: () {
                      setState(() => _filterStatus = null);
                      _load();
                    },
                    deleteIcon: const Icon(Icons.close_rounded, size: 16),
                  ),
                if (_sortByDeadline)
                  InputChip(
                    label: const Text('Deadline first'),
                    onDeleted: () => setState(() => _sortByDeadline = false),
                    deleteIcon: const Icon(Icons.close_rounded, size: 16),
                  ),
                TextButton(
                  key: const ValueKey('docutracker-clear-filters'),
                  onPressed: _clearListControls,
                  child: const Text('Clear all'),
                ),
              ],
            ),
          )
        : const SizedBox.shrink();

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: AppTheme.dashSurfaceCard(context, radius: 14),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final search = TextField(
            key: const ValueKey('docutracker-document-search'),
            controller: _documentSearchController,
            textInputAction: TextInputAction.search,
            onChanged: (value) =>
                setState(() => _searchQuery = value.toLowerCase()),
            decoration:
                AppTheme.dashInputDecoration(
                  context,
                  hintText: 'Search title, number, sender, or assignee',
                  prefixIcon: const Icon(Icons.search_rounded),
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 12,
                  ),
                ).copyWith(
                  suffixIcon: _documentSearchController.text.isEmpty
                      ? null
                      : IconButton(
                          key: const ValueKey('docutracker-clear-search'),
                          tooltip: 'Clear search',
                          onPressed: _clearSearch,
                          icon: const Icon(Icons.close_rounded, size: 18),
                        ),
                ),
          );
          if (constraints.maxWidth < 760) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                search,
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    OutlinedButton.icon(
                      key: const ValueKey('docutracker-mobile-filters'),
                      onPressed: () => setState(
                        () => _showMobileFilters = !_showMobileFilters,
                      ),
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 42),
                        foregroundColor: hasActiveControls
                            ? DocuTrackerTokens.brand
                            : null,
                        side: BorderSide(
                          color: hasActiveControls
                              ? DocuTrackerTokens.brand
                              : DocuTrackerTokens.borderSubtleOf(context),
                        ),
                      ),
                      icon: Icon(
                        _showMobileFilters
                            ? Icons.expand_less_rounded
                            : Icons.tune_rounded,
                      ),
                      label: Text(
                        hasActiveControls ? 'Filters active' : 'Filters',
                      ),
                    ),
                    refreshButton,
                    signaturesButton,
                    if (verifySignaturesButton != null) verifySignaturesButton,
                    if (oicDesignationsButton != null) oicDesignationsButton,
                    if (createButton != null) createButton,
                  ],
                ),
                if (_showMobileFilters) ...[
                  const SizedBox(height: 12),
                  Wrap(spacing: 10, runSpacing: 10, children: filterControls),
                ],
                activeFilterBar,
              ],
            );
          }
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Expanded(child: search),
                  const SizedBox(width: 14),
                  refreshButton,
                  const SizedBox(width: 8),
                  signaturesButton,
                  if (verifySignaturesButton != null) ...[
                    const SizedBox(width: 8),
                    verifySignaturesButton,
                  ],
                  if (oicDesignationsButton != null) ...[
                    const SizedBox(width: 8),
                    oicDesignationsButton,
                  ],
                  if (createButton != null) ...[
                    const SizedBox(width: 10),
                    createButton,
                  ],
                ],
              ),
              const SizedBox(height: 12),
              Divider(
                height: 1,
                color: DocuTrackerTokens.borderSubtleOf(context),
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 10,
                runSpacing: 8,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.tune_rounded,
                        size: 16,
                        color: DocuTrackerTokens.textMutedOf(context),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        'Filter & sort',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          color: DocuTrackerTokens.textMutedOf(context),
                        ),
                      ),
                    ],
                  ),
                  ...filterControls,
                ],
              ),
              activeFilterBar,
            ],
          );
        },
      ),
    );
  }

  Widget _warmDropdown(
    BuildContext context,
    Widget child, {
    Key? key,
    double width = 138,
  }) {
    return SizedBox(
      key: key,
      width: width,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        decoration: BoxDecoration(
          color: AppTheme.dashInputFillOf(context),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: AppTheme.dashInputBorderOf(context)),
        ),
        child: child,
      ),
    );
  }
}

@visibleForTesting
class DocuTrackerRequiredActionsPanel extends StatefulWidget {
  const DocuTrackerRequiredActionsPanel({
    super.key,
    required this.documents,
    required this.sourceRequests,
    required this.loading,
    required this.hasPartialError,
    required this.onRefreshSignatures,
    required this.onDocumentTap,
    this.currentUserId = '',
  });

  final List<DocuTrackerDocument> documents;
  final List<DocuTrackerRspSignatureRequest> sourceRequests;
  final String currentUserId;
  final bool loading;
  final bool hasPartialError;
  final Future<void> Function() onRefreshSignatures;
  final Future<bool> Function(DocuTrackerDocument document) onDocumentTap;

  @override
  State<DocuTrackerRequiredActionsPanel> createState() =>
      _RequiredActionsPanelState();
}

class _RequiredActionsPanelState
    extends State<DocuTrackerRequiredActionsPanel> {
  static const _pageSize = 10;
  static const _moduleOrder = ['RSP', 'L&D', 'DTR', 'DocuTracker'];

  bool _showSecondary = false;
  bool _collapsed = false;
  final _searchController = TextEditingController();
  String _searchQuery = '';
  String? _moduleFilter; // RSP | L&D | DTR | DocuTracker
  String? _formFilter; // form name / document type label
  int _page = 1;

  static final _isoStamp = RegExp(
    r'\s*\d{4}-\d{2}-\d{2}T[\d:\.\-]+Z?\s*$',
    caseSensitive: false,
  );

  late final Map<String, Object?> _viewState;

  @override
  void initState() {
    super.initState();
    _viewState = context.read<DocuTrackerProvider>().viewState(
      'requiredActions',
    );
    _collapsed = _viewState['collapsed'] as bool? ?? false;
    _showSecondary = _viewState['showSecondary'] as bool? ?? false;
    _moduleFilter = _viewState['moduleFilter'] as String?;
    _formFilter = _viewState['formFilter'] as String?;
    _searchQuery = _viewState['search'] as String? ?? '';
    _page = _viewState['page'] as int? ?? 1;
    _searchController.text = _searchQuery;
  }

  void _saveViewState() {
    _viewState
      ..['collapsed'] = _collapsed
      ..['showSecondary'] = _showSecondary
      ..['moduleFilter'] = _moduleFilter
      ..['formFilter'] = _formFilter
      ..['search'] = _searchQuery
      ..['page'] = _page;
  }

  /// Saved on every change, not only in [dispose]: when a parent subtree is
  /// re-keyed, the replacement panel's [initState] runs before this one is
  /// disposed and would otherwise restore stale (expanded) state.
  @override
  void setState(VoidCallback fn) {
    super.setState(fn);
    _saveViewState();
  }

  @override
  void dispose() {
    _saveViewState();
    _searchController.dispose();
    super.dispose();
  }

  String _cleanTitle(String raw) {
    var title = raw.trim();
    title = title.replaceFirst(_isoStamp, '').trim();
    title = title.replaceAll(RegExp(r'\s{2,}'), ' ');
    return title.isEmpty ? raw.trim() : title;
  }

  DocuTrackerRequiredActionBucket _priorityFor(_RequiredActionEntry entry) {
    return docuTrackerRequiredActionBucket(
      document: entry.document,
      sourceRequest: entry.sourceRequest,
      userId: widget.currentUserId,
    );
  }

  String _moduleKey(_RequiredActionEntry entry) {
    final request = entry.sourceRequest;
    if (request != null) {
      return request.sourceModule == 'ld' ? 'L&D' : 'RSP';
    }
    final module = entry.document?.sourceModule?.toLowerCase();
    if (module == 'dtr') return 'DTR';
    if (module == 'ld') return 'L&D';
    return 'DocuTracker';
  }

  String _formKey(_RequiredActionEntry entry) {
    final request = entry.sourceRequest;
    if (request != null) {
      final name = request.formName.trim();
      if (name.isNotEmpty) return name;
    }
    final document = entry.document;
    if (document?.sourceOnly == true && document?.sourceModule == 'dtr') {
      return document?.sourceTable == 'locator_slips'
          ? 'Locator'
          : document?.sourceTable == 'overtime_requests'
          ? 'Overtime'
          : 'Leave';
    }
    if (document?.sourceOnly == true &&
        document?.sourceTable == 'training_daily_reports') {
      return 'Training Daily Report';
    }
    final type = (document?.documentType ?? '').trim();
    if (type.isEmpty) return 'Document';
    return type
        .replaceAllMapped(
          RegExp(r'([a-z0-9])([A-Z])'),
          (m) => '${m.group(1)} ${m.group(2)}',
        )
        .split(RegExp(r'[\s_-]+'))
        .where((p) => p.isNotEmpty)
        .map(
          (p) => p.length == 1
              ? p.toUpperCase()
              : '${p[0].toUpperCase()}${p.substring(1).toLowerCase()}',
        )
        .join(' ');
  }

  String _sortTitle(_RequiredActionEntry entry) {
    final raw =
        entry.sourceRequest?.title ??
        entry.document?.title ??
        entry.sourceRequest?.formName ??
        '';
    return _cleanTitle(raw).toLowerCase();
  }

  bool _matchesFilters(_RequiredActionEntry entry) {
    if (_moduleFilter != null && _moduleKey(entry) != _moduleFilter) {
      return false;
    }
    if (_formFilter != null && _formKey(entry) != _formFilter) {
      return false;
    }
    final q = _searchQuery.trim().toLowerCase();
    if (q.isEmpty) return true;
    final haystack = [
      _cleanTitle(entry.sourceRequest?.title ?? entry.document?.title ?? ''),
      entry.sourceRequest?.formName ?? '',
      _moduleKey(entry),
      _formKey(entry),
      entry.document?.documentNumber ?? '',
      entry.document?.officialDocumentNumber ?? '',
      entry.document?.originatingDepartmentName ?? '',
      entry.document?.creatorName ?? '',
    ].join(' ').toLowerCase();
    return haystack.contains(q);
  }

  List<_RequiredActionEntry> _sorted(List<_RequiredActionEntry> input) {
    final copy = List<_RequiredActionEntry>.from(input);
    copy.sort((a, b) {
      final module = _moduleKey(a).compareTo(_moduleKey(b));
      if (module != 0) return module;
      final form = _formKey(
        a,
      ).toLowerCase().compareTo(_formKey(b).toLowerCase());
      if (form != 0) return form;
      return _sortTitle(a).compareTo(_sortTitle(b));
    });
    return copy;
  }

  int _compareModules(String a, String b) {
    int rank(String module) {
      final index = _moduleOrder.indexOf(module);
      return index < 0 ? _moduleOrder.length : index;
    }

    final byRank = rank(a).compareTo(rank(b));
    return byRank != 0 ? byRank : a.compareTo(b);
  }

  /// Section entries in the order they render: module groups, then [_sorted].
  List<_RequiredActionEntry> _displayOrder(List<_RequiredActionEntry> input) {
    final byModule = <String, List<_RequiredActionEntry>>{};
    for (final entry in _sorted(input)) {
      byModule.putIfAbsent(_moduleKey(entry), () => []).add(entry);
    }
    final modules = byModule.keys.toList()..sort(_compareModules);
    return [for (final module in modules) ...byModule[module]!];
  }

  Widget _buildFindBar(
    BuildContext context, {
    required List<_RequiredActionEntry> allEntries,
  }) {
    final modules = allEntries.map(_moduleKey).toSet().toList(growable: false)
      ..sort();
    final forms = allEntries.map(_formKey).toSet().toList(growable: false)
      ..sort((a, b) => a.toLowerCase().compareTo(b.toLowerCase()));
    final hasFilters =
        _searchQuery.trim().isNotEmpty ||
        _moduleFilter != null ||
        _formFilter != null;
    final surface = DocuTrackerTokens.surfaceOf(context);
    final borderSubtle = DocuTrackerTokens.borderSubtleOf(context);
    final borderStrong = DocuTrackerTokens.borderStrongOf(context);
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final textSecondary = DocuTrackerTokens.textSecondaryOf(context);
    final muted = DocuTrackerTokens.textMutedOf(context);
    final hasExtraFilters = modules.length > 1 || forms.length > 1;

    final searchField = TextField(
      controller: _searchController,
      style: TextStyle(fontSize: 13, color: textPrimary),
      onChanged: (value) {
        setState(() {
          _searchQuery = value;
          _page = 1;
          // Searching signed forms should reveal them automatically.
          if (value.trim().isNotEmpty) _showSecondary = true;
        });
      },
      decoration:
          DocuTrackerTokens.warmSearchDecoration(
            context,
            'Find a form by title, type, or module…',
          ).copyWith(
            isDense: true,
            prefixIconConstraints: const BoxConstraints(
              minWidth: 36,
              minHeight: 36,
            ),
            prefixIcon: Icon(Icons.search_rounded, size: 18, color: muted),
            suffixIconConstraints: const BoxConstraints(
              minWidth: 34,
              minHeight: 34,
            ),
            suffixIcon: hasFilters
                ? IconButton(
                    tooltip: 'Clear filters',
                    padding: EdgeInsets.zero,
                    visualDensity: VisualDensity.compact,
                    onPressed: () {
                      _searchController.clear();
                      setState(() {
                        _searchQuery = '';
                        _moduleFilter = null;
                        _formFilter = null;
                        _page = 1;
                      });
                    },
                    icon: Icon(Icons.close_rounded, size: 16, color: muted),
                  )
                : null,
            contentPadding: const EdgeInsets.symmetric(
              horizontal: 12,
              vertical: 9,
            ),
          ),
    );

    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final maxWidth = constraints.maxWidth;
          final singleRow = maxWidth >= 980;
          final dropdownWidth = maxWidth < 220 ? maxWidth : 210.0;

          Widget moduleChip({
            required String label,
            required bool selected,
            required ValueChanged<bool> onSelected,
          }) {
            return FilterChip(
              label: ConstrainedBox(
                constraints: BoxConstraints(
                  maxWidth: (maxWidth - 48).clamp(80, 260),
                ),
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              selected: selected,
              onSelected: onSelected,
              showCheckmark: false,
              visualDensity: VisualDensity.compact,
              materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
              labelPadding: const EdgeInsets.symmetric(horizontal: 4),
              backgroundColor: surface,
              selectedColor: DocuTrackerTokens.brandSoftOf(context),
              side: BorderSide(
                color: selected
                    ? DocuTrackerTokens.brand.withValues(alpha: 0.45)
                    : borderSubtle,
              ),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(999),
              ),
              labelStyle: TextStyle(
                fontSize: 12,
                fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
                color: selected ? DocuTrackerTokens.brand : textSecondary,
              ),
            );
          }

          final moduleChips = <Widget>[
            if (modules.length > 1) ...[
              moduleChip(
                label: 'All modules',
                selected: _moduleFilter == null,
                onSelected: (_) => setState(() {
                  _moduleFilter = null;
                  _page = 1;
                }),
              ),
              ...modules.map(
                (module) => moduleChip(
                  label: module,
                  selected: _moduleFilter == module,
                  onSelected: (selected) {
                    setState(() {
                      _moduleFilter = selected ? module : null;
                      _page = 1;
                      if (_formFilter != null &&
                          !allEntries.any(
                            (e) =>
                                _moduleKey(e) == _moduleFilter &&
                                _formKey(e) == _formFilter,
                          )) {
                        _formFilter = null;
                      }
                      if (_moduleFilter != null) _showSecondary = true;
                    });
                  },
                ),
              ),
            ],
          ];

          final formDropdown = forms.length > 1
              ? Container(
                  height: 36,
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                  decoration: BoxDecoration(
                    color: surface,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(
                      color: _formFilter != null
                          ? DocuTrackerTokens.brand.withValues(alpha: 0.5)
                          : borderStrong,
                    ),
                  ),
                  child: DropdownButtonHideUnderline(
                    child: DropdownButton<String?>(
                      value: _formFilter,
                      isDense: true,
                      isExpanded: true,
                      dropdownColor: surface,
                      borderRadius: BorderRadius.circular(12),
                      icon: Icon(
                        Icons.keyboard_arrow_down_rounded,
                        size: 18,
                        color: muted,
                      ),
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                        color: textPrimary,
                      ),
                      hint: Text(
                        'All form types',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                          color: textSecondary,
                        ),
                      ),
                      selectedItemBuilder: (context) => [
                        for (final form in <String?>[null, ...forms])
                          Align(
                            alignment: Alignment.centerLeft,
                            child: Text(
                              form ?? 'All form types',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                      ],
                      items: [
                        const DropdownMenuItem<String?>(
                          value: null,
                          child: Text(
                            'All form types',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        ...forms.map(
                          (form) => DropdownMenuItem<String?>(
                            value: form,
                            child: Text(
                              form,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                        ),
                      ],
                      onChanged: (value) {
                        setState(() {
                          _formFilter = value;
                          _page = 1;
                          if (value != null) _showSecondary = true;
                        });
                      },
                    ),
                  ),
                )
              : null;

          if (singleRow) {
            return Row(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                SizedBox(width: 280, child: searchField),
                if (moduleChips.isNotEmpty) ...[
                  const SizedBox(width: 12),
                  Expanded(
                    child: Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: moduleChips,
                    ),
                  ),
                ] else
                  const Spacer(),
                if (formDropdown != null) ...[
                  const SizedBox(width: 10),
                  SizedBox(width: 210, child: formDropdown),
                ],
              ],
            );
          }

          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              searchField,
              if (hasExtraFilters) ...[
                const SizedBox(height: 8),
                Wrap(
                  spacing: 6,
                  runSpacing: 8,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    ...moduleChips,
                    if (formDropdown != null)
                      SizedBox(width: dropdownWidth, child: formDropdown),
                  ],
                ),
              ],
            ],
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    final allEntries = <_RequiredActionEntry>[
      ...widget.sourceRequests.map(_RequiredActionEntry.source),
      ...widget.documents.map(_RequiredActionEntry.document),
    ];
    final entries = allEntries.where(_matchesFilters).toList(growable: false);
    final needsReview = <_RequiredActionEntry>[];
    final needsSignature = <_RequiredActionEntry>[];
    final needsSetup = <_RequiredActionEntry>[];
    final waiting = <_RequiredActionEntry>[];
    final completed = <_RequiredActionEntry>[];
    for (final entry in entries) {
      switch (_priorityFor(entry)) {
        case DocuTrackerRequiredActionBucket.needsReview:
          needsReview.add(entry);
        case DocuTrackerRequiredActionBucket.needsSignature:
          needsSignature.add(entry);
        case DocuTrackerRequiredActionBucket.needsSetup:
          needsSetup.add(entry);
        case DocuTrackerRequiredActionBucket.waiting:
          waiting.add(entry);
        case DocuTrackerRequiredActionBucket.completed:
          completed.add(entry);
      }
    }
    final reviewEntries = _displayOrder(needsReview);
    final signatureEntries = _displayOrder(needsSignature);
    final setupEntries = _displayOrder(needsSetup);
    final waitingEntries = _displayOrder(waiting);
    final completedEntries = _displayOrder(completed);
    // Primary order: review → signature → setup (then secondary waiting/signed).
    final primary = [...reviewEntries, ...signatureEntries, ...setupEntries];
    final secondary = [...waitingEntries, ...completedEntries];
    final secondaryVisible = _showSecondary || primary.isEmpty;
    // One page window over every visible card, in render order.
    final visibleCount =
        primary.length + (secondaryVisible ? secondary.length : 0);
    final pageCount = visibleCount == 0
        ? 1
        : (visibleCount + _pageSize - 1) ~/ _pageSize;
    final page = _page.clamp(1, pageCount);
    _page = page;
    final pageStart = (page - 1) * _pageSize;
    final pageEnd = (pageStart + _pageSize).clamp(0, visibleCount);
    List<_RequiredActionEntry> onPage(
      List<_RequiredActionEntry> section,
      int offset,
    ) {
      final from = (pageStart - offset).clamp(0, section.length);
      final to = (pageEnd - offset).clamp(0, section.length);
      return section.sublist(from, to);
    }

    final pageReview = onPage(reviewEntries, 0);
    final pageSignature = onPage(signatureEntries, reviewEntries.length);
    final pageSetup = onPage(
      setupEntries,
      reviewEntries.length + signatureEntries.length,
    );
    final pageWaiting = secondaryVisible
        ? onPage(waitingEntries, primary.length)
        : const <_RequiredActionEntry>[];
    final pageCompleted = secondaryVisible
        ? onPage(completedEntries, primary.length + waitingEntries.length)
        : const <_RequiredActionEntry>[];
    final pageEndsPrimary =
        primary.isNotEmpty &&
        pageStart < primary.length &&
        pageEnd >= primary.length;
    final actionableCount = allEntries
        .where(
          (e) =>
              _priorityFor(e) == DocuTrackerRequiredActionBucket.needsReview ||
              _priorityFor(e) ==
                  DocuTrackerRequiredActionBucket.needsSignature ||
              _priorityFor(e) == DocuTrackerRequiredActionBucket.needsSetup,
        )
        .length;
    final filtering =
        _searchQuery.trim().isNotEmpty ||
        _moduleFilter != null ||
        _formFilter != null;

    return Container(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            borderRadius: BorderRadius.circular(10),
            onTap: () => setState(() => _collapsed = !_collapsed),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: Row(
                children: [
                  Expanded(
                    child: Row(
                      children: [
                        Container(
                          width: 30,
                          height: 30,
                          decoration: BoxDecoration(
                            color: DocuTrackerTokens.brandSoftOf(context),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: const Icon(
                            Icons.task_alt_rounded,
                            size: 17,
                            color: DocuTrackerTokens.brand,
                          ),
                        ),
                        const SizedBox(width: 10),
                        Flexible(
                          child: Text(
                            'Required actions',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: Theme.of(context).textTheme.titleMedium
                                ?.copyWith(
                                  fontSize: 15,
                                  fontWeight: FontWeight.w800,
                                  color: DocuTrackerTokens.textPrimaryOf(
                                    context,
                                  ),
                                ),
                          ),
                        ),
                        if (actionableCount > 0) ...[
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 2.5,
                            ),
                            decoration: BoxDecoration(
                              color: DocuTrackerTokens.brand.withValues(
                                alpha: 0.12,
                              ),
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(
                              '$actionableCount',
                              style: const TextStyle(
                                color: DocuTrackerTokens.brand,
                                fontWeight: FontWeight.w800,
                                fontSize: 11.5,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  Container(
                    width: 28,
                    height: 28,
                    decoration: BoxDecoration(
                      color: DocuTrackerTokens.insetOf(context),
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(
                        color: DocuTrackerTokens.borderSubtleOf(context),
                      ),
                    ),
                    child: Icon(
                      _collapsed
                          ? Icons.expand_more_rounded
                          : Icons.expand_less_rounded,
                      size: 18,
                      color: muted,
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (!_collapsed) ...[
            if (allEntries.isNotEmpty)
              _buildFindBar(context, allEntries: allEntries),
            if (filtering)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(
                  entries.isEmpty
                      ? 'No forms match your search or filters.'
                      : 'Showing ${entries.length} matching',
                  style: TextStyle(color: muted, fontSize: 12),
                ),
              ),
            if (widget.loading) ...[
              const SizedBox(height: 10),
              const LinearProgressIndicator(minHeight: 2),
            ],
            if (widget.hasPartialError) ...[
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: Text(
                      'Some signature requests could not be loaded.',
                      style: TextStyle(color: muted, fontSize: 12),
                    ),
                  ),
                  TextButton(
                    onPressed: widget.loading
                        ? null
                        : widget.onRefreshSignatures,
                    child: const Text('Retry'),
                  ),
                ],
              ),
            ],
            if (primary.isEmpty &&
                secondary.isEmpty &&
                !widget.loading &&
                allEntries.isEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(
                  'Nothing needs your attention right now.',
                  style: TextStyle(color: muted),
                ),
              ),
            if (pageReview.isNotEmpty)
              _buildSection(
                context,
                title: 'Needs your review',
                entries: pageReview,
                accent: DocuTrackerTokens.escalatedBlue,
              ),
            if (pageSignature.isNotEmpty)
              _buildSection(
                context,
                title: 'Needs your signature',
                entries: pageSignature,
                accent: DocuTrackerTokens.brand,
              ),
            if (pageSetup.isNotEmpty)
              _buildSection(
                context,
                title: 'Needs setup',
                entries: pageSetup,
                accent: const Color(0xFFD97706),
              ),
            if (secondary.isNotEmpty) ...[
              if (pageEndsPrimary) ...[
                const SizedBox(height: 10),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    style: TextButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 6,
                      ),
                      foregroundColor: DocuTrackerTokens.brand,
                    ),
                    onPressed: () => setState(() {
                      _showSecondary = !_showSecondary;
                      _page = 1;
                    }),
                    icon: Icon(
                      _showSecondary
                          ? Icons.expand_less_rounded
                          : Icons.expand_more_rounded,
                      size: 18,
                    ),
                    label: Text(
                      _showSecondary
                          ? 'Hide waiting & signed'
                          : 'Show waiting (${waiting.length}) & fully signed '
                                '(${completed.length})',
                      style: const TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ),
              ],
              if (pageWaiting.isNotEmpty)
                _buildSection(
                  context,
                  title: 'Waiting on other signers',
                  entries: pageWaiting,
                  accent: muted,
                ),
              if (pageCompleted.isNotEmpty)
                _buildSection(
                  context,
                  title: 'Fully signed',
                  entries: pageCompleted,
                  accent: const Color(0xFF15803D),
                ),
            ],
            if (pageCount > 1) ...[
              const SizedBox(height: 12),
              _RequiredActionsPager(
                page: page,
                pageCount: pageCount,
                rangeStart: pageStart + 1,
                rangeEnd: pageEnd,
                total: visibleCount,
                onPageChanged: (value) => setState(() => _page = value),
              ),
            ],
            if (allEntries.isNotEmpty) ...[
              const SizedBox(height: 10),
              Divider(
                height: 1,
                color: DocuTrackerTokens.borderSubtleOf(context),
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Icon(Icons.info_outline_rounded, size: 13, color: muted),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      'DTR, RSP, and L&D records remain managed by their source modules.',
                      style: TextStyle(color: muted, fontSize: 11),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ],
      ),
    );
  }

  Widget _buildSection(
    BuildContext context, {
    required String title,
    required List<_RequiredActionEntry> entries,
    Color? accent,
  }) {
    // Group cards under module labels within the section.
    final byModule = <String, List<_RequiredActionEntry>>{};
    for (final entry in entries) {
      byModule.putIfAbsent(_moduleKey(entry), () => []).add(entry);
    }
    final modules = byModule.keys.toList()..sort(_compareModules);
    final sectionAccent = accent ?? DocuTrackerTokens.brand;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 14),
        LayoutBuilder(
          builder: (context, headerConstraints) {
            final titleWidget = Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontWeight: FontWeight.w800,
                fontSize: 12,
                color: DocuTrackerTokens.textSecondaryOf(context),
                letterSpacing: 0.25,
              ),
            );
            final showRule = headerConstraints.maxWidth >= 300;
            return Row(
              children: [
                Container(
                  width: 7,
                  height: 7,
                  decoration: BoxDecoration(
                    color: sectionAccent,
                    shape: BoxShape.circle,
                  ),
                ),
                const SizedBox(width: 7),
                if (showRule) ...[
                  titleWidget,
                  const SizedBox(width: 10),
                  Expanded(
                    child: Divider(
                      height: 1,
                      color: DocuTrackerTokens.borderSubtleOf(context),
                    ),
                  ),
                ] else
                  Expanded(child: titleWidget),
              ],
            );
          },
        ),
        for (final module in modules) ...[
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerLeft,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2.5),
              decoration: BoxDecoration(
                color: DocuTrackerTokens.insetOf(context),
                borderRadius: BorderRadius.circular(6),
                border: Border.all(
                  color: DocuTrackerTokens.borderSubtleOf(context),
                ),
              ),
              child: Text(
                module,
                style: TextStyle(
                  fontWeight: FontWeight.w700,
                  fontSize: 11,
                  color: DocuTrackerTokens.textSecondaryOf(context),
                ),
              ),
            ),
          ),
          const SizedBox(height: 6),
          LayoutBuilder(
            builder: (context, constraints) {
              const spacing = 10.0;
              final columns = constraints.maxWidth >= 1120
                  ? 3
                  : constraints.maxWidth >= 680
                  ? 2
                  : 1;
              final itemWidth =
                  (constraints.maxWidth - spacing * (columns - 1)) / columns;
              return Wrap(
                spacing: spacing,
                runSpacing: spacing,
                children: byModule[module]!
                    .map(
                      (entry) => SizedBox(
                        width: itemWidth,
                        child: _buildActionCard(context, entry),
                      ),
                    )
                    .toList(growable: false),
              );
            },
          ),
        ],
      ],
    );
  }

  Widget _buildActionCard(BuildContext context, _RequiredActionEntry entry) {
    final document = entry.document;
    final request = entry.sourceRequest;
    final isDtr = document?.sourceModule == 'dtr';
    final sourceLabel = request != null
        ? '${request.sourceModule == 'ld' ? 'L&D' : 'RSP'} · ${request.formName}'
        : isDtr
        ? 'DTR · ${document?.sourceTable == 'locator_slips'
              ? 'Locator'
              : document?.sourceTable == 'overtime_requests'
              ? 'Overtime'
              : 'Leave'}'
        : 'DocuTracker';
    final title = _cleanTitle(
      request?.title ?? document?.title ?? 'Required action',
    );
    final needsSetup = request?.requiresSetup == true;
    final canSignNow = request?.hasUnsignedAssignedSlot == true;
    final fullySigned = request != null && !needsSetup && request.isFullySigned;
    final alreadySigned =
        request != null &&
        !needsSetup &&
        !canSignNow &&
        (fullySigned || request.viewerHasCompletedAssignedSlots);
    final awaitingOthers =
        request != null &&
        !needsSetup &&
        !canSignNow &&
        !alreadySigned &&
        request.hasPendingAssignedSignature;
    final partiallySigned =
        request != null && !fullySigned && request.signedCount > 0;
    final signatureProgress = request == null
        ? ''
        : '${request.signedCount} of '
              '${request.signatureBundle.signatures.length} signed · ';
    final documentActionPending =
        document != null &&
        request == null &&
        (document.sourceAction ?? '').trim().isNotEmpty;
    final isNativeDocumentCard = document != null && request == null;
    final unassignedCount = request == null
        ? 0
        : request.signatureBundle.signatures
              .where((signature) => signature.assignedSignerId.trim().isEmpty)
              .length;
    final actionLabel = request != null
        ? needsSetup
              ? 'Assign required signers'
              : canSignNow
              ? 'Review and sign'
              : alreadySigned
              ? 'View signed form'
              : awaitingOthers
              ? 'View signature status'
              : 'Review and sign'
        : document?.sourceActionLabel ?? 'Review document';
    final sourceModuleLabel = request == null
        ? docuTrackerSourceModuleLabel(document?.sourceModule)
        : null;
    final pendingSigners = request?.pendingSignerNames ?? const <String>[];
    final waitingHint = request?.viewerWaitingOnLabel != null
        ? 'You sign after ${request!.viewerWaitingOnLabel}'
        : alreadySigned
        ? pendingSigners.isEmpty
              ? 'You already signed — reopen to review'
              : 'You signed — waiting on ${pendingSigners.join(', ')}'
        : awaitingOthers
        ? pendingSigners.isEmpty
              ? 'Assigned signer has not signed yet'
              : 'Waiting on ${pendingSigners.join(', ')}'
        : 'Awaiting your e-signature';
    final statusHint = request == null
        ? sourceModuleLabel == null ||
                  (document?.sourceStatus ?? '').trim().isEmpty
              ? null
              : docuTrackerLinkedSourceStatusText(
                  sourceModule: document!.sourceModule!.toLowerCase(),
                  status: document.sourceStatus!,
                ).description
        : needsSetup
        ? unassignedCount > 0
              ? '$unassignedCount signer${unassignedCount == 1 ? '' : 's'} still unassigned'
              : 'Assign required signers before this form can be completed'
        : canSignNow
        ? '${partiallySigned ? signatureProgress : ''}Awaiting your e-signature'
        : fullySigned
        ? 'All signatures complete'
        : '${partiallySigned ? signatureProgress : ''}$waitingHint';
    final chipLabel = needsSetup
        ? 'Needs setup'
        : documentActionPending && sourceModuleLabel != null
        ? 'Action'
        : canSignNow || documentActionPending
        ? 'Sign'
        : fullySigned
        ? 'Signed'
        : partiallySigned
        ? 'Partially signed'
        : alreadySigned
        ? 'Signed'
        : awaitingOthers
        ? 'Pending'
        : 'Sign';
    final showEsignChip = request != null || documentActionPending;
    final muted = DocuTrackerTokens.textMutedOf(context);
    final setupAccent = DocuTrackerTokens.accentTextOf(
      context,
      light: const Color(0xFFB45309),
      dark: const Color(0xFFFCD34D),
    );

    final cardAccent = needsSetup
        ? setupAccent
        : fullySigned
        ? const Color(0xFF15803D)
        : isDtr
        ? DocuTrackerTokens.escalatedBlue
        : DocuTrackerTokens.brand;
    final isDark = DocuTrackerTokens.isDark(context);
    final iconBg = isDark
        ? cardAccent.withValues(alpha: 0.16)
        : cardAccent.withValues(alpha: 0.10);

    // Transparent Material + Ink so the hover/pressed overlay paints above
    // the panel's filled card instead of underneath it.
    return Material(
      type: MaterialType.transparency,
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: () async {
          if (request != null) {
            await showDocuTrackerSourceSignatureRequestDialog(
              context,
              request: request,
            );
            await widget.onRefreshSignatures();
            return;
          }
          if (document != null) await widget.onDocumentTap(document);
        },
        child: Ink(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            border: Border.all(
              color: needsSetup
                  ? const Color(0xFFF59E0B).withValues(alpha: 0.55)
                  : DocuTrackerTokens.borderSubtleOf(context),
            ),
            borderRadius: BorderRadius.circular(12),
            color: needsSetup
                ? DocuTrackerTokens.tintOf(
                    context,
                    light: const Color(0xFFFFFBEB).withValues(alpha: 0.7),
                    accent: const Color(0xFFF59E0B),
                    darkAlpha: 0.1,
                  )
                : DocuTrackerTokens.surfaceOf(context),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 34,
                height: 34,
                margin: const EdgeInsets.only(top: 1),
                decoration: BoxDecoration(
                  color: iconBg,
                  borderRadius: BorderRadius.circular(9),
                ),
                child: Icon(
                  request != null
                      ? (needsSetup
                            ? Icons.person_add_alt_1_rounded
                            : Icons.draw_outlined)
                      : isDtr
                      ? Icons.event_note_rounded
                      : Icons.description_outlined,
                  size: 18,
                  color: DocuTrackerTokens.toneOf(context, cardAccent),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            sourceLabel,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: muted,
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        if (isNativeDocumentCard) ...[
                          const SizedBox(width: 6),
                          DocuTrackerStatusBadge(
                            status: document.status,
                            compact: true,
                            label: _statusLabel(document, document.status),
                          ),
                        ] else if (showEsignChip) ...[
                          const SizedBox(width: 6),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 7,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: needsSetup
                                  ? const Color(
                                      0xFFF59E0B,
                                    ).withValues(alpha: 0.16)
                                  : DocuTrackerTokens.brand.withValues(
                                      alpha: 0.12,
                                    ),
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(
                              chipLabel,
                              style: TextStyle(
                                color: needsSetup
                                    ? setupAccent
                                    : DocuTrackerTokens.brand,
                                fontSize: 10,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w700,
                        color: DocuTrackerTokens.textPrimaryOf(context),
                      ),
                    ),
                    const SizedBox(height: 4),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            actionLabel,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: needsSetup
                                  ? setupAccent
                                  : DocuTrackerTokens.brand,
                              fontSize: 12,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        Icon(
                          Icons.arrow_forward_rounded,
                          size: 14,
                          color: needsSetup
                              ? setupAccent
                              : DocuTrackerTokens.brand,
                        ),
                      ],
                    ),
                    if (statusHint != null) ...[
                      const SizedBox(height: 2),
                      Text(
                        statusHint,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: muted, fontSize: 11),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RequiredActionEntry {
  const _RequiredActionEntry.document(this.document) : sourceRequest = null;
  const _RequiredActionEntry.source(this.sourceRequest) : document = null;

  final DocuTrackerDocument? document;
  final DocuTrackerRspSignatureRequest? sourceRequest;
}

class _RequiredActionsPager extends StatelessWidget {
  const _RequiredActionsPager({
    required this.page,
    required this.pageCount,
    required this.rangeStart,
    required this.rangeEnd,
    required this.total,
    required this.onPageChanged,
  });

  final int page;
  final int pageCount;
  final int rangeStart;
  final int rangeEnd;
  final int total;
  final ValueChanged<int> onPageChanged;

  /// Page numbers to show; null marks a gap.
  List<int?> _pageNumbers() {
    if (pageCount <= 5) {
      return [for (var i = 1; i <= pageCount; i++) i];
    }
    final first = (page - 1).clamp(2, pageCount - 3);
    final last = (page + 1).clamp(4, pageCount - 1);
    return [
      1,
      if (first > 2) null,
      for (var i = first; i <= last; i++) i,
      if (last < pageCount - 1) null,
      pageCount,
    ];
  }

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    return Wrap(
      key: const ValueKey('docutracker-required-actions-pager'),
      alignment: WrapAlignment.spaceBetween,
      crossAxisAlignment: WrapCrossAlignment.center,
      spacing: 12,
      runSpacing: 6,
      children: [
        Text(
          'Showing $rangeStart–$rangeEnd of $total',
          key: const ValueKey('docutracker-required-actions-page-label'),
          style: TextStyle(fontSize: 12, color: muted),
        ),
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            IconButton(
              key: const ValueKey('docutracker-required-actions-prev'),
              tooltip: 'Previous page',
              visualDensity: VisualDensity.compact,
              onPressed: page > 1 ? () => onPageChanged(page - 1) : null,
              icon: const Icon(Icons.chevron_left_rounded),
            ),
            for (final number in _pageNumbers())
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 3),
                child: number == null
                    ? Text('…', style: TextStyle(color: muted))
                    : _RequiredActionsPagePill(
                        number: number,
                        selected: number == page,
                        onTap: () => onPageChanged(number),
                      ),
              ),
            IconButton(
              key: const ValueKey('docutracker-required-actions-next'),
              tooltip: 'Next page',
              visualDensity: VisualDensity.compact,
              onPressed: page < pageCount
                  ? () => onPageChanged(page + 1)
                  : null,
              icon: const Icon(Icons.chevron_right_rounded),
            ),
          ],
        ),
      ],
    );
  }
}

class _RequiredActionsPagePill extends StatelessWidget {
  const _RequiredActionsPagePill({
    required this.number,
    required this.selected,
    required this.onTap,
  });

  final int number;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      key: ValueKey('docutracker-required-actions-page-$number'),
      color: selected
          ? DocuTrackerTokens.brand
          : DocuTrackerTokens.surfaceOf(context),
      borderRadius: BorderRadius.circular(8),
      child: InkWell(
        onTap: selected ? null : onTap,
        borderRadius: BorderRadius.circular(8),
        child: Container(
          constraints: const BoxConstraints(minWidth: 32),
          height: 32,
          alignment: Alignment.center,
          padding: const EdgeInsets.symmetric(horizontal: 6),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(8),
            border: selected
                ? null
                : Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
          ),
          child: Text(
            '$number',
            style: TextStyle(
              fontWeight: FontWeight.w700,
              color: selected
                  ? Colors.white
                  : DocuTrackerTokens.textMutedOf(context),
            ),
          ),
        ),
      ),
    );
  }
}

class _EmptyState extends StatelessWidget {
  const _EmptyState({
    this.onCreateTap,
    this.hasActiveFilters = false,
    this.onClearFilters,
  });

  final VoidCallback? onCreateTap;
  final bool hasActiveFilters;
  final VoidCallback? onClearFilters;

  @override
  Widget build(BuildContext context) {
    final canCreate = onCreateTap != null;
    final filteredEmpty = hasActiveFilters;

    return Container(
      key: const ValueKey('docutracker-documents-empty'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(vertical: 72, horizontal: 32),
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              // Illustration circle
              Container(
                width: 88,
                height: 88,
                decoration: BoxDecoration(
                  color: canCreate || filteredEmpty
                      ? DocuTrackerTokens.insetOf(context)
                      : DocuTrackerTokens.borderSubtleOf(
                          context,
                        ).withValues(alpha: 0.4),
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  filteredEmpty
                      ? Icons.filter_alt_off_rounded
                      : canCreate
                      ? Icons.description_outlined
                      : Icons.inbox_outlined,
                  size: 40,
                  color: canCreate || filteredEmpty
                      ? DocuTrackerTokens.terracotta
                      : DocuTrackerTokens.textMutedOf(context),
                ),
              ),
              const SizedBox(height: 24),

              // Title
              Text(
                filteredEmpty
                    ? 'No documents match these filters'
                    : canCreate
                    ? 'No documents yet'
                    : 'No documents assigned to you',
                style: TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.w700,
                  color: DocuTrackerTokens.textPrimaryOf(context),
                  height: 1.3,
                ),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 10),

              // Subtext
              Text(
                filteredEmpty
                    ? 'Try clearing filters or search to see more documents in your list.'
                    : canCreate
                    ? 'Create your first document to begin a workflow. It will be routed to the assigned reviewers automatically.'
                    : 'Documents assigned to you for review will appear here. You will also receive a notification when action is required.',
                style: DocuTrackerTokens.subtitleStyle(context),
                textAlign: TextAlign.center,
              ),
              if (filteredEmpty && onClearFilters != null) ...[
                const SizedBox(height: 20),
                OutlinedButton.icon(
                  key: const ValueKey('docutracker-empty-clear-filters'),
                  onPressed: onClearFilters,
                  icon: const Icon(Icons.filter_alt_off_rounded, size: 18),
                  label: const Text('Clear filters'),
                ),
              ],

              // Extra info for read-only users
              if (!canCreate) ...[
                const SizedBox(height: 20),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 12,
                  ),
                  decoration: BoxDecoration(
                    color: DocuTrackerTokens.insetOf(context),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(
                      color: DocuTrackerTokens.borderSubtleOf(context),
                    ),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.info_outline_rounded,
                        size: 16,
                        color: DocuTrackerTokens.textMutedOf(context),
                      ),
                      const SizedBox(width: 8),
                      Flexible(
                        child: Text(
                          'Only selected personnel are authorized to create documents.',
                          style: DocuTrackerTokens.metaStyle(context),
                        ),
                      ),
                    ],
                  ),
                ),
              ],

              // CTA — only shown when user has permission
              if (canCreate) ...[
                const SizedBox(height: 28),
                FilledButton.icon(
                  onPressed: onCreateTap,
                  icon: const Icon(Icons.note_add_rounded, size: 19),
                  label: const Text('Create Draft'),
                  style: DocuTrackerStyles.primaryBrandButtonStyle(context),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _DocumentList extends StatefulWidget {
  const _DocumentList({
    required this.documents,
    required this.isAdmin,
    required this.userId,
    required this.onRefresh,
    required this.searchQuery,
    required this.sortByDeadline,
    this.hasActiveFilters = false,
    this.onClearFilters,
  });

  final List<DocuTrackerDocument> documents;
  final bool isAdmin;
  final String userId;
  final VoidCallback onRefresh;
  final String searchQuery;
  final bool sortByDeadline;
  final bool hasActiveFilters;
  final VoidCallback? onClearFilters;

  @override
  State<_DocumentList> createState() => _DocumentListState();
}

class _DocumentListState extends State<_DocumentList> {
  static const _pageSize = 10;
  int _page = 0;

  @override
  void didUpdateWidget(covariant _DocumentList oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.searchQuery != widget.searchQuery ||
        oldWidget.sortByDeadline != widget.sortByDeadline ||
        !identical(oldWidget.documents, widget.documents)) {
      _page = 0;
    }
  }

  @override
  Widget build(BuildContext context) {
    final documents = widget.documents;
    final searchQuery = widget.searchQuery;
    final isAdmin = widget.isAdmin;
    final userId = widget.userId;
    final onRefresh = widget.onRefresh;
    var filtered = documents
        .where((doc) => docuTrackerDocumentMatchesSearch(doc, searchQuery))
        .toList();

    if (widget.sortByDeadline) {
      filtered.sort((a, b) {
        if (a.deadlineTime == null && b.deadlineTime == null) return 0;
        if (a.deadlineTime == null) return 1;
        if (b.deadlineTime == null) return -1;
        return a.deadlineTime!.compareTo(b.deadlineTime!);
      });
    }

    if (filtered.isEmpty) {
      return Container(
        key: const ValueKey('docutracker-documents-no-results'),
        width: double.infinity,
        padding: const EdgeInsets.symmetric(vertical: 48, horizontal: 32),
        decoration: DocuTrackerTokens.cardDecoration(context: context),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 64,
              height: 64,
              decoration: BoxDecoration(
                color: DocuTrackerTokens.insetOf(context),
                shape: BoxShape.circle,
              ),
              child: Icon(
                Icons.search_off_rounded,
                size: 32,
                color: DocuTrackerTokens.textMutedOf(context),
              ),
            ),
            const SizedBox(height: 16),
            Text(
              'No matching documents',
              style: DocuTrackerTokens.titleStyle(context),
            ),
            const SizedBox(height: 8),
            Text(
              'Try adjusting your search or filter criteria.',
              style: DocuTrackerTokens.subtitleStyle(context),
              textAlign: TextAlign.center,
            ),
            if (widget.onClearFilters != null) ...[
              const SizedBox(height: 18),
              OutlinedButton.icon(
                key: const ValueKey('docutracker-no-results-clear'),
                onPressed: widget.onClearFilters,
                icon: const Icon(Icons.filter_alt_off_rounded, size: 18),
                label: const Text('Clear search & filters'),
              ),
            ],
          ],
        ),
      );
    }

    final pageCount = (filtered.length / _pageSize).ceil().clamp(1, 999999);
    final page = _page.clamp(0, pageCount - 1);
    final start = page * _pageSize;
    final pageDocuments = filtered
        .skip(start)
        .take(_pageSize)
        .toList(growable: false);
    final end = start + pageDocuments.length;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  filtered.length == documents.length
                      ? 'Showing $end of ${filtered.length} document${filtered.length == 1 ? '' : 's'}'
                      : 'Showing $end of ${filtered.length} match${filtered.length == 1 ? '' : 'es'}'
                            ' (${documents.length} total)',
                  key: const ValueKey('docutracker-document-count'),
                  style: DocuTrackerTokens.metaStyle(context),
                ),
              ),
              if (widget.hasActiveFilters && widget.onClearFilters != null)
                TextButton(
                  onPressed: widget.onClearFilters,
                  child: const Text('Reset'),
                ),
            ],
          ),
        ),
        LayoutBuilder(
          builder: (context, constraints) {
            if (constraints.maxWidth >= 860) {
              return _DocumentTable(
                documents: pageDocuments,
                isAdmin: isAdmin,
                userId: userId,
                onRefresh: onRefresh,
              );
            }
            return Column(
              children: pageDocuments.map((doc) {
                final statusForUi = docuTrackerStatusForDisplay(doc);
                final isOverdue = statusForUi == DocumentStatus.overdue;
                return _DocumentRowCard(
                  doc: doc,
                  statusForUi: statusForUi,
                  isOverdue: isOverdue,
                  isAdmin: isAdmin,
                  userId: userId,
                  onRefresh: onRefresh,
                );
              }).toList(),
            );
          },
        ),
        const SizedBox(height: 8),
        _DocumentPager(
          page: page,
          pageCount: pageCount,
          totalCount: filtered.length,
          pageSize: _pageSize,
          onPageChanged: (value) => setState(() => _page = value),
        ),
      ],
    );
  }
}

class _DocumentPager extends StatelessWidget {
  const _DocumentPager({
    required this.page,
    required this.pageCount,
    required this.totalCount,
    required this.pageSize,
    required this.onPageChanged,
  });

  final int page;
  final int pageCount;
  final int totalCount;
  final int pageSize;
  final ValueChanged<int> onPageChanged;

  @override
  Widget build(BuildContext context) {
    if (pageCount <= 1) return const SizedBox.shrink();
    final canGoBack = page > 0;
    final canGoForward = page < pageCount - 1;
    final muted = DocuTrackerTokens.textMutedOf(context);
    final start = page * pageSize + 1;
    final end = ((page + 1) * pageSize).clamp(0, totalCount);
    Widget arrow({
      required IconData icon,
      required String tooltip,
      required int? target,
    }) {
      return IconButton(
        tooltip: tooltip,
        visualDensity: VisualDensity.compact,
        color: muted,
        onPressed: target == null ? null : () => onPageChanged(target),
        icon: Icon(icon, size: 20),
      );
    }

    return Row(
      key: const ValueKey('docutracker-document-pager'),
      children: [
        Expanded(
          child: Text(
            '$start–$end of $totalCount',
            style: TextStyle(fontSize: 12, color: muted),
          ),
        ),
        arrow(
          icon: Icons.keyboard_double_arrow_left_rounded,
          tooltip: 'First page',
          target: canGoBack ? 0 : null,
        ),
        arrow(
          icon: Icons.chevron_left_rounded,
          tooltip: 'Previous page',
          target: canGoBack ? page - 1 : null,
        ),
        Container(
          constraints: const BoxConstraints(minWidth: 30),
          height: 30,
          alignment: Alignment.center,
          padding: const EdgeInsets.symmetric(horizontal: 8),
          decoration: BoxDecoration(
            color: DocuTrackerTokens.tintOf(
              context,
              light: const Color(0xFFEFF6FF),
              accent: const Color(0xFF3B82F6),
            ),
            borderRadius: BorderRadius.circular(8),
            border: Border.all(
              color: DocuTrackerTokens.toneOf(context, const Color(0xFF3B82F6)),
            ),
          ),
          child: Text(
            '${page + 1}',
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w700,
              color: DocuTrackerTokens.toneOf(context, const Color(0xFF1D4ED8)),
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.only(left: 6),
          child: Text(
            'of $pageCount',
            style: TextStyle(fontSize: 12, color: muted),
          ),
        ),
        arrow(
          icon: Icons.chevron_right_rounded,
          tooltip: 'Next page',
          target: canGoForward ? page + 1 : null,
        ),
        arrow(
          icon: Icons.keyboard_double_arrow_right_rounded,
          tooltip: 'Last page',
          target: canGoForward ? pageCount - 1 : null,
        ),
      ],
    );
  }
}

const _documentTableFlex = (title: 4, type: 2, status: 2, deadline: 2);

class _DocumentTable extends StatelessWidget {
  const _DocumentTable({
    required this.documents,
    required this.isAdmin,
    required this.userId,
    required this.onRefresh,
  });

  final List<DocuTrackerDocument> documents;
  final bool isAdmin;
  final String userId;
  final VoidCallback onRefresh;

  @override
  Widget build(BuildContext context) {
    final headerStyle = TextStyle(
      fontSize: 12,
      fontWeight: FontWeight.w600,
      letterSpacing: 0.2,
      color: DocuTrackerTokens.textMutedOf(context),
    );
    return Column(
      key: const ValueKey('docutracker-document-table'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 12),
          decoration: BoxDecoration(
            color: DocuTrackerTokens.insetOf(context),
            borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
            border: Border.all(
              color: DocuTrackerTokens.borderSubtleOf(context),
            ),
          ),
          child: Row(
            children: [
              Expanded(
                flex: _documentTableFlex.title,
                child: Text('Document', style: headerStyle),
              ),
              const SizedBox(width: 12),
              Expanded(
                flex: _documentTableFlex.type,
                child: Text('Type', style: headerStyle),
              ),
              const SizedBox(width: 12),
              Expanded(
                flex: _documentTableFlex.status,
                child: Text('Status', style: headerStyle),
              ),
              const SizedBox(width: 12),
              Expanded(
                flex: _documentTableFlex.deadline,
                child: Text('Deadline', style: headerStyle),
              ),
              const SizedBox(width: 12),
              SizedBox(width: 168, child: Text('Assignee', style: headerStyle)),
              const SizedBox(width: 64),
            ],
          ),
        ),
        const SizedBox(height: 10),
        for (final doc in documents)
          _DocumentTableRow(
            doc: doc,
            userId: userId,
            isAdmin: isAdmin,
            onDeleted: onRefresh,
            onTap: () => openDocuTrackerDocumentDetail(
              context,
              document: doc,
              isAdmin: isAdmin,
              userId: userId,
              onReturned: onRefresh,
            ),
          ),
      ],
    );
  }
}

class _DocumentTableRow extends StatefulWidget {
  const _DocumentTableRow({
    required this.doc,
    required this.userId,
    required this.isAdmin,
    required this.onTap,
    required this.onDeleted,
  });

  final DocuTrackerDocument doc;
  final String userId;
  final bool isAdmin;
  final Future<void> Function() onTap;
  final VoidCallback onDeleted;

  @override
  State<_DocumentTableRow> createState() => _DocumentTableRowState();
}

class _DocumentTableRowState extends State<_DocumentTableRow> {
  bool _hovered = false;
  bool _opening = false;

  static const _typeChipColors = <String, (Color, Color)>{
    'ld': (Color(0xFFEEF0FB), Color(0xFF4F5BA8)),
    'rsp': (Color(0xFFEAF5F0), Color(0xFF2F7A5B)),
  };

  Future<void> _open() async {
    if (_opening) return;
    setState(() => _opening = true);
    try {
      await widget.onTap();
    } finally {
      if (mounted) setState(() => _opening = false);
    }
  }

  String _dateRange(BuildContext context) {
    final created = widget.doc.createdAt?.toLocal();
    final updated = widget.doc.updatedAt?.toLocal();
    final l10n = MaterialLocalizations.of(context);
    if (created == null && updated == null) return '';
    if (created == null || updated == null) {
      return l10n.formatShortDate((created ?? updated)!);
    }
    final sameDay =
        created.year == updated.year &&
        created.month == updated.month &&
        created.day == updated.day;
    if (sameDay) return l10n.formatShortDate(created);
    if (created.year == updated.year) {
      return '${l10n.formatShortMonthDay(created)} - '
          '${l10n.formatShortDate(updated)}';
    }
    return '${l10n.formatShortDate(created)} - '
        '${l10n.formatShortDate(updated)}';
  }

  double _progressFor(DocuTrackerDocument doc, DocumentStatus status) {
    if (status == DocumentStatus.pending &&
        DocuTrackerDocumentVisibility.isWorkInProgressDraft(doc)) {
      return 0.2;
    }
    return switch (status) {
      DocumentStatus.pending => 0.3,
      DocumentStatus.returned => 0.4,
      DocumentStatus.inReview ||
      DocumentStatus.overdue ||
      DocumentStatus.escalated => 0.6,
      DocumentStatus.approved ||
      DocumentStatus.rejected ||
      DocumentStatus.cancelled => 1.0,
    };
  }

  Color _progressColor(DocumentStatus status) => switch (status) {
    DocumentStatus.rejected ||
    DocumentStatus.cancelled => const Color(0xFFDC2626),
    _ => DocuTrackerStatusTheme.foreground(status),
  };

  @override
  Widget build(BuildContext context) {
    final doc = widget.doc;
    final statusForUi = docuTrackerStatusForDisplay(doc);
    final isOverdue = statusForUi == DocumentStatus.overdue;
    final isEscalated = doc.status == DocumentStatus.escalated;
    final typeName = documentTypeFromString(doc.documentType).displayName;
    final (chipBg, chipFg) =
        _typeChipColors[doc.documentType.trim().toLowerCase()] ??
        (const Color(0xFFF6EBDD), const Color(0xFF8A5A2B));
    final dateRange = _dateRange(context);
    final deadline = doc.deadlineTime;
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final textMuted = DocuTrackerTokens.textMutedOf(context);
    final overdueText = DocuTrackerTokens.accentTextOf(
      context,
      light: const Color(0xFF991B1B),
      dark: const Color(0xFFFCA5A5),
    );

    Color background = DocuTrackerTokens.surfaceOf(context);
    if (isOverdue) {
      background = DocuTrackerTokens.tintOf(
        context,
        light: const Color(0xFFFEF2F2),
        accent: DocuTrackerTokens.overdueAccent,
      );
    } else if (isEscalated) {
      background = DocuTrackerTokens.tintOf(
        context,
        light: const Color(0xFFF5F3FF),
        accent: const Color(0xFF8B5CF6),
      );
    } else if (_hovered) {
      background = DocuTrackerTokens.hoverSurfaceOf(
        context,
        light: const Color(0xFFF0F5FF),
      );
    }

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Material(
        color: background,
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onHover: (value) => setState(() => _hovered = value),
          onTap: _opening ? null : _open,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 140),
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(12),
              border: Border.all(
                color: _hovered
                    ? DocuTrackerTokens.hoverBorderOf(
                        context,
                        light: const Color(0xFFBFD3F5),
                      )
                    : DocuTrackerTokens.borderSubtleOf(context),
              ),
            ),
            child: Semantics(
              button: true,
              label: 'Open document ${doc.title}',
              child: Row(
                children: [
                  Expanded(
                    flex: _documentTableFlex.title,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Tooltip(
                          message: doc.title,
                          waitDuration: const Duration(milliseconds: 450),
                          child: Text(
                            doc.title,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w700,
                              height: 1.25,
                              color: isOverdue ? overdueText : textPrimary,
                            ),
                          ),
                        ),
                        if (!doc.sourceOnly && doc.classification != null)
                          DocuTrackerClassificationLabel(doc.classification!),
                        Builder(
                          builder: (context) {
                            final meta = [
                              if (doc.documentNumber != null &&
                                  doc.documentNumber!.trim().isNotEmpty)
                                doc.documentNumber!.trim(),
                              if (dateRange.isNotEmpty) dateRange,
                            ].join(' · ');
                            if (meta.isEmpty) return const SizedBox.shrink();
                            return Padding(
                              padding: const EdgeInsets.only(top: 4),
                              child: Text(
                                meta,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 12,
                                  color: textMuted,
                                ),
                              ),
                            );
                          },
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    flex: _documentTableFlex.type,
                    child: Align(
                      alignment: Alignment.centerLeft,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 9,
                          vertical: 4,
                        ),
                        decoration: BoxDecoration(
                          color: DocuTrackerTokens.tintOf(
                            context,
                            light: chipBg,
                            accent: chipFg,
                            darkAlpha: 0.28,
                          ),
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text(
                          typeName.toUpperCase(),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.w700,
                            letterSpacing: 0.4,
                            color: DocuTrackerTokens.toneOf(context, chipFg),
                          ),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    flex: _documentTableFlex.status,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        DocuTrackerStatusBadge(
                          status: statusForUi,
                          compact: true,
                          label: _statusLabel(doc, statusForUi),
                        ),
                        const SizedBox(height: 6),
                        ClipRRect(
                          borderRadius: BorderRadius.circular(2),
                          child: SizedBox(
                            width: 46,
                            height: 3,
                            child: LinearProgressIndicator(
                              value: _progressFor(doc, statusForUi),
                              backgroundColor: DocuTrackerTokens.raisedOf(
                                context,
                                light: const Color(0xFFE5E7EB),
                              ),
                              color: _progressColor(statusForUi),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    flex: _documentTableFlex.deadline,
                    child: Text(
                      deadline == null
                          ? 'No deadline'
                          : MaterialLocalizations.of(
                              context,
                            ).formatShortDate(deadline.toLocal()),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: deadline == null
                            ? FontWeight.w400
                            : FontWeight.w700,
                        color: isOverdue
                            ? DocuTrackerTokens.accentTextOf(
                                context,
                                light: const Color(0xFFB91C1C),
                                dark: const Color(0xFFFCA5A5),
                              )
                            : (deadline == null ? textMuted : textPrimary),
                      ),
                    ),
                  ),
                  const SizedBox(width: 12),
                  SizedBox(
                    width: 168,
                    child: Row(
                      children: [
                        Icon(
                          Icons.person_outline_rounded,
                          size: 15,
                          color: textMuted,
                        ),
                        const SizedBox(width: 5),
                        Expanded(
                          child: Tooltip(
                            message: _assigneeLabel(doc),
                            waitDuration: const Duration(milliseconds: 450),
                            child: Text(
                              _assigneeLabel(doc),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 13,
                                color: textPrimary,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  SizedBox(
                    width: 64,
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.end,
                      children: [
                        DocuTrackerDeleteDraftButton(
                          doc: doc,
                          userId: widget.userId,
                          isAdmin: widget.isAdmin,
                          onDeleted: widget.onDeleted,
                        ),
                        Icon(
                          Icons.chevron_right_rounded,
                          color: _hovered
                              ? DocuTrackerTokens.textSecondaryOf(context)
                              : textMuted,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _DocumentRowCard extends StatefulWidget {
  const _DocumentRowCard({
    required this.doc,
    required this.statusForUi,
    required this.isOverdue,
    required this.isAdmin,
    required this.userId,
    required this.onRefresh,
  });

  final DocuTrackerDocument doc;
  final DocumentStatus statusForUi;
  final bool isOverdue;
  final bool isAdmin;
  final String userId;
  final VoidCallback onRefresh;

  @override
  State<_DocumentRowCard> createState() => _DocumentRowCardState();
}

class _DocumentRowCardState extends State<_DocumentRowCard> {
  bool _isHovered = false;
  bool _opening = false;

  static const _typeColors = <String, Color>{
    'memo': Color(0xFF3B82F6),
    'purchaseRequest': Color(0xFF8B5CF6),
  };
  static const _typeIcons = <String, IconData>{
    'memo': Icons.description_rounded,
    'purchaseRequest': Icons.receipt_long_rounded,
  };

  Color get _statusColor =>
      DocuTrackerStatusTheme.foreground(widget.statusForUi);

  String _deadlineLabel() {
    final dl = widget.doc.deadlineTime;
    if (dl == null) return '';
    final diff = dl.difference(DateTime.now());
    if (diff.isNegative) return 'Overdue';
    final d = diff.inDays;
    final h = diff.inHours % 24;
    if (d > 0) return '$d days left';
    if (h > 0) return '${diff.inHours}h left';
    final m = diff.inMinutes % 60;
    return '${m}m left';
  }

  bool get _isUrgent {
    final dl = widget.doc.deadlineTime;
    if (dl == null) return false;
    return dl.difference(DateTime.now()).inHours < 24 &&
        !dl.difference(DateTime.now()).isNegative;
  }

  Future<void> _openDetail() async {
    if (_opening) return;
    setState(() => _opening = true);
    try {
      await openDocuTrackerDocumentDetail(
        context,
        document: widget.doc,
        isAdmin: widget.isAdmin,
        userId: widget.userId,
        onReturned: widget.onRefresh,
      );
    } finally {
      if (mounted) setState(() => _opening = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final doc = widget.doc;
    final isOverdue = widget.isOverdue;
    final typeColor = _typeColors[doc.documentType] ?? const Color(0xFF6B7280);
    final typeIcon = _typeIcons[doc.documentType] ?? Icons.article_rounded;
    final docTypeName = documentTypeFromString(doc.documentType).displayName;
    final deadlineLabel = _deadlineLabel();
    final isTerminal =
        doc.status == DocumentStatus.approved ||
        doc.status == DocumentStatus.rejected;
    final isEscalated = doc.status == DocumentStatus.escalated;

    final dark = DocuTrackerTokens.isDark(context);
    final overdueText = DocuTrackerTokens.accentTextOf(
      context,
      light: const Color(0xFF991B1B),
      dark: const Color(0xFFFCA5A5),
    );
    final urgentText = DocuTrackerTokens.accentTextOf(
      context,
      light: const Color(0xFFDC2626),
      dark: const Color(0xFFFCA5A5),
    );
    final secondaryText = dark
        ? DocuTrackerTokens.textSecondaryDark
        : const Color(0xFF4B5563);
    final mutedText = dark
        ? DocuTrackerTokens.textMutedDark
        : const Color(0xFF6B7280);
    final faintText = dark ? const Color(0xFF4B5563) : const Color(0xFFD1D5DB);

    // Background logic
    Color bgColor = DocuTrackerTokens.surfaceOf(context);
    if (isOverdue) {
      bgColor = DocuTrackerTokens.overduePinkOf(context);
    } else if (isEscalated) {
      bgColor = DocuTrackerTokens.tintOf(
        context,
        light: const Color(0xFFF5F3FF),
        accent: const Color(0xFF8B5CF6),
      );
    } else if (_isHovered) {
      bgColor = DocuTrackerTokens.hoverSurfaceOf(
        context,
        light: DocuTrackerTokens.surfaceCream,
      );
    }

    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      decoration: BoxDecoration(
        color: bgColor,
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
        border: Border.all(
          color: _isHovered
              ? DocuTrackerTokens.terracotta.withValues(alpha: 0.35)
              : (isOverdue
                    ? DocuTrackerTokens.overdueAccent.withValues(alpha: 0.35)
                    : DocuTrackerTokens.borderSubtleOf(context)),
        ),
        boxShadow: _isHovered
            ? [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.05),
                  blurRadius: 4,
                  offset: const Offset(0, 2),
                ),
              ]
            : [],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(9),
        child: Container(
          decoration: BoxDecoration(
            border: Border(
              left: BorderSide(
                color: isOverdue
                    ? const Color(0xFFDC2626)
                    : (isEscalated ? const Color(0xFF7C3AED) : _statusColor),
                width: 3,
              ),
            ),
          ),
          child: InkWell(
            onHover: (val) => setState(() => _isHovered = val),
            onTap: _opening ? null : _openDetail,
            child: LayoutBuilder(
              builder: (context, constraints) {
                final compact = constraints.maxWidth < 760;
                if (compact) {
                  return Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 12,
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Container(
                              padding: const EdgeInsets.all(9),
                              decoration: BoxDecoration(
                                color: typeColor.withValues(alpha: 0.1),
                                borderRadius: BorderRadius.circular(8),
                              ),
                              child: Icon(typeIcon, color: typeColor, size: 20),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Tooltip(
                                message: doc.title,
                                waitDuration: const Duration(milliseconds: 450),
                                child: Text(
                                  doc.title,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 14.5,
                                    fontWeight: FontWeight.w700,
                                    height: 1.25,
                                    color: isOverdue
                                        ? overdueText
                                        : DocuTrackerTokens.textPrimaryOf(
                                            context,
                                          ),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            DocuTrackerDeleteDraftButton(
                              doc: doc,
                              userId: widget.userId,
                              isAdmin: widget.isAdmin,
                              onDeleted: widget.onRefresh,
                            ),
                            DocuTrackerStatusBadge(
                              status: widget.statusForUi,
                              compact: true,
                              showIcon: false,
                              dotStyle: true,
                              label: _statusLabel(doc, widget.statusForUi),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 10,
                          runSpacing: 8,
                          children: [
                            if (doc.documentNumber != null)
                              Text(
                                doc.documentNumber!,
                                style: TextStyle(
                                  fontSize: 12,
                                  color: DocuTrackerTokens.textMutedOf(context),
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            if ((doc.officialDocumentNumber ?? '')
                                .trim()
                                .isNotEmpty)
                              Text(
                                'Ref: ${doc.officialDocumentNumber!.trim()}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 12,
                                  color: DocuTrackerTokens.textSecondaryOf(
                                    context,
                                  ),
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            Text(
                              docTypeName,
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: typeColor,
                              ),
                            ),
                            if (deadlineLabel.isNotEmpty && !isTerminal)
                              Text(
                                deadlineLabel,
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                  color: _isUrgent || isOverdue
                                      ? urgentText
                                      : secondaryText,
                                ),
                              ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        Tooltip(
                          message: _assigneeLabel(doc),
                          waitDuration: const Duration(milliseconds: 450),
                          child: Text(
                            'Current assignee: ${_assigneeLabel(doc)}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12.5,
                              color: DocuTrackerTokens.textSecondaryOf(context),
                            ),
                          ),
                        ),
                      ],
                    ),
                  );
                }
                return Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 12,
                  ),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: [
                      // 1. Icon & Core Details (Left)
                      Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: typeColor.withValues(alpha: 0.1),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Icon(typeIcon, color: typeColor, size: 22),
                      ),
                      const SizedBox(width: 16),

                      // 2. Title and Subtitle (Flex)
                      Expanded(
                        flex: 3,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                if (doc.documentNumber != null) ...[
                                  Text(
                                    doc.documentNumber!,
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: FontWeight.w600,
                                      color: mutedText,
                                    ),
                                  ),
                                  if ((doc.officialDocumentNumber ?? '')
                                      .trim()
                                      .isNotEmpty) ...[
                                    const SizedBox(width: 6),
                                    Flexible(
                                      child: Text(
                                        '(${doc.officialDocumentNumber!.trim()})',
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(
                                          fontSize: 11.5,
                                          fontWeight: FontWeight.w600,
                                          color:
                                              DocuTrackerTokens.textSecondaryOf(
                                                context,
                                              ),
                                        ),
                                      ),
                                    ),
                                  ],
                                  const SizedBox(width: 8),
                                  Text(
                                    '•',
                                    style: TextStyle(
                                      color: faintText,
                                      fontSize: 12,
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                ],
                                Text(
                                  docTypeName,
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w500,
                                    color: typeColor,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 4),
                            Tooltip(
                              message: doc.title,
                              waitDuration: const Duration(milliseconds: 450),
                              child: Text(
                                doc.title,
                                style: TextStyle(
                                  fontSize: 15,
                                  fontWeight: FontWeight.w600,
                                  height: 1.25,
                                  color: isOverdue
                                      ? overdueText
                                      : DocuTrackerTokens.textPrimaryOf(
                                          context,
                                        ),
                                ),
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                            if (!doc.sourceOnly && doc.classification != null)
                              DocuTrackerClassificationLabel(
                                doc.classification!,
                              ),
                          ],
                        ),
                      ),

                      // 3. Current State / Workflow Details (Flex)
                      Expanded(
                        flex: 2,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            if (!isTerminal && doc.currentStep != null) ...[
                              Row(
                                children: [
                                  const Text(
                                    'Step',
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w600,
                                      color: Color(0xFF9CA3AF),
                                    ),
                                  ),
                                  const SizedBox(width: 6),
                                  _StepDots(current: doc.currentStep!),
                                ],
                              ),
                              const SizedBox(height: 4),
                            ],
                            Row(
                              children: [
                                const Icon(
                                  Icons.person_rounded,
                                  size: 13,
                                  color: Color(0xFF9CA3AF),
                                ),
                                const SizedBox(width: 4),
                                Flexible(
                                  child: Text(
                                    _assigneeLabel(doc),
                                    style: TextStyle(
                                      fontSize: 13,
                                      color: secondaryText,
                                    ),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),

                      // 4. Deadline Indicator
                      if (deadlineLabel.isNotEmpty && !isTerminal) ...[
                        Container(
                          width: 100,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 4,
                          ),
                          decoration: BoxDecoration(
                            color: _isUrgent || isOverdue
                                ? DocuTrackerTokens.tintOf(
                                    context,
                                    light: const Color(0xFFFEF2F2),
                                    accent: const Color(0xFFDC2626),
                                  )
                                : DocuTrackerTokens.raisedOf(
                                    context,
                                    light: const Color(0xFFF3F4F6),
                                  ),
                            borderRadius: BorderRadius.circular(6),
                            border: Border.all(
                              color: _isUrgent || isOverdue
                                  ? (dark
                                        ? const Color(
                                            0xFFDC2626,
                                          ).withValues(alpha: 0.45)
                                        : const Color(0xFFFECACA))
                                  : Colors.transparent,
                            ),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                isOverdue
                                    ? Icons.warning_amber_rounded
                                    : Icons.schedule_rounded,
                                size: 12,
                                color: _isUrgent || isOverdue
                                    ? urgentText
                                    : mutedText,
                              ),
                              const SizedBox(width: 4),
                              Flexible(
                                child: Text(
                                  deadlineLabel,
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.w600,
                                    color: _isUrgent || isOverdue
                                        ? urgentText
                                        : secondaryText,
                                  ),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 16),
                      ],

                      // 5. Status Badge & Chevron (Right)
                      SizedBox(
                        width: 176,
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.end,
                          children: [
                            DocuTrackerDeleteDraftButton(
                              doc: doc,
                              userId: widget.userId,
                              isAdmin: widget.isAdmin,
                              onDeleted: widget.onRefresh,
                            ),
                            DocuTrackerStatusBadge(
                              status: widget.statusForUi,
                              compact: true,
                              showIcon: false,
                              dotStyle: true,
                              label: _statusLabel(doc, widget.statusForUi),
                            ),
                            const SizedBox(width: 8),
                            Icon(
                              Icons.chevron_right_rounded,
                              color: _isHovered ? mutedText : faintText,
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

class _StepDots extends StatelessWidget {
  const _StepDots({required this.current});
  final int current;

  @override
  Widget build(BuildContext context) {
    const total = 4; // Assuming max 4 steps for visual
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: List.generate(total, (i) {
        final isDone = i < current - 1;
        final isActive = i == current - 1;
        return Container(
          width: isActive ? 16 : 8,
          height: 4,
          margin: const EdgeInsets.only(right: 3),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(2),
            color: isDone
                ? const Color(0xFF3B82F6)
                : isActive
                ? const Color(0xFF1D4ED8)
                : DocuTrackerTokens.raisedOf(
                    context,
                    light: const Color(0xFFE5E7EB),
                  ),
          ),
        );
      }),
    );
  }
}
