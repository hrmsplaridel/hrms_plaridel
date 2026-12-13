/**
 * Actions governed by DocuTracker System Access (docutracker_permissions).
 * Approve / forward / return / reject are deliberately excluded: they are
 * authorized only by the active workflow step's assignees.
 *
 * `release` distributes an approved, release-required document to a
 * department. Unlike the other actions, administrators do not bypass it;
 * they need an explicit grant like everyone else.
 */
const RELEASE_ACTION = 'release';
const VERIFY_SIGNATURE_ENROLLMENT_ACTION = 'verify_signature_enrollment';
const MANAGE_OIC_DESIGNATIONS_ACTION = 'manage_oic_designations';
const VERIFY_OIC_DESIGNATIONS_ACTION = 'verify_oic_designations';

const SYSTEM_ACCESS_ACTIONS = Object.freeze([
  'view',
  'create_draft',
  'download',
  'submit',
  RELEASE_ACTION,
]);

/**
 * Signature enrollment governance capabilities stored in docutracker_permissions.
 * Administrators do not receive these automatically; an explicit grant is required.
 */
const SIGNATURE_ENROLLMENT_ACTIONS = Object.freeze([
  VERIFY_SIGNATURE_ENROLLMENT_ACTION,
]);

/**
 * OIC alternate signatory governance capabilities stored in docutracker_permissions.
 * Administrators do not receive these automatically; an explicit grant is required.
 */
const OIC_DESIGNATION_ACTIONS = Object.freeze([
  MANAGE_OIC_DESIGNATIONS_ACTION,
  VERIFY_OIC_DESIGNATIONS_ACTION,
]);

/**
 * Physical custody capabilities stored in docutracker_permissions.
 * They are not System Access shortcuts: administrators do not receive them
 * automatically, and a missing row keeps the existing relationship check.
 */
const PHYSICAL_CUSTODY_ACTIONS = Object.freeze([
  'receive_physical',
  'report_physical_incident',
  'resolve_physical_incident',
  'redispatch_physical',
  'reissue_physical_qr',
  'view_department_custody',
]);

/** System Access actions plus the legacy `create` alias stored by older rows. */
const GENERAL_PERMISSION_ACTIONS = new Set([...SYSTEM_ACCESS_ACTIONS, 'create']);

module.exports = {
  GENERAL_PERMISSION_ACTIONS,
  MANAGE_OIC_DESIGNATIONS_ACTION,
  OIC_DESIGNATION_ACTIONS,
  PHYSICAL_CUSTODY_ACTIONS,
  RELEASE_ACTION,
  SIGNATURE_ENROLLMENT_ACTIONS,
  SYSTEM_ACCESS_ACTIONS,
  VERIFY_OIC_DESIGNATIONS_ACTION,
  VERIFY_SIGNATURE_ENROLLMENT_ACTION,
};
