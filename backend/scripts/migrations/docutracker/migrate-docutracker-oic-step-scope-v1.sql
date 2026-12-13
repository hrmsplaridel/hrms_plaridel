-- Migration 45: DocuTracker Step-Specific OIC Scope Integration (v1)
-- Additive, idempotent migration extending existing Migration 44
-- `docutracker_oic_designation_scopes` to bind workflow OIC authority to exact
-- published `docutracker_workflow_steps(id)` and `workflow_version`.
-- Does not create duplicate tables or modify historical documents/signatures.

ALTER TABLE docutracker_oic_designation_scopes
  ADD COLUMN IF NOT EXISTS scope_type TEXT NOT NULL DEFAULT 'signatory_role',
  ADD COLUMN IF NOT EXISTS workflow_version INT NULL,
  ADD COLUMN IF NOT EXISTS workflow_step_id UUID NULL
    REFERENCES docutracker_workflow_steps(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS step_order_snapshot INT NULL,
  ADD COLUMN IF NOT EXISTS step_label_snapshot TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'docutracker_oic_scopes_type_check'
  ) THEN
    ALTER TABLE docutracker_oic_designation_scopes
      ADD CONSTRAINT docutracker_oic_scopes_type_check
      CHECK (scope_type IN ('workflow_step', 'signatory_role'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'docutracker_oic_scopes_step_integrity'
  ) THEN
    ALTER TABLE docutracker_oic_designation_scopes
      ADD CONSTRAINT docutracker_oic_scopes_step_integrity
      CHECK (
        (
          scope_type = 'workflow_step'
          AND workflow_step_id IS NOT NULL
          AND workflow_version IS NOT NULL
          AND workflow_version >= 1
          AND (step_order_snapshot IS NULL OR step_order_snapshot >= 1)
          AND signatory_role = ('workflow_step:' || workflow_step_id::text)
        )
        OR (
          scope_type = 'signatory_role'
          AND workflow_step_id IS NULL
          AND (workflow_version IS NULL OR workflow_version >= 1)
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_dt_oic_scopes_step_lookup
  ON docutracker_oic_designation_scopes (workflow_step_id, primary_user_id)
  WHERE is_approved_active = true AND workflow_step_id IS NOT NULL;
