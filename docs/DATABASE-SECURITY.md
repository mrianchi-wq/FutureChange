# FutureChange PostgreSQL runtime security

## Runtime role

Migration 018 creates `futurechange_runtime` as a `NOLOGIN`, `NOBYPASSRLS` role. Migrations 018–021 enable row-level security for applicant-owned career data, explicit resume sharing, published portfolios and organization recruitment workspaces.

The API connection pool sets PostgreSQL's current role to `futurechange_runtime` and each `withUserTransaction` sets transaction-local `app.current_user_id` and `app.is_master_owner` context. The runtime role does not own protected tables and cannot bypass RLS.

## Local Docker Compose

The local stack uses the `futurechange` database owner only for ordered migrations, creates a dedicated `futurechange_app` login with no superuser/CREATEDB/CREATEROLE/BYPASSRLS privileges, grants it membership in `futurechange_runtime`, then starts the API using that login and sets its active role to `futurechange_runtime`. The container workflow executes `database/tests/rls_smoke.sql` to verify:

- Applicants cannot read another applicant's private CV.
- A current organization member can read a CV only when the applicant has an active matching `resume_profile` grant.
- Unrelated users cannot read the applicant's CV.
- Private portfolios and entries stay private; published portfolios and their entries are publicly readable.
- Agency candidates are visible only to active workspace members.
- Workspace viewers can read permitted records but cannot add candidates or create requisitions.

## Production connection setup

Use separate credentials:

- `MIGRATION_DATABASE_URL`: migration owner/login with permission to create/alter schema, create the runtime role and grant it to the API login.
- `DATABASE_URL`: dedicated API login, not a table owner and not a superuser. The migration runner can create/update this login using `APP_DATABASE_LOGIN_ROLE` and `APP_DATABASE_LOGIN_PASSWORD`.
- `APP_DATABASE_ROLE=futurechange_runtime`: the role the API pool sets for every connection.
- `APP_DATABASE_LOGIN_ROLE`: optional login role name; the migration runner grants `futurechange_runtime` to it after migrations.

The migration user must be authorized to create/grant roles. The API login must be a member of `futurechange_runtime`; do not run the API as a superuser or table owner. Use a long, unique `APP_DATABASE_LOGIN_PASSWORD` from a secret manager in production. Do not place database passwords in source control.

## Scope and remaining review

RLS is enabled for applicant resumes and versions, job preferences, application records/events, automation permissions, notifications, assistant conversations/messages, portfolios/items, explicit data-access grants and agency recruitment workspace records.

Global identity, authentication, source-catalogue, billing/referral and owner-security tables still rely on their own authorization checks and need a separate production security review. New tenant-owned tables must receive explicit RLS policies in their own additive migration. Do not assume that a new table is isolated merely because it is created in the public schema.

The migration runner records SHA-256 checksums and refuses to replay modified migration files. Always add a new numbered migration instead of editing an applied migration.
