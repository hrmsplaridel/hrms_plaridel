import 'dart:convert';

/// One row from GET /api/leave/ledger (balance movement audit).
class LeaveBalanceLedgerEntry {
  const LeaveBalanceLedgerEntry({
    required this.id,
    required this.userId,
    this.employeeName,
    required this.leaveType,
    required this.action,
    required this.affectedBucket,
    required this.daysChanged,
    this.oldValue,
    this.newValue,
    this.relatedLeaveRequestId,
    this.actorUserId,
    this.actorName,
    required this.actorKind,
    this.remarks,
    this.metadataJson,
    required this.createdAt,
  });

  final String id;
  final String userId;
  final String? employeeName;
  final String leaveType;
  final String action;
  final String affectedBucket;
  final double daysChanged;
  final double? oldValue;
  final double? newValue;
  final String? relatedLeaveRequestId;
  final String? actorUserId;
  final String? actorName;
  final String actorKind;
  final String? remarks;
  final Map<String, dynamic>? metadataJson;
  final DateTime createdAt;

  factory LeaveBalanceLedgerEntry.fromJson(Map<String, dynamic> json) {
    DateTime parseDt(dynamic v) {
      if (v == null) return DateTime.fromMillisecondsSinceEpoch(0);
      if (v is DateTime) return v;
      return DateTime.tryParse(v.toString()) ??
          DateTime.fromMillisecondsSinceEpoch(0);
    }

    Map<String, dynamic>? meta;
    final m = json['metadata_json'];
    if (m is Map<String, dynamic>) {
      meta = m;
    } else if (m is String && m.isNotEmpty) {
      try {
        meta = Map<String, dynamic>.from(jsonDecode(m) as Map);
      } catch (_) {}
    }

    return LeaveBalanceLedgerEntry(
      id: json['id']?.toString() ?? '',
      userId: json['user_id']?.toString() ?? '',
      employeeName: json['employee_name']?.toString(),
      leaveType: json['leave_type']?.toString() ?? '',
      action: json['action']?.toString() ?? '',
      affectedBucket: json['affected_bucket']?.toString() ?? '',
      daysChanged: _parseDouble(json['days_changed']) ?? 0,
      oldValue: _parseDouble(json['old_value']),
      newValue: _parseDouble(json['new_value']),
      relatedLeaveRequestId: json['related_leave_request_id']?.toString(),
      actorUserId: json['actor_user_id']?.toString(),
      actorName: json['actor_name']?.toString(),
      actorKind: json['actor_kind']?.toString() ?? 'user',
      remarks: json['remarks']?.toString(),
      metadataJson: meta,
      createdAt: parseDt(json['created_at']),
    );
  }

  static double? _parseDouble(dynamic v) {
    if (v == null) return null;
    if (v is num) return v.toDouble();
    return double.tryParse(v.toString());
  }
}

/// Paged response from GET /api/leave/ledger.
class LeaveLedgerResult {
  const LeaveLedgerResult({
    required this.total,
    required this.limit,
    required this.offset,
    required this.rows,
    required this.summaryEarned,
    required this.summaryUsed,
    required this.summaryPending,
    required this.summaryAdjusted,
    this.accrualPostings = const [],
    this.openingHistory = const [],
  });

  final int total;
  final int limit;
  final int offset;
  final List<LeaveBalanceLedgerEntry> rows;
  final double summaryEarned;
  final double summaryUsed;
  final double summaryPending;
  final double summaryAdjusted;
  final List<LeaveAccrualPosting> accrualPostings;

  /// Paper leave card lines that explain the verified opening balance.
  final List<LeaveOpeningHistoryEntry> openingHistory;

  factory LeaveLedgerResult.fromJson(Map<String, dynamic> json) {
    final list = json['rows'];
    final rows = <LeaveBalanceLedgerEntry>[];
    if (list is List) {
      for (final e in list) {
        if (e is Map<String, dynamic>) {
          rows.add(LeaveBalanceLedgerEntry.fromJson(e));
        }
      }
    }
    final summary = json['summary'];
    final summaryMap = summary is Map ? summary : const <String, dynamic>{};
    double summaryValue(String key) {
      final value = summaryMap[key];
      return value is num ? value.toDouble() : double.tryParse('$value') ?? 0;
    }

    return LeaveLedgerResult(
      accrualPostings: (json['accrual_postings'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => LeaveAccrualPosting.fromJson(row))
          .toList(),
      openingHistory: (json['opening_history'] as List? ?? const [])
          .whereType<Map>()
          .map(LeaveOpeningHistoryEntry.fromJson)
          .toList(),
      total: (json['total'] is num)
          ? (json['total'] as num).toInt()
          : int.tryParse('${json['total']}') ?? 0,
      limit: (json['limit'] is num) ? (json['limit'] as num).toInt() : 50,
      offset: (json['offset'] is num) ? (json['offset'] as num).toInt() : 0,
      rows: rows,
      summaryEarned: summaryValue('earned'),
      summaryUsed: summaryValue('used'),
      summaryPending: summaryValue('pending'),
      summaryAdjusted: summaryValue('adjusted'),
    );
  }
}

class LeaveAccrualPosting {
  const LeaveAccrualPosting({
    required this.leaveType,
    required this.serviceMonth,
    required this.creditedDays,
  });
  final String leaveType;
  final DateTime serviceMonth;
  final double creditedDays;
  factory LeaveAccrualPosting.fromJson(Map row) => LeaveAccrualPosting(
    leaveType: row['leave_type'].toString(),
    serviceMonth: DateTime.parse(row['service_month'].toString()),
    creditedDays: double.parse(row['credited_days'].toString()),
  );
}

/// Query for GET /api/leave/ledger.
class LeaveLedgerQuery {
  const LeaveLedgerQuery({
    this.userId,
    this.allUsers = false,
    this.forLeaveCard = false,
    this.leaveType,
    this.action,
    this.affectedBucket,
    this.hideZeroPending = false,
    this.from,
    this.to,
    this.limit = 50,
    this.offset = 0,
  });

  /// Admin/HR only: filter to one employee. Omit for the logged-in user's own ledger.
  final String? userId;

  /// Admin/HR only: explicitly request all employee ledger rows.
  final bool allUsers;
  final bool forLeaveCard;

  final String? leaveType;
  final String? action;
  final String? affectedBucket;
  final bool hideZeroPending;
  final String? from;
  final String? to;
  final int limit;
  final int offset;

  Map<String, dynamic> toQueryParams() => {
    if (userId != null && userId!.trim().isNotEmpty) 'user_id': userId!.trim(),
    if (allUsers && (userId == null || userId!.trim().isEmpty))
      'all_users': 'true',
    if (leaveType != null && leaveType!.trim().isNotEmpty)
      'leave_type': leaveType!.trim(),
    if (action != null && action!.trim().isNotEmpty) 'action': action!.trim(),
    if (affectedBucket != null && affectedBucket!.trim().isNotEmpty)
      'affected_bucket': affectedBucket!.trim(),
    if (hideZeroPending) 'hide_zero_pending': 'true',
    if (from != null && from!.trim().isNotEmpty) 'from': from!.trim(),
    if (to != null && to!.trim().isNotEmpty) 'to': to!.trim(),
    'limit': limit,
    'offset': offset,
  };
}

/// One imported line of an employee's paper leave card (on or before the cutoff).
class LeaveOpeningHistoryEntry {
  const LeaveOpeningHistoryEntry({
    required this.lineNo,
    required this.entryType,
    required this.periodFrom,
    required this.periodTo,
    required this.particulars,
    this.vlEarned = 0,
    this.vlUsed = 0,
    this.vlWithoutPay = 0,
    this.slEarned = 0,
    this.slUsed = 0,
    this.slWithoutPay = 0,
  });
  final int lineNo;
  final String entryType, particulars;
  final DateTime periodFrom, periodTo;
  final double vlEarned, vlUsed, vlWithoutPay, slEarned, slUsed, slWithoutPay;
  bool get isBalanceForward => entryType == 'balance_forward';

  factory LeaveOpeningHistoryEntry.fromJson(Map row) {
    double days(String key) => double.tryParse('${row[key] ?? 0}') ?? 0;
    return LeaveOpeningHistoryEntry(
      lineNo: int.tryParse('${row['line_no']}') ?? 0,
      entryType: '${row['entry_type']}',
      periodFrom: DateTime.parse('${row['period_from']}'),
      periodTo: DateTime.parse('${row['period_to']}'),
      particulars: '${row['particulars'] ?? ''}',
      vlEarned: days('vl_earned'),
      vlUsed: days('vl_used'),
      vlWithoutPay: days('vl_without_pay'),
      slEarned: days('sl_earned'),
      slUsed: days('sl_used'),
      slWithoutPay: days('sl_without_pay'),
    );
  }
}
