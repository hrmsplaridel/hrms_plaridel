import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_escalation_config_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_governance_audit_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_official_signatories_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_oic_designations_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_permission_editor_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_signature_verification_screen.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

/// Sections accessible from the DocuTracker Admin "More" menu.
enum DocuTrackerAdminSettingsTab {
  systemAccess(
    label: 'System access',
    icon: Icons.admin_panel_settings_outlined,
    accent: DocuTrackerTokens.brand,
  ),
  auditLog(
    label: 'Audit log',
    icon: Icons.history_rounded,
    accent: Color(0xFFB45309),
  ),
  escalationRules(
    label: 'Escalation rules',
    icon: Icons.notifications_active_outlined,
    accent: DocuTrackerTokens.escalatedBlue,
  ),
  officialSignatories(
    label: 'Official signatories',
    icon: Icons.draw_outlined,
    accent: Color(0xFF0F766E),
  ),
  signatureVerification(
    label: 'Signature verification',
    icon: Icons.verified_user_outlined,
    accent: Color(0xFF15803D),
  ),
  oicDesignations(
    label: 'OIC designations',
    icon: Icons.assignment_ind_outlined,
    accent: Color(0xFF7C3AED),
  );

  const DocuTrackerAdminSettingsTab({
    required this.label,
    required this.icon,
    required this.accent,
  });

  final String label;
  final IconData icon;
  final Color accent;
}

/// Tabbed workspace for DocuTracker Admin settings so administrators can switch
/// directly between System access, Audit log, Escalation rules, and Official
/// signatories without navigating back to the Workflows screen.
class DocuTrackerAdminSettingsScreen extends StatefulWidget {
  const DocuTrackerAdminSettingsScreen({
    super.key,
    this.initialTab = DocuTrackerAdminSettingsTab.systemAccess,
    this.tabBuilders,
  });

  final DocuTrackerAdminSettingsTab initialTab;

  /// Optional test hook to override tab content builders.
  final Map<DocuTrackerAdminSettingsTab, WidgetBuilder>? tabBuilders;

  @override
  State<DocuTrackerAdminSettingsScreen> createState() =>
      _DocuTrackerAdminSettingsScreenState();
}

class _DocuTrackerAdminSettingsScreenState
    extends State<DocuTrackerAdminSettingsScreen> {
  late DocuTrackerAdminSettingsTab _activeTab;
  final Set<DocuTrackerAdminSettingsTab> _mountedTabs = {};

  @override
  void initState() {
    super.initState();
    _activeTab = widget.initialTab;
    _mountedTabs.add(_activeTab);
  }

  void _selectTab(DocuTrackerAdminSettingsTab tab) {
    if (_activeTab == tab) return;
    setState(() {
      _activeTab = tab;
      _mountedTabs.add(tab);
    });
  }

  Widget _buildTabContent(BuildContext context, DocuTrackerAdminSettingsTab tab) {
    final override = widget.tabBuilders?[tab];
    if (override != null) return override(context);
    return switch (tab) {
      DocuTrackerAdminSettingsTab.systemAccess =>
        DocuTrackerPermissionEditorScreen(
          embedded: true,
          onOpenAuditTab: () =>
              _selectTab(DocuTrackerAdminSettingsTab.auditLog),
        ),
      DocuTrackerAdminSettingsTab.auditLog =>
        const DocuTrackerGovernanceAuditScreen(embedded: true),
      DocuTrackerAdminSettingsTab.escalationRules =>
        const DocuTrackerEscalationConfigScreen(embedded: true),
      DocuTrackerAdminSettingsTab.officialSignatories =>
        const DocuTrackerOfficialSignatoriesScreen(embedded: true),
      DocuTrackerAdminSettingsTab.signatureVerification =>
        const DocuTrackerSignatureVerificationScreen(embedded: true),
      DocuTrackerAdminSettingsTab.oicDesignations =>
        const DocuTrackerOicDesignationsScreen(embedded: true),
    };
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    final compactHeader = width < 760;
    final surface = DocuTrackerTokens.surfaceOf(context);
    final borderSubtle = DocuTrackerTokens.borderSubtleOf(context);
    final textPrimary = DocuTrackerTokens.textPrimaryOf(context);
    final tabs = DocuTrackerAdminSettingsTab.values;
    final activeIndex = tabs.indexOf(_activeTab);

    final tabStrip = SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: EdgeInsets.symmetric(horizontal: compactHeader ? 12 : 4),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < tabs.length; i++) ...[
            if (i > 0) const SizedBox(width: 6),
            _AdminSettingsTabChip(
              tab: tabs[i],
              selected: tabs[i] == _activeTab,
              onTap: () => _selectTab(tabs[i]),
            ),
          ],
        ],
      ),
    );

    return Scaffold(
      backgroundColor: DocuTrackerTokens.canvasOf(context),
      body: SafeArea(
        bottom: false,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Material(
              color: surface,
              child: Container(
                decoration: BoxDecoration(
                  border: Border(bottom: BorderSide(color: borderSubtle)),
                ),
                child: compactHeader
                    ? Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          SizedBox(
                            height: 48,
                            child: Row(
                              children: [
                                const SizedBox(width: 4),
                                IconButton(
                                  key: const ValueKey('admin-settings-back'),
                                  tooltip: 'Back to Workflows',
                                  onPressed: () =>
                                      Navigator.of(context).maybePop(),
                                  icon: Icon(
                                    Icons.arrow_back_rounded,
                                    color: textPrimary,
                                  ),
                                ),
                                const SizedBox(width: 4),
                                Expanded(
                                  child: Text(
                                    _activeTab.label,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 16,
                                      fontWeight: FontWeight.w700,
                                      color: textPrimary,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                          Padding(
                            padding: const EdgeInsets.only(bottom: 10),
                            child: tabStrip,
                          ),
                        ],
                      )
                    : SizedBox(
                        height: 56,
                        child: Row(
                          children: [
                            const SizedBox(width: 10),
                            IconButton(
                              key: const ValueKey('admin-settings-back'),
                              tooltip: 'Back to Workflows',
                              onPressed: () => Navigator.of(context).maybePop(),
                              icon: Icon(
                                Icons.arrow_back_rounded,
                                color: textPrimary,
                              ),
                            ),
                            const SizedBox(width: 4),
                            Container(
                              width: 1,
                              height: 22,
                              color: borderSubtle,
                            ),
                            const SizedBox(width: 10),
                            Expanded(child: tabStrip),
                            const SizedBox(width: 12),
                          ],
                        ),
                      ),
              ),
            ),
            Expanded(
              child: IndexedStack(
                index: activeIndex,
                children: [
                  for (final tab in tabs)
                    _mountedTabs.contains(tab)
                        ? KeyedSubtree(
                            key: ValueKey('admin-settings-pane-${tab.name}'),
                            child: _buildTabContent(context, tab),
                          )
                        : const SizedBox.shrink(),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _AdminSettingsTabChip extends StatelessWidget {
  const _AdminSettingsTabChip({
    required this.tab,
    required this.selected,
    required this.onTap,
  });

  final DocuTrackerAdminSettingsTab tab;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final isDark = DocuTrackerTokens.isDark(context);
    final accent = DocuTrackerTokens.toneOf(context, tab.accent);
    final textSecondary = DocuTrackerTokens.textSecondaryOf(context);
    final borderSubtle = DocuTrackerTokens.borderSubtleOf(context);

    final bg = selected
        ? tab.accent.withValues(alpha: isDark ? 0.20 : 0.11)
        : Colors.transparent;
    final borderColor = selected
        ? tab.accent.withValues(alpha: isDark ? 0.55 : 0.35)
        : Colors.transparent;

    return Material(
      color: bg,
      borderRadius: BorderRadius.circular(9),
      child: InkWell(
        key: ValueKey('admin-settings-tab-${tab.name}'),
        onTap: onTap,
        borderRadius: BorderRadius.circular(9),
        hoverColor: borderSubtle.withValues(alpha: isDark ? 0.28 : 0.42),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 140),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(9),
            border: Border.all(color: borderColor),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                tab.icon,
                size: 17,
                color: selected ? accent : textSecondary,
              ),
              const SizedBox(width: 7),
              Text(
                tab.label,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
                  color: selected ? accent : textSecondary,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
