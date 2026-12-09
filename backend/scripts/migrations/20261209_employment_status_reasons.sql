-- Run after 20261116_employee_separation_reasons.sql.
-- Make separation reasons data-driven: admins add or disable reasons without code changes.
-- Codes are permanent once used; labels, order, enable flag and return rule are editable.
BEGIN;

CREATE TABLE IF NOT EXISTS employment_statuses (
  code TEXT PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  label TEXT NOT NULL CHECK (char_length(btrim(label)) BETWEEN 2 AND 60),
  kind TEXT NOT NULL CHECK (kind IN ('active', 'inactive', 'separation')),
  allows_return BOOLEAN NOT NULL DEFAULT true,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS employment_statuses_label_key
  ON employment_statuses (lower(btrim(label)));

INSERT INTO employment_statuses (code, label, kind, allows_return, sort_order) VALUES
  ('active', 'Active', 'active', true, 0),
  ('inactive', 'Inactive', 'inactive', true, 1),
  ('resigned', 'Resigned', 'separation', true, 10),
  ('retired', 'Retired', 'separation', true, 20),
  ('terminated', 'Terminated', 'separation', true, 30),
  ('deceased', 'Deceased', 'separation', false, 40),
  ('contract_expired', 'Contract expired', 'separation', true, 50)
ON CONFLICT (code) DO NOTHING;

-- Replace the fixed lists with references to the table.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_employment_status_check;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_employment_status_fkey;
ALTER TABLE users ADD CONSTRAINT users_employment_status_fkey
  FOREIGN KEY (employment_status) REFERENCES employment_statuses(code);

ALTER TABLE employee_service_returns
  DROP CONSTRAINT IF EXISTS employee_service_returns_prior_employment_status_check;
ALTER TABLE employee_service_returns
  DROP CONSTRAINT IF EXISTS employee_service_returns_prior_employment_status_fkey;
ALTER TABLE employee_service_returns
  ADD CONSTRAINT employee_service_returns_prior_employment_status_fkey
  FOREIGN KEY (prior_employment_status) REFERENCES employment_statuses(code);

COMMIT;
