import 'package:flutter/material.dart';
import 'package:hrms_plaridel/core/api/user_facing_api_error.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/features/dtr/management/employees/data/employment_status_options.dart';
import 'package:hrms_plaridel/shared/widgets/skeleton_bone.dart';

/// Opens the dialog where admins add, rename and enable or disable the
/// reasons offered when ending employment. Resolves when it closes.
Future<void> showSeparationReasonsDialog(BuildContext context) =>
    showDialog<void>(
      context: context,
      builder: (_) => const SeparationReasonsDialog(),
    );

class SeparationReasonsDialog extends StatefulWidget {
  const SeparationReasonsDialog({super.key});

  @override
  State<SeparationReasonsDialog> createState() =>
      _SeparationReasonsDialogState();
}

class _SeparationReasonsDialogState extends State<SeparationReasonsDialog> {
  final _label = TextEditingController();
  bool _allowsReturn = true;
  bool _loading = true;
  bool _saving = false;
  String? _loadError;
  String? _labelError;
  final Set<String> _busy = {};

  List<EmploymentStatusOption> get _reasons =>
      EmploymentStatusCatalog.all.where((s) => s.isSeparation).toList();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _label.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _loadError = null;
    });
    try {
      await EmploymentStatusCatalog.refresh();
      if (mounted) setState(() => _loading = false);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _loadError = userFacingApiError(error);
      });
    }
  }

  void _showMessage(String text) => ScaffoldMessenger.maybeOf(
    context,
  )?.showSnackBar(SnackBar(content: Text(text)));

  Future<void> _add() async {
    final label = _label.text.trim().replaceAll(RegExp(r'\s+'), ' ');
    final error = label.isEmpty
        ? 'Reason name is required'
        : label.length < 2 || label.length > 60
        ? 'Use 2 to 60 characters'
        : null;
    setState(() => _labelError = error);
    if (error != null) return;
    setState(() => _saving = true);
    try {
      await EmploymentStatusCatalog.addSeparationReason(
        label: label,
        allowsReturn: _allowsReturn,
      );
      if (!mounted) return;
      _label.clear();
      setState(() => _allowsReturn = true);
    } catch (error) {
      if (mounted) setState(() => _labelError = userFacingApiError(error));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _update(String code, Map<String, dynamic> changes) async {
    setState(() => _busy.add(code));
    try {
      await EmploymentStatusCatalog.updateSeparationReason(code, changes);
    } catch (error) {
      _showMessage('Could not update the reason. ${userFacingApiError(error)}');
    } finally {
      if (mounted) setState(() => _busy.remove(code));
    }
  }

  Future<void> _rename(EmploymentStatusOption reason) async {
    final label = await showDialog<String>(
      context: context,
      builder: (_) => _RenameReasonDialog(initial: reason.label),
    );
    final trimmed = label?.trim().replaceAll(RegExp(r'\s+'), ' ') ?? '';
    if (trimmed.length < 2 || trimmed == reason.label) return;
    await _update(reason.code, {'label': trimmed});
  }

  @override
  Widget build(BuildContext context) {
    final mobile = MediaQuery.sizeOf(context).width < 600;
    return Dialog(
      backgroundColor: AppTheme.dashPanelOf(context),
      surfaceTintColor: Colors.transparent,
      insetPadding: EdgeInsets.symmetric(
        horizontal: mobile ? 12 : 40,
        vertical: 24,
      ),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      clipBehavior: Clip.antiAlias,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 560, maxHeight: 720),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _buildHeader(),
            Divider(height: 1, color: AppTheme.dashHairlineOf(context)),
            Flexible(
              child: SingleChildScrollView(
                padding: EdgeInsets.all(mobile ? 16 : 24),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _buildAddForm(mobile),
                    const SizedBox(height: 24),
                    _buildList(),
                  ],
                ),
              ),
            ),
            Divider(height: 1, color: AppTheme.dashHairlineOf(context)),
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 12, 24, 12),
              child: Align(
                alignment: Alignment.centerRight,
                child: OutlinedButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: const Text('Done'),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildHeader() => Padding(
    padding: const EdgeInsets.fromLTRB(24, 18, 12, 16),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 40,
          height: 40,
          decoration: BoxDecoration(
            color: AppTheme.primaryNavy.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(10),
          ),
          child: const Icon(Icons.rule_rounded, color: AppTheme.primaryNavy),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Separation reasons',
                style: TextStyle(
                  color: AppTheme.dashTextPrimaryOf(context),
                  fontSize: 20,
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                'Choices shown when ending employment. Hidden reasons stay on '
                'employees who already have them.',
                style: TextStyle(
                  color: AppTheme.dashTextSecondaryOf(context),
                  fontSize: 13,
                  height: 1.35,
                ),
              ),
            ],
          ),
        ),
        const SizedBox(width: 8),
        IconButton(
          tooltip: 'Close',
          onPressed: () => Navigator.of(context).pop(),
          icon: Icon(
            Icons.close_rounded,
            color: AppTheme.dashTextSecondaryOf(context),
          ),
        ),
      ],
    ),
  );

  Widget _sectionLabel(String text, {Widget? trailing}) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Row(
      children: [
        Expanded(
          child: Text(
            text,
            style: TextStyle(
              color: AppTheme.dashTextPrimaryOf(context),
              fontSize: 14,
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
        ?trailing,
      ],
    ),
  );

  Widget _buildAddForm(bool mobile) {
    final field = TextField(
      key: const Key('separation_reason_label'),
      controller: _label,
      enabled: !_saving,
      maxLength: 60,
      textCapitalization: TextCapitalization.sentences,
      decoration: AppTheme.dashInputDecoration(
        context,
        labelText: 'Reason name',
        hintText: 'e.g. Dropped from the rolls',
        radius: 8,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: 14,
          vertical: 12,
        ),
      ).copyWith(errorText: _labelError, counterText: ''),
      onSubmitted: (_) => _add(),
    );
    final button = FilledButton.icon(
      onPressed: _saving ? null : _add,
      icon: _saving
          ? const SizedBox(
              width: 16,
              height: 16,
              child: CircularProgressIndicator(strokeWidth: 2),
            )
          : const Icon(Icons.add_rounded, size: 20),
      label: const Text('Add'),
      style: FilledButton.styleFrom(
        minimumSize: const Size(96, 46),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      ),
    );
    return Material(
      color: AppTheme.dashMutedSurfaceOf(context),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: AppTheme.dashHairlineOf(context)),
      ),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _sectionLabel('Add a reason'),
            if (mobile)
              field
            else
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(child: field),
                  const SizedBox(width: 12),
                  button,
                ],
              ),
            const SizedBox(height: 4),
            CheckboxListTile(
              key: const Key('separation_reason_allows_return'),
              contentPadding: EdgeInsets.zero,
              dense: true,
              controlAffinity: ListTileControlAffinity.leading,
              value: _allowsReturn,
              onChanged: _saving
                  ? null
                  : (v) => setState(() => _allowsReturn = v ?? true),
              title: Text(
                'Employee can return to service',
                style: TextStyle(
                  color: AppTheme.dashTextPrimaryOf(context),
                  fontSize: 14,
                ),
              ),
              subtitle: Text(
                'Untick for final reasons such as Deceased.',
                style: TextStyle(
                  color: AppTheme.dashTextSecondaryOf(context),
                  fontSize: 12,
                ),
              ),
            ),
            if (mobile) ...[const SizedBox(height: 8), button],
          ],
        ),
      ),
    );
  }

  Widget _badge(String text, Color color, IconData icon) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
    decoration: BoxDecoration(
      color: color.withValues(alpha: 0.12),
      borderRadius: BorderRadius.circular(999),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 13, color: color),
        const SizedBox(width: 4),
        Flexible(
          child: Text(
            text,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: color,
              fontSize: 12,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      ],
    ),
  );

  Widget _buildList() {
    if (_loading) {
      return Column(
        children: [
          for (var i = 0; i < 4; i++)
            const Padding(
              padding: EdgeInsets.only(bottom: 8),
              child: SkeletonBone(height: 60, borderRadius: 10),
            ),
        ],
      );
    }
    if (_loadError != null) {
      return Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: AppTheme.dashHairlineOf(context)),
        ),
        child: Column(
          children: [
            Icon(
              Icons.cloud_off_rounded,
              color: AppTheme.dashTextSecondaryOf(context),
            ),
            const SizedBox(height: 8),
            Text(
              _loadError!,
              textAlign: TextAlign.center,
              style: TextStyle(color: AppTheme.dashTextSecondaryOf(context)),
            ),
            const SizedBox(height: 12),
            OutlinedButton.icon(
              onPressed: _load,
              icon: const Icon(Icons.refresh),
              label: const Text('Retry'),
            ),
          ],
        ),
      );
    }
    final reasons = _reasons;
    final hidden = reasons.where((r) => !r.isEnabled).length;
    final dark = AppTheme.dashIsDark(context);
    final finalColor = dark ? const Color(0xFFEF9A9A) : const Color(0xFFC62828);
    final returnColor = dark
        ? const Color(0xFFA5D6A7)
        : const Color(0xFF2E7D32);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _sectionLabel(
          'Reasons (${reasons.length})',
          trailing: hidden == 0
              ? null
              : Text(
                  '$hidden hidden',
                  style: TextStyle(
                    color: AppTheme.dashTextSecondaryOf(context),
                    fontSize: 12,
                  ),
                ),
        ),
        if (reasons.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 16),
            child: Text(
              'No reasons yet. Add the first one above.',
              textAlign: TextAlign.center,
              style: TextStyle(color: AppTheme.dashTextSecondaryOf(context)),
            ),
          ),
        for (final reason in reasons)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: _buildReasonRow(reason, finalColor, returnColor),
          ),
      ],
    );
  }

  Widget _buildReasonRow(
    EmploymentStatusOption reason,
    Color finalColor,
    Color returnColor,
  ) {
    final busy = _busy.contains(reason.code);
    final secondary = AppTheme.dashTextSecondaryOf(context);
    return AnimatedOpacity(
      duration: const Duration(milliseconds: 150),
      opacity: reason.isEnabled ? 1 : 0.6,
      child: Container(
        padding: const EdgeInsets.fromLTRB(14, 10, 6, 10),
        decoration: BoxDecoration(
          color: reason.isEnabled
              ? AppTheme.dashPanelOf(context)
              : AppTheme.dashMutedSurfaceOf(context),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: AppTheme.dashHairlineOf(context)),
        ),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    reason.label,
                    style: TextStyle(
                      color: AppTheme.dashTextPrimaryOf(context),
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    children: [
                      reason.allowsReturn
                          ? _badge(
                              'Can return',
                              returnColor,
                              Icons.replay_rounded,
                            )
                          : _badge(
                              'Final, no return',
                              finalColor,
                              Icons.block_rounded,
                            ),
                      if (!reason.isEnabled)
                        _badge(
                          'Hidden',
                          secondary,
                          Icons.visibility_off_outlined,
                        ),
                    ],
                  ),
                ],
              ),
            ),
            IconButton(
              tooltip: 'Rename ${reason.label}',
              onPressed: busy ? null : () => _rename(reason),
              icon: Icon(Icons.edit_outlined, color: secondary),
            ),
            Tooltip(
              message: reason.isEnabled
                  ? 'Hide ${reason.label}'
                  : 'Show ${reason.label}',
              child: Switch(
                key: Key('separation_reason_enabled_${reason.code}'),
                value: reason.isEnabled,
                onChanged: busy
                    ? null
                    : (v) => _update(reason.code, {'is_enabled': v}),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RenameReasonDialog extends StatefulWidget {
  const _RenameReasonDialog({required this.initial});
  final String initial;

  @override
  State<_RenameReasonDialog> createState() => _RenameReasonDialogState();
}

class _RenameReasonDialogState extends State<_RenameReasonDialog> {
  late final _controller = TextEditingController(text: widget.initial);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Rename reason'),
    content: TextField(
      key: const Key('separation_reason_rename'),
      controller: _controller,
      autofocus: true,
      maxLength: 60,
      decoration: const InputDecoration(labelText: 'Reason name'),
      onSubmitted: (v) => Navigator.of(context).pop(v),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.of(context).pop(),
        child: const Text('Cancel'),
      ),
      FilledButton(
        onPressed: () => Navigator.of(context).pop(_controller.text),
        child: const Text('Save'),
      ),
    ],
  );
}
