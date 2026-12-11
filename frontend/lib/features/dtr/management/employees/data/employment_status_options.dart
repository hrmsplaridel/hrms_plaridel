import 'package:hrms_plaridel/core/api/client.dart';

/// One employment status from `/api/employment-statuses`.
///
/// Every status other than `active` and `inactive` is a separation reason.
/// Admins can add, rename and disable reasons; codes never change.
class EmploymentStatusOption {
  const EmploymentStatusOption({
    required this.code,
    required this.label,
    required this.kind,
    this.allowsReturn = true,
    this.isEnabled = true,
    this.sortOrder = 0,
  });

  factory EmploymentStatusOption.fromJson(Map<String, dynamic> json) =>
      EmploymentStatusOption(
        code: json['code']?.toString() ?? '',
        label: json['label']?.toString() ?? '',
        kind: json['kind']?.toString() ?? 'separation',
        allowsReturn: json['allows_return'] != false,
        isEnabled: json['is_enabled'] != false,
        sortOrder: (json['sort_order'] as num?)?.toInt() ?? 0,
      );

  final String code;
  final String label;
  final String kind;
  final bool allowsReturn;
  final bool isEnabled;
  final int sortOrder;

  bool get isSeparation => kind == 'separation';
}

bool isSeparationEmploymentStatus(String? code) =>
    code != null && code.isNotEmpty && code != 'active' && code != 'inactive';

/// Shared, app-wide list of employment statuses with built-in fallbacks so
/// screens still work before the first load or if the request fails.
class EmploymentStatusCatalog {
  EmploymentStatusCatalog._();

  static const String _path = '/api/employment-statuses';

  static const List<EmploymentStatusOption> _builtIn = [
    EmploymentStatusOption(code: 'active', label: 'Active', kind: 'active'),
    EmploymentStatusOption(code: 'inactive', label: 'Inactive', kind: 'inactive'),
    EmploymentStatusOption(code: 'resigned', label: 'Resigned', kind: 'separation'),
    EmploymentStatusOption(code: 'retired', label: 'Retired', kind: 'separation'),
    EmploymentStatusOption(code: 'terminated', label: 'Terminated', kind: 'separation'),
    EmploymentStatusOption(
      code: 'deceased',
      label: 'Deceased',
      kind: 'separation',
      allowsReturn: false,
    ),
    EmploymentStatusOption(
      code: 'contract_expired',
      label: 'Contract expired',
      kind: 'separation',
    ),
  ];

  static List<EmploymentStatusOption> _items = _builtIn;
  static Future<void>? _loading;

  static List<EmploymentStatusOption> get all => List.unmodifiable(_items);

  static EmploymentStatusOption? find(String? code) {
    for (final item in _items) {
      if (item.code == code) return item;
    }
    return null;
  }

  static String labelFor(String code) {
    final known = find(code)?.label;
    if (known != null) return known;
    final words = code.replaceAll('_', ' ').trim();
    if (words.isEmpty) return code;
    return words[0].toUpperCase() + words.substring(1);
  }

  /// Whether an employee with this status may use Return to service.
  static bool allowsReturn(String? code) =>
      find(code)?.allowsReturn ?? code != 'deceased';

  /// Enabled separation reasons in display order; [keep] stays listed even if
  /// disabled so an employee's current reason still shows.
  static List<EmploymentStatusOption> selectableSeparationReasons({String? keep}) =>
      _items
          .where((s) => s.isSeparation && (s.isEnabled || s.code == keep))
          .toList();

  /// Loads the list once; [force] refetches. Errors keep the current list.
  static Future<void> load({bool force = false}) {
    if (!force && _loading != null) return _loading!;
    return _loading = _fetch();
  }

  static Future<void> _fetch() async {
    try {
      await refresh();
    } catch (_) {
      _loading = null;
    }
  }

  /// Refetches the list and reports failures to the caller.
  static Future<List<EmploymentStatusOption>> refresh() async {
    final response = await ApiClient.instance.get<dynamic>(
      _path,
      queryParameters: {'include_disabled': 'true'},
    );
    final data = response.data;
    if (data is List && data.isNotEmpty) {
      _setItems(
        data
            .whereType<Map>()
            .map((e) => EmploymentStatusOption.fromJson(Map<String, dynamic>.from(e)))
            .where((e) => e.code.isNotEmpty),
      );
    }
    return all;
  }

  static Future<EmploymentStatusOption> addSeparationReason({
    required String label,
    required bool allowsReturn,
  }) async {
    final response = await ApiClient.instance.post<dynamic>(
      _path,
      data: {'label': label, 'allows_return': allowsReturn},
    );
    final created = EmploymentStatusOption.fromJson(
      Map<String, dynamic>.from(response.data as Map),
    );
    _upsert(created);
    return created;
  }

  static Future<EmploymentStatusOption> updateSeparationReason(
    String code,
    Map<String, dynamic> changes,
  ) async {
    final response = await ApiClient.instance.patch<dynamic>(
      '$_path/${Uri.encodeComponent(code)}',
      data: changes,
    );
    final updated = EmploymentStatusOption.fromJson(
      Map<String, dynamic>.from(response.data as Map),
    );
    _upsert(updated);
    return updated;
  }

  static void _upsert(EmploymentStatusOption option) {
    final next = [..._items];
    final index = next.indexWhere((s) => s.code == option.code);
    if (index >= 0) {
      next[index] = option;
    } else {
      next.add(option);
    }
    _items = next;
  }

  static void _setItems(Iterable<EmploymentStatusOption> items) {
    final sorted = items.toList()
      ..sort((a, b) {
        final byOrder = a.sortOrder.compareTo(b.sortOrder);
        return byOrder != 0 ? byOrder : a.label.compareTo(b.label);
      });
    _items = sorted;
  }

  /// Restores the built-in list; for tests.
  static void resetForTest() {
    _items = _builtIn;
    _loading = null;
  }
}
