import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/features/dtr/management/employees/widgets/employee_dialog_parts.dart';
import 'package:hrms_plaridel/shared/widgets/hrms_date_picker.dart';
import 'package:hrms_plaridel/shared/widgets/skeleton_bone.dart';

class ReturnToServiceDialog extends StatefulWidget {
  const ReturnToServiceDialog({
    super.key,
    required this.employeeId,
    required this.name,
    required this.separationDate,
    this.employmentType,
  });
  final String employeeId;
  final String name;
  final DateTime separationDate;
  final String? employmentType;

  @override
  State<ReturnToServiceDialog> createState() => _ReturnToServiceDialogState();
}

class _ReturnToServiceDialogState extends State<ReturnToServiceDialog> {
  final _form = GlobalKey<FormState>();
  final _reason = TextEditingController();
  final _today = DateUtils.dateOnly(
    DateTime.now().toUtc().add(const Duration(hours: 8)),
  );
  late DateTime _returnedOn;
  List<Map<String, dynamic>> _departments = [],
      _positions = [],
      _shifts = [],
      _policies = [];
  String? _department, _position, _shift;
  String _policy = '';
  String? _error;
  bool _loading = true, _saving = false, _eligible = false;

  @override
  void initState() {
    super.initState();
    _returnedOn = _today;
    _load();
  }

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final results = await Future.wait(
        [
          '/api/departments',
          '/api/positions',
          '/api/shifts',
          '/api/attendance-policies',
        ].map(
          (path) => ApiClient.instance.get<List<dynamic>>(
            path,
            queryParameters: {'status': 'Active'},
          ),
        ),
      );
      List<Map<String, dynamic>> rows(int index) => (results[index].data ?? [])
          .map((row) => Map<String, dynamic>.from(row as Map))
          .where((row) => row['is_active'] != false)
          .toList();
      if (!mounted) return;
      setState(() {
        _departments = rows(0);
        _positions = rows(1);
        _shifts = rows(2);
        _policies = rows(3);
        _loading = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _error = 'Could not load assignment choices. Please retry.';
          _loading = false;
        });
      }
    }
  }

  String _date(DateTime value) =>
      '${value.year}-${value.month.toString().padLeft(2, '0')}-${value.day.toString().padLeft(2, '0')}';

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ApiClient.instance.post(
        '/api/employees/${widget.employeeId}/return-to-service',
        data: {
          'returned_on': _date(_returnedOn),
          'reason': _reason.text.trim(),
          'leave_credit_eligible': _eligible,
          'assignment': {
            'department_id': _department,
            'position_id': _position,
            'shift_id': _shift,
          },
          'attendance_policy_id': _policy.isEmpty ? null : _policy,
        },
      );
      if (mounted) Navigator.of(context).pop(true);
    } on DioException catch (error) {
      if (mounted) {
        setState(() {
          _error = error.response?.data is Map
              ? error.response!.data['error']?.toString()
              : null;
          _error ??=
              'Could not return employee to service. Check the connection and retry.';
          _saving = false;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _error = 'Could not return employee to service.';
          _saving = false;
        });
      }
    }
  }

  Widget _choice(
    String key,
    String label,
    String? value,
    List<Map<String, dynamic>> rows,
    ValueChanged<String?> onChanged, {
    String? emptyHint,
  }) {
    return DropdownButtonFormField<String>(
      key: Key(key),
      initialValue: value,
      isExpanded: true,
      decoration: employeeDialogInputDecoration(
        context,
        labelText: label,
        hintText: rows.isEmpty ? emptyHint : null,
      ),
      items: rows
          .map(
            (row) => DropdownMenuItem(
              value: row['id'].toString(),
              child: Text(
                row['name'].toString(),
                overflow: TextOverflow.ellipsis,
              ),
            ),
          )
          .toList(),
      onChanged: _saving ? null : onChanged,
      validator: (value) => value == null ? 'Select $label' : null,
    );
  }

  Future<void> _pickReturnDate() async {
    final first = DateUtils.dateOnly(
      widget.separationDate,
    ).add(const Duration(days: 1));
    if (first.isAfter(_today)) return;
    final date = await showHrmsDatePicker(
      context: context,
      initialDate: _returnedOn,
      firstDate: first,
      lastDate: _today,
      helpText: 'Return date',
    );
    if (date != null && mounted) setState(() => _returnedOn = date);
  }

  Widget _gap() => const SizedBox(height: 20);

  Widget _loadingSkeleton() => Column(
    children: [
      for (var i = 0; i < 4; i++)
        const Padding(
          padding: EdgeInsets.only(bottom: 12),
          child: SkeletonBone(height: 48, borderRadius: 8),
        ),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final mobile = employeeDialogIsMobile(context);
    final noCredits = [
      'job_order',
      'contract_of_service',
    ].contains(widget.employmentType);
    final positions = _positions
        .where((row) => row['department_id']?.toString() == _department)
        .toList();
    final secondary = AppTheme.dashTextSecondaryOf(context);

    final department = _choice(
      'return_department',
      'Department',
      _department,
      _departments,
      (value) => setState(() {
        _department = value;
        _position = null;
      }),
    );
    final position = KeyedSubtree(
      key: ValueKey(_department),
      child: _choice(
        'return_position',
        'Position',
        _position,
        positions,
        (value) => setState(() => _position = value),
        emptyHint: _department == null ? 'Choose a department first' : null,
      ),
    );
    final shift = _choice(
      'return_shift',
      'Shift',
      _shift,
      _shifts,
      (value) => setState(() => _shift = value),
    );
    final policy = DropdownButtonFormField<String>(
      initialValue: _policy,
      isExpanded: true,
      decoration: employeeDialogInputDecoration(
        context,
        labelText: 'Attendance policy',
      ),
      items: [
        const DropdownMenuItem(
          value: '',
          child: Text(
            'Use normal policy routing',
            overflow: TextOverflow.ellipsis,
          ),
        ),
        ..._policies.map(
          (row) => DropdownMenuItem(
            value: row['id'].toString(),
            child: Text(
              row['name'].toString(),
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ),
      ],
      onChanged: _saving
          ? null
          : (value) => setState(() => _policy = value ?? ''),
    );
    Widget pair(Widget a, Widget b) => mobile
        ? Column(children: [a, const SizedBox(height: 12), b])
        : Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: a),
              const SizedBox(width: 12),
              Expanded(child: b),
            ],
          );

    return PopScope(
      canPop: !_saving,
      child: Form(
        key: _form,
        child: EmployeeDialogShell(
          icon: Icons.person_add_alt_1_outlined,
          accent: const Color(0xFF2E7D32),
          title: 'Return to service',
          subtitle: 'Start a new service period with a new assignment.',
          onClose: _saving ? null : () => Navigator.of(context).pop(false),
          maxWidth: 560,
          body: [
            EmployeeDialogSummary(
              name: widget.name,
              details: [
                'Separated ${employeeDialogDate(widget.separationDate)}',
              ],
            ),
            const SizedBox(height: 16),
            const EmployeeDialogCallout(
              tone: EmployeeDialogTone.success,
              message:
                  'Login will be enabled. Previous employment and assignment '
                  'history and existing leave balances will remain.',
            ),
            if (_error != null) ...[
              const SizedBox(height: 12),
              EmployeeDialogCallout(
                tone: EmployeeDialogTone.error,
                message: _error,
              ),
            ],
            _gap(),
            if (_loading)
              _loadingSkeleton()
            else ...[
              if (_departments.isEmpty) ...[
                Align(
                  alignment: Alignment.centerLeft,
                  child: OutlinedButton.icon(
                    onPressed: _load,
                    icon: const Icon(Icons.refresh),
                    label: const Text('Retry loading choices'),
                  ),
                ),
                _gap(),
              ],
              const EmployeeDialogLabel('Return date'),
              EmployeeDialogDateField(
                value: _returnedOn,
                onTap: _saving ? null : _pickReturnDate,
              ),
              const SizedBox(height: 6),
              Text(
                'After ${employeeDialogDate(widget.separationDate)}, up to today.',
                style: TextStyle(color: secondary, fontSize: 12),
              ),
              _gap(),
              const EmployeeDialogLabel('New assignment'),
              pair(department, position),
              const SizedBox(height: 12),
              pair(shift, policy),
              _gap(),
              const EmployeeDialogLabel('Reason for return'),
              TextFormField(
                key: const Key('return_reason'),
                controller: _reason,
                enabled: !_saving,
                decoration: employeeDialogInputDecoration(
                  context,
                  hintText: 'e.g. Re-hired per appointment dated ...',
                ),
                minLines: 3,
                maxLines: 5,
                maxLength: 2000,
                validator: (value) => (value ?? '').trim().isEmpty
                    ? 'Reason is required'
                    : value!.trim().length < 5
                    ? 'Enter at least 5 characters'
                    : null,
              ),
              const SizedBox(height: 8),
              Material(
                color: AppTheme.dashMutedSurfaceOf(context),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                  side: BorderSide(color: AppTheme.dashHairlineOf(context)),
                ),
                child: CheckboxListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                  controlAffinity: ListTileControlAffinity.leading,
                  title: Text(
                    'Resume leave-credit accrual',
                    style: TextStyle(
                      color: noCredits
                          ? secondary
                          : AppTheme.dashTextPrimaryOf(context),
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  subtitle: Text(
                    noCredits
                        ? 'Not available for JO/COS employment.'
                        : 'Credits follow the applicable rules and service dates. Time away does not earn credits.',
                    style: TextStyle(color: secondary, fontSize: 12),
                  ),
                  value: _eligible,
                  onChanged: _saving || noCredits
                      ? null
                      : (value) => setState(() => _eligible = value ?? false),
                ),
              ),
            ],
          ],
          actions: [
            TextButton(
              onPressed: _saving
                  ? null
                  : () => Navigator.of(context).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: _saving || _loading ? null : _save,
              style: FilledButton.styleFrom(
                backgroundColor: const Color(0xFF2E7D32),
                foregroundColor: Colors.white,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8),
                ),
              ),
              child: Text(_saving ? 'Saving...' : 'Confirm return'),
            ),
          ],
        ),
      ),
    );
  }
}
