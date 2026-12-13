import 'dart:convert';
import 'dart:typed_data';

/// Closed list of organizational verification methods supported by Migration 43.
class DocuTrackerVerificationMethod {
  const DocuTrackerVerificationMethod({
    required this.value,
    required this.label,
  });

  final String value;
  final String label;

  static const List<DocuTrackerVerificationMethod> all = [
    DocuTrackerVerificationMethod(
      value: 'in_person_id',
      label: 'Verified in person with government ID',
    ),
    DocuTrackerVerificationMethod(
      value: 'hr_signature_card',
      label: 'Compared against HR signature card on file',
    ),
    DocuTrackerVerificationMethod(
      value: 'official_id_record',
      label: 'Compared against official employee ID record',
    ),
    DocuTrackerVerificationMethod(
      value: 'department_head_attestation',
      label: 'Confirmed by Department Head attestation',
    ),
  ];

  static String labelFor(String? value) {
    for (final m in all) {
      if (m.value == value) return m.label;
    }
    return value?.trim().isNotEmpty == true ? value! : 'Verified';
  }
}

class DocuTrackerSignatureEnrollmentRecord {
  const DocuTrackerSignatureEnrollmentRecord({
    required this.id,
    required this.userId,
    required this.versionNo,
    required this.assetId,
    required this.status,
    required this.isReplacement,
    this.mimeType = 'image/png',
    this.sourceType = 'drawn',
    this.requestReason,
    this.requestedAt,
    this.verifiedByName,
    this.verifiedAt,
    this.verificationMethod,
    this.verificationRemarks,
    this.rejectedByName,
    this.rejectedAt,
    this.rejectionReason,
    this.activatedAt,
    this.supersededAt,
    this.revokedByName,
    this.revokedAt,
    this.revocationReason,
    this.employeeName,
    this.employeeDepartment,
    this.employeePosition,
    this.imageBase64,
    this.canVerifyThis = true,
  });

  final String id;
  final String userId;
  final int versionNo;
  final String assetId;
  final String status;
  final bool isReplacement;
  final String mimeType;
  final String sourceType;
  final String? requestReason;
  final DateTime? requestedAt;
  final String? verifiedByName;
  final DateTime? verifiedAt;
  final String? verificationMethod;
  final String? verificationRemarks;
  final String? rejectedByName;
  final DateTime? rejectedAt;
  final String? rejectionReason;
  final DateTime? activatedAt;
  final DateTime? supersededAt;
  final String? revokedByName;
  final DateTime? revokedAt;
  final String? revocationReason;
  final String? employeeName;
  final String? employeeDepartment;
  final String? employeePosition;
  final String? imageBase64;
  final bool canVerifyThis;

  Uint8List? get imageBytes {
    final raw = imageBase64?.trim();
    if (raw == null || raw.isEmpty) return null;
    try {
      return base64Decode(raw);
    } catch (_) {
      return null;
    }
  }

  static DateTime? _dt(dynamic value) {
    if (value == null) return null;
    return DateTime.tryParse(value.toString());
  }

  factory DocuTrackerSignatureEnrollmentRecord.fromJson(
    Map<String, dynamic> json,
  ) {
    return DocuTrackerSignatureEnrollmentRecord(
      id: json['id']?.toString() ?? '',
      userId: json['user_id']?.toString() ?? '',
      versionNo: (json['version_no'] as num?)?.toInt() ?? 1,
      assetId: json['asset_id']?.toString() ?? '',
      status: json['status']?.toString() ?? 'pending_verification',
      isReplacement: json['is_replacement'] == true,
      mimeType: json['mime_type']?.toString() ?? 'image/png',
      sourceType: json['source_type']?.toString() ?? 'drawn',
      requestReason: json['request_reason']?.toString(),
      requestedAt: _dt(json['requested_at']),
      verifiedByName: json['verified_by_name']?.toString(),
      verifiedAt: _dt(json['verified_at']),
      verificationMethod: json['verification_method']?.toString(),
      verificationRemarks: json['verification_remarks']?.toString(),
      rejectedByName: json['rejected_by_name']?.toString(),
      rejectedAt: _dt(json['rejected_at']),
      rejectionReason: json['rejection_reason']?.toString(),
      activatedAt: _dt(json['activated_at']),
      supersededAt: _dt(json['superseded_at']),
      revokedByName: json['revoked_by_name']?.toString(),
      revokedAt: _dt(json['revoked_at']),
      revocationReason: json['revocation_reason']?.toString(),
      employeeName: json['employee_name']?.toString(),
      employeeDepartment: json['employee_department']?.toString(),
      employeePosition: json['employee_position']?.toString(),
      imageBase64: json['image_base64']?.toString(),
      canVerifyThis: json['can_verify_this'] != false,
    );
  }
}

class DocuTrackerSignatureEnrollmentState {
  const DocuTrackerSignatureEnrollmentState({
    required this.schemaReady,
    required this.enforcementMode,
    required this.allowUploadedEnrollment,
    required this.status,
    required this.canVerify,
    this.active,
    this.pending,
    this.latestTerminal,
    this.history = const [],
  });

  final bool schemaReady;
  final String enforcementMode;
  final bool allowUploadedEnrollment;
  final String status;
  final bool canVerify;
  final DocuTrackerSignatureEnrollmentRecord? active;
  final DocuTrackerSignatureEnrollmentRecord? pending;
  final DocuTrackerSignatureEnrollmentRecord? latestTerminal;
  final List<DocuTrackerSignatureEnrollmentRecord> history;

  bool get hasActive => active != null;
  bool get hasPending => pending != null;
  bool get isEnforced => enforcementMode == 'enforce';

  factory DocuTrackerSignatureEnrollmentState.fromJson(
    Map<String, dynamic> json,
  ) {
    DocuTrackerSignatureEnrollmentRecord? parseOne(dynamic raw) {
      if (raw is Map) {
        return DocuTrackerSignatureEnrollmentRecord.fromJson(
          Map<String, dynamic>.from(raw),
        );
      }
      return null;
    }

    final histRaw = json['history'];
    final history = histRaw is List
        ? histRaw
              .whereType<Map>()
              .map(
                (m) => DocuTrackerSignatureEnrollmentRecord.fromJson(
                  Map<String, dynamic>.from(m),
                ),
              )
              .toList(growable: false)
        : const <DocuTrackerSignatureEnrollmentRecord>[];

    return DocuTrackerSignatureEnrollmentState(
      schemaReady: json['schema_ready'] == true,
      enforcementMode: json['enforcement_mode']?.toString() ?? 'off',
      allowUploadedEnrollment: json['allow_uploaded_enrollment'] == true,
      status: json['status']?.toString() ?? 'not_enrolled',
      canVerify: json['can_verify'] == true,
      active: parseOne(json['active']),
      pending: parseOne(json['pending']),
      latestTerminal: parseOne(json['latest_terminal']),
      history: history,
    );
  }
}
