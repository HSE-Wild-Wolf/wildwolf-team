CREATE TABLE ww_ai_live_sessions (
  id uuid PRIMARY KEY, actor_id text NOT NULL REFERENCES "User"(id),
  entity_type text NOT NULL CHECK(entity_type IN ('general','work_order')), entity_id text NOT NULL,
  evidence_id uuid NOT NULL UNIQUE, is_test boolean NOT NULL DEFAULT false, language text NOT NULL,
  offer_hash text NOT NULL, provider_session_id text UNIQUE, answer_sdp text,
  state text NOT NULL DEFAULT 'starting', context_snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  heartbeat_at timestamptz, close_requested_at timestamptz, closed_at timestamptz,
  finalization text NOT NULL DEFAULT 'unconfirmed', usage jsonb, failure_code text,
  model_usage_id bigint REFERENCES ww_ai_model_usage(id)
);
CREATE INDEX ww_ai_live_actor ON ww_ai_live_sessions(actor_id,created_at DESC);
CREATE TABLE ww_ai_live_events (
  ordinal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES ww_ai_live_sessions(id), event_id text NOT NULL,
  provenance text NOT NULL CHECK(provenance IN ('provider_sideband','browser_relay')),
  event_type text NOT NULL, event_hash text NOT NULL, payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(), UNIQUE(session_id,provenance,event_id)
);
CREATE TABLE ww_ai_live_delegations (
  session_id uuid NOT NULL REFERENCES ww_ai_live_sessions(id), delegation_id text NOT NULL,
  request_id uuid NOT NULL UNIQUE, cutoff_ms integer NOT NULL,
  source_text text NOT NULL, state text NOT NULL DEFAULT 'pending', reply text,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(session_id,delegation_id)
);

