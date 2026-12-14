import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/core/api/user_facing_api_error.dart';
import 'package:hrms_plaridel/features/dtr/reports/data/dtr_share.dart';

const openingBalanceImportHeader =
    'employee_number,cutoff_date,sick_leave_days,vacation_leave_days,qualifying_leave_days,reason';

class AdminLeaveOpeningImportDialog extends StatefulWidget {
  const AdminLeaveOpeningImportDialog({super.key, this.onSavingChanged});
  final ValueChanged<bool>? onSavingChanged;
  @override
  State<AdminLeaveOpeningImportDialog> createState() => _OpeningImportState();
}

class _OpeningImportState extends State<AdminLeaveOpeningImportDialog> {
  final _csv = TextEditingController();
  List<Map<String, dynamic>> _rows = [];
  bool _busy = false, _valid = false, _confirmed = false;
  String? _error;
  @override
  void dispose() {
    _csv.dispose();
    super.dispose();
  }

  void _changed() => setState(() {
    _rows = [];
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
        allowedExtensions: const ['csv'],
        withData: true,
      );
      if (!mounted || result == null) return;
      final file = result.files.single;
      if (file.size > 262144 || file.bytes == null) {
        throw const FormatException(
          'Use a UTF-8 CSV file no larger than 256 KB.',
        );
      }
      final text = utf8.decode(file.bytes!);
      _csv.text = text.replaceFirst('\uFEFF', '');
      _changed();
    } catch (error) {
      if (mounted) {
        setState(
          () => _error = error is FormatException
              ? 'Use a valid UTF-8 CSV file no larger than 256 KB.'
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
        Uint8List.fromList(utf8.encode('$openingBalanceImportHeader\r\n')),
        'opening-leave-balances.csv',
        'text/csv;charset=utf-8',
      );
    } catch (error) {
      if (mounted) {
        setState(() => _error = userFacingApiError(error));
      }
    } finally {
      if (mounted) _setBusy(false);
    }
  }

  Future<void> _request({bool commit = false}) async {
    if (_busy || (commit && (!_valid || !_confirmed))) return;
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
        final messenger = ScaffoldMessenger.maybeOf(context);
        _setBusy(false);
        Navigator.of(context).pop(true);
        messenger?.showSnackBar(
          SnackBar(
            content: Text(
              'Imported opening balances for $count employee${count == 1 ? '' : 's'}.',
            ),
          ),
        );
        return;
      }
      setState(() {
        _rows = (data['rows'] as List)
            .map((r) => Map<String, dynamic>.from(r as Map))
            .toList();
        _valid = data['valid'] == true && _rows.isNotEmpty;
        _confirmed = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _valid = false;
        _confirmed = false;
        _error = userFacingApiError(error);
        if (error is DioException && error.response?.data is Map) {
          final rows = error.response!.data['rows'];
          if (rows is List) {
            _rows = rows
                .map((r) => Map<String, dynamic>.from(r as Map))
                .toList();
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
    final errors = _rows.where((r) => r['error'] != null).length;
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
                        'Upload or paste a UTF-8 CSV with up to 200 employees (256 KB). Match by employee number, not biometric ID. Existing opening balances cannot be overwritten.',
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
                            label: const Text('Upload CSV'),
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
                          labelText: 'CSV content',
                          alignLabelWithHint: true,
                          hintText:
                              '$openingBalanceImportHeader\n2,2026-11-30,10.000,9.250,0,Leave card',
                          border: const OutlineInputBorder(),
                          counterText: '',
                          helperText: '$_dataRows data rows · max 200',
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
                      if (_rows.isNotEmpty) ...[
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
                              ? '${_rows.length} employees ready to import. No changes saved yet.'
                              : '$errors of ${_rows.length} rows need fixes. No changes saved.',
                        ),
                        const SizedBox(height: 8),
                        ..._rows.map((row) => _rowCard(row, scheme, theme)),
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
                          'I verified every balance and historical usage against the HR source through each cutoff.',
                        ),
                        subtitle: const Text(
                          'The whole batch is saved together. If any row fails, no employee balance is imported.',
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
                      child: Text(_busy ? 'Processing…' : 'Import balances'),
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
          const Text(
            'Required columns',
            style: TextStyle(fontWeight: FontWeight.w600),
          ),
          const SizedBox(height: 4),
          const SelectableText(
            openingBalanceImportHeader,
            style: TextStyle(fontFamily: 'monospace', fontSize: 12),
          ),
          item('Cutoff', 'YYYY-MM-DD, the last day of a completed month.'),
          item(
            'SL / VL',
            'verified available days, not additional credits (up to 3 decimals).',
          ),
          item(
            'Qualifying leave days',
            'verified Vacation/Forced Leave used from January 1 (or hire date) through the cutoff; enter 0 only if verified.',
          ),
          item('Reason', 'HR leave-card/source reference.'),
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

  Widget _rowCard(
    Map<String, dynamic> row,
    ColorScheme scheme,
    ThemeData theme,
  ) {
    final error = row['error'];
    final color = error == null ? scheme.primary : scheme.error;
    final name = (row['employee_name'] ?? '').toString();
    final reason = (row['reason'] ?? '').toString();
    return Container(
      key: ValueKey('opening-import-row-${row['row']}'),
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
                  'Row ${row['row']} · #${row['employee_number']}${name.isEmpty ? '' : ' · $name'}',
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 2),
                Text(
                  '${error ?? 'Cutoff ${row['cutoff_date']} · SL ${row['sick_leave_days']} · VL ${row['vacation_leave_days']} · Historical usage ${row['qualifying_leave_days']} days'}',
                  style: TextStyle(color: error == null ? null : scheme.error),
                ),
                if (reason.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    'Source: $reason',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}
