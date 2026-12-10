import 'package:hrms_plaridel/features/docutracker/models/workflow_step.dart';

/// Action labels for the document's stored workflow version.
class DocuTrackerWorkflowStepChoice {
  const DocuTrackerWorkflowStepChoice({
    required this.configKnown,
    required this.finalStep,
    required this.hasNextStep,
    required this.requiresSignature,
  });

  final bool configKnown;
  final bool finalStep;
  final bool hasNextStep;
  final bool requiresSignature;
}

/// Uses [loadedVersion] only when it is the document's assigned version.
/// A newer published workflow is ignored until that exact version is loaded.
DocuTrackerWorkflowStepChoice docuTrackerWorkflowStepChoice({
  required int? documentVersion,
  required int? loadedVersion,
  required int currentStep,
  required List<WorkflowStep> steps,
}) {
  final configKnown =
      documentVersion == null ||
      (loadedVersion != null && loadedVersion == documentVersion);
  if (!configKnown) {
    return const DocuTrackerWorkflowStepChoice(
      configKnown: false,
      finalStep: false,
      hasNextStep: false,
      requiresSignature: false,
    );
  }
  final enabled = steps.where((step) => step.enabled).toList();
  final maxOrder = enabled.isEmpty
      ? null
      : enabled
            .map((step) => step.stepOrder)
            .reduce((left, right) => left > right ? left : right);
  return DocuTrackerWorkflowStepChoice(
    configKnown: true,
    finalStep: maxOrder != null && currentStep == maxOrder,
    hasNextStep: enabled.any((step) => step.stepOrder > currentStep),
    requiresSignature: enabled.any(
      (step) => step.stepOrder == currentStep && step.requiresSignature,
    ),
  );
}

String docuTrackerApproveActionLabel(DocuTrackerWorkflowStepChoice choice) {
  if (!choice.configKnown) return 'Approve';
  return choice.finalStep ? 'Approve and Complete' : 'Approve and Continue';
}

/// Forward follows the server when this document's workflow version is not loaded.
/// A loaded version shows Forward only when that version has a later enabled step.
bool docuTrackerShowForward({
  required bool canForward,
  required DocuTrackerWorkflowStepChoice choice,
}) {
  if (!canForward) return false;
  if (!choice.configKnown) return true;
  return choice.hasNextStep;
}
