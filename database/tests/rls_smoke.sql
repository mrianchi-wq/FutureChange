-- Runtime RLS smoke test. Runs inside a transaction and leaves no test records.
BEGIN;

INSERT INTO app_users (id,email,display_name) VALUES
  ('10000000-0000-4000-8000-000000000001','rls-applicant-a@futurechange.test','RLS Applicant A'),
  ('10000000-0000-4000-8000-000000000002','rls-agency-user@futurechange.test','RLS Agency User'),
  ('10000000-0000-4000-8000-000000000003','rls-unrelated-user@futurechange.test','RLS Unrelated User'),
  ('10000000-0000-4000-8000-000000000004','rls-viewer@futurechange.test','RLS Viewer')
ON CONFLICT (id) DO NOTHING;

INSERT INTO organizations (id,name,organization_type,created_by_user_id)
VALUES ('20000000-0000-4000-8000-000000000001','RLS Smoke Agency','agency','10000000-0000-4000-8000-000000000002')
ON CONFLICT (id) DO NOTHING;

INSERT INTO workspaces (id,workspace_type,name,owner_user_id,organization_id)
VALUES ('30000000-0000-4000-8000-000000000001','agency','RLS Smoke Workspace',NULL,'20000000-0000-4000-8000-000000000001')
ON CONFLICT (id) DO NOTHING;

INSERT INTO workspace_memberships (workspace_id,user_id,role,status)
VALUES
  ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','owner','active'),
  ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000004','viewer','active')
ON CONFLICT (workspace_id,user_id) DO UPDATE SET role=EXCLUDED.role,status=EXCLUDED.status;

INSERT INTO applicant_resume_profiles (id,applicant_user_id,profile_name,profile_data)
VALUES ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','RLS Test Resume','{"fullName":"RLS Applicant A","skills":["testing"]}'::jsonb)
ON CONFLICT (applicant_user_id) DO UPDATE SET profile_data=EXCLUDED.profile_data;

INSERT INTO data_access_grants (id,individual_user_id,organization_id,resource_type,resource_id,purpose)
VALUES ('80000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','resume_profile','40000000-0000-4000-8000-000000000001','RLS smoke test')
ON CONFLICT (id) DO UPDATE SET revoked_at=NULL,expires_at=NULL;

INSERT INTO referral_codes (applicant_user_id,referral_code,status)
VALUES ('10000000-0000-4000-8000-000000000002','RLSREFERRAL1','active')
ON CONFLICT (applicant_user_id) DO UPDATE SET referral_code=EXCLUDED.referral_code,status='active';
INSERT INTO referral_attributions (referred_user_id,referrer_user_id,referral_code)
VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','RLSREFERRAL1')
ON CONFLICT (referred_user_id) DO UPDATE SET referrer_user_id=EXCLUDED.referrer_user_id,referral_code=EXCLUDED.referral_code;

INSERT INTO applicant_portfolios (id,applicant_user_id,title,slug,introduction,visibility,status,published_at)
VALUES
  ('50000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Private RLS Portfolio','rls-private-a','Private portfolio','private','draft',NULL),
  ('50000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','Public RLS Portfolio','rls-public-b','Published portfolio','public','published',now())
ON CONFLICT (applicant_user_id) DO UPDATE SET visibility=EXCLUDED.visibility,status=EXCLUDED.status,published_at=EXCLUDED.published_at;

INSERT INTO applicant_portfolio_items (id,portfolio_id,applicant_user_id,title,item_type,description,display_order)
VALUES
  ('60000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Private item','project','Should remain private',0),
  ('60000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','Public item','project','Published item',0)
ON CONFLICT (id) DO NOTHING;

INSERT INTO agency_candidates (id,workspace_id,organization_id,created_by_user_id,full_name,source)
VALUES ('70000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','RLS Candidate','rls_smoke')
ON CONFLICT (id) DO NOTHING;

SET LOCAL ROLE futurechange_runtime;

SELECT set_config('app.current_user_id','10000000-0000-4000-8000-000000000001',true);
DO $$
BEGIN
  IF (SELECT count(*) FROM applicant_resume_profiles) <> 1 THEN
    RAISE EXCEPTION 'Applicant A can see another applicant resume or cannot see their own.';
  END IF;
  IF (SELECT count(*) FROM applicant_portfolios) <> 2 THEN
    RAISE EXCEPTION 'Applicant A should see their own private portfolio and the public portfolio only.';
  END IF;
  IF (SELECT count(*) FROM applicant_portfolio_items) <> 2 THEN
    RAISE EXCEPTION 'Applicant A should see their own private item and the published item only.';
  END IF;
  IF (SELECT count(*) FROM agency_candidates) <> 0 THEN
    RAISE EXCEPTION 'Non-member applicant can see agency candidate records.';
  END IF;
  INSERT INTO applicant_notifications (applicant_user_id,category,title,message,payload)
  VALUES ('10000000-0000-4000-8000-000000000002','referral','New referral','An applicant used your referral code.','{}'::jsonb);
  IF (SELECT count(*) FROM applicant_notifications) <> 0 THEN
    RAISE EXCEPTION 'Applicant A can see another applicant notification.';
  END IF;
END
$$;

SELECT set_config('app.current_user_id','10000000-0000-4000-8000-000000000002',true);
DO $$
BEGIN
  IF (SELECT count(*) FROM applicant_resume_profiles) <> 1 THEN
    RAISE EXCEPTION 'Authorized agency member cannot read the explicitly shared applicant resume.';
  END IF;
  IF (SELECT count(*) FROM agency_candidates) <> 1 THEN
    RAISE EXCEPTION 'Active agency workspace member cannot read the workspace candidate.';
  END IF;
  IF (SELECT count(*) FROM applicant_portfolios) <> 1 THEN
    RAISE EXCEPTION 'Agency member should only see the public portfolio.';
  END IF;
  IF (SELECT count(*) FROM applicant_notifications WHERE category='referral') <> 1 THEN
    RAISE EXCEPTION 'Referrer cannot see a referral notification created by the verified referred user.';
  END IF;
END
$$;

SELECT set_config('app.current_user_id','10000000-0000-4000-8000-000000000003',true);
DO $$
BEGIN
  IF (SELECT count(*) FROM applicant_resume_profiles) <> 0 THEN
    RAISE EXCEPTION 'Unrelated user can see another applicant resume.';
  END IF;
  IF (SELECT count(*) FROM agency_candidates) <> 0 THEN
    RAISE EXCEPTION 'Unrelated user can see agency candidate records.';
  END IF;
  IF (SELECT count(*) FROM applicant_portfolios) <> 1 THEN
    RAISE EXCEPTION 'Unrelated user should only see the published public portfolio.';
  END IF;
  BEGIN
    INSERT INTO applicant_notifications (applicant_user_id,category,title,message,payload)
    VALUES ('10000000-0000-4000-8000-000000000002','referral','Fake referral','Unrelated user must not notify this account.','{}'::jsonb);
    RAISE EXCEPTION 'Unrelated user was able to create a referral notification for another applicant.';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$$;

SELECT set_config('app.current_user_id','10000000-0000-4000-8000-000000000004',true);
DO $rls$
BEGIN
  IF (SELECT count(*) FROM agency_candidates) <> 1 THEN
    RAISE EXCEPTION 'Workspace viewer should be able to read candidate records.';
  END IF;
  BEGIN
    INSERT INTO agency_candidates(workspace_id,organization_id,created_by_user_id,full_name,source)
    VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000004','Viewer Must Not Add','rls_smoke');
    RAISE EXCEPTION 'Workspace viewer was able to add a candidate.';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    INSERT INTO organization_job_requisitions(workspace_id,organization_id,created_by_user_id,title,work_mode,employment_type,description)
    VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000004','Viewer Must Not Create','remote','full-time','This requisition must be rejected by the workspace role policy.');
    RAISE EXCEPTION 'Workspace viewer was able to create a requisition.';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$rls$;

ROLLBACK;

