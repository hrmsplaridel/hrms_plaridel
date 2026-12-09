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

  void _showMessage(String text) =>
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(text)));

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
    return AlertDialog(
      insetPadding: EdgeInsets.symmetric(
        horizontal: mobile ? 12 : 40,
        vertical: 24,
      ),
      title: const Text('Separation reasons'),
      content: SizedBox(
        width: 520,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Reasons offered when ending employment. Turn a reason off to '
              'hide it from new separations; employees who already have it keep it.',
              style: TextStyle(
                color: AppTheme.dashTextSecondaryOf(context),
                fontSize: AppTheme.smallSize,
              ),
            ),
            const SizedBox(height: 16),
            _buildAddForm(mobile),
            const SizedBox(height: 16),
            Flexible(child: _buildList()),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Close'),
        ),
      ],
    );
  }

  Widget _buildAddForm(bool mobile) {
    final field = TextField(
      key: const Key('separation_reason_label'),
      controller: _label,
      enabled: !_saving,
      maxLength: 60,
      decoration: InputDecoration(
        labelText: 'New reason',
        errorText: _labelError,
        counterText: '',
      ),
      onSubmitted: (_) => _add(),
    );
    final button = FilledButton(
      onPressed: _saving ? null : _add,
      child: const Text('Add'),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (mobile) ...[
          field,
          const SizedBox(height: 8),
        ] else
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: field),
              const SizedBox(width: 12),
              Padding(padding: const EdgeInsets.only(top: 8), child: button),
            ],
          ),
        CheckboxListTile(
          key: const Key('separation_reason_allows_return'),
          contentPadding: EdgeInsets.zero,
          controlAffinity: ListTileControlAffinity.leading,
          value: _allowsReturn,
          onChanged: _saving
              ? null
              : (v) => setState(() => _allowsReturn = v ?? true),
          title: const Text('Employee can return to service'),
        ),
        if (mobile) button,
      ],
    );
  }

  Widget _buildList() {
    if (_loading) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < 4; i++)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 8),
              child: SkeletonBone(height: 40),
            ),
        ],
      );
    }
    if (_loadError != null) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(_loadError!, textAlign: TextAlign.center),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: _load,
            icon: const Icon(Icons.refresh),
            label: const Text('Retry'),
          ),
        ],
      );
    }
    final reasons = _reasons;
    if (reasons.isEmpty) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 16),
        child: Text('No reasons yet. Add the first one above.'),
      );
    }
    return ListView.separated(
      shrinkWrap: true,
      itemCount: reasons.length,
      separatorBuilder: (_, _) =>
          Divider(height: 1, color: AppTheme.dashHairlineOf(context)),
      itemBuilder: (context, index) {
        final reason = reasons[index];
        final busy = _busy.contains(reason.code);
        final notes = [
          if (!reason.allowsReturn) 'Final, no return',
          if (!reason.isEnabled) 'Hidden',
        ];
        return ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(
            reason.label,
            style: TextStyle(
              color: reason.isEnabled
                  ? AppTheme.dashTextPrimaryOf(context)
                  : AppTheme.dashTextSecondaryOf(context),
            ),
          ),
          subtitle: notes.isEmpty ? null : Text(notes.join(' · ')),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              IconButton(
                tooltip: 'Rename ${reason.label}',
                onPressed: busy ? null : () => _rename(reason),
                icon: const Icon(Icons.edit_outlined),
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
        );
      },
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
