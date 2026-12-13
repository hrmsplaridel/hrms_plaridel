import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';

/// Immutable configuration change recorded by the DocuTracker backend.
class DocuTrackerGovernanceAuditEntry {
  const DocuTrackerGovernanceAuditEntry({
    required this.id,
    required this.actorId,
    required this.eventType,
    required this.entityType,
    required this.createdAt,
    this.actorName,
    this.entityId,
    this.documentType,
    this.workflowVersion,
    this.targetUserId,
    this.targetUserName,
    this.targetRoleId,
    this.beforeState,
    this.afterState,
    this.reason,
    Map<String, String>? resolvedNames,
    Map<String, String>? resolvedDepartments,
  }) : _resolvedNames = resolvedNames,
       _resolvedDepartments = resolvedDepartments;

  final String id;
  final String actorId;
  final String? actorName;
  final String eventType;
  final String entityType;
  final String? entityId;
  final String? documentType;
  final int? workflowVersion;
  final String? targetUserId;
  final String? targetUserName;
  final String? targetRoleId;
  final Map<String, dynamic>? beforeState;
  final Map<String, dynamic>? afterState;
  final String? reason;
  final DateTime? createdAt;
  final Map<String, String>? _resolvedNames;
  final Map<String, String>? _resolvedDepartments;

  Map<String, String> get resolvedNames => _resolvedNames ?? const {};
  Map<String, String> get resolvedDepartments =>
      _resolvedDepartments ?? const {};

  factory DocuTrackerGovernanceAuditEntry.fromJson(Map<String, dynamic> json) {
    Map<String, dynamic>? mapValue(Object? value) {
      if (value is Map) return Map<String, dynamic>.from(value);
      return null;
    }

    Map<String, String> stringMap(Object? value) {
      if (value is! Map) return const {};
      return {
        for (final entry in value.entries)
          if (entry.value != null && entry.value.toString().trim().isNotEmpty)
            entry.key.toString(): entry.value.toString().trim(),
      };
    }

    return DocuTrackerGovernanceAuditEntry(
      id: json['id']?.toString() ?? '',
      actorId: json['actor_id']?.toString() ?? '',
      actorName: json['actor_name']?.toString(),
      eventType: json['event_type']?.toString() ?? 'configuration_updated',
      entityType: json['entity_type']?.toString() ?? 'configuration',
      entityId: json['entity_id']?.toString(),
      documentType: json['document_type']?.toString(),
      workflowVersion: (json['workflow_version'] as num?)?.toInt(),
      targetUserId: json['target_user_id']?.toString(),
      targetUserName: json['target_user_name']?.toString(),
      targetRoleId: json['target_role_id']?.toString(),
      beforeState: mapValue(json['before_state']),
      afterState: mapValue(json['after_state']),
      reason: json['reason']?.toString(),
      createdAt: json['created_at'] == null
          ? null
          : DateTime.tryParse(json['created_at'].toString()),
      resolvedNames: stringMap(json['resolved_names']),
      resolvedDepartments: stringMap(json['resolved_departments']),
    );
  }

  /// Returns a copy with [fallbackBefore] when this entry has no [beforeState].
  DocuTrackerGovernanceAuditEntry withFallbackBeforeState(
    Map<String, dynamic> fallbackBefore,
  ) {
    if (beforeState != null) return this;
    return DocuTrackerGovernanceAuditEntry(
      id: id,
      actorId: actorId,
      actorName: actorName,
      eventType: eventType,
      entityType: entityType,
      entityId: entityId,
      documentType: documentType,
      workflowVersion: workflowVersion,
      targetUserId: targetUserId,
      targetUserName: targetUserName,
      targetRoleId: targetRoleId,
      beforeState: fallbackBefore,
      afterState: afterState,
      reason: reason,
      createdAt: createdAt,
      resolvedNames: resolvedNames,
      resolvedDepartments: resolvedDepartments,
    );
  }

  String get actorLabel =>
      actorName?.trim().isNotEmpty == true ? actorName!.trim() : 'System';

  DocuTrackerAuditCategory get category =>
      DocuTrackerAuditCategory.forEvent(eventType);

  /// Whether this entry compares two snapshots or records a single state.
  bool get hasBeforeAndAfter => beforeState != null && afterState != null;

  /// Who an access rule or signatory event applies to: an employee or a role.
  String? get targetLabel {
    if (targetUserName?.trim().isNotEmpty == true) {
      return targetUserName!.trim();
    }
    if (targetUserId != null) {
      final resolved = resolvedNames[targetUserId!];
      if (resolved != null && resolved.isNotEmpty) return resolved;
      final named = afterState?['name'] ?? afterState?['signer_name'];
      if (named != null && named.toString().trim().isNotEmpty) {
        return named.toString().trim();
      }
      return 'Selected employee';
    }
    final role = targetRoleId ?? _stateValue('role_id');
    return role == null ? null : _roleLabel(role);
  }

  String get documentScopeLabel => docuTrackerAuditScopeLabel(documentType);

  String get title => switch (eventType) {
    'permission_saved' => 'Access rule changed',
    'permission_reset' => 'Access rule removed',
    'workflow_published' => 'Workflow published',
    'step_assignees_updated' => 'Step reviewers updated',
    'release_policy_updated' => 'Release requirement updated',
    'escalation_created' => 'Escalation rules created',
    'escalation_updated' => 'Escalation rules updated',
    'source_signer_assigned' => 'Source signer assigned',
    'source_signed' => 'Source document signed',
    'source_signature_replaced' => 'Source signature replaced',
    'official_signatory_configured' => 'Official signatory assigned',
    'official_signatory_corrected' => 'Official signatory updated',
    _ => _humanize(eventType),
  };

  /// Section title for the detail modal's change breakdown.
  String get changesSectionTitle {
    if (eventType == 'workflow_published' && hasBeforeAndAfter) {
      final prev = beforeState?['version'];
      final next = workflowVersion ?? afterState?['version'];
      if (prev != null && next != null) {
        return 'What changed (v$prev → v$next)';
      }
      return 'What changed';
    }
    if (eventType == 'permission_reset') return 'Removed rule';
    if (!hasBeforeAndAfter) return 'Recorded details';
    return 'What changed';
  }

  /// One-line, plain-language description of what changed.
  String get summary {
    switch (eventType) {
      case 'permission_saved':
        final action = _actionLabel(_stateValue('action'));
        final before = _grantedLabel(_grantedFrom(beforeState));
        final after = _grantedLabel(_grantedFrom(afterState));
        return '${targetLabel ?? 'Rule'} · $action · $documentScopeLabel: '
            '$before → $after';
      case 'permission_reset':
        final action = _actionLabel(_stateValue('action'));
        return '${targetLabel ?? 'Rule'} · $action · $documentScopeLabel: '
            'was ${_grantedLabel(_grantedFrom(beforeState))}, returned to default';
      case 'workflow_published':
        final version = workflowVersion == null ? '' : ' v$workflowVersion';
        final steps = workflowSteps;
        if (steps.isEmpty) {
          return '$documentScopeLabel workflow$version is now live';
        }
        return '$documentScopeLabel workflow$version is now live · '
            '${steps.length} step${steps.length == 1 ? '' : 's'}';
      case 'step_assignees_updated':
        final assignees = afterState?['assignees'];
        final count = assignees is List ? assignees.length : null;
        final stepLabel = afterState?['step_label']?.toString().trim();
        final stepOrder = afterState?['step_order'];
        final stepDesc = stepLabel != null && stepLabel.isNotEmpty
            ? stepLabel
            : stepOrder != null
            ? 'Step $stepOrder'
            : 'a workflow step';
        if (count == null) {
          return 'Reviewers updated for $stepDesc';
        }
        final scope = documentType == null ? '' : ' ($documentScopeLabel)';
        return '$count reviewer${count == 1 ? '' : 's'} assigned to $stepDesc$scope';
      case 'release_policy_updated':
        final req = afterState?['requires_release'];
        if (req is bool) {
          return '$documentScopeLabel: release after approval '
              '${req ? 'required' : 'not required'}';
        }
        return 'Release requirement updated for $documentScopeLabel';
      case 'escalation_created' || 'escalation_updated':
        final delay = afterState?['escalation_delay_minutes'];
        final role = afterState?['escalation_target_role']?.toString();
        final parts = <String>[
          if (role != null && role.trim().isNotEmpty)
            'escalate to ${_roleLabel(role.trim())}',
          if (delay != null) 'after $delay min',
        ];
        if (parts.isNotEmpty) {
          return '$documentScopeLabel: ${parts.join(' ')}';
        }
        return 'Overdue escalation rules for $documentScopeLabel';
      case 'source_signer_assigned' ||
          'source_signed' ||
          'source_signature_replaced':
        final slot = _slotLabel(
          afterState?['slot_key']?.toString() ??
              beforeState?['slot_key']?.toString(),
        );
        final parts = <String>[
          '${_sourceLabel(entityType)} signature',
          if (slot != null) slot,
          if (targetLabel != null) targetLabel!,
        ];
        return parts.join(' · ');
      case 'official_signatory_configured' || 'official_signatory_corrected':
        final roleKey = _signatoryRoleLabel(
          afterState?['role_key']?.toString() ??
              beforeState?['role_key']?.toString(),
        );
        final person =
            afterState?['name']?.toString().trim() ?? targetLabel ?? '';
        if (roleKey != null && person.isNotEmpty) {
          return '$roleKey set to $person';
        }
        return 'Official signatory settings were updated';
    }
    return [
      if (documentType != null) documentScopeLabel,
      _humanize(entityType),
    ].join(' · ');
  }

  /// Parsed workflow steps from [afterState] for `workflow_published` events.
  List<DocuTrackerAuditWorkflowStep> get workflowSteps =>
      _parseWorkflowSteps(afterState?['steps']);

  /// Parsed workflow steps from [beforeState] when available.
  List<DocuTrackerAuditWorkflowStep> get previousWorkflowSteps =>
      _parseWorkflowSteps(beforeState?['steps']);

  List<DocuTrackerAuditWorkflowStep> _parseWorkflowSteps(Object? raw) {
    if (raw is! List) return const [];
    final out = <DocuTrackerAuditWorkflowStep>[];
    for (var i = 0; i < raw.length; i++) {
      final item = raw[i];
      if (item is! Map) continue;
      final map = Map<String, dynamic>.from(item);
      final order = (map['step_order'] as num?)?.toInt() ?? (i + 1);
      final label = (map['label']?.toString().trim().isNotEmpty == true)
          ? map['label'].toString().trim()
          : 'Step $order';
      final deptId = map['department_id']?.toString().trim();
      final deptName = deptId == null || deptId.isEmpty
          ? null
          : resolvedDepartments[deptId];
      final source = map['assignee_source']?.toString().trim() ?? '';
      final userIds = map['user_ids'] is List
          ? (map['user_ids'] as List)
                .map((e) => e.toString().trim())
                .where((e) => e.isNotEmpty)
                .toList()
          : const <String>[];
      final reviewersLabel = _formatStepReviewers(
        source: source,
        userIds: userIds,
        roleId: map['role_id']?.toString(),
        departmentName: deptName,
      );
      final actions = map['allowed_actions'] is List
          ? (map['allowed_actions'] as List)
                .map((e) => _workflowActionLabel(e.toString()))
                .toList()
          : const <String>[];
      final deadlineHours = (map['deadline_hours'] as num?)?.toInt();
      final sigPolicy = map['signature_policy']?.toString().trim();
      final sigEvPolicy = map['signature_evidence_policy']?.toString().trim();
      out.add(
        DocuTrackerAuditWorkflowStep(
          stepOrder: order,
          label: label,
          reviewersLabel: reviewersLabel,
          departmentLabel: deptName,
          actionsLabel: actions.isEmpty
              ? 'Default actions'
              : actions.join(', '),
          requiresPhysicalReceipt: map['requires_physical_receipt'] == true,
          requiresSignature: map['requires_signature'] == true,
          signaturePolicy: sigPolicy?.isNotEmpty == true ? sigPolicy : null,
          signatureEvidencePolicy: sigEvPolicy?.isNotEmpty == true
              ? sigEvPolicy
              : null,
          deadlineLabel: deadlineHours == null
              ? null
              : '$deadlineHours hour${deadlineHours == 1 ? '' : 's'}',
          enabled: map['enabled'] != false,
        ),
      );
    }
    out.sort((a, b) => a.stepOrder.compareTo(b.stepOrder));
    return out;
  }

  String _formatStepReviewers({
    required String source,
    required List<String> userIds,
    required String? roleId,
    required String? departmentName,
  }) {
    if (source == 'submitter_department_reviewers') {
      return 'Submitter\'s department reviewers';
    }
    if (source == 'department_reviewers') {
      return departmentName == null
          ? 'Department reviewers'
          : '$departmentName reviewers';
    }
    if (source == 'active_mayor') return 'Active Municipal Mayor';
    if (source == 'final_hr_reviewers') return 'HR reviewers';
    if (userIds.isNotEmpty) {
      final names = userIds
          .map((id) => resolvedNames[id])
          .whereType<String>()
          .toList();
      if (names.length == userIds.length) {
        return names.join(', ');
      }
      if (names.isNotEmpty) {
        final remaining = userIds.length - names.length;
        return '${names.join(', ')} + $remaining more';
      }
      return '${userIds.length} selected reviewer${userIds.length == 1 ? '' : 's'}';
    }
    if (roleId != null && roleId.trim().isNotEmpty) {
      return '${_roleLabel(roleId.trim())} role';
    }
    return 'Not assigned';
  }

  /// Human-readable field differences between before and after snapshots.
  List<DocuTrackerAuditChange> get changes {
    if (eventType == 'workflow_published') {
      return _workflowChanges();
    }
    if (eventType == 'step_assignees_updated') {
      return _stepAssigneeChanges();
    }

    final before = beforeState ?? const <String, dynamic>{};
    final after = afterState ?? const <String, dynamic>{};
    const hidden = {
      'id',
      'updated_at',
      'created_at',
      'signature_asset_id',
      'document_type',
    };
    final keys = <String>{...before.keys, ...after.keys}
      ..removeWhere(hidden.contains);

    // Hide redundant target ID columns when already shown in "Applies to".
    if (targetUserId != null) {
      keys.remove('user_id');
      keys.remove('employee_id');
    }
    if (targetRoleId != null) {
      keys.remove('role_id');
    }

    final out = <DocuTrackerAuditChange>[];
    for (final key in keys.toList()..sort()) {
      final oldValue = before[key];
      final newValue = after[key];
      // Skip fields that are null on both sides or unchanged.
      if (oldValue == null && newValue == null) continue;
      if (hasBeforeAndAfter && '$oldValue' == '$newValue') continue;

      final beforeLabel = beforeState == null
          ? null
          : _valueLabel(key, oldValue);
      final afterLabel = afterState == null ? null : _valueLabel(key, newValue);

      // Hide meaningless null values on single-snapshot records.
      if (!hasBeforeAndAfter) {
        final shown = afterState != null ? afterLabel : beforeLabel;
        if (shown == null || shown == '—') continue;
      }

      out.add(
        DocuTrackerAuditChange(
          field: _fieldLabel(key),
          before: beforeLabel,
          after: afterLabel,
        ),
      );
    }
    return out;
  }

  List<DocuTrackerAuditChange> _workflowChanges() {
    final before = beforeState;
    final after = afterState;
    if (after == null) return const [];

    if (before == null) {
      final out = <DocuTrackerAuditChange>[];
      final ver = workflowVersion ?? after['version'];
      if (ver != null) {
        out.add(
          DocuTrackerAuditChange(
            field: 'Workflow version',
            before: null,
            after: 'v$ver',
          ),
        );
      }
      final deadline = after['review_deadline_hours'];
      if (deadline != null) {
        out.add(
          DocuTrackerAuditChange(
            field: 'Default deadline',
            before: null,
            after: _hoursLabel(deadline),
          ),
        );
      }
      final steps = workflowSteps;
      out.add(
        DocuTrackerAuditChange(
          field: 'Total steps',
          before: null,
          after: '${steps.length} step${steps.length == 1 ? '' : 's'}',
        ),
      );
      return out;
    }

    final out = <DocuTrackerAuditChange>[];
    final prevDeadline = before['review_deadline_hours'];
    final nextDeadline = after['review_deadline_hours'];
    if ('$prevDeadline' != '$nextDeadline') {
      out.add(
        DocuTrackerAuditChange(
          field: 'Default deadline',
          before: _hoursLabel(prevDeadline),
          after: _hoursLabel(nextDeadline),
        ),
      );
    }

    final prevSteps = {for (final s in previousWorkflowSteps) s.stepOrder: s};
    final nextSteps = {for (final s in workflowSteps) s.stepOrder: s};
    final orders = <int>{...prevSteps.keys, ...nextSteps.keys}.toList()..sort();

    for (final order in orders) {
      final prev = prevSteps[order];
      final next = nextSteps[order];
      if (prev == null && next != null) {
        out.add(
          DocuTrackerAuditChange(
            field: 'Step $order added',
            before: 'Not in previous version',
            after: '${next.label} (${next.reviewersLabel})',
          ),
        );
        continue;
      }
      if (prev != null && next == null) {
        out.add(
          DocuTrackerAuditChange(
            field: 'Step $order removed',
            before: prev.label,
            after: 'Removed',
          ),
        );
        continue;
      }
      if (prev == null || next == null) continue;
      final prefix = 'Step $order';
      if (prev.label != next.label) {
        out.add(
          DocuTrackerAuditChange(
            field: '$prefix name',
            before: prev.label,
            after: next.label,
          ),
        );
      }
      if (prev.reviewersLabel != next.reviewersLabel) {
        out.add(
          DocuTrackerAuditChange(
            field: '$prefix reviewers',
            before: prev.reviewersLabel,
            after: next.reviewersLabel,
          ),
        );
      }
      if ((prev.departmentLabel ?? 'Not set') !=
          (next.departmentLabel ?? 'Not set')) {
        out.add(
          DocuTrackerAuditChange(
            field: '$prefix office',
            before: prev.departmentLabel ?? 'Not set',
            after: next.departmentLabel ?? 'Not set',
          ),
        );
      }
      if (prev.requiresPhysicalReceipt != next.requiresPhysicalReceipt) {
        out.add(
          DocuTrackerAuditChange(
            field: '$prefix paper receipt',
            before: prev.requiresPhysicalReceipt ? 'Required' : 'Not required',
            after: next.requiresPhysicalReceipt ? 'Required' : 'Not required',
          ),
        );
      }
      if (prev.signatureLabel != next.signatureLabel) {
        out.add(
          DocuTrackerAuditChange(
            field: '$prefix signature',
            before: prev.signatureLabel,
            after: next.signatureLabel,
          ),
        );
      }
      if (prev.evidenceLabel != next.evidenceLabel) {
        out.add(
          DocuTrackerAuditChange(
            field: '$prefix signing evidence',
            before: prev.evidenceLabel,
            after: next.evidenceLabel,
          ),
        );
      }
      if (prev.actionsLabel != next.actionsLabel) {
        out.add(
          DocuTrackerAuditChange(
            field: '$prefix actions',
            before: prev.actionsLabel,
            after: next.actionsLabel,
          ),
        );
      }
      if ((prev.deadlineLabel ?? 'Default') !=
          (next.deadlineLabel ?? 'Default')) {
        out.add(
          DocuTrackerAuditChange(
            field: '$prefix deadline',
            before: prev.deadlineLabel ?? 'Default',
            after: next.deadlineLabel ?? 'Default',
          ),
        );
      }
      if (prev.enabled != next.enabled) {
        out.add(
          DocuTrackerAuditChange(
            field: '$prefix status',
            before: prev.enabled ? 'Active' : 'Disabled',
            after: next.enabled ? 'Active' : 'Disabled',
          ),
        );
      }
    }

    if (out.isEmpty) {
      out.add(
        DocuTrackerAuditChange(
          field: 'Workflow version',
          before: 'v${before['version'] ?? ''}',
          after: 'v${workflowVersion ?? after['version'] ?? ''} (republished)',
        ),
      );
    }
    return out;
  }

  List<DocuTrackerAuditChange> _stepAssigneeChanges() {
    String describeAssignees(Object? raw) {
      if (raw is! List || raw.isEmpty) return 'None';
      final parts = <String>[];
      for (final item in raw) {
        if (item is! Map) continue;
        final uid = item['user_id']?.toString().trim() ?? '';
        final name = resolvedNames[uid] ?? 'Selected reviewer';
        final role = item['is_primary'] == true ? 'Primary' : 'Backup';
        parts.add('$name ($role)');
      }
      return parts.isEmpty ? 'None' : parts.join(', ');
    }

    return [
      DocuTrackerAuditChange(
        field: 'Assigned reviewers',
        before: beforeState == null
            ? null
            : describeAssignees(beforeState?['assignees']),
        after: afterState == null
            ? null
            : describeAssignees(afterState?['assignees']),
      ),
    ];
  }

  /// Plain-text audit summary suitable for copying to clipboard / reports.
  String toPlainTextSummary(String formattedWhen) {
    final buf = StringBuffer()
      ..writeln(title)
      ..writeln(summary)
      ..writeln('Changed by: $actorLabel');
    if (formattedWhen.isNotEmpty) buf.writeln('When: $formattedWhen');
    if (targetLabel != null) buf.writeln('Applies to: $targetLabel');
    if (documentType != null) {
      buf.writeln('Document type: $documentScopeLabel');
    }
    if (workflowVersion != null) {
      buf.writeln('Workflow version: v$workflowVersion');
    }
    if ((reason ?? '').trim().isNotEmpty) {
      buf.writeln('Reason: ${reason!.trim()}');
    }
    for (final change in changes) {
      if (hasBeforeAndAfter) {
        buf.writeln(
          '- ${change.field}: ${change.before ?? '—'} → ${change.after ?? 'Removed'}',
        );
      } else {
        buf.writeln(
          '- ${change.field}: ${change.after ?? change.before ?? '—'}',
        );
      }
    }
    return buf.toString().trim();
  }

  String? _stateValue(String key) {
    final value = afterState?[key] ?? beforeState?[key] ?? _firstRule()?[key];
    return value?.toString();
  }

  Map<String, dynamic>? _firstRule() {
    final rules = beforeState?['rules'];
    if (rules is List && rules.isNotEmpty && rules.first is Map) {
      return Map<String, dynamic>.from(rules.first as Map);
    }
    return null;
  }

  bool? _grantedFrom(Map<String, dynamic>? state) {
    if (state == null) return null;
    final direct = state['granted'];
    if (direct is bool) return direct;
    final rules = state['rules'];
    if (rules is List && rules.isNotEmpty && rules.first is Map) {
      final granted = (rules.first as Map)['granted'];
      if (granted is bool) return granted;
    }
    return null;
  }

  String _valueLabel(String key, Object? value) {
    if (value == null) return '—';
    final raw = value.toString().trim();
    if (raw.isEmpty) return '—';
    if (_looksLikeUuid(raw)) {
      if (resolvedNames.containsKey(raw)) return resolvedNames[raw]!;
      if (resolvedDepartments.containsKey(raw)) {
        return resolvedDepartments[raw]!;
      }
      if (raw == targetUserId && targetLabel != null) return targetLabel!;
    }
    return switch (key) {
      'granted' when value is bool => _grantedLabel(value),
      'requires_release' when value is bool =>
        value ? 'Required' : 'Not required',
      'notify_original_sender' when value is bool => value ? 'Yes' : 'No',
      'role_id' || 'escalation_target_role' => _roleLabel(raw),
      'role_key' => _signatoryRoleLabel(raw) ?? _humanize(raw),
      'slot_key' => _slotLabel(raw) ?? _humanize(raw),
      'assignment_source' => _assignmentSourceLabel(raw),
      'source_table' => _humanize(raw.replaceAll('_entries', '')),
      'action' => _actionLabel(raw),
      'document_type' => docuTrackerAuditScopeLabel(raw),
      'escalation_delay_minutes' => '$raw min',
      'review_deadline_hours' => _hoursLabel(value),
      'effective_from' || 'effective_to' => _formatIsoDate(raw),
      _ when value is bool => value ? 'Yes' : 'No',
      _ when value is List =>
        '${value.length} item${value.length == 1 ? '' : 's'}',
      _ when value is Map =>
        '${value.length} detail${value.length == 1 ? '' : 's'}',
      _ => raw,
    };
  }
}

class DocuTrackerAuditWorkflowStep {
  const DocuTrackerAuditWorkflowStep({
    required this.stepOrder,
    required this.label,
    required this.reviewersLabel,
    required this.departmentLabel,
    required this.actionsLabel,
    required this.requiresPhysicalReceipt,
    required this.requiresSignature,
    this.signaturePolicy,
    this.signatureEvidencePolicy,
    required this.deadlineLabel,
    required this.enabled,
  });

  final int stepOrder;
  final String label;
  final String reviewersLabel;
  final String? departmentLabel;
  final String actionsLabel;
  final bool requiresPhysicalReceipt;
  final bool requiresSignature;
  final String? signaturePolicy;
  final String? signatureEvidencePolicy;
  final String? deadlineLabel;
  final bool enabled;

  String get signatureLabel => switch ((signaturePolicy ?? '').toLowerCase()) {
    'none' => 'Not required',
    'in_app' => 'In-app signature',
    'physical' => 'Physical signature',
    'either' => 'Either method (in-app or physical)',
    'both' => 'Both methods (in-app + physical)',
    _ => requiresSignature ? 'Required' : 'Not required',
  };

  String get evidenceLabel =>
      switch ((signatureEvidencePolicy ?? '').toLowerCase()) {
        'optional' => 'Optional upload',
        'required' => 'Required signed evidence',
        _ => 'Not required',
      };
}

class DocuTrackerAuditChange {
  const DocuTrackerAuditChange({
    required this.field,
    required this.before,
    required this.after,
  });

  final String field;
  final String? before;
  final String? after;
}

enum DocuTrackerAuditCategory {
  access('Access rules', {'permission_saved', 'permission_reset'}),
  workflow('Workflows', {
    'workflow_published',
    'step_assignees_updated',
    'release_policy_updated',
  }),
  escalation('Escalations', {'escalation_created', 'escalation_updated'}),
  signature('Signatures', {
    'source_signer_assigned',
    'source_signed',
    'source_signature_replaced',
    'official_signatory_configured',
    'official_signatory_corrected',
  }),
  other('Other', <String>{});

  const DocuTrackerAuditCategory(this.label, this.eventTypes);

  final String label;
  final Set<String> eventTypes;

  static DocuTrackerAuditCategory forEvent(String eventType) =>
      values.firstWhere(
        (category) => category.eventTypes.contains(eventType),
        orElse: () => other,
      );
}

String docuTrackerAuditScopeLabel(String? documentType) {
  final value = documentType?.trim() ?? '';
  if (value.isEmpty) return 'DocuTracker';
  if (value == '*') return 'All document types';
  return switch (value) {
    'dtr' => 'DTR',
    'ld' => 'L&D',
    'rsp' => 'RSP',
    _ => DocumentType.fromValue(value).displayName,
  };
}

final _uuidPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
  caseSensitive: false,
);

bool _looksLikeUuid(String value) => _uuidPattern.hasMatch(value);

String _hoursLabel(Object? raw) {
  final n = num.tryParse(raw?.toString() ?? '');
  if (n == null) return raw?.toString() ?? '—';
  return '$n hour${n == 1 ? '' : 's'}';
}

String _formatIsoDate(String raw) {
  final parsed = DateTime.tryParse(raw)?.toLocal();
  if (parsed == null) return raw;
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return '${months[parsed.month - 1]} ${parsed.day}, ${parsed.year}';
}

String _roleLabel(String roleId) => switch (roleId.toLowerCase()) {
  'admin' => 'Administrator',
  'hr' || 'hr_staff' => 'HR',
  'supervisor' || 'dept_head' => 'Supervisor',
  'employee' => 'Employee',
  'mayor' => 'Mayor',
  _ => _humanize(roleId),
};

String _actionLabel(String? action) => switch (action) {
  'view' => 'View documents',
  'create' || 'create_draft' => 'Create new documents',
  'submit' => 'Submit drafts',
  'download' => 'Download files',
  'release' => 'Release approved documents',
  'receive_physical' => 'Receive paper documents',
  'report_physical_incident' => 'Report missing or damaged papers',
  'resolve_physical_incident' => 'Resolve paper delivery issues',
  'redispatch_physical' => 'Resend recovered papers',
  'reissue_physical_qr' => 'Reprint QR tracking labels',
  'view_department_custody' => 'View office paper tracker',
  'verify_signature_enrollment' => 'Verify personal signatures',
  null => 'Access',
  _ => _humanize(action),
};

String _workflowActionLabel(String action) => switch (action.toLowerCase()) {
  'approve' => 'Approve',
  'forward' => 'Forward',
  'return' => 'Return',
  'reject' => 'Reject',
  _ => _humanize(action),
};

String _grantedLabel(bool? granted) => switch (granted) {
  true => 'Allowed',
  false => 'Not allowed',
  null => 'Not set',
};

String _sourceLabel(String entityType) {
  if (entityType.startsWith('rsp')) return 'RSP';
  if (entityType.startsWith('ld')) return 'L&D';
  if (entityType.startsWith('dtr')) return 'DTR';
  return 'Source';
}

String? _slotLabel(String? slot) {
  if (slot == null || slot.trim().isEmpty) return null;
  return switch (slot.trim().toLowerCase()) {
    'prepared_by' => 'Prepared by',
    'noted_by' => 'Noted by',
    'certified_by' => 'Certified by',
    'approved_by' => 'Approved by',
    'reviewed_by' => 'Reviewed by',
    _ => _humanize(slot),
  };
}

String? _signatoryRoleLabel(String? roleKey) {
  if (roleKey == null || roleKey.trim().isEmpty) return null;
  return switch (roleKey.trim().toLowerCase()) {
    'leave_credit_certifier' => 'Leave credit certifier',
    'memo_prepared_by' => 'Memo prepared by',
    'memo_noted_by' => 'Memo noted by',
    'memo_approved_by' => 'Memo approved by',
    'municipal_mayor' => 'Municipal Mayor',
    _ => _humanize(roleKey),
  };
}

String _assignmentSourceLabel(String raw) => switch (raw.toLowerCase()) {
  'admin_recovery' => 'Admin reassignment',
  'automatic' => 'Automatic',
  'creator' => 'Document creator',
  'manual' => 'Manual selection',
  _ => _humanize(raw),
};

String _fieldLabel(String key) => switch (key) {
  'role_id' => 'Role',
  'user_id' || 'employee_id' => 'Employee',
  'assigned_signer_id' => 'Assigned signer',
  'signer_name' => 'Signer',
  'document_type' => 'Document type',
  'action' => 'Permission',
  'granted' => 'Access',
  'rules' => 'Rules',
  'assignees' => 'Reviewers',
  'version' || 'workflow_version' => 'Workflow version',
  'review_deadline_hours' => 'Default deadline',
  'requires_release' => 'Release after approval',
  'escalation_delay_minutes' => 'Escalate after',
  'escalation_target_role' => 'Escalate to role',
  'max_escalation_level' => 'Max escalation levels',
  'notify_original_sender' => 'Notify original sender',
  'department_id' => 'Department',
  'department_name' => 'Department',
  'position_title' => 'Position',
  'role_key' => 'Official role',
  'slot_key' => 'Signature slot',
  'source_table' => 'Form',
  'assignment_source' => 'Assignment method',
  'effective_from' => 'Effective from',
  'effective_to' => 'Effective until',
  _ => _humanize(key),
};

String _humanize(String value) {
  final text = value.replaceAll('_', ' ').trim();
  if (text.isEmpty) return value;
  return text[0].toUpperCase() + text.substring(1);
}
