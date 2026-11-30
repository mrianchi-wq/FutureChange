-- FutureChange Stage E: durable in-app applicant notifications and preferences.
CREATE TABLE applicant_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('application','automation','account','referral','system')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX idx_applicant_notifications_inbox ON applicant_notifications(applicant_user_id, created_at DESC);
CREATE INDEX idx_applicant_notifications_unread ON applicant_notifications(applicant_user_id, created_at DESC) WHERE read_at IS NULL;
CREATE TABLE applicant_notification_preferences (
  applicant_user_id uuid PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  in_app_enabled boolean NOT NULL DEFAULT true,
  application_updates boolean NOT NULL DEFAULT true,
  automation_updates boolean NOT NULL DEFAULT true,
  account_updates boolean NOT NULL DEFAULT true,
  referral_updates boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE applicant_notifications IS 'Durable in-app applicant notification inbox. External email and push delivery require separately configured providers.';
