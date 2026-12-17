import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/data/providers/docutracker_provider.dart';
import 'package:hrms_plaridel/features/docutracker/data/styles/docutracker_styles.dart';
import 'package:hrms_plaridel/features/docutracker/models/document.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_builder.dart';
import 'package:hrms_plaridel/features/docutracker/models/docutracker_transition_signature.dart';
import 'package:hrms_plaridel/features/docutracker/presentation/shared/widgets/docutracker_signature_dialog.dart';
import 'package:hrms_plaridel/features/docutracker/utils/docutracker_step_signature.dart';

class DocuTrackerStepSigning {
  const DocuTrackerStepSigning({
    required this.plan,
    required this.requiresVerified,
    this.supplementalFieldId,
  });

  final DocuTrackerStepSignaturePlan plan;
  final bool requiresVerified;
  final String? supplementalFieldId;
}

DocuTrackerStepSigning? prepareDocuTrackerStepSigning({
  required DocuTrackerDocument document,
  required DocuTrackerDocumentBuilderData builder,
  required String userId,
  required bool finalApproval,
  required bool currentOccurrenceSigned,
  bool actingAsOic = false,
  bool requireServerFieldPermission = false,
}) {
  final supplemental = builder.supplementalSignOff;
  if (supplemental != null && !currentOccurrenceSigned) {
    return DocuTrackerStepSigning(
      plan: const DocuTrackerStepSignaturePlan.unavailable(),
      requiresVerified: true,
      supplementalFieldId: supplemental.originalFieldId,
    );
  }
  final actorId = builder.currentUserId.trim();
  final oic = actingAsOic || builder.canAddOwnSignatureAsOic;
  final plan = docuTrackerStepSignaturePlan(
    userId: actorId.isEmpty ? userId : actorId,
    fields: builder.signatureFields,
    canAddOwnSignature: builder.canAddOwnSignature,
    memo: document.documentType == 'memo',
    signatories: builder.memoSignatories,
    purchaseRequest: document.documentType == 'purchaseRequest',
    finalApproval: finalApproval,
    currentOccurrenceSigned: currentOccurrenceSigned,
    actingAsOic: oic,
    requireServerFieldPermission: requireServerFieldPermission,
  );
  if (plan.kind == DocuTrackerStepSignatureKind.unavailable) return null;
  return DocuTrackerStepSigning(
    plan: plan,
    requiresVerified:
        oic ||
        builder.signatureFields.any(
          (field) => field.id == plan.fieldId && field.canSignAsOic,
        ),
  );
}

Future<DocuTrackerTransitionSignature?> showDocuTrackerStepSigning(
  BuildContext context, {
  required DocuTrackerProvider provider,
  required DocuTrackerStepSigning signing,
  required bool approve,
}) async {
  final supplemental = signing.supplementalFieldId;
  final choice = await showDocuTrackerSignatureDialog(
    context,
    provider: provider,
    title: supplemental != null
        ? (approve
              ? 'Supplemental Sign & Approve'
              : 'Supplemental Sign & Forward')
        : (approve ? 'Sign and Approve' : 'Sign and Forward'),
    nativeSigning: true,
    requiresVerified: signing.requiresVerified,
    supplemental: supplemental != null,
  );
  if (choice == null) return null;
  if (supplemental != null) {
    return DocuTrackerTransitionSignature(
      supplementalOriginalFieldId: supplemental,
    );
  }
  return docuTrackerTransitionSignatureForPlan(
    plan: signing.plan,
    signatureAssetId: choice.signatureAssetId,
    imageBytes: choice.imageBytes,
    mimeType: choice.mimeType,
    sourceType: choice.sourceType,
    saveForReuse: choice.saveForReuse,
  );
}

Future<bool> confirmDocuTrackerWorkflowAction(
  BuildContext context, {
  required String title,
  required String message,
  required String confirmLabel,
}) async {
  return await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(title),
          content: Text(message),
          actions: [
            OutlinedButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(ctx).pop(true),
              style: DocuTrackerStyles.primaryBrandButtonStyle(ctx),
              child: Text(confirmLabel),
            ),
          ],
        ),
      ) ??
      false;
}
