-- FutureChange Stage I.2: keep migrations maintainable while the API remains under a non-owner role.
-- RLS remains enabled. The API's futurechange_runtime role is NOLOGIN, NOBYPASSRLS and does not own these tables.
-- FORCE is unnecessary for that role and would interfere with legitimate table-owner migrations.
ALTER TABLE applicant_resume_profiles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE applicant_resume_profile_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE applicant_job_preferences NO FORCE ROW LEVEL SECURITY;
ALTER TABLE applicant_automation_permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE job_application_records NO FORCE ROW LEVEL SECURITY;
ALTER TABLE job_application_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE applicant_notifications NO FORCE ROW LEVEL SECURITY;
ALTER TABLE applicant_notification_preferences NO FORCE ROW LEVEL SECURITY;
ALTER TABLE assistant_conversations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE assistant_messages NO FORCE ROW LEVEL SECURITY;
ALTER TABLE applicant_portfolios NO FORCE ROW LEVEL SECURITY;
ALTER TABLE applicant_portfolio_items NO FORCE ROW LEVEL SECURITY;
ALTER TABLE organization_job_requisitions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agency_candidates NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agency_candidate_applications NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agency_application_notes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agency_candidate_applicant_links NO FORCE ROW LEVEL SECURITY;
ALTER TABLE data_access_grants NO FORCE ROW LEVEL SECURITY;
