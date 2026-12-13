import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_oic_designation.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_responsive_body.dart';
import 'package:hrms_plaridel/features/docutracker/services/employee_directory_lookup.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Compact, responsive management & verification screen for temporary OIC
/// (Alternate Signatory) designations backed by mandatory OIC memoranda.
class DocuTrackerOicDesignationsScreen extends StatefulWidget {
  const DocuTrackerOicDesignationsScreen({
    super.key,
    this.embedded = false,
    this.loadList,
    this.onCreate,
    this.onVerify,
    this.onReject,
    this.onRevoke,
  });

  final bool embedded;
  final Future<DocuTrackerOicListResult> Function({String status, String q})?
  loadList;
  final Future<void> Function(Map<String, dynamic> payload)? onCreate;
  final Future<void> Function({
    required String designationId,
    String? verificationRemarks,
  })?
  onVerify;
  final Future<void> Function({
    required String designationId,
    required String rejectionReason,
  })?
  onReject;
  final Future<void> Function({
    required String designationId,
    required String revocationReason,
  })?
  onRevoke;

  @override
  State<DocuTrackerOicDesignationsScreen> createState() =>
      _DocuTrackerOicDesignationsScreenState();
}

class _DocuTrackerOicDesignationsScreenState
    extends State<DocuTrackerOicDesignationsScreen> {
  String _statusFilter = 'all';
  final _searchCtrl = TextEditingController();
  List<DocuTrackerOicDesignation> _items = const [];
  bool _canManage = false;
  bool _canVerify = false;
  bool _loading = true;
  bool _accessDenied = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _accessDenied = false;
      _error = null;
    });
    try {
      final loader =
          widget.loadList ??
          ({String status = 'all', String q = ''}) => DocuTrackerRepository
              .instance
              .listOicDesignations(status: status, q: q);
      final result = await loader(
        status: _statusFilter,
        q: _searchCtrl.text.trim(),
      );
      if (!mounted) return;
      setState(() {
        _items = result.items;
        _canManage = result.canManage;
        _canVerify = result.canVerify;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      final isForbidden =
          (e is DocuTrackerRequestException && e.isForbidden) ||
          e.toString().toLowerCase().contains('not authorized to view the oic');
      setState(() {
        _accessDenied = isForbidden;
        _error = isForbidden
            ? null
            : e.toString().replaceFirst('Exception: ', '');
        _loading = false;
      });
    }
  }

  (String, Color) _statusPill(String effectiveStatus) {
    return switch (effectiveStatus) {
      'active' => ('Active', const Color(0xFF15803D)),
      'scheduled' => ('Scheduled', const Color(0xFF1D4ED8)),
      'pending_verification' => ('Pending review', const Color(0xFFB45309)),
      'expired' => ('Expired', const Color(0xFF6B7280)),
      'revoked' => ('Revoked', const Color(0xFFB91C1C)),
      'rejected' => ('Rejected', const Color(0xFFB91C1C)),
      'superseded' => ('Superseded', const Color(0xFF6B7280)),
      'cancelled' => ('Cancelled', const Color(0xFF6B7280)),
      _ => (effectiveStatus, const Color(0xFF6B7280)),
    };
  }

  String _fmtDate(DateTime dt) {
    final l = dt.toLocal();
    String p(int n) => n.toString().padLeft(2, '0');
    return '${l.year}-${p(l.month)}-${p(l.day)}';
  }

  Future<void> _openCreateDialog() async {
    final created = await showDialog<bool>(
      context: context,
      builder: (_) => DocuTrackerOicDesignationDialog(onCreate: widget.onCreate),
    );
    if (created == true && mounted) await _load();
  }

  Future<void> _openReviewDialog(DocuTrackerOicDesignation item) async {
    final changed = await showDialog<bool>(
      context: context,
      builder: (_) => _OicReviewDialog(
        item: item,
        canVerify: _canVerify,
        onVerify: widget.onVerify,
        onReject: widget.onReject,
        onRevoke: widget.onRevoke,
      ),
    );
    if (changed == true && mounted) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final isPhone = MediaQuery.sizeOf(context).width < 640;
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final textSecondary = DocuTrackerTokens.textSecondaryOf(context);
    final border = DocuTrackerTokens.borderSubtleOf(context);

    return Scaffold(
      backgroundColor: DocuTrackerTokens.canvasOf(context),
      appBar: widget.embedded
          ? null
          : AppBar(
              title: const Text('OIC designations'),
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
                      'Alternate signatories (OIC)',
                      style: TextStyle(
                        fontSize: 19,
                        fontWeight: FontWeight.w800,
                        color: textPrimary,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'Temporary signing authority backed by a verified OIC memorandum.',
                      style: TextStyle(fontSize: 12.5, color: textSecondary),
                    ),
                  ],
                ),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    if (_canManage)
                      FilledButton.icon(
                        key: const ValueKey('oic-new-designation-btn'),
                        onPressed: _openCreateDialog,
                        icon: const Icon(Icons.add_rounded, size: 18),
                        label: const Text('New OIC designation'),
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(0, 40),
                        ),
                      ),
                    IconButton(
                      tooltip: 'Refresh',
                      onPressed: _loading ? null : _load,
                      icon: const Icon(Icons.refresh_rounded, size: 20),
                    ),
                  ],
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (!_accessDenied) ...[
              Wrap(
                spacing: 8,
                runSpacing: 8,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  SizedBox(
                    width: isPhone ? double.infinity : 260,
                    height: 40,
                    child: TextField(
                      controller: _searchCtrl,
                      onSubmitted: (_) => _load(),
                      decoration: InputDecoration(
                        hintText: 'Search officer, memo no., or title',
                        prefixIcon: const Icon(Icons.search_rounded, size: 18),
                        isDense: true,
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 10,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                    ),
                  ),
                  for (final filter in const [
                    ('all', 'All'),
                    ('active', 'Active'),
                    ('scheduled', 'Scheduled'),
                    ('pending_verification', 'Pending'),
                    ('expired', 'Expired'),
                    ('revoked', 'Revoked'),
                  ])
                    ChoiceChip(
                      label: Text(filter.$2, style: const TextStyle(fontSize: 12)),
                      selected: _statusFilter == filter.$1,
                      onSelected: (_) {
                        setState(() => _statusFilter = filter.$1);
                        _load();
                      },
                    ),
                ],
              ),
              const SizedBox(height: 12),
            ],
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
                                    Icons.assignment_ind_outlined,
                                    size: 20,
                                    color: DocuTrackerTokens.brand,
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      'OIC designation access required',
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
                                'Grant "Manage OIC designations" or "Verify OIC designations" under System access → Individual staff. Administrator role does not include these permissions by default.',
                                style: TextStyle(
                                  fontSize: 13,
                                  height: 1.4,
                                  color: textSecondary,
                                ),
                              ),
                              const SizedBox(height: 12),
                              OutlinedButton.icon(
                                onPressed: _load,
                                icon: const Icon(Icons.refresh_rounded, size: 16),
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
                        'No OIC designations match this filter.',
                        style: TextStyle(fontSize: 13.5, color: textSecondary),
                      ),
                    )
                  : ListView.separated(
                      itemCount: _items.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 8),
                      itemBuilder: (context, index) {
                        final item = _items[index];
                        final (pillLabel, pillTone) = _statusPill(
                          item.effectiveStatus,
                        );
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
                                    Icons.assignment_ind_outlined,
                                    size: 19,
                                    color: DocuTrackerTokens.brand,
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Wrap(
                                          spacing: 8,
                                          runSpacing: 4,
                                          crossAxisAlignment:
                                              WrapCrossAlignment.center,
                                          children: [
                                            Text(
                                              '${item.alternateUserName ?? 'Alternate'} → ${item.primaryUserName ?? 'Primary'}',
                                              style: TextStyle(
                                                fontSize: 13.5,
                                                fontWeight: FontWeight.w700,
                                                color: textPrimary,
                                              ),
                                            ),
                                            Container(
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                    horizontal: 8,
                                                    vertical: 2,
                                                  ),
                                              decoration: BoxDecoration(
                                                color: pillTone.withValues(
                                                  alpha: 0.12,
                                                ),
                                                borderRadius:
                                                    BorderRadius.circular(999),
                                              ),
                                              child: Text(
                                                pillLabel,
                                                style: TextStyle(
                                                  fontSize: 11,
                                                  fontWeight: FontWeight.w700,
                                                  color: pillTone,
                                                ),
                                              ),
                                            ),
                                          ],
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          '${item.actingTitle} · Memo ${item.memoNumber} · ${_fmtDate(item.effectiveStartAt)} to ${_fmtDate(item.effectiveEndAt)}',
                                          style: TextStyle(
                                            fontSize: 12,
                                            color: textSecondary,
                                          ),
                                        ),
                                        if (item.scopes.any((s) => s.isWorkflowStep)) ...[
                                          const SizedBox(height: 3),
                                          Text(
                                            'Steps: ${item.scopes.where((s) => s.isWorkflowStep).map((s) => s.displayLabel).join(' · ')}',
                                            style: TextStyle(
                                              fontSize: 11.5,
                                              color: DocuTrackerTokens.brand,
                                              fontWeight: FontWeight.w500,
                                            ),
                                            maxLines: 2,
                                            overflow: TextOverflow.ellipsis,
                                          ),
                                        ],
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

/// Compact responsive dialog (max width 580px) for creating a new OIC designation
/// with mandatory OIC memorandum upload or approved DocuTracker memorandum link.
class DocuTrackerOicDesignationDialog extends StatefulWidget {
  const DocuTrackerOicDesignationDialog({
    super.key,
    this.onCreate,
    this.onExtractMemo,
    this.employees,
    this.workflowScopes,
    this.loadWorkflowScopes,
  });

  final Future<void> Function(Map<String, dynamic> payload)? onCreate;
  final Future<DocuTrackerOicMemoExtraction> Function({
    required String memoSource,
    String? memoDocumentId,
    List<int>? fileBytes,
    String? fileName,
  })?
  onExtractMemo;
  final List<EmployeeDirectoryEntry>? employees;
  final List<DocuTrackerOicWorkflowScope>? workflowScopes;
  final Future<List<DocuTrackerOicWorkflowScope>> Function()? loadWorkflowScopes;

  @override
  State<DocuTrackerOicDesignationDialog> createState() =>
      _DocuTrackerOicDesignationDialogState();
}

class _DocuTrackerOicDesignationDialogState
    extends State<DocuTrackerOicDesignationDialog> {
  final _directory = EmployeeDirectoryLookup();
  List<EmployeeDirectoryEntry> _employees = const [];
  bool _loadingEmployees = false;
  List<DocuTrackerOicWorkflowScope> _workflowScopes = const [];
  bool _loadingWorkflowScopes = false;
  String? _selectedWorkflowKey;
  final Set<String> _selectedWorkflowStepIds = {};
  EmployeeDirectoryEntry? _selectedPrimary;
  EmployeeDirectoryEntry? _selectedAlternate;
  final _primarySearchCtrl = TextEditingController();
  final _alternateSearchCtrl = TextEditingController();
  final _actingTitleCtrl = TextEditingController();
  final _reasonCtrl = TextEditingController();
  final _memoNumberCtrl = TextEditingController();
  final _memoDateCtrl = TextEditingController();
  final _memoDocIdCtrl = TextEditingController();
  final _startCtrl = TextEditingController();
  final _endCtrl = TextEditingController();

  String _memoSource = 'uploaded_file';
  String _primaryMode = 'co_sign_allowed';
  final Set<String> _docTypes = {'memo'};
  final Set<String> _actions = {'sign_in_app', 'sign_physical', 'approve'};
  PlatformFile? _pickedMemoFile;
  DocuTrackerOicMemoExtraction? _extraction;
  bool _extracting = false;
  bool _submitting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    String fmt(DateTime d) =>
        '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
    _memoDateCtrl.text = fmt(now);
    _startCtrl.text = fmt(now);
    _endCtrl.text = fmt(now.add(const Duration(days: 5)));
    if (widget.employees != null) {
      _employees = widget.employees!;
    } else {
      _loadEmployees();
    }
    if (widget.workflowScopes != null) {
      _applyLoadedWorkflowScopes(widget.workflowScopes!);
    } else if (widget.loadWorkflowScopes != null || widget.employees == null) {
      _loadWorkflowScopes();
    }
  }

  void _applyLoadedWorkflowScopes(List<DocuTrackerOicWorkflowScope> scopes) {
    _workflowScopes = scopes;
    if (scopes.isNotEmpty) {
      final first = scopes.first;
      _selectedWorkflowKey = '${first.documentType}:${first.workflowVersion}';
    }
  }

  Future<void> _loadWorkflowScopes() async {
    setState(() => _loadingWorkflowScopes = true);
    try {
      final loader =
          widget.loadWorkflowScopes ??
          DocuTrackerRepository.instance.listOicWorkflowScopes;
      final scopes = await loader();
      if (!mounted) return;
      setState(() {
        _applyLoadedWorkflowScopes(scopes);
        _loadingWorkflowScopes = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _loadingWorkflowScopes = false);
    }
  }

  DocuTrackerOicWorkflowScope? get _activeWorkflowScope {
    if (_workflowScopes.isEmpty) return null;
    for (final wf in _workflowScopes) {
      if ('${wf.documentType}:${wf.workflowVersion}' == _selectedWorkflowKey) {
        return wf;
      }
    }
    return _workflowScopes.first;
  }

  List<DocuTrackerOicWorkflowStepOption> get _selectedSteps {
    final all = <DocuTrackerOicWorkflowStepOption>[];
    for (final wf in _workflowScopes) {
      for (final step in wf.steps) {
        if (_selectedWorkflowStepIds.contains(step.stepId)) {
          all.add(step);
        }
      }
    }
    return all;
  }

  List<DocuTrackerOicActionOption> get _availableActionOptions {
    final steps = _selectedSteps;
    if (steps.isEmpty) return DocuTrackerOicActionOption.all;
    final allowed = <String>{};
    for (final s in steps) {
      allowed.addAll(s.allowedActions);
      if (s.supportsInAppSign) allowed.add('sign_in_app');
      if (s.supportsPhysicalSign) allowed.add('sign_physical');
    }
    return DocuTrackerOicActionOption.all
        .where((opt) => allowed.contains(opt.value))
        .toList(growable: false);
  }

  void _toggleWorkflowStep(DocuTrackerOicWorkflowStepOption step, bool selected) {
    setState(() {
      if (selected) {
        _selectedWorkflowStepIds.add(step.stepId);
        // Derive Primary Assignee and Backup Assignee from the selected step.
        if (step.primaryAssignee != null) {
          final primaryEntry =
              _findEmployeeById(step.primaryAssignee!.userId) ??
              EmployeeDirectoryEntry(
                id: step.primaryAssignee!.userId,
                fullName: step.primaryAssignee!.fullName,
                departmentName: step.primaryAssignee!.departmentName,
              );
          _selectedPrimary = primaryEntry;
          _primarySearchCtrl.text = primaryEntry.fullName;
          if (_actingTitleCtrl.text.trim().isEmpty &&
              (primaryEntry.departmentName?.trim().isNotEmpty ?? false)) {
            _actingTitleCtrl.text =
                'Officer-in-Charge, ${primaryEntry.departmentName!.trim()}';
          }
        }
        if (step.backupAssignees.isNotEmpty) {
          final matchingBackup = step.backupAssignees.firstWhere(
            (b) => b.userId == _selectedAlternate?.id,
            orElse: () => step.backupAssignees.first,
          );
          final backupEntry =
              _findEmployeeById(matchingBackup.userId) ??
              EmployeeDirectoryEntry(
                id: matchingBackup.userId,
                fullName: matchingBackup.fullName,
                departmentName: matchingBackup.departmentName,
              );
          _selectedAlternate = backupEntry;
          _alternateSearchCtrl.text = backupEntry.fullName;
        }
      } else {
        _selectedWorkflowStepIds.remove(step.stepId);
      }

      final steps = _selectedSteps;
      if (steps.isNotEmpty) {
        _docTypes
          ..clear()
          ..addAll(steps.map((s) => s.documentType));
        final validValues = _availableActionOptions.map((o) => o.value).toSet();
        _actions.removeWhere((a) => !validValues.contains(a));
        if (_actions.isEmpty && validValues.isNotEmpty) {
          if (validValues.contains('approve')) {
            _actions.add('approve');
          } else {
            _actions.add(validValues.first);
          }
        }
      }
      _error = null;
    });
  }

  Future<void> _loadEmployees() async {
    setState(() => _loadingEmployees = true);
    await _directory.load();
    if (!mounted) return;
    setState(() {
      _employees = _directory.entries;
      _loadingEmployees = false;
    });
  }

  EmployeeDirectoryEntry? _findEmployeeById(String? id) {
    if (id == null || id.trim().isEmpty) return null;
    for (final e in _employees) {
      if (e.id == id.trim()) return e;
    }
    return null;
  }

  @override
  void dispose() {
    _primarySearchCtrl.dispose();
    _alternateSearchCtrl.dispose();
    _actingTitleCtrl.dispose();
    _reasonCtrl.dispose();
    _memoNumberCtrl.dispose();
    _memoDateCtrl.dispose();
    _memoDocIdCtrl.dispose();
    _startCtrl.dispose();
    _endCtrl.dispose();
    super.dispose();
  }

  Future<void> _runExtraction({
    required String memoSource,
    String? memoDocumentId,
    List<int>? fileBytes,
    String? fileName,
  }) async {
    setState(() {
      _extracting = true;
      _error = null;
    });
    try {
      final fn =
          widget.onExtractMemo ??
          DocuTrackerRepository.instance.startOicMemoExtraction;
      final res = await fn(
        memoSource: memoSource,
        memoDocumentId: memoDocumentId,
        fileBytes: fileBytes,
        fileName: fileName,
      );
      if (!mounted) return;
      // Prepopulate empty fields only — never silently overwrite manual entries.
      void fillIfEmpty(TextEditingController ctrl, String? val) {
        if (ctrl.text.trim().isEmpty && val != null && val.trim().isNotEmpty) {
          ctrl.text = val.trim();
        }
      }

      fillIfEmpty(_memoNumberCtrl, res.fieldValue('memo_number'));
      fillIfEmpty(_actingTitleCtrl, res.fieldValue('acting_title'));
      final extStart = res.fieldValue('effective_start_date');
      final extEnd = res.fieldValue('effective_end_date');
      if (extStart != null) _startCtrl.text = extStart;
      if (extEnd != null) _endCtrl.text = extEnd;
      final extMemoDate = res.fieldValue('memo_date');
      if (extMemoDate != null) _memoDateCtrl.text = extMemoDate;
      if (_selectedPrimary == null) {
        final matched = _findEmployeeById(res.matchedEmployeeId('primary_employee'));
        if (matched != null) {
          _selectedPrimary = matched;
          _primarySearchCtrl.text = matched.fullName;
        }
      }
      if (_selectedAlternate == null) {
        final matched = _findEmployeeById(res.matchedEmployeeId('alternate_employee'));
        if (matched != null) {
          _selectedAlternate = matched;
          _alternateSearchCtrl.text = matched.fullName;
        }
      }

      setState(() {
        _extraction = res;
        _extracting = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _extracting = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  Future<void> _pickMemoFile() async {
    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: const ['pdf', 'png', 'jpg', 'jpeg'],
      withData: true,
    );
    if (result != null && result.files.isNotEmpty) {
      final f = result.files.first;
      setState(() {
        _pickedMemoFile = f;
        _extraction = null;
      });
      if (f.bytes != null && f.bytes!.isNotEmpty) {
        await _runExtraction(
          memoSource: 'uploaded_file',
          fileBytes: f.bytes,
          fileName: f.name,
        );
      }
    }
  }

  Future<void> _submit() async {
    if (_submitting) return;
    if (_selectedPrimary == null || _selectedAlternate == null) {
      setState(
        () => _error = 'Select both the primary signatory and the alternate (OIC) employee.',
      );
      return;
    }
    if (_selectedPrimary!.id == _selectedAlternate!.id) {
      setState(
        () => _error = 'Primary signatory and alternate (OIC) must be different employees.',
      );
      return;
    }
    if (_actingTitleCtrl.text.trim().length < 3 ||
        _reasonCtrl.text.trim().length < 3) {
      setState(
        () => _error = 'Enter a valid acting title and reason for designation.',
      );
      return;
    }
    if (_memoNumberCtrl.text.trim().length < 2) {
      setState(() => _error = 'OIC memorandum number is required.');
      return;
    }
    if (_extraction?.isBlocked == true) {
      setState(
        () => _error =
            '${_extraction!.statusLabel}. Upload a clear, valid OIC memorandum before submitting.',
      );
      return;
    }
    if (_memoSource == 'uploaded_file' &&
        _pickedMemoFile == null &&
        _extraction == null) {
      setState(
        () => _error = 'Attach the supporting approved OIC memorandum (PDF/image).',
      );
      return;
    }
    if (_memoSource == 'docutracker_document' &&
        _memoDocIdCtrl.text.trim().isEmpty) {
      setState(
        () => _error = 'Enter or select the approved DocuTracker memorandum ID.',
      );
      return;
    }
    if (_workflowScopes.isNotEmpty && _selectedWorkflowStepIds.isEmpty) {
      setState(
        () => _error =
            'Select at least one specific published workflow step for this OIC designation.',
      );
      return;
    }
    if (_docTypes.isEmpty || _actions.isEmpty) {
      setState(
        () => _error = 'Select at least one document type and one action.',
      );
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final payload = <String, dynamic>{
        'primary_user_id': _selectedPrimary!.id,
        'alternate_user_id': _selectedAlternate!.id,
        if (_selectedPrimary?.departmentId != null)
          'department_id': _selectedPrimary!.departmentId,
        'acting_title': _actingTitleCtrl.text.trim(),
        'reason': _reasonCtrl.text.trim(),
        'effective_start_at': _startCtrl.text.trim(),
        'effective_end_at': _endCtrl.text.trim(),
        'primary_authority_mode': _primaryMode,
        if (_selectedWorkflowStepIds.isNotEmpty)
          'workflow_step_ids': _selectedWorkflowStepIds.toList(),
        'document_types': _docTypes.toList(),
        'allowed_actions': _actions.toList(),
        'memo_source': _memoSource,
        'memo_number': _memoNumberCtrl.text.trim(),
        'memo_date': _memoDateCtrl.text.trim(),
        if (_memoSource == 'docutracker_document')
          'memo_document_id': _memoDocIdCtrl.text.trim(),
        if (_extraction != null) 'memo_extraction_id': _extraction!.id,
      };
      if (widget.onCreate != null) {
        await widget.onCreate!(payload);
      } else {
        await DocuTrackerRepository.instance.createOicDesignation(
          payload: payload,
          memoFileBytes: _pickedMemoFile?.bytes,
          memoFileName: _pickedMemoFile?.name,
        );
      }
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final vp = MediaQuery.sizeOf(context);
    final twoCol = vp.width >= 600;
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final textSecondary = DocuTrackerTokens.textSecondaryOf(context);
    final border = DocuTrackerTokens.borderSubtleOf(context);

    Widget fieldRow(Widget a, Widget b) {
      if (!twoCol) {
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [a, const SizedBox(height: 10), b],
        );
      }
      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: a),
          const SizedBox(width: 12),
          Expanded(child: b),
        ],
      );
    }

    return Dialog(
      backgroundColor: DocuTrackerTokens.surfaceOf(context),
      surfaceTintColor: Colors.transparent,
      insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
        side: BorderSide(color: border),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxWidth: 580,
          maxHeight: vp.height * 0.9,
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
                      'New OIC designation',
                      style: TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                        color: textPrimary,
                      ),
                    ),
                  ),
                  IconButton(
                    onPressed: _submitting
                        ? null
                        : () => Navigator.of(context).pop(false),
                    icon: const Icon(Icons.close_rounded, size: 20),
                  ),
                ],
              ),
              Text(
                'Requires a mandatory approved OIC memorandum and independent officer verification before activation.',
                style: TextStyle(fontSize: 12.5, color: textSecondary),
              ),
              const SizedBox(height: 14),
              fieldRow(
                _OicEmployeePickerField(
                  fieldKey: const ValueKey('oic-primary-id-field'),
                  label: 'Primary signatory *',
                  hintText: _loadingEmployees
                      ? 'Loading employees…'
                      : 'Search employee name…',
                  employees: _employees,
                  controller: _primarySearchCtrl,
                  selected: _selectedPrimary,
                  enabled: !_submitting && !_loadingEmployees,
                  onSelected: (entry) {
                    setState(() {
                      _selectedPrimary = entry;
                      if (entry != null &&
                          _actingTitleCtrl.text.trim().isEmpty &&
                          (entry.departmentName?.trim().isNotEmpty ?? false)) {
                        _actingTitleCtrl.text =
                            'Officer-in-Charge, ${entry.departmentName!.trim()}';
                      }
                    });
                  },
                ),
                _OicEmployeePickerField(
                  fieldKey: const ValueKey('oic-alternate-id-field'),
                  label: 'Alternate (OIC) *',
                  hintText: _loadingEmployees
                      ? 'Loading employees…'
                      : 'Search employee name…',
                  employees: _employees,
                  controller: _alternateSearchCtrl,
                  selected: _selectedAlternate,
                  enabled: !_submitting && !_loadingEmployees,
                  onSelected: (entry) =>
                      setState(() => _selectedAlternate = entry),
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                key: const ValueKey('oic-acting-title-field'),
                controller: _actingTitleCtrl,
                enabled: !_submitting,
                decoration: const InputDecoration(
                  labelText: 'Acting title * (e.g., Officer-in-Charge, Accounting Office)',
                  isDense: true,
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 10),
              fieldRow(
                TextField(
                  controller: _startCtrl,
                  enabled: !_submitting,
                  decoration: const InputDecoration(
                    labelText: 'Effective start *',
                    helperText: 'YYYY-MM-DD (Asia/Manila)',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                ),
                TextField(
                  controller: _endCtrl,
                  enabled: !_submitting,
                  decoration: const InputDecoration(
                    labelText: 'Effective end *',
                    helperText: 'YYYY-MM-DD (inclusive)',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                key: const ValueKey('oic-reason-field'),
                controller: _reasonCtrl,
                enabled: !_submitting,
                decoration: const InputDecoration(
                  labelText: 'Reason for designation *',
                  isDense: true,
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              Text(
                _workflowScopes.isNotEmpty
                    ? 'Authorized workflow step scope & actions'
                    : 'Authorized document types & actions',
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w700,
                  color: textPrimary,
                ),
              ),
              const SizedBox(height: 6),
              if (_loadingWorkflowScopes)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 6),
                  child: LinearProgressIndicator(minHeight: 2),
                )
              else if (_workflowScopes.isNotEmpty) ...[
                DropdownButtonFormField<String>(
                  key: const ValueKey('oic-workflow-selector'),
                  initialValue: _selectedWorkflowKey,
                  isExpanded: true,
                  decoration: const InputDecoration(
                    labelText: 'Published workflow *',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                  items: [
                    for (final wf in _workflowScopes)
                      DropdownMenuItem(
                        value: '${wf.documentType}:${wf.workflowVersion}',
                        child: Text(
                          '${wf.documentType} · v${wf.workflowVersion}',
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 13),
                        ),
                      ),
                  ],
                  onChanged: _submitting
                      ? null
                      : (v) => setState(() => _selectedWorkflowKey = v),
                ),
                const SizedBox(height: 8),
                if (_activeWorkflowScope != null)
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: [
                      for (final step in _activeWorkflowScope!.steps)
                        FilterChip(
                          key: ValueKey('oic-workflow-step-${step.stepId}'),
                          label: Text(
                            'Step ${step.stepOrder} — ${step.stepLabel}',
                            style: const TextStyle(fontSize: 12),
                          ),
                          tooltip: step.eligibleForOic
                              ? 'Primary: ${step.primaryAssignee?.fullName ?? '—'} · Backup: ${step.backupAssignees.map((b) => b.fullName).join(', ')}'
                              : 'Configure both a Primary and Backup Assignee in the workflow editor first.',
                          selected: _selectedWorkflowStepIds.contains(step.stepId),
                          onSelected: (!_submitting && step.eligibleForOic)
                              ? (v) => _toggleWorkflowStep(step, v)
                              : null,
                        ),
                    ],
                  ),
                const SizedBox(height: 4),
                Text(
                  'Authority applies only to the selected step(s) and requires matching the configured Primary and Backup Assignee.',
                  style: TextStyle(fontSize: 11.5, color: textSecondary),
                ),
              ] else
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final dt in const [
                      ('memo', 'Memorandum'),
                      ('purchaseRequest', 'Purchase Request'),
                    ])
                      FilterChip(
                        label: Text(dt.$2, style: const TextStyle(fontSize: 12)),
                        selected: _docTypes.contains(dt.$1),
                        onSelected: (v) => setState(() {
                          if (v) {
                            _docTypes.add(dt.$1);
                          } else {
                            _docTypes.remove(dt.$1);
                          }
                        }),
                      ),
                  ],
                ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final act in _availableActionOptions)
                    FilterChip(
                      label: Text(act.label, style: const TextStyle(fontSize: 12)),
                      selected: _actions.contains(act.value),
                      onSelected: (v) => setState(() {
                        if (v) {
                          _actions.add(act.value);
                        } else {
                          _actions.remove(act.value);
                        }
                      }),
                    ),
                ],
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                initialValue: _primaryMode,
                isExpanded: true,
                decoration: const InputDecoration(
                  labelText: 'Primary signatory authority during OIC period',
                  isDense: true,
                  border: OutlineInputBorder(),
                ),
                items: const [
                  DropdownMenuItem(
                    value: 'co_sign_allowed',
                    child: Text('Allow both primary and OIC to act'),
                  ),
                  DropdownMenuItem(
                    value: 'suspend_primary',
                    child: Text('Temporarily suspend primary signatory'),
                  ),
                ],
                onChanged: _submitting
                    ? null
                    : (v) {
                        if (v != null) setState(() => _primaryMode = v);
                      },
              ),
              const SizedBox(height: 14),
              Text(
                'Mandatory OIC memorandum',
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w700,
                  color: textPrimary,
                ),
              ),
              const SizedBox(height: 6),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(
                    value: 'uploaded_file',
                    label: Text('Upload PDF / scan'),
                  ),
                  ButtonSegment(
                    value: 'docutracker_document',
                    label: Text('Link approved memo'),
                  ),
                ],
                selected: {_memoSource},
                onSelectionChanged: (s) =>
                    setState(() => _memoSource = s.first),
              ),
              const SizedBox(height: 10),
              fieldRow(
                TextField(
                  key: const ValueKey('oic-memo-number-field'),
                  controller: _memoNumberCtrl,
                  enabled: !_submitting,
                  decoration: const InputDecoration(
                    labelText: 'OIC memorandum number *',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                ),
                TextField(
                  controller: _memoDateCtrl,
                  enabled: !_submitting,
                  decoration: const InputDecoration(
                    labelText: 'Memorandum date (YYYY-MM-DD) *',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                ),
              ),
              const SizedBox(height: 10),
              if (_memoSource == 'uploaded_file')
                OutlinedButton.icon(
                  onPressed: _submitting ? null : _pickMemoFile,
                  icon: const Icon(Icons.upload_file_outlined, size: 18),
                  label: Text(
                    _pickedMemoFile?.name ??
                        'Attach approved OIC memorandum (PDF, PNG, JPEG)',
                  ),
                )
              else
                TextField(
                  controller: _memoDocIdCtrl,
                  enabled: !_submitting && !_extracting,
                  decoration: InputDecoration(
                    labelText: 'Approved DocuTracker Memorandum ID *',
                    isDense: true,
                    border: const OutlineInputBorder(),
                    suffixIcon: TextButton(
                      key: const ValueKey('oic-extract-linked-memo-btn'),
                      onPressed: _extracting || _submitting
                          ? null
                          : () {
                              final id = _memoDocIdCtrl.text.trim();
                              if (id.isNotEmpty) {
                                _runExtraction(
                                  memoSource: 'docutracker_document',
                                  memoDocumentId: id,
                                );
                              }
                            },
                      child: const Text('Read'),
                    ),
                  ),
                ),
              if (_extracting) ...[
                const SizedBox(height: 8),
                Row(
                  children: [
                    const SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    ),
                    const SizedBox(width: 8),
                    Text(
                      'Reading document and extracting details…',
                      style: TextStyle(fontSize: 12, color: textSecondary),
                    ),
                  ],
                ),
              ] else if (_extraction != null) ...[
                const SizedBox(height: 8),
                Container(
                  key: const ValueKey('oic-extraction-status-strip'),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 8,
                  ),
                  decoration: BoxDecoration(
                    color: (_extraction!.isBlocked
                            ? const Color(0xFFB91C1C)
                            : _extraction!.extractionStatus == 'content_detected'
                            ? const Color(0xFF15803D)
                            : const Color(0xFFB45309))
                        .withValues(alpha: 0.10),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _extraction!.statusLabel,
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          color: _extraction!.isBlocked
                              ? const Color(0xFFB91C1C)
                              : _extraction!.extractionStatus ==
                                    'content_detected'
                              ? const Color(0xFF15803D)
                              : const Color(0xFFB45309),
                        ),
                      ),
                      for (final f in _extraction!.validationFindings.take(2))
                        if (f['message'] != null)
                          Padding(
                            padding: const EdgeInsets.only(top: 2),
                            child: Text(
                              f['message'].toString(),
                              style: TextStyle(
                                fontSize: 11.5,
                                color: textSecondary,
                              ),
                            ),
                          ),
                    ],
                  ),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 10),
                Text(
                  _error!,
                  style: const TextStyle(
                    fontSize: 12.5,
                    color: Color(0xFFB91C1C),
                  ),
                ),
              ],
              const SizedBox(height: 16),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                alignment: WrapAlignment.end,
                children: [
                  TextButton(
                    onPressed: _submitting
                        ? null
                        : () => Navigator.of(context).pop(false),
                    child: const Text('Cancel'),
                  ),
                  FilledButton(
                    key: const ValueKey('oic-submit-btn'),
                    onPressed: _submitting ? null : _submit,
                    child: Text(
                      _submitting ? 'Submitting…' : 'Submit for verification',
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _OicReviewDialog extends StatefulWidget {
  const _OicReviewDialog({
    required this.item,
    required this.canVerify,
    this.onVerify,
    this.onReject,
    this.onRevoke,
  });

  final DocuTrackerOicDesignation item;
  final bool canVerify;
  final Future<void> Function({
    required String designationId,
    String? verificationRemarks,
  })?
  onVerify;
  final Future<void> Function({
    required String designationId,
    required String rejectionReason,
  })?
  onReject;
  final Future<void> Function({
    required String designationId,
    required String revocationReason,
  })?
  onRevoke;

  @override
  State<_OicReviewDialog> createState() => _OicReviewDialogState();
}

class _OicReviewDialogState extends State<_OicReviewDialog> {
  final _remarksCtrl = TextEditingController();
  final _reasonCtrl = TextEditingController();
  String _authenticitySource = DocuTrackerOicAuthenticitySource.all.first.value;
  bool _attested = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _remarksCtrl.dispose();
    _reasonCtrl.dispose();
    super.dispose();
  }

  Future<void> _handleVerify() async {
    if (!_attested) {
      setState(
        () => _error =
            'Confirm that you inspected the supporting OIC memorandum and verified its authenticity.',
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final fn =
          widget.onVerify ??
          ({required String designationId, String? verificationRemarks}) =>
              DocuTrackerRepository.instance.verifyOicDesignation(
                designationId: designationId,
                verificationRemarks: verificationRemarks,
                authenticityVerificationSource: _authenticitySource,
              );
      await fn(
        designationId: widget.item.id,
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

  Future<void> _handleRejectOrRevoke({required bool isRevoke}) async {
    final reason = _reasonCtrl.text.trim();
    if (reason.length < 3) {
      setState(
        () => _error =
            'Enter a ${isRevoke ? 'revocation' : 'rejection'} reason (at least 3 characters).',
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (isRevoke) {
        final fn =
            widget.onRevoke ??
            ({required String designationId, required String revocationReason}) =>
                DocuTrackerRepository.instance.revokeOicDesignation(
                  designationId: designationId,
                  revocationReason: revocationReason,
                );
        await fn(designationId: widget.item.id, revocationReason: reason);
      } else {
        final fn =
            widget.onReject ??
            ({required String designationId, required String rejectionReason}) =>
                DocuTrackerRepository.instance.rejectOicDesignation(
                  designationId: designationId,
                  rejectionReason: rejectionReason,
                );
        await fn(designationId: widget.item.id, rejectionReason: reason);
      }
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final textSecondary = DocuTrackerTokens.textSecondaryOf(context);
    final border = DocuTrackerTokens.borderSubtleOf(context);

    return Dialog(
      backgroundColor: DocuTrackerTokens.surfaceOf(context),
      surfaceTintColor: Colors.transparent,
      insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 20),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
        side: BorderSide(color: border),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxWidth: 520,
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
                      item.actingTitle,
                      style: TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w700,
                        color: textPrimary,
                      ),
                    ),
                  ),
                  IconButton(
                    onPressed: _busy
                        ? null
                        : () => Navigator.of(context).pop(false),
                    icon: const Icon(Icons.close_rounded, size: 20),
                  ),
                ],
              ),
              Text(
                'Alternate: ${item.alternateUserName ?? item.alternateUserId}\nPrimary: ${item.primaryUserName ?? item.primaryUserId}\nOIC Memo: ${item.memoNumber} (${item.memoDate})',
                style: TextStyle(fontSize: 12.5, height: 1.45, color: textSecondary),
              ),
              const SizedBox(height: 8),
              Text(
                item.scopes.any((s) => s.isWorkflowStep)
                    ? 'Authorized steps: ${item.scopes.where((s) => s.isWorkflowStep).map((s) => s.displayLabel).join('; ')}\nActions: ${item.allowedActions.map(DocuTrackerOicActionOption.labelFor).join(', ')}'
                    : 'Scope: ${item.documentTypes.join(', ')} · Actions: ${item.allowedActions.map(DocuTrackerOicActionOption.labelFor).join(', ')}',
                style: TextStyle(fontSize: 12.5, color: textPrimary),
              ),
              if (item.reason.isNotEmpty) ...[
                const SizedBox(height: 6),
                Text(
                  'Reason: ${item.reason}',
                  style: TextStyle(fontSize: 12.5, color: textSecondary),
                ),
              ],
              const SizedBox(height: 14),
              if (item.isPending && widget.canVerify && !item.canVerifyThis)
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: const Color(0xFFB45309).withValues(alpha: 0.10),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: const Text(
                    'Independent verification is required. The submitter, primary signatory, and alternate signatory cannot verify this OIC designation.',
                    style: TextStyle(fontSize: 12.5, color: Color(0xFFB45309)),
                  ),
                )
              else if (item.canVerifyThis) ...[
                if (item.validationFindings.isNotEmpty) ...[
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: const Color(0xFFB45309).withValues(alpha: 0.10),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Memorandum content notes',
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                            color: Color(0xFFB45309),
                          ),
                        ),
                        for (final f in item.validationFindings.take(3))
                          if (f['message'] != null)
                            Padding(
                              padding: const EdgeInsets.only(top: 2),
                              child: Text(
                                '• ${f['message']}',
                                style: TextStyle(
                                  fontSize: 11.5,
                                  color: textPrimary,
                                ),
                              ),
                            ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 10),
                ],
                DropdownButtonFormField<String>(
                  initialValue: _authenticitySource,
                  isExpanded: true,
                  decoration: const InputDecoration(
                    labelText: 'Authenticity verification source *',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                  items: [
                    for (final s in DocuTrackerOicAuthenticitySource.all)
                      DropdownMenuItem(
                        value: s.value,
                        child: Text(
                          s.label,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 12.5),
                        ),
                      ),
                  ],
                  onChanged: _busy
                      ? null
                      : (v) {
                          if (v != null) setState(() => _authenticitySource = v);
                        },
                ),
                const SizedBox(height: 8),
                CheckboxListTile(
                  key: const ValueKey('oic-verify-attest-checkbox'),
                  value: _attested,
                  onChanged: _busy
                      ? null
                      : (v) => setState(() => _attested = v ?? false),
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  controlAffinity: ListTileControlAffinity.leading,
                  title: const Text(
                    'I have inspected the supporting OIC memorandum and verified its authenticity and scope.',
                    style: TextStyle(fontSize: 12),
                  ),
                ),
                const SizedBox(height: 8),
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
                  controller: _reasonCtrl,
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
                      onPressed: _busy
                          ? null
                          : () => _handleRejectOrRevoke(isRevoke: false),
                      child: const Text('Reject'),
                    ),
                    FilledButton(
                      key: const ValueKey('oic-verify-approve-btn'),
                      onPressed: _busy ? null : _handleVerify,
                      child: Text(_busy ? 'Saving…' : 'Verify & activate'),
                    ),
                  ],
                ),
              ] else if (item.canRevokeThis) ...[
                TextField(
                  controller: _reasonCtrl,
                  enabled: !_busy,
                  decoration: const InputDecoration(
                    labelText: 'Revocation reason *',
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
                const SizedBox(height: 12),
                Align(
                  alignment: Alignment.centerRight,
                  child: FilledButton(
                    key: const ValueKey('oic-revoke-btn'),
                    style: FilledButton.styleFrom(
                      backgroundColor: const Color(0xFFB91C1C),
                    ),
                    onPressed: _busy
                        ? null
                        : () => _handleRejectOrRevoke(isRevoke: true),
                    child: Text(_busy ? 'Revoking…' : 'Revoke OIC authority'),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Compact searchable employee picker by name, department, position, or role.
class _OicEmployeePickerField extends StatefulWidget {
  const _OicEmployeePickerField({
    required this.fieldKey,
    required this.label,
    required this.hintText,
    required this.employees,
    required this.controller,
    required this.selected,
    required this.enabled,
    required this.onSelected,
  });

  final Key fieldKey;
  final String label;
  final String hintText;
  final List<EmployeeDirectoryEntry> employees;
  final TextEditingController controller;
  final EmployeeDirectoryEntry? selected;
  final bool enabled;
  final ValueChanged<EmployeeDirectoryEntry?> onSelected;

  @override
  State<_OicEmployeePickerField> createState() =>
      _OicEmployeePickerFieldState();
}

class _OicEmployeePickerFieldState extends State<_OicEmployeePickerField> {
  final _focusNode = FocusNode();

  @override
  void dispose() {
    _focusNode.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final surface = DocuTrackerTokens.surfaceOf(context);
    final border = DocuTrackerTokens.borderSubtleOf(context);
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final textSecondary = DocuTrackerTokens.textSecondaryOf(context);

    return LayoutBuilder(
      builder: (context, constraints) {
        return RawAutocomplete<EmployeeDirectoryEntry>(
          textEditingController: widget.controller,
          focusNode: _focusNode,
          displayStringForOption: (e) => e.fullName,
          optionsBuilder: (textEditingValue) {
            final q = textEditingValue.text.trim().toLowerCase();
            if (q.isEmpty) return widget.employees.take(25);
            return widget.employees
                .where(
                  (e) =>
                      e.fullName.toLowerCase().contains(q) ||
                      (e.departmentName?.toLowerCase().contains(q) ?? false) ||
                      (e.positionName?.toLowerCase().contains(q) ?? false) ||
                      (docuTrackerEmployeeRoleLabel(e.roleId)
                              ?.toLowerCase()
                              .contains(q) ??
                          false),
                )
                .take(25);
          },
          onSelected: widget.onSelected,
          fieldViewBuilder: (ctx, textCtrl, focusNode, onSubmit) {
            return TextField(
              key: widget.fieldKey,
              controller: textCtrl,
              focusNode: focusNode,
              enabled: widget.enabled,
              onChanged: (v) {
                if (widget.selected != null &&
                    v.trim() != widget.selected!.fullName) {
                  widget.onSelected(null);
                }
              },
              decoration: InputDecoration(
                labelText: widget.label,
                hintText: widget.hintText,
                prefixIcon: const Icon(Icons.person_search_outlined, size: 18),
                suffixIcon: textCtrl.text.isNotEmpty
                    ? IconButton(
                        tooltip: 'Clear',
                        icon: const Icon(Icons.close_rounded, size: 16),
                        onPressed: !widget.enabled
                            ? null
                            : () {
                                textCtrl.clear();
                                widget.onSelected(null);
                              },
                      )
                    : null,
                isDense: true,
                border: const OutlineInputBorder(),
              ),
            );
          },
          optionsViewBuilder: (ctx, onOptionSelected, options) {
            final items = options.toList(growable: false);
            return Align(
              alignment: Alignment.topLeft,
              child: Material(
                elevation: 6,
                color: surface,
                borderRadius: BorderRadius.circular(10),
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    maxWidth: constraints.maxWidth.clamp(220.0, 420.0),
                    maxHeight: 220,
                  ),
                  child: Container(
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: border),
                    ),
                    child: ListView.separated(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      shrinkWrap: true,
                      itemCount: items.length,
                      separatorBuilder: (_, __) => Divider(
                        height: 1,
                        color: border.withValues(alpha: 0.5),
                      ),
                      itemBuilder: (context, index) {
                        final emp = items[index];
                        final sub = emp.signatorySelectionDetails;
                        return InkWell(
                          onTap: () => onOptionSelected(emp),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 8,
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  emp.fullName,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 13,
                                    fontWeight: FontWeight.w600,
                                    color: textPrimary,
                                  ),
                                ),
                                if (sub.isNotEmpty)
                                  Text(
                                    sub,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 11.5,
                                      color: textSecondary,
                                    ),
                                  ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
                  ),
                ),
              ),
            );
          },
        );
      },
    );
  }
}
