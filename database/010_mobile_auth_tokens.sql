-- Mobile bearer-token sessions for the Capacitor application.
-- Access tokens are short-lived and refresh tokens rotate on every use.
CREATE TABLE mobile_access_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_mobile_access_tokens_session ON mobile_access_tokens(session_id);
CREATE INDEX idx_mobile_access_tokens_expiry ON mobile_access_tokens(expires_at);

CREATE TABLE mobile_refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_mobile_refresh_tokens_session ON mobile_refresh_tokens(session_id);
CREATE INDEX idx_mobile_refresh_tokens_expiry ON mobile_refresh_tokens(expires_at);
