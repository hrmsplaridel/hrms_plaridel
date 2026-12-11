import 'package:flutter/material.dart';

import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

enum _CreateWorkflowMode { existingType, newType }

/// Modal for choosing an existing document type or naming a new one.
///
/// Does not create types or write workflows. The caller opens the workflow
/// editor; publishing remains the authorized save path.
Future<DocumentType?> showDocuTrackerCreateWorkflowDialog({
  required BuildContext context,
  required List<DocumentType> documentTypes,
  required Map<String, int> workflowUsageByType,
  Map<String, int> latestVersionByType = const {},
}) {
  final width = MediaQuery.sizeOf(context).width;
  final useSheet = width < 600;
  final child = DocuTrackerCreateWorkflowDialog(
    documentTypes: documentTypes,
    workflowUsageByType: workflowUsageByType,
    latestVersionByType: latestVersionByType,
  );

  if (useSheet) {
    return showModalBottomSheet<DocumentType>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      clipBehavior: Clip.antiAlias,
      backgroundColor: DocuTrackerTokens.surfaceOf(context),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
      ),
      builder: (ctx) {
        final viewInsets = MediaQuery.viewInsetsOf(ctx).bottom;
        final maxHeight = MediaQuery.sizeOf(ctx).height * 0.90;
        return Padding(
          padding: EdgeInsets.only(bottom: viewInsets),
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: maxHeight),
            child: child,
          ),
        );
      },
    );
  }

  return showDialog<DocumentType>(
    context: context,
    barrierDismissible: true,
    builder: (dialogContext) => Dialog(
      backgroundColor: DocuTrackerTokens.surfaceOf(dialogContext),
      surfaceTintColor: Colors.transparent,
      clipBehavior: Clip.antiAlias,
      insetPadding: EdgeInsets.symmetric(
        horizontal: width < 720 ? 16 : 24,
        vertical: 24,
      ),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusLg),
        side: BorderSide(
          color: DocuTrackerTokens.borderSubtleOf(dialogContext),
        ),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxWidth: 580,
          maxHeight: MediaQuery.sizeOf(dialogContext).height * 0.86,
        ),
        child: child,
      ),
    ),
  );
}

class DocuTrackerCreateWorkflowDialog extends StatefulWidget {
  const DocuTrackerCreateWorkflowDialog({
    super.key,
    required this.documentTypes,
    required this.workflowUsageByType,
    this.latestVersionByType = const {},
  });

  final List<DocumentType> documentTypes;
  final Map<String, int> workflowUsageByType;
  final Map<String, int> latestVersionByType;

  @override
  State<DocuTrackerCreateWorkflowDialog> createState() =>
      _DocuTrackerCreateWorkflowDialogState();
}

class _DocuTrackerCreateWorkflowDialogState
    extends State<DocuTrackerCreateWorkflowDialog> {
  final _searchController = TextEditingController();
  final _newTypeController = TextEditingController();
  _CreateWorkflowMode _mode = _CreateWorkflowMode.existingType;
  DocumentType? _selected;
  String _search = '';
  String? _newTypeError;

  @override
  void initState() {
    super.initState();
    _selected = widget.documentTypes.isEmpty
        ? null
        : widget.documentTypes.first;
  }

  @override
  void dispose() {
    _searchController.dispose();
    _newTypeController.dispose();
    super.dispose();
  }

  List<DocumentType> get _filtered {
    final query = _search.trim().toLowerCase();
    if (query.isEmpty) return widget.documentTypes;
    return [
      for (final type in widget.documentTypes)
        if (type.displayName.toLowerCase().contains(query) ||
            type.value.toLowerCase().contains(query))
          type,
    ];
  }

  DocumentType? get _parsedNewType {
    final raw = _newTypeController.text.trim();
    if (raw.isEmpty) return null;
    try {
      return DocumentType.fromDisplayName(raw);
    } on ArgumentError {
      return null;
    }
  }

  void _setMode(_CreateWorkflowMode mode) {
    if (mode == _mode) return;
    setState(() {
      _mode = mode;
      _newTypeError = null;
      if (mode == _CreateWorkflowMode.existingType) {
        _newTypeController.clear();
        _selected ??= widget.documentTypes.isEmpty
            ? null
            : widget.documentTypes.first;
      } else {
        _selected = null;
        _searchController.clear();
        _search = '';
      }
    });
  }

  void _validateNewTypeField() {
    final raw = _newTypeController.text.trim();
    if (raw.isEmpty) {
      _newTypeError = null;
      return;
    }
    try {
      final type = DocumentType.fromDisplayName(raw);
      if (widget.documentTypes.contains(type)) {
        _newTypeError =
            '“${type.displayName}” already exists. Choose Use an existing '
            'document type instead.';
      } else {
        _newTypeError = null;
      }
    } on ArgumentError catch (error) {
      _newTypeError =
          error.message?.toString() ?? 'Invalid document type name.';
    }
  }

  bool get _canContinue {
    if (_mode == _CreateWorkflowMode.existingType) {
      return _selected != null;
    }
    final type = _parsedNewType;
    return type != null &&
        !widget.documentTypes.contains(type) &&
        _newTypeError == null;
  }

  void _continue() {
    if (_mode == _CreateWorkflowMode.newType) {
      _validateNewTypeField();
      final type = _parsedNewType;
      if (type == null || widget.documentTypes.contains(type)) {
        setState(() {});
        return;
      }
      Navigator.pop(context, type);
      return;
    }
    final selected = _selected;
    if (selected != null) Navigator.pop(context, selected);
  }

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    final primary = DocuTrackerTokens.textPrimaryOf(context);
    final secondary = DocuTrackerTokens.textSecondaryOf(context);
    final borderSubtle = DocuTrackerTokens.borderSubtleOf(context);
    final selectedUsage = _selected == null
        ? 0
        : (widget.workflowUsageByType[_selected!.value] ?? 0);
    final selectedVersion = _selected == null
        ? null
        : widget.latestVersionByType[_selected!.value];

    final narrow = MediaQuery.sizeOf(context).width < 600;
    final horizontalPad = narrow ? 16.0 : 22.0;

    return Material(
      color: DocuTrackerTokens.surfaceOf(context),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: EdgeInsets.fromLTRB(
              horizontalPad,
              narrow ? 6 : 18,
              narrow ? 8 : 14,
              14,
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(
                    color: DocuTrackerTokens.brandSoftOf(context),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Icon(
                    Icons.account_tree_outlined,
                    size: 20,
                    color: DocuTrackerTokens.toneOf(
                      context,
                      DocuTrackerTokens.brand,
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Create workflow',
                        style: TextStyle(
                          fontSize: narrow ? 17 : 18,
                          fontWeight: FontWeight.w800,
                          color: primary,
                          height: 1.2,
                        ),
                      ),
                      const SizedBox(height: 3),
                      Text(
                        'Choose which document type this approval workflow '
                        'will apply to.',
                        style: TextStyle(
                          fontSize: 13,
                          height: 1.35,
                          color: muted,
                        ),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  tooltip: 'Close',
                  visualDensity: VisualDensity.compact,
                  onPressed: () => Navigator.pop(context),
                  icon: Icon(Icons.close_rounded, size: 20, color: muted),
                ),
              ],
            ),
          ),
          Divider(height: 1, color: borderSubtle),
          Flexible(
            child: SingleChildScrollView(
              padding: EdgeInsets.fromLTRB(
                horizontalPad,
                16,
                horizontalPad,
                16,
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  LayoutBuilder(
                    builder: (context, modeConstraints) {
                      final existingCard = _ModeOption(
                        selected: _mode == _CreateWorkflowMode.existingType,
                        icon: Icons.folder_copy_outlined,
                        title: 'Use an existing document type',
                        subtitle: 'Pick a type already in DocuTracker.',
                        onTap: () => _setMode(_CreateWorkflowMode.existingType),
                      );
                      final newCard = _ModeOption(
                        selected: _mode == _CreateWorkflowMode.newType,
                        icon: Icons.add_box_outlined,
                        title: 'Create a new document type',
                        subtitle: 'Name a new type and set up its form next.',
                        onTap: () => _setMode(_CreateWorkflowMode.newType),
                      );
                      if (modeConstraints.maxWidth >= 440) {
                        return IntrinsicHeight(
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Expanded(child: existingCard),
                              const SizedBox(width: 10),
                              Expanded(child: newCard),
                            ],
                          ),
                        );
                      }
                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          existingCard,
                          const SizedBox(height: 8),
                          newCard,
                        ],
                      );
                    },
                  ),
                  const SizedBox(height: 16),
                  if (_mode == _CreateWorkflowMode.existingType)
                    _ExistingTypePanel(
                      searchController: _searchController,
                      search: _search,
                      filtered: _filtered,
                      selected: _selected,
                      workflowUsageByType: widget.workflowUsageByType,
                      latestVersionByType: widget.latestVersionByType,
                      compact: narrow,
                      onSearchChanged: (value) {
                        setState(() => _search = value);
                      },
                      onSelect: (type) {
                        setState(() => _selected = type);
                      },
                    )
                  else
                    _NewTypePanel(
                      controller: _newTypeController,
                      error: _newTypeError,
                      parsedNewType: _parsedNewType,
                      onChanged: (_) {
                        setState(_validateNewTypeField);
                      },
                      onSubmitted: (_) {
                        if (_canContinue) _continue();
                      },
                    ),
                  if (_mode == _CreateWorkflowMode.existingType &&
                      _selected != null &&
                      selectedUsage > 0) ...[
                    const SizedBox(height: 12),
                    _InfoBanner(
                      text: selectedVersion == null
                          ? '“${_selected!.displayName}” already has a '
                                'workflow. Continuing opens it so publishing '
                                'saves a new version.'
                          : '“${_selected!.displayName}” already has a '
                                'workflow (latest version $selectedVersion). '
                                'Continuing opens it so publishing saves a '
                                'new version.',
                    ),
                  ],
                ],
              ),
            ),
          ),
          Divider(height: 1, color: borderSubtle),
          Container(
            color: DocuTrackerTokens.insetOf(context).withValues(alpha: 0.45),
            padding: EdgeInsets.fromLTRB(
              horizontalPad,
              12,
              horizontalPad,
              narrow ? 16 : 14,
            ),
            child: narrow
                ? Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      FilledButton(
                        key: const ValueKey('create-workflow-continue'),
                        onPressed: _canContinue ? _continue : null,
                        style: FilledButton.styleFrom(
                          backgroundColor: DocuTrackerTokens.brand,
                          foregroundColor: Colors.white,
                          minimumSize: const Size.fromHeight(44),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10),
                          ),
                        ),
                        child: const Text(
                          'Continue to workflow setup',
                          style: TextStyle(fontWeight: FontWeight.w700),
                        ),
                      ),
                      const SizedBox(height: 6),
                      TextButton(
                        onPressed: () => Navigator.pop(context),
                        style: TextButton.styleFrom(
                          foregroundColor: secondary,
                          minimumSize: const Size.fromHeight(40),
                        ),
                        child: const Text('Cancel'),
                      ),
                    ],
                  )
                : Wrap(
                    alignment: WrapAlignment.end,
                    spacing: 8,
                    runSpacing: 8,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      TextButton(
                        onPressed: () => Navigator.pop(context),
                        style: TextButton.styleFrom(
                          foregroundColor: secondary,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 14,
                            vertical: 10,
                          ),
                        ),
                        child: const Text('Cancel'),
                      ),
                      FilledButton(
                        key: const ValueKey('create-workflow-continue'),
                        onPressed: _canContinue ? _continue : null,
                        style: FilledButton.styleFrom(
                          backgroundColor: DocuTrackerTokens.brand,
                          foregroundColor: Colors.white,
                          minimumSize: const Size(0, 42),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 18,
                            vertical: 10,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10),
                          ),
                        ),
                        child: const Text(
                          'Continue to workflow setup',
                          style: TextStyle(fontWeight: FontWeight.w700),
                        ),
                      ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

class _ModeOption extends StatelessWidget {
  const _ModeOption({
    required this.selected,
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
  });

  final bool selected;
  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final primary = DocuTrackerTokens.textPrimaryOf(context);
    final muted = DocuTrackerTokens.textMutedOf(context);
    final brandTone = DocuTrackerTokens.toneOf(
      context,
      DocuTrackerTokens.brand,
    );

    return Material(
      color: selected
          ? DocuTrackerTokens.brandSoftOf(context)
          : DocuTrackerTokens.surfaceOf(context),
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(
              color: selected
                  ? DocuTrackerTokens.brand
                  : DocuTrackerTokens.borderSubtleOf(context),
              width: selected ? 1.5 : 1,
            ),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 30,
                height: 30,
                decoration: BoxDecoration(
                  color: selected
                      ? DocuTrackerTokens.brand.withValues(alpha: 0.14)
                      : DocuTrackerTokens.insetOf(context),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Icon(
                  icon,
                  size: 16,
                  color: selected ? brandTone : muted,
                ),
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
                        color: primary,
                        height: 1.25,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      subtitle,
                      style: TextStyle(fontSize: 12, height: 1.3, color: muted),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 6),
              Icon(
                selected
                    ? Icons.check_circle_rounded
                    : Icons.radio_button_unchecked_rounded,
                color: selected ? brandTone : muted.withValues(alpha: 0.55),
                size: 18,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ExistingTypePanel extends StatelessWidget {
  const _ExistingTypePanel({
    required this.searchController,
    required this.search,
    required this.filtered,
    required this.selected,
    required this.workflowUsageByType,
    required this.latestVersionByType,
    required this.onSearchChanged,
    required this.onSelect,
    this.compact = false,
  });

  final TextEditingController searchController;
  final String search;
  final List<DocumentType> filtered;
  final DocumentType? selected;
  final Map<String, int> workflowUsageByType;
  final Map<String, int> latestVersionByType;
  final ValueChanged<String> onSearchChanged;
  final ValueChanged<DocumentType> onSelect;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    final borderSubtle = DocuTrackerTokens.borderSubtleOf(context);

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Text(
              'Document type',
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w700,
                color: DocuTrackerTokens.textSecondaryOf(context),
              ),
            ),
            const Spacer(),
            Text(
              '${filtered.length} available',
              style: TextStyle(fontSize: 11.5, color: muted),
            ),
          ],
        ),
        const SizedBox(height: 6),
        TextField(
          key: const ValueKey('create-workflow-search'),
          controller: searchController,
          style: TextStyle(
            fontSize: 13.5,
            color: DocuTrackerTokens.textPrimaryOf(context),
          ),
          decoration:
              DocuTrackerTokens.warmSearchDecoration(
                context,
                'Search document types…',
              ).copyWith(
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 10,
                ),
                suffixIcon: search.isNotEmpty
                    ? IconButton(
                        tooltip: 'Clear search',
                        visualDensity: VisualDensity.compact,
                        onPressed: () {
                          searchController.clear();
                          onSearchChanged('');
                        },
                        icon: Icon(Icons.close_rounded, size: 16, color: muted),
                      )
                    : null,
              ),
          onChanged: onSearchChanged,
        ),
        const SizedBox(height: 10),
        ConstrainedBox(
          constraints: BoxConstraints(maxHeight: compact ? 220 : 252),
          child: Container(
            clipBehavior: Clip.antiAlias,
            decoration: BoxDecoration(
              color: DocuTrackerTokens.surfaceOf(context),
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: borderSubtle),
            ),
            child: filtered.isEmpty
                ? Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 16,
                      vertical: 20,
                    ),
                    child: Text(
                      search.trim().isEmpty
                          ? 'No document types are available yet.'
                          : 'No document types match “$search”.',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 13, color: muted),
                    ),
                  )
                : RadioGroup<DocumentType>(
                    groupValue: selected,
                    onChanged: (value) {
                      if (value != null) onSelect(value);
                    },
                    child: ListView.separated(
                      shrinkWrap: true,
                      padding: EdgeInsets.zero,
                      itemCount: filtered.length,
                      separatorBuilder: (_, _) =>
                          Divider(height: 1, color: borderSubtle),
                      itemBuilder: (context, index) {
                        final type = filtered[index];
                        return _DocumentTypeChoiceTile(
                          key: ValueKey('create-workflow-type-${type.value}'),
                          type: type,
                          selected: type == selected,
                          usageCount: workflowUsageByType[type.value] ?? 0,
                          latestVersion: latestVersionByType[type.value],
                          onTap: () => onSelect(type),
                        );
                      },
                    ),
                  ),
          ),
        ),
      ],
    );
  }
}

class _NewTypePanel extends StatelessWidget {
  const _NewTypePanel({
    required this.controller,
    required this.error,
    required this.parsedNewType,
    required this.onChanged,
    required this.onSubmitted,
  });

  final TextEditingController controller;
  final String? error;
  final DocumentType? parsedNewType;
  final ValueChanged<String> onChanged;
  final ValueChanged<String> onSubmitted;

  @override
  Widget build(BuildContext context) {
    final muted = DocuTrackerTokens.textMutedOf(context);
    final ready = parsedNewType != null && error == null;

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          'Document type name',
          style: TextStyle(
            fontSize: 12.5,
            fontWeight: FontWeight.w700,
            color: DocuTrackerTokens.textSecondaryOf(context),
          ),
        ),
        const SizedBox(height: 6),
        TextField(
          key: const ValueKey('create-workflow-new-type'),
          controller: controller,
          autofocus: true,
          style: TextStyle(
            fontSize: 14,
            color: DocuTrackerTokens.textPrimaryOf(context),
          ),
          decoration:
              DocuTrackerTokens.warmSearchDecoration(
                context,
                'Example: Travel Order',
              ).copyWith(
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 12,
                ),
                prefixIcon: Icon(
                  Icons.drive_file_rename_outline_rounded,
                  size: 18,
                  color: muted.withValues(alpha: 0.85),
                ),
                errorText: error,
              ),
          textInputAction: TextInputAction.done,
          onChanged: onChanged,
          onSubmitted: onSubmitted,
        ),
        const SizedBox(height: 10),
        if (ready)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            decoration: BoxDecoration(
              color: const Color(0xFF15803D).withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                color: const Color(0xFF15803D).withValues(alpha: 0.25),
              ),
            ),
            child: Row(
              children: [
                Icon(
                  Icons.check_circle_outline_rounded,
                  size: 16,
                  color: DocuTrackerTokens.toneOf(
                    context,
                    const Color(0xFF15803D),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Ready to set up “${parsedNewType!.displayName}”. '
                    'It goes live once you publish the workflow.',
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.35,
                      color: DocuTrackerTokens.textSecondaryOf(context),
                    ),
                  ),
                ),
              ],
            ),
          )
        else
          Text(
            'New types stay in setup until you publish the workflow on the '
            'next screen.',
            style: TextStyle(fontSize: 12, height: 1.35, color: muted),
          ),
      ],
    );
  }
}

class _InfoBanner extends StatelessWidget {
  const _InfoBanner({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    final tone = DocuTrackerTokens.toneOf(context, DocuTrackerTokens.brand);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.brandSoftOf(context),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(
          color: DocuTrackerTokens.highlightPeachBorderOf(context),
        ),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: Icon(Icons.info_outline_rounded, size: 16, color: tone),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: TextStyle(
                fontSize: 12,
                height: 1.35,
                color: DocuTrackerTokens.textSecondaryOf(context),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _DocumentTypeChoiceTile extends StatelessWidget {
  const _DocumentTypeChoiceTile({
    super.key,
    required this.type,
    required this.selected,
    required this.usageCount,
    required this.latestVersion,
    required this.onTap,
  });

  final DocumentType type;
  final bool selected;
  final int usageCount;
  final int? latestVersion;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final primary = DocuTrackerTokens.textPrimaryOf(context);
    final secondary = DocuTrackerTokens.textSecondaryOf(context);
    final muted = DocuTrackerTokens.textMutedOf(context);
    final hasWorkflow = usageCount > 0;
    final badgeText = !hasWorkflow
        ? 'No workflow yet'
        : latestVersion != null
        ? 'Version $latestVersion'
        : usageCount == 1
        ? 'Has workflow'
        : '$usageCount versions';

    return Material(
      color: selected
          ? DocuTrackerTokens.brandSoftOf(context)
          : Colors.transparent,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 11),
          child: Row(
            children: [
              Radio<DocumentType>(
                value: type,
                materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                visualDensity: VisualDensity.compact,
                activeColor: DocuTrackerTokens.brand,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  type.displayName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13.5,
                    fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
                    color: primary,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Container(
                constraints: const BoxConstraints(maxWidth: 120),
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: hasWorkflow
                      ? DocuTrackerTokens.insetOf(context)
                      : Colors.transparent,
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(
                    color: hasWorkflow
                        ? DocuTrackerTokens.borderSubtleOf(context)
                        : DocuTrackerTokens.borderSubtleOf(
                            context,
                          ).withValues(alpha: 0.7),
                  ),
                ),
                child: Text(
                  badgeText,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                    color: hasWorkflow ? secondary : muted,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
