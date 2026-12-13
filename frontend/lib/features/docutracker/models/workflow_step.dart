/// Configurable signature requirement for a DocuTracker workflow step.
enum DocuTrackerSignaturePolicy {
  none(
    'none',
    'No signature required',
    'Reviewers can approve or forward using normal step permissions.',
  ),
  inApp(
    'in_app',
    'In-app signature',
    'Requires signing inside DocuTracker on native digital documents.',
  ),
  physical(
    'physical',
    'Physical signature',
    'Reviewer signs the original paper and confirms it in DocuTracker.',
  ),
  either(
    'either',
    'Either method',
    'Accepts an in-app signature or a physical signature, based on document format.',
  ),
  both(
    'both',
    'Both methods',
    'Requires both an in-app signature and a physical signature confirmation.',
  );

  const DocuTrackerSignaturePolicy(this.apiValue, this.label, this.helperText);

  final String apiValue;
  final String label;
  final String helperText;

  bool get requiresAnySignature => this != none;
  bool get allowsPhysical => this == physical || this == either || this == both;
  bool get allowsInApp => this == inApp || this == either || this == both;

  String get shortChipLabel => switch (this) {
    none => '',
    inApp => 'In-app signature',
    physical => 'Physical signature',
    either => 'In-app or physical signature',
    both => 'In-app + physical signature',
  };

  static DocuTrackerSignaturePolicy fromApi(
    String? raw, {
    bool legacyRequiresSignature = false,
  }) {
    final normalized = (raw ?? '').trim().toLowerCase();
    for (final value in values) {
      if (value.apiValue == normalized) return value;
    }
    return legacyRequiresSignature ? inApp : none;
  }
}

/// Supporting evidence policy when a workflow step allows physical signing.
enum DocuTrackerSignatureEvidencePolicy {
  notRequired(
    'not_required',
    'Not required',
    'Employee confirmation alone completes the physical signature.',
  ),
  optional(
    'optional',
    'Optional upload',
    'Employees may attach a photo, scan, or signed PDF, or complete without uploading.',
  ),
  required(
    'required',
    'Required signed evidence',
    'A photo, scan, or signed PDF must be uploaded before completing physical signing.',
  );

  const DocuTrackerSignatureEvidencePolicy(
    this.apiValue,
    this.label,
    this.helperText,
  );

  final String apiValue;
  final String label;
  final String helperText;

  static DocuTrackerSignatureEvidencePolicy fromApi(
    String? raw, {
    required DocuTrackerSignaturePolicy signaturePolicy,
  }) {
    if (!signaturePolicy.allowsPhysical) return notRequired;
    final normalized = (raw ?? '').trim().toLowerCase();
    for (final value in values) {
      if (value.apiValue == normalized) return value;
    }
    return optional;
  }
}

/// A single step in a document type's workflow (Step 3: Document Routing Logic).
/// Example: Memo → HR Staff → Department Head → Selected Employees
class WorkflowStep {
  const WorkflowStep({
    this.stepId,
    required this.stepOrder,
    required this.assigneeType,
    this.assigneeSource = 'specific_users',
    this.roleId,
    this.departmentId,
    this.officeId,
    this.userIds,
    this.label,
    this.enabled = true,
    this.deadlineHours,
    bool requiresSignature = false,
    DocuTrackerSignaturePolicy? signaturePolicy,
    DocuTrackerSignatureEvidencePolicy? signatureEvidencePolicy,
    this.requiresPhysicalReceipt = false,
    this.allowedActions = const <String>[
      'approve',
      'forward',
      'return',
      'reject',
    ],
  }) : signaturePolicy =
           signaturePolicy ??
           (requiresSignature
               ? DocuTrackerSignaturePolicy.inApp
               : DocuTrackerSignaturePolicy.none),
       signatureEvidencePolicy =
           ((signaturePolicy ??
                       (requiresSignature
                           ? DocuTrackerSignaturePolicy.inApp
                           : DocuTrackerSignaturePolicy.none)) ==
                   DocuTrackerSignaturePolicy.physical ||
               (signaturePolicy ??
                       (requiresSignature
                           ? DocuTrackerSignaturePolicy.inApp
                           : DocuTrackerSignaturePolicy.none)) ==
                   DocuTrackerSignaturePolicy.either ||
               (signaturePolicy ??
                       (requiresSignature
                           ? DocuTrackerSignaturePolicy.inApp
                           : DocuTrackerSignaturePolicy.none)) ==
                   DocuTrackerSignaturePolicy.both)
           ? (signatureEvidencePolicy ??
                 DocuTrackerSignatureEvidencePolicy.optional)
           : DocuTrackerSignatureEvidencePolicy.notRequired;

  /// Optional persisted `docutracker_workflow_steps.id` UUID for published steps.
  final String? stepId;

  /// 1-based step order in the workflow.
  final int stepOrder;

  /// Who receives at this step: role | department | office | user
  final String assigneeType;

  /// specific_users | department_reviewers | submitter_department_reviewers
  final String assigneeSource;

  /// Role ID when assigneeType is 'role'
  final String? roleId;

  /// Department ID when assigneeType is 'department' or fixed department_reviewers
  final String? departmentId;

  /// Office ID when assigneeType is 'office'
  final String? officeId;

  /// Specific user IDs when assigneeType is 'user' and assigneeSource is specific_users
  final List<String>? userIds;

  /// Human-readable label (e.g. "HR Staff", "Procurement")
  final String? label;

  /// Whether this step is active in the workflow.
  final bool enabled;

  /// Optional per-step deadline in hours. If null, workflow default applies.
  final int? deadlineHours;

  /// Dynamic signature policy for this step.
  final DocuTrackerSignaturePolicy signaturePolicy;

  /// Supporting evidence policy when physical signing is allowed.
  final DocuTrackerSignatureEvidencePolicy signatureEvidencePolicy;

  /// Legacy boolean mirror: true whenever any signature policy is active.
  bool get requiresSignature => signaturePolicy.requiresAnySignature;

  /// When true, the next digital step stays blocked until physical receipt.
  final bool requiresPhysicalReceipt;

  /// Workflow actions available to both primary and backup assignees.
  final List<String> allowedActions;

  bool get usesDynamicDepartmentAssignees =>
      assigneeSource == 'department_reviewers' ||
      assigneeSource == 'submitter_department_reviewers';

  bool get usesSubmitterDepartmentAssignees =>
      assigneeSource == 'submitter_department_reviewers';

  factory WorkflowStep.fromJson(Map<String, dynamic> json) {
    final userIdsRaw = json['user_ids'];
    final legacyReq = json['requires_signature'] == true;
    final policy = DocuTrackerSignaturePolicy.fromApi(
      json['signature_policy']?.toString(),
      legacyRequiresSignature: legacyReq,
    );
    final evidencePolicy = DocuTrackerSignatureEvidencePolicy.fromApi(
      json['signature_evidence_policy']?.toString(),
      signaturePolicy: policy,
    );
    return WorkflowStep(
      stepId: (json['step_id'] ?? json['workflow_step_id'])?.toString(),
      stepOrder: (json['step_order'] as num?)?.toInt() ?? 1,
      assigneeType: json['assignee_type'] as String? ?? 'user',
      assigneeSource: json['assignee_source'] as String? ?? 'specific_users',
      roleId: json['role_id']?.toString(),
      departmentId: json['department_id']?.toString(),
      officeId: json['office_id']?.toString(),
      userIds: userIdsRaw is List
          ? (userIdsRaw).map((e) => e.toString()).toList()
          : null,
      label: json['label']?.toString(),
      enabled: json['enabled'] != false,
      deadlineHours: (json['deadline_hours'] as num?)?.toInt(),
      signaturePolicy: policy,
      signatureEvidencePolicy: evidencePolicy,
      requiresPhysicalReceipt: json['requires_physical_receipt'] == true,
      allowedActions:
          (json['allowed_actions'] as List<dynamic>?)
              ?.map((value) => value.toString())
              .toList(growable: false) ??
          const <String>[],
    );
  }

  Map<String, dynamic> toJson() => {
    'step_order': stepOrder,
    'assignee_type': assigneeType,
    'assignee_source': assigneeSource,
    if (roleId != null) 'role_id': roleId,
    if (departmentId != null) 'department_id': departmentId,
    if (officeId != null) 'office_id': officeId,
    if (userIds != null) 'user_ids': userIds,
    if (label != null) 'label': label,
    'enabled': enabled,
    if (deadlineHours != null) 'deadline_hours': deadlineHours,
    'requires_signature': requiresSignature,
    'signature_policy': signaturePolicy.apiValue,
    'signature_evidence_policy': signatureEvidencePolicy.apiValue,
    'requires_physical_receipt': requiresPhysicalReceipt,
    'allowed_actions': allowedActions,
  };
}
