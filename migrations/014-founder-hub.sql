BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS pf_founder_expense (
  entry_id uuid PRIMARY KEY, provider text NOT NULL, category text NOT NULL CHECK(category IN ('Production','Software','Payment fees','Other')),
  basis text NOT NULL CHECK(basis IN ('Paid','Estimate')), service_date date NOT NULL,
  amount_cents bigint NOT NULL CHECK(amount_cents>=0), reference text NOT NULL,
  job_id uuid REFERENCES pf_job(job_id), version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pf_founder_cost_date ON pf_founder_expense(service_date);
CREATE TABLE IF NOT EXISTS pf_founder_feedback (
  entry_id uuid PRIMARY KEY, job_id uuid NOT NULL REFERENCES pf_job(job_id), kind text NOT NULL,
  stage text NOT NULL CHECK(stage IN ('Draft','Request sent','Response received','Approved','Permission granted','Published')),
  feedback text NOT NULL DEFAULT '', permission_record text NOT NULL DEFAULT '', event_date date NOT NULL,
  version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(stage NOT IN ('Permission granted','Published') OR (length(trim(permission_record))>0 AND length(trim(feedback))>0))
);
CREATE INDEX IF NOT EXISTS pf_founder_feedback_job ON pf_founder_feedback(job_id);
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS inventory_vehicle text;
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS verification_status text;
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS draft_subject text;
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS draft_body text;
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS listing_url text;
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS preview_url text;
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS demo_requested boolean NOT NULL DEFAULT false;
ALTER TABLE pf_crm_contact ADD COLUMN IF NOT EXISTS note_version integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS pf_founder_invoice (
  invoice_id text PRIMARY KEY, subscription_id text NOT NULL REFERENCES pf_subscription(subscription_id),
  account_id text NOT NULL REFERENCES pf_customer(account_id), status text NOT NULL, currency text NOT NULL,
  amount_paid bigint NOT NULL, remaining bigint NOT NULL, total_excluding_tax bigint,
  issued_at timestamptz NOT NULL, paid_at timestamptz, verified_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pf_crm_payment ADD COLUMN IF NOT EXISTS sales_ex_tax_cents bigint;
ALTER TABLE pf_crm_payment ADD COLUMN IF NOT EXISTS invoice_id text;
ALTER TABLE pf_crm_payment ADD COLUMN IF NOT EXISTS details_checked_at timestamptz;
INSERT INTO pf_schema_migration(version) VALUES ('014-founder-hub') ON CONFLICT DO NOTHING;
COMMIT;
