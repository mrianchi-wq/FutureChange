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
     OR to_regclass('public.owner_identity_challenges') IS NULL
     OR to_regclass('public.owner_identity_recovery_codes') IS NULL
     OR to_regclass('public.workspace_invitations') IS NULL
     OR to_regclass('public.applicant_automation_permissions') IS NULL
     OR to_regclass('public.job_application_records') IS NULL
     OR to_regclass('public.job_application_events') IS NULL
     OR to_regclass('public.job_source_registry') IS NULL
     OR to_regclass('public.job_vacancies') IS NULL THEN
    RAISE EXCEPTION 'One or more FutureChange security/application tables are missing';
  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'app_users' AND column_name = 'email_verified_at'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'app_users' AND column_name = 'phone_verified_at'
  ) THEN
    RAISE EXCEPTION 'Verified Owner identity columns are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_events_no_update' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_events_no_truncate' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Append-only audit event protection is missing';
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
