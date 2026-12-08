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

const SYSTEM_ACCESS_ACTIONS = Object.freeze([
  'view',
  'create_draft',
  'download',
  'submit',
  RELEASE_ACTION,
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
  PHYSICAL_CUSTODY_ACTIONS,
  RELEASE_ACTION,
  SYSTEM_ACCESS_ACTIONS,
};
