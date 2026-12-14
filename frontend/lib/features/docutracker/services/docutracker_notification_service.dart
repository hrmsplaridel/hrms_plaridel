import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_notification.dart';

/// Notification helper for DocuTracker.
///
/// Fetches current server-authorized notices and groups visible entries.
class DocuTrackerNotificationService {
  DocuTrackerNotificationService(this._repo);

  final DocuTrackerRepository _repo;

  Future<List<DocumentNotification>> fetchMyNotifications() =>
      _repo.listMyNotifications();

  List<DocumentNotification> unreadOnly(
    List<DocumentNotification> notifications,
  ) {
    return notifications.where((n) => !n.read).toList();
  }

  Map<String, List<DocumentNotification>> groupByType(
    List<DocumentNotification> notifications,
  ) {
    final map = <String, List<DocumentNotification>>{};
    for (final n in notifications) {
      map.putIfAbsent(n.type, () => <DocumentNotification>[]).add(n);
    }
    return map;
  }

  int unreadCount(List<DocumentNotification> notifications) =>
      notifications.where((n) => !n.read).length;
}
