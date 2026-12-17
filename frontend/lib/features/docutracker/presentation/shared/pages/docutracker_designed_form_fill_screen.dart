import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:pdf/pdf.dart';
import 'package:printing/printing.dart';
import 'package:provider/provider.dart';

import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_memo_template.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_builder_chrome.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_supplemental_preview.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_signature_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_designed_form_fill.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_designed_print.dart';
import 'package:hrms_plaridel/features/dtr/locator/models/locator_print_layout.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_form_signatories.dart';
import 'package:hrms_plaridel/features/dtr/locator/utils/locator_layout_pdf.dart';

/// Employee fill surface for types with a saved Printed Form layout.
///
/// Shows the admin-designed page (including Memo overrides). Employees edit
/// designated field insides only. Layout chrome, shapes, background, and
/// signature slots stay fixed to the designed positions.
class DocuTrackerDesignedFormFillScreen extends StatefulWidget {
  const DocuTrackerDesignedFormFillScreen({super.key, required this.document});

  final DocuTrackerDocument document;

  @override
  State<DocuTrackerDesignedFormFillScreen> createState() =>
      _DocuTrackerDesignedFormFillScreenState();
}

class _DocuTrackerDesignedFormFillScreenState
    extends State<DocuTrackerDesignedFormFillScreen> {
  final Map<String, TextEditingController> _controllers = {};
  final Map<String, FocusNode> _focusNodes = {};

  DocuTrackerDocument? _document;
  DocuTrackerDocumentBuilderData? _builder;
  DocuTrackerMemoTemplate? _memo;
  LocatorPrintLayout? _layout;
  Uint8List? _backgroundPng;
  List<DocuTrackerSignatureField> _signatureFields = const [];
  String? _error;
  bool _loading = true;
  bool _rendering = false;
  bool _saving = false;
  bool _dirty = false;
  bool _canEdit = false;
  double _zoom = 1;
  bool _fitWidth = false;

  DocuTrackerDocument get _doc => _document ?? widget.document;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    for (final node in _focusNodes.values) {
      node.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    final documentId = widget.document.id?.trim() ?? '';
    if (documentId.isEmpty) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'Save the draft before opening this form.';
      });
      return;
    }

    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final provider = context.read<DocuTrackerProvider>();
      final latest =
          await provider.fetchDocument(documentId) ?? widget.document;
      final config = await loadDocuTrackerDocumentPrintConfig(documentId);
      if (!mounted) return;

      if (config == null) {
        setState(() {
          _loading = false;
          _error =
              'The saved Printed Form is unavailable. Ask a DocuTracker administrator to check the document layout.';
        });
        return;
      }

      Uint8List? backgroundPng;
      if (config.hasBackground) {
        backgroundPng = await _loadBackgroundPng(documentId);
        if (backgroundPng == null) {
          throw StateError('The saved background is unavailable.');
        }
      }

      final builder = await provider.loadDocumentBuilder(documentId);
      if (!mounted) return;

      final memo = builder?.pages.isNotEmpty == true
          ? builder!.pages.first.memo
          : null;

      _disposeEditors();
      final values = docuTrackerFillValuesFromDocument(latest, memo: memo);
      for (final element in config.layout.elements) {
        if (element.kind != 'field') continue;
        final source = element.source.trim();
        if (source.isEmpty) continue;
        _controllers.putIfAbsent(
          source,
          () => TextEditingController(text: values[source] ?? ''),
        );
        _focusNodes.putIfAbsent(source, FocusNode.new);
      }

      setState(() {
        _document = latest;
        _builder = builder;
        _memo = memo;
        _layout = config.layout;
        _backgroundPng = backgroundPng;
        _signatureFields = builder?.signatureFields ?? const [];
        _canEdit = builder?.canEditLayout == true;
        _dirty = false;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = error is StateError
            ? error.message
            : 'Could not load the printed form for this document.';
      });
    }
  }

  Future<Uint8List?> _loadBackgroundPng(String documentId) async {
    try {
      final bytes = await context
          .read<DocuTrackerProvider>()
          .loadDocumentPrintBackground(documentId);
      if (bytes == null || bytes.isEmpty) return null;
      final raster = await Printing.raster(
        bytes,
        pages: const [0],
        dpi: 96,
      ).first.timeout(const Duration(seconds: 15));
      return await raster.toPng();
    } catch (_) {
      return null;
    }
  }

  void _disposeEditors() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    for (final node in _focusNodes.values) {
      node.dispose();
    }
    _controllers.clear();
    _focusNodes.clear();
  }

  void _markDirty() {
    if (_dirty) return;
    setState(() => _dirty = true);
  }

  Future<bool> _save() async {
    if (!_canEdit || _saving) return false;
    final documentId = _doc.id;
    if (documentId == null) return false;

    final subject = _controllers['subject']?.text.trim();
    final title =
        (_controllers['title']?.text.trim().isNotEmpty == true
            ? _controllers['title']!.text.trim()
            : null) ??
        (subject?.isNotEmpty == true ? subject : null) ??
        _doc.title;
    final body =
        (_controllers['body'] ?? _controllers['description'])?.text ??
        _doc.description;

    setState(() {
      _saving = true;
      _error = null;
    });
    final provider = context.read<DocuTrackerProvider>();
    try {
      DocuTrackerMemoTemplate? nextMemo = _memo;
      final builder = _builder;
      if (docuTrackerDocumentIsMemo(_doc) && builder != null) {
        nextMemo = DocuTrackerMemoTemplate(
          to: _controllers['to']?.text ?? _memo?.to ?? '',
          subject:
              subject ?? _controllers['title']?.text ?? _memo?.subject ?? title,
          date: _controllers['date']?.text ?? _memo?.date ?? '',
          cc: _controllers['cc']?.text ?? _memo?.cc ?? '',
        );
        final pages = <DocuTrackerDocumentPage>[
          if (builder.pages.isEmpty)
            DocuTrackerDocumentPage(delta: const [], memo: nextMemo)
          else
            for (var i = 0; i < builder.pages.length; i++)
              i == 0
                  ? DocuTrackerDocumentPage(
                      delta: builder.pages[i].delta,
                      memo: nextMemo,
                    )
                  : builder.pages[i],
        ];
        final savedBuilder = await provider.saveDocumentBuilder(
          documentId: documentId,
          pages: pages,
          signatureFields: builder.signatureFields,
          revision: builder.revision,
        );
        if (!mounted) return false;
        if (savedBuilder == null) {
          setState(() {
            _saving = false;
            _error = provider.builderError ?? 'Could not save the form.';
          });
          return false;
        }
        _builder = savedBuilder;
        _memo = savedBuilder.pages.isNotEmpty
            ? savedBuilder.pages.first.memo
            : nextMemo;
        _signatureFields = savedBuilder.signatureFields;
      }

      final updated = await provider.updateDocumentMetadata(
        documentId: documentId,
        title: title.isEmpty ? _doc.title : title,
        description: body,
      );
      if (!mounted) return false;
      if (updated == null) {
        setState(() {
          _saving = false;
          _error = provider.error ?? 'Could not save the form.';
        });
        return false;
      }
      final values = docuTrackerFillValuesFromDocument(
        updated,
        memo: _memo ?? nextMemo,
      );
      for (final entry in _controllers.entries) {
        final next = values[entry.key];
        if (next != null && entry.value.text != next) {
          entry.value.text = next;
        }
      }
      setState(() {
        _document = updated;
        _saving = false;
        _dirty = false;
      });
      return true;
    } catch (_) {
      if (!mounted) return false;
      setState(() {
        _saving = false;
        _error = 'Could not save the form.';
      });
      return false;
    }
  }

  Future<void> _signOnForm(String selection) async {
    final id = _doc.id;
    final builder = _builder;
    if (id == null || builder == null || _saving) return;
    if (_dirty && _canEdit) {
      final saved = await _save();
      if (!saved || !mounted) return;
    }
    final supplemental = selection == 'supplemental'
        ? builder.supplementalSignOff
        : null;
    final own = selection == 'own' && builder.canAddOwnSignature;
    final field = builder.signatureFields
        .where(
          (field) => field.id == selection && field.canSign && !field.isSigned,
        )
        .firstOrNull;
    if (supplemental == null && field == null && !own) return;
    final provider = context.read<DocuTrackerProvider>();
    setState(() => _saving = true);
    try {
      final choice = await showDocuTrackerSignatureDialog(
        context,
        provider: provider,
        title: supplemental == null
            ? 'Sign document'
            : 'Complete Supplemental Sign-off',
        nativeSigning: true,
        requiresVerified:
            supplemental != null ||
            field?.canSignAsOic == true ||
            (own && builder.canAddOwnSignatureAsOic),
        supplemental: supplemental != null,
      );
      if (!mounted || choice == null) return;
      final result = supplemental != null || own
          ? await provider.addOwnSignatureField(
              documentId: id,
              pageNumber: 1,
              x: 0,
              y: 0,
              width: 1,
              height: 1,
              supplementalOriginalFieldId: supplemental?.originalFieldId,
              signatureAssetId: choice.signatureAssetId,
              imageBytes: choice.imageBytes,
              mimeType: choice.mimeType,
              sourceType: choice.sourceType,
              saveForReuse: choice.saveForReuse,
            )
          : await provider.signDocumentField(
              documentId: id,
              fieldId: field!.id,
              signatureAssetId: choice.signatureAssetId,
              imageBytes: choice.imageBytes,
              mimeType: choice.mimeType,
              sourceType: choice.sourceType,
              saveForReuse: choice.saveForReuse,
            );
      if (!mounted) return;
      if (result == null) {
        setState(
          () =>
              _error = provider.builderError ?? 'Could not sign this document.',
        );
      } else {
        await _load();
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _outputForm({required bool export}) async {
    final layout = _layout;
    if (_rendering || layout == null || _builder?.viewerCanExport != true) {
      return;
    }
    setState(() {
      _rendering = true;
      _error = null;
    });
    try {
      if (_dirty && !await _save()) return;
      if (!mounted) return;
      final bytes = await buildDocuTrackerDesignedPrintPdf(
        document: _doc,
        signatureFields: _signatureFields,
        memo: _memo,
        pages: _builder?.pages ?? const [],
      );
      if (!mounted) return;
      if (bytes == null || bytes.isEmpty) {
        throw StateError('The saved Printed Form could not be rendered.');
      }
      final name = _doc.documentNumber ?? 'DocuTracker document';
      if (export) {
        await Printing.sharePdf(bytes: bytes, filename: '$name.pdf');
      } else {
        await showDialog<void>(
          context: context,
          builder: (context) => Dialog(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 900),
              child: PdfPreview(
                build: (_) async => bytes,
                pdfFileName: '$name.pdf',
                initialPageFormat: PdfPageFormat(
                  layout.pageWidth,
                  layout.pageHeight,
                ),
                canChangePageFormat: false,
                canChangeOrientation: false,
              ),
            ),
          ),
        );
      }
    } catch (_) {
      if (mounted) {
        setState(
          () => _error =
              'Could not render the saved form. Check your export access and try again.',
        );
      }
    } finally {
      if (mounted) setState(() => _rendering = false);
    }
  }

  void _onPointerSignal(PointerSignalEvent event) {
    if (event is! PointerScrollEvent ||
        event.scrollDelta.dy == 0 ||
        _loading ||
        _saving) {
      return;
    }
    final keys = HardwareKeyboard.instance;
    if (!(keys.isControlPressed || keys.isMetaPressed)) return;
    GestureBinding.instance.pointerSignalResolver.register(event, (resolved) {
      final scroll = resolved as PointerScrollEvent;
      final factor = math.exp((-scroll.scrollDelta.dy / 300).clamp(-4.0, 4.0));
      if (!mounted) return;
      setState(() {
        _zoom = (_zoom * factor).clamp(0.5, 3.0);
      });
    });
  }

  Future<bool> _onWillPop() async {
    if (!_dirty || !_canEdit) return true;
    final action = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Unsaved changes'),
        content: const Text('Save your form before leaving?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop('discard'),
            child: const Text('Discard'),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop('cancel'),
            child: const Text('Keep editing'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop('save'),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    if (action == 'cancel' || action == null) return false;
    if (action == 'discard') return true;
    return _save();
  }

  @override
  Widget build(BuildContext context) {
    final layout = _layout;
    final supplemental = _builder?.supplementalSignatures ?? const [];
    final signable = _signatureFields.where(
      (field) => field.canSign && !field.isSigned,
    );
    final signOff = _builder?.supplementalSignOff;
    final canAddSignature =
        _builder?.canAddOwnSignature == true &&
        signOff == null &&
        signable.isEmpty;
    return PopScope(
      canPop: !(_dirty && _canEdit),
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final navigator = Navigator.of(context);
        if (await _onWillPop() && mounted) {
          navigator.pop();
        }
      },
      child: Scaffold(
        backgroundColor: DocuTrackerTokens.canvasOf(context),
        appBar: AppBar(
          title: Text(_doc.title.isEmpty ? 'Fill form' : _doc.title),
          actions: [
            if (supplemental.isNotEmpty)
              IconButton(
                tooltip: 'View supplemental sign-offs',
                icon: const Icon(Icons.post_add_outlined),
                onPressed: _loading
                    ? null
                    : () => showDialog<void>(
                        context: context,
                        builder: (_) => DocuTrackerSupplementalPreview(
                          reference: _doc.documentNumber ?? _doc.title,
                          signatures: supplemental,
                        ),
                      ),
              ),
            if (_builder?.viewerCanExport == true && layout != null) ...[
              IconButton(
                tooltip: 'Preview and print',
                icon: const Icon(Icons.print_outlined),
                onPressed: _rendering || _saving || _loading
                    ? null
                    : () => _outputForm(export: false),
              ),
              IconButton(
                tooltip: 'Export PDF',
                icon: const Icon(Icons.picture_as_pdf_outlined),
                onPressed: _rendering || _saving || _loading
                    ? null
                    : () => _outputForm(export: true),
              ),
            ],
            if (_canEdit)
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: FilledButton.tonalIcon(
                  key: const ValueKey('docutracker-fill-save'),
                  onPressed: _saving || !_dirty
                      ? null
                      : () => unawaited(_save()),
                  icon: _saving
                      ? const SizedBox.square(
                          dimension: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : Icon(
                          _dirty
                              ? Icons.save_outlined
                              : Icons.check_circle_outline,
                        ),
                  label: Text(_saving ? 'Saving…' : 'Save Draft'),
                ),
              ),
            if (signable.isNotEmpty || signOff != null || canAddSignature)
              PopupMenuButton<String>(
                tooltip: 'Signatures',
                enabled: !_loading && layout != null && !_rendering && !_saving,
                icon: const Icon(Icons.draw_outlined),
                onSelected: (value) => unawaited(_signOnForm(value)),
                itemBuilder: (_) => [
                  if (signOff != null)
                    const PopupMenuItem(
                      value: 'supplemental',
                      child: Text('Complete Supplemental Sign-off'),
                    ),
                  if (canAddSignature)
                    const PopupMenuItem(
                      value: 'own',
                      child: Text('Add my signature'),
                    ),
                  for (final field in signable)
                    PopupMenuItem(value: field.id, child: Text(field.label)),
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
            if (!_loading && layout != null)
              Material(
                color: DocuTrackerTokens.brandSoftOf(
                  context,
                ).withValues(alpha: 0.45),
                child: const Padding(
                  padding: EdgeInsets.fromLTRB(14, 10, 14, 10),
                  child: Row(
                    children: [
                      Icon(Icons.edit_note_rounded, size: 18),
                      SizedBox(width: 10),
                      Expanded(
                        child: Text(
                          'Fill the fields on this form. Labels, background, and '
                          'signature places stay fixed by the administrator.',
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : layout == null
                  ? const Center(child: Text('Printed form unavailable.'))
                  : Listener(
                      onPointerSignal: _onPointerSignal,
                      child: _buildCanvas(layout),
                    ),
            ),
            DocuTrackerBuilderCanvasBar(
              pageLabel: 'Page 1 of 1',
              zoomLabel: '${(_zoom * 100).round()}%',
              pageCount: 1,
              enabled: !_loading && !_saving,
              canGoPrevious: false,
              canGoNext: false,
              onPrevious: null,
              onNext: null,
              onPickPage: (_) {},
              canZoomOut: !_loading && _zoom > 0.5,
              canZoomIn: !_loading && _zoom < 3,
              onZoomOut: () => setState(() {
                _zoom = (_zoom - 0.1).clamp(0.5, 3.0);
              }),
              onZoomIn: () => setState(() {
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
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildCanvas(LocatorPrintLayout layout) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final pad = MediaQuery.sizeOf(context).width < 600 ? 10.0 : 20.0;
        final pageW = layout.pageWidth;
        final pageH = layout.pageHeight;
        final widthFit = math.max(
          0.01,
          (constraints.maxWidth - pad * 2) / pageW,
        );
        final heightFit = math.max(
          0.01,
          (constraints.maxHeight - pad * 2) / pageH,
        );
        final scale =
            (_fitWidth ? widthFit : math.min(widthFit, heightFit)) * _zoom;
        return SingleChildScrollView(
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: ConstrainedBox(
              constraints: BoxConstraints(
                minWidth: constraints.maxWidth,
                minHeight: constraints.maxHeight,
              ),
              child: Center(
                child: Padding(
                  padding: EdgeInsets.all(pad),
                  child: SizedBox(
                    width: pageW * scale,
                    height: pageH * scale,
                    child: FittedBox(
                      fit: BoxFit.fill,
                      child: SizedBox(
                        width: pageW,
                        height: pageH,
                        child: _buildPage(layout),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _buildPage(LocatorPrintLayout layout) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.white,
        boxShadow: const [
          BoxShadow(
            color: Color(0x33000000),
            blurRadius: 28,
            offset: Offset(0, 10),
          ),
        ],
      ),
      child: Stack(
        children: [
          if (_backgroundPng != null)
            Positioned.fill(
              child: Image.memory(_backgroundPng!, fit: BoxFit.fill),
            ),
          for (final element in layout.elements) _buildElement(element),
        ],
      ),
    );
  }

  Widget _buildElement(LocatorPrintElement element) {
    final child = switch (element.kind) {
      'text' => _fixedText(element),
      'field' => _fieldEditor(element),
      'signature' => _signatureSlot(element),
      'line' => CustomPaint(painter: _LinePainter(element)),
      'rectangle' => DecoratedBox(
        decoration: BoxDecoration(
          border: Border.all(
            color: Colors.black87,
            width: math.max(0.6, element.decoration.borderWidth),
          ),
          color: element.decoration.fillColor == null
              ? Colors.transparent
              : const Color(0x14000000),
        ),
      ),
      'table' => _staticTable(element),
      _ => const SizedBox.shrink(),
    };
    return Positioned(
      left: element.x,
      top: element.y,
      width: element.width,
      height: element.height,
      child: child,
    );
  }

  Widget _fixedText(LocatorPrintElement element) {
    return IgnorePointer(
      child: Align(
        alignment: _align(element.align),
        child: Text(
          element.text,
          style: TextStyle(
            color: Colors.black,
            fontSize: element.fontSize,
            fontWeight: element.bold ? FontWeight.w700 : FontWeight.w400,
            fontFamily: element.fontFamily,
          ),
        ),
      ),
    );
  }

  Widget _fieldEditor(LocatorPrintElement element) {
    final source = element.source.trim();
    final writable =
        _canEdit && !_saving && docuTrackerFillSourceIsWritable(source);
    final controller = _controllers[source];
    final focusNode = _focusNodes[source];
    final label = element.showLabel ? element.label.trim() : '';

    if (controller == null || focusNode == null) {
      return _readOnlyValue(
        element,
        docuTrackerFillValuesFromDocument(_doc)[source] ?? '',
      );
    }

    return AnimatedBuilder(
      animation: focusNode,
      builder: (context, _) {
        final focused = focusNode.hasFocus;
        return DecoratedBox(
          decoration: BoxDecoration(
            border: Border.all(
              color: focused && writable
                  ? DocuTrackerTokens.brand
                  : Colors.transparent,
              width: focused && writable ? 1.5 : 0,
            ),
            color: focused && writable
                ? DocuTrackerTokens.brand.withValues(alpha: 0.06)
                : Colors.transparent,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (label.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(left: 2, right: 2, top: 1),
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: math.max(8, element.fontSize - 2),
                      fontWeight: FontWeight.w600,
                      color: Colors.black87,
                    ),
                  ),
                ),
              Expanded(
                child: TextField(
                  key: ValueKey('docutracker-fill-field-$source'),
                  controller: controller,
                  focusNode: focusNode,
                  readOnly: !writable,
                  maxLines: null,
                  expands: true,
                  style: TextStyle(
                    color: Colors.black,
                    fontSize: element.fontSize,
                    fontWeight: element.bold
                        ? FontWeight.w700
                        : FontWeight.w400,
                    fontFamily: element.fontFamily,
                  ),
                  textAlign: switch (element.align) {
                    'center' => TextAlign.center,
                    'right' => TextAlign.right,
                    _ => TextAlign.left,
                  },
                  decoration: const InputDecoration(
                    isDense: true,
                    border: InputBorder.none,
                    contentPadding: EdgeInsets.symmetric(
                      horizontal: 4,
                      vertical: 2,
                    ),
                  ),
                  onChanged: writable ? (_) => _markDirty() : null,
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _readOnlyValue(LocatorPrintElement element, String value) {
    final label = element.showLabel ? element.label.trim() : '';
    return IgnorePointer(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (label.isNotEmpty)
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: math.max(8, element.fontSize - 2),
                fontWeight: FontWeight.w600,
              ),
            ),
          Expanded(
            child: Align(
              alignment: _align(element.align),
              child: Text(
                value,
                style: TextStyle(
                  color: Colors.black,
                  fontSize: element.fontSize,
                  fontWeight: element.bold ? FontWeight.w700 : FontWeight.w400,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _signatureSlot(LocatorPrintElement element) {
    final source = element.source.trim();
    final signatory =
        docuTrackerPrintSignatoriesFromFields(_signatureFields)[source] ??
        const LocatorPrintedSignatory();
    final bytes = signatory.signatureBytes;
    final styled =
        element.fontFamily != null ||
        docuTrackerPdfLayout(_layout!).fontFamily != null;
    final named = element.signatureStyle != 'csc' || source != 'applicant';
    final nameSize = styled || element.signatureStyle == 'csc'
        ? element.fontSize
        : element.fontSize.clamp(8, 12).toDouble();
    final captionSize = element.signatureStyle == 'csc'
        ? element.fontSize
        : styled
        ? (element.fontSize * .75).clamp(6, 54).toDouble()
        : 8.0;
    final name = SizedBox(
      height: styled || element.signatureStyle == 'csc' ? nameSize * 1.2 : 14,
      child: FittedBox(
        fit: BoxFit.scaleDown,
        child: Text(
          signatory.name,
          style: TextStyle(
            fontSize: nameSize,
            fontWeight: FontWeight.bold,
            color: Colors.black,
          ),
        ),
      ),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: bytes != null && bytes.isNotEmpty
              ? Image.memory(bytes, fit: BoxFit.contain)
              : const SizedBox.shrink(),
        ),
        if (named && element.signatureStyle != 'csc') name,
        const Divider(height: 3, thickness: .7, color: Colors.black54),
        if (named && element.signatureStyle == 'csc') name,
        Text(
          locatorSignatureCaption(element, signatory),
          textAlign: switch (element.align) {
            'center' => TextAlign.center,
            'right' => TextAlign.right,
            _ => TextAlign.left,
          },
          maxLines: 2,
          overflow: TextOverflow.clip,
          style: TextStyle(fontSize: captionSize, color: Colors.black87),
        ),
      ],
    );
  }

  Widget _staticTable(LocatorPrintElement element) {
    if (element.cells.isEmpty) return const SizedBox.shrink();
    final values = docuTrackerFillValuesFromDocument(_doc, memo: _memo);
    final rowHeight = element.height / element.cells.length;
    return Table(
      columnWidths: {
        for (final (index, weight) in element.columnWidths.indexed)
          index: FlexColumnWidth(weight),
      },
      border: element.borders
          ? TableBorder.all(color: Colors.black87, width: 0.6)
          : null,
      children: [
        for (final row in element.cells)
          TableRow(
            children: [
              for (final cell in row)
                Container(
                  height: rowHeight,
                  padding: const EdgeInsets.all(3),
                  child: Text(
                    cell.kind == 'field'
                        ? (values[cell.source] ?? '')
                        : cell.text,
                    overflow: TextOverflow.clip,
                    style: TextStyle(
                      fontSize: element.fontSize,
                      color: Colors.black,
                    ),
                  ),
                ),
            ],
          ),
      ],
    );
  }

  Alignment _align(String align) => switch (align) {
    'center' => Alignment.center,
    'right' => Alignment.centerRight,
    _ => Alignment.centerLeft,
  };
}

class _LinePainter extends CustomPainter {
  _LinePainter(this.element);
  final LocatorPrintElement element;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = Colors.black87
      ..strokeWidth = math.max(0.8, element.decoration.borderWidth);
    canvas.drawLine(
      Offset(0, size.height / 2),
      Offset(size.width, size.height / 2),
      paint,
    );
  }

  @override
  bool shouldRepaint(covariant _LinePainter oldDelegate) =>
      oldDelegate.element != element;
}
