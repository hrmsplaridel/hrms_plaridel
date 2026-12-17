import 'dart:async';

import 'package:hrms_plaridel/features/docutracker/models/document_classification.dart';

import 'package:flutter/foundation.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_signature_enrollment.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_transition_signature.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_history.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_notification.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_permission.dart';
import 'package:hrms_plaridel/features/docutracker/models/linked_source_document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_routing_config.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_status.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_type.dart';
import 'package:hrms_plaridel/features/docutracker/data/dto/docutracker_api_result.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_access_policy.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_document_visibility.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_workflow_service.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_notification_service.dart';
import 'package:hrms_plaridel/features/docutracker/services/employee_directory_lookup.dart';

/// DocuTracker state management for UI.
/// Owns in-memory state and orchestrates backend calls.
class DocuTrackerProvider extends ChangeNotifier {
  DocuTrackerProvider({
    DocuTrackerRepository? repo,
    DocuTrackerWorkflowService? workflowService,
    DocuTrackerNotificationService? notificationService,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now {
    _repo = repo ?? DocuTrackerRepository.instance;
    _workflowService = workflowService ?? DocuTrackerWorkflowService(_repo);
    _notificationService =
        notificationService ?? DocuTrackerNotificationService(_repo);
  }

  late final DocuTrackerRepository _repo;

  Future<DocuTrackerSignatureEnrollmentState> getMySignatureEnrollment() =>
      _repo.getMySignatureEnrollment();
  late final DocuTrackerWorkflowService _workflowService;
  late final DocuTrackerNotificationService _notificationService;
  final DateTime Function() _clock;

  /// How long loaded data is reused before a revisit refreshes it quietly.
  static const documentsTtl = Duration(seconds: 30);
  static const routingConfigsTtl = Duration(minutes: 5);
  static const sourceSignatureRequestsTtl = Duration(seconds: 15);
  static const departmentQueueTtl = Duration(seconds: 30);
  static const permissionsTtl = Duration(minutes: 1);
  static const employeeDirectoryTtl = Duration(minutes: 5);

  DateTime? _permissionsLoadedAt;
  Future<void>? _permissionsInFlight;
  String? _permissionsInFlightKey;
  EmployeeDirectoryLookup _employeeDirectory = EmployeeDirectoryLookup();
  DateTime? _employeeDirectoryLoadedAt;
  Future<void>? _employeeDirectoryInFlight;

  DateTime? _documentsLoadedAt;
  String? _documentsDataScopeKey;
  int _documentsRequestSeq = 0;
  Future<void>? _documentsInFlight;
  String? _documentsInFlightScopeKey;
  DateTime? _routingConfigsLoadedAt;
  Future<void>? _routingConfigsInFlight;
  DateTime? _sourceSignatureRequestsLoadedAt;
  Future<void>? _sourceSignatureRequestsInFlight;
  List<({String id, String name})> _reviewedDepartments = const [];
  List<DocuTrackerDocument> _departmentQueue = const [];
  DateTime? _departmentQueueLoadedAt;
  Future<void>? _departmentQueueInFlight;
  final Map<String, Map<String, Object?>> _viewStates = {};

  bool _isFresh(DateTime? loadedAt, Duration ttl) =>
      loadedAt != null && _clock().difference(loadedAt) < ttl;

  /// Screen UI state (filters, search, tabs) kept across navigation for the
  /// signed-in user. Mutating the returned map does not notify listeners.
  Map<String, Object?> viewState(String screenKey) =>
      _viewStates.putIfAbsent(screenKey, () => <String, Object?>{});

  /// Marks the document list stale so the next visit refreshes it quietly.
  void invalidateDocuments() {
    _documentsLoadedAt = null;
    _departmentQueueLoadedAt = null;
  }

  List<DocuTrackerDocument> _documents = [];
  List<DocumentRoutingConfig> _routingConfigs = [];
  List<DocumentPermission> _permissions = [];
  List<DocumentHistoryEntry> _documentHistory = [];
  List<DocumentNotification> _notifications = [];
  int _notificationRequest = 0;
  String? _permissionsLoadKey;
  String? _documentHistoryLoadDocumentId;
  bool _loading = false;
  String? _error;
  DocuTrackerDocumentBuilderData? _builderData;
  bool _builderLoading = false;
  String? _builderError;
  bool _sourceSignatureLoading = false;
  String? _sourceSignatureError;
  List<DocuTrackerRspSignatureRequest> _sourceSignatureRequests = const [];
  bool _sourceSignatureRequestsLoading = false;
  String? _sourceSignatureRequestsError;
  String? _authenticatedUserId;
  int _authGeneration = 0;
  bool _disposed = false;

  // Prevent duplicate transitions due to double taps / retries.
  // A `prepare` key covers the signature dialog, before the HTTP action key.
  final Set<String> _transitionInFlight = <String>{};
  final Set<String> _documentActionLocks = <String>{};

  /// Clears every user-bound value when the authenticated account changes.
  ///
  /// [_authGeneration] also prevents requests started by the previous account
  /// from restoring stale data after logout or an account switch.
  void onAuthUserChanged(String? userId) {
    if (_disposed) return;
    final normalizedUserId = _normalizeOptional(userId);
    if (_authenticatedUserId == normalizedUserId) return;

    _authenticatedUserId = normalizedUserId;
    _authGeneration += 1;
    _resetSessionState();
    notifyListeners();
  }

  void _resetSessionState() {
    _documents = [];
    _routingConfigs = [];
    _permissions = [];
    _documentHistory = [];
    _notifications = [];
    _permissionsLoadKey = null;
    _documentHistoryLoadDocumentId = null;
    _loading = false;
    _error = null;
    _builderData = null;
    _builderLoading = false;
    _builderError = null;
    _sourceSignatureLoading = false;
    _sourceSignatureError = null;
    _sourceSignatureRequests = const [];
    _sourceSignatureRequestsLoading = false;
    _sourceSignatureRequestsError = null;
    _documentsLoadScopeKey = null;
    _documentsLoadUserId = null;
    _documentsLoadRoleId = null;
    _documentsLoadDepartmentId = null;
    _documentsLoadOfficeId = null;
    _documentsLoadDocumentType = null;
    _documentsLoadStatus = null;
    _documentsLoadIsAdmin = false;
    _documentsLoadMobileRestricted = false;
    _documentsLoadedAt = null;
    _documentsDataScopeKey = null;
    _documentsInFlight = null;
    _documentsInFlightScopeKey = null;
    _routingConfigsLoadedAt = null;
    _routingConfigsInFlight = null;
    _sourceSignatureRequestsLoadedAt = null;
    _sourceSignatureRequestsInFlight = null;
    _reviewedDepartments = const [];
    _departmentQueue = const [];
    _departmentQueueLoadedAt = null;
    _departmentQueueInFlight = null;
    _permissionsLoadedAt = null;
    _permissionsInFlight = null;
    _permissionsInFlightKey = null;
    _employeeDirectory = EmployeeDirectoryLookup();
    _employeeDirectoryLoadedAt = null;
    _employeeDirectoryInFlight = null;
    _viewStates.clear();
    _transitionInFlight.clear();
    _documentActionLocks.clear();
    _repo.clearSessionCaches();
  }

  bool _isCurrentAuthGeneration(int generation) =>
      !_disposed && generation == _authGeneration;

  static String? _normalizeOptional(String? value) {
    final text = value?.trim();
    return text == null || text.isEmpty ? null : text;
  }

  // ---------------------------
  // Workflow engine helpers
  // ---------------------------

  String _transitionKey(String documentId, String action, int? fromStep) =>
      '$documentId::$action::${fromStep ?? 0}';

  bool _documentActionBusy(String documentId) =>
      _transitionInFlight.any((key) => key.startsWith('$documentId::'));

  /// True while Approve, Forward, or their signature dialog is in progress.
  bool isWorkflowActionLocked(String? documentId) {
    if (documentId == null || documentId.isEmpty) return false;
    return _documentActionLocks.contains(documentId) ||
        _documentActionBusy(documentId);
  }

  /// Locks every workflow action on this document, including the signature dialog.
  ///
  /// Returns false when a tap is already in progress. Call [endWorkflowAction]
  /// after cancel, success, or failure.
  bool tryBeginWorkflowAction(String documentId) {
    if (documentId.isEmpty || isWorkflowActionLocked(documentId)) return false;
    _documentActionLocks.add(documentId);
    notifyListeners();
    return true;
  }

  void endWorkflowAction(String documentId) {
    if (_documentActionLocks.remove(documentId)) {
      notifyListeners();
    }
  }

  bool _beginTransition(
    String documentId,
    String action,
    int? fromStep, {
    bool workflowLockHeld = false,
  }) {
    if (_documentActionLocks.contains(documentId) && !workflowLockHeld) {
      return false;
    }
    if (_documentActionBusy(documentId)) return false;
    _transitionInFlight.add(_transitionKey(documentId, action, fromStep));
    return true;
  }

  void _endTransition(String documentId, String action, int? fromStep) {
    _transitionInFlight.remove(_transitionKey(documentId, action, fromStep));
  }

  int _fnv1aHash(String input) {
    // Small deterministic hash for idempotency keys (avoid including huge text).
    const int prime = 0x01000193;
    int hash = 0x811c9dc5;
    for (final codeUnit in input.codeUnits) {
      hash = (hash ^ codeUnit) * prime;
      // Keep it in 32-bit space.
      hash &= 0xFFFFFFFF;
    }
    return hash;
  }

  String _transitionIdempotencyKey({
    required String action,
    required String documentId,
    required int fromStep,
    required String actorId,
    required String stateToken,
    String? remarks,
    String? targetHolderId,
  }) {
    final r = (remarks ?? '').trim();
    final t = (targetHolderId ?? '').trim();
    return '$action:$actorId:$documentId:$fromStep:${_fnv1aHash(stateToken)}:${_fnv1aHash(r)}:${_fnv1aHash(t)}';
  }

  String _transitionStateToken(DocuTrackerDocument doc) {
    final updatedAt = doc.updatedAt?.toUtc().toIso8601String() ?? '';
    final sentTime = doc.sentTime?.toUtc().toIso8601String() ?? '';
    return '${doc.status.value}|${doc.currentStep ?? 0}|${doc.currentHolderId ?? ''}|$updatedAt|$sentTime';
  }

  Future<bool> _transitionWithAction({
    required DocuTrackerDocument doc,
    required String action,
    required String actionBy,
    required String failureMessage,
    String? remarks,
    String? targetHolderId,
    DocuTrackerTransitionSignature? signature,
    String? expectedWorkflowState,
    bool workflowLockHeld = false,
  }) async {
    if (doc.id == null) return false;
    final authGeneration = _authGeneration;
    final documentId = doc.id!;
    final fromStep = doc.currentStep ?? 1;

    return _runTransition(
      documentId: documentId,
      action: action,
      fromStep: fromStep,
      workflowLockHeld: workflowLockHeld,
      run: () async {
        final idempotencyKey = _transitionIdempotencyKey(
          action: action,
          documentId: documentId,
          fromStep: fromStep,
          actorId: actionBy,
          stateToken: expectedWorkflowState ?? _transitionStateToken(doc),
          remarks: remarks,
          targetHolderId: targetHolderId,
        );

        final result = await _workflowService.transitionDocument(
          documentId: documentId,
          action: action,
          remarks: remarks,
          targetHolderId: targetHolderId,
          idempotencyKey: idempotencyKey,
          signature: signature,
          expectedWorkflowState: expectedWorkflowState,
        );
        if (!_isCurrentAuthGeneration(authGeneration)) return false;
        if (result is DocuTrackerFailure<DocuTrackerDocument>) {
          _error = result.message.isNotEmpty ? result.message : failureMessage;
          return false;
        }
        if (result is DocuTrackerSuccess<DocuTrackerDocument>) {
          _upsertLocalDocument(result.value);
          _departmentQueueLoadedAt = null;
          await refreshDocument(documentId, reloadHistory: true);
          if (!_isCurrentAuthGeneration(authGeneration)) return false;
          await loadNotifications(forceRefresh: true);
          if (!_isCurrentAuthGeneration(authGeneration)) return false;
          await _reloadDocumentsIfCached();
          return _isCurrentAuthGeneration(authGeneration);
        }
        _error = failureMessage;
        return false;
      },
    );
  }

  /// Runs a workflow transition with:
  /// - idempotency/anti double-tap guard
  /// - consistent `_loading` + `_error` handling
  /// - guaranteed cleanup (locks are always released)
  Future<bool> _runTransition({
    required String documentId,
    required String action,
    required int fromStep,
    required Future<bool> Function() run,
    bool workflowLockHeld = false,
  }) async {
    final authGeneration = _authGeneration;
    if (!_beginTransition(
      documentId,
      action,
      fromStep,
      workflowLockHeld: workflowLockHeld,
    )) {
      _error = 'This action is already in progress. Please wait.';
      notifyListeners();
      return false;
    }
    _loading = true;
    _error = null;
    notifyListeners();
    try {
      return await run();
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return false;
      _error = e.toString();
      return false;
    } finally {
      _endTransition(documentId, action, fromStep);
      if (_isCurrentAuthGeneration(authGeneration)) {
        _loading = false;
        notifyListeners();
      }
    }
  }

  void _upsertLocalDocument(DocuTrackerDocument updated) {
    final id = updated.id;
    if (id == null) return;
    if (updated.contentRedacted) {
      discardDocumentContent(id);
      return;
    }
    final idx = _documents.indexWhere((d) => d.id == id);
    if (idx >= 0) {
      _documents[idx] = updated;
      return;
    }
    // Keep created/new documents near the top.
    _documents = [updated, ..._documents];
  }

  void discardDocumentContent(String documentId) {
    _documents = _documents.where((doc) => doc.id != documentId).toList();
    _departmentQueue = _departmentQueue
        .where((doc) => doc.id != documentId)
        .toList();
    _notifications = _notifications
        .where((notice) => notice.documentId != documentId)
        .toList();
    if (_documentHistoryLoadDocumentId == documentId) {
      _documentHistory = [];
      _documentHistoryLoadDocumentId = null;
    }
    notifyListeners();
  }

  String? _documentsLoadUserId;
  String? _documentsLoadScopeKey;
  bool _documentsLoadIsAdmin = false;
  String? _documentsLoadRoleId;
  String? _documentsLoadDepartmentId;
  String? _documentsLoadOfficeId;
  String? _documentsLoadDocumentType;
  DocumentStatus? _documentsLoadStatus;
  bool _documentsLoadMobileRestricted = false;

  String _documentsScopeKey({
    required String userId,
    String? roleId,
    String? departmentId,
    String? officeId,
    String? documentType,
    DocumentStatus? status,
    required bool isAdmin,
    required bool mobileRestricted,
  }) => [
    _normalizeOptional(userId) ?? '',
    _normalizeOptional(roleId) ?? '',
    _normalizeOptional(departmentId) ?? '',
    _normalizeOptional(officeId) ?? '',
    _normalizeOptional(documentType) ?? '',
    status?.value ?? '',
    isAdmin,
    mobileRestricted,
  ].join('|');

  List<DocuTrackerDocument> get documents => List.unmodifiable(_documents);
  List<DocumentHistoryEntry> get documentHistory =>
      List.unmodifiable(_documentHistory);
  List<DocumentNotification> get notifications =>
      List.unmodifiable(_notifications);

  int get unreadNotificationsCount =>
      _notificationService.unreadCount(_notifications);

  /// Pending RSP/L&D e-sign tasks for the current user (and admin setup /
  /// still-unsigned assigned forms). Completed signatures stay in the list
  /// but do not inflate this badge count.
  int get pendingSourceSignatureActionCount => _sourceSignatureRequests
      .where((request) => request.hasActionableRequiredAction)
      .length;

  /// DocuTracker sidebar attention: unread workflow notices + pending e-signs.
  int get docuTrackerAttentionCount =>
      unreadNotificationsCount + pendingSourceSignatureActionCount;

  /// WIP drafts created by [userId], not yet submitted into workflow.
  List<DocuTrackerDocument> myDraftsForUser(String userId) => _documents
      .where(
        (d) =>
            DocuTrackerDocumentVisibility.isWorkInProgressDraft(d) &&
            d.createdBy == userId,
      )
      .toList();

  /// Active reviews assigned to [userId] (excludes unsubmitted WIP drafts).
  List<DocuTrackerDocument> incomingForUser(String userId) => _documents
      .where(
        (d) =>
            !DocuTrackerDocumentVisibility.isWorkInProgressDraft(d) &&
            d.currentHolderId == userId &&
            (d.status == DocumentStatus.pending ||
                d.status == DocumentStatus.inReview ||
                d.status == DocumentStatus.escalated),
      )
      .toList();

  /// Step 10: Pending reviews (same as incoming).
  List<DocuTrackerDocument> pendingReviewsForUser(String userId) =>
      incomingForUser(userId);

  /// Step 10: Nearing deadline (within 1 hour).
  List<DocuTrackerDocument> nearingDeadlineForUser(String userId) {
    final now = DateTime.now();
    final threshold = now.add(const Duration(hours: 1));
    return _documents
        .where(
          (d) =>
              d.currentHolderId == userId &&
              d.deadlineTime != null &&
              d.deadlineTime!.isAfter(now) &&
              d.deadlineTime!.isBefore(threshold) &&
              d.status != DocumentStatus.approved &&
              d.status != DocumentStatus.rejected &&
              d.status != DocumentStatus.cancelled,
        )
        .toList();
  }

  /// Step 10: Overdue documents.
  List<DocuTrackerDocument> get overdueDocuments => _documents
      .where(
        (d) =>
            d.status == DocumentStatus.overdue ||
            (d.deadlineTime != null &&
                DateTime.now().isAfter(d.deadlineTime!) &&
                d.status != DocumentStatus.approved &&
                d.status != DocumentStatus.rejected &&
                d.status != DocumentStatus.cancelled),
      )
      .toList();

  /// Step 10: Returned documents.
  List<DocuTrackerDocument> get returnedDocuments =>
      _documents.where((d) => d.status == DocumentStatus.returned).toList();

  /// Step 10: Completed documents.
  List<DocuTrackerDocument> get completedDocuments => _documents
      .where(
        (d) =>
            d.status == DocumentStatus.approved ||
            d.status == DocumentStatus.rejected,
      )
      .toList();

  /// Step 10: Admin - escalated documents.
  List<DocuTrackerDocument> get escalatedDocuments =>
      _documents.where((d) => d.status == DocumentStatus.escalated).toList();

  /// Documents flagged by the escalation worker for admin attention.
  List<DocuTrackerDocument> get documentsNeedingAdminIntervention =>
      _documents.where((d) => d.needsAdminIntervention).toList();
  List<DocumentRoutingConfig> get routingConfigs =>
      List.unmodifiable(_routingConfigs);
  List<DocumentPermission> get permissions => List.unmodifiable(_permissions);
  bool get loading => _loading;
  String? get error => _error;
  DocuTrackerDocumentBuilderData? get builderData => _builderData;
  bool get builderLoading => _builderLoading;
  String? get builderError => _builderError;

  /// Load routing configs (Step 1 & 3). Cached for [routingConfigsTtl];
  /// concurrent callers share one request.
  Future<void> loadRoutingConfigs({bool forceRefresh = false}) {
    final inFlight = _routingConfigsInFlight;
    if (inFlight != null && !forceRefresh) return inFlight;
    if (!forceRefresh && _isFresh(_routingConfigsLoadedAt, routingConfigsTtl)) {
      return Future.value();
    }
    late final Future<void> request;
    request = _fetchRoutingConfigs().whenComplete(() {
      if (identical(_routingConfigsInFlight, request)) {
        _routingConfigsInFlight = null;
      }
    });
    _routingConfigsInFlight = request;
    return request;
  }

  /// Does not toggle [loading]: routing configs load alongside documents and
  /// must not end the documents spinner early or blank cached rows.
  Future<void> _fetchRoutingConfigs() async {
    final authGeneration = _authGeneration;
    try {
      final routingConfigs = await _repo.getRoutingConfigs();
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      _routingConfigs = routingConfigs;
      if (_routingConfigs.isEmpty) {
        _routingConfigs = DocumentRoutingConfig.defaults;
      }
      _routingConfigsLoadedAt = _clock();
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      _error = e.toString();
    }
    if (!_isCurrentAuthGeneration(authGeneration)) return;
    notifyListeners();
  }

  Future<void> _reloadDocumentsIfCached() async {
    final userId = _documentsLoadUserId;
    if (userId == null || userId.isEmpty) return;
    await loadDocumentsForUser(
      userId: userId,
      roleId: _documentsLoadRoleId,
      departmentId: _documentsLoadDepartmentId,
      officeId: _documentsLoadOfficeId,
      documentType: _documentsLoadDocumentType,
      status: _documentsLoadStatus,
      isAdmin: _documentsLoadIsAdmin,
      mobileRestricted: _documentsLoadMobileRestricted,
      showLoading: false,
      forceRefresh: true,
    );
  }

  /// Load documents for current user (Step 2: Role-Based Visibility).
  Future<void> loadDocumentsForUser({
    required String userId,
    String? roleId,
    String? departmentId,
    String? officeId,
    String? documentType,
    DocumentStatus? status,
    bool isAdmin = false,
    bool mobileRestricted = false,
    bool showLoading = true,
    bool forceRefresh = false,
  }) {
    final scopeKey = _documentsScopeKey(
      userId: userId,
      roleId: roleId,
      departmentId: departmentId,
      officeId: officeId,
      documentType: documentType,
      status: status,
      isAdmin: isAdmin,
      mobileRestricted: mobileRestricted,
    );
    final hasDataForScope = _documentsDataScopeKey == scopeKey;
    if (!forceRefresh &&
        hasDataForScope &&
        _documentsLoadScopeKey == scopeKey &&
        _isFresh(_documentsLoadedAt, documentsTtl)) {
      return Future.value();
    }
    final inFlight = _documentsInFlight;
    if (!forceRefresh &&
        inFlight != null &&
        _documentsInFlightScopeKey == scopeKey) {
      return inFlight;
    }
    late final Future<void> request;
    request =
        _fetchDocuments(
          scopeKey: scopeKey,
          userId: userId,
          roleId: roleId,
          departmentId: departmentId,
          officeId: officeId,
          documentType: documentType,
          status: status,
          isAdmin: isAdmin,
          mobileRestricted: mobileRestricted,
          // Cached rows stay on screen while a revisit refreshes quietly.
          showLoading: showLoading && !hasDataForScope,
        ).whenComplete(() {
          if (identical(_documentsInFlight, request)) {
            _documentsInFlight = null;
            _documentsInFlightScopeKey = null;
          }
        });
    _documentsInFlight = request;
    _documentsInFlightScopeKey = scopeKey;
    return request;
  }

  Future<void> _fetchDocuments({
    required String scopeKey,
    required String userId,
    String? roleId,
    String? departmentId,
    String? officeId,
    String? documentType,
    DocumentStatus? status,
    required bool isAdmin,
    required bool mobileRestricted,
    required bool showLoading,
  }) async {
    final authGeneration = _authGeneration;
    final requestSeq = ++_documentsRequestSeq;
    final preservePreviousDocuments = _documentsLoadScopeKey == scopeKey;
    _documentsLoadScopeKey = scopeKey;
    _documentsLoadUserId = userId;
    _documentsLoadIsAdmin = isAdmin;
    _documentsLoadRoleId = roleId;
    _documentsLoadDepartmentId = departmentId;
    _documentsLoadOfficeId = officeId;
    _documentsLoadDocumentType = documentType;
    _documentsLoadStatus = status;
    _documentsLoadMobileRestricted = mobileRestricted;
    if (showLoading) {
      _loading = true;
      _error = null;
      notifyListeners();
    }
    var loaded = false;
    try {
      final effectiveIsAdmin = isAdmin && !mobileRestricted;
      if (effectiveIsAdmin) {
        final r = await _repo.listAllDocuments(
          documentType: documentType,
          status: status,
          limit: 100,
        );
        if (!_isCurrentDocumentRequest(authGeneration, scopeKey, requestSeq)) {
          return;
        }
        if (r is DocuTrackerFailure<List<DocuTrackerDocument>>) {
          if (!preservePreviousDocuments) _documents = [];
          _error = r.message;
        } else if (r is DocuTrackerSuccess<List<DocuTrackerDocument>>) {
          _documents = r.value;
          loaded = true;
        } else {
          if (!preservePreviousDocuments) _documents = [];
          _error = 'Could not load documents.';
        }
      } else {
        // Do not pass createdBy for mobile: assignees / routing reviewers must
        // still receive relationship-visible docs; client policy filters further.
        final r = await _repo.listDocumentsForUser(
          userId: userId,
          userRoleId: roleId,
          userDepartmentId: departmentId,
          userOfficeId: officeId,
          documentType: documentType,
          status: status,
          limit: 100,
        );
        if (!_isCurrentDocumentRequest(authGeneration, scopeKey, requestSeq)) {
          return;
        }
        if (r is DocuTrackerFailure<List<DocuTrackerDocument>>) {
          if (!preservePreviousDocuments) _documents = [];
          _error = r.message;
        } else if (r is DocuTrackerSuccess<List<DocuTrackerDocument>>) {
          _documents = DocuTrackerDocumentVisibility.filterForUser(
            r.value,
            userId: userId,
          );
          loaded = true;
        } else {
          if (!preservePreviousDocuments) _documents = [];
          _error = 'Could not load documents.';
        }
      }
      if (mobileRestricted) {
        _documents = DocuTrackerAccessPolicy.filterDocumentsForMobileUser(
          _documents,
          userId: userId,
        );
      }
    } catch (e) {
      if (!_isCurrentDocumentRequest(authGeneration, scopeKey, requestSeq)) {
        return;
      }
      if (!preservePreviousDocuments) _documents = [];
      _error = e.toString();
    }
    if (!_isCurrentDocumentRequest(authGeneration, scopeKey, requestSeq)) {
      return;
    }
    if (loaded) {
      _documentsDataScopeKey = scopeKey;
      _documentsLoadedAt = _clock();
    } else if (!preservePreviousDocuments) {
      _documentsDataScopeKey = null;
    }
    _loading = false;
    notifyListeners();
  }

  bool _isCurrentDocumentRequest(
    int authGeneration,
    String scopeKey,
    int requestSeq,
  ) =>
      _isCurrentAuthGeneration(authGeneration) &&
      _documentsLoadScopeKey == scopeKey &&
      _documentsRequestSeq == requestSeq;

  /// Load permissions (Step 4: Admin Privilege Management).
  Future<void> loadPermissions({
    String? roleId,
    String? userId,
    String? documentType,
    bool userOnly = false,
    bool forceRefresh = false,
  }) {
    final loadKey = [roleId, userId, documentType, userOnly].join('|');
    final inFlight = _permissionsInFlight;
    if (inFlight != null && _permissionsInFlightKey == loadKey) {
      return inFlight;
    }
    if (!forceRefresh &&
        _permissionsLoadKey == loadKey &&
        _isFresh(_permissionsLoadedAt, permissionsTtl)) {
      return Future.value();
    }
    late final Future<void> request;
    request =
        _fetchPermissions(
          loadKey: loadKey,
          roleId: roleId,
          userId: userId,
          documentType: documentType,
          userOnly: userOnly,
        ).whenComplete(() {
          if (identical(_permissionsInFlight, request)) {
            _permissionsInFlight = null;
            _permissionsInFlightKey = null;
          }
        });
    _permissionsInFlight = request;
    _permissionsInFlightKey = loadKey;
    return request;
  }

  Future<void> _fetchPermissions({
    required String loadKey,
    String? roleId,
    String? userId,
    String? documentType,
    required bool userOnly,
  }) async {
    final authGeneration = _authGeneration;
    final showLoading = _permissionsLoadKey != loadKey;
    if (showLoading) {
      _loading = true;
      _error = null;
      notifyListeners();
    }
    try {
      final permissions = await _repo.listPermissions(
        roleId: roleId,
        userId: userId,
        documentType: documentType,
        userOnly: userOnly,
      );
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      _permissions = permissions;
      _permissionsLoadKey = loadKey;
      _permissionsLoadedAt = _clock();
      _error = null;
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      if (_permissionsLoadKey != loadKey) _permissions = [];
      _error = e.toString();
    }
    if (!_isCurrentAuthGeneration(authGeneration)) return;
    if (showLoading) _loading = false;
    notifyListeners();
  }

  /// Active employee names used by admin screens to label permission rows.
  EmployeeDirectoryLookup get employeeDirectory => _employeeDirectory;

  /// Loads the employee directory once per session (refreshed after
  /// [employeeDirectoryTtl]), then resolves any [ids] still missing from it.
  Future<void> loadEmployeeDirectory({
    Iterable<String> ids = const [],
    bool forceRefresh = false,
  }) async {
    final authGeneration = _authGeneration;
    final inFlight = _employeeDirectoryInFlight;
    if (inFlight != null) {
      await inFlight;
    } else if (forceRefresh ||
        !_isFresh(_employeeDirectoryLoadedAt, employeeDirectoryTtl)) {
      late final Future<void> request;
      request = _fetchEmployeeDirectory().whenComplete(() {
        if (identical(_employeeDirectoryInFlight, request)) {
          _employeeDirectoryInFlight = null;
        }
      });
      _employeeDirectoryInFlight = request;
      await request;
    }
    if (ids.isEmpty || !_isCurrentAuthGeneration(authGeneration)) return;
    final directory = _employeeDirectory;
    final missing = ids.where((id) => directory[id] == null).toList();
    if (missing.isEmpty) return;
    await directory.ensureIds(missing);
    if (_isCurrentAuthGeneration(authGeneration)) notifyListeners();
  }

  Future<void> _fetchEmployeeDirectory() async {
    final authGeneration = _authGeneration;
    final directory = EmployeeDirectoryLookup();
    await directory.load();
    if (!_isCurrentAuthGeneration(authGeneration) || !directory.isLoaded) {
      return;
    }
    _employeeDirectory = directory;
    _employeeDirectoryLoadedAt = _clock();
    notifyListeners();
  }

  /// Get routing config for document type (Step 3).
  DocumentRoutingConfig? getRoutingConfigForType(DocumentType type) {
    for (final c in _routingConfigs) {
      if (c.documentType == type) return c;
    }
    return null;
  }

  /// True when the document type has at least one enabled workflow step.
  bool hasRunnableWorkflowForType(DocumentType type) {
    final cfg = getRoutingConfigForType(type);
    if (cfg == null) return false;
    return cfg.steps.any((s) => s.enabled && s.stepOrder > 0);
  }

  /// User-facing hint when workflow routing is missing or empty.
  String? workflowConfigIssueForType(DocumentType type) {
    final cfg = getRoutingConfigForType(type);
    if (cfg == null) {
      return 'No workflow is configured for ${type.displayName}. '
          'Ask an admin to set up routing in DocuTracker → Admin → Workflows.';
    }
    final enabled = cfg.steps
        .where((s) => s.enabled && s.stepOrder > 0)
        .toList();
    if (enabled.isEmpty) {
      return 'The ${type.displayName} workflow has no active steps. '
          'An admin must add at least one step with assignees and save.';
    }
    return null;
  }

  /// Load document history for audit trail (Step 9).
  Future<void> loadDocumentHistory(String documentId) async {
    final authGeneration = _authGeneration;
    try {
      final history = await _repo.listDocumentHistory(documentId);
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      _documentHistory = history;
      _documentHistoryLoadDocumentId = documentId;
      _error = null;
      notifyListeners();
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      if (_documentHistoryLoadDocumentId != documentId) {
        _documentHistory = [];
      }
      _error = e.toString().trim().isEmpty
          ? 'Could not load document activity.'
          : e.toString();
      notifyListeners();
    }
  }

  /// Load notifications for user (Step 7).
  Future<void> loadNotifications({bool forceRefresh = false}) async {
    final authGeneration = _authGeneration;
    final request = ++_notificationRequest;
    if (forceRefresh) _notifications = [];
    try {
      final notifications = await _notificationService.fetchMyNotifications();
      if (!_isCurrentAuthGeneration(authGeneration) ||
          request != _notificationRequest) {
        return;
      }
      if (_error == null && listEquals(notifications, _notifications)) return;
      _notifications = notifications;
      _error = null;
      notifyListeners();
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration) ||
          request != _notificationRequest) {
        return;
      }
      _notifications = [];
      _error = e.toString().trim().isEmpty
          ? 'Could not load notifications.'
          : e.toString();
      notifyListeners();
    }
  }

  /// Persists read state using the latest server-authorized notification.
  Future<bool> markNotificationRead(String notificationId) async {
    final authGeneration = _authGeneration;
    final updated = await _repo.markNotificationRead(notificationId);
    if (!_isCurrentAuthGeneration(authGeneration)) return false;
    ++_notificationRequest;
    _notifications = [
      for (final notice in _notifications)
        if (notice.id != notificationId)
          notice
        else if (updated != null)
          updated,
    ];
    notifyListeners();
    return updated != null;
  }

  Future<bool> markAllNotificationsRead() async {
    final authGeneration = _authGeneration;
    final updated = await _repo.markAllNotificationsRead();
    if (!_isCurrentAuthGeneration(authGeneration)) return false;
    await loadNotifications(forceRefresh: true);
    return updated != null && _isCurrentAuthGeneration(authGeneration);
  }

  /// Reassigns the current step through the existing admin recovery route,
  /// then reloads the document and its full history. Returns the backend
  /// error message when the reassignment is rejected.
  Future<String?> recoverDocumentAssignment({
    required String documentId,
    required String assigneeId,
    required String remarks,
  }) async {
    final authGeneration = _authGeneration;
    final result = await _repo.recoverDocumentAssignment(
      documentId: documentId,
      currentHolderId: assigneeId,
      remarks: remarks,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) {
      return 'The session changed before recovery finished.';
    }
    switch (result) {
      case DocuTrackerFailure<DocuTrackerDocument>(:final message):
        return message.isEmpty
            ? 'The assignment could not be recovered.'
            : message;
      case DocuTrackerSuccess<DocuTrackerDocument>():
        await refreshDocument(documentId, reloadHistory: true);
        return null;
    }
  }

  /// Refresh a single document from backend and update local state.
  /// Useful when server-side workflows (escalation worker) update status/holder.
  Future<void> refreshDocument(
    String documentId, {
    bool reloadHistory = false,
  }) async {
    final authGeneration = _authGeneration;
    try {
      final res = await _repo.getDocument(documentId);
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      if (res is DocuTrackerFailure<DocuTrackerDocument>) {
        if (const {401, 403, 404}.contains(res.statusCode)) {
          discardDocumentContent(documentId);
        }
        _error = res.message.isNotEmpty
            ? res.message
            : 'Could not refresh document.';
        notifyListeners();
        return;
      }
      if (res is! DocuTrackerSuccess<DocuTrackerDocument>) return;
      _upsertLocalDocument(res.value);
      if (reloadHistory) {
        await loadDocumentHistory(documentId);
        if (!_isCurrentAuthGeneration(authGeneration)) return;
      }
      notifyListeners();
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      _error = e.toString();
      notifyListeners();
    }
  }

  /// Latest copy of one document, or null when it cannot be fetched. Unlike
  /// [refreshDocument], a failure does not set the screen-wide [error].
  Future<DocuTrackerDocument?> fetchDocument(String documentId) async {
    final authGeneration = _authGeneration;
    try {
      final res = await _repo.getDocument(documentId);
      if (!_isCurrentAuthGeneration(authGeneration)) return null;
      if (res is! DocuTrackerSuccess<DocuTrackerDocument>) return null;
      _upsertLocalDocument(res.value);
      notifyListeners();
      return res.value;
    } catch (_) {
      return null;
    }
  }

  /// Active employees, used to suggest default Memo signers. Empty when the
  /// directory is unavailable.
  Future<List<EmployeeDirectoryEntry>> loadEmployeeDirectoryEntries() async {
    final lookup = EmployeeDirectoryLookup();
    await lookup.load();
    return lookup.isLoaded ? lookup.entries : const <EmployeeDirectoryEntry>[];
  }

  /// Removes an unsubmitted draft from the list.
  Future<bool> deleteDraft(DocuTrackerDocument doc) async {
    final id = doc.id;
    if (id == null || id.isEmpty) return false;
    final authGeneration = _authGeneration;
    _loading = true;
    _error = null;
    notifyListeners();
    try {
      final result = await _repo.deleteDocument(id);
      if (!_isCurrentAuthGeneration(authGeneration)) return false;
      if (result is DocuTrackerFailure<bool>) {
        _error = result.message.isNotEmpty
            ? result.message
            : 'Could not delete the draft.';
        return false;
      }
      _documents = _documents.where((item) => item.id != id).toList();
      _departmentQueue = _departmentQueue
          .where((item) => item.id != id)
          .toList();
      return true;
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return false;
      _error = e.toString();
      return false;
    } finally {
      if (_isCurrentAuthGeneration(authGeneration)) {
        _loading = false;
        notifyListeners();
      }
    }
  }

  /// Create document and start workflow.
  Future<DocuTrackerDocument?> createDocument({
    required String title,
    required DocumentType documentType,
    String? description,
    String? filePath,
    String? fileName,
    required String createdBy,
    DocumentClassification classification = DocumentClassification.internal,
  }) async {
    final authGeneration = _authGeneration;
    _loading = true;
    _error = null;
    notifyListeners();
    try {
      final doc = DocuTrackerDocument(
        documentType: documentType.value,
        classification: classification,
        title: title,
        description: description,
        filePath: filePath,
        fileName: fileName,
        createdBy: createdBy,
      );

      // Delegate to backend workflow engine so creation is transactional:
      // doc insert + routing_record step 1 + history + notification.
      final created = await _repo.createDocument(doc);
      if (!_isCurrentAuthGeneration(authGeneration)) return null;
      if (created is DocuTrackerFailure<DocuTrackerDocument>) {
        _error = created.message.isNotEmpty
            ? created.message
            : 'Failed to create document.';
        _loading = false;
        notifyListeners();
        return null;
      }
      if (created is! DocuTrackerSuccess<DocuTrackerDocument>) {
        _error = 'Failed to create document.';
        _loading = false;
        notifyListeners();
        return null;
      }

      if (!created.value.contentRedacted) {
        _documents = [created.value, ..._documents];
      }
      _departmentQueueLoadedAt = null;
      _loading = false;
      notifyListeners();
      return created.value;
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return null;
      _error = e.toString();
      _loading = false;
      notifyListeners();
      return null;
    }
  }

  Future<DocuTrackerDocument?> registerExistingDocument({
    required DocumentType documentType,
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
    final authGeneration = _authGeneration;
    _loading = true;
    _error = null;
    notifyListeners();
    try {
      final result = await _repo.registerExistingDocument(
        documentType: documentType.value,
        title: title,
        documentFormat: documentFormat,
        registrationAcknowledged: registrationAcknowledged,
        idempotencyKey: idempotencyKey,
        classification: classification,
        officialDocumentNumber: officialDocumentNumber,
        description: description,
        originalDocumentDate: originalDocumentDate,
        physicalPageCount: physicalPageCount,
        physicalCondition: physicalCondition,
        physicalConditionNotes: physicalConditionNotes,
        supportingAttachmentsSummary: supportingAttachmentsSummary,
        fileBytes: fileBytes,
        fileName: fileName,
      );
      if (!_isCurrentAuthGeneration(authGeneration)) return null;
      if (result is DocuTrackerFailure<DocuTrackerDocument>) {
        _error = result.message.isNotEmpty
            ? result.message
            : 'Could not register document.';
        _loading = false;
        notifyListeners();
        return null;
      }
      if (result is! DocuTrackerSuccess<DocuTrackerDocument>) {
        _error = 'Could not register document.';
        _loading = false;
        notifyListeners();
        return null;
      }
      final existingIndex = _documents.indexWhere(
        (doc) => doc.id != null && doc.id == result.value.id,
      );
      if (result.value.contentRedacted) {
        _documents = _documents
            .where((doc) => doc.id != result.value.id)
            .toList();
      } else if (existingIndex >= 0) {
        _documents = List<DocuTrackerDocument>.from(_documents)
          ..[existingIndex] = result.value;
      } else {
        _documents = [result.value, ..._documents];
      }
      _departmentQueueLoadedAt = null;
      _loading = false;
      notifyListeners();
      return result.value;
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return null;
      _error = e.toString();
      _loading = false;
      notifyListeners();
      return null;
    }
  }

  Future<DocuTrackerDocument?> updateDocumentMetadata({
    required String documentId,
    String? title,
    String? description,
    DocumentClassification? classification,
    String? classificationReason,
  }) async {
    final authGeneration = _authGeneration;
    final result = await _repo.updateDocumentMetadata(
      documentId: documentId,
      title: title,
      description: description,
      classification: classification,
      classificationReason: classificationReason,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    switch (result) {
      case DocuTrackerSuccess<DocuTrackerDocument>(:final value):
        final index = _documents.indexWhere((item) => item.id == documentId);
        if (index >= 0) {
          _documents = List<DocuTrackerDocument>.from(_documents)
            ..[index] = value;
        }
        _error = null;
        notifyListeners();
        return value;
      case DocuTrackerFailure<DocuTrackerDocument>(:final message):
        _error = message;
        notifyListeners();
        return null;
    }
  }

  Future<Uint8List?> loadDocumentPrintBackground(String documentId) async {
    final authGeneration = _authGeneration;
    final result = await _repo.getDocumentPrintBackground(documentId);
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    return switch (result) {
      DocuTrackerSuccess<Uint8List>(:final value) => value,
      DocuTrackerFailure<Uint8List>() => null,
    };
  }

  Future<DocuTrackerDocumentBuilderData?> loadDocumentBuilder(
    String documentId,
  ) async {
    final authGeneration = _authGeneration;
    _builderLoading = true;
    _builderError = null;
    notifyListeners();
    final result = await _repo.getDocumentBuilder(documentId);
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    _builderLoading = false;
    switch (result) {
      case DocuTrackerSuccess<DocuTrackerDocumentBuilderData>(:final value):
        _builderData = value;
        notifyListeners();
        return value;
      case DocuTrackerFailure<DocuTrackerDocumentBuilderData>(:final message):
        _builderError = message;
        notifyListeners();
        return null;
    }
  }

  Future<DocuTrackerDocumentBuilderData?> saveDocumentBuilder({
    required String documentId,
    required List<DocuTrackerDocumentPage> pages,
    required List<DocuTrackerSignatureField> signatureFields,
    required int revision,
  }) async {
    if (_builderLoading) return null;
    final authGeneration = _authGeneration;
    _builderLoading = true;
    _builderError = null;
    notifyListeners();
    final result = await _repo.saveDocumentBuilder(
      documentId: documentId,
      pages: pages,
      signatureFields: signatureFields,
      revision: revision,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    _builderLoading = false;
    switch (result) {
      case DocuTrackerSuccess<DocuTrackerDocumentBuilderData>(:final value):
        _builderData = value;
        invalidateDocuments();
        notifyListeners();
        return value;
      case DocuTrackerFailure<DocuTrackerDocumentBuilderData>(:final message):
        _builderError = message;
        notifyListeners();
        return null;
    }
  }

  Future<List<DocuTrackerSignatureAsset>> listSavedSignatures() async {
    final result = await _repo.listSavedSignatureAssets();
    return switch (result) {
      DocuTrackerSuccess<List<DocuTrackerSignatureAsset>>(:final value) =>
        value,
      DocuTrackerFailure<List<DocuTrackerSignatureAsset>>(:final message) =>
        throw Exception(message),
    };
  }

  Future<DocuTrackerLinkedSourceDocument> loadLinkedSourceDocument({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
  }) async {
    final result = await _repo.getLinkedSourceDocument(
      sourceModule: sourceModule,
      sourceTable: sourceTable,
      sourceRecordId: sourceRecordId,
    );
    return switch (result) {
      DocuTrackerSuccess<DocuTrackerLinkedSourceDocument>(:final value) =>
        value,
      DocuTrackerFailure<DocuTrackerLinkedSourceDocument>(:final message) =>
        throw Exception(message),
    };
  }

  Future<DocuTrackerSignatureAsset> createSavedSignature({
    required Uint8List imageBytes,
    required String mimeType,
    required String sourceType,
    required String displayName,
  }) async {
    final result = await _repo.createSignatureAsset(
      imageBytes: imageBytes,
      mimeType: mimeType,
      sourceType: sourceType,
      displayName: displayName,
      saveForReuse: true,
    );
    return switch (result) {
      DocuTrackerSuccess<DocuTrackerSignatureAsset>(:final value) => value,
      DocuTrackerFailure<DocuTrackerSignatureAsset>(:final message) =>
        throw Exception(message),
    };
  }

  Future<DocuTrackerSignatureAsset> renameSavedSignature({
    required String assetId,
    required String displayName,
  }) async {
    final result = await _repo.renameSavedSignatureAsset(
      assetId: assetId,
      displayName: displayName,
    );
    return switch (result) {
      DocuTrackerSuccess<DocuTrackerSignatureAsset>(:final value) => value,
      DocuTrackerFailure<DocuTrackerSignatureAsset>(:final message) =>
        throw Exception(message),
    };
  }

  Future<void> removeSavedSignature(String assetId) async {
    final result = await _repo.removeSavedSignatureAsset(assetId);
    switch (result) {
      case DocuTrackerSuccess<void>():
        return;
      case DocuTrackerFailure<void>(:final message):
        throw Exception(message);
    }
  }

  bool get sourceSignatureLoading => _sourceSignatureLoading;
  String? get sourceSignatureError => _sourceSignatureError;
  List<DocuTrackerRspSignatureRequest> get sourceSignatureRequests =>
      List.unmodifiable(_sourceSignatureRequests);
  bool get sourceSignatureRequestsLoading => _sourceSignatureRequestsLoading;
  String? get sourceSignatureRequestsError => _sourceSignatureRequestsError;

  List<DocuTrackerRspSignatureRequest> get rspSignatureRequests =>
      sourceSignatureRequests
          .where((request) => request.sourceModule == 'rsp')
          .toList(growable: false);
  bool get rspSignatureRequestsLoading => sourceSignatureRequestsLoading;
  String? get rspSignatureRequestsError => sourceSignatureRequestsError;

  /// Pending RSP/L&D signature requests. Cached for
  /// [sourceSignatureRequestsTtl]; concurrent callers (dashboard polling and
  /// the documents screen) share one request.
  Future<void> loadSourceSignatureRequests({bool forceRefresh = false}) {
    final inFlight = _sourceSignatureRequestsInFlight;
    if (inFlight != null) return inFlight;
    if (!forceRefresh &&
        _isFresh(
          _sourceSignatureRequestsLoadedAt,
          sourceSignatureRequestsTtl,
        )) {
      return Future.value();
    }
    late final Future<void> request;
    request = _fetchSourceSignatureRequests().whenComplete(() {
      if (identical(_sourceSignatureRequestsInFlight, request)) {
        _sourceSignatureRequestsInFlight = null;
      }
    });
    _sourceSignatureRequestsInFlight = request;
    return request;
  }

  Future<void> _fetchSourceSignatureRequests() async {
    final authGeneration = _authGeneration;
    // Show the spinner only before the first result; refreshes happen in place.
    final blocking = _sourceSignatureRequestsLoadedAt == null;
    if (blocking) {
      _sourceSignatureRequestsLoading = true;
      _sourceSignatureRequestsError = null;
      notifyListeners();
    }
    final results = await Future.wait([
      _repo.getSourceSignatureRequests(sourceModule: 'rsp'),
      _repo.getSourceSignatureRequests(sourceModule: 'ld'),
    ]);
    if (!_isCurrentAuthGeneration(authGeneration)) return;
    _sourceSignatureRequestsLoading = false;
    final requests = <DocuTrackerRspSignatureRequest>[];
    final errors = <String>[];
    for (final result in results) {
      switch (result) {
        case DocuTrackerSuccess<List<DocuTrackerRspSignatureRequest>>(
          :final value,
        ):
          requests.addAll(value);
        case DocuTrackerFailure<List<DocuTrackerRspSignatureRequest>>(
          :final message,
        ):
          errors.add(message);
      }
    }
    _sourceSignatureRequests = requests;
    _sourceSignatureRequestsError = errors.isEmpty ? null : errors.join(' ');
    if (errors.isEmpty) _sourceSignatureRequestsLoadedAt = _clock();
    notifyListeners();
  }

  Future<void> loadRspSignatureRequests() => loadSourceSignatureRequests();

  /// Reacts to a live RSP/L&D notification. `form_signature` refreshes the
  /// signature requests in place once they have been loaded this session;
  /// `training` marks source-backed documents stale. Recruitment records are
  /// not listed in DocuTracker, so `recruitment` changes nothing here.
  void handleSourceModuleNotification(String? category) {
    switch ((category ?? '').trim().toLowerCase()) {
      case 'form_signature':
        if (_sourceSignatureRequestsLoadedAt == null) return;
        unawaited(loadSourceSignatureRequests(forceRefresh: true));
      case 'training':
        invalidateDocuments();
    }
  }

  List<String> get reviewedDepartmentNames => [
    for (final department in _reviewedDepartments) department.name,
  ];
  List<DocuTrackerDocument> get departmentQueue =>
      List.unmodifiable(_departmentQueue);

  /// Submitted documents from departments the user reviews. Cached for
  /// [departmentQueueTtl] and refreshed in place.
  Future<void> loadDepartmentQueue({bool forceRefresh = false}) {
    final inFlight = _departmentQueueInFlight;
    if (inFlight != null) return inFlight;
    if (!forceRefresh &&
        _isFresh(_departmentQueueLoadedAt, departmentQueueTtl)) {
      return Future.value();
    }
    late final Future<void> request;
    request = _fetchDepartmentQueue().whenComplete(() {
      if (identical(_departmentQueueInFlight, request)) {
        _departmentQueueInFlight = null;
      }
    });
    _departmentQueueInFlight = request;
    return request;
  }

  Future<void> _fetchDepartmentQueue() async {
    final authGeneration = _authGeneration;
    final departments = await _repo.listReviewedDepartments();
    if (!_isCurrentAuthGeneration(authGeneration)) return;
    var queue = const <DocuTrackerDocument>[];
    if (departments.isNotEmpty) {
      final result = await _repo.listDepartmentQueue(limit: 100);
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      if (result is DocuTrackerSuccess<List<DocuTrackerDocument>>) {
        queue = result.value;
      }
    }
    _reviewedDepartments = departments;
    _departmentQueue = queue;
    _departmentQueueLoadedAt = _clock();
    notifyListeners();
  }

  Future<DocuTrackerSourceSignatureBundle?> loadSourceSignatures({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
  }) async {
    final authGeneration = _authGeneration;
    _sourceSignatureLoading = true;
    _sourceSignatureError = null;
    notifyListeners();
    final result = await _repo.getSourceSignatures(
      sourceModule: sourceModule,
      sourceTable: sourceTable,
      sourceRecordId: sourceRecordId,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    _sourceSignatureLoading = false;
    switch (result) {
      case DocuTrackerSuccess<DocuTrackerSourceSignatureBundle>(:final value):
        notifyListeners();
        return value;
      case DocuTrackerFailure<DocuTrackerSourceSignatureBundle>(:final message):
        _sourceSignatureError = message;
        notifyListeners();
        return null;
    }
  }

  Future<DocuTrackerSourceSignatureBundle?> signSourceApplicant({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
    String? signatureAssetId,
    Uint8List? imageBytes,
    String mimeType = 'image/png',
    String sourceType = 'drawn',
    bool saveForReuse = false,
  }) async {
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

  Future<DocuTrackerSourceSignatureBundle?> signSourceSignature({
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
    if (_sourceSignatureLoading) return null;
    final authGeneration = _authGeneration;
    _sourceSignatureLoading = true;
    _sourceSignatureError = null;
    notifyListeners();
    final result = await _repo.signSourceSignature(
      sourceModule: sourceModule,
      sourceTable: sourceTable,
      sourceRecordId: sourceRecordId,
      slotKey: slotKey,
      signatureAssetId: signatureAssetId,
      imageBytes: imageBytes,
      mimeType: mimeType,
      sourceType: sourceType,
      saveForReuse: saveForReuse,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    _sourceSignatureLoading = false;
    switch (result) {
      case DocuTrackerSuccess<DocuTrackerSourceSignatureBundle>(:final value):
        _sourceSignatureRequestsLoadedAt = null;
        notifyListeners();
        return value;
      case DocuTrackerFailure<DocuTrackerSourceSignatureBundle>(:final message):
        _sourceSignatureError = message;
        notifyListeners();
        return null;
    }
  }

  Future<DocuTrackerSourceSignatureBundle?> assignSourceSignature({
    required String sourceModule,
    required String sourceTable,
    required String sourceRecordId,
    required String slotKey,
    required String assignedSignerId,
    String? recoveryRemarks,
  }) async {
    if (_sourceSignatureLoading) return null;
    final authGeneration = _authGeneration;
    _sourceSignatureLoading = true;
    _sourceSignatureError = null;
    notifyListeners();
    final result = await _repo.assignSourceSignature(
      sourceModule: sourceModule,
      sourceTable: sourceTable,
      sourceRecordId: sourceRecordId,
      slotKey: slotKey,
      assignedSignerId: assignedSignerId,
      recoveryRemarks: recoveryRemarks,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    _sourceSignatureLoading = false;
    switch (result) {
      case DocuTrackerSuccess<DocuTrackerSourceSignatureBundle>(:final value):
        _sourceSignatureRequestsLoadedAt = null;
        notifyListeners();
        return value;
      case DocuTrackerFailure<DocuTrackerSourceSignatureBundle>(:final message):
        _sourceSignatureError = message;
        notifyListeners();
        return null;
    }
  }

  Future<DocuTrackerDocumentBuilderData?> signDocumentField({
    required String documentId,
    required String fieldId,
    String? signatureAssetId,
    Uint8List? imageBytes,
    String mimeType = 'image/png',
    String sourceType = 'drawn',
    bool saveForReuse = false,
  }) async {
    if (_builderLoading) return null;
    final authGeneration = _authGeneration;
    _builderLoading = true;
    _builderError = null;
    notifyListeners();
    final result = await _repo.signDocumentField(
      documentId: documentId,
      fieldId: fieldId,
      signatureAssetId: signatureAssetId,
      imageBytes: imageBytes,
      mimeType: mimeType,
      sourceType: sourceType,
      saveForReuse: saveForReuse,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    _builderLoading = false;
    switch (result) {
      case DocuTrackerSuccess<DocuTrackerDocumentBuilderData>(:final value):
        _builderData = value;
        invalidateDocuments();
        notifyListeners();
        return value;
      case DocuTrackerFailure<DocuTrackerDocumentBuilderData>(:final message):
        _builderError = message;
        notifyListeners();
        return null;
    }
  }

  Future<DocuTrackerDocumentBuilderData?> addOwnSignatureField({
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
    if (_builderLoading) return null;
    final authGeneration = _authGeneration;
    _builderLoading = true;
    _builderError = null;
    notifyListeners();
    final result = await _repo.addOwnSignatureField(
      documentId: documentId,
      supplementalOriginalFieldId: supplementalOriginalFieldId,
      pageNumber: pageNumber,
      x: x,
      y: y,
      width: width,
      height: height,
      label: label,
      signatureAssetId: signatureAssetId,
      imageBytes: imageBytes,
      mimeType: mimeType,
      sourceType: sourceType,
      saveForReuse: saveForReuse,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    _builderLoading = false;
    switch (result) {
      case DocuTrackerSuccess<DocuTrackerDocumentBuilderData>(:final value):
        _builderData = value;
        invalidateDocuments();
        notifyListeners();
        return value;
      case DocuTrackerFailure<DocuTrackerDocumentBuilderData>(:final message):
        _builderError = message;
        notifyListeners();
        return null;
    }
  }

  Future<DocuTrackerDocumentBuilderData?> moveSignedDocumentField({
    required String documentId,
    required String fieldId,
    required double x,
    required double y,
  }) async {
    if (_builderLoading) return null;
    final authGeneration = _authGeneration;
    _builderLoading = true;
    _builderError = null;
    notifyListeners();
    final result = await _repo.moveSignedDocumentField(
      documentId: documentId,
      fieldId: fieldId,
      x: x,
      y: y,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    _builderLoading = false;
    switch (result) {
      case DocuTrackerSuccess<DocuTrackerDocumentBuilderData>(:final value):
        _builderData = value;
        invalidateDocuments();
        notifyListeners();
        return value;
      case DocuTrackerFailure<DocuTrackerDocumentBuilderData>(:final message):
        _builderError = message;
        notifyListeners();
        return null;
    }
  }

  /// Submit document to start workflow (Step 10).
  Future<bool> submitDocument(
    DocuTrackerDocument doc, {
    required String actionBy,
    String? remarks,
  }) async {
    return _transitionWithAction(
      doc: doc,
      action: 'submit',
      actionBy: actionBy,
      remarks: remarks,
      failureMessage: 'Failed to submit document.',
    );
  }

  /// Forward document to next reviewer (Step 3, Step 8).
  Future<bool> forwardDocument(
    DocuTrackerDocument doc, {
    required String actionBy,
    String? remarks,
    DocuTrackerTransitionSignature? signature,
    String? expectedWorkflowState,
    bool workflowLockHeld = false,
  }) async {
    return _transitionWithAction(
      doc: doc,
      action: 'forward',
      actionBy: actionBy,
      remarks: remarks,
      signature: signature,
      expectedWorkflowState: expectedWorkflowState,
      workflowLockHeld: workflowLockHeld,
      failureMessage: 'Failed to forward document.',
    );
  }

  /// Approve document (Step 8).
  Future<bool> approveDocument(
    DocuTrackerDocument doc, {
    String? remarks,
    required String actionBy,
    DocuTrackerTransitionSignature? signature,
    String? expectedWorkflowState,
    bool workflowLockHeld = false,
  }) async {
    return _transitionWithAction(
      doc: doc,
      action: 'approve',
      actionBy: actionBy,
      remarks: remarks,
      signature: signature,
      expectedWorkflowState: expectedWorkflowState,
      workflowLockHeld: workflowLockHeld,
      failureMessage: 'Failed to approve document.',
    );
  }

  /// Reject document (Step 8).
  Future<bool> rejectDocument(
    DocuTrackerDocument doc, {
    String? remarks,
    required String actionBy,
  }) async {
    return _transitionWithAction(
      doc: doc,
      action: 'reject',
      actionBy: actionBy,
      remarks: remarks,
      failureMessage: 'Failed to reject document.',
    );
  }

  /// Return document to previous step (Step 8).
  Future<bool> returnDocument(
    DocuTrackerDocument doc, {
    String? remarks,
    required String actionBy,
  }) async {
    return _transitionWithAction(
      doc: doc,
      action: 'return',
      actionBy: actionBy,
      remarks: remarks,
      failureMessage: 'Failed to return document.',
    );
  }

  /// Add remark/comment to document (Step 8).
  Future<bool> addRemark(
    DocuTrackerDocument doc, {
    required String actorId,
    required String remarks,
  }) async {
    if (doc.id == null || remarks.trim().isEmpty) return false;
    final authGeneration = _authGeneration;
    final ok = await _workflowService.addDocumentRemark(
      documentId: doc.id!,
      remarks: remarks.trim(),
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return false;
    if (!ok) {
      _error = 'Failed to add remark.';
      notifyListeners();
    }
    return ok;
  }

  /// Save permission (Step 4: Admin Privilege Management).
  Future<void> savePermission(DocumentPermission perm) async {
    final authGeneration = _authGeneration;
    try {
      await _repo.savePermission(perm);
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      _permissionsLoadedAt = null;
      await loadPermissions(forceRefresh: true);
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return;
      _error = e.toString();
      notifyListeners();
    }
  }

  void clearError() {
    _error = null;
    notifyListeners();
  }

  Future<DocuTrackerDocument?> uploadAttachment({
    required String documentId,
    required List<int> fileBytes,
    required String fileName,
  }) async {
    final authGeneration = _authGeneration;
    _error = null;
    final res = await _repo.uploadAttachment(
      documentId: documentId,
      fileBytes: fileBytes,
      fileName: fileName,
    );
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    if (res is DocuTrackerFailure<DocuTrackerDocument>) {
      _error = res.message.isNotEmpty ? res.message : 'Upload failed.';
      notifyListeners();
      return null;
    }
    if (res is! DocuTrackerSuccess<DocuTrackerDocument>) return null;
    _upsertLocalDocument(res.value);
    notifyListeners();
    return res.value;
  }

  Future<DocuTrackerDocument?> removeAttachment(String documentId) async {
    final authGeneration = _authGeneration;
    _error = null;
    final res = await _repo.removeAttachment(documentId);
    if (!_isCurrentAuthGeneration(authGeneration)) return null;
    if (res is DocuTrackerFailure<DocuTrackerDocument>) {
      _error = res.message.isNotEmpty ? res.message : 'Could not remove file.';
      notifyListeners();
      return null;
    }
    if (res is! DocuTrackerSuccess<DocuTrackerDocument>) return null;
    _upsertLocalDocument(res.value);
    notifyListeners();
    return res.value;
  }

  Future<List<int>?> getAttachmentBytes(
    String documentId, {
    bool download = false,
  }) async {
    final authGeneration = _authGeneration;
    try {
      final bytes = await _repo.getAttachmentBytes(
        documentId,
        download: download,
      );
      return _isCurrentAuthGeneration(authGeneration) ? bytes : null;
    } catch (e) {
      if (!_isCurrentAuthGeneration(authGeneration)) return null;
      _error = e.toString();
      notifyListeners();
      rethrow;
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _authGeneration += 1;
    super.dispose();
  }
}
