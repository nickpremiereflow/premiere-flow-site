BEGIN;
INSERT INTO pf_plan(plan_id,name,stripe_price_id,currency,amount_cents,included_credits,recurring) VALUES
('single_v2','Single Listing','price_1UczWZLrMwiluTIf6mFEEUe6','usd',3900,1,false),
('partner_v2','Partner Pack','price_1UczXaLrMwiluTIfkJoXGeZc','usd',29900,10,false),
('unlimited_v2','Unlimited','price_1UczXbLrMwiluTIfPRheQLsK','usd',49900,NULL,true)
ON CONFLICT(plan_id) DO NOTHING;
UPDATE pf_plan SET active=false WHERE plan_id IN ('upgrade','branded','partner','unlimited');
-- Preserve historical reporting while admitting only the verified new catalog.
ALTER TABLE pf_stripe_report_document DROP CONSTRAINT IF EXISTS pf_stripe_report_document_price_id_check;
ALTER TABLE pf_stripe_report_document ADD CONSTRAINT pf_stripe_report_document_price_id_check CHECK(price_id IN (
  'price_1TJRzDLrMwiluTIf37Zcxhk9','price_1TJRzDLrMwiluTIf2rqETvsJ',
  'price_1TJRzCLrMwiluTIfO7XfmkwK','price_1TJRzCLrMwiluTIfa5GgILej',
  'price_1UczWZLrMwiluTIf6mFEEUe6','price_1UczXaLrMwiluTIfkJoXGeZc','price_1UczXbLrMwiluTIfPRheQLsK'));
INSERT INTO pf_schema_migration(version) VALUES('018-commercial-pricing') ON CONFLICT DO NOTHING;
COMMIT;
