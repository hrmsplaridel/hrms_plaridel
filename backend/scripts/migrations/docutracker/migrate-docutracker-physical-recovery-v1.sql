-- DocuTracker: physical recovery events, incident problems, and replacement links.
-- Additive only. Does not backfill documents or rewrite signatures.
-- Does not clear physical receipt gates and does not mark a missing original received.

BEGIN;

ALTER TABLE docutracker_physical_handoffs
  ADD COLUMN IF NOT EXISTS replacement_document_id UUID REFERENCES docutracker_documents(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'docutracker_physical_handoffs_replacement_not_self_check_v1'
  ) THEN
    ALTER TABLE docutracker_physical_handoffs
      ADD CONSTRAINT docutracker_physical_handoffs_replacement_not_self_check_v1
      CHECK (replacement_document_id IS NULL OR replacement_document_id <> document_id);
  END IF;
END $$;

ALTER TABLE docutracker_custody_events DROP CONSTRAINT IF EXISTS docutracker_custody_events_type_check_v1;
ALTER TABLE docutracker_custody_events
  ADD CONSTRAINT docutracker_custody_events_type_check_v1
  CHECK (event_type IN (
    'dispatched', 'receipt_confirmed', 'qr_reissued', 'exception_reported',
    'exception_decided', 'sender_confirmed', 'disputed', 'missing', 'returned',
    'found', 'handoff_cancelled', 'recovery_decided'
  ));

ALTER TABLE docutracker_receiving_exceptions DROP CONSTRAINT IF EXISTS docutracker_receiving_exceptions_problem_check_v1;
ALTER TABLE docutracker_receiving_exceptions
  ADD CONSTRAINT docutracker_receiving_exceptions_problem_check_v1
  CHECK (problem IN (
    'no_qr', 'no_tracking_number', 'ambiguous_identity', 'wrong_office',
    'suspected_duplicate', 'damaged_document', 'missing_pages', 'conflicting_custody',
    'original_missing', 'wrong_document', 'not_received', 'other'
  ));

ALTER TABLE docutracker_notifications DROP CONSTRAINT IF EXISTS docutracker_notifications_type_check;
ALTER TABLE docutracker_notifications
  ADD CONSTRAINT docutracker_notifications_type_check
  CHECK (type IN (
    'assigned', 'deadline_near', 'overdue', 'escalated', 'returned', 'rejected',
    'released',
    'physical_dispatched', 'physical_receipt_pending', 'physical_receipt_confirmed',
    'physical_receipt_overdue', 'physical_exception_reported', 'physical_exception_decided',
    'physical_disputed', 'physical_missing'
  ));

COMMIT;
