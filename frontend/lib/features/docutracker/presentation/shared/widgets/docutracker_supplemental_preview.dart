import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';

class DocuTrackerSupplementalPreview extends StatefulWidget {
  const DocuTrackerSupplementalPreview({
    super.key,
    required this.reference,
    required this.signatures,
  });

  final String reference;
  final List<DocuTrackerSupplementalSignature> signatures;

  @override
  State<DocuTrackerSupplementalPreview> createState() =>
      _SupplementalPreviewState();
}

class _SupplementalPreviewState extends State<DocuTrackerSupplementalPreview> {
  int _index = 0;

  @override
  Widget build(BuildContext context) {
    final signature = widget.signatures[_index];
    final date = signature.signedAt;
    final details = <String, String?>{
      'Tracking reference': widget.reference,
      'Official responsibility': signature.responsibility,
      'Workflow step': signature.step,
      'Actual signer': signature.signer,
      'Position': signature.position,
      'Signed': date?.toUtc().toIso8601String(),
      'Action': signature.action,
      'Acting capacity': signature.actingCapacity,
      'OIC memorandum': signature.memoReference,
    };
    final image = signature.image;
    return AlertDialog(
      title: const Text('Supplemental sign-off'),
      scrollable: true,
      content: SizedBox(
        width: 432,
        child: !signature.verified
            ? const Text('This supplemental signature could not be verified.')
            : Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final entry in details.entries)
                    if (entry.value?.isNotEmpty == true) ...[
                      Text(
                        entry.key,
                        style: Theme.of(context).textTheme.labelMedium,
                      ),
                      Text(entry.value!),
                      const SizedBox(height: 8),
                    ],
                  if (image != null && image.isNotEmpty)
                    Image.memory(
                      image,
                      width: 220,
                      height: 76,
                      fit: BoxFit.contain,
                    ),
                  const Text('The original signature remains preserved.'),
                ],
              ),
      ),
      actions: [
        if (widget.signatures.length > 1) ...[
          IconButton(
            tooltip: 'Previous supplemental page',
            onPressed: _index == 0 ? null : () => setState(() => _index--),
            icon: const Icon(Icons.chevron_left),
          ),
          Text('${_index + 1} of ${widget.signatures.length}'),
          IconButton(
            tooltip: 'Next supplemental page',
            onPressed: _index + 1 == widget.signatures.length
                ? null
                : () => setState(() => _index++),
            icon: const Icon(Icons.chevron_right),
          ),
        ],
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Close'),
        ),
      ],
    );
  }
}
