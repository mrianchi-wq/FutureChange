-- FutureChange Master Owner verified identity and recovery foundation.
-- Additive only: preserve existing Owner rows, password/PIN hashes, sessions and recovery codes.
ALTER TABLE app_users
  ADD COLUMN email_verified_at timestamptz,
  ADD COLUMN phone_number text,
  ADD COLUMN phone_verified_at timestamptz;

ALTER TABLE app_users
  ADD CONSTRAINT app_users_phone_e164_check
  CHECK (phone_number IS NULL OR phone_number ~ '^\\+[1-9][0-9]{7,14}$');

CREATE TABLE owner_identity_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES app_users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email','sms')),
  purpose text NOT NULL CHECK (purpose IN ('bootstrap_email','email_change','phone_change','recover_email','recover_phone')),
  target_value text NOT NULL,
  code_hash text NOT NULL CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  recovery_code_id uuid,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at)
);

CREATE INDEX idx_owner_identity_challenges_active
  ON owner_identity_challenges(user_id, purpose, expires_at DESC)
  WHERE consumed_at IS NULL;

CREATE TABLE owner_identity_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);

CREATE INDEX idx_owner_identity_recovery_codes_unused
  ON owner_identity_recovery_codes(user_id, created_at DESC)
  WHERE used_at IS NULL;

-- Security audit history is append-only at the database layer.
CREATE OR REPLACE FUNCTION prevent_audit_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$;

CREATE TRIGGER audit_events_no_update
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_event_mutation();

CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_event_mutation();

COMMENT ON TABLE owner_identity_challenges IS
  'Short-lived one-time email/SMS verification challenges. Only SHA-256 OTP digests are stored.';
COMMENT ON TABLE owner_identity_recovery_codes IS
  'One-time offline recovery codes for verified Owner contact replacement. Only SHA-256 digests are stored.';
