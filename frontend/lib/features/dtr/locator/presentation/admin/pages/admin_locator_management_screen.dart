import 'package:hrms_plaridel/features/dtr/management/shared/dtr_more_actions_access.dart';
import 'dart:async';
import 'package:hrms_plaridel/features/dtr/locator/presentation/shared/widgets/locator_paper_record_notice.dart';
import 'package:hrms_plaridel/features/dtr/management/approvals/pages/workflow_approval_inbox_page.dart';
import 'dart:convert';
import '../../shared/widgets/locator_custom_fields.dart';

import 'package:hrms_plaridel/shared/widgets/reviewer_access_notice.dart';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:hrms_plaridel/shared/widgets/workforce_loading_skeleton.dart';
import 'package:hrms_plaridel/shared/widgets/skeleton_bone.dart';
import 'package:provider/provider.dart';

import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/core/utils/responsive_right_side_panel.dart';
import 'package:hrms_plaridel/features/dtr/locator/data/repositories/locator_slip_data_cache.dart';
import 'package:hrms_plaridel/features/dtr/locator/models/locator_request_type.dart';
import 'package:hrms_plaridel/features/dtr/locator/models/locator_workflow_event.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/core/widgets/form_pdf_preview.dart';
import 'package:hrms_plaridel/core/services/app_realtime_provider.dart';
import 'package:hrms_plaridel/features/dtr/locator/presentation/admin/pages/locator_type_management_screen.dart';
import 'package:hrms_plaridel/features/dtr/locator/presentation/admin/widgets/admin_locator_correction_dialog.dart';
import 'package:hrms_plaridel/features/dtr/locator/presentation/admin/widgets/admin_locator_filing_dialog.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_slip_print.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_form_signatories.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_workflow_labels.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_signature_prompt.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/open_locator_attachment_io.dart'
    if (dart.library.html) 'package:hrms_plaridel/features/dtr/locator/utils/open_locator_attachment_web.dart'
    as locator_attachment;
import 'package:hrms_plaridel/providers/auth_provider.dart';
import 'package:hrms_plaridel/core/api/user_facing_api_error.dart';

typedef _LocatorHistoryStep = ({
  String title,
  String? actor,
  DateTime? date,
  String? remarks,
  bool completed,
});

enum _LocatorAdminQueue {
  all('All'),
  pendingDeptHead('Pending Department Review'),
  pendingHrAdmin('Pending further review'),
  pendingMayor('Pending Mayor'),
  returned('Returned for Correction'),
  approved('Approved'),
  revoked('Revoked'),
  rejected('Rejected'),
  cancelled('Cancelled');

  const _LocatorAdminQueue(this.label);
  final String label;
}

enum _LocatorHeaderAction { fileForEmployees, recordApprovedPaper, recordCorrection, manageTypes }

class AdminLocatorManagementScreen extends StatefulWidget {
  const AdminLocatorManagementScreen({super.key});

  @override
  State<AdminLocatorManagementScreen> createState() =>
      _AdminLocatorManagementScreenState();
}

class _AdminLocatorManagementScreenState
    extends State<AdminLocatorManagementScreen> {
  static const int _rowsPerPage = 10;
  final ScrollController _adminListScrollController = ScrollController();
  final ScrollController _adminTableHorizontalScrollController =
      ScrollController();

  _LocatorAdminQueue _queue = _LocatorAdminQueue.all;
  LocatorRequestType? _requestTypeFilter;
  String? _departmentFilter;
  String? _employeeFilter;
  DateTime? _fromDate;
  DateTime? _toDate;
  Map<String, Map<String, dynamic>> _assignedRequests = {};
  bool _loading = false;
  bool _queueLoaded = false;
  String? _error;
  List<LocatorRequestType> _locatorTypes = [];
  List<LocatorAdminFilterOption> _departmentOptions = [];
  List<LocatorAdminFilterOption> _employeeOptions = [];
  List<_LocatorAdminRecord> _items = [];
  String? _selectedItemId;
  int _page = 0;
  int _totalItems = 0;
  int _serverPageCount = 1;
  int _loadVersion = 0;
  StreamSubscription<AppRealtimeEvent>? _locatorRealtimeSub;
  DateTime? _officialHrmsDate;
  bool _canFinalReview = false;
  bool _checkingReviewer = true;
  bool _reviewerCheckFailed = false;
  int _reviewerCheckVersion = 0;

  bool _isDark(BuildContext context) => AppTheme.dashIsDark(context);

  Color _headingColor(BuildContext context) =>
      AppTheme.dashTextPrimaryOf(context);

  Color _mutedColor(BuildContext context) =>
      AppTheme.dashTextSecondaryOf(context);

  @override
  void initState() {
    super.initState();
    _loadLocatorTypes();
    _loadOfficialDate();
    _load();
  }

  Future<void> _loadFinalReviewerAccess() async {
    final version = ++_reviewerCheckVersion;
    setState(() {
      // Keep confirmed access visible until the recheck denies access or fails.
      _checkingReviewer = true;
      _reviewerCheckFailed = false;
    });
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '/api/locator-slips/final-reviewer/me',
      );
      if (!mounted || version != _reviewerCheckVersion) return;
      setState(() {
        _canFinalReview = response.data?['can_review'] == true;
        _checkingReviewer = false;
      });
    } catch (_) {
      if (!mounted || version != _reviewerCheckVersion) return;
      setState(() {
        _canFinalReview = false;
        _checkingReviewer = false;
        _reviewerCheckFailed = true;
      });
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _locatorRealtimeSub ??= context.read<AppRealtimeProvider>().events.listen((
      event,
    ) {
      if (event.name == 'locator_type_updated') {
        LocatorSlipDataCache.instance.invalidateTypes();
        unawaited(_loadLocatorTypes(forceRefresh: true));
        return;
      }
      if (event.name != 'locator_updated') return;
      unawaited(_load(forceRefresh: true));
    });
  }

  @override
  void dispose() {
    _locatorRealtimeSub?.cancel();
    _adminListScrollController.dispose();
    _adminTableHorizontalScrollController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final screenHeight = MediaQuery.sizeOf(context).height;
    final screenWidth = MediaQuery.sizeOf(context).width;
    final maxListHeight = screenWidth < 600
        ? (screenHeight * 0.38).clamp(260.0, 420.0)
        : screenWidth < 1024
        ? (screenHeight * 0.5).clamp(320.0, 560.0)
        : (screenHeight * 0.58).clamp(380.0, 700.0);
    final pageStart = _page * _rowsPerPage;
    final pageItems = _items;
    final pageEnd = pageStart + pageItems.length;
    final useScrollableList = pageItems.length > 3;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Locator Slip Management',
          style: TextStyle(
            color: _headingColor(context),
            fontSize: 22,
            fontWeight: FontWeight.w700,
          ),
        ),
        const SizedBox(height: 8),
        Text(
          'Manage locator, pass slip, and work-from-home requests through their configured approval routes.',
          style: TextStyle(color: _mutedColor(context), fontSize: 14),
        ),
        const SizedBox(height: 16),
        if (context.read<AuthProvider>().user?.role != 'mayor')
          DtrMoreActionsAccess(builder: (context, allows) =>
          !locatorMoreActionPermissions.keys.any(allows) ? const SizedBox.shrink() : Align(
            alignment: Alignment.centerRight,
            child: PopupMenuButton<_LocatorHeaderAction>(
              tooltip: 'More actions',
              icon: Icon(
                Icons.more_vert_rounded,
                color: AppTheme.dashTextSecondaryOf(context),
              ),
              color: AppTheme.dashPanelOf(context),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(8),
              ),
              onSelected: (action) {
                switch (action) {
                  case _LocatorHeaderAction.fileForEmployees:
                    unawaited(_fileForEmployees());
                  case _LocatorHeaderAction.recordApprovedPaper:
                    unawaited(_fileForEmployees(paper: true));
                  case _LocatorHeaderAction.recordCorrection:
                    unawaited(_recordLocatorCorrection());
                  case _LocatorHeaderAction.manageTypes:
                    unawaited(_openTypeManagement());
                }
              },
              itemBuilder: (context) => [
                if (allows('locator_file_allowed') && _locatorTypes.any(
                  (type) => type.isActive && type.adminCanFile,
                ))
                  const PopupMenuItem<_LocatorHeaderAction>(
                    value: _LocatorHeaderAction.fileForEmployees,
                    child: Text('File for employees'),
                  ),
                if (allows('locator_corrections_allowed'))
                const PopupMenuItem<_LocatorHeaderAction>(
                  value: _LocatorHeaderAction.recordCorrection,
                  child: Row(
                    children: [
                      Icon(Icons.edit_calendar_outlined, size: 18),
                      SizedBox(width: 10),
                      Expanded(child: Text('Record Correction')),
                    ],
                  ),
                ),
                if (allows('locator_paper_allowed') && _locatorTypes.any((type) => type.isActive))
                  const PopupMenuItem<_LocatorHeaderAction>(value:_LocatorHeaderAction.recordApprovedPaper,
                    child:Text('Record approved paper locator')),
                if (allows('locator_types_allowed'))
                const PopupMenuItem<_LocatorHeaderAction>(
                  value: _LocatorHeaderAction.manageTypes,
                  child: Row(
                    children: [
                      Icon(Icons.tune_rounded, size: 18),
                      SizedBox(width: 10),
                      Expanded(child: Text('Manage Types')),
                    ],
                  ),
                ),
              ],
            ),
          )),
        const SizedBox(height: 12),
        _buildFilterPanel(context),

        const SizedBox(height: 16),
        Container(
          width: double.infinity,
          padding: const EdgeInsets.all(20),
          decoration: AppTheme.dashSurfaceCard(context, radius: 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(Icons.inbox_rounded, color: AppTheme.primaryNavy),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      _queue == _LocatorAdminQueue.all
                          ? 'Locator Request Records'
                          : '${_queue.label} Queue',
                      style: TextStyle(
                        color: _headingColor(context),
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              SizedBox(
                height: 4,
                width: double.infinity,
                child:
                    _loading &&
                        _queueLoaded &&
                        (_canFinalReview || _assignedRequests.isNotEmpty)
                    ? Semantics(
                        label: 'Refreshing locator requests',
                        child: const SkeletonBone(height: 4),
                      )
                    : null,
              ),
              if (_error != null)
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: Colors.red.shade50,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: Colors.red.shade200),
                  ),
                  child: Text(
                    _error!,
                    style: TextStyle(color: Colors.red.shade900, fontSize: 12),
                  ),
                ),
              if (!_canFinalReview && _assignedRequests.isEmpty)
                ReviewerAccessNotice(
                  requestType: 'locator',
                  checking: _checkingReviewer,
                  failed: _reviewerCheckFailed,
                  onRetry: () async {
                    await _load(forceRefresh: true);
                  },
                )
              else if (_loading && !_queueLoaded && _items.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: SizedBox(
                    width: double.infinity,
                    height: 220,
                    child: Center(
                      child: Semantics(
                        label: 'Loading locator requests',
                        child: const SingleChildScrollView(
                          child: WorkforceRowsSkeleton(
                            columns: [2, 2, 1],
                            rows: 3,
                          ),
                        ),
                      ),
                    ),
                  ),
                )
              else if (_items.isEmpty)
                Text(
                  'No locator request records in this queue.',
                  style: TextStyle(
                    color: _mutedColor(context),
                    fontSize: 13,
                    height: 1.45,
                  ),
                )
              else
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _adminItemsTable(
                        items: pageItems,
                        maxHeight: maxListHeight,
                        useScrollableList: useScrollableList,
                      ),
                      if (_totalItems > _rowsPerPage) ...[
                        const SizedBox(height: 12),
                        _LocatorPaginationBar(
                          page: _page,
                          pageCount: _pageCount,
                          pageStart: pageStart,
                          pageEnd: pageEnd,
                          total: _totalItems,
                          onPrevious: _page > 0
                              ? () => _goToPage(_page - 1)
                              : null,
                          onNext: _page < _pageCount - 1
                              ? () => _goToPage(_page + 1)
                              : null,
                        ),
                      ],
                    ],
                  ),
                ),
              WorkflowInboxMoreButton(
                kind: 'locator',
                onLoaded: (rows) => setState(() {
                  _assignedRequests = rows;
                  final merged = <String, _LocatorAdminRecord>{
                    for (final item in _items) item.id: item,
                    for (final item in _matchingAssignedRecords(rows))
                      item.id: item,
                  };
                  _totalItems += merged.length - _items.length;
                  _items = merged.values.toList();
                }),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildFilterPanel(BuildContext context) {
    final employees = _employeeOptions
        .where(
          (option) =>
              _departmentFilter == null ||
              option.departmentIds.contains(_departmentFilter),
        )
        .toList();

    InputDecoration decoration(String label) => AppTheme.dashInputDecoration(
      context,
      labelText: label,
      radius: 12,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
    );

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.dashPanelOf(context),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppTheme.dashHairlineOf(context)),
      ),
      child: Wrap(
        spacing: 12,
        runSpacing: 12,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          SizedBox(
            width: 200,
            child: DropdownButtonFormField<_LocatorAdminQueue>(
              key: ValueKey(_queue),
              initialValue: _queue,
              decoration: decoration('Status'),
              isExpanded: true,
              items: _LocatorAdminQueue.values
                  .map(
                    (queue) => DropdownMenuItem(
                      value: queue,
                      child: Text(queue.label),
                    ),
                  )
                  .toList(),
              onChanged: (queue) {
                if (queue == null || queue == _queue) return;
                setState(() {
                  _queue = queue;
                  _selectedItemId = null;
                  _page = 0;
                });
                _load();
              },
            ),
          ),
          SizedBox(
            width: 220,
            child: DropdownButtonFormField<LocatorRequestType?>(
              key: ValueKey(_requestTypeFilter),
              initialValue: _requestTypeFilter,
              decoration: decoration('Request Type'),
              isExpanded: true,
              items: [
                const DropdownMenuItem<LocatorRequestType?>(
                  value: null,
                  child: Text('All request types'),
                ),
                ..._locatorTypes.map(
                  (type) => DropdownMenuItem<LocatorRequestType?>(
                    value: type,
                    child: Text(type.shortLabel),
                  ),
                ),
              ],
              onChanged: (type) {
                if (_requestTypeFilter == type) return;
                setState(() {
                  _requestTypeFilter = type;
                  _selectedItemId = null;
                  _page = 0;
                });
                _load();
              },
            ),
          ),
          SizedBox(
            width: 220,
            child: DropdownButtonFormField<String?>(
              key: ValueKey(_departmentFilter),
              initialValue: _departmentFilter,
              decoration: decoration('Department'),
              isExpanded: true,
              items: [
                const DropdownMenuItem<String?>(
                  value: null,
                  child: Text('All departments'),
                ),
                ..._departmentOptions.map(
                  (option) => DropdownMenuItem<String?>(
                    value: option.id,
                    child: Text(option.name, overflow: TextOverflow.ellipsis),
                  ),
                ),
              ],
              onChanged: (value) {
                if (_departmentFilter == value) return;
                setState(() {
                  _departmentFilter = value;
                  _employeeFilter = null;
                  _selectedItemId = null;
                  _page = 0;
                });
                _load();
              },
            ),
          ),
          SizedBox(
            width: 240,
            child: DropdownButtonFormField<String?>(
              key: ValueKey('employee-$_departmentFilter-$_employeeFilter'),
              initialValue:
                  employees.any((option) => option.id == _employeeFilter)
                  ? _employeeFilter
                  : null,
              decoration: decoration('Employee'),
              isExpanded: true,
              items: [
                const DropdownMenuItem<String?>(
                  value: null,
                  child: Text('All employees'),
                ),
                ...employees.map(
                  (option) => DropdownMenuItem<String?>(
                    value: option.id,
                    child: Text(option.name, overflow: TextOverflow.ellipsis),
                  ),
                ),
              ],
              onChanged: (value) {
                if (_employeeFilter == value) return;
                setState(() {
                  _employeeFilter = value;
                  _selectedItemId = null;
                  _page = 0;
                });
                _load();
              },
            ),
          ),
          _locatorDateFilterButton(
            context,
            label: 'From',
            value: _fromDate,
            onSelected: (date) {
              setState(() {
                _fromDate = date;
                _page = 0;
              });
              _load();
            },
          ),
          _locatorDateFilterButton(
            context,
            label: 'To',
            value: _toDate,
            onSelected: (date) {
              setState(() {
                _toDate = date;
                _page = 0;
              });
              _load();
            },
          ),
          TextButton.icon(
            onPressed: _resetFilters,
            icon: const Icon(Icons.filter_alt_off_rounded, size: 18),
            label: const Text('Reset Filters'),
          ),
        ],
      ),
    );
  }

  Widget _locatorDateFilterButton(
    BuildContext context, {
    required String label,
    required DateTime? value,
    required ValueChanged<DateTime?> onSelected,
  }) {
    final text = value == null
        ? label
        : '${value.year}-${value.month.toString().padLeft(2, '0')}-${value.day.toString().padLeft(2, '0')}';
    return OutlinedButton.icon(
      onPressed: () async {
        final picked = await showDatePicker(
          context: context,
          initialDate: value ?? DateTime.now(),
          firstDate: DateTime(2020),
          lastDate: DateTime(2035),
        );
        if (picked != null) onSelected(picked);
      },
      onLongPress: value == null ? null : () => onSelected(null),
      icon: const Icon(Icons.calendar_today_outlined, size: 18),
      label: Text(text),
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(106, 48),
        side: BorderSide(color: AppTheme.dashHairlineOf(context)),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
    );
  }

  void _resetFilters() {
    setState(() {
      _queue = _LocatorAdminQueue.all;
      _requestTypeFilter = null;
      _departmentFilter = null;
      _employeeFilter = null;
      _fromDate = null;
      _toDate = null;
      _selectedItemId = null;
      _page = 0;
    });
    _load();
  }

  String _queryDate(DateTime value) {
    return '${value.year.toString().padLeft(4, '0')}-'
        '${value.month.toString().padLeft(2, '0')}-'
        '${value.day.toString().padLeft(2, '0')}';
  }

  Widget _adminItemsTable({
    required List<_LocatorAdminRecord> items,
    required double maxHeight,
    required bool useScrollableList,
  }) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final tableWidth = constraints.maxWidth < 1040
            ? 1040.0
            : constraints.maxWidth;
        final hasHorizontalOverflow =
            constraints.maxWidth.isFinite && tableWidth > constraints.maxWidth;
        final purposeWidth = tableWidth - 740;
        final content = SizedBox(
          width: tableWidth,
          child: Padding(
            padding: EdgeInsets.only(bottom: hasHorizontalOverflow ? 10 : 0),
            child: Column(
              children: [
                _adminTableHeader(context, purposeWidth),
                for (var index = 0; index < items.length; index++)
                  _adminTableRow(
                    context,
                    items[index],
                    purposeWidth: purposeWidth,
                    isLast: index == items.length - 1,
                    isSelected: items[index].id == _selectedItemId,
                    onTap: () => _openItemDetailsFromRow(items[index]),
                  ),
              ],
            ),
          ),
        );

        final table = ClipRRect(
          borderRadius: BorderRadius.circular(12),
          child: DecoratedBox(
            decoration: BoxDecoration(
              border: Border.all(color: AppTheme.dashHairlineOf(context)),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Scrollbar(
              controller: _adminTableHorizontalScrollController,
              thumbVisibility: hasHorizontalOverflow,
              trackVisibility: hasHorizontalOverflow,
              scrollbarOrientation: ScrollbarOrientation.bottom,
              child: SingleChildScrollView(
                controller: _adminTableHorizontalScrollController,
                primary: false,
                scrollDirection: Axis.horizontal,
                child: content,
              ),
            ),
          ),
        );

        if (!useScrollableList) return table;

        return ConstrainedBox(
          constraints: BoxConstraints(maxHeight: maxHeight),
          child: Scrollbar(
            controller: _adminListScrollController,
            thumbVisibility: true,
            child: SingleChildScrollView(
              controller: _adminListScrollController,
              primary: false,
              physics: const BouncingScrollPhysics(
                parent: AlwaysScrollableScrollPhysics(),
              ),
              child: table,
            ),
          ),
        );
      },
    );
  }

  int get _pageCount {
    return _serverPageCount;
  }

  void _goToPage(int page) {
    final maxPage = _pageCount - 1;
    setState(() => _page = page.clamp(0, maxPage).toInt());
    _load();
  }

  Widget _adminTableHeader(BuildContext context, double purposeWidth) {
    return Container(
      height: 44,
      color: AppTheme.dashMutedSurfaceOf(context),
      child: Row(
        children: [
          _adminHeaderCell(context, 'Employee', width: 190),
          _adminHeaderCell(context, 'Date', width: 120),
          _adminHeaderCell(context, 'Purpose / Location', width: purposeWidth),
          _adminHeaderCell(context, 'Department', width: 160),
          _adminHeaderCell(context, 'Time', width: 120),
          _adminHeaderCell(context, 'Status', width: 150),
        ],
      ),
    );
  }

  Widget _adminTableRow(
    BuildContext context,
    _LocatorAdminRecord item, {
    required double purposeWidth,
    required bool isLast,
    required bool isSelected,
    required VoidCallback onTap,
  }) {
    final dark = _isDark(context);
    final borderColor = AppTheme.dashHairlineOf(context);
    final rowColor = isSelected
        ? (dark
              ? AppTheme.primaryNavy.withValues(alpha: 0.35)
              : AppTheme.primaryNavy.withValues(alpha: 0.08))
        : Colors.transparent;
    final leftBorderColor = isSelected
        ? AppTheme.primaryNavy
        : Colors.transparent;

    return Material(
      color: rowColor,
      child: InkWell(
        onTap: onTap,
        hoverColor: AppTheme.primaryNavy.withValues(alpha: 0.04),
        child: Container(
          constraints: const BoxConstraints(minHeight: 60),
          decoration: BoxDecoration(
            border: Border(
              left: BorderSide(color: leftBorderColor, width: 4),
              bottom: isLast ? BorderSide.none : BorderSide(color: borderColor),
            ),
          ),
          child: Row(
            children: [
              _adminBodyCell(
                width: 186,
                child: _adminCellText(context, item.employeeName, strong: true),
              ),
              _adminBodyCell(
                width: 120,
                child: _adminCellText(context, item.slipDateLabel),
              ),
              _adminBodyCell(
                width: purposeWidth,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _adminCellText(
                      context,
                      '${item.requestType.shortLabel} · ${item.office}',
                      strong: true,
                    ),
                    if (item.reason.trim().isNotEmpty) ...[
                      const SizedBox(height: 3),
                      _adminCellText(
                        context,
                        item.reason,
                        color: _mutedColor(context),
                        fontSize: 12,
                      ),
                    ],
                  ],
                ),
              ),
              _adminBodyCell(
                width: 160,
                child: _adminCellText(
                  context,
                  item.departmentName.trim().isEmpty
                      ? '—'
                      : item.departmentName,
                ),
              ),
              _adminBodyCell(
                width: 120,
                child: _adminCellText(context, item.segmentText),
              ),
              _adminBodyCell(width: 150, child: _statusPill(item)),
            ],
          ),
        ),
      ),
    );
  }

  Widget _adminHeaderCell(
    BuildContext context,
    String label, {
    required double width,
  }) {
    return SizedBox(
      width: width,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: Align(
          alignment: Alignment.centerLeft,
          child: Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: _mutedColor(context),
              fontSize: 12,
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
      ),
    );
  }

  Widget _adminBodyCell({required double width, required Widget child}) {
    return SizedBox(
      width: width,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Align(alignment: Alignment.centerLeft, child: child),
      ),
    );
  }

  Widget _adminCellText(
    BuildContext context,
    String text, {
    bool strong = false,
    Color? color,
    double fontSize = 13,
  }) {
    return Text(
      text,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(
        color: color ?? _headingColor(context),
        fontSize: fontSize,
        fontWeight: strong ? FontWeight.w700 : FontWeight.w500,
      ),
    );
  }

  void _openItemDetailsFromRow(_LocatorAdminRecord item) {
    final assigned = _assignedRequests[item.id];
    if (assigned != null || item.hasSharedWorkflow) {
      unawaited(
        _reviewAssigned(assigned ?? _workflowHistoryRequest(item), item: item),
      );
      return;
    }
    setState(() => _selectedItemId = item.id);
    _showDetailsDialog(item);
  }

  Future<void> _reviewAssigned(
    Map<String, dynamic> request, {
    required _LocatorAdminRecord item,
  }) async {
    if (await reviewAssignedWorkflowRequest(
          context,
          request,
          onRevoke: _canFinalReview && item.status == 'approved'
              ? () => _revokeApproval(item)
              : null,
          revokeDisabledReason: _paperRevocationAccessReason(item) ?? item.revokeDisabledReason,
        ) &&
        mounted) {
      await _load(forceRefresh: true);
    }
  }

  Map<String, dynamic> _workflowHistoryRequest(_LocatorAdminRecord item) {
    final snapshot = item.workflowSnapshot!;
    final steps = snapshot['steps'] as List;
    return {
      'kind': 'locator',
      'id': item.id,
      'employee_name': item.employeeName,
      'status': item.status,
      'can_review': false,
      'allowed_actions': <String>[],
      'status_label': item.statusLabel,
      'workflow_name': snapshot['name'],
      'workflow_version': snapshot['version'],
      'current_step': snapshot['current_step'],
      'step_count': steps.length,
      'step_label': pendingWorkflowStepLabel(snapshot),
      'created_at': item.createdAt?.toIso8601String(),
      'attachment_name': item.attachmentName,
      'request_data': {
        'id': item.id,
        'employee_id': item.employeeId,
        'employee_name': item.employeeName,
        'department_name': item.departmentName,
        'status': item.status,
        'slip_date': item.slipDate,
        'workflow_snapshot': snapshot,
        'request_type': item.requestType.code,
        'request_type_label': item.requestType.label,
        'request_type_location_label': item.requestType.locationLabel,
        'office': item.office,
        'reason': item.reason,
        'employee_detail_schema_snapshot': item.requestType.employeeDetailSchema
            .map((field) => field.toJson())
            .toList(),
        'additional_details': item.additionalDetails,
        'am_in': item.amIn,
        'am_out': item.amOut,
        'pm_in': item.pmIn,
        'pm_out': item.pmOut,
        'revocation_reason': item.revocationReason,
        'revoked_by_name': item.revokedByName,
        'revoked_at': item.revokedAt?.toIso8601String(),
        'month_end_reconciliation_required':
            item.monthEndReconciliationRequired,
        'service_month': item.serviceMonthLabel,
        'hr_remarks': item.hrRemarks,
        'hr_reviewed_at': item.hrReviewedAt?.toIso8601String(),
        'paper_approval_record': item.paperApprovalRecord,
        'dept_head_remarks': item.deptHeadRemarks,
        'retroactive_correction_reason': item.retroactiveCorrectionReason,
      },
      'decisions': [
        for (final decision
            in (snapshot['decisions'] as List? ?? []).whereType<Map>())
          {
            'step_label': steps[(decision['step'] as num).toInt()]['label'],
            'action': decision['action'],
            'reviewer_name':
                decision['signature']?['signer_name_snapshot'] ??
                decision['reviewer']?['name'],
            'acted_at': decision['acted_at'],
          },
      ],
    };
  }

  void _showDetailsDialog(_LocatorAdminRecord item) {
    final actorId = context.read<AuthProvider>().user?.id.trim() ?? '';
    final isOwnRequest = actorId.isNotEmpty && actorId == item.employeeId;
    final canReview =
        _canFinalReview &&
        !item.hasSharedWorkflow &&
        item.canHrReview &&
        actorId.isNotEmpty &&
        item.employeeId.isNotEmpty &&
        !isOwnRequest;
    final slipDate = item.slipDateValue;
    final returnBlockedByPastDate =
        canReview &&
        slipDate != null &&
        _officialHrmsDate != null &&
        slipDate.isBefore(_officialHrmsDate!);
    final canReturnForCorrection =
        canReview &&
        slipDate != null &&
        _officialHrmsDate != null &&
        !returnBlockedByPastDate;
    final returnDateUnavailable =
        canReview && (slipDate == null || _officialHrmsDate == null);
    final normalizedStatus = item.status.toLowerCase();
    final isPending =
        normalizedStatus == 'pending' ||
        normalizedStatus.startsWith('pending_');
    final canShowHistory = !isPending;
    final canPrint = normalizedStatus == 'approved';
    final isApproved = normalizedStatus == 'approved';
    final revokeDisabledReason = isApproved ? (_paperRevocationAccessReason(item) ?? item.revokeDisabledReason) : null;
    final showFooter = canShowHistory || canReview || canPrint || isApproved;
    unawaited(
      openResponsiveRightSidePanel<void>(
        context: context,
        barrierLabel: 'Close locator request details',
        breakpoint: 0,
        minWidth: 620,
        initialWidthFraction: 0.45,
        builder: (dialogContext) => Material(
          color: AppTheme.dashPanelOf(dialogContext),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (isOwnRequest && item.canHrReview)
                const Padding(
                  padding: EdgeInsets.all(16),
                  child: Text(
                    'Another assigned reviewer must review your request.',
                  ),
                ),
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 18, 10, 16),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: AppTheme.primaryNavy.withValues(alpha: 0.10),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: const Icon(
                        Icons.location_on_outlined,
                        color: AppTheme.primaryNavy,
                        size: 24,
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Locator Request Details',
                            style: TextStyle(
                              color: _headingColor(dialogContext),
                              fontSize: 20,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            '${item.employeeName} • ${item.slipDate}',
                            style: TextStyle(
                              color: _mutedColor(dialogContext),
                              fontSize: 13,
                            ),
                          ),
                        ],
                      ),
                    ),
                    _statusPill(item),
                    const SizedBox(width: 6),
                    IconButton(
                      tooltip: 'Close',
                      onPressed: () => Navigator.of(dialogContext).pop(),
                      icon: Icon(
                        Icons.close_rounded,
                        color: _mutedColor(dialogContext),
                      ),
                    ),
                  ],
                ),
              ),
              Divider(height: 1, color: AppTheme.dashHairlineOf(dialogContext)),
              Flexible(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      _locatorDetailsSection(
                        dialogContext,
                        title: 'Request information',
                        icon: Icons.description_outlined,
                        child: _locatorDetailsGrid(dialogContext, [
                          MapEntry('Department', item.departmentName),
                          MapEntry('Date', item.slipDate),
                          MapEntry('Type', item.requestType.label),
                          MapEntry(item.requestType.locationLabel, item.office),
                        ]),
                      ),
                      if (returnBlockedByPastDate) ...[
                        const SizedBox(height: 16),
                        _locatorDetailsSection(
                          dialogContext,
                          title: 'Correction unavailable',
                          icon: Icons.event_busy_rounded,
                          child: Text(
                            'This past-dated request cannot be returned to the employee. Approve or reject it, or use Record Correction for an audited historical correction.',
                            style: TextStyle(
                              color: _mutedColor(dialogContext),
                              fontSize: 13,
                              height: 1.4,
                            ),
                          ),
                        ),
                      ],
                      if (returnDateUnavailable) ...[
                        const SizedBox(height: 16),
                        _locatorDetailsSection(
                          dialogContext,
                          title: 'Return temporarily unavailable',
                          icon: Icons.sync_problem_rounded,
                          child: Text(
                            'The official HRMS date could not be verified. Reload this page before returning the request.',
                            style: TextStyle(
                              color: _mutedColor(dialogContext),
                              fontSize: 13,
                              height: 1.4,
                            ),
                          ),
                        ),
                      ],
                      const SizedBox(height: 16),
                      _locatorDetailsSection(
                        dialogContext,
                        title: 'Covered DTR segments',
                        icon: Icons.schedule_outlined,
                        child: Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: item.segmentText
                              .split(',')
                              .map((segment) => segment.trim())
                              .where((segment) => segment.isNotEmpty)
                              .map(
                                (segment) => Chip(
                                  label: Text(segment),
                                  visualDensity: VisualDensity.compact,
                                  side: BorderSide(
                                    color: AppTheme.dashHairlineOf(
                                      dialogContext,
                                    ),
                                  ),
                                  backgroundColor: AppTheme.dashMutedSurfaceOf(
                                    dialogContext,
                                  ),
                                ),
                              )
                              .toList(),
                        ),
                      ),
                      const SizedBox(height: 16),
                      _locatorDetailsSection(
                        dialogContext,
                        title: 'Reason / Purpose',
                        icon: Icons.notes_rounded,
                        child: Text(
                          item.reason.trim().isEmpty ? '—' : item.reason.trim(),
                          style: TextStyle(
                            color: _headingColor(dialogContext),
                            fontSize: 14,
                            height: 1.5,
                          ),
                        ),
                      ),
                      const SizedBox(height: 16),
                      LocatorCustomFieldDetails(
                        fields: item.requestType.employeeDetailSchema,
                        values: item.additionalDetails,
                      ),
                      _locatorDetailsSection(
                        dialogContext,
                        title: 'Review information',
                        icon: Icons.fact_check_outlined,
                        child: Column(
                          children: [
                            _locatorDetailsGrid(dialogContext, [
                              MapEntry(
                                'Department Head',
                                item.deptHeadReviewerName ?? '—',
                              ),
                              MapEntry(
                                item.finalReviewRoute == 'mayor_direct'
                                    ? 'Mayor Reviewer'
                                    : 'HR Reviewer',
                                item.hrReviewerName ?? '—',
                              ),
                            ]),
                            if ((item.deptHeadRemarks ?? '').trim().isNotEmpty)
                              Padding(
                                padding: const EdgeInsets.only(top: 12),
                                child: _locatorDetailField(
                                  dialogContext,
                                  'Department Head Remarks',
                                  item.deptHeadRemarks!,
                                ),
                              ),
                            if ((item.hrRemarks ?? '').trim().isNotEmpty)
                              Padding(
                                padding: const EdgeInsets.only(top: 12),
                                child: _locatorDetailField(
                                  dialogContext,
                                  item.finalReviewRoute == 'mayor_direct'
                                      ? 'Mayor Remarks'
                                      : 'HR Remarks',
                                  item.hrRemarks!,
                                ),
                              ),
                            if (item.revokedAt != null) ...[
                              Padding(
                                padding: const EdgeInsets.only(top: 12),
                                child: _locatorDetailsGrid(dialogContext, [
                                  MapEntry(
                                    'Revoked By',
                                    item.revokedByName ?? 'HR/Admin',
                                  ),
                                  MapEntry(
                                    'Revoked At',
                                    _formatDateTime(item.revokedAt!),
                                  ),
                                ]),
                              ),
                              if ((item.revocationReason ?? '')
                                  .trim()
                                  .isNotEmpty)
                                Padding(
                                  padding: const EdgeInsets.only(top: 12),
                                  child: _locatorDetailField(
                                    dialogContext,
                                    'Revocation Reason',
                                    item.revocationReason!,
                                  ),
                                ),
                              if (item.monthEndReconciliationRequired)
                                Padding(
                                  padding: const EdgeInsets.only(top: 12),
                                  child: _locatorDetailField(
                                    dialogContext,
                                    'Month-End Reconciliation',
                                    'Required for ${item.serviceMonthLabel}',
                                  ),
                                ),
                            ],
                            if (item.paperApprovalRecord != null)
                              LocatorPaperRecordNotice(record:item.paperApprovalRecord!,reconciliationRequired:item.monthEndReconciliationRequired),
                            if (item.isRetroactiveCorrection)
                              Padding(
                                padding: const EdgeInsets.only(top: 12),
                                child: _locatorDetailField(
                                  dialogContext,
                                  'HR Correction Reason',
                                  item.retroactiveCorrectionReason ??
                                      'Documented correction',
                                ),
                              ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 16),
                      _locatorDetailsSection(
                        dialogContext,
                        title: 'Supporting document',
                        icon: Icons.attach_file_rounded,
                        child: Row(
                          children: [
                            Icon(
                              item.attachmentName == null
                                  ? Icons.insert_drive_file_outlined
                                  : Icons.description_outlined,
                              color: _mutedColor(dialogContext),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Text(
                                item.attachmentName ??
                                    'No attachment submitted',
                                style: TextStyle(
                                  color: _headingColor(dialogContext),
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ),
                            if ((item.attachmentName ?? '').trim().isNotEmpty)
                              TextButton.icon(
                                onPressed: () => _openAttachment(item),
                                icon: const Icon(
                                  Icons.visibility_rounded,
                                  size: 18,
                                ),
                                label: const Text('Open'),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              if (showFooter) ...[
                Divider(
                  height: 1,
                  color: AppTheme.dashHairlineOf(dialogContext),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
                  child: SizedBox(
                    width: double.infinity,
                    child: Wrap(
                      alignment: WrapAlignment.end,
                      spacing: 10,
                      runSpacing: 10,
                      children: [
                        if (canShowHistory)
                          OutlinedButton.icon(
                            onPressed: () {
                              Navigator.of(dialogContext).pop();
                              _showHistoryDialog(item);
                            },
                            style: _dialogSecondaryButtonStyle(dialogContext),
                            icon: const Icon(Icons.history_rounded, size: 18),
                            label: const Text('History'),
                          ),
                        if (canReturnForCorrection)
                          OutlinedButton.icon(
                            onPressed: () {
                              Navigator.of(dialogContext).pop();
                              _returnForCorrection(item);
                            },
                            style: _dialogSecondaryButtonStyle(dialogContext),
                            icon: const Icon(
                              Icons.assignment_return_rounded,
                              size: 18,
                            ),
                            label: const Text('Return'),
                          ),
                        if (canReview)
                          OutlinedButton.icon(
                            onPressed: () {
                              Navigator.of(dialogContext).pop();
                              _reject(item);
                            },
                            style: _dialogDangerButtonStyle(dialogContext),
                            icon: const Icon(Icons.close_rounded, size: 18),
                            label: const Text('Reject'),
                          ),
                        if (canReview)
                          FilledButton.icon(
                            onPressed: () {
                              Navigator.of(dialogContext).pop();
                              _approve(item);
                            },
                            style: _dialogPrimaryButtonStyle(),
                            icon: const Icon(Icons.check_rounded, size: 18),
                            label: const Text('Approve'),
                          ),
                        if (isApproved)
                          Tooltip(
                            message:
                                revokeDisabledReason ??
                                'Revoke this locator approval',
                            child: OutlinedButton.icon(
                              onPressed: revokeDisabledReason == null
                                  ? () {
                                      Navigator.of(dialogContext).pop();
                                      _revokeApproval(item);
                                    }
                                  : null,
                              style: _dialogDangerButtonStyle(dialogContext),
                              icon: const Icon(Icons.undo_rounded, size: 18),
                              label: const Text('Revoke Approval'),
                            ),
                          ),
                        if (canPrint)
                          OutlinedButton.icon(
                            onPressed: () async {
                              try {
                                final bytes =
                                    await LocatorSlipPrint.loadPreview(
                                      dialogContext,
                                      () async => LocatorSlipPrint.buildPdf(
                                        signatories:
                                            await loadLocatorFormSignatories(
                                              item.id,
                                            ),
                                        id: item.id,
                                        employeeName: item.employeeName,
                                        dateText: item.slipDateLabel,
                                        requestTypeLabel:
                                            item.requestType.label,
                                        locationLabel:
                                            item.requestType.locationLabel,
                                        office: item.office,
                                        remarks: item.reason,
                                        amIn: item.amIn,
                                        amOut: item.amOut,
                                        pmIn: item.pmIn,
                                        pmOut: item.pmOut,
                                      ),
                                    );
                                if (bytes == null || !dialogContext.mounted) {
                                  return;
                                }
                                await showFormPdfPreview(
                                  context: dialogContext,
                                  bytes: bytes,
                                  title: 'Locator Form Preview',
                                  filename: 'Locator_Slip_${item.id}.pdf',
                                );
                              } catch (e) {
                                if (!dialogContext.mounted) return;
                                await LocatorSlipPrint.showFailure(
                                  dialogContext,
                                  'Preview',
                                );
                              }
                            },
                            icon: const Icon(
                              Icons.visibility_outlined,
                              size: 18,
                            ),
                            label: const Text('Preview Form'),
                          ),
                        if (canPrint)
                          FilledButton.icon(
                            onPressed: () => LocatorSlipPrint.printForm(
                              context: dialogContext,
                              id: item.id,
                              employeeName: item.employeeName,
                              dateText: item.slipDateLabel,
                              requestTypeLabel: item.requestType.label,
                              locationLabel: item.requestType.locationLabel,
                              office: item.office,
                              remarks: item.reason,
                              amIn: item.amIn,
                              amOut: item.amOut,
                              pmIn: item.pmIn,
                              pmOut: item.pmOut,
                            ),
                            style: _dialogPrimaryButtonStyle(),
                            icon: const Icon(Icons.print_rounded, size: 18),
                            label: const Text('Print Form'),
                          ),
                      ],
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _showHistoryDialog(_LocatorAdminRecord item) async {
    var history = _historySteps(item);
    try {
      final response = await ApiClient.instance.get<List<dynamic>>(
        '/api/locator-slips/${item.id}/history',
      );
      final events = (response.data ?? const <dynamic>[])
          .whereType<Map>()
          .map(
            (json) =>
                LocatorWorkflowEvent.fromJson(Map<String, dynamic>.from(json)),
          )
          .toList();
      if (events.isNotEmpty) {
        history = events
            .map<_LocatorHistoryStep>(
              (event) => (
                title: event.title,
                actor: event.actorName,
                date: event.createdAt,
                remarks: event.remarks,
                completed: true,
              ),
            )
            .toList();
        if (item.status == 'pending_department_head') {
          history.add((
            title: item.statusLabel,
            actor: item.deptHeadReviewerName,
            date: null,
            remarks: null,
            completed: false,
          ));
        } else if (item.status == 'pending_hr' ||
            item.status == 'pending' ||
            item.status == 'pending_mayor') {
          history.add((
            title: item.statusLabel,
            actor: item.hrReviewerName,
            date: null,
            remarks: null,
            completed: false,
          ));
        }
      }
    } catch (_) {
      // Keep the legacy timeline available while older databases are migrated.
    }
    if (!mounted) return;
    final accent = AppTheme.primaryNavy;
    showDialog<void>(
      context: context,
      builder: (dialogContext) => Dialog(
        backgroundColor: AppTheme.dashPanelOf(dialogContext),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 16, 8, 12),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Request History',
                        style: TextStyle(
                          color: _headingColor(dialogContext),
                          fontSize: 18,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    IconButton(
                      tooltip: 'Close',
                      onPressed: () => Navigator.of(dialogContext).pop(),
                      icon: Icon(
                        Icons.close_rounded,
                        color: _mutedColor(dialogContext),
                      ),
                    ),
                  ],
                ),
              ),
              Divider(height: 1, color: AppTheme.dashHairlineOf(dialogContext)),
              Flexible(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(20, 18, 20, 14),
                  child: Column(
                    children: List.generate(history.length, (index) {
                      final step = history[index];
                      final isFirst = index == 0;
                      final isLast = index == history.length - 1;
                      final actor = step.actor?.trim();
                      String subtitle = step.date == null
                          ? 'Awaiting action'
                          : _formatDateTime(step.date!);
                      if (actor != null && actor.isNotEmpty) {
                        subtitle = '$subtitle by $actor';
                      }
                      return Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          SizedBox(
                            width: 36,
                            height: isLast ? 58 : 96,
                            child: Stack(
                              children: [
                                Positioned(
                                  left: 17,
                                  top: isFirst ? 14 : 0,
                                  bottom: isLast ? 48 : 0,
                                  child: Container(width: 3, color: accent),
                                ),
                                Positioned(
                                  left: 5,
                                  top: 0,
                                  child: Container(
                                    width: 26,
                                    height: 26,
                                    decoration: BoxDecoration(
                                      color: step.completed
                                          ? accent
                                          : Colors.grey.shade500,
                                      shape: BoxShape.circle,
                                    ),
                                    child: Icon(
                                      step.completed
                                          ? Icons.check_rounded
                                          : Icons.hourglass_top_rounded,
                                      size: 17,
                                      color: Colors.white,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Padding(
                              padding: const EdgeInsets.only(bottom: 16),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    step.title,
                                    style: TextStyle(
                                      color: _headingColor(dialogContext),
                                      fontSize: 15,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                  const SizedBox(height: 3),
                                  Text(
                                    subtitle,
                                    style: TextStyle(
                                      color: _mutedColor(dialogContext),
                                      fontSize: 13,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                  if ((step.remarks ?? '').trim().isNotEmpty)
                                    Padding(
                                      padding: const EdgeInsets.only(top: 5),
                                      child: Text(
                                        step.remarks!.trim(),
                                        style: TextStyle(
                                          color: _mutedColor(dialogContext),
                                          fontSize: 13,
                                          height: 1.35,
                                        ),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                          ),
                        ],
                      );
                    }),
                  ),
                ),
              ),
              Divider(height: 1, color: AppTheme.dashHairlineOf(dialogContext)),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 12, 20, 16),
                child: Align(
                  alignment: Alignment.centerRight,
                  child: FilledButton(
                    onPressed: () => Navigator.of(dialogContext).pop(),
                    child: const Text('Close'),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  ButtonStyle _dialogSecondaryButtonStyle(BuildContext context) {
    return OutlinedButton.styleFrom(
      minimumSize: const Size(116, 44),
      padding: const EdgeInsets.symmetric(horizontal: 18),
      foregroundColor: AppTheme.dashTextPrimaryOf(context),
      side: BorderSide(color: AppTheme.dashHairlineOf(context)),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    );
  }

  ButtonStyle _dialogDangerButtonStyle(BuildContext context) {
    return OutlinedButton.styleFrom(
      minimumSize: const Size(116, 44),
      padding: const EdgeInsets.symmetric(horizontal: 18),
      foregroundColor: Colors.red.shade700,
      side: BorderSide(color: Colors.red.shade300),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    );
  }

  ButtonStyle _dialogPrimaryButtonStyle() {
    return FilledButton.styleFrom(
      minimumSize: const Size(116, 44),
      padding: const EdgeInsets.symmetric(horizontal: 20),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    );
  }

  Widget _locatorDetailsSection(
    BuildContext context, {
    required String title,
    required IconData icon,
    required Widget child,
  }) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.dashPanelOf(context),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppTheme.dashHairlineOf(context)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(icon, size: 18, color: AppTheme.primaryNavy),
              const SizedBox(width: 8),
              Text(
                title,
                style: TextStyle(
                  color: _headingColor(context),
                  fontSize: 14,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          child,
        ],
      ),
    );
  }

  Widget _locatorDetailsGrid(
    BuildContext context,
    List<MapEntry<String, String>> entries,
  ) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 520 ? 2 : 1;
        final width = columns == 2
            ? (constraints.maxWidth - 12) / 2
            : constraints.maxWidth;
        return Wrap(
          spacing: 12,
          runSpacing: 12,
          children: entries
              .map(
                (entry) => SizedBox(
                  width: width,
                  child: _locatorDetailField(context, entry.key, entry.value),
                ),
              )
              .toList(),
        );
      },
    );
  }

  Widget _locatorDetailField(BuildContext context, String label, String value) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppTheme.dashMutedSurfaceOf(context),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: TextStyle(
              color: _mutedColor(context),
              fontSize: 11,
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 5),
          Text(
            value.trim().isEmpty ? '—' : value.trim(),
            style: TextStyle(
              color: _headingColor(context),
              fontSize: 13,
              height: 1.35,
            ),
          ),
        ],
      ),
    );
  }

  List<_LocatorHistoryStep> _historySteps(_LocatorAdminRecord item) {
    return [
      (
        title: 'Submitted',
        actor: item.employeeName,
        date: item.createdAt ?? item.slipDateValue,
        remarks: null,
        completed: true,
      ),
      if (item.status == 'pending_department_head')
        (
          title: item.statusLabel,
          actor: item.deptHeadReviewerName,
          date: null,
          remarks: null,
          completed: false,
        ),
      if (item.finalReviewRoute != 'mayor_direct' &&
          (item.deptHeadReviewedAt != null ||
              item.status == 'pending_hr' ||
              item.status == 'pending' ||
              item.status == 'approved' ||
              item.status == 'revoked' ||
              item.status == 'rejected_by_hr' ||
              item.status == 'returned_for_correction' ||
              item.status == 'rejected_by_department_head'))
        (
          title: item.status == 'rejected_by_department_head'
              ? 'Rejected by Department Head'
              : item.status == 'returned_for_correction' &&
                    item.hrReviewedAt == null
              ? 'Returned by Department Head'
              : 'Reviewed by Department Head',
          actor: item.deptHeadReviewerName,
          date: item.deptHeadReviewedAt,
          remarks: item.deptHeadRemarks,
          completed: true,
        ),
      if (item.canHrReview)
        (
          title: item.statusLabel,
          actor: item.hrReviewerName,
          date: null,
          remarks: null,
          completed: false,
        ),
      if (item.status == 'approved' || item.status == 'revoked')
        (
          title: locatorApprovedStatusLabel(
            item.finalReviewRoute,
            workflowSnapshot: item.workflowSnapshot,
          ),
          actor: item.finalReviewRoute == 'mayor'
              ? item.deptHeadReviewerName
              : item.hrReviewerName,
          date: item.finalReviewRoute == 'mayor'
              ? item.deptHeadReviewedAt
              : item.hrReviewedAt,
          remarks: item.hrRemarks,
          completed: true,
        ),
      if (item.status == 'revoked')
        (
          title: 'Approval Revoked',
          actor: item.revokedByName,
          date: item.revokedAt,
          remarks: item.revocationReason,
          completed: true,
        ),
      if (item.status == 'rejected_by_hr')
        (
          title: locatorFinalRejectionLabel(item.finalReviewRoute),
          actor: item.hrReviewerName,
          date: item.hrReviewedAt,
          remarks: item.hrRemarks,
          completed: true,
        ),
      if (item.status == 'returned_for_correction' && item.hrReviewedAt != null)
        (
          title: 'Returned for Correction',
          actor: item.hrReviewerName,
          date: item.hrReviewedAt,
          remarks: item.hrRemarks,
          completed: true,
        ),
      if (item.status == 'cancelled')
        (
          title: 'Cancelled',
          actor: null,
          date: item.updatedAt,
          remarks: null,
          completed: true,
        ),
    ];
  }

  void _showLocatorSnack(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).clearSnackBars();
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        behavior: SnackBarBehavior.floating,
        margin: const EdgeInsets.fromLTRB(12, 0, 12, 12),
      ),
    );
  }

  Future<void> _openAttachment(_LocatorAdminRecord item) async {
    final filename = item.attachmentName?.trim();
    if (filename == null || filename.isEmpty) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      messenger.clearSnackBars();
      messenger.showSnackBar(
        const SnackBar(content: Text('Opening attachment...')),
      );
      final response = await ApiClient.instance.dio.get<List<int>>(
        '/api/locator-slips/${item.id}/attachment',
        options: Options(responseType: ResponseType.bytes),
      );
      final bytes = response.data;
      if (!mounted) return;
      if (bytes == null || bytes.isEmpty) {
        messenger.showSnackBar(
          const SnackBar(content: Text('Attachment could not be loaded.')),
        );
        return;
      }
      messenger.clearSnackBars();
      await locator_attachment.openLocatorAttachmentBytes(bytes, filename);
    } catch (_) {
      if (!mounted) return;
      messenger.clearSnackBars();
      messenger.showSnackBar(
        const SnackBar(content: Text('Could not open the attachment.')),
      );
    }
  }

  Widget _statusPill(_LocatorAdminRecord item) {
    final lower = item.status.toLowerCase();
    final isApproved = lower == 'approved';
    final isRevoked = lower == 'revoked';
    final isRejected = lower.contains('rejected');
    final isPending = lower.contains('pending');
    final isReturned = lower == 'returned_for_correction';
    final bg = isApproved
        ? Colors.green.shade50
        : isRevoked
        ? Colors.deepOrange.shade50
        : isRejected
        ? Colors.red.shade50
        : isPending
        ? Colors.blue.shade50
        : isReturned
        ? Colors.orange.shade50
        : Colors.grey.shade100;
    final bd = isApproved
        ? Colors.green.shade300
        : isRevoked
        ? Colors.deepOrange.shade300
        : isRejected
        ? Colors.red.shade300
        : isPending
        ? Colors.blue.shade300
        : isReturned
        ? Colors.orange.shade300
        : Colors.grey.shade300;
    final fg = isApproved
        ? Colors.green.shade900
        : isRevoked
        ? Colors.deepOrange.shade900
        : isRejected
        ? Colors.red.shade900
        : isPending
        ? Colors.blue.shade900
        : isReturned
        ? Colors.orange.shade900
        : Colors.grey.shade900;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: bd),
      ),
      child: Text(
        item.statusLabel,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: fg, fontSize: 11, fontWeight: FontWeight.w700),
      ),
    );
  }

  Future<void> _loadLocatorTypes({bool forceRefresh = false}) async {
    try {
      final items = await LocatorSlipDataCache.instance.listTypes(
        includeInactive: true,
        forceRefresh: forceRefresh,
      );
      if (!mounted) return;
      final selectedType = _requestTypeFilter;
      final clearMissingFilter =
          selectedType != null && !items.contains(selectedType);
      setState(() {
        _locatorTypes = items;
        if (clearMissingFilter) {
          _requestTypeFilter = null;
          _selectedItemId = null;
          _page = 0;
        }
      });
      if (clearMissingFilter) unawaited(_load(forceRefresh: true));
    } catch (_) {
      // Keep the last persisted catalog rather than inventing local types.
    }
  }

  Future<void> _openTypeManagement() async {
    await openResponsiveRightSidePanel<void>(
      context: context,
      barrierLabel: 'Close locator type management',
      breakpoint: 0,
      minWidth: 820,
      initialWidthFraction: 0.72,
      builder: (_) => const LocatorTypeManagementScreen(),
    );
    if (!mounted) return;
    LocatorSlipDataCache.instance.invalidateAll();
    await _loadLocatorTypes(forceRefresh: true);
    await _load(forceRefresh: true);
  }

  Future<void> _load({bool forceRefresh = false}) async {
    final loadVersion = ++_loadVersion;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      await _loadFinalReviewerAccess();
      if (!mounted || loadVersion != _loadVersion) return;
      final assigned = await loadAssignedWorkflowRequests(
        'locator',
        forceRefresh: forceRefresh,
      );
      if (!mounted || loadVersion != _loadVersion) return;
      setState(() => _assignedRequests = assigned);
      if (!_canFinalReview) {
        setState(() {
          _items = _matchingAssignedRecords(assigned);
          _queueLoaded = true;
          _totalItems = _items.length;
          _serverPageCount = 1;
        });
        return;
      }
      final user = context.read<AuthProvider>().user;
      final userId = (user?.id ?? '').trim();
      final role = (user?.role ?? '').trim().toLowerCase();
      if (userId.isEmpty || role.isEmpty) {
        throw StateError('No authenticated admin or HR user is available.');
      }
      final statusParam = switch (_queue) {
        _LocatorAdminQueue.all => null,
        _LocatorAdminQueue.pendingDeptHead => 'pending_department_head',
        _LocatorAdminQueue.pendingHrAdmin => 'pending_hr',
        _LocatorAdminQueue.pendingMayor => 'pending_mayor',
        _LocatorAdminQueue.returned => 'returned_for_correction',
        _LocatorAdminQueue.approved => 'approved',
        _LocatorAdminQueue.revoked => 'revoked',
        _LocatorAdminQueue.rejected => 'rejected',
        _LocatorAdminQueue.cancelled => 'cancelled',
      };
      final query = <String, String>{
        'page': '${_page + 1}',
        'page_size': '$_rowsPerPage',
      };
      if (statusParam != null) query['status'] = statusParam;
      if (_requestTypeFilter != null) {
        query['request_type'] = _requestTypeFilter!.code;
      }
      if (_departmentFilter != null) {
        query['department_id'] = _departmentFilter!;
      }
      if (_employeeFilter != null) {
        query['employee_id'] = _employeeFilter!;
      }
      if (_fromDate != null) query['from'] = _queryDate(_fromDate!);
      if (_toDate != null) query['to'] = _queryDate(_toDate!);

      final result = await LocatorSlipDataCache.instance.listAdminRequests(
        userId: userId,
        role: role,
        query: query,
        forceRefresh: forceRefresh,
      );
      if (!mounted || loadVersion != _loadVersion) return;
      final items = result.items
          .map((item) => _LocatorAdminRecord.fromJson(item))
          .toList();
      final assignedItems = _matchingAssignedRecords(assigned);
      final actionableIds = assignedItems
          .where((item) => assigned[item.id]?['can_review'] != false)
          .map((item) => item.id)
          .toSet();
      final mergedItems = <String, _LocatorAdminRecord>{
        for (final item in items) item.id: item,
        for (final item in assignedItems) item.id: item,
      };
      setState(() {
        _queueLoaded = true;
        _items = [
          for (final item in assignedItems)
            if (actionableIds.contains(item.id)) item,
          for (final item in mergedItems.values)
            if (!actionableIds.contains(item.id)) item,
        ];
        _page = result.page - 1;
        _totalItems =
            result.total +
            assignedItems
                .where(
                  (assignedItem) =>
                      !items.any((item) => item.id == assignedItem.id),
                )
                .length;
        _serverPageCount = result.pageCount;
        _departmentOptions = result.departments;
        _employeeOptions = result.employees;
        if (_selectedItemId != null &&
            !_items.any((item) => item.id == _selectedItemId)) {
          _selectedItemId = null;
        }
      });
    } catch (e) {
      if (!mounted || loadVersion != _loadVersion) return;
      setState(() => _error = 'Failed to load locator requests. ${userFacingApiError(e)}');
    } finally {
      if (mounted && loadVersion == _loadVersion) {
        setState(() => _loading = false);
      }
    }
  }

  List<_LocatorAdminRecord> _matchingAssignedRecords(
    Map<String, Map<String, dynamic>> assigned,
  ) => assigned.values
      .map(
        (entry) => _LocatorAdminRecord.fromJson(
          Map<String, dynamic>.from(entry['request_data'] as Map),
        ),
      )
      .where(
        (item) =>
            (_queue == _LocatorAdminQueue.all ||
                (_queue == _LocatorAdminQueue.pendingHrAdmin &&
                    item.status == 'pending_hr') ||
                (_queue == _LocatorAdminQueue.pendingMayor &&
                    item.status == 'pending_mayor') ||
                (_queue == _LocatorAdminQueue.returned &&
                    item.status == 'returned_for_correction') ||
                (_queue == _LocatorAdminQueue.approved &&
                    item.status == 'approved') ||
                (_queue == _LocatorAdminQueue.revoked &&
                    item.status == 'revoked') ||
                (_queue == _LocatorAdminQueue.rejected &&
                    item.status.startsWith('rejected')) ||
                (_queue == _LocatorAdminQueue.cancelled &&
                    item.status == 'cancelled')) &&
            (_requestTypeFilter == null ||
                item.requestType.code == _requestTypeFilter!.code) &&
            (_employeeFilter == null || item.employeeId == _employeeFilter) &&
            (_departmentFilter == null ||
                assigned[item.id]?['request_data']?['department_id'] ==
                    _departmentFilter) &&
            (_fromDate == null ||
                (item.slipDateValue != null &&
                    !item.slipDateValue!.isBefore(_fromDate!))) &&
            (_toDate == null ||
                (item.slipDateValue != null &&
                    !item.slipDateValue!.isAfter(_toDate!))),
      )
      .toList();

  Future<void> _approve(_LocatorAdminRecord item) async {
    try {
      final signature = await promptLocatorSignature(
        context,
        requestId: item.id,
        slot: 'hr_approver',
      );
      if (signature == null || !mounted) return;
      final response = await ApiClient.instance.patch<Map<String, dynamic>>(
        '/api/locator-slips/${item.id}/approve',
        data: signature.isEmpty ? const {} : {'signature': signature},
      );
      LocatorSlipDataCache.instance.invalidateRequests();
      await _load(forceRefresh: true);
      if (!mounted) return;
      _showLocatorSnack(
        response.data?['status'] == 'approved'
            ? 'Request approved.'
            : 'Review completed. Awaiting the next workflow approver.',
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = 'Approve failed. ${userFacingApiError(e)}');
    }
  }

  Future<void> _revokeApproval(_LocatorAdminRecord item) async {
    final disabledReason = _paperRevocationAccessReason(item) ?? item.revokeDisabledReason;
    if (disabledReason != null) {
      _showLocatorSnack(disabledReason);
      return;
    }
    final reason = await _promptLocatorRevocationReason(item);
    if (reason == null || !mounted) return;
    try {
      final response = await ApiClient.instance.patch<Map<String, dynamic>>(
        '/api/locator-slips/${item.id}/revoke',
        data: {'revocation_reason': reason},
      );
      final reconciliationRequired =
          response.data?['month_end_reconciliation_required'] == true;
      LocatorSlipDataCache.instance.invalidateRequests();
      await _load(forceRefresh: true);
      if (!mounted) return;
      _showLocatorSnack(
        reconciliationRequired
            ? 'Approval revoked and DTR coverage removed. Re-run month-end processing for ${item.serviceMonthLabel}.'
            : 'Approval revoked and DTR coverage removed.',
      );
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = 'Revoke failed. ${userFacingApiError(error)}');
    }
  }

  String? _paperRevocationAccessReason(_LocatorAdminRecord item) {
    if (item.paperApprovalRecord == null) return null;
    final user = context.read<AuthProvider>().user;
    if (!['admin', 'hr'].contains(user?.role)) return 'Only authorized HR staff can revoke a paper record.';
    if (user?.id == item.employeeId) return 'You cannot revoke your own paper record.';
    return null;
  }

  Future<String?> _promptLocatorRevocationReason(
    _LocatorAdminRecord item,
  ) async {
    var reason = '';
    final formKey = GlobalKey<FormState>();
    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Revoke Locator Approval'),
        content: SizedBox(
          width: 480,
          child: Form(
            key: formKey,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  '${item.paperApprovalRecord != null ? 'This reverses the system record. The original signed paper and audit history will be preserved. ' : ''}This removes locator coverage from ${item.employeeName}\'s DTR for ${item.slipDateLabel}. Physical punches will remain unchanged.',
                ),
                const SizedBox(height: 16),
                TextFormField(
                  initialValue: reason,
                  onChanged: (value) => reason = value,
                  autofocus: true,
                  minLines: 3,
                  maxLines: 6,
                  maxLength: 1000,
                  decoration: const InputDecoration(
                    labelText: 'Revocation reason',
                    hintText: 'Explain why the approval is being revoked.',
                    alignLabelWithHint: true,
                  ),
                  validator: (value) {
                    final length = (value ?? '').trim().length;
                    if (length < 10) return 'Enter at least 10 characters.';
                    return null;
                  },
                ),
              ],
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton.icon(
            onPressed: () {
              if (!formKey.currentState!.validate()) return;
              Navigator.of(dialogContext).pop(reason.trim());
            },
            icon: const Icon(Icons.undo_rounded, size: 18),
            label: const Text('Revoke Approval'),
          ),
        ],
      ),
    );
    return result;
  }

  Future<void> _fileForEmployees({bool paper = false}) async {
    final types = _locatorTypes
        .where((t) => t.isActive && (paper || t.adminCanFile))
        .toList();
    if (types.isEmpty) {
      _showLocatorSnack(
        'No locator types allow HR/admin filing. Configure a type first.',
      );
      return;
    }
    final created = await openResponsiveRightSidePanel<bool>(
      context: context,
      barrierLabel: 'Close locator filing form',
      breakpoint: 0,
      minWidth: 620,
      initialWidthFraction: 0.45,
      builder: (_) => AdminLocatorFilingDialog(requestTypes: types, approvedPaper: paper),
    );
    if (created == true && mounted) {
      LocatorSlipDataCache.instance.invalidateRequests();
      if (paper) {
        _showLocatorSnack('Approved paper locator recorded successfully.');
      }
      await _load(forceRefresh: true);
    }
  }

  Future<void> _recordLocatorCorrection() async {
    final draft =
        await openResponsiveRightSidePanel<AdminLocatorCorrectionDraft>(
          context: context,
          barrierLabel: 'Close locator correction form',
          breakpoint: 0,
          minWidth: 620,
          initialWidthFraction: 0.45,
          builder: (_) =>
              AdminLocatorCorrectionDialog(requestTypes: _locatorTypes),
        );
    if (draft == null || !mounted) return;
    String date(DateTime value) =>
        '${value.year.toString().padLeft(4, '0')}-${value.month.toString().padLeft(2, '0')}-${value.day.toString().padLeft(2, '0')}';
    final data = <String, dynamic>{
      'employee_id': draft.employeeId,
      'slip_date': date(draft.date),
      'request_type': draft.requestType.code,
      'office': draft.office,
      'reason': draft.reason,
      'additional_details': jsonEncode(draft.additionalDetails),
      'retroactive_correction_reason': draft.correctionReason,
      'am_in': draft.amIn.toString(),
      'am_out': draft.amOut.toString(),
      'pm_in': draft.pmIn.toString(),
      'pm_out': draft.pmOut.toString(),
    };
    if (draft.attachmentBytes != null &&
        (draft.attachmentName ?? '').isNotEmpty) {
      data['file'] = MultipartFile.fromBytes(
        draft.attachmentBytes!,
        filename: draft.attachmentName,
      );
    }
    try {
      await ApiClient.instance.dio.post<Map<String, dynamic>>(
        '/api/locator-slips/admin/corrections',
        data: FormData.fromMap(data),
      );
      LocatorSlipDataCache.instance.invalidateRequests();
      await _load(forceRefresh: true);
      if (!mounted) return;
      _showLocatorSnack('Locator correction recorded and approved.');
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = 'Correction failed. ${userFacingApiError(error)}');
    }
  }

  Future<String?> _promptCorrectionRemarks() async {
    final controller = TextEditingController();
    final remarks = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Return for correction'),
        content: TextField(
          controller: controller,
          autofocus: true,
          minLines: 3,
          maxLines: 5,
          maxLength: 500,
          decoration: const InputDecoration(
            labelText: 'Correction remarks',
            hintText: 'State what the employee needs to correct.',
            alignLabelWithHint: true,
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton.icon(
            onPressed: () {
              final value = controller.text.trim();
              if (value.isEmpty) return;
              Navigator.of(dialogContext).pop(value);
            },
            icon: const Icon(Icons.assignment_return_rounded, size: 18),
            label: const Text('Return'),
          ),
        ],
      ),
    );
    controller.dispose();
    return remarks;
  }

  Future<void> _returnForCorrection(_LocatorAdminRecord item) async {
    final slipDate = item.slipDateValue;
    if (slipDate == null || _officialHrmsDate == null) {
      _showLocatorSnack(
        'The official HRMS date is unavailable. Reload the page and try again.',
      );
      return;
    }
    if (slipDate.isBefore(_officialHrmsDate!)) {
      _showLocatorSnack(
        'Past-dated requests cannot be returned. Use Record Correction for an audited historical correction.',
      );
      return;
    }
    final remarks = await _promptCorrectionRemarks();
    if (remarks == null || !mounted) return;
    try {
      await ApiClient.instance.patch<Map<String, dynamic>>(
        '/api/locator-slips/${item.id}/return-for-correction',
        data: {'reviewer_remarks': remarks},
      );
      LocatorSlipDataCache.instance.invalidateRequests();
      await _load(forceRefresh: true);
      if (!mounted) return;
      _showLocatorSnack('Request returned to the employee for correction.');
    } catch (e) {
      if (!mounted) return;
      setState(
        () => _error = _locatorAdminApiErrorMessage(
          e,
          fallback: 'Failed to return the request.',
        ),
      );
    }
  }

  Future<void> _loadOfficialDate() async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '/api/locator-slips/context',
      );
      final text = _trimOrNull(response.data?['official_date']);
      final parsed = text == null ? null : DateTime.tryParse(text);
      if (!mounted || parsed == null) return;
      setState(() {
        _officialHrmsDate = DateTime(parsed.year, parsed.month, parsed.day);
      });
    } catch (_) {
      // Returning requests stays disabled until the official date is known.
    }
  }

  Future<void> _reject(_LocatorAdminRecord item) async {
    final reason = await _promptRejectionReason();
    if (reason == null || !mounted) return;
    try {
      await ApiClient.instance.patch<Map<String, dynamic>>(
        '/api/locator-slips/${item.id}/reject',
        data: {'reviewer_remarks': reason},
      );
      LocatorSlipDataCache.instance.invalidateRequests();
      await _load(forceRefresh: true);
      if (!mounted) return;
      _showLocatorSnack('Request rejected.');
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = 'Reject failed. ${userFacingApiError(e)}');
    }
  }

  Future<String?> _promptRejectionReason() async {
    final controller = TextEditingController();
    String? validationMessage;
    final reason = await showDialog<String>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: const Text('Reject locator request'),
          content: TextField(
            controller: controller,
            autofocus: true,
            minLines: 3,
            maxLines: 5,
            maxLength: 1000,
            decoration: InputDecoration(
              labelText: 'Rejection reason',
              hintText: 'Explain why this request cannot be approved.',
              helperText: 'The employee will see this reason.',
              errorText: validationMessage,
              alignLabelWithHint: true,
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('Cancel'),
            ),
            FilledButton.icon(
              onPressed: () {
                final value = controller.text.trim();
                if (value.isEmpty) {
                  setDialogState(
                    () => validationMessage = 'Rejection reason is required.',
                  );
                  return;
                }
                Navigator.of(dialogContext).pop(value);
              },
              icon: const Icon(Icons.block_rounded, size: 18),
              label: const Text('Reject Request'),
            ),
          ],
        ),
      ),
    );
    controller.dispose();
    return reason;
  }
}

class _LocatorAdminRecord {
  const _LocatorAdminRecord({
    required this.id,
    required this.employeeId,
    required this.employeeName,
    required this.departmentName,
    required this.slipDate,
    this.requestType = LocatorRequestType.locator,
    required this.office,
    required this.reason,
    this.additionalDetails = const {},
    this.attachmentName,
    required this.status,
    this.finalReviewRoute = 'hr',
    this.workflowSnapshot,
    this.paperApprovalRecord,
    this.deptHeadReviewerName,
    this.deptHeadReviewedAt,
    this.deptHeadRemarks,
    this.hrReviewerName,
    this.hrReviewedAt,
    this.hrRemarks,
    this.isRetroactiveCorrection = false,
    this.retroactiveCorrectionReason,
    this.revokedByName,
    this.revokedAt,
    this.revocationReason,
    this.monthEndReconciliationRequired = false,
    this.monthEndReconciledAt,
    this.createdAt,
    this.updatedAt,
    required this.amIn,
    required this.amOut,
    required this.pmIn,
    required this.pmOut,
  });

  final String id;
  final String employeeId;
  final String employeeName;
  final String departmentName;
  final String slipDate;
  final LocatorRequestType requestType;
  final String office;
  final String reason;
  final Map<String, dynamic> additionalDetails;
  final String? attachmentName;
  final String status;
  final String finalReviewRoute;
  final Map<String, dynamic>? workflowSnapshot;
  final Map<String, dynamic>? paperApprovalRecord;
  bool get hasSharedWorkflow =>
      workflowSnapshot?['steps'] is List &&
      (workflowSnapshot!['steps'] as List).any((step) => step is Map);
  final String? deptHeadReviewerName;
  final DateTime? deptHeadReviewedAt;
  final String? deptHeadRemarks;
  final String? hrReviewerName;
  final DateTime? hrReviewedAt;
  final String? hrRemarks;
  final bool isRetroactiveCorrection;
  final String? retroactiveCorrectionReason;
  final String? revokedByName;
  final DateTime? revokedAt;
  final String? revocationReason;
  final bool monthEndReconciliationRequired;
  final DateTime? monthEndReconciledAt;
  final DateTime? createdAt;
  final DateTime? updatedAt;
  final bool amIn;
  final bool amOut;
  final bool pmIn;
  final bool pmOut;

  bool get canHrReview {
    final normalized = status.toLowerCase();
    return normalized == 'pending_hr' ||
        normalized == 'pending' ||
        normalized == 'pending_mayor';
  }

  String? get revokeDisabledReason {
    if (status.toLowerCase() != 'approved') {
      return 'Only approved locator requests can be revoked.';
    }
    final approvedAt = paperApprovalRecord != null
        ? DateTime.tryParse(paperApprovalRecord!['encoded_at']?.toString() ?? '') ?? createdAt
        : hrReviewedAt;
    if (approvedAt == null) {
      return 'The approval time is unavailable.';
    }
    final deadline = approvedAt.add(const Duration(days: 3));
    if (DateTime.now().isAfter(deadline)) {
      return 'The three-day revoke period expired on ${_formatDateTime(deadline)}.';
    }
    return null;
  }

  String get statusLabel {
    final named = locatorPendingStepLabel(workflowSnapshot);
    if (status.startsWith('pending') && named != null) return 'Pending $named';
    switch (status.toLowerCase()) {
      case 'pending_department_head':
        return 'Pending Department Review';
      case 'pending_mayor':
        return 'Pending Mayor';
      case 'pending_hr':
      case 'pending':
        return 'Pending review';
      case 'returned_for_correction':
        return 'Returned for Correction';
      case 'approved':
        return paperApprovalRecord != null
            ? 'Approved'
            : locatorApprovedStatusLabel(
                finalReviewRoute,
                workflowSnapshot: workflowSnapshot,
              );
      case 'revoked':
        return 'Revoked';
      case 'rejected_by_department_head':
        return 'Rejected';
      case 'rejected_by_hr':
        return locatorFinalRejectionLabel(finalReviewRoute);
      case 'cancelled':
        return 'Cancelled';
    }
    return status;
  }

  String get segmentText {
    final parts = <String>[];
    if (amIn) parts.add('AM IN');
    if (amOut) parts.add('AM OUT');
    if (pmIn) parts.add('PM IN');
    if (pmOut) parts.add('PM OUT');
    return parts.isEmpty ? '—' : parts.join(', ');
  }

  DateTime? get slipDateValue => DateTime.tryParse(slipDate);

  String get slipDateLabel {
    final parsed = slipDateValue;
    return parsed == null ? slipDate : _formatDate(parsed);
  }

  String get serviceMonthLabel {
    final parsed = slipDateValue;
    if (parsed == null) return slipDate;
    return '${parsed.year.toString().padLeft(4, '0')}-${parsed.month.toString().padLeft(2, '0')}';
  }

  factory _LocatorAdminRecord.fromJson(Map<String, dynamic> json) {
    return _LocatorAdminRecord(
      id: (json['id'] ?? '').toString(),
      employeeId: (json['employee_id'] ?? '').toString().trim(),
      employeeName: (json['employee_name'] ?? 'Employee').toString(),
      departmentName: (json['department_name'] ?? '').toString(),
      slipDate: (json['slip_date'] ?? '').toString(),
      requestType: LocatorRequestType.fromJson({
        'employee_detail_schema': json['employee_detail_schema_snapshot'],
        'code': json['request_type'],
        'label': json['request_type_label'],
        'short_label': json['request_type_short_label'],
        'location_label': json['request_type_location_label'],
        'location_hint': json['request_type_location_hint'],
        'dtr_slot_label': json['request_type_dtr_slot_label'],
        'dtr_print_label': json['request_type_dtr_print_label'],
        'requires_attachment': json['request_type_requires_attachment'],
        'coverage_mode': json['request_type_coverage_mode'],
      }),
      office: (json['office'] ?? '').toString(),
      reason: (json['reason'] ?? '').toString(),
      additionalDetails: Map<String, dynamic>.from(
        json['additional_details'] as Map? ?? {},
      ),
      attachmentName: _trimOrNull(json['attachment_name']),
      status: (json['status'] ?? '').toString(),
      finalReviewRoute: (json['final_review_route'] ?? 'hr').toString(),
      workflowSnapshot: json['workflow_snapshot'] is Map
          ? Map<String, dynamic>.from(json['workflow_snapshot'] as Map)
          : null,
      paperApprovalRecord: json['paper_approval_record'] is Map ? Map<String,dynamic>.from(json['paper_approval_record'] as Map) : null,
      deptHeadReviewerName: _trimOrNull(json['dept_head_reviewer_name']),
      deptHeadReviewedAt: _parseDateTime(json['dept_head_reviewed_at']),
      deptHeadRemarks: _trimOrNull(json['dept_head_remarks']),
      hrReviewerName: _trimOrNull(json['hr_reviewer_name']),
      hrReviewedAt: _parseDateTime(json['hr_reviewed_at']),
      hrRemarks: _trimOrNull(json['hr_remarks']),
      isRetroactiveCorrection: json['is_retroactive_correction'] == true,
      retroactiveCorrectionReason: _trimOrNull(
        json['retroactive_correction_reason'],
      ),
      revokedByName: _trimOrNull(json['revoked_by_name']),
      revokedAt: _parseDateTime(json['revoked_at']),
      revocationReason: _trimOrNull(json['revocation_reason']),
      monthEndReconciliationRequired:
          json['month_end_reconciliation_required'] == true,
      monthEndReconciledAt: _parseDateTime(json['month_end_reconciled_at']),
      createdAt: _parseDateTime(json['created_at']),
      updatedAt: _parseDateTime(json['updated_at']),
      amIn: json['am_in'] == true,
      amOut: json['am_out'] == true,
      pmIn: json['pm_in'] == true,
      pmOut: json['pm_out'] == true,
    );
  }
}

class _LocatorPaginationBar extends StatelessWidget {
  const _LocatorPaginationBar({
    required this.page,
    required this.pageCount,
    required this.pageStart,
    required this.pageEnd,
    required this.total,
    required this.onPrevious,
    required this.onNext,
  });

  final int page;
  final int pageCount;
  final int pageStart;
  final int pageEnd;
  final int total;
  final VoidCallback? onPrevious;
  final VoidCallback? onNext;

  @override
  Widget build(BuildContext context) {
    final showingText = total == 0
        ? 'Showing 0 requests'
        : 'Showing ${pageStart + 1}-$pageEnd of $total requests';
    final pageText = 'Page ${page + 1} of $pageCount';
    final textStyle = TextStyle(
      color: AppTheme.dashTextSecondaryOf(context),
      fontSize: 12,
      fontWeight: FontWeight.w600,
    );

    return LayoutBuilder(
      builder: (context, constraints) {
        final isNarrow = constraints.maxWidth < 520;
        final info = Column(
          crossAxisAlignment: isNarrow
              ? CrossAxisAlignment.center
              : CrossAxisAlignment.start,
          children: [
            Text(showingText, style: textStyle),
            const SizedBox(height: 2),
            Text(pageText, style: textStyle),
          ],
        );
        final controls = Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            OutlinedButton.icon(
              onPressed: onPrevious,
              icon: const Icon(Icons.chevron_left_rounded, size: 18),
              label: const Text('Previous'),
            ),
            const SizedBox(width: 8),
            OutlinedButton.icon(
              onPressed: onNext,
              icon: const Icon(Icons.chevron_right_rounded, size: 18),
              label: const Text('Next'),
            ),
          ],
        );

        if (isNarrow) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [info, const SizedBox(height: 10), controls],
          );
        }

        return Row(
          children: [
            Expanded(child: info),
            controls,
          ],
        );
      },
    );
  }
}

String? _trimOrNull(dynamic value) {
  final text = value?.toString().trim();
  if (text == null || text.isEmpty || text.toLowerCase() == 'null') {
    return null;
  }
  return text;
}

DateTime? _parseDateTime(dynamic value) {
  final text = _trimOrNull(value);
  if (text == null) return null;
  return DateTime.tryParse(text);
}

String _locatorAdminApiErrorMessage(Object error, {required String fallback}) {
  if (error is DioException) {
    final data = error.response?.data;
    if (data is Map) {
      final message = data['error']?.toString().trim();
      if (message != null && message.isNotEmpty) return message;
    }
  }
  return fallback;
}

String _formatDate(DateTime value) {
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
  return '${months[value.month - 1]} ${value.day}, ${value.year}';
}

String _formatDateTime(DateTime value) {
  final hour = value.hour % 12 == 0 ? 12 : value.hour % 12;
  final minute = value.minute.toString().padLeft(2, '0');
  final meridiem = value.hour >= 12 ? 'PM' : 'AM';
  return '${_formatDate(value)} $hour:$minute $meridiem';
}
