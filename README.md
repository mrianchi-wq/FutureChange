# FutureChange Platform

**Build Your Career. Shape Your Future.**

FutureChange is an AI Career & Recruitment Technology platform for individual applicants and recruitment agencies/businesses.

## Active development status

- Active feature branch: `feature/stage-a-cv-resume-engine`, based on the Master Owner security foundation. The `main` branch remains intentionally preserved.
- Applicant CV/resume editor, private profile storage, version history and restore, modern/classic A4 print-to-PDF layouts, and CV/job-description analysis are implemented in the feature branch.
- Applicant portfolio builder supports private drafts and explicit public publishing.
- Approved Greenhouse and Lever public job-board source ingestion and deterministic job matching are implemented. Master Owner source approval is required.
- Applicant application permissions, pause/revoke controls, manual application tracking, applicant-reported status history, and durable in-app notifications/preferences are implemented.
- Smart AI conversation storage, conversation switching and explicit-intent private draft/record tools are implemented. A private AI provider must be configured before replies work.
- Direct referral attribution/reward ledger rules and organization/recruitment workspace foundations are implemented.
- GitHub Actions runs TypeScript checks, API tests, web/API builds and ordered PostgreSQL migration tests.
- A Capacitor Android wrapper configuration, installable web manifest and Android debug-APK workflow have been added. The Android application ID `com.futurechange.app` is provisional pending final owner confirmation.

## Not production-ready

- Automatic employer application submission remains disabled. No submission worker or complete employer-specific application integrations are active.
- Employer response ingestion, email/SMS/push delivery, payment checkout/webhooks/payouts, and production Smart AI provider credentials are not configured.
- Full B2B agency workflows remain in development.
- PostgreSQL RLS and a restricted runtime database role are not yet enabled.
- No production database, API/web hosting, domain, private storage, or release signing configuration has been provisioned.
- A debug APK is not a signed Play Store release and cannot operate against a live backend until a production API URL is configured.

See [Database Security](docs/DATABASE-SECURITY.md), [Smart AI Provider Setup](docs/SMART-AI-PROVIDER-SETUP.md), [Implementation Status](docs/FUTURECHANGE-IMPLEMENTATION-STATUS.md), [Roadmap](docs/ROADMAP.md), [Security Implementation Plan](docs/SECURITY-IMPLEMENTATION-PLAN.md), and [Google AI Studio ↔ GitHub Sync](docs/GOOGLE-AI-STUDIO-GITHUB-SYNC.md).

## Structure

- `apps/web`: React + TypeScript web application
- `apps/api`: Node.js + TypeScript API
- `packages/shared`: shared API types
- `database`: PostgreSQL schema and additive migrations
- `docs`: architecture, security, approvals and roadmap
- `capacitor.config.ts`: Android wrapper configuration

## Prerequisites

Node.js 22+, npm 10+, Java 21 and Android SDK for Android builds. Docker is optional for local PostgreSQL.

## Local setup

1. Copy `.env.example` to `.env` and review every value. Change both local-only database passwords (`POSTGRES_PASSWORD` and `APP_DATABASE_LOGIN_PASSWORD`) before use beyond a disposable development machine.
2. Start the local full stack with `docker compose up --build`. The migration service applies unapplied SQL migrations in order; open `http://localhost:8080` for the web app and `http://localhost:4000/health` for the API.
3. Stop the stack with `docker compose down` (use `docker compose down -v` only if you intentionally want to delete the local PostgreSQL volume).
4. For non-Docker development, install dependencies with `npm install`, configure `DATABASE_URL`, apply migrations 001–021 to a development database, then run `npm run dev`.
5. Build the web app: `npm run build --workspace @futurechange/web`.
6. Generate/sync the Android wrapper: `npm run android:prepare`, then `npm run android:sync`.

The GitHub Actions workflow `.github/workflows/android-preview.yml` builds a debug APK and publishes it as a temporary workflow artifact. Set the repository variable `FUTURECHANGE_API_BASE_URL` to a deployed HTTPS API origin before expecting the APK to connect to a live backend.

Do not put credentials or production data in this repository.

## Release boundary

Development code can be prepared and tested on the feature branch. Production cloud provisioning, payment-provider selection, final Android application ID/signing, external identity providers and production deployment require the corresponding owner decisions and secure configuration.
