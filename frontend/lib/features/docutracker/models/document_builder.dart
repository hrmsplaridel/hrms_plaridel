import 'dart:convert';
import 'dart:typed_data';

import 'package:hrms_plaridel/features/docutracker/models/docutracker_memo_template.dart';

Uint8List _decodeBase64Image(String encoded) {
  final normalized = encoded.replaceAll(RegExp(r'\s'), '');
  return Uint8List.fromList(base64Decode(normalized));
}

/// One A4 page stored as Quill Delta operations.
///
/// [delta] only ever holds Quill operations. Template metadata such as the
/// official Memo fields is kept in [memo] and serialized as a tagged
/// operation ahead of the delta.
class DocuTrackerDocumentPage {
  const DocuTrackerDocumentPage({required this.delta, this.memo});

  final List<Map<String, dynamic>> delta;
  final DocuTrackerMemoTemplate? memo;

  factory DocuTrackerDocumentPage.empty() => const DocuTrackerDocumentPage(
    delta: <Map<String, dynamic>>[
      <String, dynamic>{'insert': '\n'},
    ],
  );

  factory DocuTrackerDocumentPage.fromJson(dynamic json) {
    if (json is! List) return DocuTrackerDocumentPage.empty();
    DocuTrackerMemoTemplate? memo;
    final operations = <Map<String, dynamic>>[];
    for (final item in json.whereType<Map>()) {
      final operation = Map<String, dynamic>.from(item);
      if (DocuTrackerMemoTemplate.isTemplateOperation(operation)) {
        memo ??= DocuTrackerMemoTemplate.fromOperation(operation);
      } else {
        operations.add(operation);
      }
    }
    return DocuTrackerDocumentPage(
      delta: operations.isEmpty
          ? DocuTrackerDocumentPage.empty().delta
          : List<Map<String, dynamic>>.unmodifiable(operations),
      memo: memo,
    );
  }

  List<Map<String, dynamic>> toJson() => memo == null
      ? delta
      : <Map<String, dynamic>>[memo!.toOperation(), ...delta];
}

class DocuTrackerSignatureAsset {
  const DocuTrackerSignatureAsset({
    required this.id,
    required this.ownerUserId,
    required this.mimeType,
    required this.sourceType,
    required this.isSaved,
    required this.imageBytes,
    this.displayName,
    this.createdAt,
  });

  final String id;
  final String ownerUserId;
  final String mimeType;
  final String sourceType;
  final bool isSaved;
  final Uint8List imageBytes;
  final String? displayName;
  final DateTime? createdAt;

  factory DocuTrackerSignatureAsset.fromJson(Map<String, dynamic> json) {
    final encoded = json['image_base64']?.toString() ?? '';
    return DocuTrackerSignatureAsset(
      id: json['id']?.toString() ?? '',
      ownerUserId: json['owner_user_id']?.toString() ?? '',
      mimeType: json['mime_type']?.toString() ?? 'image/png',
      sourceType: json['source_type']?.toString() ?? 'uploaded',
      isSaved: json['is_saved'] == true,
      imageBytes: encoded.isEmpty ? Uint8List(0) : _decodeBase64Image(encoded),
      displayName: json['display_name']?.toString(),
      createdAt: DateTime.tryParse(json['created_at']?.toString() ?? ''),
    );
  }
}

/// A fixed signature slot belonging to a record created by another HRMS
/// module. The source data remains authoritative in that module; DocuTracker
/// only owns the e-signature and its audit metadata.
class DocuTrackerSourceSignature {
  const DocuTrackerSourceSignature({
    required this.slotKey,
    required this.label,
    required this.assignedSignerId,
    required this.canSign,
    this.id,
    this.assignedSignerName,
    this.canAssign,
    this.assignmentSource = 'manual',
    this.signatureAssetId,
    this.signatureImageBytes,
    this.mimeType,
    this.signedBy,
    this.signerName,
    this.signedAt,
    this.waitingOnLabel,
    this.integrityStatus,
  });

  final String? id;
  final String slotKey;
  final String label;
  final String assignedSignerId;
  final String? assignedSignerName;
  final bool? canAssign;
  final String assignmentSource;
  final bool canSign;

  /// Earlier slot that must be signed first (server-enforced signing order).
  final String? waitingOnLabel;
  final String? integrityStatus;

  bool get isWaitingOnEarlierSlot =>
      !isSigned && (waitingOnLabel?.trim().isNotEmpty ?? false);
  final String? signatureAssetId;
  final Uint8List? signatureImageBytes;
  final String? mimeType;
  final String? signedBy;
  final String? signerName;
  final DateTime? signedAt;

  bool get isSigned =>
      signatureAssetId != null &&
      signatureImageBytes != null &&
      signatureImageBytes!.isNotEmpty &&
      signedAt != null;

  factory DocuTrackerSourceSignature.fromJson(Map<String, dynamic> json) {
    final encoded = json['signature_image_base64']?.toString();
    return DocuTrackerSourceSignature(
      id: json['id']?.toString(),
      slotKey: json['slot_key']?.toString() ?? '',
      label: json['label']?.toString() ?? 'Signature',
      assignedSignerId: json['assigned_signer_id']?.toString() ?? '',
      assignedSignerName: json['assigned_signer_name']?.toString(),
      canAssign: json.containsKey('can_assign')
          ? json['can_assign'] == true
          : null,
      assignmentSource: json['assignment_source']?.toString() ?? 'manual',
      canSign: json['can_sign'] == true,
      signatureAssetId: json['signature_asset_id']?.toString(),
      signatureImageBytes: encoded == null || encoded.isEmpty
          ? null
          : _decodeBase64Image(encoded),
      mimeType: json['mime_type']?.toString(),
      signedBy: json['signed_by']?.toString(),
      signerName: json['signer_name_snapshot']?.toString(),
      signedAt: DateTime.tryParse(json['signed_at']?.toString() ?? ''),
      waitingOnLabel: json['waiting_on_label']?.toString(),
      integrityStatus: json['integrity_status']?.toString(),
    );
  }
}

class DocuTrackerSourceSignatureBundle {
  const DocuTrackerSourceSignatureBundle({
    required this.sourceModule,
    required this.sourceTable,
    required this.sourceRecordId,
    required this.sourceStatus,
    required this.signatures,
    this.canAssign = false,
    this.workflowSnapshot,
  });

  final String sourceModule;
  final String sourceTable;
  final String sourceRecordId;
  final String sourceStatus;
  final List<DocuTrackerSourceSignature> signatures;
  final bool canAssign;
  final Map<String, dynamic>? workflowSnapshot;

  DocuTrackerSourceSignature? signatureFor(String slotKey) {
    for (final signature in signatures) {
      if (signature.slotKey == slotKey) return signature;
    }
    return null;
  }

  factory DocuTrackerSourceSignatureBundle.fromJson(Map<String, dynamic> json) {
    final rawSignatures = json['signatures'];
    return DocuTrackerSourceSignatureBundle(
      sourceModule: json['source_module']?.toString() ?? '',
      sourceTable: json['source_table']?.toString() ?? '',
      sourceRecordId: json['source_record_id']?.toString() ?? '',
      sourceStatus: json['source_status']?.toString() ?? '',
      canAssign: json['can_assign'] == true,
      workflowSnapshot: json['workflow_snapshot'] is Map
          ? Map<String, dynamic>.from(json['workflow_snapshot'])
          : null,
      signatures: rawSignatures is List
          ? rawSignatures
                .whereType<Map>()
                .map(
                  (item) => DocuTrackerSourceSignature.fromJson(
                    Map<String, dynamic>.from(item),
                  ),
                )
                .toList(growable: false)
          : const <DocuTrackerSourceSignature>[],
    );
  }
}

/// Signature progress of an RSP/L&D form as seen by the current viewer.
/// [waitingOnOthers] includes partially signed forms.
enum DocuTrackerSourceSignatureState {
  needsSetup,
  needsYourSignature,
  waitingOnOthers,
  fullySigned,
}

class DocuTrackerRspSignatureRequest {
  const DocuTrackerRspSignatureRequest({
    required this.sourceModule,
    required this.sourceTable,
    required this.sourceRecordId,
    required this.formName,
    required this.title,
    required this.sourceRecord,
    required this.signatureBundle,
    this.requiresSetup = false,
  });

  final String sourceModule;
  final String sourceTable;
  final String sourceRecordId;
  final String formName;
  final String title;
  final Map<String, dynamic> sourceRecord;
  final DocuTrackerSourceSignatureBundle signatureBundle;
  final bool requiresSetup;

  factory DocuTrackerRspSignatureRequest.fromJson(Map<String, dynamic> json) {
    final record = json['source_record'];
    final bundle = json['signature_bundle'];
    return DocuTrackerRspSignatureRequest(
      sourceModule: json['source_module']?.toString() ?? 'rsp',
      sourceTable: json['source_table']?.toString() ?? '',
      sourceRecordId: json['source_record_id']?.toString() ?? '',
      formName: json['form_name']?.toString() ?? 'RSP Form',
      title: json['title']?.toString() ?? 'Signature request',
      sourceRecord: record is Map
          ? Map<String, dynamic>.from(record)
          : const <String, dynamic>{},
      signatureBundle: DocuTrackerSourceSignatureBundle.fromJson(
        bundle is Map ? Map<String, dynamic>.from(bundle) : json,
      ),
      requiresSetup: json['requires_setup'] == true,
    );
  }

  bool get hasUnsignedAssignedSlot => signatureBundle.signatures.any(
    (signature) =>
        signature.canSign &&
        !signature.isSigned &&
        !signature.isWaitingOnEarlierSlot,
  );

  /// Earlier slot the viewer is waiting on before they can sign, if any.
  String? get viewerWaitingOnLabel {
    if (hasUnsignedAssignedSlot) return null;
    for (final signature in signatureBundle.signatures) {
      if (signature.canSign && signature.isWaitingOnEarlierSlot) {
        return signature.waitingOnLabel!.trim();
      }
    }
    return null;
  }

  /// True when any assigned slot is still unsigned (for admin monitoring).
  bool get hasPendingAssignedSignature => signatureBundle.signatures.any(
    (signature) =>
        signature.assignedSignerId.trim().isNotEmpty && !signature.isSigned,
  );

  /// Every signature slot has an assigned signer who has signed.
  bool get isFullySigned =>
      signatureBundle.signatures.isNotEmpty &&
      signatureBundle.signatures.every(
        (signature) =>
            signature.assignedSignerId.trim().isNotEmpty && signature.isSigned,
      );

  /// Number of signature slots already signed.
  int get signedCount => signatureBundle.signatures
      .where((signature) => signature.isSigned)
      .length;

  /// Names of assigned signers who still have to sign.
  List<String> get pendingSignerNames => signatureBundle.signatures
      .where(
        (signature) =>
            signature.assignedSignerId.trim().isNotEmpty && !signature.isSigned,
      )
      .map(
        (signature) => signature.assignedSignerName?.trim().isNotEmpty == true
            ? signature.assignedSignerName!.trim()
            : signature.label,
      )
      .toSet()
      .toList(growable: false);

  /// Current user is assigned to at least one slot (pending or already signed).
  bool get isAssignedToViewer =>
      signatureBundle.signatures.any((signature) => signature.canSign);

  /// Viewer already signed every slot they can sign.
  bool get viewerHasCompletedAssignedSlots {
    final mine = signatureBundle.signatures
        .where((signature) => signature.canSign)
        .toList(growable: false);
    if (mine.isEmpty) return false;
    return mine.every((signature) => signature.isSigned);
  }

  /// Where the form belongs for the viewer, from its signature progress.
  DocuTrackerSourceSignatureState get signatureState {
    if (requiresSetup) return DocuTrackerSourceSignatureState.needsSetup;
    if (hasUnsignedAssignedSlot) {
      return DocuTrackerSourceSignatureState.needsYourSignature;
    }
    if (isFullySigned) return DocuTrackerSourceSignatureState.fullySigned;
    return DocuTrackerSourceSignatureState.waitingOnOthers;
  }

  /// Still needs attention (unsigned / setup). Used for sidebar badges.
  bool get hasActionableRequiredAction =>
      hasUnsignedAssignedSlot || requiresSetup || hasPendingAssignedSignature;

  /// Include in Required actions list (keeps signed forms visible for reopen).
  bool get shouldShowInRequiredActions =>
      hasActionableRequiredAction || isAssignedToViewer;
}

class DocuTrackerSignatureField {
  const DocuTrackerSignatureField({
    required this.id,
    required this.pageNumber,
    required this.x,
    required this.y,
    required this.width,
    required this.height,
    required this.assignedSignerId,
    required this.label,
    this.canSign = false,
    this.canSignAsOic = false,
    this.assignedSignerName,
    this.assignedSignerPosition,
    this.assignedSignerRole,
    this.signatureAssetId,
    this.signatureImageBytes,
    this.signedBy,
    this.signerName,
    this.signerPositionSnapshot,
    this.signerRoleSnapshot,
    this.signedAt,
    this.lockedAt,
    this.integrityStatus,
    this.oicDesignationId,
    this.onBehalfOfUserId,
    this.actingCapacityLabel,
    this.oicMemoNumberSnapshot,
  });

  final String id;
  final int pageNumber;
  final double x;
  final double y;
  final double width;
  final double height;
  final String assignedSignerId;
  final String label;
  final bool canSign;
  final bool canSignAsOic;
  final String? assignedSignerName;

  /// Server-resolved from the signer's current assignment; read-only.
  final String? assignedSignerPosition;
  final String? assignedSignerRole;
  final String? signatureAssetId;
  final Uint8List? signatureImageBytes;
  final String? signedBy;
  final String? signerName;

  /// Printed position and role frozen when the field was signed. Null for
  /// unsigned fields and for fields signed before snapshots were recorded.
  final String? signerPositionSnapshot;
  final String? signerRoleSnapshot;
  final DateTime? signedAt;
  final DateTime? lockedAt;
  final String? integrityStatus;
  final String? oicDesignationId;
  final String? onBehalfOfUserId;
  final String? actingCapacityLabel;
  final String? oicMemoNumberSnapshot;

  bool get isSigned => signedAt != null && lockedAt != null;

  factory DocuTrackerSignatureField.fromJson(Map<String, dynamic> json) {
    final encoded = json['signature_image_base64']?.toString();
    return DocuTrackerSignatureField(
      id: json['id']?.toString() ?? '',
      pageNumber: (json['page_number'] as num?)?.toInt() ?? 1,
      x: (json['position_x'] as num?)?.toDouble() ?? 0.1,
      y: (json['position_y'] as num?)?.toDouble() ?? 0.7,
      width: (json['width'] as num?)?.toDouble() ?? 0.25,
      height: (json['height'] as num?)?.toDouble() ?? 0.1,
      assignedSignerId: json['assigned_signer_id']?.toString() ?? '',
      assignedSignerName: json['assigned_signer_name']?.toString(),
      assignedSignerPosition: json['assigned_signer_position']?.toString(),
      assignedSignerRole: json['assigned_signer_role']?.toString(),
      label: json['label']?.toString() ?? 'Sign Here',
      canSign: json['can_sign'] == true,
      canSignAsOic: json['can_sign_as_oic'] == true,
      signatureAssetId: json['signature_asset_id']?.toString(),
      signatureImageBytes: encoded == null || encoded.isEmpty
          ? null
          : _decodeBase64Image(encoded),
      signedBy: json['signed_by']?.toString(),
      signerName: json['signer_name_snapshot']?.toString(),
      signerPositionSnapshot: json['signer_position_snapshot']?.toString(),
      signerRoleSnapshot: json['signer_role_snapshot']?.toString(),
      signedAt: DateTime.tryParse(json['signed_at']?.toString() ?? ''),
      lockedAt: DateTime.tryParse(json['locked_at']?.toString() ?? ''),
      integrityStatus: json['integrity_status']?.toString(),
      oicDesignationId: json['oic_designation_id']?.toString(),
      onBehalfOfUserId: json['on_behalf_of_user_id']?.toString(),
      actingCapacityLabel: json['acting_capacity_label']?.toString(),
      oicMemoNumberSnapshot: json['oic_memo_number_snapshot']?.toString(),
    );
  }

  Map<String, dynamic> toLayoutJson() => <String, dynamic>{
    if (id.isNotEmpty) 'id': id,
    'page_number': pageNumber,
    'position_x': x,
    'position_y': y,
    'width': width,
    'height': height,
    'assigned_signer_id': assignedSignerId,
    'label': label,
  };

  DocuTrackerSignatureField copyWith({
    int? pageNumber,
    double? x,
    double? y,
    double? width,
    double? height,
    String? assignedSignerId,
    String? assignedSignerName,
    String? label,
  }) => DocuTrackerSignatureField(
    id: id,
    pageNumber: pageNumber ?? this.pageNumber,
    x: x ?? this.x,
    y: y ?? this.y,
    width: width ?? this.width,
    height: height ?? this.height,
    assignedSignerId: assignedSignerId ?? this.assignedSignerId,
    assignedSignerName: assignedSignerName ?? this.assignedSignerName,
    assignedSignerPosition: assignedSignerId == null
        ? assignedSignerPosition
        : null,
    assignedSignerRole: assignedSignerId == null ? assignedSignerRole : null,
    label: label ?? this.label,
    canSign: canSign,
    canSignAsOic: canSignAsOic,
    signatureAssetId: signatureAssetId,
    signatureImageBytes: signatureImageBytes,
    signedBy: signedBy,
    signerName: signerName,
    signerPositionSnapshot: signerPositionSnapshot,
    signerRoleSnapshot: signerRoleSnapshot,
    signedAt: signedAt,
    lockedAt: lockedAt,
    integrityStatus: integrityStatus,
    oicDesignationId: oicDesignationId,
    onBehalfOfUserId: onBehalfOfUserId,
    actingCapacityLabel: actingCapacityLabel,
    oicMemoNumberSnapshot: oicMemoNumberSnapshot,
  );
}

/// One official memorandum signer returned by the builder.
class DocuTrackerMemoDepartmentHead {
  const DocuTrackerMemoDepartmentHead({
    required this.id,
    required this.fullName,
    this.position,
    this.roleId,
  });

  final String id;
  final String fullName;
  final String? position;
  final String? roleId;

  static DocuTrackerMemoDepartmentHead? fromJson(dynamic json) {
    if (json is! Map) return null;
    final id = json['id']?.toString().trim() ?? '';
    final name = json['full_name']?.toString().trim() ?? '';
    if (id.isEmpty || name.isEmpty) return null;
    final position = json['position']?.toString().trim();
    final role = json['role']?.toString().trim();
    return DocuTrackerMemoDepartmentHead(
      id: id,
      fullName: name,
      position: position == null || position.isEmpty ? null : position,
      roleId: role == null || role.isEmpty ? null : role,
    );
  }
}

class DocuTrackerMemoSignatoryConfiguration {
  const DocuTrackerMemoSignatoryConfiguration({
    required this.mode,
    required this.ready,
    required this.missing,
    this.conflict,
  });

  final String mode;
  final bool ready;
  final List<String> missing;
  final String? conflict;

  bool get usesAutomaticResolution =>
      mode == 'automatic' || (mode == 'configured' && !ready);

  bool get usesWorkflowAssignees => mode == 'workflow';

  String get statusMessage {
    if (usesWorkflowAssignees) {
      return 'Prepared by is the document creator. Noted by and Approved by '
          'follow this memorandum\'s workflow assignees, like DTR Leave and Locator.';
    }
    if (conflict != null && conflict!.trim().isNotEmpty) {
      return 'Noted by and Approved by are the same account. New memorandums '
          'keep automatic signatories until those assignments are different people.';
    }
    if (missing.isNotEmpty) {
      return 'New memorandums keep automatic signatories until every '
          'Memorandum assignment is configured. Missing: ${missing.join(', ')}.';
    }
    return 'New memorandums use the configured Prepared by, Noted by, and '
        'Approved by officials. Existing documents stay unchanged.';
  }

  static DocuTrackerMemoSignatoryConfiguration? fromJson(dynamic json) {
    if (json is! Map) return null;
    final missing = json['missing'] is List
        ? (json['missing'] as List)
              .map((item) => item.toString().trim())
              .where((item) => item.isNotEmpty)
              .toList(growable: false)
        : const <String>[];
    final conflict = json['conflict']?.toString().trim();
    return DocuTrackerMemoSignatoryConfiguration(
      mode: json['mode']?.toString() ?? 'automatic',
      ready: json['ready'] == true,
      missing: missing,
      conflict: conflict == null || conflict.isEmpty ? null : conflict,
    );
  }
}

/// Prepared by is the HR head, Noted by is the Mayor's Office, and Approved
/// by is the Municipal Mayor. [configuration] says whether those three
/// official assignments are complete or the automatic resolution is still used.
class DocuTrackerMemoSignatories {
  const DocuTrackerMemoSignatories({
    this.preparedBy,
    this.notedBy,
    this.approvedBy,
    this.configuration,
  });

  final DocuTrackerMemoDepartmentHead? preparedBy;
  final DocuTrackerMemoDepartmentHead? notedBy;
  final DocuTrackerMemoDepartmentHead? approvedBy;
  final DocuTrackerMemoSignatoryConfiguration? configuration;

  static DocuTrackerMemoSignatories? fromJson(dynamic json) {
    if (json is! Map) return null;
    final preparedBy = DocuTrackerMemoDepartmentHead.fromJson(
      json['prepared_by'],
    );
    final notedBy = DocuTrackerMemoDepartmentHead.fromJson(json['noted_by']);
    final approvedBy = DocuTrackerMemoDepartmentHead.fromJson(
      json['approved_by'],
    );
    final configuration = DocuTrackerMemoSignatoryConfiguration.fromJson(
      json['configuration'],
    );
    if (preparedBy == null &&
        notedBy == null &&
        approvedBy == null &&
        configuration == null) {
      return null;
    }
    return DocuTrackerMemoSignatories(
      preparedBy: preparedBy,
      notedBy: notedBy,
      approvedBy: approvedBy,
      configuration: configuration,
    );
  }
}

class DocuTrackerSupplementalSignOff {
  const DocuTrackerSupplementalSignOff({
    required this.originalFieldId,
    required this.responsibility,
  });

  final String originalFieldId;
  final String responsibility;
}

class DocuTrackerSupplementalSignature {
  DocuTrackerSupplementalSignature.fromJson(Map<String, dynamic> json)
    : responsibility = json['responsibility']?.toString() ?? '',
      step = json['step_label']?.toString() ?? '',
      signer = json['signer_name']?.toString() ?? '',
      position = json['signer_position']?.toString(),
      signedAt = DateTime.tryParse(json['signed_at']?.toString() ?? ''),
      action = switch (json['action']) {
        'supplemental_sign_and_approve' => 'Sign and approve',
        'supplemental_sign_and_forward' => 'Sign and forward',
        _ => 'Standalone sign-off',
      },
      actingCapacity = json['acting_capacity']?.toString(),
      memoReference = json['memo_reference']?.toString(),
      image = _decodeBase64Image(
        json['signature_image_base64']?.toString() ?? '',
      ),
      verified = json['integrity_status'] == 'verified';

  final String responsibility;
  final String step;
  final String signer;
  final String? position;
  final DateTime? signedAt;
  final String action;
  final String? actingCapacity;
  final String? memoReference;
  final Uint8List? image;
  final bool verified;
}

class DocuTrackerDocumentBuilderData {
  const DocuTrackerDocumentBuilderData({
    required this.documentId,
    required this.currentUserId,
    required this.pages,
    required this.signatureFields,
    required this.revision,
    required this.canEditLayout,
    this.viewerCanExport = true,
    required this.canSign,
    this.canAddOwnSignature = false,
    this.canAddOwnSignatureAsOic = false,
    this.formatVersion = 1,
    this.memoSignatories,
    this.supplementalSignOff,
    this.supplementalSignatures = const [],
  });

  final String documentId;
  final String currentUserId;
  final List<DocuTrackerDocumentPage> pages;
  final List<DocuTrackerSignatureField> signatureFields;
  final int revision;
  final bool canEditLayout;
  final bool viewerCanExport;
  final bool canSign;

  /// Backend-granted: the active-step reviewer may place and sign a field for
  /// themselves even though the document layout is locked.
  final bool canAddOwnSignature;
  final bool canAddOwnSignatureAsOic;
  final int formatVersion;

  /// Official memorandum lines. Null for other document types.
  final DocuTrackerMemoSignatories? memoSignatories;
  final DocuTrackerSupplementalSignOff? supplementalSignOff;
  final List<DocuTrackerSupplementalSignature> supplementalSignatures;

  factory DocuTrackerDocumentBuilderData.fromJson(Map<String, dynamic> json) {
    final rawPages = json['pages'];
    final rawFields = json['signature_fields'];
    final signOff = json['supplemental_sign_off'];
    final evidence = json['supplemental_signatures'];
    final pages = rawPages is List
        ? rawPages.map(DocuTrackerDocumentPage.fromJson).toList(growable: false)
        : <DocuTrackerDocumentPage>[];
    return DocuTrackerDocumentBuilderData(
      documentId: json['document_id']?.toString() ?? '',
      currentUserId: json['current_user_id']?.toString() ?? '',
      pages: pages.isEmpty
          ? <DocuTrackerDocumentPage>[DocuTrackerDocumentPage.empty()]
          : pages,
      signatureFields: rawFields is List
          ? rawFields
                .whereType<Map>()
                .map(
                  (item) => DocuTrackerSignatureField.fromJson(
                    Map<String, dynamic>.from(item),
                  ),
                )
                .toList(growable: false)
          : const <DocuTrackerSignatureField>[],
      revision: (json['revision'] as num?)?.toInt() ?? 0,
      canEditLayout: json['can_edit_layout'] == true,
      viewerCanExport: json['viewer_can_export'] != false,
      canSign: json['can_sign'] == true,
      canAddOwnSignature: json['can_add_own_signature'] == true,
      canAddOwnSignatureAsOic: json['can_add_own_signature_as_oic'] == true,
      formatVersion: (json['format_version'] as num?)?.toInt() ?? 1,
      memoSignatories: DocuTrackerMemoSignatories.fromJson(
        json['memo_signatories'],
      ),
      supplementalSignOff:
          signOff is Map && signOff['original_field_id'] is String
          ? DocuTrackerSupplementalSignOff(
              originalFieldId: signOff['original_field_id'] as String,
              responsibility: signOff['responsibility']?.toString() ?? '',
            )
          : null,
      supplementalSignatures: evidence is List
          ? evidence
                .whereType<Map>()
                .map(
                  (row) => DocuTrackerSupplementalSignature.fromJson(
                    Map<String, dynamic>.from(row),
                  ),
                )
                .toList(growable: false)
          : const [],
    );
  }
}
