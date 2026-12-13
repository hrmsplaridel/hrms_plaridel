import 'package:hrms_plaridel/features/docutracker/models/document_action.dart';
import 'package:hrms_plaridel/features/docutracker/services/docutracker_permission_service.dart';

const String docuTrackerPhysicalReceiptRequiredMessage =
    'Physical receipt required. Confirm possession of the original document under Receive Physical before performing workflow actions.';

/// Maps backend `reason` codes from permission-explain to user-facing text.
String docuTrackerPermissionReasonLabel(
  DocuTrackerPermissionExplanation explanation, {
  required DocumentAction action,
}) {
  if (explanation.granted) {
    return switch (explanation.reason) {
      'admin_override' => 'Allowed (administrator).',
      'current_holder' => 'You are the current reviewer for this document.',
      'step_assignee' => 'You are assigned to the current workflow step.',
      'active_oic_designation' =>
        'Allowed under your verified active OIC designation for this step.',
      'creator' => 'You created this document.',
      'explicit_permission' => 'Allowed by your assigned permissions.',
      'past_participant' => 'You participated earlier in this routing.',
      'release_recipient' => 'This document was released to your department.',
      'authorized_releaser' => 'You are authorized to release this document.',
      _ => 'You can perform this action.',
    };
  }

  final code = (explanation.reason ?? '').trim();
  final actionName = action.displayName.toLowerCase();

  return switch (code) {
    'not_assigned_to_step' =>
      'You are not the current reviewer or step assignee, so you cannot $actionName.',
    'backup_requires_oic' =>
      'You are assigned as a Backup Assignee for this step, but an approved and active OIC designation with a verified OIC memorandum is required before you can perform this workflow action.',
    'oic_pending_verification' =>
      'Your OIC designation for this step is still awaiting independent verification before it can be used.',
    'oic_scheduled' =>
      'Your OIC designation for this step is scheduled for a future date and is not active yet.',
    'oic_expired' =>
      'Your OIC designation for this workflow step has expired.',
    'oic_revoked' =>
      'Your OIC designation for this workflow step has been revoked.',
    'oic_scope_mismatch' =>
      'Your OIC designation does not authorize workflow actions for this specific step.',
    'oic_action_not_allowed' =>
      'Your OIC designation does not permit $actionName for this workflow step.',
    'primary_suspended_by_oic' =>
      'Your authority for this step is temporarily delegated to your active Officer-in-Charge.',
    'assigned_but_action_not_allowed' =>
      'You are on this step, but your role is not allowed to $actionName.',
    'blocked_by_workflow_rule' =>
      'You are on this step, but a workflow rule does not allow you to $actionName.',
    'physical_receipt_required' => docuTrackerPhysicalReceiptRequiredMessage,
    'reassignment_required' =>
      'The assigned reviewer is no longer eligible for this step. An administrator must reassign this document through Admin Recovery before anyone can $actionName it.',
    'relationship_required' =>
      'You must be the creator, current reviewer, or a step assignee to $actionName.',
    'explicit_permission' => 'Your account is not permitted to $actionName.',
    'workflow_action_requires_document' =>
      'Open a specific document to check $actionName permission.',
    'explain_failed' => 'Could not verify permission. Try again or contact HR.',
    'fallback_rule' =>
      'No permission rule grants $actionName for this document type.',
    _ =>
      code.isNotEmpty
          ? 'Cannot $actionName ($code).'
          : 'Cannot $actionName with your current access.',
  };
}
