-- Migration 40: physical custody System Access actions.
-- Extends the permission action check only. Existing rows are unchanged.
-- No grants or denials are seeded. A missing row keeps relationship behavior.

BEGIN;

ALTER TABLE docutracker_permissions
  DROP CONSTRAINT IF EXISTS docutracker_permissions_action_check_prod_v1;
ALTER TABLE docutracker_permissions
  ADD CONSTRAINT docutracker_permissions_action_check_prod_v1
  CHECK (action IN (
    'view', 'create', 'create_draft', 'submit', 'download', 'edit', 'delete',
    'forward', 'approve', 'reject', 'return', 'release',
    'receive_physical', 'report_physical_incident', 'resolve_physical_incident',
    'redispatch_physical', 'reissue_physical_qr', 'view_department_custody'
  )) NOT VALID;
ALTER TABLE docutracker_permissions
  VALIDATE CONSTRAINT docutracker_permissions_action_check_prod_v1;

COMMIT;
