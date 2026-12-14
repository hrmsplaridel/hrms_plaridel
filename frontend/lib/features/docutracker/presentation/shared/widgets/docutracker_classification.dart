import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_classification.dart';

class DocuTrackerClassificationSelector extends StatelessWidget {
  const DocuTrackerClassificationSelector({
    super.key,
    required this.value,
    required this.onChanged,
    this.minimum = DocumentClassification.public,
  });

  final DocumentClassification value;
  final ValueChanged<DocumentClassification>? onChanged;
  final DocumentClassification minimum;

  @override
  Widget build(BuildContext context) {
    return DropdownButtonFormField<DocumentClassification>(
      initialValue: value,
      isExpanded: true,
      decoration: InputDecoration(
        labelText: 'Classification',
        helperText: value.description,
        helperMaxLines: 2,
        isDense: true,
      ),
      items: [
        for (final level in DocumentClassification.values)
          if (level.index >= minimum.index)
            DropdownMenuItem(value: level, child: Text(level.label)),
      ],
      onChanged: onChanged == null
          ? null
          : (level) {
              if (level != null) onChanged!(level);
            },
    );
  }
}

class DocuTrackerClassificationLabel extends StatelessWidget {
  const DocuTrackerClassificationLabel(this.classification, {super.key});

  final DocumentClassification classification;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final icon = switch (classification) {
      DocumentClassification.public => Icons.public_outlined,
      DocumentClassification.internal => null,
      DocumentClassification.confidential => Icons.lock_outline,
      DocumentClassification.restricted => Icons.shield_outlined,
    };
    return Text.rich(
      TextSpan(
        children: [
          if (icon != null) WidgetSpan(child: Icon(icon, size: 14)),
          TextSpan(
            text: icon == null
                ? classification.label
                : ' ${classification.label}',
          ),
        ],
      ),
      style: theme.textTheme.labelSmall?.copyWith(
        color: theme.colorScheme.onSurfaceVariant,
      ),
    );
  }
}
