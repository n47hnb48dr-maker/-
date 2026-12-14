-- Mutual cancellation, experience (CV), OAuth state, promo usage, notification delivery.

CREATE TABLE cancellation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  requested_by_company uuid NOT NULL REFERENCES companies(id),
  requested_by_user uuid REFERENCES users(id),
  reason text,
  refund_cents bigint NOT NULL DEFAULT 0 CHECK (refund_cents >= 0),
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','rejected','withdrawn')),
  responded_by uuid REFERENCES users(id),
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE experience_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  partner text NOT NULL,
  start_month text NOT NULL CHECK (start_month ~ '^\d{4}-\d{2}$'),
  end_month text CHECK (end_month ~ '^\d{4}-\d{2}$'),
  work text NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','pending','verified','rejected')),
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  job_id uuid REFERENCES jobs(id),   -- set when the experience comes from a completed Davylen deal
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_states (
  state_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

ALTER TABLE companies ADD COLUMN fee_promo_code text REFERENCES promo_codes(code);
ALTER TABLE companies ADD COLUMN fee_promo_until date;
ALTER TABLE notifications ADD COLUMN push_done boolean NOT NULL DEFAULT false;
ALTER TABLE subscriptions ADD COLUMN amount_cents int;
ALTER TABLE subscriptions ADD COLUMN payment_ref text UNIQUE;

INSERT INTO platform_settings(key, value) VALUES
  ('require_verified_for_contract', 'true'),
  ('require_verified_for_offers', 'false'),
  ('refund_fee_on_refund', 'false');
ALTER TABLE payments ADD COLUMN due_on text NOT NULL DEFAULT 'on_acceptance'
  CHECK (due_on IN ('on_booking','on_start','on_progress','on_acceptance'));
