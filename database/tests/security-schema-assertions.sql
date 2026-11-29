DO $$
BEGIN
  IF to_regclass('public.app_users') IS NULL
     OR to_regclass('public.user_credentials') IS NULL
     OR to_regclass('public.auth_sessions') IS NULL
     OR to_regclass('public.platform_roles') IS NULL
     OR to_regclass('public.audit_events') IS NULL
     OR to_regclass('public.owner_security_credentials') IS NULL
     OR to_regclass('public.owner_action_grants') IS NULL
     OR to_regclass('public.workspace_invitations') IS NULL THEN
    RAISE EXCEPTION 'One or more FutureChange security tables are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'idx_single_active_master_owner'
  ) THEN
    RAISE EXCEPTION 'Single active Master Owner unique index is missing';
  END IF;
END;
$$;
