import 'dart:async';

import 'package:hrms_plaridel/features/docutracker/data/dto/docutracker_api_result.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_admin_recovery_card.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_release_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_admin_recovery.dart';
import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/providers/auth_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_notification.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_create_mode_selector.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_module_header.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_section_header.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_status_theme.dart';
import 'package:hrms_plaridel/features/docutracker/data/navigation/docutracker_document_navigation.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_summary_card.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_press_scale.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_dashboard_status_chip.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_dashboard_sections.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_source_status_text.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_workflow_phase.dart';

/// Step 10 & 13: DocuTracker Dashboard.
/// Employee: Incoming, Pending, Nearing deadline, Overdue, Returned, Completed.
/// Admin: All routed, Current holder, Workflow status, Overdue, Escalated, etc.
class DocuTrackerDashboardScreen extends StatefulWidget {
  const DocuTrackerDashboardScreen({
    super.key,
    this.isAdmin = false,
    this.showTitle = true,
    this.embedded = false,
  });

  final bool isAdmin;
  final bool showTitle;
  final bool embedded;

  @override
  State<DocuTrackerDashboardScreen> createState() =>
      _DocuTrackerDashboardScreenState();
}

class _DocuTrackerDashboardScreenState
    extends State<DocuTrackerDashboardScreen> {
  static const double _panelGap = 16;
  static const int _defaultSectionVisibleCount = 4;

  Timer? _pollTimer;
  bool? _canCreateDocuments;
  List<DocumentType> _creatableDocumentTypes = const [];
  List<DocuTrackerDocument> _documentOperations = const [];
  String? _operationsUser;
  _AdminQuickFilter _adminFilter = _AdminQuickFilter.all;
  late final Map<String, bool> _expandedSections;
  late final Map<String, Object?> _viewState;

  @override
  void initState() {
    super.initState();
    final provider = context.read<DocuTrackerProvider>();
    _viewState = provider.viewState('dashboard:${widget.isAdmin}');
    _expandedSections =
        _viewState.putIfAbsent('expandedSections', () => <String, bool>{})
            as Map<String, bool>;
    _adminFilter =
        _viewState['adminFilter'] as _AdminQuickFilter? ?? _adminFilter;
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  /// Shows cached data immediately; [forceRefresh] re-fetches quietly while
  /// current content stays visible.
  Future<void> _load({bool forceRefresh = false}) async {
    final auth = context.read<AuthProvider>();
    final provider = context.read<DocuTrackerProvider>();
    final creatableTypesRequest = DocuTrackerRepository.instance
        .creatableDocumentTypes(forceRefresh: forceRefresh);
    await Future.wait([
      provider.loadRoutingConfigs(),
      provider.loadDocumentsForUser(
        userId: auth.user?.id ?? '',
        isAdmin: widget.isAdmin,
        forceRefresh: forceRefresh,
      ),
      provider.loadNotifications(),
      _loadDocumentOperations(auth.user?.id),
      if (!widget.isAdmin)
        provider.loadDepartmentQueue(forceRefresh: forceRefresh),
    ]);
    final creatableTypes = await creatableTypesRequest;
    if (!mounted) return;
    if (_canCreateDocuments == null ||
        !listEquals(creatableTypes, _creatableDocumentTypes)) {
      setState(() {
        _creatableDocumentTypes = creatableTypes;
        _canCreateDocuments = creatableTypes.isNotEmpty;
      });
    }

    // Keep document list in sync with server-side workflow/escalation changes.
    _pollTimer ??= Timer.periodic(const Duration(seconds: 60), (_) async {
      if (!mounted) return;
      final userId = context.read<AuthProvider>().user?.id ?? '';
      await Future.wait([
        provider.loadDocumentsForUser(
          userId: userId,
          isAdmin: widget.isAdmin,
          forceRefresh: true,
        ),
        provider.loadNotifications(),
        _loadDocumentOperations(userId),
        if (!widget.isAdmin) provider.loadDepartmentQueue(forceRefresh: true),
      ]);
    });
  }

  Future<void> _refresh() => _load(forceRefresh: true);

  @override
  void dispose() {
    _viewState['adminFilter'] = _adminFilter;
    _pollTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final provider = context.watch<DocuTrackerProvider>();
    final auth = context.watch<AuthProvider>();
    final userId = auth.user?.id ?? '';
    final showFab = !widget.embedded && _canCreateDocuments == true;
    final dark = Theme.of(context).brightness == Brightness.dark;

    final content = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (widget.showTitle) ...[
          DocuTrackerModuleHeader(
            title: widget.isAdmin ? 'Dashboard' : 'My documents',
            subtitle: widget.isAdmin
                ? 'Organization-wide routing, SLA risk, and escalations.'
                : 'Items assigned to you, deadlines, and completed work.',
          ),
          const SizedBox(height: 20),
        ],
        if (provider.error != null) ...[
          DocuTrackerErrorBanner(
            message: provider.error!,
            onDismiss: () => provider.clearError(),
          ),
          const SizedBox(height: 16),
        ],
        if (_operationsUser == userId && _documentOperations.isNotEmpty)
          _buildDocumentOperations(provider),
        if (widget.isAdmin) ...[
          _buildAdminSummaryCards(
            provider: provider,
            total: provider.documents.length,
            overdue: provider.overdueDocuments.length,
            escalated: provider.escalatedDocuments.length,
          ),
          const SizedBox(height: 20),
          _buildSplitContent(
            main: _buildAdminDashboard(provider, userId),
            activity: _buildRecentActivityPreview(provider),
          ),
        ] else ...[
          _buildEmployeeDashboard(provider, userId),
        ],
      ],
    );

    if (widget.embedded) {
      if (!dark) return content;
      return ColoredBox(color: DocuTrackerTokens.canvasDark, child: content);
    }

    return Stack(
      clipBehavior: Clip.none,
      children: [
        SingleChildScrollView(
          padding: EdgeInsets.only(bottom: showFab ? 88 : 0),
          child: dark
              ? ColoredBox(color: DocuTrackerTokens.canvasDark, child: content)
              : content,
        ),
        if (showFab)
          Positioned(
            right: 12,
            bottom: 12,
            child: DocuTrackerPressScale(
              pressedScale: 0.94,
              child: FloatingActionButton(
                onPressed: provider.loading
                    ? null
                    : () => showDocuTrackerAddDocumentSelector(
                        context,
                        auth: auth,
                        provider: provider,
                        allowedDocumentTypes: _creatableDocumentTypes,
                        isAdmin: widget.isAdmin,
                        onCreated: _refresh,
                      ),
                backgroundColor: DocuTrackerTokens.terracotta,
                foregroundColor: Colors.white,
                elevation: 4,
                child: const Icon(Icons.add_rounded, size: 28),
              ),
            ),
          ),
      ],
    );
  }

  Future<void> _loadDocumentOperations(String? userId) async {
    if (userId == null || userId.isEmpty) return;
    List<DocuTrackerDocument> documents;
    try {
      documents = await DocuTrackerRepository.instance.listDocumentOperations();
    } catch (_) {
      documents = const [];
    }
    if (!mounted || context.read<AuthProvider>().user?.id != userId) return;
    setState(() {
      _operationsUser = userId;
      _documentOperations = documents;
    });
  }

  Widget _buildDocumentOperations(DocuTrackerProvider provider) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Document operations',
          style: Theme.of(context).textTheme.titleSmall,
        ),
        for (final doc in _documentOperations)
          ListTile(
            dense: true,
            contentPadding: EdgeInsets.zero,
            title: Text(doc.documentNumber ?? 'Protected document'),
            subtitle: Text(
              [
                doc.originatingDepartmentName,
                doc.status.name,
              ].whereType<String>().join(' ? '),
            ),
            trailing: doc.viewerCanRelease
                ? TextButton(
                    onPressed: () async {
                      final released = await showDocuTrackerReleaseDialog(
                        context,
                        document: doc,
                      );
                      if (mounted && released != null) await _refresh();
                    },
                    child: const Text('Release'),
                  )
                : doc.canRecover
                ? TextButton(
                    onPressed: () => _recoverProtectedDocument(provider, doc),
                    child: const Text('Recover assignment'),
                  )
                : null,
          ),
        const SizedBox(height: 12),
      ],
    );
  }

  Future<void> _recoverProtectedDocument(
    DocuTrackerProvider provider,
    DocuTrackerDocument doc,
  ) async {
    final id = doc.id;
    if (id == null) return;
    final recovered = await showDialog<DocuTrackerRecoveryCandidate>(
      context: context,
      builder: (_) => DocuTrackerAdminRecoveryDialog(
        documentNumber: doc.documentNumber ?? 'Protected document',
        documentTitle: 'Protected document',
        stepLabel: '',
        currentReviewer: '',
        loadOptions: () async {
          final result = await DocuTrackerRepository.instance
              .getRecoveryCandidates(id);
          return switch (result) {
            DocuTrackerSuccess(:final value) =>
              docuTrackerRecoveryOptionsFromJson(value),
            DocuTrackerFailure(:final message) => DocuTrackerRecoveryOptions(
              candidates: const [],
              message: message,
            ),
          };
        },
        onSubmit: (candidate, remarks) => provider.recoverDocumentAssignment(
          documentId: id,
          assigneeId: candidate.userId,
          remarks: remarks,
        ),
      ),
    );
    if (mounted && recovered != null) await _refresh();
  }

  Widget _buildEmployeeDashboard(DocuTrackerProvider provider, String userId) {
    final compact = widget.embedded && MediaQuery.sizeOf(context).width < 600;
    final myDocs = provider.documents;
    final drafts = provider.myDraftsForUser(userId);
    final incoming = provider.incomingForUser(userId);
    final pending = provider.pendingReviewsForUser(userId);
    final nearing = provider.nearingDeadlineForUser(userId);
    final overdue = provider.overdueDocuments
        .where((d) => d.currentHolderId == userId)
        .toList();
    final returned = provider.returnedDocuments
        .where((d) => d.createdBy == userId)
        .toList();
    // Include past reviewers / signers already relationship-filtered by the
    // backend (viewerIsRoutingAssignee covers any-step assignees + history
    // actors; signatureSignerIds covers e-sign placeholders).
    final completed = provider.completedDocuments
        .where((d) => docuTrackerEmployeeParticipated(d, userId))
        .toList();
    final releasedToViewer = docuTrackerReleasedViewDocuments(
      documents: myDocs,
      userId: userId,
    );
    final inReview = myDocs
        .where((d) => d.status == DocumentStatus.inReview)
        .toList();
    final approved = myDocs
        .where(
          (d) =>
              d.status == DocumentStatus.approved &&
              !docuTrackerIsReviewedSourceCompletion(d),
        )
        .toList();

    final hasAnyDocs =
        drafts.isNotEmpty ||
        overdue.isNotEmpty ||
        nearing.isNotEmpty ||
        incoming.isNotEmpty ||
        returned.isNotEmpty ||
        completed.isNotEmpty ||
        releasedToViewer.isNotEmpty ||
        provider.departmentQueue.isNotEmpty;
    final reviewedDepartmentNames = provider.reviewedDepartmentNames;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _buildSummaryCards(
          drafts: drafts.length,
          pending: pending.length,
          inReview: inReview.length,
          overdue: overdue.length,
          approved: approved.length,
          compact: compact,
        ),
        SizedBox(height: compact ? 16 : 20),
        _buildSplitContent(
          main: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (drafts.isNotEmpty)
                _buildDocSection(
                  'My drafts',
                  drafts,
                  userId: userId,
                  sectionKey: 'employee_drafts',
                ),
              if (incoming.isNotEmpty)
                _buildDocSection(
                  'Assigned to me',
                  incoming,
                  userId: userId,
                  sectionKey: 'employee_assigned',
                ),
              if (reviewedDepartmentNames.isNotEmpty)
                _buildDocSection(
                  'My department (${reviewedDepartmentNames.join(', ')})',
                  provider.departmentQueue,
                  userId: userId,
                  showHolder: true,
                  sectionKey: 'employee_department_queue',
                ),
              if (hasAnyDocs) ...[
                if (overdue.isNotEmpty)
                  _buildDocSection(
                    'Overdue',
                    overdue,
                    userId: userId,
                    highlightOverdue: true,
                    sectionKey: 'employee_overdue',
                  ),
                if (nearing.isNotEmpty)
                  _buildDocSection(
                    'Nearing Deadline',
                    nearing,
                    userId: userId,
                    sectionKey: 'employee_nearing',
                  ),
                if (returned.isNotEmpty)
                  _buildDocSection(
                    'Returned',
                    returned,
                    userId: userId,
                    sectionKey: 'employee_returned',
                  ),
                if (completed.isNotEmpty)
                  _buildDocSection(
                    'Completed',
                    completed,
                    userId: userId,
                    sectionKey: 'employee_completed',
                  ),
                if (releasedToViewer.isNotEmpty)
                  _buildDocSection(
                    'Released to you',
                    releasedToViewer,
                    userId: userId,
                    sectionKey: 'employee_released_to_viewer',
                  ),
              ] else
                _buildEmptyState(),
            ],
          ),
          activity: _buildRecentActivityPreview(provider, compact: compact),
        ),
      ],
    );
  }

  Widget _buildAdminDashboard(DocuTrackerProvider provider, String userId) {
    final overdue = provider.overdueDocuments.toList();
    final escalated = provider.escalatedDocuments.toList();
    final needsIntervention = provider.documentsNeedingAdminIntervention
        .toList();
    final all = provider.documents;
    final seenDocIds = <String>{
      ...needsIntervention.map((d) => d.id).whereType<String>(),
      ...overdue.map((d) => d.id).whereType<String>(),
      ...escalated.map((d) => d.id).whereType<String>(),
    };
    final allWithoutHighlights = all
        .where((d) => d.id == null || !seenDocIds.contains(d.id))
        .toList();
    final mine = all
        .where((d) => d.createdBy == userId || d.currentHolderId == userId)
        .toList();

    final showNeeds =
        _adminFilter == _AdminQuickFilter.all ||
        _adminFilter == _AdminQuickFilter.needsAction;
    final showOverdue =
        _adminFilter == _AdminQuickFilter.all ||
        _adminFilter == _AdminQuickFilter.needsAction ||
        _adminFilter == _AdminQuickFilter.overdue;
    final showEscalated =
        _adminFilter == _AdminQuickFilter.all ||
        _adminFilter == _AdminQuickFilter.needsAction ||
        _adminFilter == _AdminQuickFilter.escalated;
    final showAll = _adminFilter == _AdminQuickFilter.all;
    final showMine = _adminFilter == _AdminQuickFilter.mine;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _buildAdminFilterBar(),
        const SizedBox(height: 14),
        if (showNeeds && needsIntervention.isNotEmpty)
          _buildDocSection(
            'Needs admin intervention',
            needsIntervention,
            userId: '',
            highlightOverdue: true,
            sectionKey: 'admin_needs_intervention',
          ),
        if (showOverdue && overdue.isNotEmpty)
          _buildDocSection(
            'Overdue',
            overdue,
            userId: '',
            highlightOverdue: true,
            sectionKey: 'admin_overdue',
          ),
        if (showEscalated && escalated.isNotEmpty)
          _buildDocSection(
            'Escalated',
            escalated,
            userId: '',
            highlightOverdue: true,
            sectionKey: 'admin_escalated',
          ),
        if (showMine)
          _buildDocSection(
            'My touchpoints',
            mine,
            userId: userId,
            showHolder: true,
            sectionKey: 'admin_mine',
          ),
        if (showAll)
          _buildDocSection(
            'All Documents',
            allWithoutHighlights,
            userId: '',
            showHolder: true,
            sectionKey: 'admin_all_without_highlights',
          ),
      ],
    );
  }

  Widget _buildEmptyState() {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 36),
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      child: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              Icons.inbox_outlined,
              size: 40,
              color: dark
                  ? Colors.white.withValues(alpha: 0.5)
                  : AppTheme.textSecondary.withValues(alpha: 0.5),
            ),
            const SizedBox(height: 12),
            Text(
              docuTrackerEmployeeDashboardEmptyTitle,
              style: TextStyle(
                color: dark ? Colors.white : AppTheme.textPrimary,
                fontSize: 15,
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              docuTrackerEmployeeDashboardEmptyMessage,
              textAlign: TextAlign.center,
              style: DocuTrackerTokens.subtitleStyle(context),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSummaryCards({
    required int drafts,
    required int pending,
    required int inReview,
    required int overdue,
    required int approved,
    bool compact = false,
  }) {
    final cards = <Widget>[
      DocuTrackerSummaryCard(
        title: 'Drafts',
        subtitle: 'WIP, not submitted',
        value: '$drafts',
        padValue: true,
        icon: Icons.edit_note_rounded,
        backgroundColor: DocuTrackerTokens.surfaceCream,
        iconColor: DocuTrackerTokens.terracotta,
        compact: compact,
      ),
      DocuTrackerSummaryCard(
        title: 'Pending',
        subtitle: 'Waiting for action',
        value: '$pending',
        padValue: true,
        icon: Icons.hourglass_top_rounded,
        backgroundColor: DocuTrackerTokens.surface,
        iconColor: DocuTrackerTokens.textSecondary,
        compact: compact,
      ),
      DocuTrackerSummaryCard(
        title: 'In Review',
        subtitle: 'Currently processing',
        value: '$inReview',
        padValue: true,
        icon: Icons.manage_search_rounded,
        backgroundColor: const Color(0xFFEFF6FF),
        iconColor: DocuTrackerTokens.escalatedBlue,
        compact: compact,
      ),
      DocuTrackerSummaryCard(
        title: 'Overdue',
        subtitle: 'Past deadline',
        value: '$overdue',
        padValue: true,
        badge: overdue > 0 ? 'Critical' : null,
        badgeColor: DocuTrackerTokens.overdueAccent,
        icon: Icons.warning_amber_rounded,
        backgroundColor: DocuTrackerTokens.overduePink,
        iconColor: DocuTrackerTokens.overdueAccent,
        compact: compact,
      ),
      DocuTrackerSummaryCard(
        title: 'Approved',
        subtitle: 'Terminal success',
        value: '$approved',
        padValue: true,
        icon: Icons.check_circle_rounded,
        backgroundColor: const Color(0xFFECFDF5),
        iconColor: const Color(0xFF047857),
        compact: compact,
      ),
    ];

    return _buildSummaryGrid(
      cards,
      minCardWidth: compact ? 132 : 170,
      compact: compact,
    );
  }

  Widget _buildRecentActivityPreview(
    DocuTrackerProvider provider, {
    bool compact = false,
  }) {
    final items = provider.notifications.take(compact ? 3 : 5).toList();
    return Container(
      width: double.infinity,
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      padding: EdgeInsets.all(compact ? 14 : 18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Text(
                'Recent Activity',
                style: DocuTrackerTokens.titleStyle(
                  context,
                ).copyWith(fontSize: compact ? 13.5 : 14.5),
              ),
              const Spacer(),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: DocuTrackerTokens.tintOf(
                    context,
                    light: const Color(0xFFECFDF5),
                    accent: const Color(0xFF16A34A),
                  ),
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(
                    color: const Color(0xFF86EFAC).withValues(alpha: 0.6),
                  ),
                ),
                child: Text(
                  'Live',
                  style: TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.w800,
                    color: DocuTrackerTokens.accentTextOf(
                      context,
                      light: const Color(0xFF166534),
                      dark: const Color(0xFF86EFAC),
                    ),
                  ),
                ),
              ),
            ],
          ),
          SizedBox(height: compact ? 12 : 14),
          if (items.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(
                'No recent workflow activity yet.',
                style: DocuTrackerTokens.subtitleStyle(context),
              ),
            )
          else
            for (var i = 0; i < items.length; i++) ...[
              if (i > 0)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 10),
                  child: Divider(
                    height: 1,
                    color: DocuTrackerTokens.borderSubtleOf(context),
                  ),
                ),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 8,
                    height: 8,
                    margin: const EdgeInsets.only(top: 5),
                    decoration: BoxDecoration(
                      color: _activityDotColor(items[i].type),
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          items[i].title?.trim().isNotEmpty == true
                              ? items[i].title!
                              : items[i].displayType,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w700,
                            color: DocuTrackerTokens.textPrimaryOf(context),
                          ),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          _notificationSource(items[i]),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: DocuTrackerTokens.metaStyle(
                            context,
                          ).copyWith(fontSize: 11.5, height: 1.3),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          _formatTimeAgo(items[i].createdAt),
                          style: DocuTrackerTokens.metaStyle(
                            context,
                          ).copyWith(fontSize: 10.5),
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

  Color _activityDotColor(String type) {
    return switch (type) {
      DocumentNotification.typeOverdue => DocuTrackerTokens.overdueAccent,
      DocumentNotification.typeEscalated => DocuTrackerTokens.escalatedBlue,
      DocumentNotification.typeDeadlineNear => DocuTrackerTokens.alertOrange,
      _ => DocuTrackerTokens.terracotta,
    };
  }

  String _formatTimeAgo(DateTime? at) {
    if (at == null) return 'Just now';
    final diff = DateTime.now().difference(at);
    if (diff.inMinutes < 1) return 'Just now';
    if (diff.inMinutes < 60) return '${diff.inMinutes} minutes ago';
    if (diff.inHours < 24) return '${diff.inHours} hours ago';
    if (diff.inDays < 7) return '${diff.inDays} days ago';
    return '${at.month}/${at.day}/${at.year}';
  }

  String _notificationSource(DocumentNotification n) {
    final body = n.body?.trim();
    if (body != null && body.isNotEmpty) return body;
    return switch (n.type) {
      DocumentNotification.typeEscalated => 'System',
      DocumentNotification.typeAssigned => 'Routing',
      _ => 'DocuTracker',
    };
  }

  Widget _buildAdminSummaryCards({
    required DocuTrackerProvider provider,
    required int total,
    required int overdue,
    required int escalated,
  }) {
    final today = DateTime.now();
    final createdToday = provider.documents.where((d) {
      final created = d.createdAt;
      if (created == null) return false;
      return created.year == today.year &&
          created.month == today.month &&
          created.day == today.day;
    }).length;

    final cards = <Widget>[
      DocuTrackerSummaryCard(
        title: 'All Documents',
        subtitle: 'Total routed documents across active lifecycles.',
        value: '$total',
        padValue: true,
        badge: createdToday > 0 ? '+$createdToday today' : null,
        badgeColor: DocuTrackerTokens.alertOrange,
        icon: Icons.description_rounded,
        backgroundColor: DocuTrackerTokens.surfaceCream,
        iconColor: DocuTrackerTokens.terracotta,
      ),
      DocuTrackerSummaryCard(
        title: 'Overdue',
        subtitle: 'Documents past their primary SLA deadline.',
        value: '$overdue',
        padValue: true,
        badge: overdue > 0 ? 'Critical' : null,
        badgeColor: DocuTrackerTokens.overdueAccent,
        icon: Icons.warning_amber_rounded,
        backgroundColor: DocuTrackerTokens.overduePink,
        iconColor: DocuTrackerTokens.overdueAccent,
      ),
      DocuTrackerSummaryCard(
        title: 'Escalated',
        subtitle: 'Requires immediate management intervention.',
        value: '$escalated',
        padValue: true,
        icon: Icons.trending_up_rounded,
        backgroundColor: DocuTrackerTokens.surface,
        iconColor: DocuTrackerTokens.escalatedBlue,
      ),
    ];

    return _buildSummaryGrid(cards, minCardWidth: 200);
  }

  Widget _buildSplitContent({required Widget main, required Widget activity}) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= 980;
        final sidebarWidth = constraints.maxWidth >= 1180 ? 340.0 : 300.0;
        if (!wide) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [main, const SizedBox(height: 16), activity],
          );
        }
        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: main),
            const SizedBox(width: 20),
            SizedBox(width: sidebarWidth, child: activity),
          ],
        );
      },
    );
  }

  Widget _buildSummaryGrid(
    List<Widget> cards, {
    required double minCardWidth,
    bool compact = false,
  }) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        final gap = compact ? 10.0 : _panelGap;
        final columns = compact && width < 600
            ? (cards.length == 1 ? 1 : 2)
            : (width / minCardWidth).floor().clamp(1, cards.length);
        final itemWidth = (width - (gap * (columns - 1))) / columns;
        return Wrap(
          spacing: gap,
          runSpacing: gap,
          children: [
            for (final card in cards)
              SizedBox(
                width: itemWidth,
                child: _HoverLift(child: card),
              ),
          ],
        );
      },
    );
  }

  Widget _buildAdminFilterBar() {
    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        for (final filter in _AdminQuickFilter.values)
          _WarmFilterChip(
            label: filter.label,
            selected: _adminFilter == filter,
            onTap: () => setState(() => _adminFilter = filter),
          ),
      ],
    );
  }

  (List<DocuTrackerDocument>, bool) _visibleDocsForSection(
    String sectionKey,
    List<DocuTrackerDocument> docs,
  ) {
    final expanded = _expandedSections[sectionKey] ?? false;
    if (expanded || docs.length <= _defaultSectionVisibleCount) {
      return (docs, false);
    }
    return (docs.take(_defaultSectionVisibleCount).toList(), true);
  }

  Widget _buildDocSection(
    String title,
    List<DocuTrackerDocument> docs, {
    required String userId,
    bool highlightOverdue = false,
    bool showHolder = false,
    String? sectionKey,
  }) {
    final compact = widget.embedded && MediaQuery.sizeOf(context).width < 600;
    // Pick icon + accent per section type
    final (IconData icon, Color accent) = switch (title) {
      'Overdue' => (Icons.warning_amber_rounded, const Color(0xFFE53935)),
      'Escalated' => (Icons.trending_up_rounded, const Color(0xFF8E24AA)),
      'Nearing Deadline' => (Icons.schedule_rounded, const Color(0xFFBF360C)),
      'Incoming / Pending' => (Icons.inbox_rounded, const Color(0xFFE85D04)),
      'My drafts' => (Icons.edit_note_rounded, const Color(0xFFD97706)),
      'Returned' => (Icons.reply_rounded, const Color(0xFFFF9800)),
      'Completed' => (Icons.check_circle_rounded, DocuTrackerTokens.brand),
      'Released to you' => (Icons.outbox_rounded, DocuTrackerTokens.brand),
      _ when sectionKey == 'employee_department_queue' => (
        Icons.apartment_rounded,
        DocuTrackerTokens.brand,
      ),
      _ => (Icons.folder_open_rounded, DocuTrackerTokens.brand),
    };

    final key = sectionKey ?? title;
    final (visibleDocs, hasHiddenRows) = _visibleDocsForSection(key, docs);
    final expanded = _expandedSections[key] ?? false;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        DocuTrackerSectionHeader(
          title: title,
          count: docs.length,
          icon: icon,
          accentColor: accent,
          showDivider: true,
          trailing: hasHiddenRows || expanded
              ? DocuTrackerPressScale(
                  child: TextButton(
                    onPressed: () =>
                        setState(() => _expandedSections[key] = !expanded),
                    style: TextButton.styleFrom(
                      foregroundColor: DocuTrackerTokens.terracotta,
                    ),
                    child: Text(expanded ? 'Show less' : 'View all'),
                  ),
                )
              : null,
        ),
        if (docs.isEmpty)
          Container(
            padding: EdgeInsets.all(compact ? 16 : 24),
            decoration: DocuTrackerTokens.cardDecoration(context: context),
            child: Center(
              child: Text(
                'No documents yet.',
                style: DocuTrackerTokens.subtitleStyle(context),
              ),
            ),
          )
        else
          Container(
            decoration: DocuTrackerTokens.cardDecoration(
              context: context,
              borderColor: highlightOverdue
                  ? DocuTrackerTokens.overdueAccent.withValues(alpha: 0.28)
                  : DocuTrackerTokens.borderSubtleOf(context),
            ),
            clipBehavior: Clip.antiAlias,
            child: Column(
              children: [
                for (var i = 0; i < visibleDocs.length; i++) ...[
                  if (i > 0)
                    Divider(
                      height: 1,
                      indent: compact ? 12 : 16,
                      endIndent: compact ? 12 : 16,
                      color: DocuTrackerTokens.borderSubtleOf(context),
                    ),
                  _DocumentTile(
                    document: visibleDocs[i],
                    highlightOverdue: highlightOverdue,
                    showHolder: showHolder,
                    onTap: () async {
                      await openDocuTrackerDocumentDetail(
                        context,
                        document: visibleDocs[i],
                        isAdmin: widget.isAdmin,
                        userId: userId,
                        onReturned: _refresh,
                      );
                    },
                  ),
                ],
              ],
            ),
          ),
        SizedBox(height: compact ? 14 : 22),
      ],
    );
  }
}

class _DocumentTile extends StatefulWidget {
  const _DocumentTile({
    required this.document,
    required this.highlightOverdue,
    required this.showHolder,
    required this.onTap,
  });

  final DocuTrackerDocument document;
  final bool highlightOverdue;
  final bool showHolder;
  final Future<void> Function() onTap;

  @override
  State<_DocumentTile> createState() => _DocumentTileState();
}

class _DocumentTileState extends State<_DocumentTile> {
  bool _opening = false;
  bool _hovering = false;

  Future<void> _handleOpen() async {
    if (_opening) return;
    setState(() => _opening = true);
    try {
      await widget.onTap();
    } finally {
      if (mounted) setState(() => _opening = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 560;
        final statusForUi = docuTrackerStatusForDisplay(widget.document);
        final statusChip = DocuTrackerDashboardStatusChip(
          document: widget.document,
          compact: compact,
        );

        final leading = Container(
          width: compact ? 34 : 38,
          height: compact ? 34 : 38,
          decoration: BoxDecoration(
            color: DocuTrackerStatusTheme.chipBackground(statusForUi),
            shape: BoxShape.circle,
          ),
          child: Icon(
            DocuTrackerStatusTheme.icon(statusForUi),
            color: DocuTrackerStatusTheme.foreground(statusForUi),
            size: compact ? 17 : 19,
          ),
        );

        final titleBlock = Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              widget.document.title,
              maxLines: compact ? 2 : 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontWeight: FontWeight.w700,
                fontSize: compact ? 13 : 14,
                color: DocuTrackerTokens.textPrimaryOf(context),
                height: 1.25,
              ),
            ),
            const SizedBox(height: 3),
            Text(
              widget.showHolder && widget.document.assigneeName != null
                  ? '${widget.document.documentNumber ?? '—'} · ${widget.document.assigneeName}'
                  : (widget.document.documentNumber ?? '—'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: DocuTrackerTokens.metaStyle(context).copyWith(
                fontWeight: FontWeight.w600,
                fontSize: compact ? 11 : 12,
              ),
            ),
          ],
        );

        Future<void> copyNumber() async {
          final number = widget.document.documentNumber;
          if (number == null) return;
          await Clipboard.setData(ClipboardData(text: number));
          if (!context.mounted) return;
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('Copied document number: $number')),
          );
        }

        Widget child;
        if (compact) {
          child = InkWell(
            onTap: _opening ? null : _handleOpen,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  leading,
                  const SizedBox(width: 10),
                  Expanded(child: titleBlock),
                  const SizedBox(width: 8),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      statusChip,
                      const SizedBox(height: 6),
                      Icon(
                        Icons.chevron_right_rounded,
                        color: dark
                            ? Colors.white.withValues(alpha: 0.7)
                            : DocuTrackerTokens.textMuted,
                        size: 20,
                      ),
                    ],
                  ),
                ],
              ),
            ),
          );
        } else {
          child = InkWell(
            onTap: _opening ? null : _handleOpen,
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 160),
              curve: Curves.easeOutCubic,
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
              color: _hovering
                  ? DocuTrackerTokens.hoverSurfaceOf(
                      context,
                      light: DocuTrackerTokens.surfaceCream.withValues(
                        alpha: 0.5,
                      ),
                    )
                  : Colors.transparent,
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  leading,
                  const SizedBox(width: 14),
                  Expanded(child: titleBlock),
                  const SizedBox(width: 14),
                  statusChip,
                  const SizedBox(width: 12),
                  Tooltip(
                    message: 'Copy document number',
                    child: IconButton(
                      visualDensity: VisualDensity.compact,
                      onPressed: widget.document.documentNumber == null
                          ? null
                          : copyNumber,
                      icon: const Icon(Icons.copy_rounded, size: 16),
                      color: DocuTrackerTokens.textMutedOf(context),
                    ),
                  ),
                  const SizedBox(width: 4),
                  DocuTrackerPressScale(
                    child: FilledButton.icon(
                      onPressed: _opening ? null : _handleOpen,
                      icon: _opening
                          ? const SizedBox(
                              width: 14,
                              height: 14,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Icon(Icons.open_in_new_rounded, size: 14),
                      label: const Text('Open'),
                      style: DocuTrackerTokens.terracottaFilledStyle().copyWith(
                        visualDensity: VisualDensity.compact,
                        padding: WidgetStateProperty.all(
                          const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 9,
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          );
        }

        return MouseRegion(
          onEnter: (_) => setState(() => _hovering = true),
          onExit: (_) => setState(() => _hovering = false),
          child: Material(color: Colors.transparent, child: child),
        );
      },
    );
  }
}

enum _AdminQuickFilter {
  all('All'),
  needsAction('Needs action'),
  overdue('Overdue'),
  escalated('Escalated'),
  mine('Mine');

  const _AdminQuickFilter(this.label);
  final String label;
}

class _HoverLift extends StatefulWidget {
  const _HoverLift({required this.child});

  final Widget child;

  @override
  State<_HoverLift> createState() => _HoverLiftState();
}

class _HoverLiftState extends State<_HoverLift> {
  bool _hovering = false;

  @override
  Widget build(BuildContext context) {
    return MouseRegion(
      onEnter: (_) => setState(() => _hovering = true),
      onExit: (_) => setState(() => _hovering = false),
      child: AnimatedScale(
        duration: const Duration(milliseconds: 160),
        curve: Curves.easeOutCubic,
        scale: _hovering ? 1.012 : 1.0,
        child: widget.child,
      ),
    );
  }
}

class _WarmFilterChip extends StatelessWidget {
  const _WarmFilterChip({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return DocuTrackerPressScale(
      pressedScale: 0.975,
      child: Material(
        color: selected
            ? (dark
                  ? const Color(0xFF3F2E25)
                  : DocuTrackerTokens.overduePink.withValues(alpha: 0.85))
            : (dark ? const Color(0xFF1F2937) : DocuTrackerTokens.surface),
        borderRadius: BorderRadius.circular(24),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(24),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(24),
              border: Border.all(
                color: selected
                    ? DocuTrackerTokens.terracotta.withValues(alpha: 0.35)
                    : (dark
                          ? const Color(0xFF374151)
                          : DocuTrackerTokens.borderSubtle),
              ),
            ),
            child: Text(
              label,
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w700,
                color: selected
                    ? (dark
                          ? const Color(0xFFFFB98A)
                          : DocuTrackerTokens.terracottaDark)
                    : (dark
                          ? Colors.white.withValues(alpha: 0.85)
                          : DocuTrackerTokens.textSecondary),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
