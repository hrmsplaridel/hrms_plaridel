import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/core/api/user_facing_api_error.dart';
import 'package:hrms_plaridel/features/dtr/reports/data/dtr_share.dart';

import 'package:hrms_plaridel/features/dtr/leave/utils/leave_card_import_workbook.dart';

export 'package:hrms_plaridel/features/dtr/leave/utils/leave_card_import_workbook.dart'
    show paperCardImportHeader;

const _paperCardExample =
    '24,2026-01-01,2026-01-01,Balance forward,,,,40.500,,,,50.000,\n'
    '24,2026-01-01,2026-01-31,Monthly earning,1.250,,,41.750,1.250,,,51.250,\n'
    '24,2026-03-09,2026-03-11,Vacation leave,,3.000,,38.750,,,,51.250,3';

class AdminLeaveOpeningImportDialog extends StatefulWidget {
  const AdminLeaveOpeningImportDialog({super.key, this.onSavingChanged});
  final ValueChanged<bool>? onSavingChanged;
  @override
  State<AdminLeaveOpeningImportDialog> createState() => _OpeningImportState();
}

class _OpeningImportState extends State<AdminLeaveOpeningImportDialog> {
  final _csv = TextEditingController();
  List<Map<String, dynamic>> _employees = [];
  List<Map<String, dynamic>> _lineErrors = [];
  bool _busy = false, _valid = false, _confirmed = false;
  String? _error;
  @override
  void dispose() {
    _csv.dispose();
    super.dispose();
  }

  void _changed() => setState(() {
    _employees = [];
    _lineErrors = [];
    _valid = false;
    _confirmed = false;
    _error = null;
  });

  void _setBusy(bool value) {
    setState(() => _busy = value);
    widget.onSavingChanged?.call(value);
  }

  Future<void> _upload() async {
    if (_busy) return;
    _setBusy(true);
    try {
      final result = await FilePicker.platform.pickFiles(
        type: FileType.custom,
        allowedExtensions: const ['csv', 'xlsx'],
        withData: true,
      );
      if (!mounted || result == null) return;
      final file = result.files.single;
      if (file.size > 262144 || file.bytes == null) {
        throw const FormatException(
          'Use a CSV or Excel file no larger than 256 KB.',
        );
      }
      _csv.text = file.name.toLowerCase().endsWith('.xlsx')
          ? leaveCardCsvFromXlsx(file.bytes!)
          : utf8.decode(file.bytes!).replaceFirst('\uFEFF', '');
      _changed();
    } catch (error) {
      if (mounted) {
        setState(
          () => _error = error is FormatException
              ? error.message
              : userFacingApiError(error),
        );
      }
    } finally {
      if (mounted) _setBusy(false);
    }
  }

  Future<void> _template() async {
    if (_busy) return;
    _setBusy(true);
    try {
      await saveOrDownloadFile(
        Uint8List.fromList(buildLeaveCardImportTemplate()),
        'leave-card-import.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
    } catch (error) {
      if (mounted) {
        setState(() => _error = userFacingApiError(error));
      }
    } finally {
      if (mounted) _setBusy(false);
    }
  }

  static List<Map<String, dynamic>> _maps(Object? value) => value is List
      ? value.map((r) => Map<String, dynamic>.from(r as Map)).toList()
      : <Map<String, dynamic>>[];

  Future<void> _request({bool commit = false}) async {
    if (_busy || (commit && (!_valid || !_confirmed))) return;
    final header = _csv.text
        .replaceFirst('\uFEFF', '')
        .split(RegExp(r'\r?\n'))
        .first
        .trim()
        .toLowerCase();
    if (header != paperCardImportHeader) {
      setState(
        () => _error =
            'Use the leave card template: the first row must be the column names shown above.',
      );
      return;
    }
    _setBusy(true);
    setState(() => _error = null);
    try {
      final response = await ApiClient.instance.post<Map<String, dynamic>>(
        '/api/leave/admin/opening-balances/import',
        data: {
          'csv': _csv.text,
          'mode': commit ? 'import' : 'preview',
          'confirmed': commit && _confirmed,
        },
      );
      if (!mounted) return;
      final data = response.data!;
      if (commit) {
        final count = (data['imported'] as num?)?.toInt() ?? 0;
        final lines = (data['history_imported'] as num?)?.toInt() ?? 0;
        final messenger = ScaffoldMessenger.maybeOf(context);
        _setBusy(false);
        Navigator.of(context).pop(true);
        messenger?.showSnackBar(
          SnackBar(
            content: Text(
              'Imported $count opening balance${count == 1 ? '' : 's'} and '
              '$lines leave card line${lines == 1 ? '' : 's'}.',
            ),
          ),
        );
        return;
      }
      setState(() {
        _employees = _maps(data['employees']);
        _lineErrors = _maps(data['line_errors']);
        _valid = data['valid'] == true && _employees.isNotEmpty;
        _confirmed = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _valid = false;
        _confirmed = false;
        _error = userFacingApiError(error);
        if (error is DioException && error.response?.data is Map) {
          final data = error.response!.data as Map;
          if (data['employees'] is List) _employees = _maps(data['employees']);
          if (data['line_errors'] is List) {
            _lineErrors = _maps(data['line_errors']);
          }
        }
      });
    } finally {
      if (mounted && _busy) _setBusy(false);
    }
  }

  int get _dataRows {
    final lines = _csv.text
        .split(RegExp(r'\r?\n'))
        .where((l) => l.trim().isNotEmpty)
        .length;
    return lines > 0 ? lines - 1 : 0;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final errors = _employees.where((r) => r['error'] != null).length;
    return PopScope(
      canPop: !_busy,
      child: Dialog(
        insetPadding: const EdgeInsets.all(16),
        clipBehavior: Clip.antiAlias,
        child: SizedBox(
          width: 900,
          height: math.min(740, MediaQuery.sizeOf(context).height - 64),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 8, 12),
                child: Row(
                  children: [
                    Icon(Icons.upload_file, color: scheme.primary),
                    const SizedBox(width: 12),
                    const Expanded(
                      child: Text(
                        'Import opening balances',
                        style: TextStyle(
                          fontSize: 20,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    IconButton(
                      tooltip: 'Close',
                      onPressed: _busy
                          ? null
                          : () => Navigator.of(context).pop(false),
                      icon: const Icon(Icons.close),
                    ),
                  ],
                ),
              ),
              const Divider(height: 1),
              Expanded(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(20),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        'Copy each employee’s paper leave card into the Excel template (or a UTF-8 CSV), one row per card line, up to 200 employees. '
                        'The system checks every balance, and the last line becomes the opening balance. '
                        'For an employee whose balance is already recorded, the card is added as history only.',
                        style: TextStyle(color: scheme.onSurfaceVariant),
                      ),
                      const SizedBox(height: 16),
                      Wrap(
                        spacing: 12,
                        runSpacing: 8,
                        children: [
                          OutlinedButton.icon(
                            onPressed: _busy ? null : _template,
                            icon: const Icon(Icons.download),
                            label: const Text('Download template'),
                          ),
                          OutlinedButton.icon(
                            onPressed: _busy ? null : _upload,
                            icon: const Icon(Icons.upload_file),
                            label: const Text('Upload CSV or Excel'),
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),
                      _formatGuide(scheme),
                      const SizedBox(height: 16),
                      TextField(
                        key: const ValueKey('opening-import-csv'),
                        controller: _csv,
                        enabled: !_busy,
                        minLines: 5,
                        maxLines: 8,
                        maxLength: 262144,
                        onChanged: (_) => _changed(),
                        style: const TextStyle(
                          fontFamily: 'monospace',
                          fontSize: 13,
                          height: 1.4,
                        ),
                        decoration: InputDecoration(
                          labelText: 'Leave card data (CSV)',
                          alignLabelWithHint: true,
                          hintText:
                              '$paperCardImportHeader\n$_paperCardExample',
                          border: const OutlineInputBorder(),
                          counterText: '',
                          helperText: '$_dataRows card lines · max 3000',
                        ),
                      ),
                      if (_error != null) ...[
                        const SizedBox(height: 12),
                        _banner(
                          scheme.errorContainer,
                          scheme.onErrorContainer,
                          Icons.error_outline,
                          _error!,
                        ),
                      ],
                      if (_employees.isNotEmpty) ...[
                        const SizedBox(height: 16),
                        _banner(
                          _valid
                              ? scheme.primaryContainer
                              : scheme.errorContainer,
                          _valid
                              ? scheme.onPrimaryContainer
                              : scheme.onErrorContainer,
                          _valid
                              ? Icons.check_circle_outline
                              : Icons.warning_amber_rounded,
                          _valid
                              ? '${_employees.length} employee leave card${_employees.length == 1 ? '' : 's'} ready to import. No changes saved yet.'
                              : '$errors of ${_employees.length} employees need fixes. No changes saved.',
                        ),
                        const SizedBox(height: 8),
                        ..._employees.map((row) => _employeeCard(row, scheme)),
                      ],
                      if (_lineErrors.isNotEmpty) ...[
                        const SizedBox(height: 12),
                        const Text(
                          'Lines to fix',
                          style: TextStyle(fontWeight: FontWeight.w700),
                        ),
                        ..._lineErrors.map(
                          (row) => _lineErrorText(row, scheme),
                        ),
                      ],
                      const SizedBox(height: 8),
                      CheckboxListTile(
                        contentPadding: EdgeInsets.zero,
                        controlAffinity: ListTileControlAffinity.leading,
                        value: _confirmed,
                        onChanged: _busy || !_valid
                            ? null
                            : (value) =>
                                  setState(() => _confirmed = value == true),
                        title: const Text(
                          'I checked every line against the employee’s paper leave card.',
                        ),
                        subtitle: const Text(
                          'The whole file is saved together. If any card fails, nothing is imported.',
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const Divider(height: 1),
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 16,
                  vertical: 12,
                ),
                child: Wrap(
                  alignment: WrapAlignment.end,
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    TextButton(
                      onPressed: _busy
                          ? null
                          : () => Navigator.of(context).pop(false),
                      child: const Text('Cancel'),
                    ),
                    OutlinedButton(
                      onPressed: _busy || _csv.text.trim().isEmpty
                          ? null
                          : () => _request(),
                      child: const Text('Validate preview'),
                    ),
                    FilledButton(
                      onPressed: _busy || !_valid || !_confirmed
                          ? null
                          : () => _request(commit: true),
                      child: Text(_busy ? 'Processing…' : 'Import leave cards'),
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

  Widget _formatGuide(ColorScheme scheme) {
    Widget item(String label, String text) => Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Text.rich(
        TextSpan(
          children: [
            TextSpan(
              text: '$label: ',
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
            TextSpan(text: text),
          ],
        ),
        style: const TextStyle(fontSize: 13),
      ),
    );
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: scheme.outlineVariant),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Columns', style: TextStyle(fontWeight: FontWeight.w600)),
          const SizedBox(height: 4),
          const SelectableText(
            paperCardImportHeader,
            style: TextStyle(fontFamily: 'monospace', fontSize: 12),
          ),
          item(
            'First line',
            'the balance forward: only the VL and SL balance columns. If you only know the final balance, this one line (dated the cutoff) is enough.',
          ),
          item(
            'Each later line',
            'earned and used days (up to 3 decimals) and the balance after it. Balance must equal previous + earned − used.',
          ),
          item(
            'Last line',
            'ends on the cutoff, the last day of a completed month. Its balances become the opening balance.',
          ),
          item(
            'Qualifying leave days',
            'on Vacation/Forced Leave lines only: the days that count toward the 5-day mandatory leave.',
          ),
        ],
      ),
    );
  }

  Widget _banner(Color bg, Color fg, IconData icon, String text) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
    decoration: BoxDecoration(
      color: bg,
      borderRadius: BorderRadius.circular(8),
    ),
    child: Row(
      children: [
        Icon(icon, color: fg, size: 20),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            text,
            style: TextStyle(color: fg, fontWeight: FontWeight.w600),
          ),
        ),
      ],
    ),
  );

  Widget _employeeCard(Map<String, dynamic> row, ColorScheme scheme) {
    final error = row['error'];
    final color = error == null ? scheme.primary : scheme.error;
    final name = (row['employee_name'] ?? '').toString();
    final lines = (row['lines'] as num?)?.toInt() ?? 0;
    final mode = switch (row['mode']) {
      'history' => 'Adds history to the recorded balance',
      'opening' => 'New opening balance',
      _ => null,
    };
    return Container(
      key: ValueKey('opening-import-employee-${row['employee_number']}'),
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: color.withValues(alpha: 0.4)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            error == null ? Icons.check_circle : Icons.error_outline,
            color: color,
            size: 20,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '#${row['employee_number']}${name.isEmpty ? '' : ' · $name'}${mode == null ? '' : ' · $mode'}',
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 2),
                Text(
                  'Cutoff ${row['cutoff_date']} · VL ${row['vacation_leave_days']} · SL ${row['sick_leave_days']}'
                  ' · Mandatory leave used ${row['qualifying_leave_days']} · $lines line${lines == 1 ? '' : 's'}',
                ),
                if (error != null) ...[
                  const SizedBox(height: 2),
                  Text(error.toString(), style: TextStyle(color: scheme.error)),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _lineErrorText(
    Map<String, dynamic> row,
    ColorScheme scheme,
  ) => Padding(
    padding: const EdgeInsets.only(top: 6),
    child: Text(
      'Line ${row['row']} · #${row['employee_number']} · ${row['particulars'] ?? ''}: ${row['error']}',
      style: TextStyle(color: scheme.error, fontSize: 13),
    ),
  );
}
