import 'package:flutter/material.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/features/dtr/management/employees/data/employment_status_options.dart';
import 'package:hrms_plaridel/features/dtr/management/employees/widgets/employee_dialog_parts.dart';
import 'package:hrms_plaridel/features/dtr/management/employees/widgets/separation_reasons_dialog.dart';
import 'package:hrms_plaridel/shared/widgets/hrms_date_picker.dart';

class EndEmploymentDecision {
  const EndEmploymentDecision({required this.status, required this.lastDay});
  final String status;
  final DateTime lastDay;
}

/// Asks for the separation reason and last day of service. Returns null when
/// cancelled. Reasons come from [EmploymentStatusCatalog].
Future<EndEmploymentDecision?> showEndEmploymentDialog(
  BuildContext context, {
  required String employeeName,
  String? subtitle,
  DateTime? dateHired,
}) => showDialog<EndEmploymentDecision>(
  context: context,
  builder: (_) => EndEmploymentDialog(
    employeeName: employeeName,
    subtitle: subtitle,
    dateHired: dateHired,
  ),
);

class EndEmploymentDialog extends StatefulWidget {
  const EndEmploymentDialog({
    super.key,
    required this.employeeName,
    this.subtitle,
    this.dateHired,
  });

  final String employeeName;
  final String? subtitle;
  final DateTime? dateHired;

  @override
  State<EndEmploymentDialog> createState() => _EndEmploymentDialogState();
}

class _EndEmploymentDialogState extends State<EndEmploymentDialog> {
  static const _danger = Color(0xFFD32F2F);

  late List<EmploymentStatusOption> _reasons =
      EmploymentStatusCatalog.selectableSeparationReasons();
  late String? _status = _reasons.isEmpty ? null : _reasons.first.code;
  DateTime? _lastDay;

  DateTime get _today {
    final now = DateTime.now();
    return DateTime(now.year, now.month, now.day);
  }

  EmploymentStatusOption? get _selected {
    for (final r in _reasons) {
      if (r.code == _status) return r;
    }
    return null;
  }

  Future<void> _manageReasons() async {
    await showSeparationReasonsDialog(context);
    if (!mounted) return;
    final next = EmploymentStatusCatalog.selectableSeparationReasons();
    setState(() {
      _reasons = next;
      if (!next.any((r) => r.code == _status)) {
        _status = next.isEmpty ? null : next.first.code;
      }
    });
  }

  Future<void> _pickLastDay() async {
    final hired = widget.dateHired;
    final hiredDay = hired == null
        ? null
        : DateTime(hired.year, hired.month, hired.day);
    final firstDate = hiredDay != null && hiredDay.isAfter(DateTime(1900))
        ? hiredDay
        : DateTime(1900);
    if (firstDate.isAfter(_today)) return;
    final picked = await showHrmsDatePicker(
      context: context,
      initialDate: _lastDay ?? _today,
      firstDate: firstDate,
      lastDate: _today,
      helpText: 'Last day of service',
    );
    if (picked != null && mounted) setState(() => _lastDay = picked);
  }

  @override
  Widget build(BuildContext context) {
    final canConfirm = _status != null && _lastDay != null;
    final hired = widget.dateHired;
    return EmployeeDialogShell(
      icon: Icons.person_off_outlined,
      accent: _danger,
      title: 'End employment',
      subtitle: 'Record why and when this employee leaves.',
      onClose: () => Navigator.of(context).pop(),
      maxWidth: 480,
      body: [
        EmployeeDialogSummary(
          name: widget.employeeName,
          details: [
            widget.subtitle ?? '',
            if (hired != null) 'Hired ${employeeDialogDate(hired)}',
          ],
        ),
        const SizedBox(height: 20),
        _buildReasonField(),
        const SizedBox(height: 20),
        const EmployeeDialogLabel('Last day of service'),
        EmployeeDialogDateField(
          key: const Key('end_employment_last_day'),
          value: _lastDay,
          onTap: _pickLastDay,
        ),
        const SizedBox(height: 20),
        const EmployeeDialogCallout(
          tone: EmployeeDialogTone.warning,
          title: 'What happens',
          points: [
            'Login will be disabled.',
            'Assignments end on the last day of service.',
            'Earlier attendance and leave history are kept.',
          ],
        ),
      ],
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton.icon(
          key: const Key('end_employment_confirm'),
          onPressed: canConfirm
              ? () => Navigator.of(context).pop(
                  EndEmploymentDecision(status: _status!, lastDay: _lastDay!),
                )
              : null,
          icon: const Icon(Icons.event_busy_outlined, size: 18),
          label: const Text('End employment'),
          style: FilledButton.styleFrom(
            backgroundColor: _danger,
            foregroundColor: Colors.white,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(8),
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildReasonField() {
    final selected = _selected;
    final dark = AppTheme.dashIsDark(context);
    final noteColor = selected == null || selected.allowsReturn
        ? AppTheme.dashTextSecondaryOf(context)
        : (dark ? const Color(0xFFEF9A9A) : const Color(0xFFC62828));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        EmployeeDialogLabel(
          'Reason',
          trailing: TextButton.icon(
            onPressed: _manageReasons,
            style: TextButton.styleFrom(
              visualDensity: VisualDensity.compact,
              padding: const EdgeInsets.symmetric(horizontal: 8),
            ),
            icon: const Icon(Icons.tune_rounded, size: 16),
            label: const Text('Manage reasons'),
          ),
        ),
        // Rebuilt when the reason list changes so the value stays valid.
        KeyedSubtree(
          key: ValueKey(_reasons.map((r) => '${r.code}:${r.label}').join('|')),
          child: DropdownButtonFormField<String>(
            key: const Key('end_employment_reason'),
            initialValue: _status,
            isExpanded: true,
            decoration: employeeDialogInputDecoration(
              context,
              hintText: 'Select a reason',
            ),
            items: [
              for (final reason in _reasons)
                DropdownMenuItem(value: reason.code, child: Text(reason.label)),
            ],
            onChanged: (value) => setState(() => _status = value),
          ),
        ),
        if (selected != null) ...[
          const SizedBox(height: 8),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(
                selected.allowsReturn
                    ? Icons.replay_rounded
                    : Icons.block_rounded,
                size: 16,
                color: noteColor,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  selected.allowsReturn
                      ? 'The employee can return to service later.'
                      : 'Final: the employee cannot return to service or be reactivated.',
                  style: TextStyle(color: noteColor, fontSize: 12.5),
                ),
              ),
            ],
          ),
        ],
      ],
    );
  }
}
