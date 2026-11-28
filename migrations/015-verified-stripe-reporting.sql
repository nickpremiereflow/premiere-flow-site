BEGIN;
SET LOCAL lock_timeout='5s';
-- Separate reporting sources from customer entitlements. Unverified historical rows are never promoted.
CREATE TABLE IF NOT EXISTS pf_stripe_report_document (
  id text PRIMARY KEY, merchant text NOT NULL CHECK (merchant='acct_1TJRkHLrMwiluTIf'),
  kind text NOT NULL CHECK (kind IN ('checkout','subscription','invoice')),
  price_id text NOT NULL CHECK(price_id IN ('price_1TJRzDLrMwiluTIf37Zcxhk9','price_1TJRzDLrMwiluTIf2rqETvsJ','price_1TJRzCLrMwiluTIfO7XfmkwK','price_1TJRzCLrMwiluTIfa5GgILej')),
  stripe_customer_id text,subscription_id text,payment_intent_id text,status text NOT NULL,
  gross bigint NOT NULL CHECK(gross>=0),sales bigint,remaining bigint NOT NULL CHECK(remaining>=0),
  occurred_at timestamptz NOT NULL, paid_through timestamptz,
  verified boolean NOT NULL, checked_at timestamptz NOT NULL DEFAULT now(), settlement_at timestamptz
);
CREATE INDEX IF NOT EXISTS pf_report_customer ON pf_stripe_report_document(stripe_customer_id);
CREATE INDEX IF NOT EXISTS pf_report_subscription ON pf_stripe_report_document(subscription_id);
CREATE TABLE IF NOT EXISTS pf_stripe_report_posting (
  balance_tx text PRIMARY KEY, document_id text NOT NULL REFERENCES pf_stripe_report_document(id),
  source_id text NOT NULL UNIQUE,kind text NOT NULL CHECK(kind IN ('charge','refund')),
  amount bigint NOT NULL,fee bigint NOT NULL,occurred_at timestamptz NOT NULL,
  CHECK ((kind='charge' AND amount>0) OR (kind='refund' AND amount<0))
);
CREATE OR REPLACE VIEW pf_report_purchases AS SELECT d.id session_id,c.account_id,d.price_id,
  d.gross amount_cents,d.sales sales_ex_tax_cents,'usd'::text currency,d.stripe_customer_id,d.subscription_id,d.occurred_at paid_at,
  d.checked_at details_checked_at,(d.gross>0 AND coalesce((SELECT -sum(x.amount) FROM pf_stripe_report_posting x WHERE x.document_id=d.id AND x.kind='refund'),0)>=d.gross) refunded
  FROM pf_stripe_report_document d LEFT JOIN pf_customer c ON c.stripe_customer_id=d.stripe_customer_id
  WHERE d.kind='checkout' AND d.verified AND d.status='paid';
CREATE OR REPLACE VIEW pf_report_subscriptions AS SELECT d.id subscription_id,c.account_id,d.price_id,d.status,s.paid_through
  FROM pf_stripe_report_document d LEFT JOIN pf_customer c ON c.stripe_customer_id=d.stripe_customer_id
  LEFT JOIN pf_subscription s ON s.subscription_id=d.id AND s.account_id=c.account_id AND s.price_id=d.price_id
  WHERE d.kind='subscription' AND d.verified;
CREATE OR REPLACE VIEW pf_report_invoices AS SELECT d.id invoice_id,c.account_id,d.stripe_customer_id,d.subscription_id,
  d.status,'usd'::text currency,d.sales total_excluding_tax,d.gross amount_paid,d.remaining,d.occurred_at paid_at
  FROM pf_stripe_report_document d LEFT JOIN pf_customer c ON c.stripe_customer_id=d.stripe_customer_id
  WHERE d.kind='invoice' AND d.verified;
INSERT INTO pf_schema_migration(version) VALUES ('015-verified-stripe-reporting') ON CONFLICT DO NOTHING;
COMMIT;
