-- FutureChange: applicant-owned job search preferences, separate from consent to submit applications.
CREATE TABLE applicant_job_preferences (
  applicant_user_id uuid PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  scope jsonb NOT NULL CHECK (jsonb_typeof(scope) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE applicant_job_preferences IS
  'Applicant-owned job discovery filters. Saving preferences does not grant permission to submit applications.';
