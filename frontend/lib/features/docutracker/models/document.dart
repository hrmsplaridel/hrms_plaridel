import 'document_status.dart';
import 'document_classification.dart';

/// A tracked document in the DocuTracker system.
/// Step 5: sent_time, deadline_time, reviewed_time, status.
class DocuTrackerDocument {
  const DocuTrackerDocument({
    this.id,
    this.documentNumber,
    required this.documentType,
    required this.title,
    this.classification = DocumentClassification.internal,
    this.viewerCanExport,
    this.viewerCanView,
    this.viewerCanEditClassification = false,
    this.contentRedacted = false,
    this.canRecover = false,
    this.description,
    this.filePath,
    this.fileName,
    this.createdBy,
    this.originatingDepartmentId,
    this.originatingDepartmentName,
    this.registrationMode = 'native',
    this.officialDocumentNumber,
    this.documentFormat = 'digital_only',
    this.originalDocumentDate,
    this.physicalPageCount,
    this.physicalCondition,
    this.physicalConditionNotes,
    this.supportingAttachmentsSummary,
    this.registrationAcknowledgedAt,
    this.registrationAcknowledgedBy,
    this.createdAt,
    this.updatedAt,
    this.currentStep,
    this.status = DocumentStatus.pending,
    this.sentTime,
    this.deadlineTime,
    this.reviewedTime,
    this.creatorName,
    this.assigneeName,
    this.currentHolderId,
    this.workflowVersion,
    this.printFormSelection,
    this.escalationLevel = 0,
    this.needsAdminIntervention = false,
    this.sourceModule,
    this.sourceTable,
    this.sourceRecordId,
    this.sourceTitle,
    this.sourceStatus,
    this.sourceAction,
    this.sourceActionLabel,
    this.sourceOnly = false,
    this.signatureSignerIds = const <String>[],
    this.viewerIsRoutingAssignee = false,
    this.viewerParticipatedInSource = false,
    this.releaseRequired = false,
    this.releasedAt,
    this.releasedToDepartmentId,
    this.releasedToDepartmentName,
    this.releasedById,
    this.releasedByName,
    this.releaseRemarks,
    this.viewerReleaseAccess = false,
    this.viewerCanRelease = false,
    this.typeRequiresRelease,
  });

  final String? id;
  final DocumentClassification? classification;
  final bool? viewerCanExport;
  final bool? viewerCanView;
  final bool viewerCanEditClassification;
  final bool contentRedacted;
  final bool canRecover;

  /// Step 9: Unique document number (e.g. DOC-2025-0001)
  final String? documentNumber;
  final String documentType;
  final String title;
  final String? description;
  final String? printFormSelection;
  final String? filePath;
  final String? fileName;
  final String? createdBy;

  /// Department of the creator at document create time (routing / queues).
  final String? originatingDepartmentId;
  final String? originatingDepartmentName;

  /// 'native' for builder-created documents, 'external' for registered existing documents.
  final String registrationMode;

  /// External reference number printed on an existing document (e.g. MEMO-2026-015).
  final String? officialDocumentNumber;

  /// 'physical_only', 'digital_only', or 'physical_and_digital'.
  final String documentFormat;

  /// Date printed on an existing external document (YYYY-MM-DD).
  final String? originalDocumentDate;
  final int? physicalPageCount;
  final String? physicalCondition;
  final String? physicalConditionNotes;
  final String? supportingAttachmentsSummary;
  final DateTime? registrationAcknowledgedAt;
  final String? registrationAcknowledgedBy;

  bool get isExternalRegistration =>
      registrationMode.trim().toLowerCase() == 'external';

  final DateTime? createdAt;
  final DateTime? updatedAt;

  /// Current workflow step (1-based).
  final int? currentStep;

  /// Step 5: status
  final DocumentStatus status;

  /// Step 5: when document was sent to current reviewer
  final DateTime? sentTime;

  /// Step 5: when review must be completed
  final DateTime? deadlineTime;

  /// Step 5: when current reviewer completed action
  final DateTime? reviewedTime;

  /// Joined from profiles when listing
  final String? creatorName;

  /// Current assignee name (joined)
  final String? assigneeName;

  /// Step 9: Current holder user ID
  final String? currentHolderId;

  /// Workflow config version used for routing this document.
  final int? workflowVersion;

  /// Step 6: Current escalation level (0 = none)
  final int escalationLevel;

  /// Step 6: Flag for admin when max escalation reached
  final bool needsAdminIntervention;

  /// Source-module metadata for records surfaced from L&D/RSP/DTR before they
  /// become persisted DocuTracker documents.
  final String? sourceModule;
  final String? sourceTable;
  final String? sourceRecordId;
  final String? sourceTitle;
  final String? sourceStatus;
  final String? sourceAction;
  final String? sourceActionLabel;
  final bool sourceOnly;

  /// Existing users assigned to e-signature placeholders on this document.
  final List<String> signatureSignerIds;

  /// Whether the signed-in viewer is assigned to this document's routing.
  /// This is computed by the backend without exposing other assignees' IDs.
  final bool viewerIsRoutingAssignee;

  /// Source-backed leave (and similar): viewer already reviewed/signed or is
  /// the assigned department reviewer — kept for Required actions after acting.
  final bool viewerParticipatedInSource;

  /// Set at final approval when the document type requires a release.
  final bool releaseRequired;
  final DateTime? releasedAt;
  final String? releasedToDepartmentId;
  final String? releasedToDepartmentName;
  final String? releasedById;
  final String? releasedByName;
  final String? releaseRemarks;

  /// The viewer sees this document because of the release stage (authorized
  /// releaser or receiving-department member). Decided by the backend.
  final bool viewerReleaseAccess;

  /// The backend allows the viewer to release this document now.
  final bool viewerCanRelease;

  /// Document-type release policy. Null when this payload did not include it.
  /// This is separate from [releaseRequired], which is snapshotted at approval.
  final bool? typeRequiresRelease;

  bool get isAwaitingRelease =>
      releaseRequired &&
      status == DocumentStatus.approved &&
      releasedAt == null;

  bool get isReleased => releaseRequired && releasedAt != null;

  static const String tableName = 'docutracker_documents';

  static String _displayTitleFromJson(Map<String, dynamic> json) {
    String t(String? x) => (x ?? '').trim();
    final fromTitle = t(json['title'] as String?);
    if (fromTitle.isNotEmpty) return fromTitle;
    final fromSource = t(json['source_title'] as String?);
    if (fromSource.isNotEmpty) return fromSource;
    final fromFile = t(json['file_name'] as String?);
    if (fromFile.isNotEmpty) return fromFile;
    final num = t(json['document_number'] as String?);
    if (num.isNotEmpty) return num;
    final desc = t(json['description'] as String?);
    if (desc.isNotEmpty) {
      final line = desc.split('\n').first.trim();
      if (line.isNotEmpty) {
        return line.length > 200 ? '${line.substring(0, 200)}…' : line;
      }
    }
    return 'Untitled document';
  }

  factory DocuTrackerDocument.fromJson(Map<String, dynamic> json) {
    return DocuTrackerDocument(
      id: json['id']?.toString(),
      documentNumber: json['document_number']?.toString(),
      documentType: json['document_type'] as String? ?? 'memo',
      title: _displayTitleFromJson(json),
      classification: DocumentClassification.fromJson(
        json['confidentiality_level'],
      ),
      viewerCanExport: json['viewer_can_export'] as bool?,
      viewerCanView: json['viewer_can_view'] as bool?,
      viewerCanEditClassification:
          json['viewer_can_edit_classification'] == true,
      contentRedacted: json['content_redacted'] == true,
      canRecover: json['can_recover'] == true,
      description: json['description']?.toString(),
      filePath: json['file_path']?.toString(),
      fileName: json['file_name']?.toString(),
      createdBy: json['created_by']?.toString(),
      originatingDepartmentId: json['originating_department_id']?.toString(),
      originatingDepartmentName: json['originating_department_name']
          ?.toString(),
      registrationMode: json['registration_mode']?.toString() ?? 'native',
      officialDocumentNumber: json['official_document_number']?.toString(),
      documentFormat: json['document_format']?.toString() ?? 'digital_only',
      originalDocumentDate: json['original_document_date']
          ?.toString()
          .split('T')
          .first,
      physicalPageCount: (json['physical_page_count'] as num?)?.toInt(),
      physicalCondition: json['physical_condition']?.toString(),
      physicalConditionNotes: json['physical_condition_notes']?.toString(),
      supportingAttachmentsSummary: json['supporting_attachments_summary']
          ?.toString(),
      registrationAcknowledgedAt: json['registration_acknowledged_at'] != null
          ? DateTime.tryParse(json['registration_acknowledged_at'].toString())
          : null,
      registrationAcknowledgedBy: json['registration_acknowledged_by']
          ?.toString(),
      createdAt: json['created_at'] != null
          ? DateTime.tryParse(json['created_at'] as String)
          : null,
      updatedAt: json['updated_at'] != null
          ? DateTime.tryParse(json['updated_at'] as String)
          : null,
      currentStep: (json['current_step'] as num?)?.toInt(),
      status: documentStatusFromString(json['status']?.toString()),
      sentTime: json['sent_time'] != null
          ? DateTime.tryParse(json['sent_time'] as String)
          : null,
      deadlineTime: json['deadline_time'] != null
          ? DateTime.tryParse(json['deadline_time'] as String)
          : null,
      reviewedTime: json['reviewed_time'] != null
          ? DateTime.tryParse(json['reviewed_time'] as String)
          : null,
      creatorName: json['creator_name']?.toString(),
      assigneeName: json['assignee_name']?.toString(),
      currentHolderId: json['current_holder_id']?.toString(),
      workflowVersion: (json['workflow_version'] as num?)?.toInt(),
      printFormSelection: json['print_form_selection'] as String?,
      escalationLevel: (json['escalation_level'] as num?)?.toInt() ?? 0,
      needsAdminIntervention: json['needs_admin_intervention'] == true,
      sourceModule: json['source_module']?.toString(),
      sourceTable: json['source_table']?.toString(),
      sourceRecordId: json['source_record_id']?.toString(),
      sourceTitle: json['source_title']?.toString(),
      sourceStatus: json['source_status']?.toString(),
      sourceAction: json['source_action']?.toString(),
      sourceActionLabel: json['source_action_label']?.toString(),
      sourceOnly:
          json['source_only'] == true ||
          (json['id']?.toString().startsWith('source:') == true),
      signatureSignerIds:
          (json['signature_signer_ids'] as List<dynamic>?)
              ?.map((value) => value.toString())
              .toList(growable: false) ??
          const <String>[],
      viewerIsRoutingAssignee: json['viewer_is_routing_assignee'] == true,
      viewerParticipatedInSource: json['viewer_participated_in_source'] == true,
      releaseRequired: json['release_required'] == true,
      releasedAt: json['released_at'] != null
          ? DateTime.tryParse(json['released_at'].toString())
          : null,
      releasedToDepartmentId: json['released_to_department_id']?.toString(),
      releasedToDepartmentName: json['released_to_department_name']?.toString(),
      releasedById: json['released_by']?.toString(),
      releasedByName: json['released_by_name']?.toString(),
      releaseRemarks: json['release_remarks']?.toString(),
      viewerReleaseAccess: json['viewer_release_access'] == true,
      viewerCanRelease: json['viewer_can_release'] == true,
      typeRequiresRelease: json.containsKey('type_requires_release')
          ? json['type_requires_release'] == true
          : null,
    );
  }

  Map<String, dynamic> toJson() => {
    if (id != null) 'id': id,
    if (documentNumber != null) 'document_number': documentNumber,
    'document_type': documentType,
    'title': title,
    if (description != null) 'description': description,
    if (filePath != null) 'file_path': filePath,
    if (fileName != null) 'file_name': fileName,
    if (createdBy != null) 'created_by': createdBy,
    if (originatingDepartmentId != null)
      'originating_department_id': originatingDepartmentId,
    if (originatingDepartmentName != null)
      'originating_department_name': originatingDepartmentName,
    'registration_mode': registrationMode,
    if (officialDocumentNumber != null)
      'official_document_number': officialDocumentNumber,
    'document_format': documentFormat,
    if (classification case final value?) 'confidentiality_level': value.name,
    if (originalDocumentDate != null)
      'original_document_date': originalDocumentDate,
    if (physicalPageCount != null) 'physical_page_count': physicalPageCount,
    if (physicalCondition != null) 'physical_condition': physicalCondition,
    if (physicalConditionNotes != null)
      'physical_condition_notes': physicalConditionNotes,
    if (supportingAttachmentsSummary != null)
      'supporting_attachments_summary': supportingAttachmentsSummary,
    if (registrationAcknowledgedAt != null)
      'registration_acknowledged_at': registrationAcknowledgedAt!
          .toIso8601String(),
    if (registrationAcknowledgedBy != null)
      'registration_acknowledged_by': registrationAcknowledgedBy,
    if (currentStep != null) 'current_step': currentStep,
    'status': status.value,
    if (sentTime != null) 'sent_time': sentTime!.toIso8601String(),
    if (deadlineTime != null) 'deadline_time': deadlineTime!.toIso8601String(),
    if (reviewedTime != null) 'reviewed_time': reviewedTime!.toIso8601String(),
    if (currentHolderId != null) 'current_holder_id': currentHolderId,
    if (workflowVersion != null) 'workflow_version': workflowVersion,
    if (printFormSelection != null) 'print_form_selection': printFormSelection,
    'escalation_level': escalationLevel,
    'needs_admin_intervention': needsAdminIntervention,
    if (sourceModule != null) 'source_module': sourceModule,
    if (sourceTable != null) 'source_table': sourceTable,
    if (sourceRecordId != null) 'source_record_id': sourceRecordId,
    if (sourceTitle != null) 'source_title': sourceTitle,
    if (sourceStatus != null) 'source_status': sourceStatus,
    if (sourceAction != null) 'source_action': sourceAction,
    if (sourceActionLabel != null) 'source_action_label': sourceActionLabel,
    'source_only': sourceOnly,
    'signature_signer_ids': signatureSignerIds,
    'viewer_is_routing_assignee': viewerIsRoutingAssignee,
    'viewer_participated_in_source': viewerParticipatedInSource,
    'release_required': releaseRequired,
    if (releasedAt != null) 'released_at': releasedAt!.toIso8601String(),
    if (releasedToDepartmentId != null)
      'released_to_department_id': releasedToDepartmentId,
    if (releasedToDepartmentName != null)
      'released_to_department_name': releasedToDepartmentName,
    if (releasedById != null) 'released_by': releasedById,
    if (releasedByName != null) 'released_by_name': releasedByName,
    if (releaseRemarks != null) 'release_remarks': releaseRemarks,
    'viewer_release_access': viewerReleaseAccess,
    'viewer_can_release': viewerCanRelease,
    'updated_at': DateTime.now().toIso8601String(),
  };

  DocuTrackerDocument copyWith({
    String? id,
    String? documentNumber,
    String? documentType,
    String? title,
    String? description,
    String? filePath,
    String? fileName,
    String? createdBy,
    DateTime? createdAt,
    DateTime? updatedAt,
    int? currentStep,
    DocumentStatus? status,
    DateTime? sentTime,
    DateTime? deadlineTime,
    DateTime? reviewedTime,
    String? creatorName,
    String? assigneeName,
    String? currentHolderId,
    int? workflowVersion,
    int? escalationLevel,
    bool? needsAdminIntervention,
    String? sourceModule,
    String? sourceTable,
    String? sourceRecordId,
    String? sourceTitle,
    String? sourceStatus,
    String? sourceAction,
    String? sourceActionLabel,
    bool? sourceOnly,
    List<String>? signatureSignerIds,
    bool? viewerIsRoutingAssignee,
    bool? viewerParticipatedInSource,
  }) {
    return DocuTrackerDocument(
      id: id ?? this.id,
      documentNumber: documentNumber ?? this.documentNumber,
      documentType: documentType ?? this.documentType,
      title: title ?? this.title,
      classification: classification,
      viewerCanExport: viewerCanExport,
      viewerCanView: viewerCanView,
      viewerCanEditClassification: viewerCanEditClassification,
      contentRedacted: contentRedacted,
      canRecover: canRecover,
      description: description ?? this.description,
      filePath: filePath ?? this.filePath,
      fileName: fileName ?? this.fileName,
      createdBy: createdBy ?? this.createdBy,
      originatingDepartmentId: originatingDepartmentId,
      originatingDepartmentName: originatingDepartmentName,
      registrationMode: registrationMode,
      officialDocumentNumber: officialDocumentNumber,
      documentFormat: documentFormat,
      originalDocumentDate: originalDocumentDate,
      physicalPageCount: physicalPageCount,
      physicalCondition: physicalCondition,
      physicalConditionNotes: physicalConditionNotes,
      supportingAttachmentsSummary: supportingAttachmentsSummary,
      registrationAcknowledgedAt: registrationAcknowledgedAt,
      registrationAcknowledgedBy: registrationAcknowledgedBy,
      createdAt: createdAt ?? this.createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
      currentStep: currentStep ?? this.currentStep,
      status: status ?? this.status,
      sentTime: sentTime ?? this.sentTime,
      deadlineTime: deadlineTime ?? this.deadlineTime,
      reviewedTime: reviewedTime ?? this.reviewedTime,
      creatorName: creatorName ?? this.creatorName,
      assigneeName: assigneeName ?? this.assigneeName,
      currentHolderId: currentHolderId ?? this.currentHolderId,
      workflowVersion: workflowVersion ?? this.workflowVersion,
      printFormSelection: printFormSelection,
      escalationLevel: escalationLevel ?? this.escalationLevel,
      needsAdminIntervention:
          needsAdminIntervention ?? this.needsAdminIntervention,
      sourceModule: sourceModule ?? this.sourceModule,
      sourceTable: sourceTable ?? this.sourceTable,
      sourceRecordId: sourceRecordId ?? this.sourceRecordId,
      sourceTitle: sourceTitle ?? this.sourceTitle,
      sourceStatus: sourceStatus ?? this.sourceStatus,
      sourceAction: sourceAction ?? this.sourceAction,
      sourceActionLabel: sourceActionLabel ?? this.sourceActionLabel,
      sourceOnly: sourceOnly ?? this.sourceOnly,
      signatureSignerIds: signatureSignerIds ?? this.signatureSignerIds,
      viewerIsRoutingAssignee:
          viewerIsRoutingAssignee ?? this.viewerIsRoutingAssignee,
      viewerParticipatedInSource:
          viewerParticipatedInSource ?? this.viewerParticipatedInSource,
      releaseRequired: releaseRequired,
      releasedAt: releasedAt,
      releasedToDepartmentId: releasedToDepartmentId,
      releasedToDepartmentName: releasedToDepartmentName,
      releasedById: releasedById,
      releasedByName: releasedByName,
      releaseRemarks: releaseRemarks,
      viewerReleaseAccess: viewerReleaseAccess,
      viewerCanRelease: viewerCanRelease,
      typeRequiresRelease: typeRequiresRelease,
    );
  }
}
