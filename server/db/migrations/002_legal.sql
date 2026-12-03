-- Consent records (DPDP Act 2023), marketing opt-in, grievance & data-rights tickets.
ALTER TABLE users ADD COLUMN consent_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN consent_version TEXT;
ALTER TABLE users ADD COLUMN marketing_opt_in BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE orders ADD COLUMN terms_accepted_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN terms_version TEXT;

CREATE SEQUENCE ticket_seq START 1001;
CREATE TABLE tickets (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number       TEXT NOT NULL UNIQUE,                 -- GR-1001 (grievance) / DP-1002 (data request)
  kind         TEXT NOT NULL CHECK (kind IN ('GRIEVANCE','DATA_ACCESS','DATA_CORRECTION','DATA_ERASURE','CONSENT_WITHDRAWAL','NOMINATION')),
  user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  name         TEXT NOT NULL,
  email        TEXT NOT NULL,
  phone        TEXT,
  order_number TEXT,
  subject      TEXT NOT NULL,
  details      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACKNOWLEDGED','IN_PROGRESS','RESOLVED','REJECTED')),
  ack_due_at   TIMESTAMPTZ NOT NULL,
  due_at       TIMESTAMPTZ NOT NULL,
  acknowledged_at TIMESTAMPTZ,
  resolved_at  TIMESTAMPTZ,
  resolution   TEXT,
  ack_alerted  BOOLEAN NOT NULL DEFAULT FALSE,
  due_alerted  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX tickets_open ON tickets (due_at) WHERE status NOT IN ('RESOLVED','REJECTED');
