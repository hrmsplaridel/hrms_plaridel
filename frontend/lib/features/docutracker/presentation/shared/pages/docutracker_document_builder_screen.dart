import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_quill/flutter_quill.dart' as quill;
import 'package:printing/printing.dart';
import 'package:pdf/pdf.dart';
import 'package:provider/provider.dart';

import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_classification.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_table.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_memo_template.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_builder_chrome.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_content_lock_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_document_table.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_content_lock.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_memo_sheet.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_printable_page_frame.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_signature_field_visual.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_signature_fields_panel.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_signature_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_signature_placement_overlay.dart';
import 'package:hrms_plaridel/features/docutracker/services/employee_directory_lookup.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_memo_layout.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_memo_letterhead.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_memo_pdf.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_designed_print.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_pdf_export.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_printable_template.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_signature_geometry.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_signature_placement_preview.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_draft_text.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_purchase_items_table.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_purchase_sheet.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_purchase_layout.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_purchase_pagination.dart';

class DocuTrackerDocumentBuilderScreen extends StatefulWidget {
  const DocuTrackerDocumentBuilderScreen({
    super.key,
    required this.document,
    this.prefillNewDraft = false,
  });

  final DocuTrackerDocument document;
  final bool prefillNewDraft;

  @override
  State<DocuTrackerDocumentBuilderScreen> createState() =>
      _DocuTrackerDocumentBuilderScreenState();
}

class _DocuTrackerDocumentBuilderScreenState
    extends State<DocuTrackerDocumentBuilderScreen> {
  static const double _paperWidth = 794;
  static const double _paperHeight = 1123;
  static const double _horizontalMargin = 68;
  static const double _verticalMargin = 72;
  static const double _signaturePanelBreakpoint = 1180;
  static const int _letterheadFormatVersion = 2;
  static const String _letterheadLogoAsset = 'assets/images/PlaridelLogo.jpg';

  final EmployeeDirectoryLookup _directory = EmployeeDirectoryLookup();
  final List<_EditorPage> _pages = <_EditorPage>[];
  final List<GlobalKey> _pageKeys = <GlobalKey>[];
  List<DocuTrackerSignatureField> _signatureFields =
      <DocuTrackerSignatureField>[];
  Uint8List? _letterheadBackgroundBytes;
  Uint8List? _memoLetterheadBytes;
  int _revision = 0;
  int _formatVersion = 1;
  String _currentUserId = '';
  DocuTrackerMemoSignatories? _memoSignatories;
  int _activePage = 0;
  int _viewPage = 0;
  int _localFieldCounter = 0;
  String? _selectedFieldId;
  String? _error;
  bool _loading = true;
  bool _saving = false;
  bool _loadingDirectory = false;
  bool _exporting = false;
  bool _canEditLayout = false;
  bool _canExport = false;
  String? _staleLockMessage;

  String? get _contentLockMessage =>
      _staleLockMessage ?? docuTrackerNativeContentLockMessage(widget.document);

  bool _canAddOwnSignature = false;

  bool get _canInsertOwnSignature => _canEditLayout || _canAddOwnSignature;
  bool _dirty = false;
  String? _draggingSignedFieldId;
  double? _signedDragOriginX;
  double? _signedDragOriginY;
  _ActiveSignaturePlacement? _placement;
  double _zoom = 1;
  bool _fitWidth = false;
  bool _signaturePanelOpen = false;
  int? _capturePage;
  double _renderScale = 1;
  bool get _busy => _saving || _exporting || _loadingDirectory;

  /// Last saved Memo metadata; non-null renders the official Memo template.
  DocuTrackerMemoTemplate? _memoBaseline;
  DocuTrackerDocument? _latestDocument;
  final TextEditingController _memoTo = TextEditingController();
  final TextEditingController _memoSubject = TextEditingController();
  final TextEditingController _memoDate = TextEditingController();
  final TextEditingController _memoCc = TextEditingController();
  bool get _isMemo => _memoBaseline != null;
  bool get _isPurchaseRequest =>
      DocumentType.fromValue(widget.document.documentType) ==
      DocumentType.purchaseRequest;

  DocuTrackerProvider get _provider => context.read<DocuTrackerProvider>();

  @override
  void initState() {
    super.initState();
    for (final controller in _memoControllers) {
      controller.addListener(_onMemoChanged);
    }
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  @override
  void dispose() {
    for (final page in _pages) {
      page.dispose();
    }
    for (final controller in _memoControllers) {
      controller.dispose();
    }
    super.dispose();
  }

  List<TextEditingController> get _memoControllers => [
    _memoTo,
    _memoSubject,
    _memoDate,
    _memoCc,
  ];

  DocuTrackerMemoTemplate _currentMemo() => DocuTrackerMemoTemplate(
    to: _memoTo.text,
    subject: _memoSubject.text,
    date: _memoDate.text,
    cc: _memoCc.text,
  );

  void _setMemo(DocuTrackerMemoTemplate memo) {
    _memoTo.text = memo.to;
    _memoSubject.text = memo.subject;
    _memoDate.text = memo.date;
    _memoCc.text = memo.cc;
  }

  void _onMemoChanged() {
    final baseline = _memoBaseline;
    if (baseline == null || _dirty || !mounted) return;
    final current = _currentMemo();
    if (current.to != baseline.to ||
        current.subject != baseline.subject ||
        current.date != baseline.date ||
        current.cc != baseline.cc) {
      setState(() => _dirty = true);
    }
  }

  Future<void> _refreshMemoRelease() async {
    final documentId = widget.document.id;
    if (documentId == null) return;
    final latest = await _provider.fetchDocument(documentId);
    if (latest != null && mounted) setState(() => _latestDocument = latest);
  }

  /// Official Memo signatory slots are fixed: never moved, resized, deleted
  /// or relabelled, and their printed name/position come from the signer.
  bool _isMemoSlot(DocuTrackerSignatureField field) =>
      _isMemo && DocuTrackerMemoSignatory.isSlotField(field);

  DocuTrackerMemoSignatory _memoSignatory(DocuTrackerMemoSlot slot) =>
      DocuTrackerMemoSignatory.resolve(slot, _signatureFields);

  /// The memo line assigned to the current user, if they have not signed it.
  DocuTrackerMemoSlot? get _ownMemoSlot {
    for (final slot in DocuTrackerMemoSlot.values) {
      final signatory = _memoSignatory(slot);
      if (!signatory.isSigned &&
          signatory.field?.assignedSignerId == _currentUserId) {
        return slot;
      }
    }
    return null;
  }

  /// Memo lines are signed on the page. Insert My Signature stays for a
  /// reviewer who is not already on one of those lines.
  bool get _canInsertOwnOnDocument =>
      !_isMemo ? _canInsertOwnSignature : _canAddOwnSignature;

  /// A new memorandum is still only in memory until the signer taps a line.
  /// Persist that draft, then open signing. Viewing the starter does not save.
  Future<void> _signMemoSlot(DocuTrackerSignatureField field) async {
    if (!field.canSign || _busy || _placement != null) return;
    var target = field;
    if (target.id.startsWith('local-') || _dirty) {
      if (!await _save(announce: false) || !mounted) return;
      target =
          _signatureFields
              .where(
                (item) =>
                    item.pageNumber == field.pageNumber &&
                    item.label == field.label &&
                    item.assignedSignerId == field.assignedSignerId &&
                    !item.id.startsWith('local-'),
              )
              .firstOrNull ??
          target;
      if (!mounted) return;
      if (target.id.startsWith('local-') || !target.canSign) {
        setState(() => _error = 'The signature field could not be prepared.');
        return;
      }
    }
    await _signField(target);
  }

  /// Prepared by = the HR head. Noted by = the Mayor's Office. Approved by =
  /// the Municipal Mayor. When the memo workflow has assignees, Prepared by is
  /// the creator and Noted/Approved follow those steps (like DTR).
  Future<void> _addDefaultMemoSignatureFields() async {
    if (!mounted || !_canEditLayout) return;
    // A saved memorandum keeps the signers already stored. Opening it must
    // not invent Prepared by, Noted by, or Approved by rows.
    if (_revision > 0) return;
    final signatories = _memoSignatories;
    bool hasLabel(String label) =>
        _signatureFields.any((field) => field.label == label);
    // Until the first save returns the server's values, show the same
    // directory name/position the server resolves.
    DocuTrackerSignatureField field(
      Rect rect,
      String signerId,
      EmployeeDirectoryEntry? signer,
      String label,
    ) {
      final role = signer?.roleId?.trim().toLowerCase();
      final position = signer?.positionName?.trim();
      return DocuTrackerSignatureField(
        id: 'local-${DateTime.now().microsecondsSinceEpoch}-${_localFieldCounter++}',
        pageNumber: 1,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        assignedSignerId: signerId,
        assignedSignerName: signer?.fullName,
        assignedSignerRole: role,
        assignedSignerPosition: position != null && position.isNotEmpty
            ? position
            : role == 'mayor'
            ? 'Municipal Mayor'
            : null,
        canSign: signerId == _currentUserId,
        label: label,
      );
    }

    var added = false;
    setState(() {
      void addLine(
        DocuTrackerMemoDepartmentHead? person,
        Rect rect,
        String label,
      ) {
        if (person == null || hasLabel(label)) return;
        _signatureFields.add(
          field(
            rect,
            person.id,
            EmployeeDirectoryEntry(
              id: person.id,
              fullName: person.fullName,
              positionName: person.position,
              roleId: person.roleId,
            ),
            label,
          ),
        );
        added = true;
      }

      addLine(
        signatories?.preparedBy,
        DocuTrackerMemoLayout.preparedField,
        DocuTrackerMemoLayout.preparedFieldLabel,
      );
      addLine(
        signatories?.notedBy,
        DocuTrackerMemoLayout.notedField,
        DocuTrackerMemoLayout.notedFieldLabel,
      );
      addLine(
        signatories?.approvedBy,
        DocuTrackerMemoLayout.approvedField,
        DocuTrackerMemoLayout.approvedFieldLabel,
      );
      if (added) _dirty = true;
    });
  }

  Future<void> _load() async {
    final documentId = widget.document.id;
    if (documentId == null || documentId.isEmpty) {
      setState(() {
        _loading = false;
        _error = 'Save the draft before opening the document builder.';
      });
      return;
    }
    final data = await _provider.loadDocumentBuilder(documentId);
    if (!mounted) return;
    if (data == null) {
      setState(() {
        _loading = false;
        _error =
            _provider.builderError ?? 'Could not load the document builder.';
      });
      return;
    }
    final type = DocumentType.fromValue(widget.document.documentType);
    if (type == DocumentType.memo) {
      _memoLetterheadBytes = await loadDocuTrackerMemoLetterheadPng();
      if (!mounted) return;
    }
    final officialTemplate =
        type == DocumentType.memo || type == DocumentType.purchaseRequest;
    // The create flow asks for a starter. Memo and purchase request also
    // show that starter when Open Document loads a page that was never saved.
    // The starter stays in memory until the user saves. Opening does not
    // write pages or signature rows.
    final starter =
        (DocuTrackerDraftText.canPrefill(data) &&
                (widget.prefillNewDraft || officialTemplate)) ||
            (type == DocumentType.memo &&
                DocuTrackerDraftText.memoFormatMissing(data))
        ? DocuTrackerDraftText.composePage(widget.document)
        : null;
    final memo = data.pages.isNotEmpty && data.pages.first.memo != null;
    final memoStarter = starter?.memo;
    if (!memo &&
        memoStarter == null &&
        data.formatVersion >= _letterheadFormatVersion) {
      final background =
          await DocuTrackerPrintableTemplate.loadA4LetterheadPng();
      if (!mounted) return;
      if (background != null) {
        await precacheImage(MemoryImage(background), context);
      } else {
        await precacheImage(const AssetImage(_letterheadLogoAsset), context);
      }
      if (!mounted) return;
      _letterheadBackgroundBytes = background;
    }
    _replaceFromServer(data);
    if (starter != null) {
      if (memoStarter != null) {
        _memoBaseline = const DocuTrackerMemoTemplate();
        _setMemo(memoStarter);
      }
      _pages.first.controller.replaceText(
        0,
        0,
        quill.Document.fromJson(starter.delta).toDelta(),
        const TextSelection.collapsed(offset: 0),
      );
      setState(() => _dirty = true);
      if (memoStarter != null) await _addDefaultMemoSignatureFields();
    } else if (_isMemo) {
      await _refreshMemoRelease();
      if (!mounted || !_canEditLayout) return;
      await _addDefaultMemoSignatureFields();
    }
  }

  void _replaceFromServer(DocuTrackerDocumentBuilderData data) {
    for (final page in _pages) {
      page.dispose();
    }
    _pages.clear();
    _pageKeys.clear();
    final purchaseRequest =
        DocumentType.fromValue(widget.document.documentType) ==
        DocumentType.purchaseRequest;
    for (var index = 0; index < data.pages.length; index++) {
      final page = data.pages[index];
      final delta = purchaseRequest && index == 0
          ? docuTrackerWithoutLegacyPurchaseSignatures(page.delta)
          : page.delta;
      final controller = quill.QuillController(
        document: quill.Document.fromJson(delta),
        selection: const TextSelection.collapsed(offset: 0),
        readOnly: !data.canEditLayout,
      );
      final editorPage = _EditorPage(controller: controller);
      final pageIndex = index;
      editorPage.focusNode.addListener(() {
        if (editorPage.focusNode.hasFocus && mounted && !_exporting) {
          setState(() => _activePage = pageIndex);
        }
      });
      editorPage.changeSubscription = controller.document.changes.listen((_) {
        if (!mounted || _exporting) return;
        if (purchaseRequest || !_dirty) setState(() => _dirty = true);
      });
      _pages.add(editorPage);
      _pageKeys.add(GlobalKey());
    }
    final memo = data.pages.isEmpty ? null : data.pages.first.memo;
    _memoBaseline = memo;
    if (memo != null) _setMemo(memo);
    setState(() {
      _signatureFields = List<DocuTrackerSignatureField>.from(
        data.signatureFields,
      );
      _revision = data.revision;
      _formatVersion = data.formatVersion;
      _currentUserId = data.currentUserId;
      _memoSignatories = data.memoSignatories;
      _canEditLayout = data.canEditLayout;
      _canExport = data.viewerCanExport;
      _canAddOwnSignature = data.canAddOwnSignature;
      _activePage = _activePage.clamp(0, _pages.length - 1);
      _loading = false;
      _saving = false;
      _error = null;
      _dirty = false;
    });
  }

  List<Map<String, dynamic>> _pageDelta(_EditorPage page) => page
      .controller
      .document
      .toDelta()
      .toJson()
      .map((item) => Map<String, dynamic>.from(item))
      .toList(growable: false);

  List<DocuTrackerDocumentPage> _serializePages() => _pages.indexed
      .map(
        (entry) => DocuTrackerDocumentPage(
          delta: _pageDelta(entry.$2),
          memo: entry.$1 == 0 && _isMemo ? _currentMemo() : null,
        ),
      )
      .toList(growable: false);

  Future<bool> _save({bool announce = true}) async {
    final documentId = widget.document.id;
    if (!_canEditLayout || documentId == null || _busy) return false;
    setState(() {
      _saving = true;
      _error = null;
    });
    final saved = await _provider.saveDocumentBuilder(
      documentId: documentId,
      pages: _serializePages(),
      signatureFields: _signatureFields,
      revision: _revision,
    );
    if (!mounted) return false;
    if (saved == null) {
      final message =
          _provider.builderError ?? 'Could not save the document layout.';
      final locked = message.toLowerCase().contains('read-only');
      setState(() {
        _saving = false;
        _error = message;
        if (locked) {
          _canEditLayout = false;
          _staleLockMessage = message;
        }
      });
      return false;
    }
    _replaceFromServer(saved);
    if (announce) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            _isMemo ? 'Memo draft saved.' : 'Document layout saved.',
          ),
          behavior: SnackBarBehavior.floating,
        ),
      );
    }
    return true;
  }

  Future<void> _handleBack() async {
    if (_exporting) return;
    if (_dirty && _canEditLayout) {
      final leave = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('Unsaved changes'),
          content: Text(
            _isMemo
                ? 'You have unsaved Memo changes. Leave without saving the draft?'
                : 'You have unsaved changes. Leave without saving?',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Stay'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: const Text('Leave'),
            ),
          ],
        ),
      );
      if (leave != true || !mounted) return;
    }
    if (mounted) Navigator.of(context).pop();
  }

  void _addPage() {
    if (!_canEditLayout || _busy || _isMemo || _pages.length >= 50) return;
    final controller = quill.QuillController.basic();
    final page = _EditorPage(controller: controller);
    final pageIndex = _pages.length;
    page.focusNode.addListener(() {
      if (page.focusNode.hasFocus && mounted && !_exporting) {
        setState(() {
          _activePage = pageIndex;
          if (_isPurchaseRequest) {
            _viewPage = _purchasePlan().pages.length + pageIndex - 1;
          }
        });
      }
    });
    page.changeSubscription = controller.document.changes.listen((_) {
      if (mounted && !_dirty) setState(() => _dirty = true);
    });
    setState(() {
      _pages.add(page);
      _pageKeys.add(GlobalKey());
      _activePage = pageIndex;
      if (_isPurchaseRequest) {
        _viewPage = _purchasePlan().pages.length + pageIndex - 1;
      }
      _dirty = true;
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && !_exporting) page.focusNode.requestFocus();
    });
  }

  Future<void> _addSignatureField() async {
    if (!_canEditLayout || _busy) return;
    if (!_directory.isLoaded) {
      setState(() => _loadingDirectory = true);
      try {
        await _directory.load();
      } finally {
        if (mounted) setState(() => _loadingDirectory = false);
      }
    }
    if (!mounted || _busy) return;
    if (!_directory.isLoaded || _directory.entries.isEmpty) {
      setState(() => _error = 'Active employee directory is unavailable.');
      return;
    }
    final labelController = TextEditingController(text: 'Sign Here');
    var signerId = _directory.entries.first.id;
    final accepted = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: const Text('Add signature placeholder'),
          content: SizedBox(
            width: 460,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                DropdownButtonFormField<String>(
                  initialValue: signerId,
                  isExpanded: true,
                  decoration: const InputDecoration(
                    labelText: 'Assigned signer',
                    border: OutlineInputBorder(),
                  ),
                  items: _directory.entries
                      .map(
                        (entry) => DropdownMenuItem<String>(
                          value: entry.id,
                          child: Text(
                            entry.nameAndDepartment,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      )
                      .toList(growable: false),
                  onChanged: (value) {
                    if (value != null) {
                      setDialogState(() => signerId = value);
                    }
                  },
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: labelController,
                  maxLength: 80,
                  decoration: const InputDecoration(
                    labelText: 'Placeholder label',
                    hintText: 'Sign Here',
                    border: OutlineInputBorder(),
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: const Text('Place field'),
            ),
          ],
        ),
      ),
    );
    final label = labelController.text.trim();
    labelController.dispose();
    if (accepted != true || label.isEmpty || !mounted) return;
    final signer = _directory[signerId];
    final placement = _nextSignaturePlacement();
    final id =
        'local-${DateTime.now().microsecondsSinceEpoch}-${_localFieldCounter++}';
    setState(() {
      _signatureFields.add(
        DocuTrackerSignatureField(
          id: id,
          pageNumber: _activePage + 1,
          x: placement.x,
          y: placement.y,
          width: 0.3,
          height: 0.12,
          assignedSignerId: signerId,
          assignedSignerName: signer?.fullName,
          label: label,
        ),
      );
      _selectedFieldId = id;
      _dirty = true;
    });
  }

  Future<void> _signField(DocuTrackerSignatureField field) async {
    if (!field.canSign || _busy || _placement != null) return;
    if (field.id.startsWith('local-') && !_isMemoSlot(field)) {
      setState(
        () => _error = 'Save the document before signing this placeholder.',
      );
      return;
    }
    if (field.isSigned) {
      final replace = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('Replace signature?'),
          content: const Text(
            'Your current signature will be replaced in this field. '
            'The replacement will be recorded in document history.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: const Text('Replace'),
            ),
          ],
        ),
      );
      if (replace != true || !mounted) return;
    }
    final choice = await showDocuTrackerSignatureDialog(
      context,
      provider: _provider,
    );
    if (choice == null || !mounted) return;
    _beginAnchoredPlacement(field, choice);
  }

  Future<void> _insertOwnSignature() async {
    if (!_canInsertOwnOnDocument ||
        _currentUserId.isEmpty ||
        _busy ||
        _placement != null) {
      return;
    }
    final memoSlot = _isMemo ? _ownMemoSlot : null;
    if (!mounted || (_isMemo && memoSlot == null && _canEditLayout)) return;
    final choice = await showDocuTrackerSignatureDialog(
      context,
      provider: _provider,
    );
    if (choice == null || !mounted) return;
    if (memoSlot != null) {
      final field = _memoSignatory(memoSlot).field;
      if (field == null || !field.canSign) {
        setState(() => _error = 'The signature field could not be prepared.');
        return;
      }
      _beginAnchoredPlacement(field, choice);
      return;
    }
    _beginFreePlacement(choice);
  }

  DocuTrackerMemoSlot? _memoSlotFor(DocuTrackerSignatureField field) {
    if (!_isMemoSlot(field)) return null;
    for (final slot in DocuTrackerMemoSlot.values) {
      if (field.label == DocuTrackerMemoSignatory.labelOf(slot)) return slot;
    }
    return null;
  }

  void _beginAnchoredPlacement(
    DocuTrackerSignatureField field,
    DocuTrackerSignatureChoice choice,
  ) {
    setState(() {
      _placement = _ActiveSignaturePlacement(
        choice: choice,
        session: DocuTrackerPlacementSession.anchored(
          Rect.fromLTWH(field.x, field.y, field.width, field.height),
        ),
        fieldId: field.id,
        memoSlot: _memoSlotFor(field),
      );
      _error = null;
    });
    unawaited(_focusSignatureField(field));
  }

  void _beginFreePlacement(DocuTrackerSignatureChoice choice) {
    final bounds = _isMemo ? docuTrackerMemoFreePlacementBounds() : null;
    setState(() {
      _placement = _ActiveSignaturePlacement(
        choice: choice,
        session: DocuTrackerPlacementSession.free(bounds: bounds),
      );
      _error = null;
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final session = _placement?.session;
      if (!mounted || session == null) return;
      _scrollToFraction(_activePage, session.anchor);
    });
  }

  void _trackFreePlacement(PointerEvent event) {
    final placement = _placement;
    if (placement == null || !placement.session.free || _exporting) return;
    placement.session.track(
      event.localPosition,
      paper: const Size(_paperWidth, _paperHeight),
      kind: event.kind,
    );
    setState(() {});
  }

  void _cancelPlacement() {
    if (_placement == null) return;
    setState(() => _placement = null);
  }

  Future<void> _confirmPlacement() async {
    final placement = _placement;
    if (placement == null || _busy) return;
    final rect = docuTrackerPlacementCommit(placement.session, confirmed: true);
    if (rect == null) return;
    final choice = placement.choice;
    setState(() => _placement = null);
    if (placement.session.free) {
      await _commitFreePlacement(choice, rect);
      return;
    }
    final fieldId = placement.fieldId;
    final field = _signatureFields
        .where((item) => item.id == fieldId)
        .firstOrNull;
    if (field == null) {
      setState(() => _error = 'The signature field could not be prepared.');
      return;
    }
    var target = field;
    if (target.id.startsWith('local-')) {
      if (!await _save() || !mounted) return;
      final saved = _signatureFields
          .where(
            (item) =>
                item.pageNumber == field.pageNumber &&
                item.label == field.label &&
                item.assignedSignerId == field.assignedSignerId &&
                !item.id.startsWith('local-'),
          )
          .firstOrNull;
      if (saved == null || !mounted) {
        setState(() => _error = 'The signature field could not be prepared.');
        return;
      }
      target = saved;
    }
    await _applySignatureChoice(target, choice);
  }

  Future<void> _commitFreePlacement(
    DocuTrackerSignatureChoice choice,
    Rect rect,
  ) async {
    final pageNumber = _activePage + 1;
    final placement = (x: rect.left, y: rect.top);
    const label = 'Signature';
    final size = Size(rect.width, rect.height);
    if (!_canEditLayout) {
      await _addOwnSignatureAsReviewer(
        pageNumber,
        placement,
        choice,
        size: size,
        label: label,
      );
      return;
    }
    final localId =
        'local-${DateTime.now().microsecondsSinceEpoch}-${_localFieldCounter++}';
    final signer = _directory[_currentUserId];
    setState(() {
      _signatureFields.add(
        DocuTrackerSignatureField(
          id: localId,
          pageNumber: pageNumber,
          x: placement.x,
          y: placement.y,
          width: size.width,
          height: size.height,
          assignedSignerId: _currentUserId,
          assignedSignerName: signer?.fullName,
          label: label,
        ),
      );
      _selectedFieldId = localId;
      _dirty = true;
    });
    if (!await _save() || !mounted) return;
    final savedFields = _signatureFields
        .where(
          (field) =>
              !field.isSigned &&
              field.pageNumber == pageNumber &&
              field.assignedSignerId == _currentUserId &&
              field.label == label,
        )
        .toList(growable: false);
    if (savedFields.isEmpty) {
      setState(() => _error = 'The signature field could not be prepared.');
      return;
    }
    await _applySignatureChoice(savedFields.last, choice);
  }

  void _scrollToFraction(int pageIndex, Rect fraction) {
    if (pageIndex < 0 || pageIndex >= _pages.length) return;
    final page = _pages[pageIndex];
    if (page.canvasScroll.hasClients) {
      final target = fraction.top * _paperHeight * _renderScale - 48;
      page.canvasScroll.jumpTo(
        target.clamp(0.0, page.canvasScroll.position.maxScrollExtent),
      );
    }
    if (page.horizontalScroll.hasClients) {
      final target = fraction.left * _paperWidth * _renderScale - 24;
      page.horizontalScroll.jumpTo(
        target.clamp(0.0, page.horizontalScroll.position.maxScrollExtent),
      );
    }
  }

  Future<void> _addOwnSignatureAsReviewer(
    int pageNumber,
    ({double x, double y}) placement,
    DocuTrackerSignatureChoice choice, {
    Size size = const Size(0.3, 0.12),
    String? label,
  }) async {
    final existingIds = _signatureFields.map((field) => field.id).toSet();
    setState(() => _saving = true);
    final result = await _provider.addOwnSignatureField(
      documentId: widget.document.id!,
      pageNumber: pageNumber,
      x: placement.x,
      y: placement.y,
      width: size.width,
      height: size.height,
      label: label,
      signatureAssetId: choice.signatureAssetId,
      imageBytes: choice.imageBytes,
      mimeType: choice.mimeType,
      sourceType: choice.sourceType,
      saveForReuse: choice.saveForReuse,
    );
    if (!mounted) return;
    if (result == null) {
      setState(() {
        _saving = false;
        _error = _provider.builderError ?? 'Could not add your signature.';
      });
      return;
    }
    final added = result.signatureFields
        .where((field) => !existingIds.contains(field.id))
        .firstOrNull;
    final imageBytes = added?.signatureImageBytes;
    if (imageBytes != null) {
      try {
        await _precacheDocumentImage(imageBytes);
      } catch (_) {
        // The server already recorded the signature; only the preview failed.
      }
    }
    if (!mounted) return;
    _replaceFromServer(result);
    if (added != null) await _focusSignatureField(added);
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Your signature was added and locked.')),
    );
  }

  Future<void> _applySignatureChoice(
    DocuTrackerSignatureField field,
    DocuTrackerSignatureChoice choice,
  ) async {
    setState(() => _saving = true);
    final signed = await _provider.signDocumentField(
      documentId: widget.document.id!,
      fieldId: field.id,
      signatureAssetId: choice.signatureAssetId,
      imageBytes: choice.imageBytes,
      mimeType: choice.mimeType,
      sourceType: choice.sourceType,
      saveForReuse: choice.saveForReuse,
    );
    if (!mounted) return;
    if (signed == null) {
      setState(() {
        _saving = false;
        _error = _provider.builderError ?? 'Could not sign this field.';
      });
      return;
    }
    final signedField = signed.signatureFields
        .where((item) => item.id == field.id)
        .firstOrNull;
    var previewFailed = false;
    final imageBytes = signedField?.signatureImageBytes;
    if (imageBytes != null) {
      try {
        await _precacheDocumentImage(imageBytes);
      } catch (_) {
        // Signing succeeded on the server even if its preview cannot decode.
        previewFailed = true;
      }
    }
    if (!mounted) return;
    _replaceFromServer(signed);
    if (signedField != null) await _focusSignatureField(signedField);
    if (!mounted) return;
    if (previewFailed) {
      setState(() {
        _error =
            'Signature saved, but its image could not be displayed. '
            'Reload the document to try again.';
      });
      return;
    }
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          field.isSigned
              ? 'Signature replaced. The change was recorded in history.'
              : 'Signature added and locked.',
        ),
      ),
    );
  }

  void _updateField(
    DocuTrackerSignatureField field, {
    double? x,
    double? y,
    double? width,
    double? height,
  }) {
    if (_isMemoSlot(field)) return;
    final canMoveSigned = field.isSigned && field.canSign;
    if (!canMoveSigned && (!_canEditLayout || field.isSigned)) return;
    final index = _signatureFields.indexWhere((item) => item.id == field.id);
    if (index < 0) return;
    final nextWidth = (width ?? field.width).clamp(0.08, 1.0);
    final nextHeight = (height ?? field.height).clamp(0.05, 1.0);
    final nextX = (x ?? field.x).clamp(0.0, 1 - nextWidth);
    final nextY = (y ?? field.y).clamp(0.0, 1 - nextHeight);
    setState(() {
      _signatureFields[index] = field.copyWith(
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
      );
      _selectedFieldId = field.id;
      if (!canMoveSigned) _dirty = true;
    });
  }

  void _moveFieldBy(DocuTrackerSignatureField field, Offset delta) {
    final index = _signatureFields.indexWhere((item) => item.id == field.id);
    if (index < 0) return;
    final current = _signatureFields[index];
    _updateField(
      current,
      x: current.x + delta.dx / _paperWidth,
      y: current.y + delta.dy / _paperHeight,
    );
  }

  void _startSignedFieldDrag(DocuTrackerSignatureField field) {
    if (!field.isSigned || !field.canSign || _saving || _isMemoSlot(field)) {
      return;
    }
    final current = _signatureFields.firstWhere((item) => item.id == field.id);
    setState(() {
      _draggingSignedFieldId = field.id;
      _signedDragOriginX = current.x;
      _signedDragOriginY = current.y;
      _selectedFieldId = field.id;
      _error = null;
    });
  }

  Future<void> _finishSignedFieldDrag(String fieldId) async {
    if (_draggingSignedFieldId != fieldId) return;
    final originX = _signedDragOriginX;
    final originY = _signedDragOriginY;
    _draggingSignedFieldId = null;
    _signedDragOriginX = null;
    _signedDragOriginY = null;
    final index = _signatureFields.indexWhere((item) => item.id == fieldId);
    if (index < 0 || originX == null || originY == null) return;
    final field = _signatureFields[index];
    if (field.x == originX && field.y == originY) return;

    setState(() => _saving = true);
    final moved = await _provider.moveSignedDocumentField(
      documentId: widget.document.id!,
      fieldId: fieldId,
      x: field.x,
      y: field.y,
    );
    if (!mounted) return;
    if (moved == null) {
      final restoreIndex = _signatureFields.indexWhere(
        (item) => item.id == fieldId,
      );
      setState(() {
        if (restoreIndex >= 0) {
          _signatureFields[restoreIndex] = _signatureFields[restoreIndex]
              .copyWith(x: originX, y: originY);
        }
        _saving = false;
        _error =
            _provider.builderError ?? 'Could not save the signature position.';
      });
      return;
    }
    _replaceFromServer(moved);
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(const SnackBar(content: Text('Signature position saved.')));
  }

  void _cancelSignedFieldDrag(String fieldId) {
    if (_draggingSignedFieldId != fieldId) return;
    final originX = _signedDragOriginX;
    final originY = _signedDragOriginY;
    _draggingSignedFieldId = null;
    _signedDragOriginX = null;
    _signedDragOriginY = null;
    final index = _signatureFields.indexWhere((item) => item.id == fieldId);
    if (index < 0 || originX == null || originY == null) return;
    setState(() {
      _signatureFields[index] = _signatureFields[index].copyWith(
        x: originX,
        y: originY,
      );
    });
  }

  ({double x, double y}) _nextSignaturePlacement() {
    const width = 0.30;
    const height = 0.12;
    const candidates = <({double x, double y})>[
      (x: 0.58, y: 0.72),
      (x: 0.18, y: 0.72),
      (x: 0.58, y: 0.54),
      (x: 0.18, y: 0.54),
      (x: 0.58, y: 0.36),
      (x: 0.18, y: 0.36),
      (x: 0.58, y: 0.18),
      (x: 0.18, y: 0.18),
    ];
    final pageFields = _signatureFields.where(
      (field) => field.pageNumber == _activePage + 1,
    );
    for (final candidate in candidates) {
      final overlaps = pageFields.any(
        (field) =>
            candidate.x < field.x + field.width &&
            candidate.x + width > field.x &&
            candidate.y < field.y + field.height &&
            candidate.y + height > field.y,
      );
      if (!overlaps) return candidate;
    }
    return (x: 0.35, y: 0.04);
  }

  void _deleteSignatureField(DocuTrackerSignatureField field) {
    if (!_canEditLayout || field.isSigned || _busy || _isMemoSlot(field)) {
      return;
    }
    setState(() {
      _signatureFields.removeWhere((item) => item.id == field.id);
      if (_selectedFieldId == field.id) _selectedFieldId = null;
      _dirty = true;
    });
  }

  PurchaseDocumentPlan _purchasePlan() {
    final letterhead = _formatVersion >= _letterheadFormatVersion;
    final width = letterhead
        ? DocuTrackerPurchaseMetrics.contentWidth
        : _paperWidth - _horizontalMargin * 2;
    final height = letterhead
        ? DocuTrackerPurchaseMetrics.bodyHeightFor(widget.document.title)
        : _paperHeight - _verticalMargin * 2;
    if (!_isPurchaseRequest || _pages.isEmpty) {
      return planPurchaseDocument(
        delta: const [],
        title: widget.document.title,
        contentWidth: width,
        bodyHeight: height,
      );
    }
    return planPurchaseDocument(
      delta: _pageDelta(_pages.first),
      title: widget.document.title,
      contentWidth: width,
      bodyHeight: height,
    );
  }

  int get _sheetCount {
    if (_pages.isEmpty) return 0;
    if (!_isPurchaseRequest) return _pages.length;
    return docuTrackerPurchaseSheetCount(
      storedPages: _pages.length,
      slices: _purchasePlan().pages.length,
    );
  }

  int get _visibleSheet {
    final count = _sheetCount;
    if (count <= 0) return 0;
    final raw = _capturePage ?? (_isPurchaseRequest ? _viewPage : _activePage);
    return raw.clamp(0, count - 1);
  }

  int _storedIndexForSheet(int sheet) {
    if (!_isPurchaseRequest || _pages.isEmpty) {
      return sheet.clamp(0, math.max(0, _pages.length - 1));
    }
    final slices = _purchasePlan().pages.length;
    if (sheet < slices) return 0;
    return (sheet - slices + 1).clamp(0, _pages.length - 1);
  }

  int? _purchaseSliceForSheet(int sheet) {
    if (!_isPurchaseRequest || _pages.isEmpty) return null;
    final slices = _purchasePlan().pages.length;
    if (sheet < slices) return sheet;
    return null;
  }

  Future<void> _goToSheet(int sheet) async {
    if (_busy || sheet < 0 || sheet >= _sheetCount) return;
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      if (_isPurchaseRequest) {
        _viewPage = sheet;
        _activePage = _storedIndexForSheet(sheet);
      } else {
        _activePage = sheet;
      }
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final page = _pages[_storedIndexForSheet(sheet)];
      if (page.canvasScroll.hasClients) page.canvasScroll.jumpTo(0);
    });
  }

  Future<void> _goToPage(int pageIndex, {String? selectedFieldId}) async {
    if (_busy || pageIndex < 0 || pageIndex >= _pages.length) return;
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      _activePage = pageIndex;
      _selectedFieldId = selectedFieldId;
      if (_isPurchaseRequest) {
        _viewPage = pageIndex == 0
            ? 0
            : _purchasePlan().pages.length + pageIndex - 1;
      }
    });
  }

  Future<void> _focusSignatureField(DocuTrackerSignatureField field) async {
    if (_isPurchaseRequest &&
        DocuTrackerPurchaseLayout.isSlotLabel(field.label)) {
      final last = _purchasePlan().pages.length - 1;
      await _goToSheet(last < 0 ? 0 : last);
      if (!mounted) return;
      setState(() => _selectedFieldId = field.id);
      return;
    }
    await _goToPage(field.pageNumber - 1, selectedFieldId: field.id);
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted || _busy) return;
    final page = _pages[_activePage];
    if (page.canvasScroll.hasClients) {
      final target = field.y * _paperHeight * _renderScale - 48;
      page.canvasScroll.jumpTo(
        target.clamp(0.0, page.canvasScroll.position.maxScrollExtent),
      );
    }
    if (page.horizontalScroll.hasClients) {
      final target = field.x * _paperWidth * _renderScale - 24;
      page.horizontalScroll.jumpTo(
        target.clamp(0.0, page.horizontalScroll.position.maxScrollExtent),
      );
    }
  }

  void _toggleSignatures() {
    if (_busy) return;
    if (MediaQuery.sizeOf(context).width >= _signaturePanelBreakpoint) {
      setState(() => _signaturePanelOpen = !_signaturePanelOpen);
    } else {
      unawaited(_showSignatureFieldsSheet());
    }
  }

  Future<void> _showSignatureFieldsSheet() async {
    await showModalBottomSheet<void>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (sheetContext) {
        void closeThen(VoidCallback action) {
          Navigator.of(sheetContext).pop();
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted) action();
          });
        }

        return SizedBox(
          height: MediaQuery.sizeOf(sheetContext).height * 0.72,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
            child: DocuTrackerSignatureFieldsPanel(
              fields: _signatureFields,
              activePage: _activePage + 1,
              selectedFieldId: _selectedFieldId,
              canEditLayout: _canEditLayout,
              isBusy: _busy,
              isLocked: _isMemoSlot,
              onAddField: _canEditLayout && !_isMemo
                  ? () => closeThen(() => unawaited(_addSignatureField()))
                  : null,
              onInsertOwn: _canInsertOwnOnDocument
                  ? () => closeThen(() => unawaited(_insertOwnSignature()))
                  : null,
              onClose: () => Navigator.of(sheetContext).pop(),
              onSelect: (field) =>
                  closeThen(() => unawaited(_focusSignatureField(field))),
              onSign: (field) => closeThen(
                () => unawaited(
                  _isMemoSlot(field) ? _signMemoSlot(field) : _signField(field),
                ),
              ),
              onDelete: (field) =>
                  closeThen(() => _deleteSignatureField(field)),
            ),
          ),
        );
      },
    );
  }

  Future<void> _precacheDocumentImage(Uint8List bytes) async {
    Object? imageError;
    await precacheImage(
      MemoryImage(bytes),
      context,
      onError: (error, _) => imageError = error,
    );
    if (imageError != null) throw StateError('An image could not be rendered.');
  }

  Future<Uint8List> _buildPdf() async {
    if (_busy || _pages.isEmpty) throw StateError('Document is busy.');
    final selectedField = _selectedFieldId;
    final selections = _pages.map((page) => page.controller.selection).toList();
    final readOnly = _pages.map((page) => page.controller.readOnly).toList();
    final focusedPage = _pages.indexWhere((page) => page.focusNode.hasFocus);
    final offsets = _pages
        .map(
          (page) => (
            x: page.horizontalScroll.hasClients
                ? page.horizontalScroll.offset
                : 0.0,
            y: page.canvasScroll.hasClients ? page.canvasScroll.offset : 0.0,
          ),
        )
        .toList();
    setState(() {
      _exporting = true;
      _selectedFieldId = null;
    });
    FocusManager.instance.primaryFocus?.unfocus();
    try {
      for (final page in _pages) {
        page.controller.readOnly = true;
      }
      if (_formatVersion >= _letterheadFormatVersion) {
        final background =
            _letterheadBackgroundBytes ??
            await DocuTrackerPrintableTemplate.loadA4LetterheadPng();
        if (!mounted) throw StateError('Document was closed.');
        if (background != null) {
          await _precacheDocumentImage(background);
          _letterheadBackgroundBytes = background;
        }
      }
      if (!mounted) throw StateError('Document was closed.');
      for (final field in _signatureFields) {
        final bytes = field.signatureImageBytes;
        if (bytes != null && bytes.isNotEmpty) {
          await _precacheDocumentImage(bytes);
          if (!mounted) throw StateError('Document was closed.');
        }
      }
      final pageImages = <Uint8List>[];
      final sheetCount = _sheetCount;
      for (var index = 0; index < sheetCount; index++) {
        if (!mounted) throw StateError('Document was closed.');
        setState(() => _capturePage = index);
        await WidgetsBinding.instance.endOfFrame;
        if (!mounted) throw StateError('Document was closed.');
        final stored = _storedIndexForSheet(index);
        final boundary =
            _pageKeys[stored].currentContext?.findRenderObject()
                as RenderRepaintBoundary?;
        if (boundary == null) throw StateError('Page is not ready.');
        final captured = await boundary.toImage(pixelRatio: 2);
        try {
          final data = await captured.toByteData(
            format: ui.ImageByteFormat.png,
          );
          if (data == null) throw StateError('Page could not be rendered.');
          pageImages.add(data.buffer.asUint8List());
        } finally {
          captured.dispose();
        }
      }
      return await buildDocuTrackerA4Pdf(pageImages);
    } finally {
      if (mounted) {
        for (var i = 0; i < _pages.length; i++) {
          _pages[i].controller.readOnly = readOnly[i];
          _pages[i].controller.updateSelection(
            selections[i],
            quill.ChangeSource.local,
          );
        }
        setState(() {
          _capturePage = null;
          _selectedFieldId = selectedField;
        });
        await WidgetsBinding.instance.endOfFrame;
        if (mounted) {
          final page = _pages[_activePage];
          if (page.canvasScroll.hasClients) {
            page.canvasScroll.jumpTo(
              offsets[_activePage].y.clamp(
                0.0,
                page.canvasScroll.position.maxScrollExtent,
              ),
            );
          }
          if (page.horizontalScroll.hasClients) {
            page.horizontalScroll.jumpTo(
              offsets[_activePage].x.clamp(
                0.0,
                page.horizontalScroll.position.maxScrollExtent,
              ),
            );
          }
          setState(() => _exporting = false);
          if (focusedPage >= 0) _pages[focusedPage].focusNode.requestFocus();
        }
      }
    }
  }

  /// Vector Memo PDF; release details come from a fresh copy of the document
  /// so only an officially released Memo prints its release block.
  Future<Uint8List> _buildMemoPdf() async {
    if (_busy || _pages.isEmpty) throw StateError('Document is busy.');
    setState(() {
      _exporting = true;
      _selectedFieldId = null;
    });
    FocusManager.instance.primaryFocus?.unfocus();
    try {
      final documentId = widget.document.id;
      final latest = documentId == null
          ? null
          : await _provider.fetchDocument(documentId);
      if (!mounted) throw StateError('Document was closed.');
      if (latest != null) _latestDocument = latest;
      final assets = _memoLetterheadBytes == null
          ? await DocuTrackerMemoPdfAssets.load()
          : DocuTrackerMemoPdfAssets(letterhead: _memoLetterheadBytes);
      final theme = await loadDocuTrackerMemoPdfTheme();
      return await buildDocuTrackerMemoPdf(
        memo: _currentMemo(),
        body: _pageDelta(_pages.first),
        signatureFields: _signatureFields,
        release: DocuTrackerMemoRelease.fromDocument(
          _latestDocument ?? widget.document,
        ),
        assets: assets,
        theme: theme,
      );
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }

  /// Uses a saved custom printed-form layout when one exists (including Memo
  /// and Purchase Request overrides). Otherwise prints the open document page
  /// (official Memo/PR template or the Quill editor page).
  Future<Uint8List> _bytesForPrintOrExport() async {
    final document = _latestDocument ?? widget.document;
    final id = document.id;
    final classification = document.classification;
    if (id != null &&
        classification != null &&
        classification.index >= DocumentClassification.confidential.index) {
      final current = await _provider.fetchDocument(id);
      if (!mounted || current?.viewerCanExport != true) {
        if (mounted) setState(() => _canExport = false);
        throw StateError('Current export authorization is required.');
      }
    }
    if (id != null) {
      setState(() {
        _exporting = true;
        _selectedFieldId = null;
      });
      FocusManager.instance.primaryFocus?.unfocus();
      try {
        final designed = await buildDocuTrackerDesignedPrintPdf(
          document: document,
          signatureFields: _signatureFields,
          memo: _isMemo ? _currentMemo() : null,
        );
        if (designed != null && designed.isNotEmpty) return designed;
      } catch (error) {
        if (error is DioException &&
            const {401, 403, 404}.contains(error.response?.statusCode)) {
          rethrow;
        }
        if (mounted) {
          setState(
            () => _error =
                'The saved printed form could not be applied. Print used the document page instead.',
          );
        }
      } finally {
        if (mounted) setState(() => _exporting = false);
      }
    }
    return _isMemo ? await _buildMemoPdf() : await _buildPdf();
  }

  Future<void> _printDocument() async {
    if (_busy || !_canExport) return;
    try {
      final bytes = await _bytesForPrintOrExport();
      await Printing.layoutPdf(
        onLayout: (_) async => bytes,
        format: PdfPageFormat.a4,
        dynamicLayout: false,
      );
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = 'Could not print the document. Please try again.',
        );
      }
    }
  }

  Future<void> _exportPdf() async {
    if (_busy || !_canExport) return;
    try {
      final bytes = await _bytesForPrintOrExport();
      final safeName = widget.document.title
          .replaceAll(RegExp(r'[^A-Za-z0-9._-]+'), '_')
          .replaceAll(RegExp(r'_+'), '_');
      await Printing.sharePdf(
        bytes: bytes,
        filename: '${safeName.isEmpty ? 'document' : safeName}.pdf',
      );
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Could not export the PDF. Please try again.');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    if (_pages.isEmpty) {
      return Scaffold(
        appBar: AppBar(
          leading: const BackButton(),
          title: const Text('Document'),
        ),
        body: DocuTrackerErrorBanner(
          message: _error ?? 'Document is unavailable.',
        ),
      );
    }
    final compact = MediaQuery.sizeOf(context).width < 600;
    final status = _saving
        ? 'Saving...'
        : _dirty
        ? 'Unsaved changes'
        : 'Saved';
    final statusTone = !_canEditLayout
        ? DocuTrackerBuilderStatusTone.readOnly
        : _saving
        ? DocuTrackerBuilderStatusTone.saving
        : _dirty
        ? DocuTrackerBuilderStatusTone.dirty
        : DocuTrackerBuilderStatusTone.saved;
    return Localizations.override(
      context: context,
      delegates: const <LocalizationsDelegate<dynamic>>[
        quill.FlutterQuillLocalizations.delegate,
      ],
      child: PopScope(
        canPop: !_exporting && !(_dirty && _canEditLayout),
        onPopInvokedWithResult: (didPop, _) async {
          if (didPop || _exporting) return;
          await _handleBack();
        },
        child: Stack(
          children: [
            AbsorbPointer(
              absorbing: _exporting,
              child: Scaffold(
                backgroundColor: DocuTrackerTokens.canvasOf(context),
                appBar: AppBar(
                  toolbarHeight: compact ? kToolbarHeight : 64,
                  backgroundColor: DocuTrackerTokens.surfaceOf(context),
                  foregroundColor: DocuTrackerTokens.textPrimaryOf(context),
                  surfaceTintColor: Colors.transparent,
                  leading: BackButton(
                    onPressed: _exporting
                        ? null
                        : () => unawaited(_handleBack()),
                  ),
                  titleSpacing: 0,
                  title: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Tooltip(
                        message: widget.document.title,
                        child: Text(
                          widget.document.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: compact ? 15 : 16,
                            color: DocuTrackerTokens.textPrimaryOf(context),
                          ),
                        ),
                      ),
                      if (!compact)
                        Text(
                          _isMemo
                              ? (_canEditLayout
                                    ? 'Memo draft editor'
                                    : 'Memo · view only')
                              : (_canEditLayout
                                    ? 'Document editor'
                                    : 'Document · view only'),
                          style: DocuTrackerTokens.metaStyle(
                            context,
                          ).copyWith(fontSize: 11),
                        ),
                    ],
                  ),
                  actions: [
                    if (_canEditLayout) ...[
                      if (!compact) ...[
                        DocuTrackerBuilderStatusChip(
                          label: status,
                          tone: statusTone,
                        ),
                        const SizedBox(width: 8),
                      ],
                      Padding(
                        padding: EdgeInsets.only(right: compact ? 0 : 4),
                        child: Tooltip(
                          message: 'Save — $status',
                          child: compact
                              ? IconButton(
                                  key: const ValueKey(
                                    'docutracker-builder-save-draft',
                                  ),
                                  onPressed: _busy || !_dirty
                                      ? null
                                      : () => unawaited(_save()),
                                  icon: _saving
                                      ? const SizedBox.square(
                                          dimension: 18,
                                          child: CircularProgressIndicator(
                                            strokeWidth: 2,
                                          ),
                                        )
                                      : Icon(
                                          _dirty
                                              ? Icons.save_outlined
                                              : Icons.check_circle_outline,
                                        ),
                                )
                              : FilledButton.tonalIcon(
                                  key: const ValueKey(
                                    'docutracker-builder-save-draft',
                                  ),
                                  style: FilledButton.styleFrom(
                                    visualDensity: VisualDensity.compact,
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 12,
                                      vertical: 8,
                                    ),
                                  ),
                                  onPressed: _busy || !_dirty
                                      ? null
                                      : () => unawaited(_save()),
                                  icon: _saving
                                      ? const SizedBox.square(
                                          dimension: 16,
                                          child: CircularProgressIndicator(
                                            strokeWidth: 2,
                                          ),
                                        )
                                      : Icon(
                                          _dirty
                                              ? Icons.save_outlined
                                              : Icons.check_circle_outline,
                                          size: 18,
                                        ),
                                  label: Text(
                                    _saving ? 'Saving…' : 'Save Draft',
                                  ),
                                ),
                        ),
                      ),
                      if (compact)
                        Padding(
                          padding: const EdgeInsets.only(right: 4),
                          child: DocuTrackerBuilderStatusChip(
                            label: _saving
                                ? 'Saving'
                                : _dirty
                                ? 'Unsaved'
                                : 'Saved',
                            tone: statusTone,
                          ),
                        ),
                    ] else if (!compact)
                      Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: DocuTrackerBuilderStatusChip(
                          label: 'Read-only',
                          tone: DocuTrackerBuilderStatusTone.readOnly,
                        ),
                      ),
                    IconButton(
                      tooltip: 'Signatures',
                      onPressed: _busy ? null : _toggleSignatures,
                      isSelected: _signaturePanelOpen,
                      icon: const Icon(Icons.draw_outlined),
                    ),
                    if (_canExport)
                      IconButton(
                        tooltip: 'Print',
                        onPressed: _busy ? null : _printDocument,
                        icon: const Icon(Icons.print_outlined),
                      ),
                    PopupMenuButton<String>(
                      tooltip: 'More',
                      enabled: !_busy,
                      onSelected: _handleMoreAction,
                      itemBuilder: (_) => [
                        if (_canEditLayout && !_isMemo && _pages.length < 50)
                          const PopupMenuItem(
                            value: 'add',
                            child: Text('Add Page'),
                          ),
                        if (_canExport)
                          const PopupMenuItem(
                            value: 'export',
                            child: Text('Export PDF'),
                          ),
                        const PopupMenuItem(value: 'zoom', child: Text('Zoom')),
                      ],
                    ),
                  ],
                ),
                body: Column(
                  children: [
                    if (_error != null)
                      Padding(
                        padding: const EdgeInsets.all(8),
                        child: DocuTrackerErrorBanner(message: _error!),
                      ),
                    if (_contentLockMessage case final lockMessage?)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
                        child: DocuTrackerContentLockBanner(
                          message: lockMessage,
                        ),
                      ),
                    if (_isMemo)
                      DocuTrackerMemoEditorHintBanner(
                        editable: _canEditLayout && !_busy,
                      ),
                    if (_isMemo &&
                        (_memoSignatories
                                    ?.configuration
                                    ?.usesAutomaticResolution ==
                                true ||
                            _memoSignatories
                                    ?.configuration
                                    ?.usesWorkflowAssignees ==
                                true))
                      Padding(
                        padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
                        child: Material(
                          color: Theme.of(
                            context,
                          ).colorScheme.surfaceContainerHighest,
                          borderRadius: BorderRadius.circular(8),
                          child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                const Icon(Icons.info_outline, size: 20),
                                const SizedBox(width: 12),
                                Expanded(
                                  child: Text(
                                    _memoSignatories!
                                        .configuration!
                                        .statusMessage,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    if (_canEditLayout && !_isPurchaseRequest)
                      _buildPersistentFormatBar(),
                    Expanded(child: _buildWorkspace()),
                    _buildCanvasControls(),
                  ],
                ),
              ),
            ),
            if (_exporting) ...[
              const Positioned.fill(
                child: ModalBarrier(
                  key: ValueKey('builder-export-barrier'),
                  dismissible: false,
                  color: Color(0x88000000),
                ),
              ),
              Center(
                child: Card(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const CircularProgressIndicator(),
                        const SizedBox(height: 16),
                        Text(
                          _capturePage == null
                              ? 'Preparing PDF...'
                              : 'Preparing page ${_capturePage! + 1} of $_sheetCount',
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  void _handleMoreAction(String action) {
    switch (action) {
      case 'add':
        _addPage();
      case 'export':
        unawaited(_exportPdf());
      case 'zoom':
        unawaited(_showZoomTools());
    }
  }

  void _onDocumentPointerSignal(PointerSignalEvent event) {
    if (event is! PointerScrollEvent ||
        event.scrollDelta.dy == 0 ||
        _busy ||
        _loading) {
      return;
    }
    final keys = HardwareKeyboard.instance;
    if (!(keys.isControlPressed || keys.isMetaPressed)) return;
    // Claim the wheel before nested scroll views or the browser zoom it.
    GestureBinding.instance.pointerSignalResolver.register(event, (resolved) {
      final scroll = resolved as PointerScrollEvent;
      final factor = math.exp((-scroll.scrollDelta.dy / 300).clamp(-4.0, 4.0));
      if (!mounted) return;
      setState(() {
        _fitWidth = false;
        _zoom = (_zoom * factor).clamp(0.5, 3.0);
      });
    });
  }

  Future<void> _insertTableAtCursor() async {
    if (!_canEditLayout || _busy || _isPurchaseRequest || _pages.isEmpty) {
      return;
    }
    final table = await showDocuTrackerInsertTableDialog(context);
    if (table == null || !mounted) return;
    final controller = _pages[_activePage].controller;
    final selection = controller.selection;
    final documentLength = controller.document.length;
    final rawIndex = selection.isValid
        ? selection.baseOffset
        : math.max(0, documentLength - 1);
    final index = rawIndex.clamp(0, math.max(0, documentLength - 1)).toInt();
    final length = selection.isValid
        ? (selection.extentOffset - selection.baseOffset).abs()
        : 0;
    final replaceLength = length.clamp(0, documentLength - index).toInt();
    controller.replaceText(
      index,
      replaceLength,
      quill.BlockEmbed(DocumentTable.embedType, table.encode()),
      TextSelection.collapsed(offset: index + 1),
    );
    if (!_dirty) setState(() => _dirty = true);
  }

  Future<void> _showToolSurface(Widget child) async {
    if (MediaQuery.sizeOf(context).width < 600) {
      await showModalBottomSheet<void>(
        context: context,
        useSafeArea: true,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (_) => SafeArea(
          child: SingleChildScrollView(
            child: Padding(padding: const EdgeInsets.all(16), child: child),
          ),
        ),
      );
    } else {
      await showDialog<void>(
        context: context,
        barrierColor: Colors.transparent,
        builder: (_) => Dialog(
          alignment: Alignment.topRight,
          insetPadding: const EdgeInsets.fromLTRB(24, 64, 24, 24),
          child: SizedBox(
            width: 420,
            child: SingleChildScrollView(
              child: Padding(padding: const EdgeInsets.all(16), child: child),
            ),
          ),
        ),
      );
    }
  }

  Widget _toolHeading(String title) => Builder(
    // Resolve the navigator inside the tool route, not the builder's navigator.
    builder: (toolContext) => Row(
      children: [
        Expanded(
          child: Text(title, style: Theme.of(context).textTheme.titleMedium),
        ),
        IconButton(
          tooltip: 'Close $title',
          onPressed: () => Navigator.of(toolContext).pop(),
          icon: const Icon(Icons.close),
        ),
      ],
    ),
  );

  Future<void> _showZoomTools() async {
    await _showToolSurface(
      StatefulBuilder(
        builder: (context, updateTools) {
          void update(VoidCallback change) {
            setState(change);
            updateTools(() {});
          }

          return Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              _toolHeading('Zoom'),
              Wrap(
                spacing: 8,
                children: [
                  TextButton(
                    onPressed: () => update(() {
                      _fitWidth = false;
                      _zoom = 1;
                    }),
                    child: const Text('Fit page'),
                  ),
                  TextButton(
                    onPressed: () => update(() {
                      _fitWidth = true;
                      _zoom = 1;
                    }),
                    child: const Text('Fit width'),
                  ),
                ],
              ),
              Row(
                children: [
                  IconButton(
                    tooltip: 'Zoom out',
                    onPressed: _zoom <= 0.5
                        ? null
                        : () => update(
                            () => _zoom = (_zoom - 0.1).clamp(0.5, 3.0),
                          ),
                    icon: const Icon(Icons.zoom_out),
                  ),
                  Expanded(
                    child: Text(
                      '${(_zoom * 100).round()}% of ${_fitWidth ? 'page width' : 'page fit'}',
                      textAlign: TextAlign.center,
                    ),
                  ),
                  IconButton(
                    tooltip: 'Zoom in',
                    onPressed: _zoom >= 3
                        ? null
                        : () => update(
                            () => _zoom = (_zoom + 0.1).clamp(0.5, 3.0),
                          ),
                    icon: const Icon(Icons.zoom_in),
                  ),
                ],
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _buildWorkspace() {
    return LayoutBuilder(
      builder: (context, constraints) {
        final showPanel =
            _signaturePanelOpen &&
            constraints.maxWidth >= _signaturePanelBreakpoint;
        return Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(child: _buildDocumentCanvas()),
            if (showPanel)
              SizedBox(
                width: 336,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(0, 12, 12, 12),
                  child: DocuTrackerSignatureFieldsPanel(
                    fields: _signatureFields,
                    activePage: _activePage + 1,
                    selectedFieldId: _selectedFieldId,
                    canEditLayout: _canEditLayout,
                    isBusy: _busy,
                    isLocked: _isMemoSlot,
                    onClose: () => setState(() => _signaturePanelOpen = false),
                    onAddField: _canEditLayout && !_isMemo
                        ? () => unawaited(_addSignatureField())
                        : null,
                    onInsertOwn: _canInsertOwnOnDocument
                        ? () => unawaited(_insertOwnSignature())
                        : null,
                    onSelect: (field) => unawaited(_focusSignatureField(field)),
                    onSign: (field) => unawaited(
                      _isMemoSlot(field)
                          ? _signMemoSlot(field)
                          : _signField(field),
                    ),
                    onDelete: _deleteSignatureField,
                  ),
                ),
              ),
          ],
        );
      },
    );
  }

  Widget _buildDocumentCanvas() {
    final sheet = _visibleSheet;
    final index = _storedIndexForSheet(sheet);
    final page = _pages[index];
    final placing =
        !_exporting && _placement != null && _placement!.session.free;
    final placement = _placement;
    return ColoredBox(
      color: DocuTrackerTokens.canvasOf(context),
      child: Column(
        children: [
          if (placement != null && !_exporting)
            DocuTrackerSignaturePlacementBar(
              free: placement.session.free,
              enabled: !_busy,
              onConfirm: () => unawaited(_confirmPlacement()),
              onCancel: _cancelPlacement,
            ),
          Expanded(
            child: Listener(
              onPointerSignal: _onDocumentPointerSignal,
              child: LayoutBuilder(
                builder: (context, constraints) {
                  final pad = MediaQuery.sizeOf(context).width < 600
                      ? 10.0
                      : 20.0;
                  final widthFit = math.max(
                    0.01,
                    (constraints.maxWidth - pad * 2) / _paperWidth,
                  );
                  final heightFit = math.max(
                    0.01,
                    (constraints.maxHeight - pad * 2) / _paperHeight,
                  );
                  final scale =
                      (_fitWidth ? widthFit : math.min(widthFit, heightFit)) *
                      _zoom;
                  _renderScale = scale;
                  return SingleChildScrollView(
                    key: ValueKey(
                      _isPurchaseRequest
                          ? 'canvas-$index-${_purchaseSliceForSheet(sheet)}'
                          : 'canvas-$index',
                    ),
                    controller: page.canvasScroll,
                    physics: placing
                        ? const NeverScrollableScrollPhysics()
                        : null,
                    child: SingleChildScrollView(
                      controller: page.horizontalScroll,
                      scrollDirection: Axis.horizontal,
                      physics: placing
                          ? const NeverScrollableScrollPhysics()
                          : null,
                      child: ConstrainedBox(
                        constraints: BoxConstraints(
                          minWidth: constraints.maxWidth,
                          minHeight: constraints.maxHeight,
                        ),
                        child: Center(
                          child: Padding(
                            padding: EdgeInsets.all(pad),
                            child: _buildPage(
                              index,
                              scale,
                              purchaseSlice: _purchaseSliceForSheet(sheet),
                            ),
                          ),
                        ),
                      ),
                    ),
                  );
                },
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildCanvasControls() {
    return DocuTrackerBuilderCanvasBar(
      pageLabel: 'Page ${_visibleSheet + 1} of $_sheetCount',
      zoomLabel: '${(_zoom * 100).round()}%',
      pageCount: _sheetCount,
      enabled: !_busy,
      canGoPrevious: !_busy && _visibleSheet > 0,
      canGoNext: !_busy && _visibleSheet < _sheetCount - 1,
      onPrevious: () => unawaited(_goToSheet(_visibleSheet - 1)),
      onNext: () => unawaited(_goToSheet(_visibleSheet + 1)),
      onPickPage: (index) => unawaited(_goToSheet(index)),
      canZoomOut: !_busy && _zoom > 0.5,
      canZoomIn: !_busy && _zoom < 3,
      onZoomOut: () => setState(() {
        _fitWidth = false;
        _zoom = (_zoom - 0.1).clamp(0.5, 3.0);
      }),
      onZoomIn: () => setState(() {
        _fitWidth = false;
        _zoom = (_zoom + 0.1).clamp(0.5, 3.0);
      }),
      onFitPage: () => setState(() {
        _fitWidth = false;
        _zoom = 1;
      }),
      onFitWidth: () => setState(() {
        _fitWidth = true;
        _zoom = 1;
      }),
    );
  }

  Widget _buildPersistentFormatBar() {
    final enabled = _canEditLayout && !_busy && _pages.isNotEmpty;
    final controller = _pages[_activePage].controller;
    return Material(
      key: const ValueKey('docutracker-format-toolbar'),
      color: DocuTrackerTokens.surfaceOf(context),
      elevation: 1,
      shadowColor: Colors.black26,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        child: Wrap(
          spacing: 2,
          runSpacing: 2,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            _FormatButton(
              tooltip: 'Bold',
              icon: Icons.format_bold,
              enabled: enabled,
              onPressed: () => _toggle(controller, quill.Attribute.bold),
            ),
            _FormatButton(
              tooltip: 'Italic',
              icon: Icons.format_italic,
              enabled: enabled,
              onPressed: () => _toggle(controller, quill.Attribute.italic),
            ),
            _FormatButton(
              tooltip: 'Underline',
              icon: Icons.format_underline,
              enabled: enabled,
              onPressed: () => _toggle(controller, quill.Attribute.underline),
            ),
            const SizedBox(width: 6),
            _PopupFormat<int>(
              tooltip: 'Heading',
              icon: Icons.title,
              enabled: enabled,
              items: const <PopupMenuEntry<int>>[
                PopupMenuItem(value: 0, child: Text('Normal text')),
                PopupMenuItem(value: 1, child: Text('Heading 1')),
                PopupMenuItem(value: 2, child: Text('Heading 2')),
                PopupMenuItem(value: 3, child: Text('Heading 3')),
              ],
              onSelected: (level) => controller.formatSelection(
                quill.HeaderAttribute(level: level == 0 ? null : level),
              ),
            ),
            _PopupFormat<String>(
              tooltip: 'Font size',
              icon: Icons.format_size,
              enabled: enabled,
              items: const <PopupMenuEntry<String>>[
                PopupMenuItem(value: '12', child: Text('12 pt')),
                PopupMenuItem(value: '14', child: Text('14 pt')),
                PopupMenuItem(value: '16', child: Text('16 pt')),
                PopupMenuItem(value: '18', child: Text('18 pt')),
                PopupMenuItem(value: '24', child: Text('24 pt')),
              ],
              onSelected: (size) =>
                  controller.formatSelection(quill.SizeAttribute(size)),
            ),
            const SizedBox(width: 6),
            _FormatButton(
              tooltip: 'Align left',
              icon: Icons.format_align_left,
              enabled: enabled,
              onPressed: () =>
                  controller.formatSelection(const quill.AlignAttribute(null)),
            ),
            _FormatButton(
              tooltip: 'Align center',
              icon: Icons.format_align_center,
              enabled: enabled,
              onPressed: () => controller.formatSelection(
                const quill.AlignAttribute('center'),
              ),
            ),
            _FormatButton(
              tooltip: 'Align right',
              icon: Icons.format_align_right,
              enabled: enabled,
              onPressed: () => controller.formatSelection(
                const quill.AlignAttribute('right'),
              ),
            ),
            _FormatButton(
              tooltip: 'Bulleted list',
              icon: Icons.format_list_bulleted,
              enabled: enabled,
              onPressed: () =>
                  _toggle(controller, const quill.ListAttribute('bullet')),
            ),
            _FormatButton(
              tooltip: 'Numbered list',
              icon: Icons.format_list_numbered,
              enabled: enabled,
              onPressed: () =>
                  _toggle(controller, const quill.ListAttribute('ordered')),
            ),
            const SizedBox(width: 6),
            _FormatButton(
              tooltip: 'Insert table',
              icon: Icons.table_chart_outlined,
              enabled: enabled,
              onPressed: () => unawaited(_insertTableAtCursor()),
            ),
          ],
        ),
      ),
    );
  }

  void _toggle(quill.QuillController controller, quill.Attribute attribute) {
    final current = controller.getSelectionStyle().attributes[attribute.key];
    controller.formatSelection(
      current == null ? attribute : quill.Attribute.clone(attribute, null),
    );
    setState(() {});
  }

  Widget _buildPage(int index, double scale, {int? purchaseSlice}) {
    final page = _pages[index];
    final fields = _signatureFields
        .where(
          (field) =>
              field.pageNumber == index + 1 &&
              !_isMemoSlot(field) &&
              !(_isPurchaseRequest &&
                  DocuTrackerPurchaseLayout.isSlotLabel(field.label)),
        )
        .toList(growable: false);
    final placeLegacySignatures =
        index == 0 &&
        (_isMemo ||
            DocumentType.fromValue(widget.document.documentType) ==
                DocumentType.memo);
    final displayFractions = placeLegacySignatures
        ? {
            for (final placement in docuTrackerLegacyMemoSignaturePlacements(
              fields,
            ))
              placement.field.id: placement.fraction,
          }
        : const <String, Rect>{};
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        SizedBox(
          width: _paperWidth * scale,
          height: _paperHeight * scale,
          child: FittedBox(
            fit: BoxFit.fill,
            alignment: Alignment.topLeft,
            child: SizedBox(
              width: _paperWidth,
              height: _paperHeight,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(_exporting ? 0 : 2),
                  boxShadow: _exporting
                      ? null
                      : const <BoxShadow>[
                          BoxShadow(
                            color: Color(0x33000000),
                            blurRadius: 28,
                            spreadRadius: 1,
                            offset: Offset(0, 10),
                          ),
                          BoxShadow(
                            color: Color(0x14000000),
                            blurRadius: 6,
                            offset: Offset(0, 2),
                          ),
                        ],
                ),
                child: RepaintBoundary(
                  key: _pageKeys[index],
                  child: Container(
                    width: _paperWidth,
                    height: _paperHeight,
                    decoration: BoxDecoration(
                      color: Colors.white,
                      border: _exporting
                          ? null
                          : Border.all(
                              color: const Color(0xFFCBD5E1),
                              width: 1.1,
                            ),
                    ),
                    child: Stack(
                      clipBehavior: Clip.none,
                      children: [
                        Positioned.fill(
                          child: _isMemo && index == 0
                              ? DocuTrackerMemoSheet(
                                  size: const Size(_paperWidth, _paperHeight),
                                  toController: _memoTo,
                                  subjectController: _memoSubject,
                                  dateController: _memoDate,
                                  ccController: _memoCc,
                                  editable: _canEditLayout && !_busy,
                                  preparedBy: _memoSignatory(
                                    DocuTrackerMemoSlot.preparedBy,
                                  ),
                                  notedBy: _memoSignatory(
                                    DocuTrackerMemoSlot.notedBy,
                                  ),
                                  approvedBy: _memoSignatory(
                                    DocuTrackerMemoSlot.approvedBy,
                                  ),
                                  onSign:
                                      _exporting ||
                                          _saving ||
                                          _placement != null
                                      ? null
                                      : (field) =>
                                            unawaited(_signMemoSlot(field)),
                                  placementPreviewSlot: _exporting
                                      ? null
                                      : _placement?.memoSlot,
                                  placementPreviewBytes: _exporting
                                      ? null
                                      : _placement?.choice.displayBytes,
                                  release: DocuTrackerMemoRelease.fromDocument(
                                    _latestDocument ?? widget.document,
                                  ),
                                  letterheadBytes: _memoLetterheadBytes,
                                  body: _buildPageEditor(page, memo: true),
                                )
                              : _formatVersion >= _letterheadFormatVersion
                              ? DocuTrackerPrintablePageFrame(
                                  documentTitle: widget.document.title,
                                  letterheadImageBytes:
                                      _letterheadBackgroundBytes,
                                  child: _purchasePageBody(
                                    page,
                                    index,
                                    purchaseSlice: purchaseSlice,
                                  ),
                                )
                              : Padding(
                                  padding: const EdgeInsets.fromLTRB(
                                    _horizontalMargin,
                                    _verticalMargin,
                                    _horizontalMargin,
                                    _verticalMargin,
                                  ),
                                  child: _purchasePageBody(
                                    page,
                                    index,
                                    purchaseSlice: purchaseSlice,
                                  ),
                                ),
                        ),
                        if (purchaseSlice == null || purchaseSlice == 0)
                          for (final field in fields)
                            _buildSignatureField(
                              field,
                              fraction: displayFractions[field.id],
                            ),
                        if (!_exporting &&
                            _placement != null &&
                            _placement!.session.free &&
                            _placement!.session.anchor.top >= 0)
                          ..._buildFreePlacementLayer(),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _purchasePageBody(_EditorPage page, int index, {int? purchaseSlice}) {
    if (!_isPurchaseRequest || index != 0) return _buildPageEditor(page);
    final plan = _purchasePlan();
    final sliceIndex = (purchaseSlice ?? 0).clamp(0, plan.pages.length - 1);
    return DocuTrackerPurchaseSheet(
      controller: page.controller,
      plan: plan,
      slice: plan.pages[sliceIndex],
      editable: _canEditLayout && !_busy && !_exporting,
      fields: _signatureFields,
      onSign: _exporting || _saving || _placement != null
          ? null
          : (field) => unawaited(_signField(field)),
      placementPreviewFieldId:
          _exporting || _placement == null || _placement!.session.free
          ? null
          : _placement!.fieldId,
      placementPreviewBytes:
          _exporting || _placement == null || _placement!.session.free
          ? null
          : _placement!.choice.displayBytes,
    );
  }

  Widget _buildPageEditor(_EditorPage page, {bool memo = false}) {
    return quill.QuillEditor.basic(
      key: ObjectKey(page),
      controller: page.controller,
      focusNode: page.focusNode,
      scrollController: page.scrollController,
      config: quill.QuillEditorConfig(
        embedBuilders: [
          DocuTrackerPurchaseItemsEmbedBuilder(
            editable: _canEditLayout && !_busy,
          ),
          DocuTrackerDocumentTableEmbedBuilder(
            editable: _canEditLayout && !_busy && !_isPurchaseRequest,
          ),
        ],
        // A long Memo body scrolls here and flows onto extra printed pages,
        // so it never runs into the fixed signature block.
        scrollable: memo,
        customStyles: memo ? docuTrackerMemoBodyStyles() : null,
        expands: true,
        padding: EdgeInsets.zero,
        autoFocus: false,
        placeholder: _canEditLayout && !_exporting
            ? memo
                  ? 'Write the memorandum body…'
                  : 'Start typing your document…'
            : null,
        enableInteractiveSelection: true,
      ),
    );
  }

  List<Widget> _buildFreePlacementLayer() {
    final placement = _placement;
    if (placement == null || !placement.session.free) return const [];
    final anchor = placement.session.anchor;
    final pointer = placement.session.pointer;
    return <Widget>[
      Positioned.fromRect(
        rect: Rect.fromLTWH(
          anchor.left * _paperWidth,
          anchor.top * _paperHeight,
          anchor.width * _paperWidth,
          anchor.height * _paperHeight,
        ),
        child: IgnorePointer(
          child: DocuTrackerSignaturePlacementMark(
            bytes: placement.choice.displayBytes,
          ),
        ),
      ),
      if (pointer != null)
        Positioned(
          left: pointer.dx * _paperWidth - 11,
          top: pointer.dy * _paperHeight - 11,
          child: const IgnorePointer(
            child: DocuTrackerSignaturePlacementCursor(),
          ),
        ),
      Positioned.fill(
        child: MouseRegion(
          cursor: SystemMouseCursors.precise,
          child: Listener(
            behavior: HitTestBehavior.opaque,
            onPointerHover: _trackFreePlacement,
            onPointerMove: _trackFreePlacement,
            onPointerDown: _trackFreePlacement,
          ),
        ),
      ),
    ];
  }

  Widget _buildSignatureField(
    DocuTrackerSignatureField field, {
    Rect? fraction,
  }) {
    final selected = _selectedFieldId == field.id;
    final editable = !_exporting && _canEditLayout && !field.isSigned;
    final paintedElsewhere =
        fraction != null &&
        (fraction.left != field.x ||
            fraction.top != field.y ||
            fraction.width != field.width ||
            fraction.height != field.height);
    final canMoveSigned =
        !_exporting && field.isSigned && field.canSign && !paintedElsewhere;
    final movable = !_saving && (editable || canMoveSigned);
    final previewing =
        !_exporting &&
        _placement != null &&
        !_placement!.session.free &&
        _placement!.fieldId == field.id;
    final signable = !_exporting && !_saving && field.canSign && !previewing;
    final rect = fraction == null
        ? docuTrackerSignatureRect(field, const Size(_paperWidth, _paperHeight))
        : Rect.fromLTWH(
            fraction.left * _paperWidth,
            fraction.top * _paperHeight,
            fraction.width * _paperWidth,
            fraction.height * _paperHeight,
          );
    return Positioned.fromRect(
      rect: rect,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () {
          if (signable) {
            _signField(field);
          } else if (editable) {
            setState(() => _selectedFieldId = field.id);
          }
        },
        onPanStart: canMoveSigned ? (_) => _startSignedFieldDrag(field) : null,
        onPanUpdate: movable
            ? (details) => _moveFieldBy(field, details.delta)
            : null,
        onPanEnd: canMoveSigned
            ? (_) => unawaited(_finishSignedFieldDrag(field.id))
            : null,
        onPanCancel: canMoveSigned
            ? () => _cancelSignedFieldDrag(field.id)
            : null,
        child: Stack(
          clipBehavior: Clip.none,
          children: [
            Positioned.fill(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: field.isSigned
                      // A signed field overlays the document like ink, not a
                      // white card that obscures its name/designation lines.
                      ? Colors.transparent
                      : const Color(0xFFFFF7ED).withValues(alpha: 0.94),
                  border: Border.all(
                    color: field.isSigned
                        ? Colors.transparent
                        : selected
                        ? DocuTrackerTokens.brand
                        : const Color(0xFFF59E0B),
                    width: selected ? 2 : 1.2,
                  ),
                  borderRadius: BorderRadius.circular(6),
                ),
                child: previewing
                    ? DocuTrackerSignaturePlacementMark(
                        bytes: _placement!.choice.displayBytes,
                      )
                    : DocuTrackerSignatureFieldVisual(
                        field: field,
                        signable: signable,
                        exportMode: _exporting,
                      ),
              ),
            ),
            if (editable && selected)
              Positioned(
                right: -8,
                bottom: -8,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onPanUpdate: (details) => _updateField(
                    field,
                    width: field.width + details.delta.dx / _paperWidth,
                    height: field.height + details.delta.dy / _paperHeight,
                  ),
                  child: Container(
                    width: 18,
                    height: 18,
                    decoration: const BoxDecoration(
                      color: DocuTrackerTokens.brand,
                      shape: BoxShape.circle,
                    ),
                    child: const Icon(
                      Icons.open_in_full,
                      size: 11,
                      color: Colors.white,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _ActiveSignaturePlacement {
  _ActiveSignaturePlacement({
    required this.choice,
    required this.session,
    this.fieldId,
    this.memoSlot,
  });

  final DocuTrackerSignatureChoice choice;
  final DocuTrackerPlacementSession session;
  final String? fieldId;
  final DocuTrackerMemoSlot? memoSlot;
}

class _EditorPage {
  _EditorPage({required this.controller});

  final quill.QuillController controller;
  final FocusNode focusNode = FocusNode();
  final ScrollController scrollController = ScrollController();
  final ScrollController canvasScroll = ScrollController();
  final ScrollController horizontalScroll = ScrollController();
  StreamSubscription<dynamic>? changeSubscription;

  void dispose() {
    changeSubscription?.cancel();
    controller.dispose();
    focusNode.dispose();
    scrollController.dispose();
    canvasScroll.dispose();
    horizontalScroll.dispose();
  }
}

class _FormatButton extends StatelessWidget {
  const _FormatButton({
    required this.tooltip,
    required this.icon,
    required this.enabled,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;
  final bool enabled;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    // Keep the Quill selection when the toolbar is clicked.
    return ExcludeFocus(
      child: IconButton(
        tooltip: tooltip,
        onPressed: enabled ? onPressed : null,
        icon: Icon(icon),
        visualDensity: VisualDensity.compact,
      ),
    );
  }
}

class _PopupFormat<T> extends StatelessWidget {
  const _PopupFormat({
    required this.tooltip,
    required this.icon,
    required this.enabled,
    required this.items,
    required this.onSelected,
  });

  final String tooltip;
  final IconData icon;
  final bool enabled;
  final List<PopupMenuEntry<T>> items;
  final ValueChanged<T> onSelected;

  @override
  Widget build(BuildContext context) {
    return PopupMenuButton<T>(
      tooltip: tooltip,
      enabled: enabled,
      itemBuilder: (_) => items,
      onSelected: onSelected,
      icon: Icon(icon),
      style: IconButton.styleFrom(visualDensity: VisualDensity.compact),
    );
  }
}
