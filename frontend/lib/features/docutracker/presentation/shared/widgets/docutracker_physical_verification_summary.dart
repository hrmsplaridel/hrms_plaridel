import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Compact verification metadata summary shared by Receive Physical and
/// Document Detail for registered existing documents and physical handoffs.
/// Avoids large individual cards per metadata field.
class DocuTrackerPhysicalVerificationSummary extends StatelessWidget {
  const DocuTrackerPhysicalVerificationSummary({
    super.key,
    required this.trackingNumber,
    required this.title,
    this.officialDocumentNumber,
    this.pageCount,
    this.physicalCondition,
    this.physicalConditionNotes,
    this.supportingAttachmentsSummary,
    this.hasReferenceAttachment = false,
    this.referenceFileName,
    this.documentFormat,
    this.originalDocumentDate,
    this.extraItems = const [],
  });

  final String trackingNumber;
  final String title;
  final String? officialDocumentNumber;
  final int? pageCount;
  final String? physicalCondition;
  final String? physicalConditionNotes;
  final String? supportingAttachmentsSummary;
  final bool hasReferenceAttachment;
  final String? referenceFileName;
  final String? documentFormat;
  final String? originalDocumentDate;
  final List<({String label, String value})> extraItems;

  static String formatConditionLabel(String? raw) {
    final s = (raw ?? '').trim().toLowerCase();
    return switch (s) {
      'intact' => 'Intact',
      'worn' => 'Worn',
      'damaged' => 'Damaged',
      'incomplete' => 'Incomplete',
      'sealed' => 'Sealed',
      _ => s.isEmpty ? '—' : '${s[0].toUpperCase()}${s.substring(1)}',
    };
  }

  static String formatDocumentFormatLabel(String? raw) {
    return switch ((raw ?? '').trim().toLowerCase()) {
      'physical_only' => 'Physical original',
      'digital_only' => 'Digital copy',
      'physical_and_digital' => 'Physical + Digital',
      _ => '—',
    };
  }

  @override
  Widget build(BuildContext context) {
    final officialRef = (officialDocumentNumber ?? '').trim();
    final attachments = (supportingAttachmentsSummary ?? '').trim();
    final condition = (physicalCondition ?? '').trim().toLowerCase();
    final conditionNotes = (physicalConditionNotes ?? '').trim();
    final isAttentionCondition =
        condition == 'damaged' || condition == 'incomplete';
    final refName = (referenceFileName ?? '').trim();

    final items = <({String label, String value, Color? tone})>[
      if (officialRef.isNotEmpty)
        (label: 'Official reference', value: officialRef, tone: null),
      if (documentFormat != null && documentFormat!.trim().isNotEmpty)
        (
          label: 'Format',
          value: formatDocumentFormatLabel(documentFormat),
          tone: null,
        ),
      if (originalDocumentDate != null &&
          originalDocumentDate!.trim().isNotEmpty)
        (
          label: 'Original date',
          value: originalDocumentDate!.trim(),
          tone: null,
        ),
      if (pageCount != null)
        (
          label: 'Registered pages',
          value: pageCount == 1 ? '1 page' : '$pageCount pages',
          tone: null,
        ),
      if (condition.isNotEmpty)
        (
          label: 'Physical condition',
          value: conditionNotes.isNotEmpty
              ? '${formatConditionLabel(condition)} — $conditionNotes'
              : formatConditionLabel(condition),
          tone: isAttentionCondition ? const Color(0xFFB45309) : null,
        ),
      if (attachments.isNotEmpty)
        (label: 'Supporting attachments', value: attachments, tone: null),
      if (hasReferenceAttachment || refName.isNotEmpty)
        (
          label: 'Reference file',
          value: refName.isNotEmpty ? refName : 'Attached in DocuTracker',
          tone: null,
        ),
      for (final extra in extraItems)
        (label: extra.label, value: extra.value, tone: null),
    ];

    return Container(
      key: const ValueKey('physical-verification-summary'),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(
                trackingNumber.isEmpty
                    ? 'Pending tracking no.'
                    : trackingNumber,
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w800,
                  color: DocuTrackerTokens.brand,
                ),
              ),
              if (officialRef.isNotEmpty)
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 7,
                    vertical: 2,
                  ),
                  decoration: BoxDecoration(
                    color: DocuTrackerTokens.surfaceOf(context),
                    borderRadius: BorderRadius.circular(6),
                    border: Border.all(
                      color: DocuTrackerTokens.borderSubtleOf(context),
                    ),
                  ),
                  child: Text(
                    'Ref: $officialRef',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w700,
                      color: DocuTrackerTokens.textSecondaryOf(context),
                    ),
                  ),
                ),
            ],
          ),
          if (title.trim().isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              title.trim(),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w700,
                color: DocuTrackerTokens.textPrimaryOf(context),
                height: 1.3,
              ),
            ),
          ],
          if (items.isNotEmpty) ...[
            const SizedBox(height: 10),
            Divider(
              height: 1,
              color: DocuTrackerTokens.borderSubtleOf(context),
            ),
            const SizedBox(height: 10),
            LayoutBuilder(
              builder: (context, constraints) {
                final twoCols = constraints.maxWidth >= 420;
                final colWidth = twoCols
                    ? (constraints.maxWidth - 16) / 2
                    : constraints.maxWidth;
                return Wrap(
                  spacing: 16,
                  runSpacing: 10,
                  children: [
                    for (final item in items)
                      SizedBox(
                        width: colWidth,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              item.label,
                              style: DocuTrackerTokens.metaStyle(
                                context,
                              ).copyWith(fontSize: 11.5),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              item.value,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: item.tone != null
                                    ? DocuTrackerTokens.toneOf(
                                        context,
                                        item.tone!,
                                      )
                                    : DocuTrackerTokens.textPrimaryOf(context),
                              ),
                            ),
                          ],
                        ),
                      ),
                  ],
                );
              },
            ),
          ],
        ],
      ),
    );
  }
}
