-- DocuTracker Migration 42: Dynamic Digital, Physical, and Hybrid Signatures.
-- Additive, idempotent migration.
-- Preserves all historical workflow versions, native documents, native
-- signatures, and physical custody records without mutating existing rows.

BEGIN;

-- 1. Versioned step signature and evidence policies on docutracker_workflow_steps.
ALTER TABLE docutracker_workflow_steps
  ADD COLUMN IF NOT EXISTS signature_policy TEXT NOT NULL DEFAULT 'none';

ALTER TABLE docutracker_workflow_steps
  ADD COLUMN IF NOT EXISTS signature_evidence_policy TEXT NOT NULL DEFAULT 'not_required';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_workflow_steps_signature_policy_check_v1'
  ) THEN
    ALTER TABLE docutracker_workflow_steps
      ADD CONSTRAINT docutracker_workflow_steps_signature_policy_check_v1
      CHECK (signature_policy IN ('none', 'in_app', 'physical', 'either', 'both'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_workflow_steps_signature_evidence_check_v1'
  ) THEN
    ALTER TABLE docutracker_workflow_steps
      ADD CONSTRAINT docutracker_workflow_steps_signature_evidence_check_v1
      CHECK (signature_evidence_policy IN ('not_required', 'optional', 'required'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_workflow_steps_evidence_policy_compat_v1'
  ) THEN
    ALTER TABLE docutracker_workflow_steps
      ADD CONSTRAINT docutracker_workflow_steps_evidence_policy_compat_v1
      CHECK (
        signature_policy IN ('physical', 'either', 'both')
        OR signature_evidence_policy = 'not_required'
      );
  END IF;
END $$;

-- 2. Per-visit step occurrence identifiers so returns/revisits/reassignments
-- create distinct signing obligations rather than reusing prior visits.
ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS current_step_occurrence_id UUID;

ALTER TABLE docutracker_routing_records
  ADD COLUMN IF NOT EXISTS occurrence_id UUID;

-- 3. Discriminate file purpose on docutracker_document_files so physical
-- signing evidence stays separate from immutable registration references.
ALTER TABLE docutracker_document_files
  ADD COLUMN IF NOT EXISTS file_kind TEXT NOT NULL DEFAULT 'attachment';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_document_files_kind_check_v1'
  ) THEN
    ALTER TABLE docutracker_document_files
      ADD CONSTRAINT docutracker_document_files_kind_check_v1
      CHECK (file_kind IN (
        'attachment',
        'registration_reference',
        'physical_signature_evidence'
      ));
  END IF;
END $$;

-- 4. Distinct physical signing attestation records (never mixed into native
-- canvas docutracker_signature_fields).
CREATE TABLE IF NOT EXISTS docutracker_physical_signatures (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
  workflow_version INT NOT NULL CHECK (workflow_version > 0),
  step_order INT NOT NULL CHECK (step_order > 0),
  workflow_step_id UUID REFERENCES docutracker_workflow_steps(id) ON DELETE SET NULL,
  step_occurrence_id UUID NOT NULL,
  signatory_role TEXT,
  signed_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  signer_name_snapshot TEXT NOT NULL CHECK (length(btrim(signer_name_snapshot)) > 0),
  signer_position_snapshot TEXT,
  signer_role_snapshot TEXT,
  signing_method TEXT NOT NULL DEFAULT 'physical_attestation',
  confirmed_custody_handoff_id UUID REFERENCES docutracker_physical_handoffs(id) ON DELETE SET NULL,
  confirmed_custodian_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  acknowledged_personal_signature BOOLEAN NOT NULL,
  signed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  remarks TEXT,
  evidence_file_id UUID REFERENCES docutracker_document_files(id) ON DELETE RESTRICT,
  evidence_checksum TEXT,
  workflow_action TEXT,
  idempotency_key TEXT,
  request_fingerprint TEXT,
  response_payload JSONB,
  invalidated_at TIMESTAMPTZ,
  invalidated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  invalidation_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT docutracker_physical_signatures_method_check_v1
    CHECK (signing_method IN ('physical_attestation')),
  CONSTRAINT docutracker_physical_signatures_ack_check_v1
    CHECK (acknowledged_personal_signature = true),
  CONSTRAINT docutracker_physical_signatures_custodian_check_v1
    CHECK (confirmed_custodian_id = signed_by),
  CONSTRAINT docutracker_physical_signatures_remarks_check_v1
    CHECK (remarks IS NULL OR length(btrim(remarks)) <= 1000),
  CONSTRAINT docutracker_physical_signatures_evidence_pair_check_v1
    CHECK (
      (evidence_file_id IS NULL AND evidence_checksum IS NULL)
      OR (evidence_file_id IS NOT NULL AND evidence_checksum IS NOT NULL AND length(btrim(evidence_checksum)) > 0)
    ),
  CONSTRAINT docutracker_physical_signatures_action_check_v1
    CHECK (workflow_action IS NULL OR workflow_action IN ('standalone', 'approve', 'forward')),
  CONSTRAINT docutracker_physical_signatures_invalidation_check_v1
    CHECK (
      (invalidated_at IS NULL AND invalidated_by IS NULL AND invalidation_reason IS NULL)
      OR (
        invalidated_at IS NOT NULL
        AND invalidated_by IS NOT NULL
        AND length(btrim(COALESCE(invalidation_reason, ''))) BETWEEN 5 AND 500
      )
    )
);

-- Prevent duplicate active physical signing records for the same employee on the
-- same workflow step visit.
CREATE UNIQUE INDEX IF NOT EXISTS idx_docutracker_physical_signatures_active_obligation
  ON docutracker_physical_signatures (document_id, step_occurrence_id, signed_by)
  WHERE invalidated_at IS NULL;

-- Per-actor idempotency guard for physical signing requests.
CREATE UNIQUE INDEX IF NOT EXISTS idx_docutracker_physical_signatures_idem
  ON docutracker_physical_signatures (document_id, signed_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_docutracker_physical_signatures_document
  ON docutracker_physical_signatures (document_id, signed_at DESC);

-- Protect completed physical signing records against silent alteration.
-- Allows only initial response_payload persistence (NULL -> value) or one-time
-- audited invalidation (invalidated_at NULL -> non-NULL).
CREATE OR REPLACE FUNCTION docutracker_physical_signatures_guard_update()
RETURNS trigger AS $$
BEGIN
  IF OLD.document_id IS DISTINCT FROM NEW.document_id
     OR OLD.workflow_version IS DISTINCT FROM NEW.workflow_version
     OR OLD.step_order IS DISTINCT FROM NEW.step_order
     OR OLD.workflow_step_id IS DISTINCT FROM NEW.workflow_step_id
     OR OLD.step_occurrence_id IS DISTINCT FROM NEW.step_occurrence_id
     OR OLD.signatory_role IS DISTINCT FROM NEW.signatory_role
     OR OLD.signed_by IS DISTINCT FROM NEW.signed_by
     OR OLD.signer_name_snapshot IS DISTINCT FROM NEW.signer_name_snapshot
     OR OLD.signer_position_snapshot IS DISTINCT FROM NEW.signer_position_snapshot
     OR OLD.signer_role_snapshot IS DISTINCT FROM NEW.signer_role_snapshot
     OR OLD.signing_method IS DISTINCT FROM NEW.signing_method
     OR OLD.confirmed_custody_handoff_id IS DISTINCT FROM NEW.confirmed_custody_handoff_id
     OR OLD.confirmed_custodian_id IS DISTINCT FROM NEW.confirmed_custodian_id
     OR OLD.acknowledged_personal_signature IS DISTINCT FROM NEW.acknowledged_personal_signature
     OR OLD.signed_at IS DISTINCT FROM NEW.signed_at
     OR OLD.remarks IS DISTINCT FROM NEW.remarks
     OR OLD.evidence_file_id IS DISTINCT FROM NEW.evidence_file_id
     OR OLD.evidence_checksum IS DISTINCT FROM NEW.evidence_checksum
     OR OLD.workflow_action IS DISTINCT FROM NEW.workflow_action
     OR OLD.idempotency_key IS DISTINCT FROM NEW.idempotency_key
     OR OLD.request_fingerprint IS DISTINCT FROM NEW.request_fingerprint
     OR OLD.created_at IS DISTINCT FROM NEW.created_at THEN
    RAISE EXCEPTION 'Completed physical signature records cannot be modified.';
  END IF;
  IF OLD.response_payload IS NOT NULL AND OLD.response_payload IS DISTINCT FROM NEW.response_payload THEN
    RAISE EXCEPTION 'Physical signature idempotency payload cannot be overwritten.';
  END IF;
  IF OLD.invalidated_at IS NOT NULL AND (
       OLD.invalidated_at IS DISTINCT FROM NEW.invalidated_at
       OR OLD.invalidated_by IS DISTINCT FROM NEW.invalidated_by
       OR OLD.invalidation_reason IS DISTINCT FROM NEW.invalidation_reason
     ) THEN
    RAISE EXCEPTION 'Invalidated physical signature records cannot be altered.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_docutracker_physical_signatures_guard_update
  ON docutracker_physical_signatures;
CREATE TRIGGER trg_docutracker_physical_signatures_guard_update
  BEFORE UPDATE ON docutracker_physical_signatures
  FOR EACH ROW
  EXECUTE FUNCTION docutracker_physical_signatures_guard_update();

-- 5. Additive audit/event/notification type extensions.
ALTER TABLE docutracker_custody_events
  DROP CONSTRAINT IF EXISTS docutracker_custody_events_type_check_v1;
ALTER TABLE docutracker_custody_events
  ADD CONSTRAINT docutracker_custody_events_type_check_v1
  CHECK (event_type IN (
    'dispatched', 'receipt_confirmed', 'qr_reissued', 'exception_reported',
    'exception_decided', 'sender_confirmed', 'disputed', 'missing', 'returned',
    'found', 'handoff_cancelled', 'recovery_decided',
    'custody_registered', 'custody_retained'
  ));

ALTER TABLE docutracker_document_history
  DROP CONSTRAINT IF EXISTS chk_docutracker_history_action;
ALTER TABLE docutracker_document_history
  ADD CONSTRAINT chk_docutracker_history_action
  CHECK (action IS NULL OR action IN (
    'created', 'submitted', 'forwarded', 'approved', 'rejected', 'returned',
    'metadata_updated', 'remark', 'escalated', 'overdue', 'assigned', 'signed',
    'released', 'physical_signed', 'physical_signature_invalidated'
  ));

ALTER TABLE docutracker_notifications
  DROP CONSTRAINT IF EXISTS docutracker_notifications_type_check;
ALTER TABLE docutracker_notifications
  ADD CONSTRAINT docutracker_notifications_type_check
  CHECK (type IN (
    'assigned', 'deadline_near', 'overdue', 'escalated', 'returned', 'rejected',
    'released',
    'physical_dispatched', 'physical_receipt_pending', 'physical_receipt_confirmed',
    'physical_receipt_overdue', 'physical_exception_reported', 'physical_exception_decided',
    'physical_disputed', 'physical_missing',
    'physical_signature_recorded'
  ));

COMMIT;
