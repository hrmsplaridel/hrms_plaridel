import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/data/styles/docutracker_styles.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Summary metric card for the DocuTracker dashboard (mockup-style).
class DocuTrackerSummaryCard extends StatelessWidget {
  const DocuTrackerSummaryCard({
    super.key,
    required this.title,
    required this.subtitle,
    required this.value,
    required this.icon,
    required this.backgroundColor,
    required this.iconColor,
    this.badge,
    this.badgeColor,
    this.padValue = false,
    this.compact = false,
  });

  final String title;
  final String subtitle;
  final String value;
  final IconData icon;
  final Color backgroundColor;
  final Color iconColor;
  final String? badge;
  final Color? badgeColor;
  final bool padValue;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final displayValue = padValue && value.length < 2
        ? value.padLeft(2, '0')
        : value;

    return LayoutBuilder(
      builder: (context, constraints) {
        final useCompact = compact || constraints.maxWidth < 175;
        final iconSize = useCompact ? 16.0 : 18.0;
        final iconBox = useCompact ? 30.0 : 34.0;

        return Container(
          padding: useCompact
              ? const EdgeInsets.fromLTRB(12, 12, 12, 12)
              : const EdgeInsets.fromLTRB(18, 16, 18, 16),
          decoration: BoxDecoration(
            color: dark ? const Color(0xFF1F2937) : backgroundColor,
            borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusLg),
            border: Border.all(
              color: dark
                  ? const Color(0xFF374151)
                  : DocuTrackerTokens.borderSubtleOf(context),
            ),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: dark ? 0.22 : 0.03),
                blurRadius: 10,
                offset: const Offset(0, 2),
              ),
            ],
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Expanded(
                    child: Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style:
                          DocuTrackerStyles.cardLabelStyle(
                            color: dark
                                ? Colors.white.withValues(alpha: 0.9)
                                : DocuTrackerTokens.textSecondaryOf(context),
                          ).copyWith(
                            fontSize: useCompact ? 11.5 : 12.5,
                            fontWeight: FontWeight.w700,
                          ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Container(
                    width: iconBox,
                    height: iconBox,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: iconColor.withValues(alpha: 0.14),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Icon(icon, size: iconSize, color: iconColor),
                  ),
                ],
              ),
              SizedBox(height: useCompact ? 8 : 10),
              Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Text(
                    displayValue,
                    style: DocuTrackerStyles.cardValueStyle(
                      color: dark
                          ? Colors.white
                          : DocuTrackerTokens.textPrimaryOf(context),
                    ).copyWith(fontSize: useCompact ? 22 : 28, height: 1.05),
                  ),
                  if (badge != null) ...[
                    const SizedBox(width: 8),
                    Flexible(
                      child: Container(
                        padding: EdgeInsets.symmetric(
                          horizontal: useCompact ? 6 : 8,
                          vertical: 3,
                        ),
                        decoration: BoxDecoration(
                          color: (badgeColor ?? DocuTrackerTokens.alertOrange)
                              .withValues(alpha: 0.14),
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: Text(
                          badge!,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: useCompact ? 9.5 : 10.5,
                            fontWeight: FontWeight.w700,
                            color: badgeColor ?? DocuTrackerTokens.alertOrange,
                          ),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
              SizedBox(height: useCompact ? 5 : 6),
              Text(
                subtitle,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DocuTrackerStyles.cardMetaStyle(
                  color: dark
                      ? Colors.white.withValues(alpha: 0.68)
                      : DocuTrackerTokens.textMutedOf(context),
                ).copyWith(fontSize: useCompact ? 10.5 : 11.5),
              ),
            ],
          ),
        );
      },
    );
  }
}
