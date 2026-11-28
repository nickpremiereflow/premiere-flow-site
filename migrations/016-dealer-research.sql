BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS pf_research_source (
  id text PRIMARY KEY, kind text NOT NULL, policy_url text NOT NULL,
  permission_basis text NOT NULL, reviewed_at timestamptz NOT NULL,
  allowed_origins text[] NOT NULL DEFAULT '{}', enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS pf_research_business (
  id uuid PRIMARY KEY, name text NOT NULL, name_key text NOT NULL,
  parent_id uuid REFERENCES pf_research_business(id), domain text, phone text,
  state text NOT NULL DEFAULT 'discovered' CHECK(state IN
    ('discovered','qualified','needs_contact_research','email_verified','alternative_contact_available','unresolved','disqualified','suppressed')),
  fit text NOT NULL DEFAULT 'unknown' CHECK(fit IN ('unknown','high','medium','low')),
  observed_need text NOT NULL DEFAULT 'unknown', confidence text NOT NULL DEFAULT 'unknown',
  disqualified_reason text, discovered_source text NOT NULL REFERENCES pf_research_source(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(state<>'disqualified' OR length(trim(disqualified_reason))>0)
);
CREATE INDEX IF NOT EXISTS pf_research_match ON pf_research_business(name_key,domain,phone);
CREATE TABLE IF NOT EXISTS pf_research_location (
  id uuid PRIMARY KEY, business_id uuid NOT NULL REFERENCES pf_research_business(id),
  address text, address_key text, city text, region text, country text,
  UNIQUE(business_id,address_key)
);
CREATE TABLE IF NOT EXISTS pf_research_observation (
  fingerprint text PRIMARY KEY, business_id uuid NOT NULL REFERENCES pf_research_business(id),
  source_id text NOT NULL REFERENCES pf_research_source(id), source_record text NOT NULL,
  url text NOT NULL, observed_at timestamptz NOT NULL, imported_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL, evidence jsonb NOT NULL, confidence text NOT NULL,
  cost_micros bigint NOT NULL DEFAULT 0 CHECK(cost_micros>=0)
);
CREATE INDEX IF NOT EXISTS pf_research_source_identity ON pf_research_observation(source_id,source_record);
CREATE TABLE IF NOT EXISTS pf_research_contact (
  business_id uuid NOT NULL REFERENCES pf_research_business(id), kind text NOT NULL CHECK(kind IN ('email','phone','form','profile')),
  value text NOT NULL, provenance text NOT NULL REFERENCES pf_research_observation(fingerprint),
  ownership_supported boolean NOT NULL DEFAULT false,
  verification text NOT NULL DEFAULT 'unknown' CHECK(verification IN ('unknown','valid','invalid','catchall','unverifiable')),
  verified_at timestamptz, verification_source text, verification_evidence text REFERENCES pf_research_observation(fingerprint),
  PRIMARY KEY(business_id,kind,value),
  CHECK(verification='unknown' OR (verified_at IS NOT NULL AND verification_source IS NOT NULL AND verification_evidence IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS pf_research_job (
  id uuid PRIMARY KEY, dedupe_key text UNIQUE NOT NULL,
  lane text NOT NULL CHECK(lane IN ('coverage','contact','qualification')),
  business_id uuid REFERENCES pf_research_business(id), payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','blocked','failed')),
  attempt integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL DEFAULT 3 CHECK(max_attempts BETWEEN 1 AND 5),
  available_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, lease_token uuid,
  started_at timestamptz, finished_at timestamptz, elapsed_ms bigint NOT NULL DEFAULT 0,
  result jsonb, error text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pf_research_ready ON pf_research_job(status,available_at,lane);
CREATE UNIQUE INDEX IF NOT EXISTS pf_research_one_business_worker ON pf_research_job(business_id) WHERE status='running';
CREATE TABLE IF NOT EXISTS pf_research_operation (
  fingerprint text PRIMARY KEY, provider text NOT NULL, business_id uuid REFERENCES pf_research_business(id),
  status text NOT NULL CHECK(status IN ('reserved','dispatched','completed','uncertain','cancelled')),
  reserved_micros bigint NOT NULL CHECK(reserved_micros>=0), actual_micros bigint CHECK(actual_micros>=0),
  reserved_at timestamptz NOT NULL DEFAULT now(), provider_id text, result jsonb,
  CHECK(actual_micros IS NULL OR actual_micros<=reserved_micros)
);
CREATE TABLE IF NOT EXISTS pf_research_domain (
  domain text PRIMARY KEY, next_request_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS pf_research_cache (
  url text PRIMARY KEY, source_id text NOT NULL REFERENCES pf_research_source(id),
  body text NOT NULL, content_type text NOT NULL, fetched_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
INSERT INTO pf_schema_migration(version) VALUES('016-dealer-research') ON CONFLICT DO NOTHING;
COMMIT;
