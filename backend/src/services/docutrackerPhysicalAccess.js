const {
  PHYSICAL_CUSTODY_ACTIONS,
} = require('./docutrackerSystemAccessActions');
const {
  fetchPermissionRows,
  getRoleVariants,
  resolvePermissionDecisionFromRows,
} = require('./docutrackerWorkflowService');

const PHYSICAL_ACTION_SET = new Set(PHYSICAL_CUSTODY_ACTIONS);

/**
 * Tri-state System Access result for one physical custody action.
 * `allow` and `deny` come from the winning permission row.
 * `unset` means no employee exception or role rule applies, so the caller
 * keeps the existing relationship rule. Administrator status is not consulted.
 */
async function resolvePhysicalPermission(client, { user, documentType, action }) {
  if (!PHYSICAL_ACTION_SET.has(action) || !user?.id) return 'unset';
  const type = String(documentType || '*').trim() || '*';
  const rows = await fetchPermissionRows(client, {
    role: user.role,
    userId: user.id,
    documentType: type,
    action,
  });
  const decision = resolvePermissionDecisionFromRows(rows, {
    userId: user.id,
    roleIds: getRoleVariants(user.role),
    documentType: type,
  });
  if (decision === true) return 'allow';
  if (decision === false) return 'deny';
  return 'unset';
}

/**
 * True when any saved rule for this action resolves to allow.
 * An empty department report stays available when the grant is real and no
 * handoff of that type exists yet. A deny or a missing rule does not qualify.
 */
async function hasAnyExplicitPhysicalAllow(client, user, action) {
  if (!PHYSICAL_ACTION_SET.has(action) || !user?.id) return false;
  const rules = await client.query(
    `SELECT DISTINCT document_type
     FROM docutracker_permissions
     WHERE action = $1
       AND granted = true
       AND (
         user_id = $2::uuid
         OR role_id = ANY($3::text[])
       )`,
    [action, user.id, getRoleVariants(user.role)],
  );
  for (const row of rules.rows) {
    const decision = await resolvePhysicalPermission(client, {
      user,
      documentType: row.document_type,
      action,
    });
    if (decision === 'allow') return true;
  }
  return false;
}

/**
 * Publication guard for a step that requires the physical original.
 * Specific users may receive without a destination department.
 * Department-reviewer steps need a department; the caller checks that the
 * department has an active reviewer. Submitter-department steps resolve
 * receivers when the document is submitted.
 */
function physicalReceiptConfigurationError(step) {
  if (!step || step.enabled === false || step.requires_physical_receipt !== true) {
    return null;
  }
  const source = String(step.assignee_source || 'specific_users').trim().toLowerCase();
  const users = Array.isArray(step.user_ids) ? step.user_ids.filter(Boolean) : [];
  const departmentId = step.department_id || null;
  const label = `Step ${step.step_order}`;
  if (source === 'specific_users') {
    if (!users.length) {
      return `${label} requires physical receipt but has no designated receiver.`;
    }
    return null;
  }
  if (source === 'department_reviewers') {
    if (!departmentId) {
      return `${label} needs a destination department before physical receipt can be published.`;
    }
    return null;
  }
  if (source === 'submitter_department_reviewers') return null;
  if (!users.length && !departmentId) {
    return `${label} needs designated receivers or a destination department before physical receipt can be published.`;
  }
  return null;
}

module.exports = {
  hasAnyExplicitPhysicalAllow,
  physicalReceiptConfigurationError,
  resolvePhysicalPermission,
};
