-- FutureChange Stage I.1: enforce workspace role limits inside RLS policies.
CREATE OR REPLACE FUNCTION app_has_workspace_role(target_workspace_id uuid, allowed_roles text[])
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
      AND m.role = ANY(allowed_roles)
  )
$$;
REVOKE ALL ON FUNCTION app_has_workspace_role(uuid,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_has_workspace_role(uuid,text[]) TO futurechange_runtime;

DROP POLICY organization_job_requisitions_workspace_all ON organization_job_requisitions;
CREATE POLICY organization_job_requisitions_workspace_read ON organization_job_requisitions
  FOR SELECT TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id));
CREATE POLICY organization_job_requisitions_workspace_manage ON organization_job_requisitions
  FOR ALL TO futurechange_runtime
  USING (app_has_workspace_role(workspace_id, ARRAY['owner','admin']))
  WITH CHECK (app_has_workspace_role(workspace_id, ARRAY['owner','admin']));

DROP POLICY agency_candidates_workspace_all ON agency_candidates;
CREATE POLICY agency_candidates_workspace_read ON agency_candidates
  FOR SELECT TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id));
CREATE POLICY agency_candidates_workspace_write ON agency_candidates
  FOR ALL TO futurechange_runtime
  USING (app_has_workspace_role(workspace_id, ARRAY['owner','admin','member']))
  WITH CHECK (app_has_workspace_role(workspace_id, ARRAY['owner','admin','member']));

DROP POLICY agency_candidate_applications_workspace_all ON agency_candidate_applications;
CREATE POLICY agency_candidate_applications_workspace_read ON agency_candidate_applications
  FOR SELECT TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id));
CREATE POLICY agency_candidate_applications_workspace_write ON agency_candidate_applications
  FOR ALL TO futurechange_runtime
  USING (app_has_workspace_role(workspace_id, ARRAY['owner','admin','member']))
  WITH CHECK (app_has_workspace_role(workspace_id, ARRAY['owner','admin','member']));

DROP POLICY agency_application_notes_workspace_all ON agency_application_notes;
CREATE POLICY agency_application_notes_workspace_read ON agency_application_notes
  FOR SELECT TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id));
CREATE POLICY agency_application_notes_workspace_write ON agency_application_notes
  FOR ALL TO futurechange_runtime
  USING (app_has_workspace_role(workspace_id, ARRAY['owner','admin','member']))
  WITH CHECK (app_has_workspace_role(workspace_id, ARRAY['owner','admin','member']));

DROP POLICY agency_candidate_applicant_links_workspace_all ON agency_candidate_applicant_links;
CREATE POLICY agency_candidate_applicant_links_workspace_read ON agency_candidate_applicant_links
  FOR SELECT TO futurechange_runtime
  USING (app_is_workspace_member(workspace_id));
CREATE POLICY agency_candidate_applicant_links_workspace_write ON agency_candidate_applicant_links
  FOR ALL TO futurechange_runtime
  USING (app_has_workspace_role(workspace_id, ARRAY['owner','admin','member']))
  WITH CHECK (app_has_workspace_role(workspace_id, ARRAY['owner','admin','member']));
