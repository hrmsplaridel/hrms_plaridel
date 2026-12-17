-- Paper leave card lines (cutoff year up to the opening cutoff) that explain an
-- employee's verified opening balance. Informational only: balances are unchanged.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS leave_opening_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES leave_opening_balance_setups(user_id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('balance_forward','entry')),
  period_from DATE NOT NULL,
  period_to DATE NOT NULL CHECK (period_to >= period_from),
  particulars TEXT NOT NULL CHECK (btrim(particulars) <> '' AND length(particulars) <= 200),
  vl_earned NUMERIC(10,3) NOT NULL DEFAULT 0 CHECK (vl_earned >= 0),
  vl_used NUMERIC(10,3) NOT NULL DEFAULT 0 CHECK (vl_used >= 0),
  vl_without_pay NUMERIC(10,3) NOT NULL DEFAULT 0 CHECK (vl_without_pay >= 0),
  sl_earned NUMERIC(10,3) NOT NULL DEFAULT 0 CHECK (sl_earned >= 0),
  sl_used NUMERIC(10,3) NOT NULL DEFAULT 0 CHECK (sl_used >= 0),
  sl_without_pay NUMERIC(10,3) NOT NULL DEFAULT 0 CHECK (sl_without_pay >= 0),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, line_no)
);
COMMIT;
