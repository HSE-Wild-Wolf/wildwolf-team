-- Wild Wolf AI evidence. Additive only, in the existing Warehouse/Team database.
-- No inventory tables, balances, triggers, or posting gates are changed.
CREATE TABLE ww_ai_sessions (
  token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES "User"(id),
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ww_ai_login_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_hash text NOT NULL, ip_hash text NOT NULL,
  succeeded boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ww_ai_login_subject ON ww_ai_login_attempts(subject_hash,created_at);
CREATE INDEX ww_ai_login_ip ON ww_ai_login_attempts(ip_hash,created_at);
CREATE TABLE ww_ai_evidence (
  id uuid PRIMARY KEY,
  entity_type text NOT NULL CHECK(entity_type IN ('work_order','general')),
  entity_id text NOT NULL, uploader_id text NOT NULL REFERENCES "User"(id),
  media_type text NOT NULL CHECK(media_type IN ('photo','audio','video','note')),
  mime_type text NOT NULL, original_name text NOT NULL,
  byte_length integer NOT NULL CHECK(byte_length BETWEEN 0 AND 12582912),
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  note text NOT NULL DEFAULT '',
  upload_status text NOT NULL CHECK(upload_status IN ('pending','uploaded')),
  processing_status text NOT NULL DEFAULT 'pending' CHECK(processing_status IN ('pending','processing','complete','failed')),
  transcript text, detected_language text, management_translation text,
  summary text, analysis jsonb, processing_error text, processing_started_at timestamptz,
  context_snapshot jsonb NOT NULL DEFAULT '{}', is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), uploaded_at timestamptz
);
CREATE INDEX ww_ai_evidence_entity ON ww_ai_evidence(entity_type,entity_id,created_at DESC);
CREATE INDEX ww_ai_evidence_report ON ww_ai_evidence(created_at) WHERE NOT is_test;
CREATE TABLE ww_ai_chunks (
  evidence_id uuid NOT NULL REFERENCES ww_ai_evidence(id),
  seq integer NOT NULL CHECK(seq BETWEEN 0 AND 23),
  data bytea NOT NULL CHECK(octet_length(data) BETWEEN 1 AND 524288),
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY(evidence_id,seq)
);
CREATE TABLE ww_ai_sortouts (
  id uuid PRIMARY KEY, work_order_id text NOT NULL,
  actor_id text NOT NULL REFERENCES "User"(id),
  supplier text NOT NULL DEFAULT '', supplier_lot text NOT NULL DEFAULT '',
  reason text NOT NULL DEFAULT '', location text NOT NULL DEFAULT '',
  gross numeric(16,6), tare numeric(16,6), net numeric(16,6),
  unit text CHECK(unit IN ('kg','g','lb','oz')),
  measurement_confirmed boolean NOT NULL DEFAULT false,
  disposition text NOT NULL DEFAULT 'review' CHECK(disposition IN ('review','safety_hold')),
  evidence_ids uuid[] NOT NULL DEFAULT '{}', note text NOT NULL DEFAULT '',
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((gross IS NULL AND tare IS NULL AND net IS NULL AND NOT measurement_confirmed)
    OR (gross IS NOT NULL AND tare IS NOT NULL AND net IS NOT NULL AND gross >= 0 AND tare >= 0 AND gross >= tare AND unit IS NOT NULL AND net = gross - tare))
);
CREATE INDEX ww_ai_sortouts_wo ON ww_ai_sortouts(work_order_id,created_at DESC);
CREATE TABLE ww_ai_outcomes (
  work_order_id text PRIMARY KEY,
  outcome text NOT NULL CHECK(outcome IN ('pending','none','recorded')),
  actor_id text NOT NULL REFERENCES "User"(id), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ww_ai_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id text NOT NULL REFERENCES "User"(id),
  action text NOT NULL, entity_id text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ww_ai_reports (
  report_date date PRIMARY KEY, report jsonb NOT NULL,
  generated_by text NOT NULL REFERENCES "User"(id), generated_at timestamptz NOT NULL DEFAULT now(),
  email_status text NOT NULL DEFAULT 'not_configured', email_receipt text
);
-- No grants to anonymous roles. All access is through authenticated server routes.
