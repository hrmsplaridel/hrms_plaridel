-- Migration 44: DocuTracker Alternate Signatory with Mandatory OIC Memorandum (v1)
-- Additive, idempotent migration. Does not modify historical documents,
-- historical signatures, or published workflow versions.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 1. Core OIC Designation records (immutable once approved; amendments create version_no + 1)
CREATE TABLE IF NOT EXISTS docutracker_oic_designations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  designation_group_id UUID NOT NULL DEFAULT gen_random_uuid(),
  version_no INT NOT NULL DEFAULT 1 CHECK (version_no >= 1),
  supersedes_designation_id UUID NULL REFERENCES docutracker_oic_designations(id) ON DELETE SET NULL,
  primary_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  alternate_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  department_id UUID NULL REFERENCES departments(id) ON DELETE SET NULL,
  acting_title TEXT NOT NULL CHECK (char_length(trim(acting_title)) >= 3),
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 3),
  effective_start_at TIMESTAMPTZ NOT NULL,
  effective_end_at TIMESTAMPTZ NOT NULL,
  effective_timezone TEXT NOT NULL DEFAULT 'Asia/Manila',
  primary_authority_mode TEXT NOT NULL DEFAULT 'co_sign_allowed'
    CHECK (primary_authority_mode IN ('co_sign_allowed', 'suspend_primary')),
  allowed_actions TEXT[] NOT NULL
    CHECK (
      cardinality(allowed_actions) >= 1
      AND allowed_actions <@ ARRAY['sign_in_app', 'sign_physical', 'approve', 'forward', 'return', 'reject']::text[]
    ),
  memo_source TEXT NOT NULL CHECK (memo_source IN ('uploaded_file', 'docutracker_document')),
  memo_number TEXT NOT NULL CHECK (char_length(trim(memo_number)) >= 2),
  memo_date DATE NOT NULL,
  memo_document_id UUID NULL REFERENCES docutracker_documents(id) ON DELETE RESTRICT,
  memo_title_snapshot TEXT NULL,
  memo_file_path TEXT NULL,
  memo_file_name TEXT NULL,
  memo_file_mime_type TEXT NULL,
  memo_file_size_bytes BIGINT NULL CHECK (memo_file_size_bytes IS NULL OR memo_file_size_bytes > 0),
  memo_file_sha256 TEXT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_verification', 'approved', 'rejected', 'revoked', 'cancelled', 'superseded')),
  submitted_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NULL,
  verified_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  verified_at TIMESTAMPTZ NULL,
  verification_remarks TEXT NULL,
  authenticity_verification_source TEXT NULL CHECK (
    authenticity_verification_source IS NULL
    OR authenticity_verification_source IN (
      'approved_docutracker_record',
      'physical_original_inspected',
      'issuing_office_confirmed',
      'official_logbook_registry'
    )
  ),
  rejected_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  rejected_at TIMESTAMPTZ NULL,
  rejection_reason TEXT NULL,
  revoked_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ NULL,
  revocation_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT docutracker_oic_distinct_users CHECK (primary_user_id <> alternate_user_id),
  CONSTRAINT docutracker_oic_valid_window CHECK (effective_end_at > effective_start_at),
  CONSTRAINT docutracker_oic_memo_complete CHECK (
    (memo_source = 'docutracker_document' AND memo_document_id IS NOT NULL)
    OR (
      memo_source = 'uploaded_file'
      AND memo_file_path IS NOT NULL
      AND char_length(trim(memo_file_path)) > 0
      AND memo_file_sha256 IS NOT NULL
      AND char_length(trim(memo_file_sha256)) = 64
    )
  ),
  CONSTRAINT docutracker_oic_independent_verifier CHECK (
    verified_by IS NULL
    OR (
      verified_by <> submitted_by
      AND verified_by <> primary_user_id
      AND verified_by <> alternate_user_id
    )
  ),
  CONSTRAINT docutracker_oic_group_version_uniq UNIQUE (designation_group_id, version_no)
);

CREATE INDEX IF NOT EXISTS idx_dt_oic_primary_status
  ON docutracker_oic_designations (primary_user_id, status, effective_start_at, effective_end_at);

CREATE INDEX IF NOT EXISTS idx_dt_oic_alternate_status
  ON docutracker_oic_designations (alternate_user_id, status, effective_start_at, effective_end_at);

CREATE INDEX IF NOT EXISTS idx_dt_oic_status_created
  ON docutracker_oic_designations (status, created_at DESC);

-- 2. Normalized designation scopes with GiST exclusion preventing overlapping approved authority
CREATE TABLE IF NOT EXISTS docutracker_oic_designation_scopes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  designation_id UUID NOT NULL REFERENCES docutracker_oic_designations(id) ON DELETE CASCADE,
  primary_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  document_type TEXT NOT NULL CHECK (char_length(trim(document_type)) >= 1 AND document_type <> '*'),
  signatory_role TEXT NOT NULL DEFAULT '*' CHECK (char_length(trim(signatory_role)) >= 1),
  effective_range TSTZRANGE NOT NULL CHECK (NOT isempty(effective_range)),
  is_approved_active BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT docutracker_oic_scope_uniq UNIQUE (designation_id, document_type, signatory_role)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'docutracker_oic_scopes_no_overlap'
  ) THEN
    ALTER TABLE docutracker_oic_designation_scopes
      ADD CONSTRAINT docutracker_oic_scopes_no_overlap
      EXCLUDE USING gist (
        primary_user_id WITH =,
        document_type WITH =,
        signatory_role WITH =,
        effective_range WITH &&
      )
      WHERE (is_approved_active = true);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_dt_oic_scopes_lookup
  ON docutracker_oic_designation_scopes (primary_user_id, document_type, signatory_role)
  WHERE is_approved_active = true;

CREATE INDEX IF NOT EXISTS idx_dt_oic_scopes_designation
  ON docutracker_oic_designation_scopes (designation_id);

-- 3. Immutable OIC designation lifecycle & access audit trail
CREATE TABLE IF NOT EXISTS docutracker_oic_designation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  designation_id UUID NOT NULL REFERENCES docutracker_oic_designations(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'created',
      'submitted',
      'verified',
      'rejected',
      'revoked',
      'cancelled',
      'superseded',
      'amended',
      'memo_viewed',
      'delegated_action_used'
    )
  ),
  actor_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  remarks TEXT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dt_oic_events_designation
  ON docutracker_oic_designation_events (designation_id, created_at DESC);

-- 3b. OIC Memorandum Content Extraction & Local OCR Validation records
CREATE TABLE IF NOT EXISTS docutracker_oic_memo_extractions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  designation_id UUID NULL REFERENCES docutracker_oic_designations(id) ON DELETE CASCADE,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  memo_source TEXT NOT NULL CHECK (memo_source IN ('uploaded_file', 'docutracker_document')),
  memo_document_id UUID NULL REFERENCES docutracker_documents(id) ON DELETE SET NULL,
  file_path TEXT NULL,
  file_name TEXT NULL,
  file_mime_type TEXT NULL,
  file_size_bytes BIGINT NULL CHECK (file_size_bytes IS NULL OR file_size_bytes > 0),
  file_sha256 TEXT NULL,
  page_count INT NULL CHECK (page_count IS NULL OR page_count >= 0),
  blank_page_count INT NOT NULL DEFAULT 0 CHECK (blank_page_count >= 0),
  hidden_text_detected BOOLEAN NOT NULL DEFAULT false,
  extraction_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    extraction_status IN (
      'pending',
      'processing',
      'content_detected',
      'review_required',
      'mismatch_detected',
      'unreadable',
      'invalid_blank',
      'invalid_unrelated',
      'ocr_unavailable',
      'failed'
    )
  ),
  extraction_method TEXT NULL CHECK (
    extraction_method IS NULL
    OR extraction_method IN (
      'native_docutracker',
      'pdftotext',
      'tesseract_ocr',
      'hybrid_pdf_ocr'
    )
  ),
  engine_version TEXT NULL,
  languages_used TEXT NULL,
  mean_confidence NUMERIC(5,2) NULL,
  extracted_text TEXT NULL,
  extracted_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  validation_findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  manual_corrections JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dt_oic_extractions_designation
  ON docutracker_oic_memo_extractions (designation_id)
  WHERE designation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dt_oic_extractions_uploader
  ON docutracker_oic_memo_extractions (uploaded_by, created_at DESC);

ALTER TABLE docutracker_oic_designations
  ADD COLUMN IF NOT EXISTS memo_extraction_id UUID NULL
    REFERENCES docutracker_oic_memo_extractions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS authenticity_verification_source TEXT NULL;

-- 4. Additive nullable OIC snapshot columns on existing DocuTracker signing & history tables
ALTER TABLE docutracker_signature_fields
  ADD COLUMN IF NOT EXISTS oic_designation_id UUID NULL REFERENCES docutracker_oic_designations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS oic_designation_version INT NULL,
  ADD COLUMN IF NOT EXISTS on_behalf_of_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS acting_capacity_label TEXT NULL,
  ADD COLUMN IF NOT EXISTS oic_memo_number_snapshot TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_dt_sig_fields_oic
  ON docutracker_signature_fields (oic_designation_id)
  WHERE oic_designation_id IS NOT NULL;

ALTER TABLE docutracker_physical_signatures
  ADD COLUMN IF NOT EXISTS oic_designation_id UUID NULL REFERENCES docutracker_oic_designations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS oic_designation_version INT NULL,
  ADD COLUMN IF NOT EXISTS on_behalf_of_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS acting_capacity_label TEXT NULL,
  ADD COLUMN IF NOT EXISTS oic_memo_number_snapshot TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_dt_phys_sig_oic
  ON docutracker_physical_signatures (oic_designation_id)
  WHERE oic_designation_id IS NOT NULL;

ALTER TABLE docutracker_document_history
  ADD COLUMN IF NOT EXISTS oic_designation_id UUID NULL REFERENCES docutracker_oic_designations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS on_behalf_of_user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS acting_capacity_label TEXT NULL;

-- 5. Extend System Access permission action check with OIC governance actions (no grants seeded).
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
    'verify_signature_enrollment',
    'manage_oic_designations', 'verify_oic_designations'
  )) NOT VALID;
ALTER TABLE docutracker_permissions
  VALIDATE CONSTRAINT docutracker_permissions_action_check_prod_v1;

-- 6. Extend DocuTracker notification type check with oic_designation.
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
    'signature_enrollment_rejected', 'signature_enrollment_revoked',
    'oic_designation'
  ));
