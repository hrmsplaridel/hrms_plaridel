import 'package:hrms_plaridel/features/docutracker/models/document_classification.dart';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import 'package:hrms_plaridel/core/api/client.dart';
import 'package:hrms_plaridel/features/docutracker/data/dto/docutracker_api_result.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_transition_signature.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/escalation_config.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_history.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_notification.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_release.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_action.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_governance_audit_entry.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_oic_designation.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_enrollment.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_permission.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_effective_access_preview.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_permission_policy.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_routing_config.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_routing_record.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/models/linked_leave_workflow.dart';
import 'package:hrms_plaridel/features/docutracker/models/linked_source_document.dart';
import 'package:hrms_plaridel/features/docutracker/models/official_signatory.dart';
import 'package:hrms_plaridel/features/docutracker/models/hr_workflow_mirror.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_document_visibility.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_permission_service.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_permissions_datasource.dart';

String _apiErrorMessage(Object e) {
  if (e is DioException) {
    final data = e.response?.data;
    if (data is Map) {
      final err = data['error'];
      if (err is String && err.isNotEmpty) return err;
    }
    final code = e.response?.statusCode;
    if (code != null) return 'Request failed ($code)';
    if (e.message != null && e.message!.isNotEmpty) return e.message!;
  }
  return e.toString();
}

/// Document types owned by other HRMS modules (Leave, L&D, RSP). Their
/// DocuTracker documents are created from those modules, never manually.
const docuTrackerSourceModuleDocumentTypes = <String>{'dtr', 'ld', 'rsp'};

/// Distinct, name-sorted published types that may be created by hand.
List<DocumentType> docuTrackerManuallyCreatableTypes(
  Iterable<DocumentType> publishedTypes,
) {
  final types =
      publishedTypes
          .where(
            (type) => !docuTrackerSourceModuleDocumentTypes.contains(
              type.value.trim().toLowerCase(),
            ),
          )
          .toSet()
          .toList()
        ..sort(
          (a, b) => a.displayName.toLowerCase().compareTo(
            b.displayName.toLowerCase(),
          ),
        );
  return types;
}

class DocuTrackerRequestException implements Exception {
  const DocuTrackerRequestException(this.message, {this.statusCode, this.code});

  final String message;
  final int? statusCode;
  final String? code;

  bool get isForbidden =>
      statusCode == 403 || (code?.toUpperCase() == 'FORBIDDEN');

  @override
  String toString() => message;
}

Never _throwRequestError(Object error) {
  int? statusCode;
  String? code;
  if (error is DioException) {
    statusCode = error.response?.statusCode;
    final data = error.response?.data;
    if (data is Map && data['code'] is String) {
      code = data['code'] as String;
    }
  }
  throw DocuTrackerRequestException(
    _apiErrorMessage(error),
    statusCode: statusCode,
    code: code,
  );
}

String _isoDate(DateTime value) =>
    '${value.year.toString().padLeft(4, '0')}-'
    '${value.month.toString().padLeft(2, '0')}-'
    '${value.day.toString().padLeft(2, '0')}';

/// DocuTracker data via HRMS PostgreSQL API (replaces Supabase client).
class DocuTrackerRepository implements DocuTrackerPermissionsDataSource {
  DocuTrackerRepository._() {
    _permissionService = DocuTrackerPermissionService(this);
  }
  static final DocuTrackerRepository instance = DocuTrackerRepository._();

  static const _base = '/api/docutracker';

  late final DocuTrackerPermissionService _permissionService;

  static const _creatableTypesTtl = Duration(minutes: 5);
  Future<List<DocumentType>>? _creatableTypesFuture;
  DateTime? _creatableTypesAt;

  void _invalidatePermissionCaches() {
    _permissionService.clearCache();
    _creatableTypesFuture = null;
  }

  /// Drops caches bound to the signed-in user; call on login/logout.
  void clearSessionCaches() => _invalidatePermissionCaches();

  Future<List<OfficialSignatoryPeriod>> listOfficialSignatories() async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/official-signatories',
      );
      final items = response.data?['items'];
      if (items is! List) return const [];
      return items
          .whereType<Map>()
          .map(
            (item) => OfficialSignatoryPeriod.fromJson(
              Map<String, dynamic>.from(item),
            ),
          )
          .toList(growable: false);
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  /// Read-only memorandum resolution. This does not save a configuration.
  Future<DocuTrackerMemoSignatories?> getMemorandumSignatoryResolution() async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/official-signatories/memorandum',
      );
      return DocuTrackerMemoSignatories.fromJson(response.data);
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<AutomaticMayorSignatory?> getAutomaticMayorSignatory() async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/official-signatories/automatic-mayor',
      );
      final mayor = response.data?['mayor'];
      if (mayor is! Map) return null;
      return AutomaticMayorSignatory.fromJson(Map<String, dynamic>.from(mayor));
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<OfficialSignatoryPeriod> configureOfficialSignatory({
    required String roleKey,
    required String employeeId,
    required DateTime effectiveFrom,
    DateTime? effectiveTo,
    String? remarks,
  }) async {
    try {
      final response = await ApiClient.instance.put<Map<String, dynamic>>(
        '$_base/official-signatories/${Uri.encodeComponent(roleKey)}',
        data: {
          'employee_id': employeeId,
          'effective_from': _isoDate(effectiveFrom),
          if (effectiveTo != null) 'effective_to': _isoDate(effectiveTo),
          if (remarks != null && remarks.trim().isNotEmpty)
            'remarks': remarks.trim(),
        },
      );
      final data = response.data;
      if (data == null) throw Exception('The saved official is unavailable.');
      return OfficialSignatoryPeriod.fromJson(data);
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  /// Admin backfill: fill empty automatic RSP/L&D signature slots on existing forms.
  /// Does not override already assigned or signed slots.
  /// [sourceModule] may be `rsp`, `ld`, or null for both.
  Future<Map<String, dynamic>> reResolveSourceSignatureAssignments({
    String? sourceModule,
  }) async {
    try {
      final module = sourceModule?.trim().toLowerCase() ?? '';
      final path = module.isEmpty
          ? '$_base/sources/signature-assignments/re-resolve'
          : '$_base/sources/${Uri.encodeComponent(module)}/signature-assignments/re-resolve';
      final response = await ApiClient.instance.post<Map<String, dynamic>>(
        path,
      );
      return response.data ?? const <String, dynamic>{};
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<DocuTrackerLinkedSourceDocument>>
  getLinkedSourceDocument({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
  }) async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/sources/${Uri.encodeComponent(sourceModule)}/'
        '${Uri.encodeComponent(sourceTable)}/'
        '${Uri.encodeComponent(sourceRecordId)}',
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('The source document is unavailable');
      }
      return DocuTrackerSuccess(DocuTrackerLinkedSourceDocument.fromJson(data));
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<List<DocuTrackerGovernanceAuditEntry>> listGovernanceAudit({
    String? documentType,
    String? eventType,
    String? actorId,
    String? targetUserId,
    String? targetRoleId,
    String? search,
    DateTime? from,
    DateTime? to,
    int limit = 50,
    int offset = 0,
  }) async {
    try {
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/governance-audit',
        queryParameters: {
          if (targetUserId != null && targetUserId.trim().isNotEmpty)
            'target_user_id': targetUserId.trim(),
          if (targetRoleId != null && targetRoleId.trim().isNotEmpty)
            'target_role_id': targetRoleId.trim(),
          if (documentType != null && documentType.trim().isNotEmpty)
            'document_type': documentType.trim(),
          if (eventType != null && eventType.trim().isNotEmpty)
            'event_type': eventType.trim(),
          if (actorId != null && actorId.trim().isNotEmpty)
            'actor_id': actorId.trim(),
          if (search != null && search.trim().isNotEmpty) 'q': search.trim(),
          if (from != null) 'from': from.toUtc().toIso8601String(),
          if (to != null) 'to': to.toUtc().toIso8601String(),
          'limit': limit.clamp(1, 200),
          'offset': offset < 0 ? 0 : offset,
        },
      );
      return (res.data ?? const [])
          .whereType<Map>()
          .map(
            (row) => DocuTrackerGovernanceAuditEntry.fromJson(
              Map<String, dynamic>.from(row),
            ),
          )
          .toList();
    } catch (e) {
      throw Exception(_apiErrorMessage(e));
    }
  }

  /// The published workflow for one document version.
  /// A response for a different version is ignored.
  Future<DocumentRoutingConfig?> getRoutingConfigVersion({
    required String documentType,
    required int version,
  }) async {
    try {
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/routing-configs',
        queryParameters: {'document_type': documentType, 'version': '$version'},
      );
      final rows = (res.data ?? const [])
          .whereType<Map>()
          .map(
            (row) =>
                DocumentRoutingConfig.fromJson(Map<String, dynamic>.from(row)),
          )
          .where(
            (config) =>
                config.version == version &&
                config.documentType.value == documentType,
          )
          .toList();
      return rows.isEmpty ? null : rows.first;
    } catch (error) {
      _throwRequestError(error);
    }
  }

  Future<List<DocumentRoutingConfig>> getRoutingConfigs() async {
    final published = await _getPublishedRoutingConfigs();
    return published.isEmpty ? DocumentRoutingConfig.defaults : published;
  }

  Future<List<DocumentRoutingConfig>> _getPublishedRoutingConfigs() async {
    try {
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/routing-configs',
      );
      return (res.data ?? const [])
          .map(
            (e) => DocumentRoutingConfig.fromJson(
              Map<String, dynamic>.from(e as Map),
            ),
          )
          .toList();
    } catch (error) {
      _throwRequestError(error);
    }
  }

  Future<DocuTrackerReleaseOptions> getReleaseOptions(String documentId) async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/documents/${Uri.encodeComponent(documentId)}/release-options',
      );
      return DocuTrackerReleaseOptions.fromJson(response.data ?? const {});
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  /// Releases an approved document to one department. A repeat of the same
  /// release succeeds without side effects; another department is refused.
  Future<DocuTrackerResult<DocuTrackerDocument>> releaseDocument({
    required String documentId,
    required String departmentId,
    String? remarks,
    String? idempotencyKey,
  }) async {
    try {
      final response = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/documents/${Uri.encodeComponent(documentId)}/release',
        data: {
          'department_id': departmentId,
          if (remarks != null && remarks.trim().isNotEmpty)
            'remarks': remarks.trim(),
          if (idempotencyKey != null) 'idempotency_key': idempotencyKey,
        },
      );
      final document = response.data?['document'];
      if (document is! Map) {
        return const DocuTrackerFailure('The released document is unavailable');
      }
      return DocuTrackerSuccess(
        DocuTrackerDocument.fromJson(Map<String, dynamic>.from(document)),
      );
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<List<DocuTrackerReleasePolicy>> getReleasePolicies() async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/release-policies',
      );
      final policies = response.data?['policies'];
      if (policies is! List) return const [];
      return policies
          .whereType<Map>()
          .map(
            (item) => DocuTrackerReleasePolicy.fromJson(
              Map<String, dynamic>.from(item),
            ),
          )
          .toList(growable: false);
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<DocuTrackerReleasePolicy>> setReleasePolicy({
    required String documentType,
    required bool requiresRelease,
  }) async {
    try {
      final response = await ApiClient.instance.put<Map<String, dynamic>>(
        '$_base/release-policies/${Uri.encodeComponent(documentType)}',
        data: {'requires_release': requiresRelease},
      );
      return DocuTrackerSuccess(
        DocuTrackerReleasePolicy.fromJson(response.data ?? const {}),
      );
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<LinkedLeaveWorkflow> getLinkedLeaveWorkflow(
    String leaveRequestId,
  ) async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/sources/dtr/leave_requests/'
        '${Uri.encodeComponent(leaveRequestId)}/workflow',
      );
      return LinkedLeaveWorkflow.fromJson(response.data ?? const {});
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<LinkedLeaveWorkflow> getLinkedLocatorWorkflow(String locatorId) async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/sources/dtr/locator_slips/${Uri.encodeComponent(locatorId)}/workflow',
      );
      return LinkedLeaveWorkflow.fromJson(response.data ?? const {});
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<List<HrWorkflowMirror>> listHrWorkflowMirrors() async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/hr-workflow-mirrors',
      );
      final workflows = response.data?['workflows'];
      if (workflows is! List) return const [];
      return workflows
          .whereType<Map>()
          .map(
            (item) =>
                HrWorkflowMirror.fromJson(Map<String, dynamic>.from(item)),
          )
          .toList(growable: false);
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<int>> saveRoutingConfig(
    DocumentRoutingConfig config,
  ) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/routing-configs',
        data: config.toJson(),
      );
      _creatableTypesFuture = null;
      final row = res.data;
      final version = (row?['version'] as num?)?.toInt() ?? config.version + 1;
      return DocuTrackerSuccess(version);
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerResult<List<EscalationConfig>>> listEscalationConfigs({
    String? documentType,
    String? departmentId,
  }) async {
    try {
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/escalation-configs',
        queryParameters: {
          if (documentType != null && documentType.isNotEmpty)
            'document_type': documentType,
          if (departmentId != null && departmentId.isNotEmpty)
            'department_id': departmentId,
        },
      );
      final list = res.data ?? [];
      return DocuTrackerSuccess(
        list
            .map(
              (e) => EscalationConfig.fromJson(
                Map<String, dynamic>.from(e as Map),
              ),
            )
            .toList(),
      );
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerResult<EscalationConfig>> createEscalationConfig(
    EscalationConfig config,
  ) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/escalation-configs',
        data: config.toJson(),
      );
      final row = res.data;
      if (row == null) {
        return DocuTrackerFailure<EscalationConfig>(
          'Empty response from server',
        );
      }
      return DocuTrackerSuccess(EscalationConfig.fromJson(row));
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerResult<EscalationConfig>> updateEscalationConfig(
    EscalationConfig config,
  ) async {
    final id = config.id;
    if (id == null || id.isEmpty) {
      return DocuTrackerFailure<EscalationConfig>('Config id is required');
    }
    try {
      final res = await ApiClient.instance.patch<Map<String, dynamic>>(
        '$_base/escalation-configs/$id',
        data: config.toJson(),
      );
      final row = res.data;
      if (row == null) {
        return DocuTrackerFailure<EscalationConfig>(
          'Empty response from server',
        );
      }
      return DocuTrackerSuccess(EscalationConfig.fromJson(row));
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerResult<List<DocuTrackerDocument>>> listDocumentsForUser({
    required String userId,
    String? userRoleId,
    String? userDepartmentId,
    String? userOfficeId,
    String? createdBy,
    String? documentType,
    DocumentStatus? status,
    int? limit,
  }) async {
    try {
      final qp = <String, dynamic>{
        if (documentType != null && documentType.isNotEmpty)
          'type': documentType,
        if (status != null) 'status': status.value,
        if (createdBy != null && createdBy.isNotEmpty) 'createdBy': createdBy,
        if (limit != null) 'limit': limit,
      };
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/documents',
        queryParameters: qp,
      );
      final list = res.data ?? [];
      final mapped = list
          .map(
            (e) => DocuTrackerDocument.fromJson(
              Map<String, dynamic>.from(e as Map),
            ),
          )
          .toList();
      return DocuTrackerSuccess(mapped);
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerResult<List<DocuTrackerDocument>>> listAllDocuments({
    String? documentType,
    DocumentStatus? status,
    int? limit,
  }) async {
    try {
      final qp = <String, dynamic>{
        if (documentType != null && documentType.isNotEmpty)
          'type': documentType,
        if (status != null) 'status': status.value,
        if (limit != null) 'limit': limit,
      };
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/documents',
        queryParameters: qp,
      );
      final list = res.data ?? [];
      final mapped = list
          .map(
            (e) => DocuTrackerDocument.fromJson(
              Map<String, dynamic>.from(e as Map),
            ),
          )
          .toList();
      return DocuTrackerSuccess(mapped);
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  /// Departments whose submitted documents the signed-in user may view
  /// (as Department Head or backup reviewer). Empty when they review none.
  Future<List<({String id, String name})>> listReviewedDepartments() async {
    try {
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/reviewed-departments',
      );
      return (res.data ?? [])
          .whereType<Map>()
          .map(
            (e) => (
              id: e['id']?.toString() ?? '',
              name: e['name']?.toString() ?? '',
            ),
          )
          .where((d) => d.id.isNotEmpty)
          .toList();
    } catch (_) {
      return const [];
    }
  }

  /// Submitted documents that originated from departments the user reviews.
  Future<DocuTrackerResult<List<DocuTrackerDocument>>> listDepartmentQueue({
    int? limit,
  }) async {
    try {
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/documents',
        queryParameters: {
          'scope': 'department',
          if (limit != null) 'limit': limit,
        },
      );
      return DocuTrackerSuccess(
        (res.data ?? [])
            .map(
              (e) => DocuTrackerDocument.fromJson(
                Map<String, dynamic>.from(e as Map),
              ),
            )
            .toList(),
      );
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  /// Admin recovery. The body is only the current reviewer and the reason.
  Future<DocuTrackerResult<DocuTrackerDocument>> recoverDocumentAssignment({
    required String documentId,
    required String currentHolderId,
    required String remarks,
  }) async {
    try {
      final res = await ApiClient.instance.patch<Map<String, dynamic>>(
        '$_base/documents/$documentId',
        data: {'current_holder_id': currentHolderId, 'remarks': remarks},
      );
      final data = res.data;
      if (data == null) {
        return const DocuTrackerFailure('The assignment was not recovered');
      }
      return DocuTrackerSuccess(DocuTrackerDocument.fromJson(data));
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  /// Admin-only read of the reviewers the current step can be reassigned to.
  Future<DocuTrackerResult<Map<String, dynamic>>> getRecoveryCandidates(
    String documentId,
  ) async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/documents/$documentId/recovery-candidates',
      );
      return DocuTrackerSuccess(res.data ?? const {});
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<List<DocuTrackerDocument>> listDocumentOperations() async {
    final response = await ApiClient.instance.get<List<dynamic>>(
      '$_base/document-operations',
    );
    return (response.data ?? const [])
        .whereType<Map>()
        .map(
          (row) => DocuTrackerDocument.fromJson(Map<String, dynamic>.from(row)),
        )
        .toList();
  }

  Future<DocuTrackerResult<DocuTrackerDocument>> getDocument(String id) async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/documents/$id',
      );
      final doc = res.data?['document'];
      if (doc is! Map) {
        return DocuTrackerFailure<DocuTrackerDocument>('Document not found');
      }
      return DocuTrackerSuccess(
        DocuTrackerDocument.fromJson(Map<String, dynamic>.from(doc)),
      );
    } catch (e) {
      return DocuTrackerFailure(
        _apiErrorMessage(e),
        statusCode: e is DioException ? e.response?.statusCode : null,
      );
    }
  }

  Future<
    ({
      List<DocumentRoutingRecord> routing,
      bool? typeRequiresRelease,
      DocuTrackerViewerOicContext? viewerOicContext,
      DocuTrackerDocument? document,
      bool accessDenied,
    })
  >
  getDocumentRoutingView(String id) async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/documents/$id',
      );
      final routing = res.data?['routing'];
      final document = res.data?['document'];
      final rawViewerOic = res.data?['viewer_oic_context'];
      final viewerOicContext = rawViewerOic is Map
          ? DocuTrackerViewerOicContext.fromJson(
              Map<String, dynamic>.from(rawViewerOic),
            )
          : null;
      final authorizedDocument = document is Map
          ? DocuTrackerDocument.fromJson(Map<String, dynamic>.from(document))
          : null;
      bool? typeRequiresRelease;
      if (document is Map && document.containsKey('type_requires_release')) {
        typeRequiresRelease = document['type_requires_release'] == true;
      }
      if (routing is! List) {
        return (
          routing: const <DocumentRoutingRecord>[],
          typeRequiresRelease: typeRequiresRelease,
          viewerOicContext: viewerOicContext,
          document: authorizedDocument,
          accessDenied: false,
        );
      }
      return (
        routing: routing
            .map(
              (e) => DocumentRoutingRecord.fromJson(
                Map<String, dynamic>.from(e as Map),
              ),
            )
            .toList(),
        typeRequiresRelease: typeRequiresRelease,
        viewerOicContext: viewerOicContext,
        document: authorizedDocument,
        accessDenied: false,
      );
    } catch (error) {
      return (
        routing: const <DocumentRoutingRecord>[],
        typeRequiresRelease: null,
        viewerOicContext: null,
        document: null,
        accessDenied:
            error is DioException &&
            const {401, 403, 404}.contains(error.response?.statusCode),
      );
    }
  }

  Future<List<DocumentRoutingRecord>> getDocumentRoutingRecords(
    String id,
  ) async {
    final view = await getDocumentRoutingView(id);
    return view.routing;
  }

  /// Updates draft document text fields (title / description). Workflow fields
  /// are rejected by the server.
  Future<DocuTrackerResult<DocuTrackerDocument>> updateDocumentMetadata({
    required String documentId,
    String? title,
    String? description,
    DocumentClassification? classification,
    String? classificationReason,
  }) async {
    try {
      final data = <String, dynamic>{
        if (classification != null)
          'confidentiality_level': classification.name,
        if (classificationReason != null)
          'classification_reason': classificationReason,
        if (title != null) 'title': title,
        if (description != null) 'description': description,
      };
      if (data.isEmpty) {
        return const DocuTrackerFailure('No editable fields provided');
      }
      final res = await ApiClient.instance.put<Map<String, dynamic>>(
        '$_base/documents/$documentId',
        data: data,
      );
      final row = res.data;
      if (row == null) {
        return const DocuTrackerFailure('Empty response from server');
      }
      return DocuTrackerSuccess(DocuTrackerDocument.fromJson(row));
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  /// Printed-form background PDF for a document the viewer can open.
  Future<DocuTrackerResult<Uint8List>> getDocumentPrintBackground(
    String documentId,
  ) async {
    try {
      final res = await ApiClient.instance.get<List<int>>(
        '$_base/print/documents/${Uri.encodeComponent(documentId)}/background',
        options: Options(responseType: ResponseType.bytes),
      );
      final bytes = res.data;
      if (bytes == null || bytes.isEmpty) {
        return const DocuTrackerFailure('No background uploaded');
      }
      return DocuTrackerSuccess(Uint8List.fromList(bytes));
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerResult<DocuTrackerDocument>> createDocument(
    DocuTrackerDocument doc,
  ) async {
    try {
      final payload = Map<String, dynamic>.from(doc.toJson())
        ..remove('id')
        ..remove('creator_name')
        ..remove('assignee_name')
        ..remove('created_at')
        ..remove('updated_at');
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/documents',
        data: payload,
      );
      final row = res.data;
      if (row == null) {
        return DocuTrackerFailure<DocuTrackerDocument>(
          'Empty response from server',
        );
      }
      return DocuTrackerSuccess(DocuTrackerDocument.fromJson(row));
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<Map<String, dynamic>> getRegistrationContext() async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/registration-context',
    );
    return Map<String, dynamic>.from(res.data ?? const <String, dynamic>{});
  }

  Future<Map<String, dynamic>> checkDuplicateOfficialNumber({
    required String officialDocumentNumber,
    String? documentType,
  }) async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/documents/check-duplicate',
      queryParameters: <String, dynamic>{
        'official_document_number': officialDocumentNumber.trim(),
        if (documentType != null && documentType.trim().isNotEmpty)
          'document_type': documentType.trim(),
      },
    );
    return Map<String, dynamic>.from(res.data ?? const <String, dynamic>{});
  }

  Future<Map<String, dynamic>> findPhysicalRegistrationMatches({
    required String title,
    required String reference,
    String? documentType,
  }) async {
    final res = await ApiClient.instance.post<Map<String, dynamic>>(
      '$_base/documents/physical-registration/matches',
      data: {
        'title': title,
        'official_document_number': reference,
        if (documentType != null) 'document_type': documentType,
      },
    );
    return res.data ?? const {};
  }

  Future<
    ({
      String? type,
      String? title,
      String? reference,
      String? date,
      String? office,
    })?
  >
  scanPhysicalRegistration({
    required String documentType,
    required List<int> bytes,
    required String name,
  }) async {
    final res = await ApiClient.instance.post<Map<String, dynamic>>(
      '$_base/documents/physical-registration/scan',
      queryParameters: {'document_type': documentType},
      options: Options(receiveTimeout: const Duration(minutes: 5)),
      data: FormData.fromMap({
        'file': MultipartFile.fromBytes(bytes, filename: name),
      }),
    );
    final suggestions = res.data?['suggestions'] as Map<String, dynamic>?;
    if (suggestions == null) return null;
    return (
      type: suggestions['document_type'] as String?,
      title: suggestions['title'] as String?,
      reference: suggestions['official_document_number'] as String?,
      date: suggestions['original_document_date'] as String?,
      office: suggestions['originating_office'] as String?,
    );
  }

  Future<String?> lookupPhysicalTracking(String tracking) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/documents/physical-tracking/lookup',
        data: {'tracking': tracking},
      );
      return res.data?['id'] as String?;
    } on DioException catch (error) {
      if (error.response?.statusCode == 404) return null;
      rethrow;
    }
  }

  Future<({String reference, String payload})> loadPhysicalTrackingLabel(
    String documentId,
  ) async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/documents/${Uri.encodeComponent(documentId)}/physical-tracking/label',
    );
    return (
      reference: res.data!['tracking_reference'] as String,
      payload: res.data!['qr_payload'] as String,
    );
  }

  Future<DocuTrackerResult<DocuTrackerDocument>> registerExistingDocument({
    required String documentType,
    required String title,
    required String documentFormat,
    required bool registrationAcknowledged,
    required String idempotencyKey,
    DocumentClassification classification = DocumentClassification.internal,
    String? officialDocumentNumber,
    String? description,
    String? originalDocumentDate,
    int? physicalPageCount,
    String? physicalCondition,
    String? physicalConditionNotes,
    String? supportingAttachmentsSummary,
    List<int>? fileBytes,
    String? fileName,
  }) async {
    try {
      final fields = <String, dynamic>{
        'document_type': documentType,
        'title': title.trim(),
        'document_format': documentFormat,
        'confidentiality_level': classification.name,
        'registration_acknowledged': registrationAcknowledged,
        'idempotency_key': idempotencyKey,
        if (officialDocumentNumber != null &&
            officialDocumentNumber.trim().isNotEmpty)
          'official_document_number': officialDocumentNumber.trim(),
        if (description != null && description.trim().isNotEmpty)
          'description': description.trim(),
        if (originalDocumentDate != null &&
            originalDocumentDate.trim().isNotEmpty)
          'original_document_date': originalDocumentDate.trim(),
        if (physicalPageCount != null) 'physical_page_count': physicalPageCount,
        if (physicalCondition != null && physicalCondition.trim().isNotEmpty)
          'physical_condition': physicalCondition.trim(),
        if (physicalConditionNotes != null &&
            physicalConditionNotes.trim().isNotEmpty)
          'physical_condition_notes': physicalConditionNotes.trim(),
        if (supportingAttachmentsSummary != null &&
            supportingAttachmentsSummary.trim().isNotEmpty)
          'supporting_attachments_summary': supportingAttachmentsSummary.trim(),
      };

      final dynamic requestBody;
      if (fileBytes != null && fileName != null && fileName.trim().isNotEmpty) {
        final formMap = <String, dynamic>{
          for (final entry in fields.entries) entry.key: entry.value.toString(),
          'file': MultipartFile.fromBytes(fileBytes, filename: fileName.trim()),
        };
        requestBody = FormData.fromMap(formMap);
      } else {
        requestBody = fields;
      }

      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/documents/register',
        data: requestBody,
      );
      final row = res.data;
      if (row == null) {
        return const DocuTrackerFailure<DocuTrackerDocument>(
          'Empty response from server',
        );
      }
      return DocuTrackerSuccess(DocuTrackerDocument.fromJson(row));
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerResult<bool>> deleteDocument(String documentId) async {
    try {
      await ApiClient.instance.delete<Map<String, dynamic>>(
        '$_base/documents/$documentId',
      );
      return const DocuTrackerSuccess(true);
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerResult<DocuTrackerDocumentBuilderData>> getDocumentBuilder(
    String documentId,
  ) async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/documents/$documentId/builder',
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('Document builder data is unavailable');
      }
      return DocuTrackerSuccess(DocuTrackerDocumentBuilderData.fromJson(data));
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<DocuTrackerDocumentBuilderData>>
  saveDocumentBuilder({
    required String documentId,
    required List<DocuTrackerDocumentPage> pages,
    required List<DocuTrackerSignatureField> signatureFields,
    required int revision,
  }) async {
    try {
      final response = await ApiClient.instance.put<Map<String, dynamic>>(
        '$_base/documents/$documentId/builder',
        data: <String, dynamic>{
          'pages': pages.map((page) => page.toJson()).toList(growable: false),
          'signature_fields': signatureFields
              .map((field) => field.toLayoutJson())
              .toList(growable: false),
          'revision': revision,
        },
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('The document layout was not saved');
      }
      return DocuTrackerSuccess(DocuTrackerDocumentBuilderData.fromJson(data));
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<List<DocuTrackerSignatureAsset>>>
  listSavedSignatureAssets() async {
    try {
      final response = await ApiClient.instance.get<List<dynamic>>(
        '$_base/signature-assets',
      );
      final assets = (response.data ?? const <dynamic>[])
          .whereType<Map>()
          .map(
            (item) => DocuTrackerSignatureAsset.fromJson(
              Map<String, dynamic>.from(item),
            ),
          )
          .toList(growable: false);
      return DocuTrackerSuccess(assets);
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<DocuTrackerSignatureAsset>> createSignatureAsset({
    required Uint8List imageBytes,
    required String mimeType,
    required String sourceType,
    String? displayName,
    bool saveForReuse = false,
  }) async {
    try {
      final response = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/signature-assets',
        data: <String, dynamic>{
          'image_base64': base64Encode(imageBytes),
          'mime_type': mimeType,
          'source_type': sourceType,
          if (displayName != null) 'display_name': displayName,
          'is_saved': saveForReuse,
        },
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('The signature was not saved');
      }
      return DocuTrackerSuccess(DocuTrackerSignatureAsset.fromJson(data));
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<DocuTrackerSignatureAsset>>
  renameSavedSignatureAsset({
    required String assetId,
    required String displayName,
  }) async {
    try {
      final response = await ApiClient.instance.patch<Map<String, dynamic>>(
        '$_base/signature-assets/${Uri.encodeComponent(assetId)}',
        data: <String, dynamic>{'display_name': displayName},
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('The signature was not renamed');
      }
      return DocuTrackerSuccess(DocuTrackerSignatureAsset.fromJson(data));
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<void>> removeSavedSignatureAsset(
    String assetId,
  ) async {
    try {
      await ApiClient.instance.delete(
        '$_base/signature-assets/${Uri.encodeComponent(assetId)}',
      );
      return const DocuTrackerSuccess<void>(null);
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  String _sourceSignaturePath({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
  }) {
    final module = Uri.encodeComponent(sourceModule);
    final table = Uri.encodeComponent(sourceTable);
    final recordId = Uri.encodeComponent(sourceRecordId);
    return '$_base/sources/$module/$table/$recordId/signatures';
  }

  Future<DocuTrackerResult<DocuTrackerSourceSignatureBundle>>
  getSourceSignatures({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
  }) async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        _sourceSignaturePath(
          sourceModule: sourceModule,
          sourceTable: sourceTable,
          sourceRecordId: sourceRecordId,
        ),
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure(
          'The linked document signatures could not be loaded',
        );
      }
      return DocuTrackerSuccess(
        DocuTrackerSourceSignatureBundle.fromJson(data),
      );
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<List<DocuTrackerRspSignatureRequest>>>
  getSourceSignatureRequests({required String sourceModule}) async {
    try {
      final module = Uri.encodeComponent(sourceModule);
      final response = await ApiClient.instance.get<List<dynamic>>(
        '$_base/sources/$module/signature-requests',
      );
      final data = response.data ?? const <dynamic>[];
      return DocuTrackerSuccess(
        data
            .whereType<Map>()
            .map(
              (item) => DocuTrackerRspSignatureRequest.fromJson(
                Map<String, dynamic>.from(item),
              ),
            )
            .toList(growable: false),
      );
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<List<DocuTrackerRspSignatureRequest>>>
  getRspSignatureRequests() => getSourceSignatureRequests(sourceModule: 'rsp');

  Future<DocuTrackerResult<DocuTrackerSourceSignatureBundle>>
  signSourceSignature({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
    required String slotKey,
    String? signatureAssetId,
    Uint8List? imageBytes,
    String mimeType = 'image/png',
    String sourceType = 'drawn',
    bool saveForReuse = false,
  }) async {
    try {
      final response = await ApiClient.instance.post<Map<String, dynamic>>(
        '${_sourceSignaturePath(sourceModule: sourceModule, sourceTable: sourceTable, sourceRecordId: sourceRecordId)}/${Uri.encodeComponent(slotKey)}/sign',
        data: <String, dynamic>{
          if (signatureAssetId != null)
            'signature_asset_id': signatureAssetId
          else ...<String, dynamic>{
            'image_base64': base64Encode(imageBytes ?? Uint8List(0)),
            'mime_type': mimeType,
            'source_type': sourceType,
            'is_saved': saveForReuse,
          },
        },
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('The form was not signed');
      }
      return DocuTrackerSuccess(
        DocuTrackerSourceSignatureBundle.fromJson(data),
      );
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<DocuTrackerSourceSignatureBundle>>
  assignSourceSignature({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
    required String slotKey,
    required String assignedSignerId,
    String? recoveryRemarks,
  }) async {
    try {
      final response = await ApiClient.instance.put<Map<String, dynamic>>(
        '${_sourceSignaturePath(sourceModule: sourceModule, sourceTable: sourceTable, sourceRecordId: sourceRecordId)}/${Uri.encodeComponent(slotKey)}/assignment',
        data: <String, dynamic>{
          'assigned_signer_id': assignedSignerId,
          if (recoveryRemarks != null && recoveryRemarks.trim().isNotEmpty)
            'recovery_remarks': recoveryRemarks.trim(),
        },
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('The signer was not assigned');
      }
      return DocuTrackerSuccess(
        DocuTrackerSourceSignatureBundle.fromJson(data),
      );
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<DocuTrackerSourceSignatureBundle>>
  signSourceApplicant({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
    String? signatureAssetId,
    Uint8List? imageBytes,
    String mimeType = 'image/png',
    String sourceType = 'drawn',
    bool saveForReuse = false,
  }) {
    return signSourceSignature(
      sourceModule: sourceModule,
      sourceTable: sourceTable,
      sourceRecordId: sourceRecordId,
      slotKey: 'applicant',
      signatureAssetId: signatureAssetId,
      imageBytes: imageBytes,
      mimeType: mimeType,
      sourceType: sourceType,
      saveForReuse: saveForReuse,
    );
  }

  Future<DocuTrackerResult<DocuTrackerDocumentBuilderData>> signDocumentField({
    required String documentId,
    required String fieldId,
    String? signatureAssetId,
    Uint8List? imageBytes,
    String mimeType = 'image/png',
    String sourceType = 'drawn',
    bool saveForReuse = false,
  }) async {
    try {
      final response = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/documents/$documentId/signature-fields/$fieldId/sign',
        data: <String, dynamic>{
          if (signatureAssetId != null)
            'signature_asset_id': signatureAssetId
          else ...<String, dynamic>{
            'image_base64': base64Encode(imageBytes ?? Uint8List(0)),
            'mime_type': mimeType,
            'source_type': sourceType,
            'is_saved': saveForReuse,
          },
        },
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('The document was not signed');
      }
      return DocuTrackerSuccess(DocuTrackerDocumentBuilderData.fromJson(data));
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<DocuTrackerDocumentBuilderData>>
  addOwnSignatureField({
    required String documentId,
    required int pageNumber,
    required double x,
    required double y,
    required double width,
    required double height,
    String? label,
    String? signatureAssetId,
    Uint8List? imageBytes,
    String mimeType = 'image/png',
    String sourceType = 'drawn',
    bool saveForReuse = false,
    String? supplementalOriginalFieldId,
  }) async {
    try {
      final response = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/documents/$documentId/signature-fields/own',
        data: <String, dynamic>{
          if (supplementalOriginalFieldId != null)
            'supplemental_original_field_id': supplementalOriginalFieldId,
          'page_number': pageNumber,
          'position_x': x,
          'position_y': y,
          'width': width,
          'height': height,
          if (label != null) 'label': label,
          if (signatureAssetId != null)
            'signature_asset_id': signatureAssetId
          else ...<String, dynamic>{
            'image_base64': base64Encode(imageBytes ?? Uint8List(0)),
            'mime_type': mimeType,
            'source_type': sourceType,
            'is_saved': saveForReuse,
          },
        },
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('Your signature was not added');
      }
      return DocuTrackerSuccess(DocuTrackerDocumentBuilderData.fromJson(data));
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerResult<DocuTrackerDocumentBuilderData>>
  moveSignedDocumentField({
    required String documentId,
    required String fieldId,
    required double x,
    required double y,
  }) async {
    try {
      final response = await ApiClient.instance.patch<Map<String, dynamic>>(
        '$_base/documents/$documentId/signature-fields/$fieldId/position',
        data: <String, dynamic>{'position_x': x, 'position_y': y},
      );
      final data = response.data;
      if (data == null) {
        return const DocuTrackerFailure('The signature position was not saved');
      }
      return DocuTrackerSuccess(DocuTrackerDocumentBuilderData.fromJson(data));
    } catch (error) {
      return DocuTrackerFailure(_apiErrorMessage(error));
    }
  }

  Future<List<DocumentHistoryEntry>> listDocumentHistory(
    String documentId,
  ) async {
    try {
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/documents/$documentId/history',
      );
      final list = res.data ?? [];
      return list
          .map(
            (e) => DocumentHistoryEntry.fromJson(
              Map<String, dynamic>.from(e as Map),
            ),
          )
          .toList();
    } catch (error) {
      _throwRequestError(error);
    }
  }

  /// History page. The endpoint returns either a JSON array of every event
  /// or `{ items, total, limit, offset }` when the server applies `limit`.
  Future<DocumentHistoryPage> listDocumentHistoryPage(
    String documentId, {
    required int limit,
    required int offset,
    String? action,
  }) async {
    try {
      final res = await ApiClient.instance.get<dynamic>(
        '$_base/documents/$documentId/history',
        queryParameters: {
          'limit': limit,
          'offset': offset,
          if (action != null && action.isNotEmpty) 'action': action,
        },
      );
      return documentHistoryPageFromResponse(
        res.data,
        limit: limit,
        offset: offset,
        action: action,
      );
    } catch (error) {
      debugPrint('DocuTracker activity history failed to load: $error');
      if (error is FormatException) {
        throw DocuTrackerRequestException(
          error.message.trim().isEmpty
              ? 'Activity history could not be loaded.'
              : error.message.trim(),
        );
      }
      if (error is DioException) {
        final data = error.response?.data;
        if (data is Map) {
          final serverError = data['error'];
          if (serverError is String && serverError.trim().isNotEmpty) {
            throw DocuTrackerRequestException(serverError.trim());
          }
        }
        final code = error.response?.statusCode;
        throw DocuTrackerRequestException(
          code == null
              ? 'Activity history could not be loaded.'
              : 'Activity history could not be loaded (HTTP $code).',
          statusCode: code,
        );
      }
      _throwRequestError(error);
    }
  }

  Future<DocuTrackerResult<DocuTrackerDocument>> transitionDocument({
    required String documentId,
    required String action,
    String? remarks,
    String? targetHolderId,
    String? idempotencyKey,
    DocuTrackerTransitionSignature? signature,
    String? expectedWorkflowState,
  }) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/documents/$documentId/transition',
        data: {
          'action': action,
          if (remarks != null) 'remarks': remarks,
          if (targetHolderId != null) 'target_holder_id': targetHolderId,
          if (idempotencyKey != null) 'idempotency_key': idempotencyKey,
          if (signature != null) 'signature': signature.toJson(),
          if (expectedWorkflowState != null)
            'expected_workflow_state': expectedWorkflowState,
        },
      );
      final row = res.data;
      if (row == null) {
        return DocuTrackerFailure<DocuTrackerDocument>(
          'Empty response from server',
        );
      }
      return DocuTrackerSuccess(DocuTrackerDocument.fromJson(row));
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<bool> addDocumentRemark({
    required String documentId,
    required String remarks,
  }) async {
    try {
      await ApiClient.instance.post<void>(
        '$_base/documents/$documentId/remark',
        data: {'remarks': remarks},
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<List<DocumentNotification>> listMyNotifications() async {
    try {
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/notifications',
      );
      final list = res.data ?? [];
      return list
          .map(
            (e) => DocumentNotification.fromJson(
              Map<String, dynamic>.from(e as Map),
            ),
          )
          .toList();
    } catch (error) {
      _throwRequestError(error);
    }
  }

  /// Marks one notification as read for the current user.
  Future<DocumentNotification?> markNotificationRead(
    String notificationId,
  ) async {
    try {
      final res = await ApiClient.instance.patch<Map<String, dynamic>>(
        '$_base/notifications/$notificationId/read',
        data: const <String, dynamic>{},
      );
      final row = res.data;
      if (row == null) return null;
      return DocumentNotification.fromJson(row);
    } catch (_) {
      return null;
    }
  }

  /// Marks all notifications read for the current user. Returns rows updated or null on failure.
  Future<int?> markAllNotificationsRead() async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/notifications/mark-all-read',
        data: const <String, dynamic>{},
      );
      final n = res.data?['updated'];
      if (n is num) return n.toInt();
      return 0;
    } catch (_) {
      return null;
    }
  }

  @override
  Future<List<DocumentPermission>> listPermissions({
    String? roleId,
    String? userId,
    String? documentType,
    bool userOnly = false,
  }) async {
    try {
      final qp = <String, dynamic>{};
      if (roleId != null) qp['role_id'] = roleId;
      if (userId != null) qp['user_id'] = userId;
      if (documentType != null) qp['document_type'] = documentType;

      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/permission-records',
        queryParameters: qp,
      );
      final list = res.data ?? [];
      final perms = list
          .map(
            (e) => DocumentPermission.fromJson(
              Map<String, dynamic>.from(e as Map),
            ),
          )
          .toList();

      if (userOnly) {
        return perms.where((p) => p.userId != null).toList();
      }
      return perms;
    } catch (error) {
      _throwRequestError(error);
    }
  }

  Future<List<Map<String, dynamic>>> getWorkflowSteps({
    required String documentType,
    required int workflowVersion,
  }) async {
    try {
      final res = await ApiClient.instance.get<List<dynamic>>(
        '$_base/workflow-steps',
        queryParameters: {
          'document_type': documentType,
          'workflow_version': workflowVersion,
        },
      );
      final list = res.data ?? const [];
      return list.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (error) {
      _throwRequestError(error);
    }
  }

  Future<DocuTrackerResult<bool>> updateWorkflowStepAssignees({
    required String stepId,
    required List<Map<String, dynamic>> assignees,
  }) async {
    try {
      await ApiClient.instance.put<void>(
        '$_base/workflow-steps/$stepId/assignees',
        data: {'assignees': assignees},
      );
      return const DocuTrackerSuccess(true);
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<void> savePermission(DocumentPermission perm) async {
    try {
      await ApiClient.instance.post<void>(
        '$_base/permissions',
        data: {
          if (perm.userId != null) 'user_id': perm.userId,
          if (perm.roleId != null) 'role_id': perm.roleId,
          'document_type': perm.documentType,
          'action': perm.action.value,
          'granted': perm.granted,
        },
      );
      _invalidatePermissionCaches();
    } catch (e) {
      throw Exception(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerPermissionPolicy> getPermissionPolicy({
    required String documentType,
    String? userId,
  }) async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/permission-policy',
        queryParameters: {
          'document_type': documentType,
          if (userId != null && userId.isNotEmpty) 'user_id': userId,
        },
      );
      final data = response.data;
      if (data == null) {
        throw Exception('System access settings are unavailable.');
      }
      return DocuTrackerPermissionPolicy.fromJson(data);
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<DocuTrackerEffectiveAccessPreview> getEffectiveAccessPreview({
    required String documentType,
    required String userId,
  }) async {
    try {
      final response = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/permission-policy/preview',
        queryParameters: {'document_type': documentType, 'user_id': userId},
      );
      final data = response.data;
      if (data == null) {
        throw Exception('Effective access preview is unavailable.');
      }
      return DocuTrackerEffectiveAccessPreview.fromJson(data);
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<DateTime?> savePermissionPolicy({
    required String documentType,
    required List<DocuTrackerPermissionPolicyChange> changes,
  }) async {
    try {
      final response = await ApiClient.instance.put<Map<String, dynamic>>(
        '$_base/permission-policy',
        data: {
          'document_type': documentType,
          'changes': changes.map((change) => change.toJson()).toList(),
        },
      );
      _invalidatePermissionCaches();
      return DateTime.tryParse(response.data?['updated_at']?.toString() ?? '');
    } catch (error) {
      throw Exception(_apiErrorMessage(error));
    }
  }

  Future<int> resetPermissions({
    String? userId,
    String? roleId,
    required String documentType,
    String? action,
  }) async {
    try {
      final res = await ApiClient.instance.delete<Map<String, dynamic>>(
        '$_base/permissions',
        data: {
          if (userId != null) 'user_id': userId,
          if (roleId != null) 'role_id': roleId,
          'document_type': documentType,
          if (action != null) 'action': action,
        },
      );
      _invalidatePermissionCaches();
      final deleted = res.data?['deleted'];
      if (deleted is num) return deleted.toInt();
      return 0;
    } catch (e) {
      throw Exception(_apiErrorMessage(e));
    }
  }

  Future<bool> canAccessDocument({
    required String userId,
    required String documentId,
    bool isAdmin = false,
    DocuTrackerDocument? document,
    List<DocumentRoutingRecord>? routingRecords,
  }) async {
    if (isAdmin) return true;
    try {
      DocuTrackerDocument? doc = document;
      if (doc == null) {
        final res = await getDocument(documentId);
        if (res is DocuTrackerFailure<DocuTrackerDocument>) return false;
        if (res is! DocuTrackerSuccess<DocuTrackerDocument>) return false;
        doc = res.value;
      }
      final routing =
          routingRecords ?? await getDocumentRoutingRecords(documentId);
      return DocuTrackerDocumentVisibility.isVisible(
        doc: doc,
        userId: userId,
        routingForDocument: routing,
      );
    } catch (_) {
      return false;
    }
  }

  Future<bool> hasPermission({
    required String userId,
    String? roleId,
    required String documentType,
    required String action,
  }) async {
    try {
      return await _permissionService.hasPermission(
        userId: userId,
        roleId: roleId,
        documentType: documentType,
        action: action,
      );
    } catch (_) {
      // Default deny on any error (security > convenience).
      return false;
    }
  }

  Future<bool> hasCurrentUserPermission({
    required String documentType,
    required String action,
  }) async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/permission-explain',
        queryParameters: {'document_type': documentType, 'action': action},
      );
      return res.data?['final_decision'] == true;
    } catch (_) {
      return false;
    }
  }

  /// Published workflow types the server lets the current user create.
  /// Source-module types are excluded because those documents are created by
  /// their own modules, not manually.
  /// Document types the current user may create. Shared by the dashboard and
  /// documents screens for [_creatableTypesTtl]; the backend still enforces
  /// create permission on every request.
  Future<List<DocumentType>> creatableDocumentTypes({
    bool forceRefresh = false,
  }) {
    final cached = _creatableTypesFuture;
    final cachedAt = _creatableTypesAt;
    if (!forceRefresh &&
        cached != null &&
        cachedAt != null &&
        DateTime.now().difference(cachedAt) < _creatableTypesTtl) {
      return cached;
    }
    late final Future<List<DocumentType>> request;
    request = _fetchCreatableDocumentTypes(
      onFailure: () {
        if (identical(_creatableTypesFuture, request)) {
          _creatableTypesFuture = null;
        }
      },
    );
    _creatableTypesFuture = request;
    _creatableTypesAt = DateTime.now();
    return request;
  }

  Future<List<DocumentType>> _fetchCreatableDocumentTypes({
    required void Function() onFailure,
  }) async {
    final List<DocumentRoutingConfig> configs;
    try {
      configs = await _getPublishedRoutingConfigs();
    } catch (_) {
      onFailure();
      return const [];
    }
    final candidates = docuTrackerManuallyCreatableTypes(
      configs.map((config) => config.documentType),
    );
    final action = DocumentAction.createDraft.value;
    // Checked per type: a type-specific deny outranks a wildcard grant.
    final decisions = await Future.wait(
      candidates.map(
        (type) =>
            hasCurrentUserPermission(documentType: type.value, action: action),
      ),
    );
    return [
      for (var i = 0; i < candidates.length; i++)
        if (decisions[i]) candidates[i],
    ];
  }

  Future<DocuTrackerPermissionExplanation> explainPermission({
    required String userId,
    String? roleId,
    required String documentType,
    required String action,
    String? documentId,
    bool isAdmin = false,
  }) async {
    // When a concrete document is provided, always delegate to backend explanation
    // because document-level rules include creator/holder/step-assignee context.
    if (documentId != null && documentId.trim().isNotEmpty) {
      try {
        final res = await ApiClient.instance.get<Map<String, dynamic>>(
          '$_base/permission-explain',
          queryParameters: {
            'document_type': documentType,
            'action': action,
            'document_id': documentId,
          },
        );
        final data = res.data ?? const <String, dynamic>{};
        final granted = data['final_decision'] == true;
        final reason = data['reason']?.toString();
        final rel = data['relationship'];
        final isHolder = rel is Map && rel['isCurrentHolder'] == true;
        final isAssignee = rel is Map && rel['isStepAssignee'] == true;
        final source = isHolder
            ? DocuTrackerPermissionSource.currentHolder
            : isAssignee
            ? DocuTrackerPermissionSource.stepAssignee
            : DocuTrackerPermissionSource.defaultDeny;
        return DocuTrackerPermissionExplanation(
          granted: granted,
          source: granted ? source : DocuTrackerPermissionSource.defaultDeny,
          matchedDocumentType: documentType,
          matchedRoleId: null,
          reason: reason,
        );
      } catch (_) {
        // Default deny on any error.
        return const DocuTrackerPermissionExplanation(
          granted: false,
          source: DocuTrackerPermissionSource.defaultDeny,
          matchedDocumentType: null,
          matchedRoleId: null,
          reason: 'explain_failed',
        );
      }
    }

    return _permissionService.explainPermission(
      userId: userId,
      roleId: roleId,
      documentType: documentType,
      action: action,
      isAdmin: isAdmin,
    );
  }

  Future<DocuTrackerResult<DocuTrackerDocument>> uploadAttachment({
    required String documentId,
    required List<int> fileBytes,
    required String fileName,
  }) async {
    try {
      final res = await ApiClient.instance.uploadBytes<Map<String, dynamic>>(
        '$_base/documents/$documentId/attachment',
        bytes: fileBytes,
        fileName: fileName,
        fieldName: 'file',
      );
      final row = res.data;
      if (row == null) {
        return DocuTrackerFailure<DocuTrackerDocument>(
          'Empty response from server',
        );
      }
      return DocuTrackerSuccess(DocuTrackerDocument.fromJson(row));
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerResult<DocuTrackerDocument>> removeAttachment(
    String documentId,
  ) async {
    try {
      final res = await ApiClient.instance.delete<Map<String, dynamic>>(
        '$_base/documents/$documentId/attachment',
      );
      final row = res.data;
      if (row == null) {
        return DocuTrackerFailure<DocuTrackerDocument>(
          'Empty response from server',
        );
      }
      return DocuTrackerSuccess(DocuTrackerDocument.fromJson(row));
    } catch (e) {
      return DocuTrackerFailure(_apiErrorMessage(e));
    }
  }

  Future<DocuTrackerWorkflowCompatibility> getWorkflowCompatibility({
    required String documentType,
    String registrationMode = 'external',
    String documentFormat = 'physical_only',
  }) async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/workflow-compatibility',
      queryParameters: {
        'document_type': documentType,
        'registration_mode': registrationMode,
        'document_format': documentFormat,
      },
    );
    return DocuTrackerWorkflowCompatibility.fromJson(
      Map<String, dynamic>.from(res.data ?? const {}),
    );
  }

  Future<DocuTrackerDocumentSignatureStatus> getDocumentSignatureStatus(
    String documentId, {
    bool receiptContinuation = false,
  }) async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/documents/$documentId/signature-status',
      queryParameters: receiptContinuation
          ? const {'receipt_continuation': 'true'}
          : null,
    );
    return DocuTrackerDocumentSignatureStatus.fromJson(
      Map<String, dynamic>.from(res.data ?? const {}),
    );
  }

  Future<Map<String, dynamic>> recordPhysicalSignature({
    required String documentId,
    required bool acknowledgedPersonalSignature,
    required String workflowAction,
    String? remarks,
    String? idempotencyKey,
    List<int>? evidenceBytes,
    String? evidenceFileName,
    String? expectedWorkflowState,
  }) async {
    final dynamic body;
    if (evidenceBytes != null &&
        evidenceBytes.isNotEmpty &&
        (evidenceFileName ?? '').trim().isNotEmpty) {
      final fields = <String, dynamic>{
        'acknowledged_personal_signature': acknowledgedPersonalSignature
            .toString(),
        'workflow_action': workflowAction,
        if (expectedWorkflowState != null)
          'expected_workflow_state': expectedWorkflowState,
        if (remarks != null && remarks.trim().isNotEmpty)
          'remarks': remarks.trim(),
        if (idempotencyKey != null && idempotencyKey.trim().isNotEmpty)
          'idempotency_key': idempotencyKey.trim(),
        'file': MultipartFile.fromBytes(
          evidenceBytes,
          filename: evidenceFileName!.trim(),
        ),
      };
      body = FormData.fromMap(fields);
    } else {
      body = <String, dynamic>{
        'acknowledged_personal_signature': acknowledgedPersonalSignature,
        'workflow_action': workflowAction,
        if (expectedWorkflowState != null)
          'expected_workflow_state': expectedWorkflowState,
        if (remarks != null && remarks.trim().isNotEmpty)
          'remarks': remarks.trim(),
        if (idempotencyKey != null && idempotencyKey.trim().isNotEmpty)
          'idempotency_key': idempotencyKey.trim(),
      };
    }

    final res = await ApiClient.instance.post<Map<String, dynamic>>(
      '$_base/documents/$documentId/physical-signatures',
      data: body,
    );
    return Map<String, dynamic>.from(res.data ?? const {});
  }

  Future<({List<int> bytes, String? contentType})>
  downloadPhysicalSignatureEvidence({
    required String documentId,
    required String signatureId,
    bool download = false,
  }) async {
    try {
      final res = await ApiClient.instance.get<List<int>>(
        '$_base/documents/$documentId/physical-signatures/$signatureId/evidence',
        queryParameters: download ? const {'download': 'true'} : null,
        options: Options(responseType: ResponseType.bytes),
      );
      return (
        bytes: res.data ?? const <int>[],
        contentType: res.headers.value('content-type'),
      );
    } on DioException catch (e) {
      if (e.response?.statusCode == 403) {
        throw const DocuTrackerRequestException(
          'You do not have permission to open this signing evidence.',
          statusCode: 403,
        );
      }
      _throwRequestError(e);
    }
  }

  Future<List<Map<String, dynamic>>> listPendingPhysicalHandoffs() async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/physical-handoffs/pending',
    );
    final rows = res.data?['handoffs'];
    if (rows is! List) return const [];
    return rows
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .toList();
  }

  Future<Map<String, dynamic>> lookupPhysicalHandoff({
    String? token,
    String? documentNumber,
  }) async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/physical-handoffs/lookup',
      queryParameters: {
        if (token != null && token.isNotEmpty) 'token': token,
        if (documentNumber != null && documentNumber.isNotEmpty)
          'document_number': documentNumber,
      },
    );
    return Map<String, dynamic>.from(res.data?['handoff'] as Map? ?? const {});
  }

  Future<List<Map<String, dynamic>>> searchPhysicalHandoffs(
    Map<String, dynamic> query,
  ) async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/physical-handoffs/search',
      queryParameters: query,
    );
    final rows = res.data?['handoffs'];
    if (rows is! List) return const [];
    return rows
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .toList();
  }

  Future<Map<String, dynamic>> confirmPhysicalReceipt({
    required String documentId,
    required String handoffId,
    required String method,
    String? reason,
    String? explanation,
    String? idempotencyKey,
    bool alsoApprove = false,
    bool approvalAcknowledged = false,
    bool identityVerified = false,
    int? workflowVersion,
  }) async {
    final res = await ApiClient.instance.post<Map<String, dynamic>>(
      '$_base/documents/$documentId/handoffs/$handoffId/receive',
      data: {
        'confirmedOriginalInHand': true,
        'method': method,
        if (reason != null) 'reason': reason,
        if (explanation != null) 'explanation': explanation,
        if (idempotencyKey != null) 'idempotencyKey': idempotencyKey,
        if (alsoApprove) 'alsoApprove': true,
        if (alsoApprove) 'approvalAcknowledged': approvalAcknowledged,
        if (identityVerified) 'identityVerified': true,
        if (workflowVersion != null) 'workflowVersion': workflowVersion,
      },
    );
    return Map<String, dynamic>.from(res.data?['handoff'] as Map? ?? const {});
  }

  Future<void> reportPhysicalException({
    required String handoffId,
    required String problem,
    String? details,
    required String idempotencyKey,
  }) async {
    await ApiClient.instance.post(
      '$_base/physical-handoffs/$handoffId/incidents',
      data: {
        'problem': problem,
        if (details != null) 'details': details,
        'idempotencyKey': idempotencyKey,
      },
    );
  }

  Future<List<Map<String, dynamic>>> listPhysicalIncidents() async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/physical-handoffs/incidents',
    );
    final rows = res.data?['incidents'];
    if (rows is! List) return const [];
    return rows
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .toList();
  }

  Future<Map<String, dynamic>> resolvePhysicalIncident({
    required String exceptionId,
    required String action,
    required String reason,
    required String idempotencyKey,
    bool possessionAcknowledged = false,
    bool identityVerified = false,
    String? condition,
    String? replacementDocumentId,
    List<String>? receiverIds,
  }) async {
    final res = await ApiClient.instance.post<Map<String, dynamic>>(
      '$_base/physical-incidents/$exceptionId/resolve',
      data: {
        'action': action,
        'reason': reason,
        'idempotencyKey': idempotencyKey,
        'possessionAcknowledged': possessionAcknowledged,
        'identityVerified': identityVerified,
        if (condition != null) 'condition': condition,
        if (replacementDocumentId != null)
          'replacementDocumentId': replacementDocumentId,
        if (receiverIds != null) 'receiverIds': receiverIds,
      },
    );
    return Map<String, dynamic>.from(res.data ?? const {});
  }

  Future<Map<String, dynamic>> getPhysicalCustodySummary(
    String documentId,
  ) async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/documents/$documentId/custody',
    );
    return Map<String, dynamic>.from(res.data ?? const {});
  }

  Future<List<Map<String, dynamic>>> listCustodyEvents(
    String documentId,
  ) async {
    final res = await ApiClient.instance.get<Map<String, dynamic>>(
      '$_base/documents/$documentId/custody',
    );
    final rows = res.data?['events'];
    if (rows is! List) return const [];
    return rows
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .toList();
  }

  Future<DocuTrackerSignatureEnrollmentState> getMySignatureEnrollment() async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/signature-enrollment/me',
      );
      return DocuTrackerSignatureEnrollmentState.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerSignatureEnrollmentRecord> submitSignatureEnrollment({
    required Uint8List imageBytes,
    String mimeType = 'image/png',
    String sourceType = 'drawn',
    String? requestReason,
  }) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/signature-enrollment',
        data: <String, dynamic>{
          'image_base64': base64Encode(imageBytes),
          'mime_type': mimeType,
          'source_type': sourceType,
          if (requestReason != null && requestReason.trim().isNotEmpty)
            'request_reason': requestReason.trim(),
        },
      );
      return DocuTrackerSignatureEnrollmentRecord.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerSignatureEnrollmentRecord> revokeMySignatureEnrollment({
    required String revocationReason,
  }) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/signature-enrollment/revoke',
        data: <String, dynamic>{'revocation_reason': revocationReason.trim()},
      );
      return DocuTrackerSignatureEnrollmentRecord.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<List<DocuTrackerSignatureEnrollmentRecord>>
  listSignatureVerificationQueue({
    String status = 'pending_verification',
  }) async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/signature-enrollment/queue',
        queryParameters: <String, dynamic>{'status': status},
      );
      final items = res.data?['items'];
      if (items is! List) return const [];
      return items
          .whereType<Map>()
          .map(
            (m) => DocuTrackerSignatureEnrollmentRecord.fromJson(
              Map<String, dynamic>.from(m),
            ),
          )
          .toList(growable: false);
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerSignatureEnrollmentRecord> verifySignatureEnrollment({
    required String enrollmentId,
    required String verificationMethod,
    String? verificationRemarks,
  }) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/signature-enrollment/${Uri.encodeComponent(enrollmentId)}/verify',
        data: <String, dynamic>{
          'verification_method': verificationMethod,
          if (verificationRemarks != null &&
              verificationRemarks.trim().isNotEmpty)
            'verification_remarks': verificationRemarks.trim(),
        },
      );
      return DocuTrackerSignatureEnrollmentRecord.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerSignatureEnrollmentRecord> rejectSignatureEnrollment({
    required String enrollmentId,
    required String rejectionReason,
  }) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/signature-enrollment/${Uri.encodeComponent(enrollmentId)}/reject',
        data: <String, dynamic>{'rejection_reason': rejectionReason.trim()},
      );
      return DocuTrackerSignatureEnrollmentRecord.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerSignatureEnrollmentRecord>
  revokeEmployeeSignatureEnrollment({
    required String enrollmentId,
    required String revocationReason,
  }) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/signature-enrollment/${Uri.encodeComponent(enrollmentId)}/revoke',
        data: <String, dynamic>{'revocation_reason': revocationReason.trim()},
      );
      return DocuTrackerSignatureEnrollmentRecord.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<List<DocuTrackerOicWorkflowScope>> listOicWorkflowScopes({
    bool includeAllVersions = false,
  }) async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/oic-designations/workflow-scopes',
        queryParameters: <String, dynamic>{
          if (includeAllVersions) 'include_all_versions': 'true',
        },
      );
      final raw = res.data?['workflows'];
      if (raw is! List) return const <DocuTrackerOicWorkflowScope>[];
      return raw
          .whereType<Map>()
          .map(
            (m) => DocuTrackerOicWorkflowScope.fromJson(
              Map<String, dynamic>.from(m),
            ),
          )
          .toList(growable: false);
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerWorkflowStepOicStatus> getWorkflowStepOicStatus(
    String stepId,
  ) async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/workflow-steps/${Uri.encodeComponent(stepId)}/oic-status',
      );
      return DocuTrackerWorkflowStepOicStatus.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerMyOicState> getMyOicState() async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/oic-designations/me',
      );
      return DocuTrackerMyOicState.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerOicListResult> listOicDesignations({
    String status = 'all',
    String q = '',
  }) async {
    try {
      final res = await ApiClient.instance.get<Map<String, dynamic>>(
        '$_base/oic-designations',
        queryParameters: <String, dynamic>{
          'status': status,
          if (q.trim().isNotEmpty) 'q': q.trim(),
        },
      );
      final data = res.data ?? const <String, dynamic>{};
      final raw = data['items'];
      final items = raw is List
          ? raw
                .whereType<Map>()
                .map(
                  (m) => DocuTrackerOicDesignation.fromJson(
                    Map<String, dynamic>.from(m),
                  ),
                )
                .toList(growable: false)
          : const <DocuTrackerOicDesignation>[];
      return DocuTrackerOicListResult(
        items: items,
        canManage: data['can_manage'] == true,
        canVerify: data['can_verify'] == true,
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerOicDesignation> createOicDesignation({
    required Map<String, dynamic> payload,
    List<int>? memoFileBytes,
    String? memoFileName,
  }) async {
    try {
      Response<Map<String, dynamic>> res;
      if (memoFileBytes != null && memoFileBytes.isNotEmpty) {
        final formMap = <String, dynamic>{};
        for (final entry in payload.entries) {
          formMap[entry.key] = entry.value is List
              ? jsonEncode(entry.value)
              : entry.value;
        }
        formMap['file'] = MultipartFile.fromBytes(
          memoFileBytes,
          filename: memoFileName ?? 'oic_memorandum.pdf',
        );
        res = await ApiClient.instance.dio.post<Map<String, dynamic>>(
          '$_base/oic-designations',
          data: FormData.fromMap(formMap),
        );
      } else {
        res = await ApiClient.instance.post<Map<String, dynamic>>(
          '$_base/oic-designations',
          data: payload,
        );
      }
      return DocuTrackerOicDesignation.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerOicMemoExtraction> startOicMemoExtraction({
    required String memoSource,
    String? memoDocumentId,
    List<int>? fileBytes,
    String? fileName,
  }) async {
    try {
      Response<Map<String, dynamic>> res;
      if (memoSource == 'uploaded_file' &&
          fileBytes != null &&
          fileBytes.isNotEmpty) {
        res = await ApiClient.instance.dio.post<Map<String, dynamic>>(
          '$_base/oic-designations/memorandum-extractions',
          data: FormData.fromMap(<String, dynamic>{
            'memo_source': 'uploaded_file',
            'file': MultipartFile.fromBytes(
              fileBytes,
              filename: fileName ?? 'oic_memorandum.pdf',
            ),
          }),
        );
      } else {
        res = await ApiClient.instance.post<Map<String, dynamic>>(
          '$_base/oic-designations/memorandum-extractions',
          data: <String, dynamic>{
            'memo_source': memoSource,
            if (memoDocumentId != null && memoDocumentId.trim().isNotEmpty)
              'memo_document_id': memoDocumentId.trim(),
          },
        );
      }
      return DocuTrackerOicMemoExtraction.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerOicDesignation> verifyOicDesignation({
    required String designationId,
    String? verificationRemarks,
    String? authenticityVerificationSource,
  }) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/oic-designations/${Uri.encodeComponent(designationId)}/verify',
        data: <String, dynamic>{
          if (verificationRemarks != null &&
              verificationRemarks.trim().isNotEmpty)
            'verification_remarks': verificationRemarks.trim(),
          if (authenticityVerificationSource != null &&
              authenticityVerificationSource.trim().isNotEmpty)
            'authenticity_verification_source': authenticityVerificationSource
                .trim(),
        },
      );
      return DocuTrackerOicDesignation.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerOicDesignation> rejectOicDesignation({
    required String designationId,
    required String rejectionReason,
  }) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/oic-designations/${Uri.encodeComponent(designationId)}/reject',
        data: <String, dynamic>{'rejection_reason': rejectionReason.trim()},
      );
      return DocuTrackerOicDesignation.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<DocuTrackerOicDesignation> revokeOicDesignation({
    required String designationId,
    required String revocationReason,
  }) async {
    try {
      final res = await ApiClient.instance.post<Map<String, dynamic>>(
        '$_base/oic-designations/${Uri.encodeComponent(designationId)}/revoke',
        data: <String, dynamic>{'revocation_reason': revocationReason.trim()},
      );
      return DocuTrackerOicDesignation.fromJson(
        Map<String, dynamic>.from(res.data ?? const {}),
      );
    } catch (e) {
      _throwRequestError(e);
    }
  }

  Future<List<int>?> getAttachmentBytes(
    String documentId, {
    bool download = false,
  }) async {
    try {
      final res = await ApiClient.instance.dio.get<List<int>>(
        '$_base/documents/$documentId/attachment',
        queryParameters: download ? const {'download': 'true'} : null,
        options: Options(responseType: ResponseType.bytes),
      );
      return res.data;
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return null;
      if (e.response?.statusCode == 403) {
        throw const DocuTrackerRequestException(
          'You do not have permission to open this attachment.',
          statusCode: 403,
        );
      }
      _throwRequestError(e);
    }
  }
}
