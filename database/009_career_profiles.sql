-- Applicant-owned career profile data. Organization access remains separately consented.
CREATE TABLE career_profiles (
  user_id uuid PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  profile_data jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(profile_data) = 'object'),
  profile_version integer NOT NULL DEFAULT 1 CHECK (profile_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE career_profiles IS
  'Individual-owned career profile. Organization membership does not grant access; any future sharing must enforce an explicit active data-access grant.';
