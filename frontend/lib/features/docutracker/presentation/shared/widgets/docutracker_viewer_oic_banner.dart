import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_oic_designation.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Compact, responsive status banner shown on Document Detail when the viewer
/// is acting under an approved step-scoped OIC designation, or is blocked as a
/// configured Backup Assignee / temporarily suspended Primary Assignee.
class DocuTrackerViewerOicBanner extends StatelessWidget {
  const DocuTrackerViewerOicBanner({super.key, required this.contextData});

  final DocuTrackerViewerOicContext contextData;

  static String _formatDate(DateTime? dt) {
    if (dt == null) return '';
    final local = dt.toLocal();
    return '${local.year}-${local.month.toString().padLeft(2, '0')}-${local.day.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final textSecondary = DocuTrackerTokens.textSecondaryOf(context);

    if (contextData.isActingAsOic) {
      final accent = DocuTrackerTokens.brand;
      final stepLabel = [
        if (contextData.stepOrder != null) 'Step ${contextData.stepOrder}',
        if ((contextData.stepLabel ?? '').trim().isNotEmpty)
          contextData.stepLabel!.trim(),
      ].join(' — ');
      final validUntil = _formatDate(contextData.effectiveTo);
      final onBehalf = (contextData.primaryUserName ?? '').trim();

      return Container(
        key: const Key('docutracker-detail-oic-banner'),
        width: double.infinity,
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
        decoration: BoxDecoration(
          color: accent.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: accent.withValues(alpha: 0.30)),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 1),
              child: Icon(Icons.verified_user_outlined, size: 18, color: accent),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    'Acting as ${contextData.actingTitle ?? 'Officer-in-Charge'}'
                    '${onBehalf.isNotEmpty ? ' (for $onBehalf)' : ''}',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: textPrimary,
                    ),
                  ),
                  const SizedBox(height: 3),
                  Wrap(
                    spacing: 12,
                    runSpacing: 4,
                    children: [
                      if (stepLabel.isNotEmpty)
                        Text(
                          'Authorized step: $stepLabel',
                          style: TextStyle(fontSize: 12, color: textSecondary),
                        ),
                      if ((contextData.memoNumber ?? '').trim().isNotEmpty)
                        Text(
                          'Authority: OIC Memorandum No. ${contextData.memoNumber!.trim()}',
                          style: TextStyle(fontSize: 12, color: textSecondary),
                        ),
                      if (validUntil.isNotEmpty)
                        Text(
                          'Valid until: $validUntil',
                          style: TextStyle(fontSize: 12, color: textSecondary),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      );
    }

    if (contextData.isBlocked) {
      const warn = Color(0xFFB45309);
      final title = contextData.blockCode == 'primary_suspended_by_oic'
          ? 'Step authority temporarily delegated'
          : 'Approved OIC designation required';
      final message = (contextData.blockMessage ?? '').trim().isNotEmpty
          ? contextData.blockMessage!.trim()
          : 'You are assigned as a Backup Assignee for this step, but an approved and active OIC designation with a verified OIC memorandum is required before you can perform this workflow action.';

      return Container(
        key: const Key('docutracker-detail-oic-block-banner'),
        width: double.infinity,
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
        decoration: BoxDecoration(
          color: warn.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: warn.withValues(alpha: 0.30)),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Padding(
              padding: EdgeInsets.only(top: 1),
              child: Icon(Icons.gpp_maybe_outlined, size: 18, color: warn),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    title,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: textPrimary,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    message,
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.35,
                      color: textSecondary,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      );
    }

    return const SizedBox.shrink();
  }
}
