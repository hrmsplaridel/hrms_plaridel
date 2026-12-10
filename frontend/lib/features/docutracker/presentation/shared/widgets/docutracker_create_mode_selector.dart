import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_create_document_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_register_document_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';
import 'package:hrms_plaridel/providers/auth_provider.dart';

enum DocuTrackerCreationMode { createNew, registerExisting }

/// Shows the compact 2-option selector (Create New vs Register Existing)
/// and opens the chosen flow.
Future<void> showDocuTrackerAddDocumentSelector(
  BuildContext context, {
  required AuthProvider auth,
  required DocuTrackerProvider provider,
  List<DocumentType>? allowedDocumentTypes,
  bool isAdmin = false,
  VoidCallback? onCreated,
}) async {
  final mode = await showDocuTrackerCreateModeSelector(context);
  if (mode == null || !context.mounted) return;
  if (mode == DocuTrackerCreationMode.createNew) {
    await showDocuTrackerCreateDocumentDialog(
      context,
      auth: auth,
      provider: provider,
      allowedDocumentTypes: allowedDocumentTypes,
      onCreated: onCreated,
    );
    return;
  }
  await showDocuTrackerRegisterDocumentDialog(
    context,
    auth: auth,
    provider: provider,
    allowedDocumentTypes: allowedDocumentTypes,
    isAdmin: isAdmin,
    onRegistered: onCreated,
  );
}

/// Opens the compact selector as a 440–480px dialog on desktop/tablet
/// or a compact modal bottom sheet on mobile.
Future<DocuTrackerCreationMode?> showDocuTrackerCreateModeSelector(
  BuildContext context,
) {
  final size = MediaQuery.sizeOf(context);
  if (size.width < 600) {
    return showModalBottomSheet<DocuTrackerCreationMode>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      backgroundColor: DocuTrackerTokens.surfaceOf(context),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(14)),
      ),
      builder: (ctx) => DocuTrackerCreateModeSelector(
        onSelected: (mode) => Navigator.of(ctx).pop(mode),
        onClose: () => Navigator.of(ctx).pop(),
      ),
    );
  }
  return showDialog<DocuTrackerCreationMode>(
    context: context,
    builder: (ctx) => Dialog(
      backgroundColor: DocuTrackerTokens.surfaceOf(ctx),
      surfaceTintColor: Colors.transparent,
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
        side: BorderSide(color: DocuTrackerTokens.borderSubtleOf(ctx)),
      ),
      clipBehavior: Clip.antiAlias,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minWidth: 320, maxWidth: 460),
        child: DocuTrackerCreateModeSelector(
          onSelected: (mode) => Navigator.of(ctx).pop(mode),
          onClose: () => Navigator.of(ctx).pop(),
        ),
      ),
    ),
  );
}

/// Compact two-option document creation selector.
class DocuTrackerCreateModeSelector extends StatelessWidget {
  const DocuTrackerCreateModeSelector({
    super.key,
    required this.onSelected,
    this.onClose,
  });

  final ValueChanged<DocuTrackerCreationMode> onSelected;
  final VoidCallback? onClose;

  @override
  Widget build(BuildContext context) {
    final narrow = MediaQuery.sizeOf(context).width < 600;
    final pad = narrow ? 16.0 : 20.0;

    return Material(
      color: DocuTrackerTokens.surfaceOf(context),
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(pad, narrow ? 14 : 18, pad, pad),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    'Add document',
                    style: TextStyle(
                      fontSize: 18,
                      fontWeight: FontWeight.w800,
                      color: DocuTrackerTokens.textPrimaryOf(context),
                    ),
                  ),
                ),
                if (onClose != null)
                  IconButton(
                    tooltip: 'Close',
                    onPressed: onClose,
                    visualDensity: VisualDensity.compact,
                    constraints: const BoxConstraints(
                      minWidth: 40,
                      minHeight: 40,
                    ),
                    icon: Icon(
                      Icons.close_rounded,
                      size: 19,
                      color: DocuTrackerTokens.textMutedOf(context),
                    ),
                  ),
              ],
            ),
            const SizedBox(height: 2),
            Text(
              'Choose how to start tracking this document.',
              style: DocuTrackerTokens.subtitleStyle(context),
            ),
            const SizedBox(height: 16),
            _CreationOptionRow(
              key: const ValueKey('docutracker-mode-create-new'),
              icon: Icons.edit_note_rounded,
              title: 'Create New Document',
              description:
                  'Draft and format a new document inside DocuTracker.',
              onTap: () => onSelected(DocuTrackerCreationMode.createNew),
            ),
            const SizedBox(height: 10),
            _CreationOptionRow(
              key: const ValueKey('docutracker-mode-register-existing'),
              icon: Icons.post_add_rounded,
              title: 'Register Existing Document',
              description:
                  'Log a printed, scanned, or external document with its official number.',
              onTap: () => onSelected(DocuTrackerCreationMode.registerExisting),
            ),
          ],
        ),
      ),
    );
  }
}

class _CreationOptionRow extends StatefulWidget {
  const _CreationOptionRow({
    super.key,
    required this.icon,
    required this.title,
    required this.description,
    required this.onTap,
  });

  final IconData icon;
  final String title;
  final String description;
  final VoidCallback onTap;

  @override
  State<_CreationOptionRow> createState() => _CreationOptionRowState();
}

class _CreationOptionRowState extends State<_CreationOptionRow> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final borderColor = _hovered
        ? DocuTrackerTokens.brand.withValues(alpha: 0.45)
        : DocuTrackerTokens.borderSubtleOf(context);
    final fillColor = _hovered
        ? DocuTrackerTokens.hoverSurfaceOf(
            context,
            light: DocuTrackerTokens.highlightPeach,
          )
        : DocuTrackerTokens.insetOf(context);

    return MouseRegion(
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: Material(
        color: fillColor,
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: widget.onTap,
          borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
          child: Container(
            constraints: const BoxConstraints(minHeight: 56),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusSm),
              border: Border.all(color: borderColor),
            ),
            child: Row(
              children: [
                Container(
                  width: 34,
                  height: 34,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: DocuTrackerTokens.brandSoftOf(context),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Icon(
                    widget.icon,
                    size: 19,
                    color: DocuTrackerTokens.brand,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        widget.title,
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w700,
                          color: DocuTrackerTokens.textPrimaryOf(context),
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        widget.description,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: DocuTrackerTokens.metaStyle(context),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                Icon(
                  Icons.chevron_right_rounded,
                  size: 19,
                  color: DocuTrackerTokens.textMutedOf(context),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
