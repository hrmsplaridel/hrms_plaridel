/// Models for DocuTracker Alternate Signatory (OIC Designation) with mandatory
/// OIC memorandum governance.
class DocuTrackerOicActionOption {
  const DocuTrackerOicActionOption(this.value, this.label);

  final String value;
  final String label;

  static const List<DocuTrackerOicActionOption> all = [
    DocuTrackerOicActionOption('sign_in_app', 'Sign in-app'),
    DocuTrackerOicActionOption('sign_physical', 'Sign physical'),
    DocuTrackerOicActionOption('approve', 'Approve'),
    DocuTrackerOicActionOption('forward', 'Forward'),
    DocuTrackerOicActionOption('return', 'Return'),
    DocuTrackerOicActionOption('reject', 'Reject'),
  ];

  static String labelFor(String value) {
    for (final o in all) {
      if (o.value == value) return o.label;
    }
    return value.replaceAll('_', ' ');
  }
}

class DocuTrackerOicAuthenticitySource {
  const DocuTrackerOicAuthenticitySource(this.value, this.label);

  final String value;
  final String label;

  static const List<DocuTrackerOicAuthenticitySource> all = [
    DocuTrackerOicAuthenticitySource(
      'approved_docutracker_record',
      'Verified against approved DocuTracker memorandum',
    ),
    DocuTrackerOicAuthenticitySource(
      'physical_original_inspected',
      'Inspected signed physical original memorandum',
    ),
    DocuTrackerOicAuthenticitySource(
      'issuing_office_confirmed',
      'Confirmed directly with issuing office',
    ),
    DocuTrackerOicAuthenticitySource(
      'official_logbook_registry',
      'Verified against official municipal logbook',
    ),
  ];
}

class DocuTrackerOicMemoExtraction {
  const DocuTrackerOicMemoExtraction({
    required this.id,
    required this.extractionStatus,
    this.extractionMethod,
    this.meanConfidence,
    this.extractedFields = const {},
    this.validationFindings = const [],
  });

  final String id;
  final String extractionStatus;
  final String? extractionMethod;
  final double? meanConfidence;
  final Map<String, dynamic> extractedFields;
  final List<Map<String, dynamic>> validationFindings;

  bool get isBlocked =>
      extractionStatus == 'invalid_blank' ||
      extractionStatus == 'invalid_unrelated' ||
      extractionStatus == 'unreadable' ||
      extractionStatus == 'failed';

  String get statusLabel => switch (extractionStatus) {
    'content_detected' => 'Information detected',
    'review_required' => 'Review required',
    'mismatch_detected' => 'Information mismatch detected',
    'invalid_blank' => 'Document appears blank',
    'invalid_unrelated' => 'Document does not match an OIC memorandum',
    'unreadable' => 'Unable to read document',
    'ocr_unavailable' => 'Local OCR unavailable — manual verification required',
    'processing' => 'Extracting information…',
    _ => extractionStatus.replaceAll('_', ' '),
  };

  String? fieldValue(String key) {
    final entry = extractedFields[key];
    if (entry is Map && entry['value'] != null) {
      final s = entry['value'].toString().trim();
      return s.isEmpty ? null : s;
    }
    return null;
  }

  String? matchedEmployeeId(String key) {
    final entry = extractedFields[key];
    if (entry is Map && entry['user_id'] != null) {
      final s = entry['user_id'].toString().trim();
      return s.isEmpty ? null : s;
    }
    return null;
  }

  factory DocuTrackerOicMemoExtraction.fromJson(Map<String, dynamic> json) {
    final rawFields = json['extracted_fields'];
    final rawFindings = json['validation_findings'];
    return DocuTrackerOicMemoExtraction(
      id: (json['id'] ?? '').toString(),
      extractionStatus: (json['extraction_status'] ?? 'pending').toString(),
      extractionMethod: json['extraction_method']?.toString(),
      meanConfidence: double.tryParse('${json['mean_confidence'] ?? ''}'),
      extractedFields: rawFields is Map
          ? Map<String, dynamic>.from(rawFields)
          : const {},
      validationFindings: rawFindings is List
          ? rawFindings
                .whereType<Map>()
                .map((m) => Map<String, dynamic>.from(m))
                .toList(growable: false)
          : const [],
    );
  }
}

class DocuTrackerOicScopeSummary {
  const DocuTrackerOicScopeSummary({
    required this.scopeType,
    required this.documentType,
    this.workflowVersion,
    this.workflowStepId,
    this.stepOrderSnapshot,
    this.stepLabelSnapshot,
    this.signatoryRole,
  });

  final String scopeType;
  final String documentType;
  final int? workflowVersion;
  final String? workflowStepId;
  final int? stepOrderSnapshot;
  final String? stepLabelSnapshot;
  final String? signatoryRole;

  bool get isWorkflowStep =>
      scopeType == 'workflow_step' &&
      workflowStepId != null &&
      workflowStepId!.isNotEmpty;

  String get displayLabel {
    if (isWorkflowStep) {
      final stepNum = stepOrderSnapshot != null ? 'Step $stepOrderSnapshot' : 'Step';
      final lbl = (stepLabelSnapshot ?? '').trim();
      final ver = workflowVersion != null ? ' (v$workflowVersion)' : '';
      return lbl.isNotEmpty
          ? '$documentType · $stepNum — $lbl$ver'
          : '$documentType · $stepNum$ver';
    }
    return '$documentType · ${signatoryRole ?? '*'}';
  }

  factory DocuTrackerOicScopeSummary.fromJson(Map<String, dynamic> json) {
    return DocuTrackerOicScopeSummary(
      scopeType: (json['scope_type'] ?? 'signatory_role').toString(),
      documentType: (json['document_type'] ?? '').toString(),
      workflowVersion: int.tryParse('${json['workflow_version'] ?? ''}'),
      workflowStepId: json['workflow_step_id']?.toString(),
      stepOrderSnapshot: int.tryParse('${json['step_order_snapshot'] ?? ''}'),
      stepLabelSnapshot: json['step_label_snapshot']?.toString(),
      signatoryRole: json['signatory_role']?.toString(),
    );
  }
}

class DocuTrackerOicStepAssigneeRef {
  const DocuTrackerOicStepAssigneeRef({
    required this.userId,
    required this.fullName,
    this.departmentName,
    this.backupRank,
  });

  final String userId;
  final String fullName;
  final String? departmentName;
  final int? backupRank;

  factory DocuTrackerOicStepAssigneeRef.fromJson(Map<String, dynamic> json) {
    return DocuTrackerOicStepAssigneeRef(
      userId: (json['user_id'] ?? '').toString(),
      fullName: (json['full_name'] ?? 'Employee').toString(),
      departmentName: json['department_name']?.toString(),
      backupRank: int.tryParse('${json['backup_rank'] ?? ''}'),
    );
  }
}

class DocuTrackerOicWorkflowStepOption {
  const DocuTrackerOicWorkflowStepOption({
    required this.stepId,
    required this.documentType,
    required this.workflowVersion,
    required this.stepOrder,
    required this.stepLabel,
    required this.signaturePolicy,
    required this.allowedActions,
    this.primaryAssignee,
    this.backupAssignees = const [],
    this.eligibleForOic = false,
  });

  final String stepId;
  final String documentType;
  final int workflowVersion;
  final int stepOrder;
  final String stepLabel;
  final String signaturePolicy;
  final List<String> allowedActions;
  final DocuTrackerOicStepAssigneeRef? primaryAssignee;
  final List<DocuTrackerOicStepAssigneeRef> backupAssignees;
  final bool eligibleForOic;

  bool get supportsInAppSign =>
      signaturePolicy == 'in_app' ||
      signaturePolicy == 'either' ||
      signaturePolicy == 'both';

  bool get supportsPhysicalSign =>
      signaturePolicy == 'physical' ||
      signaturePolicy == 'either' ||
      signaturePolicy == 'both';

  factory DocuTrackerOicWorkflowStepOption.fromJson(Map<String, dynamic> json) {
    final rawBackups = json['backup_assignees'];
    final rawActions = json['allowed_actions'];
    final rawPrimary = json['primary_assignee'];
    return DocuTrackerOicWorkflowStepOption(
      stepId: (json['step_id'] ?? '').toString(),
      documentType: (json['document_type'] ?? '').toString(),
      workflowVersion: int.tryParse('${json['workflow_version'] ?? 1}') ?? 1,
      stepOrder: int.tryParse('${json['step_order'] ?? 1}') ?? 1,
      stepLabel: (json['step_label'] ?? 'Step').toString(),
      signaturePolicy: (json['signature_policy'] ?? 'none').toString(),
      allowedActions: rawActions is List
          ? rawActions.map((e) => e.toString()).where((s) => s.isNotEmpty).toList()
          : const ['approve', 'forward', 'return', 'reject'],
      primaryAssignee: rawPrimary is Map
          ? DocuTrackerOicStepAssigneeRef.fromJson(
              Map<String, dynamic>.from(rawPrimary),
            )
          : null,
      backupAssignees: rawBackups is List
          ? rawBackups
                .whereType<Map>()
                .map(
                  (m) => DocuTrackerOicStepAssigneeRef.fromJson(
                    Map<String, dynamic>.from(m),
                  ),
                )
                .toList(growable: false)
          : const [],
      eligibleForOic: json['eligible_for_oic'] == true,
    );
  }
}

class DocuTrackerOicWorkflowScope {
  const DocuTrackerOicWorkflowScope({
    required this.documentType,
    required this.workflowVersion,
    required this.steps,
  });

  final String documentType;
  final int workflowVersion;
  final List<DocuTrackerOicWorkflowStepOption> steps;

  factory DocuTrackerOicWorkflowScope.fromJson(Map<String, dynamic> json) {
    final rawSteps = json['steps'];
    return DocuTrackerOicWorkflowScope(
      documentType: (json['document_type'] ?? '').toString(),
      workflowVersion: int.tryParse('${json['workflow_version'] ?? 1}') ?? 1,
      steps: rawSteps is List
          ? rawSteps
                .whereType<Map>()
                .map(
                  (m) => DocuTrackerOicWorkflowStepOption.fromJson(
                    Map<String, dynamic>.from(m),
                  ),
                )
                .toList(growable: false)
          : const [],
    );
  }
}

class DocuTrackerWorkflowStepOicStatus {
  const DocuTrackerWorkflowStepOicStatus({
    required this.stepId,
    required this.documentType,
    required this.workflowVersion,
    required this.stepOrder,
    required this.stepLabel,
    required this.oicStatus,
    required this.statusLabel,
    this.activeDesignations = const [],
    this.pendingDesignations = const [],
    this.scheduledDesignations = const [],
  });

  final String stepId;
  final String documentType;
  final int workflowVersion;
  final int stepOrder;
  final String stepLabel;
  final String oicStatus;
  final String statusLabel;
  final List<Map<String, dynamic>> activeDesignations;
  final List<Map<String, dynamic>> pendingDesignations;
  final List<Map<String, dynamic>> scheduledDesignations;

  factory DocuTrackerWorkflowStepOicStatus.fromJson(Map<String, dynamic> json) {
    List<Map<String, dynamic>> mapList(Object? raw) {
      if (raw is! List) return const [];
      return raw
          .whereType<Map>()
          .map((m) => Map<String, dynamic>.from(m))
          .toList(growable: false);
    }

    return DocuTrackerWorkflowStepOicStatus(
      stepId: (json['step_id'] ?? '').toString(),
      documentType: (json['document_type'] ?? '').toString(),
      workflowVersion: int.tryParse('${json['workflow_version'] ?? 1}') ?? 1,
      stepOrder: int.tryParse('${json['step_order'] ?? 1}') ?? 1,
      stepLabel: (json['step_label'] ?? '').toString(),
      oicStatus: (json['oic_status'] ?? 'none').toString(),
      statusLabel: (json['status_label'] ?? 'No matching OIC designation').toString(),
      activeDesignations: mapList(json['active_designations']),
      pendingDesignations: mapList(json['pending_designations']),
      scheduledDesignations: mapList(json['scheduled_designations']),
    );
  }
}

class DocuTrackerViewerOicContext {
  const DocuTrackerViewerOicContext({
    this.actingAs,
    this.designationId,
    this.actingTitle,
    this.memoNumber,
    this.effectiveFrom,
    this.effectiveTo,
    this.primaryUserId,
    this.primaryUserName,
    this.workflowStepId,
    this.workflowVersion,
    this.stepOrder,
    this.stepLabel,
    this.allowedActions = const [],
    this.isConfiguredBackup = false,
    this.blockCode,
    this.blockMessage,
  });

  final String? actingAs;
  final String? designationId;
  final String? actingTitle;
  final String? memoNumber;
  final DateTime? effectiveFrom;
  final DateTime? effectiveTo;
  final String? primaryUserId;
  final String? primaryUserName;
  final String? workflowStepId;
  final int? workflowVersion;
  final int? stepOrder;
  final String? stepLabel;
  final List<String> allowedActions;
  final bool isConfiguredBackup;
  final String? blockCode;
  final String? blockMessage;

  bool get isActingAsOic =>
      actingAs == 'oic' && designationId != null && designationId!.isNotEmpty;

  bool get isBlocked => !isActingAsOic && blockCode != null && blockCode!.isNotEmpty;

  factory DocuTrackerViewerOicContext.fromJson(Map<String, dynamic> json) {
    final rawActions = json['allowed_actions'];
    return DocuTrackerViewerOicContext(
      actingAs: json['acting_as']?.toString(),
      designationId: json['designation_id']?.toString(),
      actingTitle: json['acting_title']?.toString(),
      memoNumber: json['memo_number']?.toString(),
      effectiveFrom: DateTime.tryParse('${json['effective_from'] ?? ''}'),
      effectiveTo: DateTime.tryParse('${json['effective_to'] ?? ''}'),
      primaryUserId: json['primary_user_id']?.toString(),
      primaryUserName: json['primary_user_name']?.toString(),
      workflowStepId: json['workflow_step_id']?.toString(),
      workflowVersion: int.tryParse('${json['workflow_version'] ?? ''}'),
      stepOrder: int.tryParse('${json['step_order'] ?? ''}'),
      stepLabel: json['step_label']?.toString(),
      allowedActions: rawActions is List
          ? rawActions.map((e) => e.toString()).where((s) => s.isNotEmpty).toList()
          : const [],
      isConfiguredBackup: json['is_configured_backup'] == true,
      blockCode: json['block_code']?.toString(),
      blockMessage: json['block_message']?.toString(),
    );
  }
}

class DocuTrackerOicDesignation {
  const DocuTrackerOicDesignation({
    required this.id,
    required this.versionNo,
    required this.primaryUserId,
    required this.alternateUserId,
    required this.actingTitle,
    required this.reason,
    required this.effectiveStartAt,
    required this.effectiveEndAt,
    required this.primaryAuthorityMode,
    required this.allowedActions,
    required this.documentTypes,
    required this.signatoryRoles,
    required this.memoSource,
    required this.memoNumber,
    required this.memoDate,
    required this.status,
    required this.effectiveStatus,
    this.primaryUserName,
    this.alternateUserName,
    this.departmentName,
    this.memoDocumentId,
    this.memoTitleSnapshot,
    this.memoFileName,
    this.submittedByName,
    this.verifiedByName,
    this.rejectionReason,
    this.revocationReason,
    this.canVerifyThis = false,
    this.canRevokeThis = false,
    this.extractionStatus,
    this.validationFindings = const [],
    this.manualCorrections = const {},
    this.authenticityVerificationSource,
    this.scopes = const [],
  });

  final String id;
  final int versionNo;
  final String primaryUserId;
  final String? primaryUserName;
  final String alternateUserId;
  final String? alternateUserName;
  final String? departmentName;
  final String actingTitle;
  final String reason;
  final DateTime effectiveStartAt;
  final DateTime effectiveEndAt;
  final String primaryAuthorityMode;
  final List<String> allowedActions;
  final List<String> documentTypes;
  final List<String> signatoryRoles;
  final String memoSource;
  final String memoNumber;
  final String memoDate;
  final String? memoDocumentId;
  final String? memoTitleSnapshot;
  final String? memoFileName;
  final String status;
  final String effectiveStatus;
  final String? submittedByName;
  final String? verifiedByName;
  final String? rejectionReason;
  final String? revocationReason;
  final bool canVerifyThis;
  final bool canRevokeThis;
  final String? extractionStatus;
  final List<Map<String, dynamic>> validationFindings;
  final Map<String, dynamic> manualCorrections;
  final String? authenticityVerificationSource;
  final List<DocuTrackerOicScopeSummary> scopes;

  bool get isActive => effectiveStatus == 'active';
  bool get isScheduled => effectiveStatus == 'scheduled';
  bool get isPending => status == 'pending_verification';

  factory DocuTrackerOicDesignation.fromJson(Map<String, dynamic> json) {
    List<String> strList(Object? raw) {
      if (raw is! List) return const [];
      return raw.map((e) => e.toString()).where((s) => s.isNotEmpty).toList();
    }

    return DocuTrackerOicDesignation(
      id: (json['id'] ?? '').toString(),
      versionNo: int.tryParse('${json['version_no'] ?? 1}') ?? 1,
      primaryUserId: (json['primary_user_id'] ?? '').toString(),
      primaryUserName: json['primary_user_name']?.toString(),
      alternateUserId: (json['alternate_user_id'] ?? '').toString(),
      alternateUserName: json['alternate_user_name']?.toString(),
      departmentName: json['department_name']?.toString(),
      actingTitle: (json['acting_title'] ?? '').toString(),
      reason: (json['reason'] ?? '').toString(),
      effectiveStartAt:
          DateTime.tryParse('${json['effective_start_at'] ?? ''}') ??
          DateTime.now(),
      effectiveEndAt:
          DateTime.tryParse('${json['effective_end_at'] ?? ''}') ??
          DateTime.now(),
      primaryAuthorityMode:
          (json['primary_authority_mode'] ?? 'co_sign_allowed').toString(),
      allowedActions: strList(json['allowed_actions']),
      documentTypes: strList(json['document_types']),
      signatoryRoles: strList(json['signatory_roles']),
      memoSource: (json['memo_source'] ?? 'uploaded_file').toString(),
      memoNumber: (json['memo_number'] ?? '').toString(),
      memoDate: (json['memo_date'] ?? '').toString().split('T').first,
      memoDocumentId: json['memo_document_id']?.toString(),
      memoTitleSnapshot: json['memo_title_snapshot']?.toString(),
      memoFileName: json['memo_file_name']?.toString(),
      status: (json['status'] ?? 'draft').toString(),
      effectiveStatus: (json['effective_status'] ?? json['status'] ?? 'draft')
          .toString(),
      submittedByName: json['submitted_by_name']?.toString(),
      verifiedByName: json['verified_by_name']?.toString(),
      rejectionReason: json['rejection_reason']?.toString(),
      revocationReason: json['revocation_reason']?.toString(),
      canVerifyThis: json['can_verify_this'] == true,
      canRevokeThis: json['can_revoke_this'] == true,
      extractionStatus: json['extraction_status']?.toString(),
      validationFindings: json['validation_findings'] is List
          ? (json['validation_findings'] as List)
                .whereType<Map>()
                .map((m) => Map<String, dynamic>.from(m))
                .toList(growable: false)
          : const [],
      manualCorrections: json['manual_corrections'] is Map
          ? Map<String, dynamic>.from(json['manual_corrections'] as Map)
          : const {},
      authenticityVerificationSource:
          json['authenticity_verification_source']?.toString(),
      scopes: json['scopes'] is List
          ? (json['scopes'] as List)
                .whereType<Map>()
                .map(
                  (m) => DocuTrackerOicScopeSummary.fromJson(
                    Map<String, dynamic>.from(m),
                  ),
                )
                .toList(growable: false)
          : const [],
    );
  }
}

class DocuTrackerMyOicState {
  const DocuTrackerMyOicState({
    required this.schemaReady,
    required this.canManage,
    required this.canVerify,
    this.asAlternate = const [],
    this.asPrimary = const [],
  });

  final bool schemaReady;
  final bool canManage;
  final bool canVerify;
  final List<DocuTrackerOicDesignation> asAlternate;
  final List<DocuTrackerOicDesignation> asPrimary;

  List<DocuTrackerOicDesignation> get activeAsAlternate =>
      asAlternate.where((d) => d.isActive).toList(growable: false);

  bool get canOpenRegistry => schemaReady && (canManage || canVerify);

  factory DocuTrackerMyOicState.fromJson(Map<String, dynamic> json) {
    List<DocuTrackerOicDesignation> parseList(Object? raw) {
      if (raw is! List) return const [];
      return raw
          .whereType<Map>()
          .map(
            (m) => DocuTrackerOicDesignation.fromJson(
              Map<String, dynamic>.from(m),
            ),
          )
          .toList(growable: false);
    }

    return DocuTrackerMyOicState(
      schemaReady: json['schema_ready'] == true,
      canManage: json['can_manage'] == true,
      canVerify: json['can_verify'] == true,
      asAlternate: parseList(json['as_alternate']),
      asPrimary: parseList(json['as_primary']),
    );
  }
}

class DocuTrackerOicListResult {
  const DocuTrackerOicListResult({
    required this.items,
    required this.canManage,
    required this.canVerify,
  });

  final List<DocuTrackerOicDesignation> items;
  final bool canManage;
  final bool canVerify;
}
