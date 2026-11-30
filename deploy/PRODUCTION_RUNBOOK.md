# FutureChange production deployment runbook

Status: preparation only. No cloud resources are created by these files.

## Topology

- Web: static React/Vite bundle served by Nginx.
- API: Fastify service listening on port 4000.
- Database: managed PostgreSQL is preferred; do not expose PostgreSQL publicly.
- Domains: use separate HTTPS origins, for example `app.<your-domain>` and `api.<your-domain>`.
- Android: build the Capacitor app with the API origin in the GitHub Actions repository variable `FUTURECHANGE_API_BASE_URL`.

The web image is built with `VITE_API_BASE_URL=https://api.<your-domain>`. The API must allow the exact web origin in `WEB_ORIGINS`.

## Container build checks

From the repository root:

```sh
docker build -f deploy/Dockerfile.api -t futurechange-api:preflight .
docker build -f deploy/Dockerfile.web --build-arg VITE_API_BASE_URL=https://api.example.invalid -t futurechange-web:preflight .
```

The example domain above is deliberately non-routable. Replace it only after the production API domain has been selected and provisioned.

## Required API environment

- `NODE_ENV=production`
- `API_PORT=4000`
- `DATABASE_URL`: private PostgreSQL connection string using a dedicated least-privilege application role, not a database superuser.
- `WEB_ORIGINS`: exact comma-separated HTTPS origins only.
- `OWNER_SETUP_TOKEN`: unique high-entropy one-time setup token. Generate and enter it directly in the hosting secret manager; never commit or share it in chat.

Do not start the public API until the database role, tenant isolation/RLS plan, migration review, TLS, logging redaction, rate limits, backup/restore and recovery procedures have been validated. The current repository README records RLS and several production security controls as incomplete.

## Database and release gates

1. Provision no paid resources until the owner approves the exact plan and cost.
2. Create a private PostgreSQL database and a restricted application role.
3. Review all migrations against a disposable database; take a backup before any persistent migration.
4. Do not run migrations against production until the owner explicitly approves the reviewed migration plan.
5. Configure API secrets in the host's secret manager, not in source control.
6. Deploy API privately first; verify `/health` and database connectivity from trusted network paths.
7. Deploy web with the final HTTPS API base URL and configure exact API CORS origins.
8. Configure GitHub Actions variable `FUTURECHANGE_API_BASE_URL` with the final HTTPS API URL.
9. Configure owner-created Android signing secrets directly in GitHub Actions. Never paste them into chat.
10. Perform real-device registration/login, session rotation, logout, owner setup and security tests before any public release.
11. Keep deployment, production data use and merging to `main` behind separate owner approvals.

## Current known release blockers

- No production server, persistent database, domain, TLS certificate, or API URL has been configured.
- PostgreSQL RLS, restricted runtime role, full cross-tenant tests, complete CSRF/origin review, distributed rate limiting, backup/restore drills and independent security review remain incomplete.
- No production Android signing key has been configured.
- The product feature set is still under development. A successful deployment does not mean all planned career, recruitment, AI, payments or referral features are complete.
