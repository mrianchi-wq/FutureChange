-- FutureChange Stage I: non-bypass runtime role and row-level tenant isolation.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'futurechange_runtime') THEN
    CREATE ROLE futurechange_runtime NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;
ALTER ROLE futurechange_runtime NOLOGIN NOBYPASSRLS;
GRANT futurechange_runtime TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO futurechange_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO futurechange_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO futurechange_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO futurechange_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO futurechange_runtime;

CREATE OR REPLACE FUNCTION app_current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_is_workspace_member(target_workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM workspace_memberships m
    WHERE m.workspace_id = target_workspace_id
      AND m.user_id = app_current_user_id()
      AND m.status = 'active'
  )
$$;

CREATE OR REPLACE FUNCTION app_is_organization_member(target_organization_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM workspace_memberships m
    JOIN workspaces w ON w.id = m.workspace_id
    WHERE w.organization_id = target_organization_id
      AND m.user_id = app_current_user_id()
      AND m.status = 'active'
  )
$$;

REVOKE ALL ON FUNCTION app_current_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_is_workspace_member(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_is_organization_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_current_user_id() TO futurechange_runtime;
GRANT EXECUTE ON FUNCTION app_is_workspace_member(uuid) TO futurechange_runtime;
GRANT EXECUTE ON FUNCTION app_is_organization_member(uuid) TO futurechange_runtime;

-- Applicant-owned career data.
ALTER TABLE applicant_resume_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE applicant_resume_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY applicant_resume_profiles_owner_all ON applicant_resume_profiles
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());
CREATE POLICY applicant_resume_profiles_authorized_org_read ON applicant_resume_profiles
  FOR SELECT TO futurechange_runtime
  USING (
    EXISTS (
      SELECT 1 FROM data_access_grants g
      WHERE g.individual_user_id = applicant_resume_profiles.applicant_user_id
        AND g.resource_type = 'resume_profile'
        AND g.resource_id = applicant_resume_profiles.id
        AND g.revoked_at IS NULL
        AND (g.expires_at IS NULL OR g.expires_at > now())
        AND app_is_organization_member(g.organization_id)
    )
  );

ALTER TABLE applicant_resume_profile_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE applicant_resume_profile_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY applicant_resume_versions_owner_all ON applicant_resume_profile_versions
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());

ALTER TABLE applicant_job_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE applicant_job_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY applicant_job_preferences_owner_all ON applicant_job_preferences
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());

ALTER TABLE applicant_automation_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE applicant_automation_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY applicant_automation_permissions_owner_all ON applicant_automation_permissions
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());

ALTER TABLE job_application_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_application_records FORCE ROW LEVEL SECURITY;
CREATE POLICY job_application_records_owner_all ON job_application_records
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());

ALTER TABLE job_application_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_application_events FORCE ROW LEVEL SECURITY;
CREATE POLICY job_application_events_owner_all ON job_application_events
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());

ALTER TABLE applicant_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE applicant_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY applicant_notifications_owner_all ON applicant_notifications
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());

ALTER TABLE applicant_notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE applicant_notification_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY applicant_notification_preferences_owner_all ON applicant_notification_preferences
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());

ALTER TABLE assistant_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY assistant_conversations_owner_all ON assistant_conversations
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());

ALTER TABLE assistant_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY assistant_messages_owner_all ON assistant_messages
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());

-- Portfolio owners retain full control; only explicitly published portfolios are public.
ALTER TABLE applicant_portfolios ENABLE ROW LEVEL SECURITY;
ALTER TABLE applicant_portfolios FORCE ROW LEVEL SECURITY;
CREATE POLICY applicant_portfolios_owner_all ON applicant_portfolios
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());
CREATE POLICY applicant_portfolios_public_read ON applicant_portfolios
  FOR SELECT TO futurechange_runtime
  USING (visibility = 'public' AND status = 'published');

ALTER TABLE applicant_portfolio_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE applicant_portfolio_items FORCE ROW LEVEL SECURITY;
CREATE POLICY applicant_portfolio_items_owner_all ON applicant_portfolio_items
  FOR ALL TO futurechange_runtime
  USING (applicant_user_id = app_current_user_id())
  WITH CHECK (applicant_user_id = app_current_user_id());
CREATE POLICY applicant_portfolio_items_public_read ON applicant_portfolio_items
  FOR SELECT TO futurechange_runtime
  USING (
    EXISTS (
      SELECT 1 FROM applicant_portfolios p
      WHERE p.id = applicant_portfolio_items.portfolio_id
        AND p.applicant_user_id = applicant_portfolio_items.applicant_user_id
        AND p.visibility = 'public'
        AND p.status = 'published'
    )
  );

-- Organization-owned recruitment data is isolated by active workspace membership.
ALTER TABLE organization_job_requisitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_job_requisitions FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_job_requisitions_workspace_all ON organization_job_requisitions
  FOR ALL TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id))
  WITH CHECK (app_is_workspace_member(workspace_id));

ALTER TABLE agency_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE agency_candidates FORCE ROW LEVEL SECURITY;
CREATE POLICY agency_candidates_workspace_all ON agency_candidates
  FOR ALL TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id))
  WITH CHECK (app_is_workspace_member(workspace_id));

ALTER TABLE agency_candidate_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE agency_candidate_applications FORCE ROW LEVEL SECURITY;
CREATE POLICY agency_candidate_applications_workspace_all ON agency_candidate_applications
  FOR ALL TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id))
  WITH CHECK (app_is_workspace_member(workspace_id));

ALTER TABLE agency_application_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE agency_application_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY agency_application_notes_workspace_all ON agency_application_notes
  FOR ALL TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id))
  WITH CHECK (app_is_workspace_member(workspace_id));

ALTER TABLE agency_candidate_applicant_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE agency_candidate_applicant_links FORCE ROW LEVEL SECURITY;
CREATE POLICY agency_candidate_applicant_links_workspace_all ON agency_candidate_applicant_links
  FOR ALL TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id))
  WITH CHECK (app_is_workspace_member(workspace_id));

-- Individual applicants control their grants; authorized organization members can read them.
ALTER TABLE data_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_access_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY data_access_grants_individual_all ON data_access_grants
  FOR ALL TO futurechange_runtime
  USING (individual_user_id = app_current_user_id())
  WITH CHECK (individual_user_id = app_current_user_id());
CREATE POLICY data_access_grants_organization_read ON data_access_grants
  FOR SELECT TO futurechange_runtime
  USING (app_is_organization_member(organization_id));

COMMENT ON ROLE futurechange_runtime IS
  'Non-login, non-BYPASSRLS application role. API connections must SET ROLE to this role after migrations.';
