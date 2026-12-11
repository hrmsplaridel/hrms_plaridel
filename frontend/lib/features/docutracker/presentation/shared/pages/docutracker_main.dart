import 'package:flutter/material.dart';
import 'package:hrms_plaridel/core/theme/app_theme.dart';
import 'package:hrms_plaridel/features/docutracker/data/routes/docutracker_routes.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_admin_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_documents_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_responsive_body.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Main DocuTracker module entry.
/// Opens Documents directly and exposes Administration only to admins.
class DocuTrackerMain extends StatefulWidget {
  const DocuTrackerMain({
    super.key,
    this.section,
    this.isAdmin = false,
    this.tutorialHeaderKey,
    this.tutorialContentKey,
    this.openSourceModule,
    this.openSourceTable,
    this.openSourceRecordId,
    this.onSourceDeepLinkConsumed,
  });

  /// Active section when driven by sidebar; null uses internal navigation.
  final DocuTrackerSection? section;
  final bool isAdmin;
  final GlobalKey? tutorialHeaderKey;
  final GlobalKey? tutorialContentKey;

  /// Optional deep link into a specific RSP/L&D source-signature request.
  final String? openSourceModule;
  final String? openSourceTable;
  final String? openSourceRecordId;
  final VoidCallback? onSourceDeepLinkConsumed;

  @override
  State<DocuTrackerMain> createState() => _DocuTrackerMainState();
}

class _DocuTrackerMainState extends State<DocuTrackerMain> {
  DocuTrackerSection _currentSection = DocuTrackerSection.documents;

  DocuTrackerSection get _activeSection {
    final requested = widget.section ?? _currentSection;
    return requested == DocuTrackerSection.admin && !widget.isAdmin
        ? DocuTrackerSection.documents
        : requested;
  }

  @override
  Widget build(BuildContext context) {
    final useSidebarNav = widget.section != null;
    final showInlineSectionNav = !useSidebarNav && widget.isAdmin;
    final narrow = MediaQuery.sizeOf(context).width < 600;
    return ColoredBox(
      color: AppTheme.dashCanvasOf(context),
      child: DocuTrackerResponsiveBody(
        maxWidth: double.infinity,
        padding: EdgeInsets.symmetric(
          horizontal: narrow ? 16 : 28,
          vertical: narrow ? 16 : 24,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            KeyedSubtree(
              key: widget.tutorialHeaderKey,
              child: _buildHeader(showSectionNav: showInlineSectionNav),
            ),
            SizedBox(height: narrow ? 16 : 24),
            KeyedSubtree(
              key: widget.tutorialContentKey,
              child: _buildContent(),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildHeader({required bool showSectionNav}) {
    final titleColumn = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'DocuTracker',
          style: TextStyle(
            color: AppTheme.dashTextPrimaryOf(context),
            fontSize: 26,
            fontWeight: FontWeight.w800,
            letterSpacing: -0.4,
            height: 1.15,
          ),
        ),
        const SizedBox(height: 6),
        Text(
          'Create, route, and track official documents.',
          style: TextStyle(
            color: AppTheme.dashTextSecondaryOf(context),
            fontSize: 14,
            height: 1.4,
          ),
        ),
      ],
    );

    if (!showSectionNav) return titleColumn;

    return LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= 680;
        if (wide) {
          return Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Expanded(child: titleColumn),
              const SizedBox(width: 20),
              _buildSectionNav(),
            ],
          );
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            titleColumn,
            const SizedBox(height: 14),
            _buildSectionNav(),
          ],
        );
      },
    );
  }

  Widget _buildSectionNav() {
    final sections = <DocuTrackerSection>[
      DocuTrackerSection.documents,
      if (widget.isAdmin) DocuTrackerSection.admin,
    ];
    if (sections.length <= 1) return const SizedBox.shrink();

    return Container(
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.surfaceOf(context),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Wrap(
        spacing: 4,
        runSpacing: 4,
        children: sections.map((section) {
          final selected = _currentSection == section;
          final background = selected
              ? DocuTrackerTokens.brand
              : Colors.transparent;
          final foreground = selected
              ? Colors.white
              : DocuTrackerTokens.textSecondaryOf(context);
          return Material(
            color: background,
            borderRadius: BorderRadius.circular(9),
            child: InkWell(
              onTap: () => setState(() => _currentSection = section),
              borderRadius: BorderRadius.circular(9),
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 9,
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(_iconForSection(section), size: 18, color: foreground),
                    const SizedBox(width: 8),
                    Text(
                      section.title,
                      style: TextStyle(
                        color: foreground,
                        fontSize: 13.5,
                        fontWeight: selected
                            ? FontWeight.w700
                            : FontWeight.w600,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        }).toList(),
      ),
    );
  }

  static IconData _iconForSection(DocuTrackerSection section) =>
      switch (section) {
        DocuTrackerSection.documents => Icons.description_rounded,
        DocuTrackerSection.admin => Icons.admin_panel_settings_rounded,
      };

  Widget _buildContent() => ConstrainedBox(
    constraints: const BoxConstraints(minHeight: 200),
    child: switch (_activeSection) {
      DocuTrackerSection.documents => DocuTrackerDocumentsScreen(
        isAdmin: widget.isAdmin,
        showHeader: false,
        openSourceModule: widget.openSourceModule,
        openSourceTable: widget.openSourceTable,
        openSourceRecordId: widget.openSourceRecordId,
        onSourceDeepLinkConsumed: widget.onSourceDeepLinkConsumed,
      ),
      DocuTrackerSection.admin => const DocuTrackerAdminScreen(),
    },
  );
}
