import 'workflow_step.dart';

/// Immutable record of an authenticated physical signing attestation.
class DocuTrackerPhysicalSignatureRecord {
  const DocuTrackerPhysicalSignatureRecord({
    required this.id,
    required this.documentId,
    required this.workflowVersion,
    required this.stepOrder,
    required this.stepOccurrenceId,
    required this.signedBy,
    required this.signerNameSnapshot,
    required this.signingMethod,
    required this.signedAt,
    this.signatoryRole,
    this.signerPositionSnapshot,
    this.signerRoleSnapshot,
    this.remarks,
    this.hasEvidence = false,
    this.evidenceFileId,
    this.evidenceFileName,
    this.evidenceMimeType,
    this.evidenceFileSize,
    this.evidenceChecksum,
    this.workflowAction,
    this.invalidatedAt,
    this.invalidationReason,
  });

  final String id;
  final String documentId;
  final int workflowVersion;
  final int stepOrder;
  final String stepOccurrenceId;
  final String? signatoryRole;
  final String signedBy;
  final String signerNameSnapshot;
  final String? signerPositionSnapshot;
  final String? signerRoleSnapshot;
  final String signingMethod;
  final DateTime? signedAt;
  final String? remarks;
  final bool hasEvidence;
  final String? evidenceFileId;
  final String? evidenceFileName;
  final String? evidenceMimeType;
  final int? evidenceFileSize;
  final String? evidenceChecksum;
  final String? workflowAction;
  final DateTime? invalidatedAt;
  final String? invalidationReason;

  bool get isInvalidated => invalidatedAt != null;

  factory DocuTrackerPhysicalSignatureRecord.fromJson(
    Map<String, dynamic> json,
  ) {
    return DocuTrackerPhysicalSignatureRecord(
      id: json['id']?.toString() ?? '',
      documentId: json['document_id']?.toString() ?? '',
      workflowVersion: (json['workflow_version'] as num?)?.toInt() ?? 1,
      stepOrder: (json['step_order'] as num?)?.toInt() ?? 1,
      stepOccurrenceId: json['step_occurrence_id']?.toString() ?? '',
      signatoryRole: json['signatory_role']?.toString(),
      signedBy: json['signed_by']?.toString() ?? '',
      signerNameSnapshot:
          json['signer_name_snapshot']?.toString() ?? 'Employee',
      signerPositionSnapshot: json['signer_position_snapshot']?.toString(),
      signerRoleSnapshot: json['signer_role_snapshot']?.toString(),
      signingMethod:
          json['signing_method']?.toString() ?? 'physical_attestation',
      signedAt: json['signed_at'] != null
          ? DateTime.tryParse(json['signed_at'].toString())
          : null,
      remarks: json['remarks']?.toString(),
      hasEvidence: json['has_evidence'] == true,
      evidenceFileId: json['evidence_file_id']?.toString(),
      evidenceFileName: json['evidence_file_name']?.toString(),
      evidenceMimeType: json['evidence_mime_type']?.toString(),
      evidenceFileSize: (json['evidence_file_size'] as num?)?.toInt(),
      evidenceChecksum: json['evidence_checksum']?.toString(),
      workflowAction: json['workflow_action']?.toString(),
      invalidatedAt: json['invalidated_at'] != null
          ? DateTime.tryParse(json['invalidated_at'].toString())
          : null,
      invalidationReason: json['invalidation_reason']?.toString(),
    );
  }
}

/// Authoritative server-computed signing & custody state for the active step.
class DocuTrackerDocumentSignatureStatus {
  const DocuTrackerDocumentSignatureStatus({
    required this.documentId,
    required this.registrationMode,
    required this.documentFormat,
    required this.signaturePolicy,
    required this.signatureEvidencePolicy,
    required this.requiresSignature,
    required this.inAppCompleted,
    required this.physicalCompleted,
    required this.satisfied,
    required this.completedCount,
    required this.requiredCount,
    required this.availableMethods,
    required this.hasConfirmedCustody,
    required this.canRecordPhysical,
    required this.canRecordStandalone,
    required this.canSignAndApprove,
    required this.canSignAndForward,
    required this.isFinalStep,
    this.workflowVersion,
    this.currentStep,
    this.currentStepLabel,
    this.stepOccurrenceId,
    this.receiptContinuation,
    this.custodyBlockReason,
    this.custodyBlockMessage,
    this.physicalSignatures = const [],
  });

  final String documentId;
  final String registrationMode;
  final String documentFormat;
  final int? workflowVersion;
  final int? currentStep;
  final String? currentStepLabel;
  final String? stepOccurrenceId;
  final DocuTrackerReceiptContinuation? receiptContinuation;
  final DocuTrackerSignaturePolicy signaturePolicy;
  final DocuTrackerSignatureEvidencePolicy signatureEvidencePolicy;
  final bool requiresSignature;
  final bool inAppCompleted;
  final bool physicalCompleted;
  final bool satisfied;
  final int completedCount;
  final int requiredCount;
  final List<String> availableMethods;
  final bool hasConfirmedCustody;
  final String? custodyBlockReason;
  final String? custodyBlockMessage;
  final bool canRecordPhysical;
  final bool canRecordStandalone;
  final bool canSignAndApprove;
  final bool canSignAndForward;
  final bool isFinalStep;
  final List<DocuTrackerPhysicalSignatureRecord> physicalSignatures;

  bool get supportsInApp => availableMethods.contains('in_app');
  bool get supportsPhysical => availableMethods.contains('physical');

  /// Human-readable signature requirement status for Document Detail.
  String get statusLabel {
    if (!requiresSignature) return 'Not required';
    if (signaturePolicy == DocuTrackerSignaturePolicy.both) {
      if (satisfied) return 'Required signatures completed';
      if (completedCount == 1) {
        return '1 of 2 required signatures completed';
      }
      return 'Awaiting in-app and physical signatures';
    }
    if (satisfied) {
      if (physicalCompleted && !inAppCompleted) {
        return 'Physical signature recorded';
      }
      if (inAppCompleted && !physicalCompleted) {
        return 'In-app signature recorded';
      }
      return 'Required signature completed';
    }
    if (signaturePolicy == DocuTrackerSignaturePolicy.physical) {
      return 'Awaiting physical signature';
    }
    if (signaturePolicy == DocuTrackerSignaturePolicy.inApp) {
      return 'Awaiting in-app signature';
    }
    return supportsInApp && supportsPhysical
        ? 'Awaiting signature (in-app or physical)'
        : supportsPhysical
        ? 'Awaiting physical signature'
        : 'Awaiting signature';
  }

  /// Supporting evidence status label (null when not relevant).
  String? get evidenceStatusLabel {
    if (!signaturePolicy.allowsPhysical) return null;
    if (signatureEvidencePolicy ==
        DocuTrackerSignatureEvidencePolicy.notRequired) {
      return null;
    }
    final activeForStep = physicalSignatures.where(
      (s) =>
          !s.isInvalidated &&
          (stepOccurrenceId == null || s.stepOccurrenceId == stepOccurrenceId),
    );
    final hasAnyEvidence = activeForStep.any((s) => s.hasEvidence);
    if (hasAnyEvidence) return 'Evidence attached';
    if (physicalCompleted) {
      return 'Optional evidence not attached';
    }
    if (signatureEvidencePolicy ==
        DocuTrackerSignatureEvidencePolicy.required) {
      return 'Required evidence missing';
    }
    return null;
  }

  factory DocuTrackerDocumentSignatureStatus.fromJson(
    Map<String, dynamic> json,
  ) {
    final policy = DocuTrackerSignaturePolicy.fromApi(
      json['signature_policy']?.toString(),
      legacyRequiresSignature: json['requires_signature'] == true,
    );
    final evidencePolicy = DocuTrackerSignatureEvidencePolicy.fromApi(
      json['signature_evidence_policy']?.toString(),
      signaturePolicy: policy,
    );
    final methodsRaw = json['available_methods'];
    final sigsRaw = json['physical_signatures'];
    return DocuTrackerDocumentSignatureStatus(
      documentId: json['document_id']?.toString() ?? '',
      registrationMode: json['registration_mode']?.toString() ?? 'native',
      documentFormat: json['document_format']?.toString() ?? 'digital_only',
      workflowVersion: (json['workflow_version'] as num?)?.toInt(),
      currentStep: (json['current_step'] as num?)?.toInt(),
      currentStepLabel: json['current_step_label']?.toString(),
      stepOccurrenceId: json['step_occurrence_id']?.toString(),
      receiptContinuation: DocuTrackerReceiptContinuation.fromJson(
        json['receipt_continuation'],
      ),
      signaturePolicy: policy,
      signatureEvidencePolicy: evidencePolicy,
      requiresSignature: json['requires_signature'] == true,
      inAppCompleted: json['in_app_completed'] == true,
      physicalCompleted: json['physical_completed'] == true,
      satisfied: json['satisfied'] == true,
      completedCount: (json['completed_count'] as num?)?.toInt() ?? 0,
      requiredCount: (json['required_count'] as num?)?.toInt() ?? 0,
      availableMethods: methodsRaw is List
          ? methodsRaw.map((e) => e.toString()).toList(growable: false)
          : const [],
      hasConfirmedCustody: json['has_confirmed_custody'] == true,
      custodyBlockReason: json['custody_block_reason']?.toString(),
      custodyBlockMessage: json['custody_block_message']?.toString(),
      canRecordPhysical: json['can_record_physical'] == true,
      canRecordStandalone: json['can_record_standalone'] == true,
      canSignAndApprove: json['can_sign_and_approve'] == true,
      canSignAndForward: json['can_sign_and_forward'] == true,
      isFinalStep: json['is_final_step'] == true,
      physicalSignatures: sigsRaw is List
          ? sigsRaw
                .whereType<Map>()
                .map(
                  (e) => DocuTrackerPhysicalSignatureRecord.fromJson(
                    Map<String, dynamic>.from(e),
                  ),
                )
                .toList(growable: false)
          : const [],
    );
  }
}

typedef DocuTrackerReceiptActionAuthority = ({
  bool canSignInApp,
  bool actingAsOic,
});

class DocuTrackerReceiptContinuation {
  const DocuTrackerReceiptContinuation({
    required this.workflowState,
    required this.actions,
    this.typeRequiresRelease,
  });

  final String workflowState;
  final Map<String, DocuTrackerReceiptActionAuthority> actions;
  final bool? typeRequiresRelease;

  static DocuTrackerReceiptContinuation? fromJson(Object? json) {
    if (json is! Map) return null;
    final state = json['workflow_state'];
    final rawActions = json['actions'];
    if (state is! String || state.isEmpty || rawActions is! List) return null;
    final actions = <String, DocuTrackerReceiptActionAuthority>{};
    for (final entry in rawActions.whereType<Map>()) {
      final action = entry['action'];
      if (action == 'approve' || action == 'forward') {
        actions[action as String] = (
          canSignInApp: entry['can_sign_in_app'] == true,
          actingAsOic: entry['acting_as_oic'] == true,
        );
      }
    }
    return DocuTrackerReceiptContinuation(
      workflowState: state,
      actions: Map.unmodifiable(actions),
      typeRequiresRelease: json['type_requires_release'] as bool?,
    );
  }
}

class DocuTrackerWorkflowCompatibilityIssue {
  const DocuTrackerWorkflowCompatibilityIssue({
    required this.code,
    required this.message,
    this.stepOrder,
  });

  final String code;
  final int? stepOrder;
  final String message;

  factory DocuTrackerWorkflowCompatibilityIssue.fromJson(
    Map<String, dynamic> json,
  ) {
    return DocuTrackerWorkflowCompatibilityIssue(
      code: json['code']?.toString() ?? 'INCOMPATIBLE',
      stepOrder: (json['step_order'] as num?)?.toInt(),
      message: json['message']?.toString() ?? 'Incompatible workflow setup.',
    );
  }
}

class DocuTrackerWorkflowCompatibility {
  const DocuTrackerWorkflowCompatibility({
    required this.documentType,
    required this.compatible,
    this.workflowVersion,
    this.issues = const [],
    this.requiresPhysicalReceipt = false,
    this.requiresAnySignature = false,
    this.requiresInAppSignature = false,
    this.allowsPhysicalSignature = false,
  });

  final String documentType;
  final int? workflowVersion;
  final bool compatible;
  final List<DocuTrackerWorkflowCompatibilityIssue> issues;
  final bool requiresPhysicalReceipt;
  final bool requiresAnySignature;
  final bool requiresInAppSignature;
  final bool allowsPhysicalSignature;

  factory DocuTrackerWorkflowCompatibility.fromJson(Map<String, dynamic> json) {
    final summary = json['summary'] is Map
        ? Map<String, dynamic>.from(json['summary'] as Map)
        : const <String, dynamic>{};
    final issuesRaw = json['issues'];
    return DocuTrackerWorkflowCompatibility(
      documentType: json['document_type']?.toString() ?? '',
      workflowVersion: (json['workflow_version'] as num?)?.toInt(),
      compatible: json['compatible'] == true,
      issues: issuesRaw is List
          ? issuesRaw
                .whereType<Map>()
                .map(
                  (e) => DocuTrackerWorkflowCompatibilityIssue.fromJson(
                    Map<String, dynamic>.from(e),
                  ),
                )
                .toList(growable: false)
          : const [],
      requiresPhysicalReceipt: summary['requires_physical_receipt'] == true,
      requiresAnySignature: summary['requires_any_signature'] == true,
      requiresInAppSignature: summary['requires_in_app_signature'] == true,
      allowsPhysicalSignature: summary['allows_physical_signature'] == true,
    );
  }
}
