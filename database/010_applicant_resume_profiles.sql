-- FutureChange Stage A: applicant-owned CV/resume profiles.
-- Structured profile data is private to its owner and is never shared with agencies by default.
CREATE TABLE applicant_resume_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  profile_name text NOT NULL DEFAULT 'My Resume' CHECK (length(profile_name) BETWEEN 1 AND 120),
  profile_data jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(profile_data) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (applicant_user_id)
);
CREATE INDEX idx_applicant_resume_profiles_updated
  ON applicant_resume_profiles(applicant_user_id, updated_at DESC);
COMMENT ON TABLE applicant_resume_profiles IS
  'Private applicant-owned structured CV/resume profile. No agency access without a future explicit data-sharing grant.';
