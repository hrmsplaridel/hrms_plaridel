-- DocuTracker: physical custody handoffs, separate from digital workflow status.
-- Existing documents are not backfilled. Digital-only steps stay unchanged.

BEGIN;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS last_confirmed_physical_custodian_id UUID REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE docutracker_documents
  ADD COLUMN IF NOT EXISTS physical_receipt_gate_handoff_id UUID;

CREATE TABLE IF NOT EXISTS docutracker_physical_handoffs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
  sending_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  sending_department_id UUID REFERENCES departments(id) ON DELETE SET NULL,
  destination_department_id UUID REFERENCES departments(id) ON DELETE SET NULL,
  last_confirmed_custodian_id UUID REFERENCES users(id) ON DELETE SET NULL,
  dispatched_at TIMESTAMPTZ,
  expected_receipt_at TIMESTAMPTZ,
  received_by UUID REFERENCES users(id) ON DELETE SET NULL,
  received_at TIMESTAMPTZ,
  receiving_method TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting_receipt',
  dispute_reason TEXT,
  workflow_action TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT docutracker_physical_handoffs_status_check_v1
    CHECK (status IN (
      'prepared', 'in_transit', 'awaiting_receipt', 'received',
      'cancelled', 'disputed', 'missing', 'returned_to_sender'
    )),
  CONSTRAINT docutracker_physical_handoffs_method_check_v1
    CHECK (receiving_method IS NULL OR receiving_method IN ('qr', 'manual', 'search', 'exception'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_docutracker_physical_handoffs_one_active
  ON docutracker_physical_handoffs (document_id)
  WHERE status IN ('prepared', 'in_transit', 'awaiting_receipt', 'disputed');

CREATE INDEX IF NOT EXISTS idx_docutracker_physical_handoffs_destination
  ON docutracker_physical_handoffs (destination_department_id, status, dispatched_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_documents_physical_gate_fkey'
  ) THEN
    ALTER TABLE docutracker_documents
      ADD CONSTRAINT docutracker_documents_physical_gate_fkey
      FOREIGN KEY (physical_receipt_gate_handoff_id)
      REFERENCES docutracker_physical_handoffs(id)
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS docutracker_physical_handoff_receivers (
  handoff_id UUID NOT NULL REFERENCES docutracker_physical_handoffs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (handoff_id, user_id)
);

CREATE TABLE IF NOT EXISTS docutracker_custody_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  document_id UUID NOT NULL REFERENCES docutracker_documents(id) ON DELETE CASCADE,
  handoff_id UUID REFERENCES docutracker_physical_handoffs(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  method TEXT,
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT docutracker_custody_events_type_check_v1
    CHECK (event_type IN (
      'dispatched', 'receipt_confirmed', 'qr_reissued', 'exception_reported',
      'exception_decided', 'sender_confirmed', 'disputed', 'missing', 'returned'
    )),
  CONSTRAINT docutracker_custody_events_metadata_object_check_v1
    CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_docutracker_custody_events_document
  ON docutracker_custody_events (document_id, created_at);

CREATE TABLE IF NOT EXISTS docutracker_receive_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  handoff_id UUID NOT NULL REFERENCES docutracker_physical_handoffs(id) ON DELETE CASCADE,
  actor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  response_payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (handoff_id, actor_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS docutracker_document_qr_tokens (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  handoff_id UUID NOT NULL REFERENCES docutracker_physical_handoffs(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS docutracker_receiving_exceptions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  handoff_id UUID NOT NULL REFERENCES docutracker_physical_handoffs(id) ON DELETE CASCADE,
  reported_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  problem TEXT NOT NULL,
  details TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  decision_notes TEXT,
  sender_confirmed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  sender_confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT docutracker_receiving_exceptions_status_check_v1
    CHECK (status IN ('pending', 'approved', 'rejected')),
  CONSTRAINT docutracker_receiving_exceptions_problem_check_v1
    CHECK (problem IN (
      'no_qr', 'no_tracking_number', 'ambiguous_identity', 'wrong_office',
      'suspected_duplicate', 'damaged_document', 'missing_pages', 'conflicting_custody'
    ))
);

CREATE INDEX IF NOT EXISTS idx_docutracker_receiving_exceptions_pending
  ON docutracker_receiving_exceptions (status, created_at DESC);

ALTER TABLE docutracker_notifications DROP CONSTRAINT IF EXISTS docutracker_notifications_type_check;
ALTER TABLE docutracker_notifications
  ADD CONSTRAINT docutracker_notifications_type_check
  CHECK (type IN (
    'assigned', 'deadline_near', 'overdue', 'escalated', 'returned', 'rejected',
    'released',
    'physical_dispatched', 'physical_receipt_pending', 'physical_receipt_confirmed',
    'physical_receipt_overdue', 'physical_exception_reported', 'physical_exception_decided',
    'physical_disputed'
  ));

COMMIT;
