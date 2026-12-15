-- Foundation only: no employee/chat/Live issuance route is enabled here.
CREATE TABLE ww_ai_shipping_copy_authorizations (
  request_id uuid PRIMARY KEY,
  actor_id text NOT NULL REFERENCES "User"(id),
  session_hash text NOT NULL,
  binding jsonb NOT NULL,
  binding_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  dispatch_expires_at timestamptz NOT NULL,
  CHECK (dispatch_expires_at > created_at),
  CHECK (binding_hash ~ '^[a-f0-9]{64}$'),
  CHECK (session_hash ~ '^[a-f0-9]{64}$'),
  CHECK (jsonb_typeof(binding)='object' AND binding->>'isTest'='false')
);
CREATE INDEX ww_ai_shipping_copy_actor ON ww_ai_shipping_copy_authorizations(actor_id,created_at DESC);
-- Session hash intentionally has no FK: logout can revoke/delete a session while
-- the immutable authorization and its audit remain available as evidence.
