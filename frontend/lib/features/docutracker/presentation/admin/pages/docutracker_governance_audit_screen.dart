import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/data/styles/docutracker_styles.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_routing_config.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_governance_audit_entry.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_responsive_body.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

enum _AuditDateRange {
  any('Any time'),
  today('Today'),
  last7Days('Last 7 days'),
  last30Days('Last 30 days');

  const _AuditDateRange(this.label);

  final String label;

  DateTime? startDate() {
    final now = DateTime.now();
    return switch (this) {
      _AuditDateRange.any => null,
      _AuditDateRange.today => DateTime(now.year, now.month, now.day),
      _AuditDateRange.last7Days => now.subtract(const Duration(days: 7)),
      _AuditDateRange.last30Days => now.subtract(const Duration(days: 30)),
    };
  }
}

/// Admin-only history of workflow, access, and signature configuration changes.
class DocuTrackerGovernanceAuditScreen extends StatefulWidget {
  const DocuTrackerGovernanceAuditScreen({
    super.key,
    this.initialCategory,
    this.initialDocumentType,
    this.targetUserId,
    this.targetRoleId,
    this.targetLabel,
    this.embedded = false,
  });

  final DocuTrackerAuditCategory? initialCategory;
  final String? initialDocumentType;

  /// Limits the log to changes made to one employee's or one role's access.
  final String? targetUserId;
  final String? targetRoleId;
  final String? targetLabel;
  final bool embedded;

  @override
  State<DocuTrackerGovernanceAuditScreen> createState() =>
      _DocuTrackerGovernanceAuditScreenState();
}

class _DocuTrackerGovernanceAuditScreenState
    extends State<DocuTrackerGovernanceAuditScreen> {
  static const _pageSize = 10;
  static const _anyType = '';

  final _repo = DocuTrackerRepository.instance;
  final _searchController = TextEditingController();
  Timer? _searchDebounce;
  List<DocuTrackerGovernanceAuditEntry> _entries = const [];
  List<String> _documentTypes = const [_anyType, '*'];
  DocuTrackerAuditCategory? _category;
  String _documentType = _anyType;
  _AuditDateRange? _dateRange;
  bool _loading = true;

  _AuditDateRange get _activeDateRange => _dateRange ?? _AuditDateRange.any;
  int _page = 0;
  bool _hasNextPage = false;
  String? _error;
  String? _targetUserId;
  String? _targetRoleId;

  @override
  void initState() {
    super.initState();
    _category = widget.initialCategory;
    _targetUserId = widget.targetUserId;
    _targetRoleId = widget.targetRoleId;
    final initialType = widget.initialDocumentType?.trim() ?? '';
    if (initialType.isNotEmpty) {
      _documentType = initialType;
      _documentTypes = {_anyType, '*', initialType}.toList();
    }
    _loadDocumentTypes();
    _load();
  }

  @override
  void dispose() {
    _searchDebounce?.cancel();
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _loadDocumentTypes() async {
    List<DocumentRoutingConfig> configs = const [];
    try {
      configs = await _repo.getRoutingConfigs();
    } catch (_) {}
    final types =
        <String>{
          ...DocumentType.values.map((type) => type.value),
          ...configs.map((config) => config.documentType.value),
          ...docuTrackerSourceModuleDocumentTypes,
        }.toList()..sort(
          (a, b) => docuTrackerAuditScopeLabel(
            a,
          ).compareTo(docuTrackerAuditScopeLabel(b)),
        );
    if (!mounted) return;
    setState(() => _documentTypes = [_anyType, '*', ...types]);
  }

  /// Pair historical workflow_published entries with the previous version
  /// already loaded on the page if the server didn't attach `before_state`.
  List<DocuTrackerGovernanceAuditEntry> _enrichLoadedEntries(
    List<DocuTrackerGovernanceAuditEntry> rows,
  ) {
    final workflowSnapshots = <String, Map<String, dynamic>>{};
    for (final row in rows) {
      if (row.eventType == 'workflow_published' &&
          row.documentType != null &&
          row.workflowVersion != null &&
          row.afterState != null) {
        workflowSnapshots['${row.documentType}:${row.workflowVersion}'] =
            row.afterState!;
      }
    }
    return rows
        .map((row) {
          if (row.eventType == 'workflow_published' &&
              row.beforeState == null &&
              row.documentType != null &&
              row.workflowVersion != null &&
              row.workflowVersion! > 1) {
            final prev =
                workflowSnapshots['${row.documentType}:${row.workflowVersion! - 1}'];
            if (prev != null) return row.withFallbackBeforeState(prev);
          }
          return row;
        })
        .toList(growable: false);
  }

  Future<void> _load({int page = 0}) async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final rows = await _repo.listGovernanceAudit(
        documentType: _documentType,
        eventType: _category?.eventTypes.join(','),
        targetUserId: _targetUserId,
        targetRoleId: _targetRoleId,
        search: _searchController.text.trim().isEmpty
            ? null
            : _searchController.text.trim(),
        from: _activeDateRange.startDate(),
        limit: _pageSize + 1,
        offset: page * _pageSize,
      );
      if (!mounted) return;
      final enriched = _enrichLoadedEntries(rows);
      setState(() {
        _page = page;
        _entries = enriched.take(_pageSize).toList(growable: false);
        _hasNextPage = enriched.length > _pageSize;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'Unable to load the change history. Please try again.';
      });
    }
  }

  void _setCategory(DocuTrackerAuditCategory? category) {
    if (category == _category) return;
    setState(() => _category = category);
    _load();
  }

  void _setDocumentType(String? value) {
    if (value == null || value == _documentType) return;
    setState(() => _documentType = value);
    _load();
  }

  void _setDateRange(_AuditDateRange? value) {
    if (value == null || value == _activeDateRange) return;
    setState(() => _dateRange = value);
    _load();
  }

  void _onSearchChanged(String _) {
    setState(() {});
    _searchDebounce?.cancel();
    _searchDebounce = Timer(const Duration(milliseconds: 350), () {
      if (mounted) _load(page: 0);
    });
  }

  bool get _hasActiveFilters =>
      _category != null ||
      _documentType != _anyType ||
      _activeDateRange != _AuditDateRange.any ||
      _searchController.text.trim().isNotEmpty ||
      _targetUserId != null ||
      _targetRoleId != null;

  void _resetFilters() {
    _searchDebounce?.cancel();
    setState(() {
      _category = null;
      _documentType = _anyType;
      _dateRange = _AuditDateRange.any;
      _targetUserId = null;
      _targetRoleId = null;
      _searchController.clear();
    });
    _load(page: 0);
  }

  List<DocuTrackerGovernanceAuditEntry> get _visibleEntries {
    final query = _searchController.text.trim().toLowerCase();
    final cutoff = _activeDateRange.startDate();
    return _entries.where((entry) {
      if (cutoff != null &&
          entry.createdAt != null &&
          entry.createdAt!.toLocal().isBefore(cutoff)) {
        return false;
      }
      if (query.isEmpty) return true;
      return [
        entry.actorLabel,
        entry.title,
        entry.summary,
        entry.documentScopeLabel,
        entry.targetLabel ?? '',
        entry.reason ?? '',
        for (final step in entry.workflowSteps) step.label,
        for (final step in entry.workflowSteps) step.reviewersLabel,
      ].any((value) => value.toLowerCase().contains(query));
    }).toList();
  }

  String _documentTypeOptionLabel(String value) => value == _anyType
      ? 'Any document type'
      : value == '*'
      ? 'All document types (global)'
      : docuTrackerAuditScopeLabel(value);

  @override
  Widget build(BuildContext context) {
    final isPhone = MediaQuery.sizeOf(context).width < 600;
    return Scaffold(
      backgroundColor: DocuTrackerTokens.canvasOf(context),
      appBar: widget.embedded
          ? null
          : AppBar(
              backgroundColor: DocuTrackerTokens.surfaceOf(context),
              foregroundColor: DocuTrackerTokens.textPrimaryOf(context),
              surfaceTintColor: Colors.transparent,
              leading: IconButton(
                tooltip: 'Back',
                onPressed: () => Navigator.of(context).maybePop(),
                icon: const Icon(Icons.arrow_back_rounded),
              ),
              title: const Text('Audit log'),
              actions: [
                IconButton(
                  key: const ValueKey('audit-refresh'),
                  tooltip: 'Refresh audit log',
                  onPressed: _loading ? null : () => _load(page: _page),
                  icon: const Icon(Icons.refresh_rounded),
                ),
                const SizedBox(width: 6),
              ],
            ),
      body: DocuTrackerResponsiveBody(
        maxWidth: double.infinity,
        padding: EdgeInsets.fromLTRB(
          isPhone ? 12 : 28,
          isPhone ? 12 : 16,
          isPhone ? 12 : 28,
          0,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _buildHeader(),
            if (_targetUserId != null || _targetRoleId != null) ...[
              const SizedBox(height: 10),
              Align(
                alignment: Alignment.centerLeft,
                child: InputChip(
                  key: const ValueKey('audit-target-filter'),
                  visualDensity: VisualDensity.compact,
                  avatar: const Icon(Icons.person_search_outlined, size: 17),
                  label: Text(
                    'History for ${widget.targetLabel ?? _targetRoleId ?? 'selected employee'}',
                  ),
                  onDeleted: _loading
                      ? null
                      : () {
                          setState(() {
                            _targetUserId = null;
                            _targetRoleId = null;
                          });
                          _load();
                        },
                ),
              ),
            ],
            const SizedBox(height: 12),
            _buildCategoryTabs(),
            const SizedBox(height: 10),
            _buildFilters(),
            if (_error != null) ...[
              const SizedBox(height: 10),
              DocuTrackerErrorBanner(
                message: _error!,
                onDismiss: () => setState(() => _error = null),
              ),
            ],
            const SizedBox(height: 10),
            Expanded(child: _buildBody()),
            if (!_loading && (_page > 0 || _hasNextPage))
              _AuditPager(
                page: _page,
                itemCount: _visibleEntries.length,
                pageSize: _pageSize,
                hasNextPage: _hasNextPage,
                onPageChanged: (page) => _load(page: page),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildHeader() {
    final visibleCount = _visibleEntries.length;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 10,
          runSpacing: 6,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Text(
              'Configuration audit log',
              style: TextStyle(
                fontSize: 19,
                fontWeight: FontWeight.w800,
                color: DocuTrackerTokens.textPrimaryOf(context),
                height: 1.2,
              ),
            ),
            if (!_loading)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: DocuTrackerTokens.insetOf(context),
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(
                    color: DocuTrackerTokens.borderSubtleOf(context),
                  ),
                ),
                child: Text(
                  '$visibleCount ${visibleCount == 1 ? 'record' : 'records'} shown',
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w700,
                    color: DocuTrackerTokens.textSecondaryOf(context),
                  ),
                ),
              ),
            if (_hasActiveFilters)
              TextButton.icon(
                key: const ValueKey('audit-reset-filters'),
                onPressed: _loading ? null : _resetFilters,
                icon: const Icon(Icons.filter_alt_off_outlined, size: 16),
                label: const Text('Reset filters'),
                style: TextButton.styleFrom(
                  foregroundColor: DocuTrackerTokens.brand,
                  visualDensity: VisualDensity.compact,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 4,
                  ),
                ),
              ),
            if (widget.embedded)
              IconButton(
                key: const ValueKey('audit-refresh'),
                tooltip: 'Refresh audit log',
                visualDensity: VisualDensity.compact,
                onPressed: _loading ? null : () => _load(page: _page),
                icon: const Icon(Icons.refresh_rounded, size: 19),
              ),
          ],
        ),
        const SizedBox(height: 3),
        Text(
          'Track changes to access rules, workflows, overdue escalations, and official signatories—who made them, when, and what changed.',
          style: DocuTrackerTokens.metaStyle(context).copyWith(fontSize: 12.5),
        ),
      ],
    );
  }

  Widget _buildCategoryTabs() {
    Widget chip(DocuTrackerAuditCategory? category, String label) {
      final selected = _category == category;
      return ChoiceChip(
        key: ValueKey('audit-category-${category?.name ?? 'all'}'),
        visualDensity: VisualDensity.compact,
        label: Text(label, style: const TextStyle(fontSize: 12.5)),
        selected: selected,
        showCheckmark: false,
        selectedColor: DocuTrackerTokens.brandSoftOf(context),
        backgroundColor: DocuTrackerTokens.surfaceOf(context),
        side: BorderSide(
          color: selected
              ? DocuTrackerTokens.brand
              : DocuTrackerTokens.borderSubtleOf(context),
        ),
        labelStyle: TextStyle(
          fontWeight: FontWeight.w700,
          color: selected
              ? DocuTrackerTokens.brand
              : DocuTrackerTokens.textSecondaryOf(context),
        ),
        onSelected: _loading ? null : (_) => _setCategory(category),
      );
    }

    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          chip(null, 'All events'),
          for (final category in DocuTrackerAuditCategory.values.where(
            (category) => category != DocuTrackerAuditCategory.other,
          )) ...[const SizedBox(width: 8), chip(category, category.label)],
        ],
      ),
    );
  }

  Widget _buildFilters() {
    final search = TextField(
      key: const ValueKey('audit-search'),
      controller: _searchController,
      decoration:
          DocuTrackerTokens.warmSearchDecoration(
            context,
            'Search by person, role, workflow, or change',
          ).copyWith(
            suffixIcon: _searchController.text.isEmpty
                ? null
                : IconButton(
                    tooltip: 'Clear search',
                    icon: const Icon(Icons.close_rounded, size: 18),
                    onPressed: () {
                      _searchController.clear();
                      _searchDebounce?.cancel();
                      setState(() {});
                      _load(page: 0);
                    },
                  ),
          ),
      onChanged: _onSearchChanged,
    );
    final type = DropdownButtonFormField<String>(
      key: ValueKey('audit-document-type-$_documentType'),
      initialValue: _documentTypes.contains(_documentType)
          ? _documentType
          : _anyType,
      isExpanded: true,
      decoration: DocuTrackerStyles.dropdownDecoration(
        context,
        'Document type',
      ),
      items: [
        for (final value in _documentTypes)
          DropdownMenuItem(
            value: value,
            child: Text(
              _documentTypeOptionLabel(value),
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 13),
            ),
          ),
      ],
      onChanged: _loading ? null : _setDocumentType,
    );
    final date = DropdownButtonFormField<_AuditDateRange>(
      key: ValueKey('audit-date-range-${_activeDateRange.name}'),
      initialValue: _activeDateRange,
      isExpanded: true,
      decoration: DocuTrackerStyles.dropdownDecoration(context, 'Time range'),
      items: [
        for (final range in _AuditDateRange.values)
          DropdownMenuItem(
            value: range,
            child: Text(
              range.label,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 13),
            ),
          ),
      ],
      onChanged: _loading ? null : _setDateRange,
    );

    return LayoutBuilder(
      builder: (context, constraints) {
        if (constraints.maxWidth < 560) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              search,
              const SizedBox(height: 8),
              type,
              const SizedBox(height: 8),
              date,
            ],
          );
        }
        if (constraints.maxWidth < 860) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              search,
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(flex: 3, child: type),
                  const SizedBox(width: 10),
                  Expanded(flex: 2, child: date),
                ],
              ),
            ],
          );
        }
        return Row(
          children: [
            Expanded(flex: 4, child: search),
            const SizedBox(width: 10),
            SizedBox(width: 240, child: type),
            const SizedBox(width: 10),
            SizedBox(width: 160, child: date),
          ],
        );
      },
    );
  }

  Widget _buildBody() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    final entries = _visibleEntries;
    if (entries.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.history_toggle_off_rounded,
                size: 38,
                color: DocuTrackerTokens.textMutedOf(context),
              ),
              const SizedBox(height: 10),
              Text(
                _entries.isEmpty
                    ? 'No changes recorded for these filters yet.'
                    : 'No changes match your search.',
                key: const ValueKey('audit-empty'),
                textAlign: TextAlign.center,
                style: DocuTrackerTokens.subtitleStyle(context),
              ),
              if (_hasActiveFilters) ...[
                const SizedBox(height: 10),
                OutlinedButton(
                  onPressed: _resetFilters,
                  style: DocuTrackerTokens.brandOutlinedStyle(context: context),
                  child: const Text('Clear filters'),
                ),
              ],
            ],
          ),
        ),
      );
    }

    final rows = <Widget>[];
    String? lastDay;
    for (final entry in entries) {
      final day = _dayLabel(entry.createdAt);
      if (day != lastDay) {
        rows.add(_DayHeader(label: day));
        lastDay = day;
      }
      rows.add(
        _AuditRow(
          entry: entry,
          time: _timeLabel(entry.createdAt),
          onTap: () => _showDetails(entry),
        ),
      );
    }

    return ListView(
      key: ValueKey('audit-page-$_page'),
      padding: const EdgeInsets.only(bottom: 12),
      children: rows,
    );
  }

  String _dayLabel(DateTime? timestamp) {
    if (timestamp == null) return 'Date unavailable';
    final local = timestamp.toLocal();
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final day = DateTime(local.year, local.month, local.day);
    final diff = today.difference(day).inDays;
    if (diff == 0) return 'Today';
    if (diff == 1) return 'Yesterday';
    return _formatDateWithYear(local);
  }

  String _formatDateWithYear(DateTime local) {
    const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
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
    return '${weekdays[local.weekday - 1]}, ${months[local.month - 1]} ${local.day}, ${local.year}';
  }

  String _timeLabel(DateTime? timestamp) {
    if (timestamp == null) return '';
    return MaterialLocalizations.of(
      context,
    ).formatTimeOfDay(TimeOfDay.fromDateTime(timestamp.toLocal()));
  }

  String _fullTimestamp(DateTime? timestamp) {
    if (timestamp == null) return '';
    final local = timestamp.toLocal();
    return '${_formatDateWithYear(local)} · ${_timeLabel(timestamp)}';
  }

  void _showDetails(DocuTrackerGovernanceAuditEntry entry) {
    final whenText = _fullTimestamp(entry.createdAt);
    showDialog<void>(
      context: context,
      builder: (dialogContext) =>
          _AuditDetailDialog(entry: entry, formattedWhen: whenText),
    );
  }
}

(IconData, Color) _categoryVisual(DocuTrackerAuditCategory category) =>
    switch (category) {
      DocuTrackerAuditCategory.access => (
        Icons.admin_panel_settings_outlined,
        DocuTrackerTokens.brand,
      ),
      DocuTrackerAuditCategory.workflow => (
        Icons.account_tree_outlined,
        DocuTrackerTokens.escalatedBlue,
      ),
      DocuTrackerAuditCategory.escalation => (
        Icons.alarm_rounded,
        DocuTrackerTokens.overdueAccent,
      ),
      DocuTrackerAuditCategory.signature => (
        Icons.draw_outlined,
        const Color(0xFF7C3AED),
      ),
      DocuTrackerAuditCategory.other => (
        Icons.history_rounded,
        DocuTrackerTokens.textMuted,
      ),
    };

class _AuditDetailDialog extends StatelessWidget {
  const _AuditDetailDialog({required this.entry, required this.formattedWhen});

  final DocuTrackerGovernanceAuditEntry entry;
  final String formattedWhen;

  @override
  Widget build(BuildContext context) {
    final (icon, color) = _categoryVisual(entry.category);
    final tone = DocuTrackerTokens.toneOf(context, color);
    final changes = entry.changes;
    final steps = entry.workflowSteps;
    final size = MediaQuery.sizeOf(context);
    final isPhone = size.width < 560;

    final metadata = <(String, String)>[
      ('Changed by', entry.actorLabel),
      if (formattedWhen.isNotEmpty) ('When', formattedWhen),
      if (entry.targetLabel != null) ('Applies to', entry.targetLabel!),
      if (entry.documentType != null)
        ('Document type', entry.documentScopeLabel),
      if (entry.workflowVersion != null)
        ('Workflow version', 'v${entry.workflowVersion}'),
      if ((entry.reason ?? '').trim().isNotEmpty)
        ('Reason', entry.reason!.trim()),
    ];

    return Dialog(
      backgroundColor: Colors.transparent,
      elevation: 0,
      insetPadding: EdgeInsets.symmetric(
        horizontal: isPhone ? 12 : 24,
        vertical: isPhone ? 16 : 24,
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxWidth: 640,
          maxHeight: size.height * 0.88,
        ),
        child: Material(
          color: DocuTrackerTokens.surfaceOf(context),
          elevation: 16,
          shadowColor: Colors.black.withValues(alpha: 0.24),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
            side: BorderSide(color: DocuTrackerTokens.borderSubtleOf(context)),
          ),
          clipBehavior: Clip.antiAlias,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Pinned Header
              Container(
                padding: const EdgeInsets.fromLTRB(18, 14, 10, 14),
                decoration: BoxDecoration(
                  color: DocuTrackerTokens.insetOf(context),
                  border: Border(
                    bottom: BorderSide(
                      color: DocuTrackerTokens.borderSubtleOf(context),
                    ),
                  ),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 36,
                      height: 36,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: color.withValues(
                          alpha: DocuTrackerTokens.isDark(context)
                              ? 0.22
                              : 0.12,
                        ),
                        borderRadius: BorderRadius.circular(9),
                      ),
                      child: Icon(icon, size: 19, color: tone),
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
                                entry.title,
                                style: TextStyle(
                                  fontSize: 17,
                                  fontWeight: FontWeight.w800,
                                  color: DocuTrackerTokens.textPrimaryOf(
                                    context,
                                  ),
                                ),
                              ),
                              Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 8,
                                  vertical: 2,
                                ),
                                decoration: BoxDecoration(
                                  color: color.withValues(alpha: 0.12),
                                  borderRadius: BorderRadius.circular(999),
                                ),
                                child: Text(
                                  entry.category.label,
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.w700,
                                    color: tone,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 3),
                          Text(
                            entry.summary,
                            style: DocuTrackerTokens.metaStyle(
                              context,
                            ).copyWith(fontSize: 13),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      tooltip: 'Close',
                      visualDensity: VisualDensity.compact,
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const Icon(Icons.close_rounded, size: 20),
                    ),
                  ],
                ),
              ),
              // Scrollable Content
              Flexible(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _MetadataGrid(items: metadata),
                      if (changes.isNotEmpty) ...[
                        const SizedBox(height: 16),
                        Text(
                          entry.changesSectionTitle,
                          style: DocuTrackerTokens.titleStyle(
                            context,
                          ).copyWith(fontSize: 14, fontWeight: FontWeight.w800),
                        ),
                        const SizedBox(height: 8),
                        _ChangeTable(
                          changes: changes,
                          isComparison: entry.hasBeforeAndAfter,
                        ),
                      ],
                      if (steps.isNotEmpty) ...[
                        const SizedBox(height: 16),
                        Text(
                          'Workflow steps (${steps.length})',
                          style: DocuTrackerTokens.titleStyle(
                            context,
                          ).copyWith(fontSize: 14, fontWeight: FontWeight.w800),
                        ),
                        const SizedBox(height: 8),
                        for (var i = 0; i < steps.length; i++) ...[
                          if (i > 0) const SizedBox(height: 8),
                          _WorkflowStepAuditCard(step: steps[i]),
                        ],
                      ],
                      const SizedBox(height: 12),
                      Theme(
                        data: Theme.of(
                          context,
                        ).copyWith(dividerColor: Colors.transparent),
                        child: ExpansionTile(
                          key: const ValueKey('audit-technical-details'),
                          tilePadding: EdgeInsets.zero,
                          childrenPadding: const EdgeInsets.only(bottom: 4),
                          dense: true,
                          title: Text(
                            'Technical details',
                            style: DocuTrackerTokens.metaStyle(
                              context,
                            ).copyWith(fontWeight: FontWeight.w700),
                          ),
                          children: [
                            _JsonState(
                              title: 'Before',
                              value: entry.beforeState,
                            ),
                            const SizedBox(height: 10),
                            _JsonState(title: 'After', value: entry.afterState),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              // Pinned Footer
              Container(
                padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
                decoration: BoxDecoration(
                  border: Border(
                    top: BorderSide(
                      color: DocuTrackerTokens.borderSubtleOf(context),
                    ),
                  ),
                ),
                child: Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    TextButton.icon(
                      key: const ValueKey('audit-copy-summary'),
                      onPressed: () async {
                        await Clipboard.setData(
                          ClipboardData(
                            text: entry.toPlainTextSummary(formattedWhen),
                          ),
                        );
                        if (!context.mounted) return;
                        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
                          const SnackBar(
                            content: Text('Audit summary copied to clipboard.'),
                          ),
                        );
                      },
                      icon: const Icon(Icons.copy_rounded, size: 16),
                      label: const Text('Copy summary'),
                      style: TextButton.styleFrom(
                        foregroundColor: DocuTrackerTokens.textSecondaryOf(
                          context,
                        ),
                      ),
                    ),
                    FilledButton(
                      onPressed: () => Navigator.of(context).pop(),
                      style: DocuTrackerTokens.brandFilledStyle(context),
                      child: const Text('Close'),
                    ),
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

class _MetadataGrid extends StatelessWidget {
  const _MetadataGrid({required this.items});

  final List<(String, String)> items;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final twoCols = constraints.maxWidth >= 420;
          final cellWidth = twoCols
              ? (constraints.maxWidth - 14) / 2
              : constraints.maxWidth;
          return Wrap(
            spacing: 14,
            runSpacing: 10,
            children: [
              for (final item in items)
                SizedBox(
                  width: cellWidth,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        item.$1,
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                          color: DocuTrackerTokens.textMutedOf(context),
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        item.$2,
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
          );
        },
      ),
    );
  }
}

class _WorkflowStepAuditCard extends StatelessWidget {
  const _WorkflowStepAuditCard({required this.step});

  final DocuTrackerAuditWorkflowStep step;

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(
                  color: DocuTrackerTokens.brandSoftOf(context),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: Text(
                  'Step ${step.stepOrder}',
                  style: const TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w800,
                    color: DocuTrackerTokens.brand,
                  ),
                ),
              ),
              Text(
                step.label,
                style: TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w800,
                  color: DocuTrackerTokens.textPrimaryOf(context),
                ),
              ),
              if (!step.enabled) _StepBadge(label: 'Disabled', color: muted),
              if (step.requiresPhysicalReceipt)
                const _StepBadge(
                  label: 'Paper receipt required',
                  color: DocuTrackerTokens.brand,
                ),
              if (step.requiresSignature)
                const _StepBadge(
                  label: 'Signature required',
                  color: Color(0xFF7C3AED),
                ),
            ],
          ),
          const SizedBox(height: 8),
          _StepInfoRow(label: 'Reviewers', value: step.reviewersLabel),
          if (step.departmentLabel != null)
            _StepInfoRow(label: 'Office', value: step.departmentLabel!),
          _StepInfoRow(label: 'Allowed actions', value: step.actionsLabel),
          if (step.deadlineLabel != null)
            _StepInfoRow(label: 'Step deadline', value: step.deadlineLabel!),
        ],
      ),
    );
  }
}

class _StepBadge extends StatelessWidget {
  const _StepBadge({required this.label, required this.color});

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    final tone = DocuTrackerTokens.toneOf(context, color);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w700,
          color: tone,
        ),
      ),
    );
  }
}

class _StepInfoRow extends StatelessWidget {
  const _StepInfoRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 108,
            child: Text(
              label,
              style: TextStyle(
                fontSize: 12,
                color: DocuTrackerTokens.textMutedOf(context),
              ),
            ),
          ),
          Expanded(
            child: Text(
              value,
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: DocuTrackerTokens.textPrimaryOf(context),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _AuditPager extends StatelessWidget {
  const _AuditPager({
    required this.page,
    required this.itemCount,
    required this.pageSize,
    required this.hasNextPage,
    required this.onPageChanged,
  });

  final int page;
  final int itemCount;
  final int pageSize;
  final bool hasNextPage;
  final ValueChanged<int> onPageChanged;

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    final start = page * pageSize + 1;
    final end = page * pageSize + itemCount;
    Widget arrow({
      required Key key,
      required IconData icon,
      required String tooltip,
      required int? target,
    }) {
      return IconButton(
        key: key,
        tooltip: tooltip,
        visualDensity: VisualDensity.compact,
        color: muted,
        onPressed: target == null ? null : () => onPageChanged(target),
        icon: Icon(icon, size: 20),
      );
    }

    return Container(
      key: const ValueKey('audit-pager'),
      padding: const EdgeInsets.symmetric(vertical: 8),
      decoration: BoxDecoration(
        border: Border(
          top: BorderSide(color: DocuTrackerTokens.borderSubtleOf(context)),
        ),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              itemCount == 0
                  ? 'No records on this page'
                  : 'Showing $start–$end${hasNextPage ? '+' : ''}',
              style: TextStyle(fontSize: 12, color: muted),
            ),
          ),
          arrow(
            key: const ValueKey('audit-first-page'),
            icon: Icons.keyboard_double_arrow_left_rounded,
            tooltip: 'Newest changes',
            target: page > 0 ? 0 : null,
          ),
          arrow(
            key: const ValueKey('audit-previous-page'),
            icon: Icons.chevron_left_rounded,
            tooltip: 'Newer changes',
            target: page > 0 ? page - 1 : null,
          ),
          Container(
            constraints: const BoxConstraints(minWidth: 30),
            height: 30,
            alignment: Alignment.center,
            padding: const EdgeInsets.symmetric(horizontal: 10),
            decoration: BoxDecoration(
              color: DocuTrackerTokens.surfaceOf(context),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: DocuTrackerTokens.brand),
            ),
            child: Text(
              'Page ${page + 1}',
              key: const ValueKey('audit-page-label'),
              style: const TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w700,
                color: DocuTrackerTokens.brand,
              ),
            ),
          ),
          arrow(
            key: const ValueKey('audit-next-page'),
            icon: Icons.chevron_right_rounded,
            tooltip: 'Older changes',
            target: hasNextPage ? page + 1 : null,
          ),
        ],
      ),
    );
  }
}

class _DayHeader extends StatelessWidget {
  const _DayHeader({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 14, 4, 6),
    child: Text(
      label.toUpperCase(),
      style: TextStyle(
        fontSize: 11,
        fontWeight: FontWeight.w800,
        letterSpacing: 0.9,
        color: DocuTrackerTokens.textMutedOf(context),
      ),
    ),
  );
}

class _AuditRow extends StatelessWidget {
  const _AuditRow({
    required this.entry,
    required this.time,
    required this.onTap,
  });

  final DocuTrackerGovernanceAuditEntry entry;
  final String time;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final (icon, color) = _categoryVisual(entry.category);
    final tone = DocuTrackerTokens.toneOf(context, color);
    final muted = DocuTrackerTokens.textMutedOf(context);
    final radius = BorderRadius.circular(DocuTrackerTokens.radiusMd);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Material(
        color: DocuTrackerTokens.surfaceOf(context),
        borderRadius: radius,
        child: InkWell(
          key: ValueKey('audit-entry-${entry.id}'),
          borderRadius: radius,
          onTap: onTap,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              borderRadius: radius,
              border: Border.all(
                color: DocuTrackerTokens.borderSubtleOf(context),
              ),
            ),
            child: LayoutBuilder(
              builder: (context, constraints) {
                final wide = constraints.maxWidth >= 560;
                return Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      height: 36,
                      width: 36,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: color.withValues(
                          alpha: DocuTrackerTokens.isDark(context) ? 0.2 : 0.1,
                        ),
                        borderRadius: BorderRadius.circular(
                          DocuTrackerTokens.radiusSm,
                        ),
                      ),
                      child: Icon(icon, color: tone, size: 19),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Expanded(
                                child: Wrap(
                                  spacing: 8,
                                  runSpacing: 4,
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    Text(
                                      entry.title,
                                      style: DocuTrackerTokens.titleStyle(
                                        context,
                                      ).copyWith(fontSize: 14),
                                    ),
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 7,
                                        vertical: 2,
                                      ),
                                      decoration: BoxDecoration(
                                        color: color.withValues(alpha: 0.12),
                                        borderRadius: BorderRadius.circular(
                                          999,
                                        ),
                                      ),
                                      child: Text(
                                        entry.category.label,
                                        style: TextStyle(
                                          fontSize: 11,
                                          fontWeight: FontWeight.w700,
                                          color: tone,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              if (wide && time.isNotEmpty) ...[
                                const SizedBox(width: 10),
                                Text(
                                  time,
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w600,
                                    color: muted,
                                  ),
                                ),
                              ],
                            ],
                          ),
                          const SizedBox(height: 3),
                          Text(
                            entry.summary,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: DocuTrackerTokens.subtitleStyle(
                              context,
                            ).copyWith(fontSize: 13),
                          ),
                          const SizedBox(height: 5),
                          Wrap(
                            spacing: 8,
                            runSpacing: 4,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              Text(
                                'by ${entry.actorLabel}',
                                style: DocuTrackerTokens.metaStyle(
                                  context,
                                ).copyWith(fontSize: 12),
                              ),
                              if (!wide && time.isNotEmpty)
                                Text(
                                  '· $time',
                                  style: DocuTrackerTokens.metaStyle(
                                    context,
                                  ).copyWith(fontSize: 12),
                                ),
                              if (entry.documentType != null)
                                Text(
                                  '· ${entry.documentScopeLabel}',
                                  style: DocuTrackerTokens.metaStyle(
                                    context,
                                  ).copyWith(fontSize: 12),
                                ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 6),
                    Padding(
                      padding: const EdgeInsets.only(top: 6),
                      child: Icon(
                        Icons.chevron_right_rounded,
                        size: 20,
                        color: muted,
                      ),
                    ),
                  ],
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

class _ChangeTable extends StatelessWidget {
  const _ChangeTable({required this.changes, required this.isComparison});

  final List<DocuTrackerAuditChange> changes;
  final bool isComparison;

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    final primary = DocuTrackerTokens.textPrimaryOf(context);
    return Container(
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Column(
        children: [
          for (var i = 0; i < changes.length; i++) ...[
            if (i > 0)
              Divider(
                height: 1,
                color: DocuTrackerTokens.borderSubtleOf(context),
              ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
              child: LayoutBuilder(
                builder: (context, constraints) {
                  final change = changes[i];
                  final stacked = constraints.maxWidth < 380;
                  final labelWidget = Text(
                    change.field,
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w700,
                      color: DocuTrackerTokens.textSecondaryOf(context),
                    ),
                  );
                  final valueWidget = isComparison
                      ? Wrap(
                          spacing: 6,
                          runSpacing: 4,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Text(
                              change.before ?? 'Not set',
                              style: TextStyle(fontSize: 12.5, color: muted),
                            ),
                            Icon(
                              Icons.arrow_forward_rounded,
                              size: 13,
                              color: muted,
                            ),
                            Text(
                              change.after ?? 'Removed',
                              style: TextStyle(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w700,
                                color: primary,
                              ),
                            ),
                          ],
                        )
                      : Text(
                          change.after ?? change.before ?? '—',
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w700,
                            color: primary,
                          ),
                        );
                  if (stacked) {
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        labelWidget,
                        const SizedBox(height: 3),
                        valueWidget,
                      ],
                    );
                  }
                  return Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      SizedBox(width: 140, child: labelWidget),
                      const SizedBox(width: 10),
                      Expanded(child: valueWidget),
                    ],
                  );
                },
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _JsonState extends StatelessWidget {
  const _JsonState({required this.title, required this.value});

  final String title;
  final Map<String, dynamic>? value;

  @override
  Widget build(BuildContext context) {
    final text = value == null
        ? 'No snapshot recorded'
        : const JsonEncoder.withIndent('  ').convert(value);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          title,
          style: DocuTrackerTokens.metaStyle(
            context,
          ).copyWith(fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 4),
        Container(
          width: double.infinity,
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: DocuTrackerTokens.insetOf(context),
            borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
            border: Border.all(
              color: DocuTrackerTokens.borderSubtleOf(context),
            ),
          ),
          child: SelectableText(
            text,
            style: const TextStyle(fontFamily: 'monospace', fontSize: 11.5),
          ),
        ),
      ],
    );
  }
}
