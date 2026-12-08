import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

class DocuTrackerPhysicalAccessAction {
  const DocuTrackerPhysicalAccessAction(
    this.key,
    this.label,
    this.description,
  );

  final String key;
  final String label;
  final String description;
}

const docuTrackerPhysicalAccessActions = <DocuTrackerPhysicalAccessAction>[
  DocuTrackerPhysicalAccessAction(
    'receive_physical',
    'Receive Physical Documents',
    'Confirm an original already assigned to this person or to their destination department. This does not open the document list or approve the workflow.',
  ),
  DocuTrackerPhysicalAccessAction(
    'report_physical_incident',
    'Report Custody Incidents',
    'Report a problem on a handoff this person sent, holds, or is allowed to receive. Reporting does not receive the original.',
  ),
  DocuTrackerPhysicalAccessAction(
    'resolve_physical_incident',
    'Resolve Custody Incidents',
    'Investigate, cancel, record found, or authorize a return inside the person\'s current sending or destination department. This does not confirm possession.',
  ),
  DocuTrackerPhysicalAccessAction(
    'redispatch_physical',
    'Authorize Redispatch',
    'Send a replacement handoff after recovery authority is already established. Resolve permission alone does not redispatch when this action is denied.',
  ),
  DocuTrackerPhysicalAccessAction(
    'reissue_physical_qr',
    'Reissue QR Labels',
    'Replace the label for one awaiting handoff this person sent, created, or is designated to receive. The previous token is revoked.',
  ),
  DocuTrackerPhysicalAccessAction(
    'view_department_custody',
    'View Department Custody',
    'List handoffs for the person\'s current department. This does not include document bodies, attachments, or signatures, and a missing rule leaves the report closed.',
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
      padding: const EdgeInsets.all(16),
      decoration: DocuTrackerTokens.cardDecoration(context: context),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Physical custody',
            style: DocuTrackerTokens.titleStyle(context).copyWith(
              fontSize: 18,
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            'Relationship keeps today\'s handoff rules. Allow and Deny are explicit. '
            'An allow is not proof that this person can receive or resolve every document. '
            'Administrator status does not add these actions.',
            style: DocuTrackerTokens.metaStyle(context),
          ),
          const SizedBox(height: 12),
          for (final action in docuTrackerPhysicalAccessActions) ...[
            _PhysicalAccessRow(
              action: action,
              value: values[action.key],
              enabled: enabled,
              onChanged: (granted) => onChanged(action.key, granted),
            ),
            const SizedBox(height: 10),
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
    return Column(
      key: ValueKey('physical-access-${action.key}'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          action.label,
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 2),
        Text(action.description, style: DocuTrackerTokens.metaStyle(context)),
        const SizedBox(height: 6),
        Wrap(
          spacing: 8,
          runSpacing: 6,
          children: [
            ChoiceChip(
              label: const Text('Relationship'),
              selected: value == null,
              onSelected: enabled ? (_) => onChanged(null) : null,
            ),
            ChoiceChip(
              label: const Text('Explicit allow'),
              selected: value == true,
              onSelected: enabled ? (_) => onChanged(true) : null,
            ),
            ChoiceChip(
              label: const Text('Explicit deny'),
              selected: value == false,
              onSelected: enabled ? (_) => onChanged(false) : null,
            ),
          ],
        ),
      ],
    );
  }
}
