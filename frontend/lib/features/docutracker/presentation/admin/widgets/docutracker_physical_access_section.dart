import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

class DocuTrackerPhysicalAccessAction {
  const DocuTrackerPhysicalAccessAction(this.key, this.label, this.description);

  final String key;
  final String label;
  final String description;
}

const docuTrackerPhysicalAccessActions = <DocuTrackerPhysicalAccessAction>[
  DocuTrackerPhysicalAccessAction(
    'receive_physical',
    'Receive paper documents',
    'Confirm receiving a paper original assigned to this person or their office. Does not open the document list or approve it.',
  ),
  DocuTrackerPhysicalAccessAction(
    'report_physical_incident',
    'Report missing or damaged papers',
    'Report a missing, delayed, or disputed paper delivery they sent, hold, or can receive. Does not mark the paper as received.',
  ),
  DocuTrackerPhysicalAccessAction(
    'resolve_physical_incident',
    'Resolve paper delivery issues',
    'Investigate, cancel, mark a paper found, or allow a return within their office. Does not confirm possession.',
  ),
  DocuTrackerPhysicalAccessAction(
    'redispatch_physical',
    'Resend recovered papers',
    'Send a recovered paper again after an issue is resolved. Blocking this stops resending even if they can resolve issues.',
  ),
  DocuTrackerPhysicalAccessAction(
    'reissue_physical_qr',
    'Reprint QR tracking labels',
    'Print a new QR label for a pending paper they sent, created, or can receive. The old QR code stops working.',
  ),
  DocuTrackerPhysicalAccessAction(
    'view_department_custody',
    'View office paper tracker',
    'See paper deliveries for their office only. Does not show document contents, attachments, or signatures.',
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
    return Container(
      key: const Key('physical-custody-access'),
      padding: const EdgeInsets.all(14),
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Icon(
                Icons.inventory_2_outlined,
                size: 18,
                color: DocuTrackerTokens.brand,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Paper document handling',
                  style: DocuTrackerTokens.titleStyle(
                    context,
                  ).copyWith(fontSize: 15.5, fontWeight: FontWeight.w800),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            'Default follows normal sender and receiver rules. Allow or Block overrides that without skipping workflow or office checks, and is not proof of possession or approval.',
            style: DocuTrackerTokens.metaStyle(context),
          ),
          const SizedBox(height: 12),
          LayoutBuilder(
            builder: (context, constraints) {
              final twoCols = constraints.maxWidth >= 600;
              final tileWidth = twoCols
                  ? (constraints.maxWidth - 10) / 2
                  : constraints.maxWidth;
              return Wrap(
                spacing: 10,
                runSpacing: 10,
                children: [
                  for (final action in docuTrackerPhysicalAccessActions)
                    SizedBox(
                      width: tileWidth,
                      child: _PhysicalAccessRow(
                        action: action,
                        value: values[action.key],
                        enabled: enabled,
                        onChanged: (granted) => onChanged(action.key, granted),
                      ),
                    ),
                ],
              );
            },
          ),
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
    return Container(
      key: ValueKey('physical-access-${action.key}'),
      padding: const EdgeInsets.all(11),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            action.label,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w700,
              color: DocuTrackerTokens.textPrimaryOf(context),
            ),
          ),
          const SizedBox(height: 3),
          Text(
            action.description,
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
            style: DocuTrackerTokens.metaStyle(
              context,
            ).copyWith(fontSize: 11.5, height: 1.3),
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              ChoiceChip(
                visualDensity: VisualDensity.compact,
                label: const Text('Default', style: TextStyle(fontSize: 11.5)),
                selected: value == null,
                onSelected: enabled ? (_) => onChanged(null) : null,
              ),
              ChoiceChip(
                visualDensity: VisualDensity.compact,
                label: const Text('Allow', style: TextStyle(fontSize: 11.5)),
                selected: value == true,
                onSelected: enabled ? (_) => onChanged(true) : null,
              ),
              ChoiceChip(
                visualDensity: VisualDensity.compact,
                label: const Text('Block', style: TextStyle(fontSize: 11.5)),
                selected: value == false,
                onSelected: enabled ? (_) => onChanged(false) : null,
              ),
            ],
          ),
        ],
      ),
    );
  }
}
