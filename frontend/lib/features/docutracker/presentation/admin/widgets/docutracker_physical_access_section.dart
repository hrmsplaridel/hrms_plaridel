import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

class DocuTrackerPhysicalAccessAction {
  const DocuTrackerPhysicalAccessAction(
    this.key,
    this.label,
    this.description,
    this.icon,
  );

  final String key;
  final String label;
  final String description;
  final IconData icon;
}

const docuTrackerPhysicalAccessActions = <DocuTrackerPhysicalAccessAction>[
  DocuTrackerPhysicalAccessAction(
    'receive_physical',
    'Receive paper documents',
    'Confirm receiving assigned paper originals.',
    Icons.qr_code_scanner_rounded,
  ),
  DocuTrackerPhysicalAccessAction(
    'report_physical_incident',
    'Report missing or damaged papers',
    'Report missing, delayed, or disputed papers.',
    Icons.report_problem_outlined,
  ),
  DocuTrackerPhysicalAccessAction(
    'resolve_physical_incident',
    'Resolve paper delivery issues',
    'Investigate and resolve office delivery issues.',
    Icons.fact_check_outlined,
  ),
  DocuTrackerPhysicalAccessAction(
    'redispatch_physical',
    'Resend recovered papers',
    'Resend a paper after issue resolution.',
    Icons.local_shipping_outlined,
  ),
  DocuTrackerPhysicalAccessAction(
    'reissue_physical_qr',
    'Reprint QR tracking labels',
    'Reprint a QR label (revokes the old one).',
    Icons.qr_code_2_rounded,
  ),
  DocuTrackerPhysicalAccessAction(
    'view_department_custody',
    'View office paper tracker',
    'View paper deliveries for their office.',
    Icons.inventory_2_outlined,
  ),
];

/// Tri-state physical custody controls. Null keeps the existing relationship.
class DocuTrackerPhysicalAccessSection extends StatelessWidget {
  const DocuTrackerPhysicalAccessSection({
    super.key,
    required this.values,
    required this.onChanged,
    this.enabled = true,
  });

  final Map<String, bool?> values;
  final void Function(String action, bool? granted) onChanged;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final dividerColor = DocuTrackerTokens.borderSubtleOf(context);
    return Container(
      key: const Key('physical-custody-access'),
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 13, 16, 11),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(
                      Icons.inventory_2_outlined,
                      size: 16,
                      color: DocuTrackerTokens.textMutedOf(context),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Paper document handling',
                        style: DocuTrackerTokens.titleStyle(
                          context,
                        ).copyWith(fontSize: 14, fontWeight: FontWeight.w800),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 2),
                Text(
                  'Default uses normal routing; Allow/Block is not proof of possession or approval.',
                  style: DocuTrackerTokens.metaStyle(
                    context,
                  ).copyWith(fontSize: 12),
                ),
              ],
            ),
          ),
          for (final action in docuTrackerPhysicalAccessActions) ...[
            Divider(height: 1, color: dividerColor),
            _PhysicalAccessRow(
              action: action,
              value: values[action.key],
              enabled: enabled,
              onChanged: (granted) => onChanged(action.key, granted),
            ),
          ],
        ],
      ),
    );
  }
}

class _PhysicalAccessRow extends StatelessWidget {
  const _PhysicalAccessRow({
    required this.action,
    required this.value,
    required this.enabled,
    required this.onChanged,
  });

  final DocuTrackerPhysicalAccessAction action;
  final bool? value;
  final bool enabled;
  final ValueChanged<bool?> onChanged;

  @override
  Widget build(BuildContext context) {
    final isAllow = value == true;
    final isBlock = value == false;
    final iconColor = isAllow
        ? DocuTrackerTokens.toneOf(context, const Color(0xFF166534))
        : isBlock
        ? DocuTrackerTokens.toneOf(context, const Color(0xFFB91C1C))
        : DocuTrackerTokens.textMutedOf(context);
    final iconBg = isAllow
        ? DocuTrackerTokens.tintOf(
            context,
            light: const Color(0xFFDCFCE7),
            accent: const Color(0xFF166534),
          )
        : isBlock
        ? DocuTrackerTokens.tintOf(
            context,
            light: const Color(0xFFFEE2E2),
            accent: const Color(0xFFB91C1C),
          )
        : DocuTrackerTokens.canvasOf(context);

    final iconBox = Container(
      width: 32,
      height: 32,
      decoration: BoxDecoration(
        color: iconBg,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Icon(action.icon, size: 16, color: iconColor),
    );

    final details = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          action.label,
          style: TextStyle(
            fontSize: 13.5,
            fontWeight: FontWeight.w700,
            color: DocuTrackerTokens.textPrimaryOf(context),
          ),
        ),
        const SizedBox(height: 1),
        Text(
          action.description,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: DocuTrackerTokens.metaStyle(
            context,
          ).copyWith(fontSize: 12, height: 1.3),
        ),
      ],
    );

    final controls = Wrap(
      spacing: 4,
      runSpacing: 4,
      children: [
        ChoiceChip(
          visualDensity: VisualDensity.compact,
          materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
          showCheckmark: false,
          label: const Text('Default', style: TextStyle(fontSize: 11.5)),
          selected: value == null,
          onSelected: enabled ? (_) => onChanged(null) : null,
        ),
        ChoiceChip(
          visualDensity: VisualDensity.compact,
          materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
          showCheckmark: false,
          label: const Text('Allow', style: TextStyle(fontSize: 11.5)),
          selected: value == true,
          selectedColor: DocuTrackerTokens.tintOf(
            context,
            light: const Color(0xFFDCFCE7),
            accent: const Color(0xFF166534),
          ),
          onSelected: enabled ? (_) => onChanged(true) : null,
        ),
        ChoiceChip(
          visualDensity: VisualDensity.compact,
          materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
          showCheckmark: false,
          label: const Text('Block', style: TextStyle(fontSize: 11.5)),
          selected: value == false,
          selectedColor: DocuTrackerTokens.tintOf(
            context,
            light: const Color(0xFFFEE2E2),
            accent: const Color(0xFFB91C1C),
          ),
          onSelected: enabled ? (_) => onChanged(false) : null,
        ),
      ],
    );

    return Padding(
      key: ValueKey('physical-access-${action.key}'),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final stacked = constraints.maxWidth < 470;
          if (stacked) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    iconBox,
                    const SizedBox(width: 11),
                    Expanded(child: details),
                  ],
                ),
                const SizedBox(height: 8),
                Padding(
                  padding: const EdgeInsets.only(left: 43),
                  child: controls,
                ),
              ],
            );
          }
          return Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              iconBox,
              const SizedBox(width: 11),
              Expanded(child: details),
              const SizedBox(width: 12),
              controls,
            ],
          );
        },
      ),
    );
  }
}
