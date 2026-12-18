import 'package:hrms_plaridel/features/docutracker/models/document_classification.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_classification.dart';
import 'dart:async';
import 'dart:math';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:hrms_plaridel/features/docutracker/data/navigation/docutracker_document_navigation.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_create_document_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_error_banner.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_tracking_scanner.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_registration_camera.dart';
import 'package:hrms_plaridel/providers/auth_provider.dart';

enum DocuTrackerRegistrationFormat {
  physicalOnly('physical_only', 'Physical', Icons.inventory_2_outlined),
  digitalOnly('digital_only', 'Digital', Icons.picture_as_pdf_outlined),
  both('physical_and_digital', 'Both', Icons.layers_outlined);

  const DocuTrackerRegistrationFormat(this.apiValue, this.label, this.icon);
  final String apiValue;
  final String label;
  final IconData icon;

  bool get includesPhysical => this == physicalOnly || this == both;
  bool get includesDigital => this == digitalOnly || this == both;
}

class DocuTrackerPickedReferenceFile {
  const DocuTrackerPickedReferenceFile({
    required this.name,
    required this.bytes,
  });

  final String name;
  final List<int> bytes;
}

class DocuTrackerRegistrationDraft {
  const DocuTrackerRegistrationDraft({
    required this.documentType,
    required this.title,
    required this.documentFormat,
    required this.registrationAcknowledged,
    required this.idempotencyKey,
    this.classification = DocumentClassification.internal,
    this.officialDocumentNumber,
    this.description,
    this.originalDocumentDate,
    this.physicalPageCount,
    this.physicalCondition,
    this.physicalConditionNotes,
    this.supportingAttachmentsSummary,
    this.fileBytes,
    this.fileName,
  });

  final DocumentType documentType;
  final String title;
  final String documentFormat;
  final bool registrationAcknowledged;
  final String idempotencyKey;
  final DocumentClassification classification;
  final String? officialDocumentNumber;
  final String? description;
  final String? originalDocumentDate;
  final int? physicalPageCount;
  final String? physicalCondition;
  final String? physicalConditionNotes;
  final String? supportingAttachmentsSummary;
  final List<int>? fileBytes;
  final String? fileName;
}

class DocuTrackerRegistrationSubmitResult {
  const DocuTrackerRegistrationSubmitResult.success(this.document)
    : error = null;
  const DocuTrackerRegistrationSubmitResult.failure(this.error)
    : document = null;

  final DocuTrackerDocument? document;
  final String? error;

  bool get isSuccess => document != null;
}

typedef DocuTrackerRegistrationContextLoader =
    Future<Map<String, dynamic>> Function();
typedef DocuTrackerDuplicateCheckLoader =
    Future<Map<String, dynamic>> Function({
      required String officialDocumentNumber,
      String? documentType,
    });
typedef DocuTrackerRegisterSubmitter =
    Future<DocuTrackerRegistrationSubmitResult> Function(
      DocuTrackerRegistrationDraft draft,
    );
typedef DocuTrackerReferenceFilePicker =
    Future<DocuTrackerPickedReferenceFile?> Function();
typedef DocuTrackerWorkflowCompatibilityLoader =
    Future<DocuTrackerWorkflowCompatibility?> Function({
      required String documentType,
      required String documentFormat,
    });

/// Opens the compact Register Existing Document dialog on desktop/tablet
/// (max 640px, <= 90% viewport height) or a bottom sheet on mobile.
Future<void> showDocuTrackerRegisterDocumentDialog(
  BuildContext context, {
  required AuthProvider auth,
  required DocuTrackerProvider provider,
  List<DocumentType>? allowedDocumentTypes,
  bool isAdmin = false,
  VoidCallback? onRegistered,
}) async {
  final typeOptions = docuTrackerCreatableTypeOptions(allowedDocumentTypes);
  final size = MediaQuery.sizeOf(context);
  final isMobile = size.width < 600;

  Future<DocuTrackerRegistrationSubmitResult> submit(
    DocuTrackerRegistrationDraft draft,
  ) async {
    final doc = await provider.registerExistingDocument(
      documentType: draft.documentType,
      title: draft.title,
      documentFormat: draft.documentFormat,
      registrationAcknowledged: draft.registrationAcknowledged,
      idempotencyKey: draft.idempotencyKey,
      classification: draft.classification,
      officialDocumentNumber: draft.officialDocumentNumber,
      description: draft.description,
      originalDocumentDate: draft.originalDocumentDate,
      physicalPageCount: draft.physicalPageCount,
      physicalCondition: draft.physicalCondition,
      physicalConditionNotes: draft.physicalConditionNotes,
      supportingAttachmentsSummary: draft.supportingAttachmentsSummary,
      fileBytes: draft.fileBytes,
      fileName: draft.fileName,
    );
    if (doc != null) return DocuTrackerRegistrationSubmitResult.success(doc);
    final raw = provider.error?.trim();
    return DocuTrackerRegistrationSubmitResult.failure(
      raw != null && raw.isNotEmpty
          ? docuTrackerDisplayError(raw)
          : 'Could not register this document. Please try again.',
    );
  }

  var created = false;
  Widget buildContent(BuildContext ctx) => DocuTrackerRegisterDocumentForm(
    typeOptions: typeOptions,
    onSubmit: submit,
    onClose: () => Navigator.of(ctx).pop(),
    onSuccess: (doc) {
      created = true;
      Navigator.of(ctx).pop(doc);
    },
    onOpenExisting: (doc) => Navigator.of(ctx).pop(doc),
    loadExisting: provider.fetchDocument,
  );

  final DocuTrackerDocument? registered;
  if (isMobile) {
    registered = await showModalBottomSheet<DocuTrackerDocument>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: DocuTrackerTokens.surfaceOf(context),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(14)),
      ),
      builder: (ctx) {
        final viewInsets = MediaQuery.viewInsetsOf(ctx).bottom;
        final maxHeight = MediaQuery.sizeOf(ctx).height * 0.92;
        return Padding(
          padding: EdgeInsets.only(bottom: viewInsets),
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: maxHeight),
            child: buildContent(ctx),
          ),
        );
      },
    );
  } else {
    registered = await showDialog<DocuTrackerDocument>(
      context: context,
      builder: (ctx) {
        final vp = MediaQuery.sizeOf(ctx);
        return Dialog(
          backgroundColor: DocuTrackerTokens.surfaceOf(ctx),
          surfaceTintColor: Colors.transparent,
          insetPadding: const EdgeInsets.symmetric(
            horizontal: 20,
            vertical: 20,
          ),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusMd),
            side: BorderSide(color: DocuTrackerTokens.borderSubtleOf(ctx)),
          ),
          clipBehavior: Clip.antiAlias,
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxWidth: 640,
              maxHeight: vp.height * 0.9,
            ),
            child: buildContent(ctx),
          ),
        );
      },
    );
  }

  if (registered == null || !context.mounted) return;
  if (created) {
    onRegistered?.call();
    final tracking = registered.documentNumber?.trim();
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          tracking != null && tracking.isNotEmpty
              ? 'Document registered ($tracking). Review and submit when ready.'
              : 'Document registered. Review and submit when ready.',
        ),
      ),
    );
  }
  await openDocuTrackerDocumentDetail(
    context,
    document: registered,
    isAdmin: isAdmin,
    userId: auth.user?.id ?? '',
    onReturned: onRegistered,
  );
}

/// Modern, compact single-page form for registering an existing external document.
class DocuTrackerRegisterDocumentForm extends StatefulWidget {
  const DocuTrackerRegisterDocumentForm({
    super.key,
    required this.typeOptions,
    required this.onSubmit,
    required this.onSuccess,
    this.onClose,
    this.loadContext,
    this.checkDuplicate,
    this.pickFile,
    this.loadCompatibility,
    this.onOpenExisting,
    this.loadExisting,
  });

  final List<DocumentType> typeOptions;
  final DocuTrackerRegisterSubmitter onSubmit;
  final ValueChanged<DocuTrackerDocument> onSuccess;
  final VoidCallback? onClose;
  final DocuTrackerRegistrationContextLoader? loadContext;
  final DocuTrackerDuplicateCheckLoader? checkDuplicate;
  final DocuTrackerReferenceFilePicker? pickFile;
  final DocuTrackerWorkflowCompatibilityLoader? loadCompatibility;
  final ValueChanged<DocuTrackerDocument>? onOpenExisting;
  final Future<DocuTrackerDocument?> Function(String)? loadExisting;

  @override
  State<DocuTrackerRegisterDocumentForm> createState() =>
      _DocuTrackerRegisterDocumentFormState();
}

class _DocuTrackerRegisterDocumentFormState
    extends State<DocuTrackerRegisterDocumentForm> {
  static const Map<String, String> _conditionLabels = {
    'intact': 'Intact',
    'worn': 'Worn',
    'damaged': 'Damaged',
    'incomplete': 'Incomplete',
    'sealed': 'Sealed',
  };

  final _titleController = TextEditingController();
  final _titleFocus = FocusNode();
  final _officialNumberController = TextEditingController();
  final _notesController = TextEditingController();
  final _dateController = TextEditingController();
  final _pageCountController = TextEditingController();
  final _conditionNotesController = TextEditingController();
  final _attachmentsSummaryController = TextEditingController();

  DocuTrackerRegistrationFormat _format =
      DocuTrackerRegistrationFormat.physicalOnly;
  DocumentType? _selectedType;
  String _physicalCondition = 'intact';
  DocumentClassification _classification = DocumentClassification.internal;
  bool _acknowledged = false;

  DocuTrackerPickedReferenceFile? _pickedFile;
  bool _loadingContext = true;
  String? _originatingOfficeName;

  Timer? _duplicateDebounce;
  bool _checkingDuplicate = false;
  int _duplicateCount = 0;
  List<Map<String, dynamic>> _visibleDuplicates = const [];
  bool _showDuplicateList = false;

  bool _submitting = false;
  bool _scanning = false;
  String? _scanOffice;
  bool _scanSuggestionsApplied = false;
  int _duplicateRequestId = 0;
  String? _serverError;
  bool _touchedValidation = false;
  late String _idempotencyKey;
  DocuTrackerWorkflowCompatibility? _workflowCompatibility;
  int _compatibilityRequestId = 0;

  @override
  void initState() {
    super.initState();
    _idempotencyKey = _generateIdempotencyKey();
    if (widget.typeOptions.length == 1) {
      _selectedType = widget.typeOptions.single;
    }
    _loadRegistrationContext();
    _refreshCompatibility();
  }

  @override
  void dispose() {
    _duplicateDebounce?.cancel();
    _titleController.dispose();
    _titleFocus.dispose();
    _officialNumberController.dispose();
    _notesController.dispose();
    _dateController.dispose();
    _pageCountController.dispose();
    _conditionNotesController.dispose();
    _attachmentsSummaryController.dispose();
    super.dispose();
  }

  static String _generateIdempotencyKey() {
    final rng = Random();
    final rand = List.generate(
      12,
      (_) => rng.nextInt(16).toRadixString(16),
    ).join();
    return 'reg-${DateTime.now().microsecondsSinceEpoch}-$rand';
  }

  Future<void> _loadRegistrationContext() async {
    try {
      final loader =
          widget.loadContext ??
          DocuTrackerRepository.instance.getRegistrationContext;
      final data = await loader();
      if (!mounted) return;
      final office = data['originating_department_name']?.toString().trim();
      setState(() {
        _originatingOfficeName = (office != null && office.isNotEmpty)
            ? office
            : null;
        _loadingContext = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _loadingContext = false);
    }
  }

  Future<void> _refreshCompatibility() async {
    final type = _selectedType;
    if (type == null) {
      if (_workflowCompatibility != null && mounted) {
        setState(() => _workflowCompatibility = null);
      }
      return;
    }
    final reqId = ++_compatibilityRequestId;
    try {
      final result = widget.loadCompatibility != null
          ? await widget.loadCompatibility!(
              documentType: type.value,
              documentFormat: _format.apiValue,
            )
          : await DocuTrackerRepository.instance.getWorkflowCompatibility(
              documentType: type.value,
              registrationMode: 'external',
              documentFormat: _format.apiValue,
            );
      if (!mounted || reqId != _compatibilityRequestId) return;
      setState(() => _workflowCompatibility = result);
    } catch (_) {
      if (!mounted || reqId != _compatibilityRequestId) return;
      setState(() => _workflowCompatibility = null);
    }
  }

  void _scheduleDuplicateCheck() {
    _duplicateDebounce?.cancel();
    final requestId = ++_duplicateRequestId;
    final ref = _officialNumberController.text.trim();
    final title = _titleController.text.trim();
    if (ref.isEmpty && (title.length < 3 || widget.onOpenExisting == null)) {
      if (_duplicateCount != 0 ||
          _visibleDuplicates.isNotEmpty ||
          _checkingDuplicate) {
        setState(() {
          _checkingDuplicate = false;
          _duplicateCount = 0;
          _visibleDuplicates = const [];
          _showDuplicateList = false;
        });
      }
      return;
    }
    setState(() {
      _checkingDuplicate = true;
      _duplicateCount = 0;
      _visibleDuplicates = const [];
    });
    _duplicateDebounce = Timer(const Duration(milliseconds: 350), () async {
      if (!mounted || requestId != _duplicateRequestId) return;
      final repo = DocuTrackerRepository.instance;
      try {
        final res =
            widget.onOpenExisting != null && widget.checkDuplicate == null
            ? await repo.findPhysicalRegistrationMatches(
                title: title,
                reference: ref,
                documentType: _selectedType?.value,
              )
            : await (widget.checkDuplicate ??
                  repo.checkDuplicateOfficialNumber)(
                officialDocumentNumber: ref,
                documentType: _selectedType?.value,
              );
        if (!mounted || requestId != _duplicateRequestId) return;
        final count = (res['match_count'] as num?)?.toInt() ?? 0;
        final rawMatches = res['visible_matches'];
        final visible = rawMatches is List
            ? rawMatches
                  .whereType<Map>()
                  .map((m) => Map<String, dynamic>.from(m))
                  .toList(growable: false)
            : const <Map<String, dynamic>>[];
        setState(() {
          _checkingDuplicate = false;
          _duplicateCount = count;
          _visibleDuplicates = visible;
          if (_scanSuggestionsApplied) _showDuplicateList = count > 0;
        });
      } catch (_) {
        if (!mounted || requestId != _duplicateRequestId) return;
        setState(() {
          _checkingDuplicate = false;
          _duplicateCount = 0;
          _visibleDuplicates = const [];
        });
      }
    });
  }

  Future<void> _openTrackingCode() async {
    final tracking = await scanDocuTrackerTrackingCode(context);
    if (tracking == null || !mounted) return;
    setState(() {
      _scanning = true;
      _serverError = null;
    });
    try {
      final id = await DocuTrackerRepository.instance.lookupPhysicalTracking(
        tracking,
      );
      if (!mounted) return;
      final document = id == null ? null : await widget.loadExisting?.call(id);
      if (!mounted) return;
      if (document != null) {
        widget.onOpenExisting?.call(document);
      } else {
        setState(
          () => _serverError =
              'No accessible physical registration found. Check the label or continue with Manual Registration.',
        );
      }
    } catch (_) {
      if (mounted) {
        setState(
          () => _serverError =
              'Could not look up the tracking code. Try again or continue manually.',
        );
      }
    } finally {
      if (mounted) setState(() => _scanning = false);
    }
  }

  Future<void> _scanDocument() async {
    final type = _selectedType ?? widget.typeOptions.first;
    final useCamera = supportsRegistrationCamera
        ? await showDialog<bool>(
            context: context,
            builder: (ctx) => SimpleDialog(
              title: const Text('Scan physical document'),
              children: [
                SimpleDialogOption(
                  onPressed: () => Navigator.pop(ctx, true),
                  child: const Text('Take photo'),
                ),
                SimpleDialogOption(
                  onPressed: () => Navigator.pop(ctx, false),
                  child: const Text('Upload PNG, JPEG, or PDF'),
                ),
              ],
            ),
          )
        : false;
    if (!mounted || useCamera == null) return;
    setState(() {
      _scanning = true;
      _serverError = null;
    });
    try {
      List<int>? bytes;
      String name;
      if (useCamera) {
        bytes = await captureRegistrationPhoto();
        name = bytes?.firstOrNull == 0x89 ? 'scan.png' : 'scan.jpg';
      } else {
        final files = await FilePicker.platform.pickFiles(
          type: FileType.custom,
          allowedExtensions: ['png', 'jpg', 'jpeg', 'pdf'],
          withData: true,
        );
        if (files == null) return;
        bytes = files.files.single.bytes;
        name = files.files.single.name;
      }
      if (!mounted || bytes == null) return;
      if (bytes.isEmpty || bytes.length > 10 * 1024 * 1024) {
        setState(
          () =>
              _serverError = 'Choose a readable PNG, JPEG, or PDF up to 10 MB.',
        );
        return;
      }
      final suggestions = await DocuTrackerRepository.instance
          .scanPhysicalRegistration(
            documentType: type.value,
            bytes: bytes,
            name: name,
          );
      if (!mounted) return;
      if (suggestions == null) {
        setState(
          () => _serverError =
              'No registration details were found. Enter the details manually.',
        );
        return;
      }
      setState(() {
        _selectedType ??= widget.typeOptions
            .where((t) => t.value == suggestions.type)
            .firstOrNull;
        if (_titleController.text.isEmpty) {
          _titleController.text = suggestions.title ?? '';
        }
        if (_officialNumberController.text.isEmpty) {
          _officialNumberController.text = suggestions.reference ?? '';
        }
        if (_dateController.text.isEmpty) {
          _dateController.text = suggestions.date ?? '';
        }
        _scanOffice = suggestions.office;
        _scanSuggestionsApplied = true;
      });
      _refreshCompatibility();
      _scheduleDuplicateCheck();
    } catch (_) {
      if (mounted) {
        setState(
          () => _serverError =
              'Could not read the scan. Try another file or enter the details manually.',
        );
      }
    } finally {
      if (mounted) setState(() => _scanning = false);
    }
  }

  Future<void> _openMatch(String id) async {
    setState(() => _scanning = true);
    try {
      final match = await widget.loadExisting?.call(id);
      if (!mounted) return;
      if (match != null) {
        widget.onOpenExisting?.call(match);
      } else {
        setState(
          () => _serverError = 'The matching document is no longer accessible.',
        );
      }
    } catch (_) {
      if (mounted) {
        setState(
          () => _serverError = 'The matching document could not be loaded.',
        );
      }
    } finally {
      if (mounted) setState(() => _scanning = false);
    }
  }

  Future<void> _pickOriginalDate() async {
    final now = DateTime.now();
    final earliest = DateTime(1980);
    final initial = DateTime.tryParse(_dateController.text.trim()) ?? now;
    final picked = await showDatePicker(
      context: context,
      initialDate: initial.isBefore(earliest) || initial.isAfter(now)
          ? now
          : initial,
      firstDate: earliest,
      lastDate: DateTime(now.year + 2),
    );
    if (picked == null || !mounted) return;
    final y = picked.year.toString().padLeft(4, '0');
    final m = picked.month.toString().padLeft(2, '0');
    final d = picked.day.toString().padLeft(2, '0');
    setState(() {
      _dateController.text = '$y-$m-$d';
      _serverError = null;
    });
  }

  Future<void> _pickReferenceFile() async {
    if (_submitting) return;
    if (widget.pickFile != null) {
      final picked = await widget.pickFile!();
      if (picked == null || !mounted) return;
      setState(() {
        _pickedFile = picked;
        _serverError = null;
      });
      return;
    }
    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: const ['pdf', 'jpg', 'jpeg', 'png'],
      allowMultiple: false,
      withData: true,
    );
    if (result == null ||
        result.files.isEmpty ||
        result.files.single.bytes == null) {
      return;
    }
    final f = result.files.single;
    if (!mounted) return;
    setState(() {
      _pickedFile = DocuTrackerPickedReferenceFile(
        name: f.name,
        bytes: f.bytes!,
      );
      _serverError = null;
    });
  }

  bool get _needsConditionNotes =>
      _format.includesPhysical &&
      (_physicalCondition == 'damaged' || _physicalCondition == 'incomplete');

  String? get _typeError =>
      _selectedType == null ? 'Select a document type.' : null;

  String? get _titleError {
    final t = _titleController.text.trim();
    if (t.isEmpty) return 'Enter a document title.';
    if (t.length > 200) return 'Title must be 200 characters or fewer.';
    return null;
  }

  String? get _pageCountError {
    if (!_format.includesPhysical) return null;
    final raw = _pageCountController.text.trim();
    final parsed = int.tryParse(raw);
    if (raw.isEmpty || parsed == null || parsed < 1 || parsed > 5000) {
      return 'Enter 1 to 5000 pages.';
    }
    return null;
  }

  String? get _conditionNotesError {
    if (!_needsConditionNotes) return null;
    if (_conditionNotesController.text.trim().isEmpty) {
      return 'Briefly describe the damage or missing pages.';
    }
    return null;
  }

  String? get _attachmentError {
    if (_format == DocuTrackerRegistrationFormat.digitalOnly &&
        _pickedFile == null) {
      return 'Attach the PDF or scanned image for a digital document.';
    }
    return null;
  }

  bool get _isFormValid =>
      widget.typeOptions.isNotEmpty &&
      _typeError == null &&
      _titleError == null &&
      _pageCountError == null &&
      _conditionNotesError == null &&
      _attachmentError == null &&
      _acknowledged;

  Future<void> _handleSubmit() async {
    if (_submitting ||
        _scanning ||
        (widget.onOpenExisting != null && _checkingDuplicate)) {
      return;
    }
    setState(() {
      _touchedValidation = true;
      _serverError = null;
    });
    if (!_isFormValid) return;
    if (widget.onOpenExisting != null && _duplicateCount > 0) {
      final separate = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Possible existing registration'),
          content: const Text(
            'Review the matches before continuing. Register only if this is a separate document.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Review matches'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Register separate document'),
            ),
          ],
        ),
      );
      if (!mounted) return;
      if (separate != true) {
        setState(() => _showDuplicateList = true);
        return;
      }
    }

    final file = _format.includesDigital ? _pickedFile : null;
    final draft = DocuTrackerRegistrationDraft(
      documentType: _selectedType!,
      title: _titleController.text.trim(),
      documentFormat: _format.apiValue,
      registrationAcknowledged: _acknowledged,
      idempotencyKey: _idempotencyKey,
      classification: _classification,
      officialDocumentNumber: _officialNumberController.text.trim().isEmpty
          ? null
          : _officialNumberController.text.trim(),
      description: _notesController.text.trim().isEmpty
          ? null
          : _notesController.text.trim(),
      originalDocumentDate: _dateController.text.trim().isEmpty
          ? null
          : _dateController.text.trim(),
      physicalPageCount: _format.includesPhysical
          ? int.parse(_pageCountController.text.trim())
          : null,
      physicalCondition: _format.includesPhysical ? _physicalCondition : null,
      physicalConditionNotes:
          _format.includesPhysical &&
              _conditionNotesController.text.trim().isNotEmpty
          ? _conditionNotesController.text.trim()
          : null,
      supportingAttachmentsSummary:
          _format.includesPhysical &&
              _attachmentsSummaryController.text.trim().isNotEmpty
          ? _attachmentsSummaryController.text.trim()
          : null,
      fileBytes: file?.bytes,
      fileName: file?.name,
    );

    setState(() => _submitting = true);
    try {
      final result = await widget.onSubmit(draft);
      if (!mounted) return;
      if (result.isSuccess) {
        setState(() => _submitting = false);
        widget.onSuccess(result.document!);
        return;
      }
      setState(() {
        _submitting = false;
        _serverError =
            result.error ?? 'Could not register document. Please try again.';
      });
      if (widget.onOpenExisting != null) _scheduleDuplicateCheck();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _serverError = docuTrackerDisplayError(e.toString());
      });
    }
  }

  InputDecoration _inputDecoration(
    BuildContext context, {
    required String hint,
    String? errorText,
    Widget? suffixIcon,
  }) {
    final border = OutlineInputBorder(
      borderRadius: BorderRadius.circular(8),
      borderSide: BorderSide(color: DocuTrackerTokens.borderSubtleOf(context)),
    );
    return InputDecoration(
      hintText: hint,
      hintStyle: TextStyle(
        fontSize: 13.5,
        color: DocuTrackerTokens.textMutedOf(context).withValues(alpha: 0.75),
      ),
      errorText: errorText,
      errorMaxLines: 2,
      suffixIcon: suffixIcon,
      filled: true,
      fillColor: DocuTrackerTokens.insetOf(context),
      isDense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
      border: border,
      enabledBorder: border,
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: const BorderSide(
          color: DocuTrackerTokens.brand,
          width: 1.5,
        ),
      ),
      errorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: const BorderSide(color: DocuTrackerTokens.overdueAccent),
      ),
    );
  }

  Widget _fieldLabel(
    BuildContext context,
    String label, {
    bool required = false,
    String? optionalHint,
  }) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Row(
        children: [
          Flexible(
            child: Text(
              label,
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w700,
                color: DocuTrackerTokens.textPrimaryOf(context),
              ),
            ),
          ),
          if (required)
            const Text(
              ' *',
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w700,
                color: DocuTrackerTokens.brand,
              ),
            )
          else if (optionalHint != null)
            Text(
              ' · $optionalHint',
              style: DocuTrackerTokens.metaStyle(
                context,
              ).copyWith(fontSize: 11.5),
            ),
        ],
      ),
    );
  }

  Widget _sectionHeading(BuildContext context, String title) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Text(
        title,
        style: TextStyle(
          fontSize: 11.5,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.6,
          color: DocuTrackerTokens.textMutedOf(context),
        ),
      ),
    );
  }

  Widget _responsivePair({
    required bool twoColumns,
    required Widget left,
    required Widget right,
  }) {
    if (!twoColumns) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [left, const SizedBox(height: 12), right],
      );
    }
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(child: left),
        const SizedBox(width: 12),
        Expanded(child: right),
      ],
    );
  }

  Widget _buildFormatSelector(BuildContext context) {
    final narrow = MediaQuery.sizeOf(context).width < 400;
    return Container(
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
      ),
      child: Row(
        children: [
          for (final option in DocuTrackerRegistrationFormat.values)
            Expanded(
              child: Material(
                color: _format == option
                    ? DocuTrackerTokens.surfaceOf(context)
                    : Colors.transparent,
                borderRadius: BorderRadius.circular(8),
                child: InkWell(
                  key: ValueKey('register-format-${option.apiValue}'),
                  borderRadius: BorderRadius.circular(8),
                  onTap: _submitting
                      ? null
                      : () {
                          setState(() {
                            _format = option;
                            _serverError = null;
                          });
                          _refreshCompatibility();
                        },
                  child: Container(
                    constraints: BoxConstraints(minHeight: narrow ? 44 : 38),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 8,
                    ),
                    decoration: _format == option
                        ? BoxDecoration(
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(
                              color: DocuTrackerTokens.brand.withValues(
                                alpha: 0.35,
                              ),
                            ),
                          )
                        : null,
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        if (!narrow) ...[
                          Icon(
                            option.icon,
                            size: 16,
                            color: _format == option
                                ? DocuTrackerTokens.brand
                                : DocuTrackerTokens.textMutedOf(context),
                          ),
                          const SizedBox(width: 6),
                        ],
                        Flexible(
                          child: Text(
                            option.label,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: _format == option
                                  ? FontWeight.w700
                                  : FontWeight.w600,
                              color: _format == option
                                  ? DocuTrackerTokens.textPrimaryOf(context)
                                  : DocuTrackerTokens.textSecondaryOf(context),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildDuplicateWarning(BuildContext context) {
    if (_checkingDuplicate) {
      return Padding(
        padding: const EdgeInsets.only(top: 6),
        child: Row(
          children: [
            const SizedBox(
              width: 12,
              height: 12,
              child: CircularProgressIndicator(strokeWidth: 1.8),
            ),
            const SizedBox(width: 8),
            Text(
              'Checking for existing registrations…',
              style: DocuTrackerTokens.metaStyle(context),
            ),
          ],
        ),
      );
    }
    if (_duplicateCount <= 0) return const SizedBox.shrink();
    const amber = Color(0xFFB45309);
    return Container(
      key: const ValueKey('register-duplicate-warning'),
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.tintOf(
          context,
          light: const Color(0xFFFFFBEB),
          accent: amber,
        ),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: amber.withValues(alpha: 0.35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                Icons.warning_amber_rounded,
                size: 16,
                color: DocuTrackerTokens.toneOf(context, amber),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  _duplicateCount == 1
                      ? _officialNumberController.text.trim().isEmpty
                            ? '1 possible match. Verify before registering.'
                            : '1 existing record uses this reference number. Verify before registering.'
                      : '$_duplicateCount possible matches. Verify before registering.',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: DocuTrackerTokens.toneOf(context, amber),
                  ),
                ),
              ),
              if (_visibleDuplicates.isNotEmpty)
                TextButton(
                  onPressed: () =>
                      setState(() => _showDuplicateList = !_showDuplicateList),
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    foregroundColor: DocuTrackerTokens.toneOf(context, amber),
                  ),
                  child: Text(
                    _showDuplicateList ? 'Hide' : 'View',
                    style: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
            ],
          ),
          if (_showDuplicateList && _visibleDuplicates.isNotEmpty) ...[
            const SizedBox(height: 6),
            for (final item in _visibleDuplicates)
              ListTile(
                dense: true,
                contentPadding: EdgeInsets.zero,
                onTap:
                    _scanning ||
                        _submitting ||
                        widget.loadExisting == null ||
                        item['id'] is! String
                    ? null
                    : () => _openMatch(item['id'] as String),
                title: Text(
                  '${item['document_number'] ?? '—'} · ${item['title'] ?? 'Untitled'}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: DocuTrackerTokens.metaStyle(context),
                ),
              ),
          ],
        ],
      ),
    );
  }

  String _formatFileSize(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }

  Widget _buildAttachmentPicker(BuildContext context) {
    final file = _pickedFile;
    final err = _touchedValidation ? _attachmentError : null;
    final isRequired = _format == DocuTrackerRegistrationFormat.digitalOnly;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _fieldLabel(
          context,
          'Reference file',
          required: isRequired,
          optionalHint: isRequired ? null : 'Optional',
        ),
        Material(
          color: DocuTrackerTokens.insetOf(context),
          borderRadius: BorderRadius.circular(8),
          child: InkWell(
            key: const ValueKey('register-pick-file'),
            onTap: _submitting ? null : _pickReferenceFile,
            borderRadius: BorderRadius.circular(8),
            child: Container(
              constraints: const BoxConstraints(minHeight: 44),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(8),
                border: Border.all(
                  color: err != null
                      ? DocuTrackerTokens.overdueAccent
                      : DocuTrackerTokens.borderSubtleOf(context),
                ),
              ),
              child: Row(
                children: [
                  Icon(
                    file != null
                        ? Icons.description_outlined
                        : Icons.upload_file_outlined,
                    size: 18,
                    color: DocuTrackerTokens.brand,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: file != null
                        ? Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                file.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                  color: DocuTrackerTokens.textPrimaryOf(
                                    context,
                                  ),
                                ),
                              ),
                              Text(
                                _formatFileSize(file.bytes.length),
                                style: DocuTrackerTokens.metaStyle(context),
                              ),
                            ],
                          )
                        : Text(
                            'Upload PDF, PNG, or JPG (max 10 MB)',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: DocuTrackerTokens.textSecondaryOf(context),
                            ),
                          ),
                  ),
                  if (file != null)
                    IconButton(
                      tooltip: 'Remove file',
                      visualDensity: VisualDensity.compact,
                      constraints: const BoxConstraints(
                        minWidth: 36,
                        minHeight: 36,
                      ),
                      onPressed: _submitting
                          ? null
                          : () => setState(() => _pickedFile = null),
                      icon: Icon(
                        Icons.close_rounded,
                        size: 17,
                        color: DocuTrackerTokens.textMutedOf(context),
                      ),
                    )
                  else
                    Text(
                      'Browse',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                        color: DocuTrackerTokens.brand,
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
        if (err != null) ...[
          const SizedBox(height: 5),
          Text(
            err,
            style: const TextStyle(
              fontSize: 12,
              color: DocuTrackerTokens.overdueAccent,
            ),
          ),
        ],
        const SizedBox(height: 5),
        Text(
          'Original file is kept as-is. Scanned signatures do not replace workflow e-signatures.',
          style: DocuTrackerTokens.metaStyle(context).copyWith(fontSize: 11.5),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final narrowViewport = MediaQuery.sizeOf(context).width < 600;
    final pad = narrowViewport ? 16.0 : 22.0;

    return Material(
      color: DocuTrackerTokens.surfaceOf(context),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: EdgeInsets.fromLTRB(pad, narrowViewport ? 14 : 18, 12, 12),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Register existing document',
                        style: TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.w800,
                          color: DocuTrackerTokens.textPrimaryOf(context),
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        'Assign a DocuTracker tracking number while preserving its official reference.',
                        style: DocuTrackerTokens.metaStyle(context),
                      ),
                    ],
                  ),
                ),
                if (widget.onClose != null)
                  IconButton(
                    tooltip: 'Close',
                    onPressed: _submitting ? null : widget.onClose,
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
          ),
          Divider(height: 1, color: DocuTrackerTokens.borderSubtleOf(context)),
          Flexible(
            child: LayoutBuilder(
              builder: (context, constraints) {
                final twoColumns = constraints.maxWidth >= 500;
                return SingleChildScrollView(
                  padding: EdgeInsets.fromLTRB(pad, 16, pad, 16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (_serverError != null) ...[
                        DocuTrackerErrorBanner(
                          message: _serverError!,
                          onDismiss: () => setState(() => _serverError = null),
                        ),
                        const SizedBox(height: 14),
                      ],
                      if (widget.onOpenExisting != null) ...[
                        Wrap(
                          spacing: 8,
                          runSpacing: 4,
                          children: [
                            OutlinedButton.icon(
                              onPressed: _scanning || _submitting
                                  ? null
                                  : _openTrackingCode,
                              icon: const Icon(Icons.qr_code_scanner),
                              label: const Text('Scan QR Code'),
                            ),
                            OutlinedButton.icon(
                              onPressed:
                                  _scanning ||
                                      _submitting ||
                                      widget.typeOptions.isEmpty
                                  ? null
                                  : _scanDocument,
                              icon: const Icon(Icons.document_scanner_outlined),
                              label: const Text('Scan Document'),
                            ),
                            TextButton(
                              onPressed: _scanning || _submitting
                                  ? null
                                  : _titleFocus.requestFocus,
                              child: const Text('Manual Registration'),
                            ),
                          ],
                        ),
                        if (_scanning) const LinearProgressIndicator(),
                        if (_scanSuggestionsApplied)
                          Text(
                            _scanOffice == null
                                ? 'Review the suggested fields before registering.'
                                : 'Review the suggested fields. Office on scan: $_scanOffice.',
                          ),
                        const SizedBox(height: 12),
                      ],
                      if (widget.typeOptions.isEmpty) ...[
                        Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: DocuTrackerTokens.insetOf(context),
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(
                              color: DocuTrackerTokens.borderSubtleOf(context),
                            ),
                          ),
                          child: Text(
                            'Your account does not have permission to register any document type.',
                            style: DocuTrackerTokens.subtitleStyle(context),
                          ),
                        ),
                        const SizedBox(height: 14),
                      ],
                      _buildFormatSelector(context),
                      if (_workflowCompatibility != null) ...[
                        const SizedBox(height: 10),
                        _WorkflowCompatibilityNotice(
                          compatibility: _workflowCompatibility!,
                        ),
                      ],
                      const SizedBox(height: 18),
                      _sectionHeading(context, 'DOCUMENT INFORMATION'),
                      _responsivePair(
                        twoColumns: twoColumns,
                        left: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            _fieldLabel(
                              context,
                              'Document type',
                              required: true,
                            ),
                            DropdownButtonFormField<DocumentType>(
                              key: const ValueKey('register-document-type'),
                              initialValue: _selectedType,
                              isExpanded: true,
                              decoration: _inputDecoration(
                                context,
                                hint: 'Select type',
                                errorText: _touchedValidation
                                    ? _typeError
                                    : null,
                              ),
                              items: [
                                for (final type in widget.typeOptions)
                                  DropdownMenuItem<DocumentType>(
                                    value: type,
                                    child: Text(
                                      type.displayName,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(fontSize: 13.5),
                                    ),
                                  ),
                              ],
                              onChanged: _submitting
                                  ? null
                                  : (value) {
                                      setState(() {
                                        _selectedType = value;
                                        _serverError = null;
                                      });
                                      _scheduleDuplicateCheck();
                                      _refreshCompatibility();
                                    },
                            ),
                          ],
                        ),
                        right: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            _fieldLabel(
                              context,
                              'Official document number',
                              optionalHint: 'Optional',
                            ),
                            TextField(
                              key: const ValueKey('register-official-number'),
                              controller: _officialNumberController,
                              enabled: !_submitting,
                              maxLength: 120,
                              style: const TextStyle(fontSize: 13.5),
                              decoration: _inputDecoration(
                                context,
                                hint: 'e.g. MEMO-2026-015',
                              ).copyWith(counterText: ''),
                              onChanged: (_) {
                                setState(() => _serverError = null);
                                _scheduleDuplicateCheck();
                              },
                            ),
                          ],
                        ),
                      ),
                      _buildDuplicateWarning(context),
                      const SizedBox(height: 12),
                      _fieldLabel(context, 'Document title', required: true),
                      TextField(
                        key: const ValueKey('register-title'),
                        controller: _titleController,
                        focusNode: _titleFocus,
                        enabled: !_submitting,
                        maxLength: 200,
                        style: const TextStyle(fontSize: 13.5),
                        decoration: _inputDecoration(
                          context,
                          hint:
                              'Exact title or subject printed on the document',
                          errorText: _touchedValidation ? _titleError : null,
                        ).copyWith(counterText: ''),
                        onChanged: (_) {
                          setState(() => _serverError = null);
                          if (_officialNumberController.text.trim().isEmpty) {
                            _scheduleDuplicateCheck();
                          }
                        },
                      ),
                      const SizedBox(height: 12),
                      DocuTrackerClassificationSelector(
                        value: _classification,
                        onChanged: _submitting
                            ? null
                            : (level) =>
                                  setState(() => _classification = level),
                      ),
                      const SizedBox(height: 12),
                      _responsivePair(
                        twoColumns: twoColumns,
                        left: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            _fieldLabel(
                              context,
                              'Original document date',
                              optionalHint: 'Optional',
                            ),
                            TextField(
                              key: const ValueKey('register-original-date'),
                              controller: _dateController,
                              readOnly: true,
                              enabled: !_submitting,
                              onTap: _pickOriginalDate,
                              style: const TextStyle(fontSize: 13.5),
                              decoration: _inputDecoration(
                                context,
                                hint: 'YYYY-MM-DD',
                                suffixIcon: IconButton(
                                  tooltip: 'Pick date',
                                  onPressed: _submitting
                                      ? null
                                      : _pickOriginalDate,
                                  icon: Icon(
                                    Icons.calendar_today_outlined,
                                    size: 17,
                                    color: DocuTrackerTokens.textMutedOf(
                                      context,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                        right: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            _fieldLabel(context, 'Originating office'),
                            Container(
                              key: const ValueKey(
                                'register-originating-office',
                              ),
                              width: double.infinity,
                              constraints: const BoxConstraints(minHeight: 42),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 10,
                              ),
                              decoration: BoxDecoration(
                                color: DocuTrackerTokens.insetOf(
                                  context,
                                ).withValues(alpha: 0.7),
                                borderRadius: BorderRadius.circular(8),
                                border: Border.all(
                                  color: DocuTrackerTokens.borderSubtleOf(
                                    context,
                                  ),
                                ),
                              ),
                              child: Row(
                                children: [
                                  Icon(
                                    Icons.lock_outline_rounded,
                                    size: 15,
                                    color: DocuTrackerTokens.textMutedOf(
                                      context,
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      _loadingContext
                                          ? 'Loading office…'
                                          : (_originatingOfficeName ??
                                                'Unassigned'),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                        fontSize: 13.5,
                                        color:
                                            DocuTrackerTokens.textSecondaryOf(
                                              context,
                                            ),
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 12),
                      _fieldLabel(
                        context,
                        'Subject / notes',
                        optionalHint: 'Optional',
                      ),
                      TextField(
                        key: const ValueKey('register-notes'),
                        controller: _notesController,
                        enabled: !_submitting,
                        minLines: 2,
                        maxLines: 3,
                        style: const TextStyle(fontSize: 13.5),
                        decoration: _inputDecoration(
                          context,
                          hint: 'Brief summary or external sender reference',
                        ),
                      ),
                      if (_format.includesPhysical) ...[
                        const SizedBox(height: 18),
                        Divider(
                          height: 1,
                          color: DocuTrackerTokens.borderSubtleOf(context),
                        ),
                        const SizedBox(height: 16),
                        _sectionHeading(context, 'PHYSICAL VERIFICATION'),
                        _responsivePair(
                          twoColumns: twoColumns,
                          left: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              _fieldLabel(
                                context,
                                'Page count',
                                required: true,
                              ),
                              TextField(
                                key: const ValueKey('register-page-count'),
                                controller: _pageCountController,
                                enabled: !_submitting,
                                keyboardType: TextInputType.number,
                                inputFormatters: [
                                  FilteringTextInputFormatter.digitsOnly,
                                ],
                                style: const TextStyle(fontSize: 13.5),
                                decoration: _inputDecoration(
                                  context,
                                  hint: 'e.g. 3',
                                  errorText: _touchedValidation
                                      ? _pageCountError
                                      : null,
                                ),
                                onChanged: (_) =>
                                    setState(() => _serverError = null),
                              ),
                            ],
                          ),
                          right: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              _fieldLabel(
                                context,
                                'Physical condition',
                                required: true,
                              ),
                              DropdownButtonFormField<String>(
                                key: const ValueKey(
                                  'register-physical-condition',
                                ),
                                initialValue: _physicalCondition,
                                isExpanded: true,
                                decoration: _inputDecoration(
                                  context,
                                  hint: 'Select condition',
                                ),
                                items: [
                                  for (final entry in _conditionLabels.entries)
                                    DropdownMenuItem<String>(
                                      value: entry.key,
                                      child: Text(
                                        entry.value,
                                        style: const TextStyle(fontSize: 13.5),
                                      ),
                                    ),
                                ],
                                onChanged: _submitting
                                    ? null
                                    : (value) => setState(() {
                                        _physicalCondition = value ?? 'intact';
                                        _serverError = null;
                                      }),
                              ),
                            ],
                          ),
                        ),
                        if (_needsConditionNotes) ...[
                          const SizedBox(height: 12),
                          _fieldLabel(
                            context,
                            'Condition details',
                            required: true,
                          ),
                          TextField(
                            key: const ValueKey('register-condition-notes'),
                            controller: _conditionNotesController,
                            enabled: !_submitting,
                            maxLength: 300,
                            style: const TextStyle(fontSize: 13.5),
                            decoration: _inputDecoration(
                              context,
                              hint:
                                  'Note torn pages, water damage, or missing sheets',
                              errorText: _touchedValidation
                                  ? _conditionNotesError
                                  : null,
                            ).copyWith(counterText: ''),
                            onChanged: (_) =>
                                setState(() => _serverError = null),
                          ),
                        ],
                        const SizedBox(height: 12),
                        _fieldLabel(
                          context,
                          'Supporting physical attachments',
                          optionalHint: 'Optional',
                        ),
                        TextField(
                          key: const ValueKey('register-attachments-summary'),
                          controller: _attachmentsSummaryController,
                          enabled: !_submitting,
                          maxLength: 300,
                          style: const TextStyle(fontSize: 13.5),
                          decoration: _inputDecoration(
                            context,
                            hint: 'e.g. 2 annexes, 1 original receipt',
                          ).copyWith(counterText: ''),
                        ),
                      ],
                      if (_format.includesDigital) ...[
                        const SizedBox(height: 18),
                        Divider(
                          height: 1,
                          color: DocuTrackerTokens.borderSubtleOf(context),
                        ),
                        const SizedBox(height: 16),
                        _sectionHeading(context, 'REFERENCE ATTACHMENT'),
                        _buildAttachmentPicker(context),
                      ],
                      const SizedBox(height: 18),
                      Divider(
                        height: 1,
                        color: DocuTrackerTokens.borderSubtleOf(context),
                      ),
                      const SizedBox(height: 14),
                      _sectionHeading(context, 'REGISTRATION ACKNOWLEDGMENT'),
                      Material(
                        color: DocuTrackerTokens.insetOf(context),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                          side: BorderSide(
                            color: _acknowledged
                                ? DocuTrackerTokens.brand.withValues(alpha: 0.4)
                                : DocuTrackerTokens.borderSubtleOf(context),
                          ),
                        ),
                        clipBehavior: Clip.antiAlias,
                        child: CheckboxListTile(
                          key: const ValueKey('register-acknowledgment'),
                          value: _acknowledged,
                          onChanged: _submitting
                              ? null
                              : (val) => setState(() {
                                  _acknowledged = val ?? false;
                                  _serverError = null;
                                }),
                          activeColor: DocuTrackerTokens.brand,
                          controlAffinity: ListTileControlAffinity.leading,
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 2,
                          ),
                          dense: true,
                          title: Text(
                            _format.includesPhysical
                                ? 'I confirm these details match the physical document. Registration assigns a tracking record and does not confirm a receiving handoff.'
                                : 'I confirm these details match the external file being registered.',
                            style: TextStyle(
                              fontSize: 12.5,
                              height: 1.35,
                              fontWeight: FontWeight.w600,
                              color: DocuTrackerTokens.textPrimaryOf(context),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
          ),
          Divider(height: 1, color: DocuTrackerTokens.borderSubtleOf(context)),
          SafeArea(
            top: false,
            child: Padding(
              padding: EdgeInsets.fromLTRB(pad, 12, pad, 12),
              child: Wrap(
                spacing: 10,
                runSpacing: 8,
                alignment: WrapAlignment.end,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  if (widget.onClose != null)
                    OutlinedButton(
                      onPressed: _submitting ? null : widget.onClose,
                      style: OutlinedButton.styleFrom(
                        minimumSize: Size(0, narrowViewport ? 44 : 40),
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                        side: BorderSide(
                          color: DocuTrackerTokens.borderSubtleOf(context),
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                      child: const Text('Cancel'),
                    ),
                  FilledButton(
                    key: const ValueKey('register-submit-button'),
                    onPressed:
                        _submitting ||
                            _scanning ||
                            (widget.onOpenExisting != null &&
                                _checkingDuplicate) ||
                            !_isFormValid
                        ? null
                        : _handleSubmit,
                    style: DocuTrackerTokens.brandFilledStyle(context).copyWith(
                      minimumSize: WidgetStatePropertyAll(
                        Size(0, narrowViewport ? 44 : 40),
                      ),
                      padding: const WidgetStatePropertyAll(
                        EdgeInsets.symmetric(horizontal: 16),
                      ),
                      shape: WidgetStatePropertyAll(
                        RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                      ),
                    ),
                    child: _submitting
                        ? const SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : const Text('Register document'),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _WorkflowCompatibilityNotice extends StatelessWidget {
  const _WorkflowCompatibilityNotice({required this.compatibility});

  final DocuTrackerWorkflowCompatibility compatibility;

  @override
  Widget build(BuildContext context) {
    final border = DocuTrackerTokens.borderSubtleOf(context);
    final secondary = DocuTrackerTokens.textSecondaryOf(context);

    if (!compatibility.compatible && compatibility.issues.isNotEmpty) {
      return Container(
        key: const ValueKey('register-workflow-incompatible'),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
        decoration: BoxDecoration(
          color: const Color(0xFFD97706).withValues(alpha: 0.10),
          borderRadius: BorderRadius.circular(9),
          border: Border.all(
            color: const Color(0xFFD97706).withValues(alpha: 0.35),
          ),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Padding(
              padding: EdgeInsets.only(top: 1),
              child: Icon(
                Icons.warning_amber_rounded,
                size: 16,
                color: Color(0xFFB45309),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                compatibility.issues.first.message,
                style: TextStyle(fontSize: 12, height: 1.35, color: secondary),
              ),
            ),
          ],
        ),
      );
    }

    final reqs = <String>[];
    if (compatibility.requiresPhysicalReceipt) {
      reqs.add('physical receipt');
    }
    if (compatibility.allowsPhysicalSignature) {
      reqs.add('physical signature');
    }
    if (reqs.isEmpty) return const SizedBox.shrink();

    final versionLabel = compatibility.workflowVersion != null
        ? 'Workflow v${compatibility.workflowVersion}'
        : 'Active workflow';
    return Container(
      key: const ValueKey('register-workflow-compatible'),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: DocuTrackerTokens.insetOf(context),
        borderRadius: BorderRadius.circular(9),
        border: Border.all(color: border),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            Icons.info_outline_rounded,
            size: 15,
            color: DocuTrackerTokens.toneOf(context, DocuTrackerTokens.brand),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              '$versionLabel · Uses ${reqs.join(' and ')}.',
              style: TextStyle(fontSize: 12, height: 1.35, color: secondary),
            ),
          ),
        ],
      ),
    );
  }
}
