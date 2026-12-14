-- Derived AI information never changes original media or inventory.
CREATE TABLE ww_ai_frames (
  evidence_id uuid NOT NULL REFERENCES ww_ai_evidence(id),
  seq integer NOT NULL CHECK(seq BETWEEN 0 AND 2),
  data bytea NOT NULL CHECK(octet_length(data) BETWEEN 1 AND 460800),
  sha256 text NOT NULL, PRIMARY KEY(evidence_id,seq)
);
CREATE TABLE ww_ai_model_usage (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id text NOT NULL REFERENCES "User"(id), operation text NOT NULL,
  entity_id text NOT NULL, status text NOT NULL DEFAULT 'started',
  usage jsonb, created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz
);
CREATE INDEX ww_ai_model_usage_day ON ww_ai_model_usage(created_at,actor_id);
CREATE TABLE ww_ai_chat_requests (
  id uuid PRIMARY KEY, actor_id text NOT NULL REFERENCES "User"(id),
  entity_type text NOT NULL, entity_id text NOT NULL, message text NOT NULL,
  reply text, state text NOT NULL DEFAULT 'pending', is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ww_ai_chat_context ON ww_ai_chat_requests(actor_id,entity_type,entity_id,created_at DESC);
