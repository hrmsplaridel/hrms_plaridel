import 'package:flutter/material.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';

/// Shared pieces for the employee lifecycle dialogs (end employment, return
/// to service, separation reasons) so they look the same.

const _months = [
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

/// "Dec 9, 2026".
String employeeDialogDate(DateTime d) =>
    '${_months[d.month - 1]} ${d.day}, ${d.year}';

bool employeeDialogIsMobile(BuildContext context) =>
    MediaQuery.sizeOf(context).width < 600;

/// Panel dialog with an icon header, scrollable body and footer actions.
class EmployeeDialogShell extends StatelessWidget {
  const EmployeeDialogShell({
    super.key,
    required this.icon,
    required this.accent,
    required this.title,
    required this.subtitle,
    required this.body,
    required this.actions,
    this.onClose,
    this.maxWidth = 520,
  });

  final IconData icon;
  final Color accent;
  final String title;
  final String subtitle;
  final List<Widget> body;
  final List<Widget> actions;

  /// Null disables the close button (e.g. while saving).
  final VoidCallback? onClose;
  final double maxWidth;

  @override
  Widget build(BuildContext context) {
    final mobile = employeeDialogIsMobile(context);
    final pad = mobile ? 16.0 : 24.0;
    final hairline = AppTheme.dashHairlineOf(context);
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
        constraints: BoxConstraints(maxWidth: maxWidth),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 18, 12, 16),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: accent.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Icon(icon, color: accent),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          title,
                          style: TextStyle(
                            color: AppTheme.dashTextPrimaryOf(context),
                            fontSize: 20,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          subtitle,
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
                    onPressed: onClose,
                    icon: Icon(
                      Icons.close_rounded,
                      color: AppTheme.dashTextSecondaryOf(context),
                    ),
                  ),
                ],
              ),
            ),
            Divider(height: 1, color: hairline),
            Flexible(
              child: SingleChildScrollView(
                padding: EdgeInsets.all(pad),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: body,
                ),
              ),
            ),
            Divider(height: 1, color: hairline),
            Padding(
              padding: EdgeInsets.fromLTRB(pad, 12, pad, 12),
              child: Wrap(
                alignment: WrapAlignment.end,
                spacing: 8,
                runSpacing: 8,
                children: actions,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Bold label above a field, with an optional action on the right.
class EmployeeDialogLabel extends StatelessWidget {
  const EmployeeDialogLabel(this.text, {super.key, this.trailing});
  final String text;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 8),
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
}

/// Initials avatar with the employee's name and up to two detail lines.
class EmployeeDialogSummary extends StatelessWidget {
  const EmployeeDialogSummary({
    super.key,
    required this.name,
    this.details = const [],
  });
  final String name;
  final List<String> details;

  String get _initials {
    final parts = name
        .trim()
        .split(RegExp(r'\s+'))
        .where((p) => p.isNotEmpty)
        .toList();
    if (parts.isEmpty) return '?';
    final last = parts.length > 1 ? parts.last[0] : '';
    return (parts.first[0] + last).toUpperCase();
  }

  @override
  Widget build(BuildContext context) {
    final secondary = AppTheme.dashTextSecondaryOf(context);
    final lines = details.where((d) => d.trim().isNotEmpty).toList();
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppTheme.dashMutedSurfaceOf(context),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.dashHairlineOf(context)),
      ),
      child: Row(
        children: [
          CircleAvatar(
            radius: 22,
            backgroundColor: AppTheme.primaryNavy.withValues(alpha: 0.15),
            child: Text(
              _initials,
              style: TextStyle(
                color: AppTheme.dashIsDark(context)
                    ? AppTheme.primaryNavyLight
                    : AppTheme.primaryNavyDark,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: AppTheme.dashTextPrimaryOf(context),
                    fontSize: 15,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                for (final (i, line) in lines.indexed) ...[
                  const SizedBox(height: 2),
                  Text(
                    line,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: secondary,
                      fontSize: i == 0 ? 13 : 12,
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

/// Tappable field that shows a picked date or a placeholder.
class EmployeeDialogDateField extends StatelessWidget {
  const EmployeeDialogDateField({
    super.key,
    required this.value,
    required this.onTap,
    this.placeholder = 'Select a date',
  });
  final DateTime? value;
  final VoidCallback? onTap;
  final String placeholder;

  @override
  Widget build(BuildContext context) {
    final day = value;
    final secondary = AppTheme.dashTextSecondaryOf(context);
    return Material(
      color: AppTheme.dashInputFillOf(context),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(color: AppTheme.dashInputBorderOf(context)),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
          child: Row(
            children: [
              Icon(
                Icons.event_outlined,
                size: 20,
                color: day == null ? secondary : AppTheme.primaryNavy,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  day == null ? placeholder : employeeDialogDate(day),
                  style: TextStyle(
                    fontSize: 15,
                    color: day == null
                        ? secondary
                        : AppTheme.dashTextPrimaryOf(context),
                    fontWeight: day == null ? FontWeight.w400 : FontWeight.w600,
                  ),
                ),
              ),
              Icon(Icons.arrow_drop_down_rounded, color: secondary),
            ],
          ),
        ),
      ),
    );
  }
}

enum EmployeeDialogTone { info, warning, success, error }

/// Tinted box with an icon, a title and short lines or a message.
class EmployeeDialogCallout extends StatelessWidget {
  const EmployeeDialogCallout({
    super.key,
    required this.tone,
    this.title,
    this.points = const [],
    this.message,
  });
  final EmployeeDialogTone tone;
  final String? title;
  final List<String> points;
  final String? message;

  @override
  Widget build(BuildContext context) {
    final dark = AppTheme.dashIsDark(context);
    final (Color base, Color text, IconData icon) = switch (tone) {
      EmployeeDialogTone.warning => (
        const Color(0xFFFFB300),
        dark ? const Color(0xFFFFCC80) : const Color(0xFF8A4B00),
        Icons.info_outline_rounded,
      ),
      EmployeeDialogTone.success => (
        const Color(0xFF43A047),
        dark ? const Color(0xFFA5D6A7) : const Color(0xFF1B5E20),
        Icons.check_circle_outline_rounded,
      ),
      EmployeeDialogTone.error => (
        const Color(0xFFE53935),
        dark ? const Color(0xFFEF9A9A) : const Color(0xFFB71C1C),
        Icons.error_outline_rounded,
      ),
      EmployeeDialogTone.info => (
        const Color(0xFF1E88E5),
        dark ? const Color(0xFF90CAF9) : const Color(0xFF0D47A1),
        Icons.info_outline_rounded,
      ),
    };
    final body = TextStyle(
      color: AppTheme.dashTextPrimaryOf(context),
      fontSize: 13,
      height: 1.35,
    );
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: base.withValues(alpha: dark ? 0.12 : 0.1),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: base.withValues(alpha: 0.35)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 20, color: text),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (title != null) ...[
                  Text(
                    title!,
                    style: TextStyle(
                      color: text,
                      fontWeight: FontWeight.w700,
                      fontSize: 13.5,
                    ),
                  ),
                  const SizedBox(height: 4),
                ],
                if (message != null) Text(message!, style: body),
                for (final point in points)
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Text('•  $point', style: body),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

InputDecoration employeeDialogInputDecoration(
  BuildContext context, {
  String? labelText,
  String? hintText,
}) => AppTheme.dashInputDecoration(
  context,
  labelText: labelText,
  hintText: hintText,
  radius: 8,
  contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
);
