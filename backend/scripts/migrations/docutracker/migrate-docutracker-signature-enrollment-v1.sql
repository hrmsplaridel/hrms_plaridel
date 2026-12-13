-- DocuTracker Migration 43: Verified Personal Signature Enrollment & Anti-Forgery.
-- Additive, idempotent migration.
-- Preserves all existing signature assets, historical signed documents,
-- physical custody records, and Migration 42 dynamic signature structures.
-- Never auto-verifies existing signature assets and seeds no verifier grants.

BEGIN;

-- 1. Rollout mode singleton (starts in 'warn' so rollout never abruptly blocks signing).
CREATE TABLE IF NOT EXISTS docutracker_signature_enrollment_settings (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id = true),
  enforcement_mode TEXT NOT NULL DEFAULT 'warn'
    CHECK (enforcement_mode IN ('off', 'warn', 'enforce')),
  allow_uploaded_enrollment BOOLEAN NOT NULL DEFAULT false,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO docutracker_signature_enrollment_settings (id, enforcement_mode, allow_uploaded_enrollment)
VALUES (true, 'warn', false)
ON CONFLICT (id) DO NOTHING;

-- 2. Versioned personal signature enrollments (strictly one active + one pending per user).
CREATE TABLE IF NOT EXISTS docutracker_signature_enrollments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  version_no INT NOT NULL CHECK (version_no > 0),
  asset_id UUID NOT NULL REFERENCES docutracker_signature_assets(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending_verification',
  is_replacement BOOLEAN NOT NULL DEFAULT false,
  replaces_enrollment_id UUID REFERENCES docutracker_signature_enrollments(id) ON DELETE RESTRICT,
  request_reason TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  verified_at TIMESTAMPTZ,
  verification_method TEXT,
  verification_remarks TEXT,
  rejected_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  activated_at TIMESTAMPTZ,
  superseded_at TIMESTAMPTZ,
  superseded_by_enrollment_id UUID REFERENCES docutracker_signature_enrollments(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  revocation_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, version_no),
  UNIQUE (asset_id),
  CONSTRAINT docutracker_sig_enroll_status_check_v1
    CHECK (status IN ('pending_verification', 'active', 'superseded', 'rejected', 'revoked')),
  CONSTRAINT docutracker_sig_enroll_no_self_verify_v1
    CHECK (verified_by IS NULL OR verified_by <> user_id),
  CONSTRAINT docutracker_sig_enroll_no_self_reject_v1
    CHECK (rejected_by IS NULL OR rejected_by <> user_id),
  CONSTRAINT docutracker_sig_enroll_method_check_v1
    CHECK (
      verification_method IS NULL
      OR verification_method IN (
        'in_person_id',
        'hr_signature_card',
        'official_id_record',
        'department_head_attestation'
      )
    ),
  CONSTRAINT docutracker_sig_enroll_reason_len_v1
    CHECK (request_reason IS NULL OR length(btrim(request_reason)) BETWEEN 3 AND 500),
  CONSTRAINT docutracker_sig_enroll_replacement_reason_v1
    CHECK (NOT is_replacement OR (request_reason IS NOT NULL AND length(btrim(request_reason)) >= 3)),
  CONSTRAINT docutracker_sig_enroll_verify_remarks_len_v1
    CHECK (verification_remarks IS NULL OR length(btrim(verification_remarks)) <= 500),
  CONSTRAINT docutracker_sig_enroll_reject_reason_len_v1
    CHECK (rejection_reason IS NULL OR length(btrim(rejection_reason)) BETWEEN 3 AND 500),
  CONSTRAINT docutracker_sig_enroll_revoke_reason_len_v1
    CHECK (revocation_reason IS NULL OR length(btrim(revocation_reason)) BETWEEN 3 AND 500),
  CONSTRAINT docutracker_sig_enroll_state_invariants_v1
    CHECK (
      (status = 'pending_verification'
        AND verified_at IS NULL AND rejected_at IS NULL AND activated_at IS NULL
        AND superseded_at IS NULL AND revoked_at IS NULL)
      OR (status = 'active'
        AND verified_by IS NOT NULL AND verified_at IS NOT NULL
        AND verification_method IS NOT NULL AND activated_at IS NOT NULL
        AND rejected_at IS NULL AND superseded_at IS NULL AND revoked_at IS NULL)
      OR (status = 'superseded'
        AND verified_by IS NOT NULL AND verified_at IS NOT NULL
        AND activated_at IS NOT NULL AND superseded_at IS NOT NULL
        AND superseded_by_enrollment_id IS NOT NULL AND revoked_at IS NULL)
      OR (status = 'rejected'
        AND rejected_by IS NOT NULL AND rejected_at IS NOT NULL
        AND rejection_reason IS NOT NULL AND activated_at IS NULL)
      OR (status = 'revoked'
        AND revoked_by IS NOT NULL AND revoked_at IS NOT NULL
        AND revocation_reason IS NOT NULL)
    )
);

-- Single active verified signature per employee (enforced at DB level).
CREATE UNIQUE INDEX IF NOT EXISTS idx_dt_sig_enrollments_one_active
  ON docutracker_signature_enrollments (user_id)
  WHERE status = 'active';

-- At most one open pending enrollment / replacement request per employee.
CREATE UNIQUE INDEX IF NOT EXISTS idx_dt_sig_enrollments_one_pending
  ON docutracker_signature_enrollments (user_id)
  WHERE status = 'pending_verification';

CREATE INDEX IF NOT EXISTS idx_dt_sig_enrollments_user_version
  ON docutracker_signature_enrollments (user_id, version_no DESC);

CREATE INDEX IF NOT EXISTS idx_dt_sig_enrollments_pending_queue
  ON docutracker_signature_enrollments (requested_at ASC)
  WHERE status = 'pending_verification';

-- Protect enrollment history against deletion and illegal mutations.
CREATE OR REPLACE FUNCTION docutracker_signature_enrollments_guard()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Signature enrollment records cannot be deleted.';
  END IF;

  IF OLD.user_id IS DISTINCT FROM NEW.user_id
     OR OLD.version_no IS DISTINCT FROM NEW.version_no
     OR OLD.asset_id IS DISTINCT FROM NEW.asset_id
     OR OLD.is_replacement IS DISTINCT FROM NEW.is_replacement
     OR OLD.replaces_enrollment_id IS DISTINCT FROM NEW.replaces_enrollment_id
     OR OLD.request_reason IS DISTINCT FROM NEW.request_reason
     OR OLD.requested_at IS DISTINCT FROM NEW.requested_at
     OR OLD.created_at IS DISTINCT FROM NEW.created_at THEN
    RAISE EXCEPTION 'Immutable signature enrollment fields cannot be modified.';
  END IF;

  IF OLD.status IN ('superseded', 'rejected', 'revoked') THEN
    RAISE EXCEPTION 'Terminal signature enrollment records cannot be modified.';
  END IF;

  IF OLD.status = 'pending_verification'
     AND NEW.status NOT IN ('active', 'rejected', 'revoked') THEN
    RAISE EXCEPTION 'Illegal signature enrollment status transition from pending_verification to %.', NEW.status;
  END IF;

  IF OLD.status = 'active'
     AND NEW.status NOT IN ('superseded', 'revoked') THEN
    RAISE EXCEPTION 'Illegal signature enrollment status transition from active to %.', NEW.status;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_docutracker_signature_enrollments_guard
  ON docutracker_signature_enrollments;
CREATE TRIGGER trg_docutracker_signature_enrollments_guard
  BEFORE UPDATE OR DELETE ON docutracker_signature_enrollments
  FOR EACH ROW
  EXECUTE FUNCTION docutracker_signature_enrollments_guard();

-- 3. Append-only audit events for enrollment, verification, replacement, revocation & signing.
CREATE TABLE IF NOT EXISTS docutracker_signature_enrollment_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  enrollment_id UUID REFERENCES docutracker_signature_enrollments(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  document_id UUID REFERENCES docutracker_documents(id) ON DELETE SET NULL,
  remarks TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT docutracker_sig_enroll_events_type_check_v1
    CHECK (event_type IN (
      'enrolled',
      'replacement_requested',
      'verified_activated',
      'rejected',
      'superseded',
      'revoked',
      'signing_applied',
      'signing_warn_legacy',
      'signing_blocked_unenrolled',
      'unauthorized_attempt',
      'settings_updated'
    )),
  CONSTRAINT docutracker_sig_enroll_events_meta_object_v1
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_dt_sig_enroll_events_user
  ON docutracker_signature_enrollment_events (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_dt_sig_enroll_events_enrollment
  ON docutracker_signature_enrollment_events (enrollment_id, created_at DESC);

CREATE OR REPLACE FUNCTION docutracker_signature_enrollment_events_append_only()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Signature enrollment audit events are append-only.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_docutracker_signature_enrollment_events_append_only
  ON docutracker_signature_enrollment_events;
CREATE TRIGGER trg_docutracker_signature_enrollment_events_append_only
  BEFORE UPDATE OR DELETE ON docutracker_signature_enrollment_events
  FOR EACH ROW
  EXECUTE FUNCTION docutracker_signature_enrollment_events_append_only();

-- 4. Link completed native signature fields to the verified enrollment version used.
-- Historical rows remain NULL (legacy / unverified specimen) and untouched.
ALTER TABLE docutracker_signature_fields
  ADD COLUMN IF NOT EXISTS signature_enrollment_id UUID
    REFERENCES docutracker_signature_enrollments(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_dt_sig_fields_enrollment
  ON docutracker_signature_fields (signature_enrollment_id)
  WHERE signature_enrollment_id IS NOT NULL;

-- 5. Extend System Access permission action check with verify_signature_enrollment (no grants seeded).
ALTER TABLE docutracker_permissions
  DROP CONSTRAINT IF EXISTS docutracker_permissions_action_check_prod_v1;
ALTER TABLE docutracker_permissions
  DROP CONSTRAINT IF EXISTS docutracker_permissions_action_check;
ALTER TABLE docutracker_permissions
  ADD CONSTRAINT docutracker_permissions_action_check_prod_v1
  CHECK (action IN (
    'view', 'create', 'create_draft', 'submit', 'download', 'edit', 'delete',
    'forward', 'approve', 'reject', 'return', 'release',
    'receive_physical', 'report_physical_incident', 'resolve_physical_incident',
    'redispatch_physical', 'reissue_physical_qr', 'view_department_custody',
    'verify_signature_enrollment'
  )) NOT VALID;
ALTER TABLE docutracker_permissions
  VALIDATE CONSTRAINT docutracker_permissions_action_check_prod_v1;

-- 6. Allow non-document DocuTracker notifications for signature enrollment events.
ALTER TABLE docutracker_notifications
  ALTER COLUMN document_id DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_docutracker_notifications_global_event_key_unique
  ON docutracker_notifications (user_id, type, event_key)
  WHERE document_id IS NULL AND event_key IS NOT NULL;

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
    'physical_signature_recorded',
    'signature_enrollment_pending', 'signature_enrollment_verified',
    'signature_enrollment_rejected', 'signature_enrollment_revoked'
  ));

COMMIT;
