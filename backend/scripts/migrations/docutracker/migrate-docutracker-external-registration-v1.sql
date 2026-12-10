-- DocuTracker Migration 41: Existing Document Registration (external documents).
-- Additive, idempotent migration on docutracker_documents.
-- Preserves all historical native documents (registration_mode = 'native',
-- document_format = 'digital_only') and keeps document_number globally unique.

BEGIN;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS registration_mode TEXT NOT NULL DEFAULT 'native';

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS official_document_number TEXT;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS document_format TEXT NOT NULL DEFAULT 'digital_only';

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS original_document_date DATE;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS physical_page_count INT;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS physical_condition TEXT;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS physical_condition_notes TEXT;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS supporting_attachments_summary TEXT;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS registration_acknowledged_at TIMESTAMPTZ;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS registration_acknowledged_by UUID
    REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS registration_idempotency_key TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_documents_registration_mode_check_v1'
  ) THEN
    ALTER TABLE docutracker_documents
      ADD CONSTRAINT docutracker_documents_registration_mode_check_v1
      CHECK (registration_mode IN ('native', 'external'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_documents_official_number_check_v1'
  ) THEN
    ALTER TABLE docutracker_documents
      ADD CONSTRAINT docutracker_documents_official_number_check_v1
      CHECK (
        official_document_number IS NULL
        OR length(btrim(official_document_number)) BETWEEN 1 AND 120
      );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_documents_document_format_check_v1'
  ) THEN
    ALTER TABLE docutracker_documents
      ADD CONSTRAINT docutracker_documents_document_format_check_v1
      CHECK (document_format IN ('physical_only', 'digital_only', 'physical_and_digital'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_documents_physical_page_count_check_v1'
  ) THEN
    ALTER TABLE docutracker_documents
      ADD CONSTRAINT docutracker_documents_physical_page_count_check_v1
      CHECK (physical_page_count IS NULL OR physical_page_count BETWEEN 1 AND 5000);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_documents_physical_condition_check_v1'
  ) THEN
    ALTER TABLE docutracker_documents
      ADD CONSTRAINT docutracker_documents_physical_condition_check_v1
      CHECK (
        physical_condition IS NULL
        OR physical_condition IN ('intact', 'worn', 'damaged', 'incomplete', 'sealed')
      );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_documents_physical_notes_check_v1'
  ) THEN
    ALTER TABLE docutracker_documents
      ADD CONSTRAINT docutracker_documents_physical_notes_check_v1
      CHECK (
        physical_condition_notes IS NULL
        OR length(btrim(physical_condition_notes)) <= 300
      );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_documents_supporting_attachments_check_v1'
  ) THEN
    ALTER TABLE docutracker_documents
      ADD CONSTRAINT docutracker_documents_supporting_attachments_check_v1
      CHECK (
        supporting_attachments_summary IS NULL
        OR length(btrim(supporting_attachments_summary)) <= 300
      );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_documents_external_reg_check_v1'
  ) THEN
    ALTER TABLE docutracker_documents
      ADD CONSTRAINT docutracker_documents_external_reg_check_v1
      CHECK (
        registration_mode = 'native'
        OR (
          registration_acknowledged_at IS NOT NULL
          AND registration_acknowledged_by IS NOT NULL
          AND (
            document_format = 'digital_only'
            OR (physical_page_count IS NOT NULL AND physical_condition IS NOT NULL)
          )
        )
      );
  END IF;
END $$;

-- Non-unique normalized index for dual-ID search and duplicate registration warnings.
CREATE INDEX IF NOT EXISTS idx_docutracker_documents_official_number_norm
  ON docutracker_documents (lower(btrim(official_document_number)), document_type)
  WHERE official_document_number IS NOT NULL AND deleted_at IS NULL;

-- Per-creator idempotency guard for external registration retries.
CREATE UNIQUE INDEX IF NOT EXISTS idx_docutracker_documents_reg_idem
  ON docutracker_documents (created_by, registration_idempotency_key)
  WHERE registration_idempotency_key IS NOT NULL;

COMMIT;
