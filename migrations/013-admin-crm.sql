BEGIN;
CREATE TABLE IF NOT EXISTS pf_admin_identity (
  email text PRIMARY KEY, google_sub text UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS pf_admin_login (
  state_hash text PRIMARY KEY, verifier text NOT NULL, nonce text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS pf_admin_session (
  token_hash text PRIMARY KEY, email text NOT NULL REFERENCES pf_admin_identity(email), expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS pf_crm_contact (
  email text PRIMARY KEY CHECK (email=lower(email)), company text, contact_name text,
  phone text, location text, source text, tier text CHECK (tier IN ('A','B','C')),
  priority integer, cohort text, hold_reason text, provider_status text, interest text,
  notes text, next_follow_up timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pf_crm_message (
  identity text NOT NULL, contact_email text NOT NULL REFERENCES pf_crm_contact(email), mailbox text NOT NULL,
  provider text NOT NULL, provider_id text NOT NULL, thread_id text, direction text NOT NULL CHECK(direction IN ('sent','received')),
  sent_at timestamptz NOT NULL, subject text NOT NULL, body text NOT NULL, automatic boolean NOT NULL DEFAULT false,
  PRIMARY KEY(identity,contact_email,mailbox), UNIQUE(provider,provider_id,contact_email,mailbox)
);
CREATE INDEX IF NOT EXISTS pf_crm_contact_history ON pf_crm_message(contact_email,sent_at DESC);
CREATE TABLE IF NOT EXISTS pf_crm_suppression (
  value text PRIMARY KEY, reason text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
  pushed boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS pf_crm_sync (
  source text PRIMARY KEY, cursor text, checked_at timestamptz, completed_at timestamptz,
  rows_read integer NOT NULL DEFAULT 0, error text
);
CREATE TABLE IF NOT EXISTS pf_crm_payment (
  session_id text PRIMARY KEY REFERENCES pf_purchase(session_id), currency text NOT NULL,
  amount_cents bigint NOT NULL CHECK(amount_cents>=0), verified_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pf_crm_message ADD COLUMN IF NOT EXISTS campaign_id text;
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS campaign_id text;
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS assigned_at timestamptz;
CREATE TABLE IF NOT EXISTS pf_crm_campaign_result (
  campaign_id text NOT NULL, email text NOT NULL REFERENCES pf_crm_contact(email),
  provider_updated_at timestamptz NOT NULL, interest_at timestamptz, positive boolean NOT NULL,
  bounced boolean NOT NULL, PRIMARY KEY (campaign_id,email)
);
CREATE TABLE IF NOT EXISTS pf_crm_mailbox (
  mailbox text PRIMARY KEY, aliases text[] NOT NULL, verified_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS pf_crm_mail_consent (
  state_hash text PRIMARY KEY, session_hash text NOT NULL REFERENCES pf_admin_session(token_hash) ON DELETE CASCADE,
  mailbox text NOT NULL, verifier text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS pf_crm_mail_grant (
  mailbox text PRIMARY KEY, protected_token text NOT NULL, connected_at timestamptz NOT NULL
);
INSERT INTO pf_schema_migration(version) VALUES('013-admin-crm') ON CONFLICT DO NOTHING;
COMMIT;
