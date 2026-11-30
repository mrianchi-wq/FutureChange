DO $$
BEGIN
  IF to_regclass('public.app_users') IS NULL
     OR to_regclass('public.user_credentials') IS NULL
     OR to_regclass('public.auth_sessions') IS NULL
     OR to_regclass('public.platform_roles') IS NULL
     OR to_regclass('public.audit_events') IS NULL
     OR to_regclass('public.owner_security_credentials') IS NULL
     OR to_regclass('public.owner_action_grants') IS NULL
     OR to_regclass('public.owner_password_recovery_codes') IS NULL
     OR to_regclass('public.workspace_invitations') IS NULL
     OR to_regclass('public.applicant_automation_permissions') IS NULL
     OR to_regclass('public.job_application_records') IS NULL
     OR to_regclass('public.job_application_events') IS NULL
     OR to_regclass('public.job_source_registry') IS NULL
     OR to_regclass('public.job_vacancies') IS NULL
     OR to_regclass('public.career_profiles') IS NULL THEN
    RAISE EXCEPTION 'One or more FutureChange security/application tables are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'idx_single_active_master_owner'
  ) THEN
    RAISE EXCEPTION 'Single active Master Owner unique index is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'idx_applicant_one_active_automation_permission'
  ) THEN
    RAISE EXCEPTION 'Single active applicant automation permission index is missing';
  END IF;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.mobile_access_tokens') IS NULL THEN
    RAISE EXCEPTION 'mobile_access_tokens table is missing';
  END IF;
  IF to_regclass('public.mobile_refresh_tokens') IS NULL THEN
    RAISE EXCEPTION 'mobile_refresh_tokens table is missing';
  END IF;
END $$;
