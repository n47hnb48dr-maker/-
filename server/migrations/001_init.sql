-- Davylen — initial schema. All money amounts are integer euro cents.
-- Append-only tables (audit_log, contract_versions, contract_signatures, payment_events)
-- are protected by triggers against UPDATE/DELETE.

CREATE TABLE platform_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── users, sessions, auth ─────────────
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text NOT NULL,
  name text NOT NULL,
  phone text,
  locale text NOT NULL DEFAULT 'nl' CHECK (locale IN ('nl','en','es','de','fr','ro','ru','uk','pl')),
  email_verified_at timestamptz,
  totp_secret_enc text,
  totp_enabled boolean NOT NULL DEFAULT false,
  recovery_codes_hash text[] NOT NULL DEFAULT '{}',
  platform_role text CHECK (platform_role IN ('moderator','admin')),
  staff_permissions text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','deleted')),
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  notify_email boolean NOT NULL DEFAULT true,
  notify_push boolean NOT NULL DEFAULT true,
  terms_version text,
  terms_accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email)) WHERE status <> 'deleted';

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  csrf_token text NOT NULL,
  mfa_passed boolean NOT NULL DEFAULT false,
  device text,
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE email_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify','reset','delete','invite')),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_outbox (
  id bigserial PRIMARY KEY,
  to_email text NOT NULL,
  template text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','logged')),
  attempts int NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);

-- ───────────── plans, companies, members ─────────────
CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  price_month_cents int NOT NULL DEFAULT 0 CHECK (price_month_cents >= 0),
  fee_pct numeric(5,2),              -- NULL = platform default
  max_crews int,
  max_members int,
  features jsonb NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  sort int NOT NULL DEFAULT 0
);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  names jsonb NOT NULL,              -- {"nl":"…","en":"…",…}
  active boolean NOT NULL DEFAULT true,
  sort int NOT NULL DEFAULT 0
);

CREATE TABLE companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_name text NOT NULL,
  legal_name text,
  legal_form text NOT NULL,
  kvk text NOT NULL,
  btw_id text,
  founded date,
  street text NOT NULL,
  postcode text NOT NULL,
  city text NOT NULL,
  lat double precision,
  lng double precision,
  mode text NOT NULL DEFAULT 'both' CHECK (mode IN ('client','contractor','both')),
  specialties text[] NOT NULL DEFAULT '{}',
  since_year int,
  bio text,
  travel_radius_km int NOT NULL DEFAULT 50 CHECK (travel_radius_km BETWEEN 1 AND 400),
  verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified','pending','verified','update_required','rejected','blocked')),
  plan_id uuid REFERENCES plans(id),
  custom_fee_pct numeric(5,2),
  mollie_org_id text,
  mollie_tokens_enc text,
  mollie_profile_id text,
  payouts_enabled boolean NOT NULL DEFAULT false,
  public_contact_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX companies_kvk ON companies(kvk) WHERE deleted_at IS NULL;

CREATE TABLE company_members (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','manager','member')),
  permissions text[] NOT NULL DEFAULT '{}',
  is_representative boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX company_members_user ON company_members(user_id);

CREATE TABLE company_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('manager','member')),
  permissions text[] NOT NULL DEFAULT '{}',
  token_hash text NOT NULL UNIQUE,
  invited_by uuid REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES plans(id),
  status text NOT NULL CHECK (status IN ('pending','active','cancelled','past_due')),
  promo_code text,
  provider_ref text,
  started_at timestamptz NOT NULL DEFAULT now(),
  current_period_end timestamptz,
  cancelled_at timestamptz
);

CREATE TABLE promo_codes (
  code text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('fee_discount_pct','subscription_discount_pct')),
  value numeric(6,2) NOT NULL CHECK (value > 0 AND value <= 100),
  valid_from date,
  valid_until date,
  max_uses int,
  used int NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── documents (encrypted at rest) ─────────────
CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid REFERENCES companies(id) ON DELETE SET NULL,
  uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
  purpose text NOT NULL,             -- verification | job_media | chat | portfolio | evidence | contract | invoice | export | review | progress
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','deal','public','staff')),
  job_id uuid,
  filename text NOT NULL,
  mime text NOT NULL,
  size_bytes int NOT NULL,
  sha256 text NOT NULL,
  storage_key text NOT NULL,
  encrypted boolean NOT NULL DEFAULT true,
  retention_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX documents_job ON documents(job_id);

-- ───────────── verification ─────────────
CREATE TABLE verification_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('kvk','legal_name','legal_form','btw','address','representative','bank','avb','vca','certificate','permit')),
  status text NOT NULL DEFAULT 'unverified'
    CHECK (status IN ('unverified','pending','verified','update_required','rejected','blocked')),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','kvk_api','vies','payment_provider')),
  label text,                        -- e.g. certificate name
  public_summary text,               -- what may be shown in the public profile
  details jsonb NOT NULL DEFAULT '{}',
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  valid_until date,
  expiry_notified_at timestamptz,
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_company ON verification_checks(company_id);

-- ───────────── crews & availability ─────────────
CREATE TABLE crews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  size int NOT NULL CHECK (size BETWEEN 1 AND 999),
  specialties text[] NOT NULL DEFAULT '{}',
  home_city text,
  works_weekends boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE crew_unavailability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  crew_id uuid NOT NULL REFERENCES crews(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('vacation','holiday','blocked')),
  start_date date NOT NULL,
  end_date date NOT NULL,
  people int,                        -- NULL = the whole crew
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

-- ───────────── jobs ─────────────
CREATE SEQUENCE job_number_seq START 1001;
CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE,
  company_id uuid NOT NULL REFERENCES companies(id),
  created_by uuid REFERENCES users(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','published','offers_received','contractor_selected','contract_confirmed','booked',
    'started','in_progress','submitted','revision_requested','accepted','paid','warranty','closed','cancelled')),
  title text NOT NULL,
  description text,
  category_code text,
  building_type text,
  sector text CHECK (sector IN ('residential','commercial')),
  street text, postcode text, city text,
  lat double precision, lng double precision,       -- exact (deal participants only)
  approx_lat double precision, approx_lng double precision, -- public, ~1 km
  hide_address boolean NOT NULL DEFAULT true,
  start_date date, end_date date,
  wall_area_m2 numeric(10,2), ceiling_area_m2 numeric(10,2),
  surfaces text[] NOT NULL DEFAULT '{}',
  location_type text CHECK (location_type IN ('interior','exterior','both')),
  prep_work text,
  filler boolean NOT NULL DEFAULT false,
  sanding boolean NOT NULL DEFAULT false,
  primer boolean NOT NULL DEFAULT false,
  coats int CHECK (coats BETWEEN 0 AND 10),
  paint_type text, paint_color text,
  scaffolding boolean NOT NULL DEFAULT false,
  lift boolean NOT NULL DEFAULT false,
  materials_by text CHECK (materials_by IN ('client','contractor','shared')),
  equipment_by text CHECK (equipment_by IN ('client','contractor','shared')),
  budget_cents bigint CHECK (budget_cents >= 0),
  budget_vat text,                   -- 'excl' | 'incl'
  people_needed int NOT NULL DEFAULT 1 CHECK (people_needed BETWEEN 1 AND 999),
  qualifications text,
  warranty_terms text,
  payment_terms text,
  copied_from uuid REFERENCES jobs(id),
  published_at timestamptz,
  contractor_company_id uuid REFERENCES companies(id),
  accepted_offer_id uuid,
  warranty_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_status ON jobs(status);
CREATE INDEX jobs_company ON jobs(company_id);

CREATE TABLE job_media (
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('photo','video','drawing','document','before','after','progress')),
  public boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, document_id)
);

CREATE TABLE job_invitations (
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  invited_by uuid REFERENCES users(id),
  declined_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, company_id)
);

CREATE TABLE job_events (
  id bigserial PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  actor_user uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_company uuid REFERENCES companies(id) ON DELETE SET NULL,
  from_status text, to_status text,
  kind text NOT NULL,
  note text,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_events_job ON job_events(job_id);

-- ───────────── offers / quotes ─────────────
CREATE TABLE offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  crew_id uuid REFERENCES crews(id),
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','countered','withdrawn','declined','accepted','expired')),
  current_version int NOT NULL DEFAULT 1,
  client_agreed_version int,
  contractor_agreed_version int,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, company_id)
);

CREATE TABLE offer_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id uuid NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
  version int NOT NULL,
  author_company_id uuid NOT NULL REFERENCES companies(id),
  author_user uuid REFERENCES users(id),
  labour_cents bigint NOT NULL DEFAULT 0 CHECK (labour_cents >= 0),
  materials_cents bigint NOT NULL DEFAULT 0 CHECK (materials_cents >= 0),
  transport_cents bigint NOT NULL DEFAULT 0 CHECK (transport_cents >= 0),
  equipment_cents bigint NOT NULL DEFAULT 0 CHECK (equipment_cents >= 0),
  extras_cents bigint NOT NULL DEFAULT 0 CHECK (extras_cents >= 0),
  tax_code text NOT NULL,
  vat_rate numeric(5,2) NOT NULL,
  reverse_charge boolean NOT NULL DEFAULT false,
  net_cents bigint NOT NULL,
  vat_cents bigint NOT NULL,
  total_cents bigint NOT NULL,
  fee_pct numeric(5,2) NOT NULL,
  fee_cents bigint NOT NULL,
  valid_until date NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  people int NOT NULL DEFAULT 1,
  payment_terms text,
  payment_schedule jsonb NOT NULL DEFAULT '[]',  -- [{kind:'deposit'|'milestone'|'final', pct, label}]
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (offer_id, version),
  CHECK (end_date >= start_date)
);

-- ───────────── tax ─────────────
CREATE TABLE tax_rules (
  code text PRIMARY KEY,
  rate_pct numeric(5,2) NOT NULL,
  reverse_charge boolean NOT NULL DEFAULT false,
  description jsonb NOT NULL,
  invoice_note text,
  active boolean NOT NULL DEFAULT true,
  needs_confirmation text            -- warning shown before use (e.g. 9% conditions)
);

-- ───────────── contracts (immutable versions) ─────────────
CREATE TABLE contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE,
  job_id uuid NOT NULL REFERENCES jobs(id),
  offer_id uuid NOT NULL REFERENCES offers(id),
  client_company_id uuid NOT NULL REFERENCES companies(id),
  contractor_company_id uuid NOT NULL REFERENCES companies(id),
  template_code text NOT NULL,
  template_version text NOT NULL,
  status text NOT NULL DEFAULT 'pending_signatures' CHECK (status IN ('pending_signatures','signed','superseded','cancelled')),
  current_version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE contract_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id uuid NOT NULL REFERENCES contracts(id),
  version int NOT NULL,
  reason text NOT NULL,              -- initial | change_order | reschedule
  content jsonb NOT NULL,
  content_hash text NOT NULL,
  prev_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, version)
);

CREATE TABLE contract_signatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_version_id uuid NOT NULL REFERENCES contract_versions(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL REFERENCES users(id),
  signer_name text NOT NULL,
  content_hash text NOT NULL,
  ip_hash text,
  user_agent text,
  signed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_version_id, company_id)
);

-- ───────────── bookings, schedule changes ─────────────
CREATE TABLE bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id),
  crew_id uuid NOT NULL REFERENCES crews(id),
  start_date date NOT NULL,
  end_date date NOT NULL,
  people int NOT NULL CHECK (people >= 1),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','completed')),
  cancelled_by uuid REFERENCES users(id),
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX bookings_crew ON bookings(crew_id) WHERE status = 'active';

CREATE TABLE schedule_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  proposed_by_company uuid NOT NULL REFERENCES companies(id),
  proposed_by_user uuid REFERENCES users(id),
  new_start date NOT NULL,
  new_end date NOT NULL,
  reason text,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','rejected','withdrawn')),
  responded_by uuid REFERENCES users(id),
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── execution ─────────────
CREATE TABLE progress_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  author_user uuid REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('before','progress','after','delivery')),
  text text,
  document_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE acceptance_protocols (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id),
  decision text NOT NULL CHECK (decision IN ('accepted','revision')),
  checklist jsonb NOT NULL,
  remarks text,
  signed_by uuid NOT NULL REFERENCES users(id),
  signer_name text NOT NULL,
  content_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE change_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  proposed_by_company uuid NOT NULL REFERENCES companies(id),
  proposed_by_user uuid REFERENCES users(id),
  description text NOT NULL,
  net_cents bigint NOT NULL CHECK (net_cents >= 0),
  tax_code text NOT NULL,
  vat_cents bigint NOT NULL,
  total_cents bigint NOT NULL,
  fee_cents bigint NOT NULL,
  extra_days int NOT NULL DEFAULT 0 CHECK (extra_days >= 0),
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','rejected','withdrawn')),
  responded_by uuid REFERENCES users(id),
  responded_at timestamptz,
  contract_version int,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── payments ─────────────
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id),
  contract_id uuid NOT NULL REFERENCES contracts(id),
  change_order_id uuid REFERENCES change_orders(id),
  kind text NOT NULL CHECK (kind IN ('deposit','milestone','final','change_order')),
  label text,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  fee_cents bigint NOT NULL CHECK (fee_cents >= 0),
  currency text NOT NULL DEFAULT 'EUR',
  status text NOT NULL DEFAULT 'due' CHECK (status IN ('due','open','pending','paid','failed','expired','canceled','refunded','partially_refunded')),
  provider text NOT NULL DEFAULT 'mollie',
  provider_ref text UNIQUE,
  provider_mode text,                -- test | live
  checkout_url text,
  method text,
  failure_reason text,
  refunded_cents bigint NOT NULL DEFAULT 0,
  seq int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_job ON payments(job_id);

CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  dispute_id uuid,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  reason text NOT NULL,
  basis text NOT NULL,               -- contractual basis: cancellation | dispute_agreement | mutual
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','queued','pending','processing','refunded','failed','canceled')),
  provider_ref text UNIQUE,
  requested_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payment_events (
  id bigserial PRIMARY KEY,
  provider text NOT NULL,
  provider_ref text NOT NULL,
  status text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── invoices ─────────────
CREATE TABLE invoice_counters (series text PRIMARY KEY, year int NOT NULL, last int NOT NULL);
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('work','platform_fee','subscription','credit_note')),
  issuer_company_id uuid REFERENCES companies(id),   -- NULL = Davylen
  recipient_company_id uuid REFERENCES companies(id),
  job_id uuid REFERENCES jobs(id),
  payment_id uuid REFERENCES payments(id),
  refund_id uuid REFERENCES refunds(id),
  lines jsonb NOT NULL,
  net_cents bigint NOT NULL,
  vat_cents bigint NOT NULL,
  gross_cents bigint NOT NULL,
  tax_code text NOT NULL,
  reverse_charge boolean NOT NULL DEFAULT false,
  issuer_snapshot jsonb NOT NULL,
  recipient_snapshot jsonb NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── chat ─────────────
CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  client_company_id uuid NOT NULL REFERENCES companies(id),
  contractor_company_id uuid NOT NULL REFERENCES companies(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, contractor_company_id)
);

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_user uuid REFERENCES users(id) ON DELETE SET NULL,
  sender_company uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL CHECK (kind IN ('text','image','document','voice')),
  body text,
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  lang text,
  retention_until date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX messages_conv ON messages(conversation_id, created_at);

CREATE TABLE message_reads (
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);

CREATE TABLE message_translations (
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  lang text NOT NULL,
  text text NOT NULL,
  provider text NOT NULL,
  PRIMARY KEY (message_id, lang)
);

CREATE TABLE abuse_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_user uuid REFERENCES users(id) ON DELETE SET NULL,
  target_type text NOT NULL CHECK (target_type IN ('message','company','job','review','user')),
  target_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('fraud','spam','abuse','illegal','other')),
  text text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','actioned','dismissed')),
  handled_by uuid REFERENCES users(id),
  handled_at timestamptz,
  decision text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── notifications ─────────────
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user ON notifications(user_id, created_at DESC);

CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reminders_sent (
  key text PRIMARY KEY,
  sent_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── reviews ─────────────
CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id),
  author_company_id uuid NOT NULL REFERENCES companies(id),
  author_user uuid REFERENCES users(id) ON DELETE SET NULL,
  target_company_id uuid NOT NULL REFERENCES companies(id),
  quality int CHECK (quality BETWEEN 1 AND 5),
  timeliness int CHECK (timeliness BETWEEN 1 AND 5),
  communication int NOT NULL CHECK (communication BETWEEN 1 AND 5),
  payment_reliability int CHECK (payment_reliability BETWEEN 1 AND 5),
  overall numeric(3,2) NOT NULL,
  text text NOT NULL,
  photo_ids uuid[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('published','hidden','under_appeal','removed')),
  reply_text text,
  reply_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, author_company_id)
);

CREATE TABLE review_appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','upheld','rejected')),
  decided_by uuid REFERENCES users(id),
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);

-- ───────────── disputes & warranty ─────────────
CREATE TABLE disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id),
  kind text NOT NULL CHECK (kind IN ('dispute','warranty')),
  opened_by_company uuid NOT NULL REFERENCES companies(id),
  opened_by_user uuid REFERENCES users(id),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_review','proposal','resolved','closed','escalated')),
  assigned_to uuid REFERENCES users(id),
  resolution text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dispute_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id uuid NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
  author_user uuid REFERENCES users(id) ON DELETE SET NULL,
  author_company uuid REFERENCES companies(id),
  staff boolean NOT NULL DEFAULT false,
  kind text NOT NULL CHECK (kind IN ('message','evidence','status','proposal','decision')),
  body text,
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dispute_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id uuid NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
  proposed_by_company uuid REFERENCES companies(id),
  proposed_by_staff uuid REFERENCES users(id),
  refund_cents bigint NOT NULL DEFAULT 0 CHECK (refund_cents >= 0),
  remedy text NOT NULL,
  client_agreed_at timestamptz,
  contractor_agreed_at timestamptz,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','agreed','rejected','superseded')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── GDPR ─────────────
CREATE TABLE data_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('export','delete')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','rejected')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE consent_records (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  anon_id text,
  categories text[] NOT NULL,
  policy_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE breach_register (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  detected_at timestamptz NOT NULL,
  description text NOT NULL,
  data_categories text,
  affected_count int,
  risk text NOT NULL CHECK (risk IN ('low','medium','high')),
  ap_notified_at timestamptz,        -- Autoriteit Persoonsgegevens (within 72h when required)
  subjects_notified_at timestamptz,
  measures text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── audit log (append-only, hash chained) ─────────────
CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor_user uuid,
  actor_company uuid,
  staff boolean NOT NULL DEFAULT false,
  action text NOT NULL,
  entity_type text,
  entity_id text,
  ip_hash text,
  data jsonb NOT NULL DEFAULT '{}',
  prev_hash text,
  hash text NOT NULL
);
CREATE INDEX audit_entity ON audit_log(entity_type, entity_id);
CREATE INDEX audit_actor ON audit_log(actor_user);

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER contract_versions_immutable BEFORE UPDATE OR DELETE ON contract_versions FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER contract_signatures_immutable BEFORE UPDATE OR DELETE ON contract_signatures FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER payment_events_immutable BEFORE UPDATE OR DELETE ON payment_events FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER acceptance_immutable BEFORE UPDATE OR DELETE ON acceptance_protocols FOR EACH ROW EXECUTE FUNCTION forbid_change();
