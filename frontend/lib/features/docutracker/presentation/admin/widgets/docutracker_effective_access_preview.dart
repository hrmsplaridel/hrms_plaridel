import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/models/docutracker_effective_access_preview.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/widgets/docutracker_select_field.dart';
import 'package:hrms_plaridel/features/docutracker/security/docutracker_roles.dart';
import 'package:hrms_plaridel/features/docutracker/services/employee_directory_lookup.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

const _actionLabels = <String, String>{
  'view': 'View documents',
  'create_draft': 'Create new documents',
  'submit': 'Submit drafts',
  'download': 'Download files',
  'release': 'Release approved documents',
  'receive_physical': 'Receive paper documents',
  'report_physical_incident': 'Report missing or damaged papers',
  'resolve_physical_incident': 'Resolve paper delivery issues',
  'redispatch_physical': 'Resend recovered papers',
  'reissue_physical_qr': 'Reprint QR tracking labels',
  'view_department_custody': 'View office paper tracker',
  'verify_signature_enrollment': 'Verify personal signatures',
  'manage_oic_designations': 'Manage OIC designations',
  'verify_oic_designations': 'Verify OIC designations',
};

const _actionIcons = <String, IconData>{
  'view': Icons.visibility_outlined,
  'create_draft': Icons.edit_note_outlined,
  'submit': Icons.send_outlined,
  'download': Icons.download_outlined,
  'release': Icons.outbox_outlined,
  'receive_physical': Icons.qr_code_scanner_rounded,
  'report_physical_incident': Icons.report_problem_outlined,
  'resolve_physical_incident': Icons.fact_check_outlined,
  'redispatch_physical': Icons.local_shipping_outlined,
  'reissue_physical_qr': Icons.qr_code_2_rounded,
  'view_department_custody': Icons.inventory_2_outlined,
  'verify_signature_enrollment': Icons.verified_user_outlined,
  'manage_oic_designations': Icons.assignment_ind_outlined,
  'verify_oic_designations': Icons.verified_outlined,
};

/// Read-only preview of one employee's saved System Access.
class DocuTrackerEffectiveAccessPreviewCard extends StatelessWidget {
  const DocuTrackerEffectiveAccessPreviewCard({
    super.key,
    required this.employees,
    required this.selectedUserId,
    required this.documentType,
    required this.documentTypes,
    required this.documentTypeLabel,
    required this.roleLabel,
    required this.hasUnsavedChanges,
    required this.loading,
    required this.preview,
    required this.error,
    required this.onUserChanged,
    this.onUserCleared,
    this.onDocumentTypeChanged,
  });

  final List<EmployeeDirectoryEntry> employees;
  final String? selectedUserId;
  final String documentType;
  final List<String> documentTypes;
  final String Function(String value) documentTypeLabel;
  final String Function(String roleId) roleLabel;
  final bool hasUnsavedChanges;
  final bool loading;
  final DocuTrackerEffectiveAccessPreview? preview;
  final String? error;
  final ValueChanged<String> onUserChanged;
  final VoidCallback? onUserCleared;
  final ValueChanged<String>? onDocumentTypeChanged;

  EmployeeDirectoryEntry? get _selectedEmployee {
    final id = selectedUserId;
    if (id == null) return null;
    for (final entry in employees) {
      if (entry.id == id) return entry;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final selected = _selectedEmployee;
    final muted = DocuTrackerTokens.metaStyle(context);

    final isPhone = MediaQuery.sizeOf(context).width < 600;
    return Container(
      key: const ValueKey('effective-access-preview'),
      padding: EdgeInsets.all(isPhone ? 14 : 16),
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const _PreviewHeader(),
          const SizedBox(height: 12),
          LayoutBuilder(
            builder: (context, constraints) {
              final stacked = constraints.maxWidth < 500;
              final employee = _EmployeeAccessPicker(
                employees: employees,
                selectedUserId: employees.any((e) => e.id == selectedUserId)
                    ? selectedUserId
                    : null,
                roleLabel: roleLabel,
                onUserChanged: onUserChanged,
                onUserCleared: onUserCleared,
              );
              final documentTypeField = Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const _FieldLabel('Document type'),
                  const SizedBox(height: 6),
                  DocuTrackerSelectField<String>(
                    key: ValueKey('permission-document-type-$documentType'),
                    label: 'Document type',
                    externalLabel: true,
                    value: documentTypes.contains(documentType)
                        ? documentType
                        : '*',
                    options: [
                      for (final value in documentTypes)
                        DocuTrackerSelectOption(
                          value: value,
                          label: documentTypeLabel(value),
                          subtitle: value == '*'
                              ? 'Used when a type has no setting of its own'
                              : 'Only this document type',
                        ),
                    ],
                    onChanged: onDocumentTypeChanged,
                  ),
                ],
              );

              final selectors = stacked
                  ? Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        employee,
                        const SizedBox(height: 12),
                        documentTypeField,
                      ],
                    )
                  : Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(child: employee),
                        const SizedBox(width: 14),
                        Expanded(child: documentTypeField),
                      ],
                    );

              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  selectors,
                  if (selected != null) ...[
                    const SizedBox(height: 12),
                    _SelectedEmployeeSummary(
                      employee: selected,
                      roleLabel: roleLabel,
                      previewName: preview?.userName,
                      previewRole: preview?.userRole,
                    ),
                  ],
                ],
              );
            },
          ),
          if (hasUnsavedChanges) ...[
            const SizedBox(height: 10),
            Text(
              'Unsaved changes on this page are not included.',
              key: const ValueKey('effective-access-basis'),
              style: muted.copyWith(
                fontSize: 11.5,
                color: DocuTrackerTokens.brand,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
          const SizedBox(height: 12),
          _PermissionResultsSection(
            roleLabel: roleLabel,
            loading: loading,
            error: error,
            preview: preview,
            hasSelection: selectedUserId != null,
          ),
          if (!hasUnsavedChanges) ...[
            const SizedBox(height: 10),
            Text(
              'Shows the last saved settings.',
              key: const ValueKey('effective-access-basis'),
              style: muted.copyWith(fontSize: 11),
            ),
          ],
        ],
      ),
    );
  }
}

class _FieldLabel extends StatelessWidget {
  const _FieldLabel(this.text, {this.required = false});

  final String text;
  final bool required;

  @override
  Widget build(BuildContext context) {
    return RichText(
      text: TextSpan(
        style: TextStyle(
          fontSize: 12.5,
          fontWeight: FontWeight.w700,
          color: DocuTrackerTokens.textSecondaryOf(context),
          height: 1.2,
        ),
        children: [
          TextSpan(text: text),
          if (required)
            const TextSpan(
              text: ' *',
              style: TextStyle(color: Color(0xFFB91C1C)),
            ),
        ],
      ),
    );
  }
}

class _PreviewHeader extends StatelessWidget {
  const _PreviewHeader();

  @override
  Widget build(BuildContext context) {
    final primary = DocuTrackerTokens.textPrimaryOf(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 8,
          runSpacing: 6,
          children: [
            Text(
              'Check employee access',
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
                color: primary,
                height: 1.2,
              ),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: DocuTrackerTokens.brandSoftOf(context),
                borderRadius: BorderRadius.circular(999),
              ),
              child: Text(
                'View only',
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w700,
                  color: DocuTrackerTokens.toneOf(
                    context,
                    DocuTrackerTokens.brand,
                  ),
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _SelectedEmployeeSummary extends StatelessWidget {
  const _SelectedEmployeeSummary({
    required this.employee,
    required this.roleLabel,
    this.previewName,
    this.previewRole,
  });

  final EmployeeDirectoryEntry employee;
  final String Function(String roleId) roleLabel;
  final String? previewName;
  final String? previewRole;

  @override
  Widget build(BuildContext context) {
    final name = (previewName?.trim().isNotEmpty == true)
        ? previewName!.trim()
        : employee.fullName;
    final roleRaw = (previewRole?.trim().isNotEmpty == true)
        ? previewRole!.trim()
        : employee.roleId;
    final role = roleRaw == null || roleRaw.trim().isEmpty
        ? null
        : roleLabel(DocuTrackerRoles.normalize(roleRaw));
    final department = employee.departmentName?.trim();
    final position = employee.positionName?.trim();

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Wrap(
        spacing: 8,
        runSpacing: 6,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          _EmployeeAvatar(name: name, size: 24),
          if (role != null)
            _SummaryChip(icon: Icons.badge_outlined, label: role),
          if (department != null && department.isNotEmpty)
            _SummaryChip(icon: Icons.apartment_outlined, label: department),
          if (position != null && position.isNotEmpty)
            Text(
              position,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: DocuTrackerTokens.metaStyle(context).copyWith(
                fontSize: 11.5,
              ),
            ),
        ],
      ),
    );
  }
}

class _SummaryChip extends StatelessWidget {
  const _SummaryChip({required this.icon, required this.label});

  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.surfaceOf(context),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 13, color: muted),
          const SizedBox(width: 5),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w700,
                color: DocuTrackerTokens.textPrimaryOf(context),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _PermissionResultsSection extends StatelessWidget {
  const _PermissionResultsSection({
    required this.roleLabel,
    required this.loading,
    required this.error,
    required this.preview,
    required this.hasSelection,
  });

  final String Function(String roleId) roleLabel;
  final bool loading;
  final String? error;
  final DocuTrackerEffectiveAccessPreview? preview;
  final bool hasSelection;

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.metaStyle(context);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          'What this person can do',
          style: Theme.of(context).textTheme.titleSmall?.copyWith(
            fontSize: 14.5,
            fontWeight: FontWeight.w800,
            color: DocuTrackerTokens.textPrimaryOf(context),
          ),
        ),
        if (!hasSelection) ...[
          const SizedBox(height: 4),
          Text(
            'Choose an employee above to see what they can do.',
            style: muted,
          ),
        ],
        SizedBox(height: hasSelection ? 10 : 0),
        if (!hasSelection)
          const SizedBox.shrink()
        else if (loading)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 28),
            child: Center(
              child: SizedBox(
                width: 22,
                height: 22,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
          )
        else if (error != null)
          Text(error!, style: const TextStyle(color: Color(0xFFB91C1C)))
        else if (preview == null || preview!.actions.isEmpty)
          Text('No access preview was returned.', style: muted)
        else
          LayoutBuilder(
            builder: (context, constraints) {
              final width = constraints.maxWidth;
              final useTwoColumns = width >= 740;
              final border = DocuTrackerTokens.borderSubtleOf(context);
              if (!useTwoColumns) {
                return Container(
                  decoration: BoxDecoration(
                    color: DocuTrackerTokens.surfaceOf(context),
                    borderRadius: BorderRadius.circular(
                      DocuTrackerTokens.radiusSm,
                    ),
                    border: Border.all(color: border),
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      for (var i = 0; i < preview!.actions.length; i++) ...[
                        if (i > 0) Divider(height: 1, color: border),
                        _PermissionResultCard(
                          action: preview!.actions[i],
                          roleLabel: roleLabel,
                        ),
                      ],
                    ],
                  ),
                );
              }
              final half = (preview!.actions.length + 1) ~/ 2;
              final left = preview!.actions.sublist(0, half);
              final right = preview!.actions.sublist(half);
              Widget columnFrame(List<DocuTrackerEffectiveAccessAction> items) =>
                  Container(
                    decoration: BoxDecoration(
                      color: DocuTrackerTokens.surfaceOf(context),
                      borderRadius: BorderRadius.circular(
                        DocuTrackerTokens.radiusSm,
                      ),
                      border: Border.all(color: border),
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        for (var i = 0; i < items.length; i++) ...[
                          if (i > 0) Divider(height: 1, color: border),
                          _PermissionResultCard(
                            action: items[i],
                            roleLabel: roleLabel,
                          ),
                        ],
                      ],
                    ),
                  );
              return Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(child: columnFrame(left)),
                  const SizedBox(width: 12),
                  Expanded(child: columnFrame(right)),
                ],
              );
            },
          ),
      ],
    );
  }
}

class _PermissionResultCard extends StatefulWidget {
  const _PermissionResultCard({required this.action, required this.roleLabel});

  final DocuTrackerEffectiveAccessAction action;
  final String Function(String roleId) roleLabel;

  @override
  State<_PermissionResultCard> createState() => _PermissionResultCardState();
}

class _PermissionResultCardState extends State<_PermissionResultCard> {
  bool _showAllConditions = false;

  @override
  Widget build(BuildContext context) {
    final action = widget.action;
    final label = _actionLabels[action.action] ?? action.action;
    final outcomeLabel = switch (action.outcome) {
      'allowed' => 'Allowed',
      'blocked' => 'Not allowed',
      _ => 'Depends on document',
    };
    final outcomeColor = switch (action.outcome) {
      'allowed' => const Color(0xFF166534),
      'blocked' => const Color(0xFFB91C1C),
      _ => const Color(0xFFB45309),
    };
    final outcomeFill = switch (action.outcome) {
      'allowed' => const Color(0xFFDCFCE7),
      'blocked' => const Color(0xFFFEE2E2),
      _ => const Color(0xFFFEF3C7),
    };
    final outcomeIcon = switch (action.outcome) {
      'allowed' => Icons.check_circle_rounded,
      'blocked' => Icons.cancel_rounded,
      _ => Icons.info_rounded,
    };
    final matchedRole = action.matchedRoleId == null
        ? null
        : widget.roleLabel(DocuTrackerRoles.normalize(action.matchedRoleId));
    final source = switch (action.sourceKind) {
      'employee' => 'Individual rule',
      'role' => 'Role rule${matchedRole == null ? '' : ' ($matchedRole)'}',
      'administrator' => 'Administrator',
      _ => 'No rule set',
    };
    final tintBg = DocuTrackerTokens.tintOf(
      context,
      light: outcomeFill,
      accent: outcomeColor,
    );
    final tintFg = DocuTrackerTokens.toneOf(context, outcomeColor);

    final statusPill = Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: tintBg,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(outcomeIcon, size: 12.5, color: tintFg),
          const SizedBox(width: 4),
          Text(
            outcomeLabel,
            key: ValueKey('effective-access-${action.action}'),
            style: TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w800,
              color: tintFg,
            ),
          ),
        ],
      ),
    );

    final collapsibleConditions = action.conditions.isNotEmpty;
    final visibleConditions = collapsibleConditions && !_showAllConditions
        ? const <String>[]
        : action.conditions;
    final briefNote = action.outcome == 'conditional'
        ? _compactConditionalSummary(action.summary)
        : '';

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          LayoutBuilder(
            builder: (context, constraints) {
              final iconBox = Container(
                width: 26,
                height: 26,
                decoration: BoxDecoration(
                  color: tintBg,
                  borderRadius: BorderRadius.circular(7),
                ),
                child: Icon(
                  _actionIcons[action.action] ?? Icons.policy_outlined,
                  size: 14.5,
                  color: tintFg,
                ),
              );
              final titleBlock = Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    label,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: DocuTrackerTokens.textPrimaryOf(context),
                      height: 1.2,
                    ),
                  ),
                  const SizedBox(height: 1),
                  Text(
                    source,
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      color: DocuTrackerTokens.textMutedOf(context),
                      height: 1.2,
                    ),
                  ),
                ],
              );
              if (constraints.maxWidth < 260) {
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        iconBox,
                        const SizedBox(width: 9),
                        Expanded(child: titleBlock),
                      ],
                    ),
                    const SizedBox(height: 6),
                    statusPill,
                  ],
                );
              }
              return Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  iconBox,
                  const SizedBox(width: 9),
                  Expanded(child: titleBlock),
                  const SizedBox(width: 8),
                  statusPill,
                ],
              );
            },
          ),
          if (briefNote.isNotEmpty) ...[
            const SizedBox(height: 5),
            Padding(
              padding: const EdgeInsets.only(left: 35),
              child: Text(
                briefNote,
                maxLines: _showAllConditions ? null : 2,
                overflow: _showAllConditions
                    ? TextOverflow.visible
                    : TextOverflow.ellipsis,
                style: DocuTrackerTokens.metaStyle(
                  context,
                ).copyWith(height: 1.3, fontSize: 11.5),
              ),
            ),
          ],
          if (collapsibleConditions) ...[
            const SizedBox(height: 3),
            Padding(
              padding: const EdgeInsets.only(left: 35),
              child: InkWell(
                onTap: () =>
                    setState(() => _showAllConditions = !_showAllConditions),
                borderRadius: BorderRadius.circular(6),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 2),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        _showAllConditions
                            ? 'Hide details'
                            : action.conditions.length == 1
                            ? 'Show 1 rule'
                            : 'Show ${action.conditions.length} rules',
                        style: const TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.w700,
                          color: DocuTrackerTokens.brand,
                        ),
                      ),
                      const SizedBox(width: 2),
                      Icon(
                        _showAllConditions
                            ? Icons.expand_less_rounded
                            : Icons.expand_more_rounded,
                        size: 16,
                        color: DocuTrackerTokens.brand,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
          for (final condition in visibleConditions) ...[
            const SizedBox(height: 2),
            Padding(
              padding: const EdgeInsets.only(left: 39),
              child: Text(
                '• $condition',
                style: DocuTrackerTokens.metaStyle(
                  context,
                ).copyWith(fontSize: 11.5, height: 1.3),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

String _compactConditionalSummary(String raw) {
  var text = raw.trim();
  if (text.isEmpty) return '';
  text = text.replaceFirst(
    RegExp(r'^No [a-z-]+ rule is saved\.\s*', caseSensitive: false),
    '',
  );
  final firstPeriod = text.indexOf('. ');
  if (firstPeriod > 0 && firstPeriod < text.length - 2) {
    return text.substring(0, firstPeriod + 1);
  }
  return text;
}

class _EmployeeAccessPicker extends StatefulWidget {
  const _EmployeeAccessPicker({
    required this.employees,
    required this.selectedUserId,
    required this.roleLabel,
    required this.onUserChanged,
    this.onUserCleared,
  });

  final List<EmployeeDirectoryEntry> employees;
  final String? selectedUserId;
  final String Function(String roleId) roleLabel;
  final ValueChanged<String> onUserChanged;
  final VoidCallback? onUserCleared;

  @override
  State<_EmployeeAccessPicker> createState() => _EmployeeAccessPickerState();
}

class _EmployeeAccessPickerState extends State<_EmployeeAccessPicker> {
  final MenuController _menu = MenuController();
  final TextEditingController _search = TextEditingController();
  final FocusNode _searchFocus = FocusNode();

  @override
  void dispose() {
    _search.dispose();
    _searchFocus.dispose();
    super.dispose();
  }

  EmployeeDirectoryEntry? get _selected {
    final id = widget.selectedUserId;
    if (id == null) return null;
    for (final entry in widget.employees) {
      if (entry.id == id) return entry;
    }
    return null;
  }

  static const _maxVisible = 60;

  List<EmployeeDirectoryEntry> get _visible {
    final query = _search.text.trim().toLowerCase();
    final matches = query.isEmpty
        ? widget.employees
        : [
            for (final entry in widget.employees)
              if (_matches(entry, query)) entry,
          ];
    if (matches.length <= _maxVisible) return matches;
    return matches.take(_maxVisible).toList(growable: false);
  }

  bool get _resultsTruncated {
    final query = _search.text.trim().toLowerCase();
    if (query.isEmpty) return widget.employees.length > _maxVisible;
    var count = 0;
    for (final entry in widget.employees) {
      if (!_matches(entry, query)) continue;
      count++;
      if (count > _maxVisible) return true;
    }
    return false;
  }

  bool _matches(EmployeeDirectoryEntry entry, String query) {
    final haystack = [
      entry.fullName,
      if (entry.departmentName != null) entry.departmentName!,
      if (entry.positionName != null) entry.positionName!,
      if (entry.roleId != null) entry.roleId!,
    ].join(' ').toLowerCase();
    return haystack.contains(query);
  }

  void _toggle() {
    if (_menu.isOpen) {
      _menu.close();
    } else {
      _search.clear();
      _menu.open();
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _menu.isOpen) _searchFocus.requestFocus();
      });
    }
    setState(() {});
  }

  void _choose(String userId) {
    _menu.close();
    setState(() {});
    widget.onUserChanged(userId);
  }

  void _clear() {
    _menu.close();
    _search.clear();
    setState(() {});
    widget.onUserCleared?.call();
  }

  @override
  Widget build(BuildContext context) {
    final selected = _selected;
    final muted = DocuTrackerTokens.textMutedOf(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const _FieldLabel('Employee', required: true),
        const SizedBox(height: 6),
        LayoutBuilder(
          builder: (context, constraints) {
            final menuWidth = constraints.maxWidth.clamp(280.0, 640.0);
            return MenuAnchor(
              key: const ValueKey('effective-access-employee'),
              controller: _menu,
              alignmentOffset: const Offset(0, 6),
              crossAxisUnconstrained: false,
              style: MenuStyle(
                backgroundColor: WidgetStatePropertyAll(
                  DocuTrackerTokens.surfaceOf(context),
                ),
                surfaceTintColor: const WidgetStatePropertyAll(
                  Colors.transparent,
                ),
                elevation: const WidgetStatePropertyAll(10),
                maximumSize: WidgetStatePropertyAll(Size(menuWidth, 360)),
                padding: const WidgetStatePropertyAll(EdgeInsets.zero),
                shape: WidgetStatePropertyAll(
                  RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(
                      DocuTrackerTokens.radiusMd,
                    ),
                    side: BorderSide(
                      color: DocuTrackerTokens.borderSubtleOf(context),
                    ),
                  ),
                ),
              ),
              builder: (context, controller, child) {
                return Material(
                  color: DocuTrackerTokens.surfaceOf(context),
                  borderRadius: BorderRadius.circular(
                    DocuTrackerTokens.radiusMd,
                  ),
                  child: InkWell(
                    onTap: _toggle,
                    borderRadius: BorderRadius.circular(
                      DocuTrackerTokens.radiusMd,
                    ),
                    child: InputDecorator(
                      isEmpty: selected == null,
                      decoration:
                          DocuTrackerTokens.warmSearchDecoration(
                            context,
                            'Search by name, department, or position...',
                          ).copyWith(
                            suffixIcon: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                if (selected != null &&
                                    widget.onUserCleared != null)
                                  IconButton(
                                    key: const ValueKey(
                                      'effective-access-employee-clear',
                                    ),
                                    tooltip: 'Clear selected employee',
                                    visualDensity: VisualDensity.compact,
                                    constraints: const BoxConstraints(
                                      minWidth: 32,
                                      minHeight: 32,
                                    ),
                                    padding: EdgeInsets.zero,
                                    onPressed: _clear,
                                    icon: Icon(
                                      Icons.close_rounded,
                                      size: 17,
                                      color: muted,
                                    ),
                                  ),
                                Padding(
                                  padding: const EdgeInsets.only(right: 10),
                                  child: Icon(
                                    controller.isOpen
                                        ? Icons.expand_less_rounded
                                        : Icons.expand_more_rounded,
                                    color: controller.isOpen
                                        ? DocuTrackerTokens.brand
                                        : muted,
                                  ),
                                ),
                              ],
                            ),
                          ),
                      child: selected == null
                          ? const SizedBox(height: 20)
                          : Text(
                              selected.fullName,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.w700,
                                color: DocuTrackerTokens.textPrimaryOf(context),
                              ),
                            ),
                    ),
                  ),
                );
              },
              menuChildren: [
                SizedBox(
                  width: menuWidth,
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(10, 10, 10, 6),
                        child: TextField(
                          key: const ValueKey(
                            'effective-access-employee-search',
                          ),
                          controller: _search,
                          focusNode: _searchFocus,
                          decoration: DocuTrackerTokens.warmSearchDecoration(
                            context,
                            'Search by name, department, or position...',
                          ),
                          onChanged: (_) => setState(() {}),
                        ),
                      ),
                      if (widget.employees.isEmpty)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
                          child: Text(
                            'No employees loaded.',
                            style: DocuTrackerTokens.metaStyle(context),
                          ),
                        )
                      else if (_visible.isEmpty)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
                          child: Text(
                            'No matches.',
                            style: DocuTrackerTokens.metaStyle(context),
                          ),
                        )
                      else ...[
                        if (_resultsTruncated)
                          Padding(
                            padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
                            child: Text(
                              'Showing $_maxVisible matches. Type more to '
                              'narrow the list.',
                              style: DocuTrackerTokens.metaStyle(context),
                            ),
                          ),
                        SizedBox(
                          height: 280,
                          child: ListView.builder(
                            padding: const EdgeInsets.only(bottom: 8),
                            itemCount: _visible.length,
                            itemBuilder: (context, index) {
                              final entry = _visible[index];
                              return _EmployeePickerRow(
                                entry: entry,
                                selected: entry.id == widget.selectedUserId,
                                roleLabel: widget.roleLabel,
                                onTap: () => _choose(entry.id),
                              );
                            },
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            );
          },
        ),
      ],
    );
  }
}

class _EmployeePickerRow extends StatelessWidget {
  const _EmployeePickerRow({
    required this.entry,
    required this.selected,
    required this.roleLabel,
    required this.onTap,
  });

  final EmployeeDirectoryEntry entry;
  final bool selected;
  final String Function(String roleId) roleLabel;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final subtitle = [
      if (entry.departmentName?.trim().isNotEmpty == true)
        entry.departmentName!.trim(),
      if (entry.positionName?.trim().isNotEmpty == true)
        entry.positionName!.trim(),
    ].join(' · ');
    final badge = entry.departmentName?.trim().isNotEmpty == true
        ? entry.departmentName!.trim()
        : (entry.roleId?.trim().isNotEmpty == true
              ? roleLabel(DocuTrackerRoles.normalize(entry.roleId))
              : null);

    return Material(
      color: selected
          ? DocuTrackerTokens.brandSoftOf(context)
          : Colors.transparent,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
          child: Row(
            children: [
              _EmployeeAvatar(name: entry.fullName),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      entry.fullName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w700,
                        color: DocuTrackerTokens.textPrimaryOf(context),
                      ),
                    ),
                    if (subtitle.isNotEmpty) ...[
                      const SizedBox(height: 2),
                      Text(
                        subtitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: DocuTrackerTokens.metaStyle(context),
                      ),
                    ],
                  ],
                ),
              ),
              if (badge != null) ...[
                const SizedBox(width: 8),
                Container(
                  constraints: const BoxConstraints(maxWidth: 110),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: DocuTrackerTokens.insetOf(context),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    badge,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color: DocuTrackerTokens.textSecondaryOf(context),
                    ),
                  ),
                ),
              ],
              if (selected) ...[
                const SizedBox(width: 8),
                const Icon(
                  Icons.check_rounded,
                  size: 18,
                  color: DocuTrackerTokens.brand,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _EmployeeAvatar extends StatelessWidget {
  const _EmployeeAvatar({required this.name, this.size = 36});

  final String name;
  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: DocuTrackerTokens.brandSoftOf(context),
        shape: BoxShape.circle,
        border: Border.all(
          color: DocuTrackerTokens.highlightPeachBorderOf(context),
        ),
      ),
      child: Text(
        _initials(name),
        style: TextStyle(
          fontSize: size <= 26 ? 10 : 12,
          fontWeight: FontWeight.w800,
          color: DocuTrackerTokens.toneOf(context, DocuTrackerTokens.brand),
        ),
      ),
    );
  }
}

String _initials(String name) {
  final parts = name
      .trim()
      .split(RegExp(r'\s+'))
      .where((part) => part.isNotEmpty)
      .toList(growable: false);
  if (parts.isEmpty) return '?';
  if (parts.length == 1) {
    final value = parts.first;
    return value.substring(0, value.length >= 2 ? 2 : 1).toUpperCase();
  }
  return (parts.first[0] + parts.last[0]).toUpperCase();
}
