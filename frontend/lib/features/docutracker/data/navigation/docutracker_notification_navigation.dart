import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:hrms_plaridel/providers/auth_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/navigation/docutracker_document_navigation.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/dto/docutracker_api_result.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_notification.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_oic_designation.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_oic_designations_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/admin/pages/docutracker_signature_verification_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_dashboard_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/pages/docutracker_receive_physical_screen.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_my_signature_dialog.dart';

/// Opens the document for a notification after marking it read (when [notification.id] is set).
Future<void> navigateFromDocuTrackerNotification(
  BuildContext context, {
  required DocumentNotification notification,
  required bool isAdmin,
  Future<void> Function()? afterNavigation,
}) async {
  final provider = context.read<DocuTrackerProvider>();
  final auth = context.read<AuthProvider>();
  final userId = auth.user?.id ?? '';
  final nid = notification.id;
  var current = notification;
  if (nid != null) {
    if (!await provider.markNotificationRead(nid) || !context.mounted) return;
    final refreshed = provider.notifications.where((item) => item.id == nid);
    if (refreshed.isEmpty) return;
    current = refreshed.first;
  }
  if (!context.mounted) return;
  switch (current.destination) {
    case 'physical_receipt':
      await openDocuTrackerReceivePhysical(context);
      return;
    case 'oversight':
      await Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => const DocuTrackerDashboardScreen(isAdmin: true),
        ),
      );
      return;
    case 'signature_enrollment':
      await showDocuTrackerMySignatureDialog(context);
      return;
    case 'signature_verification':
      await Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => const DocuTrackerSignatureVerificationScreen(),
        ),
      );
      return;
    case 'oic':
      await Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => DocuTrackerOicDesignationsScreen(
            loadList: ({String status = 'all', String q = ''}) async {
              final state = await DocuTrackerRepository.instance
                  .getMyOicState();
              return DocuTrackerOicListResult(
                items: [...state.asAlternate, ...state.asPrimary],
                canManage: false,
                canVerify: false,
              );
            },
          ),
        ),
      );
      return;
  }
  if (current.documentId.isEmpty) return;
  final fetch = await DocuTrackerRepository.instance.getDocument(
    current.documentId,
  );
  DocuTrackerDocument? doc = fetch is DocuTrackerSuccess<DocuTrackerDocument>
      ? fetch.value
      : null;
  if (!isAdmin && doc != null) {
    final visible = docuTrackerDocumentsForDisplay(
      documents: [doc],
      isAdmin: false,
      userId: userId,
    );
    if (visible.isEmpty) {
      doc = null;
    }
  }
  if (!context.mounted) return;
  if (doc == null) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text(
          'Document could not be opened. It may have been removed or you '
          'do not have access.',
        ),
      ),
    );
    return;
  }
  await openDocuTrackerDocumentDetail(
    context,
    document: doc,
    isAdmin: isAdmin,
    userId: userId,
  );
  if (context.mounted) await afterNavigation?.call();
}

/// Reloads documents and notifications after returning from a document opened via notification.
Future<void> refreshDocuTrackerAfterNotificationNav(
  BuildContext context, {
  required bool isAdmin,
}) async {
  final auth = context.read<AuthProvider>();
  final provider = context.read<DocuTrackerProvider>();
  await provider.loadDocumentsForUser(
    userId: auth.user?.id ?? '',
    isAdmin: isAdmin,
    forceRefresh: true,
  );
  await provider.loadNotifications(forceRefresh: true);
}
