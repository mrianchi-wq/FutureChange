# FutureChange Platform

**Build Your Career. Shape Your Future.**

FutureChange is being developed as a global AI Career & Recruitment Technology platform for individuals, recruitment agencies and businesses.

## Current development status

- Active work is on `stage-2.1-security-hardening`. The `main` branch remains untouched.
- The API and React web application share the same backend and PostgreSQL data model.
- Master Owner first-time setup, owner-selected password, Security PIN, scoped one-time action grants, offline recovery codes and session management have development implementations.
- Individual-owned career profile storage and a first profile editor are implemented. Organization access does not transfer ownership of personal career data.
- Workspace/organization onboarding, invitations, individual data-access consent and applicant-controlled advance job-application permission foundations are implemented.
- Deterministic job matching uses only reviewed sources explicitly permitted by an applicant. Automatic submission is **not enabled**; submission workers and supported integrations are not yet implemented.
- CI checks TypeScript, API tests, API/web builds, and migrations against a disposable PostgreSQL 16 database. CodeQL scans the hardening branch.
- Capacitor Android preview builds are generated in GitHub Actions from the same React app. Mobile login uses short-lived bearer access tokens and rotating refresh tokens; the app stores credentials using Android Keystore-backed secure storage.

## Not production-ready

- PostgreSQL Row-Level Security (RLS) is not enabled; a restricted runtime database role and complete cross-tenant integration test suite are not yet in place.
- Complete CSRF/origin protection, shared production rate limiting, backup/restore testing and independent security review remain release blockers.
- No persistent production database, cloud hosting, object storage, email/push provider, payment provider, or AI provider has been provisioned or connected.
- Recruitment operations, CV/document storage and intelligence, subscriptions, payments, immutable financial ledger, referral payout lifecycle, AI orchestration and notification services remain under development.
- The generated Android project is not committed to the repository; GitHub Actions creates it reproducibly with Capacitor. An installable **debug preview APK** and web static-build artifacts are produced by CI, but no signed production APK has been released. The Android app uses the same API and data ownership rules as the web application.
- A release APK must be signed with an owner-controlled Android signing key. Never commit a keystore, signing password, API key or production secret to this repository or chat.

## Repository structure

- `apps/web`: React + TypeScript web application
- `apps/api`: Node.js + TypeScript Fastify API
- `packages/shared`: shared API types
- `database`: PostgreSQL schema migrations and CI assertions
- `docs`: architecture, data ownership, approval gates, security and roadmap

## Local development

Prerequisites: Node.js 20+, npm 10+, and Docker (optional for local PostgreSQL).

1. Copy `.env.example` to `.env` and review every value.
2. Install dependencies with `npm install`.
3. Start the web and API applications with `npm run dev`.
4. For a disposable local database, use `docker compose up -d db`.

Do not put production credentials or real personal/recruitment data in this repository.

## Approval boundaries

Continue implementing already-approved product requirements on development branches. Separate owner approval remains required before changing the approved architecture or commercial model, selecting paid providers, provisioning cloud resources, applying migrations to persistent databases, processing real personal/payment data, merging protected branches, or deploying a production release.


## Android build status
The Capacitor Android preview build is now reproducible in GitHub Actions. It builds the shared React app, generates the Android wrapper, syncs the Android Keystore-backed secure-storage plugin, disables Android app-data backup, and uploads an installable debug APK. The API now includes mobile bearer login and rotating refresh-token endpoints. A signed release workflow is available but deliberately fails closed until the owner supplies the signing secrets directly in GitHub Actions and configures the production HTTPS API URL. No production host has been provisioned and no production deployment is claimed.
