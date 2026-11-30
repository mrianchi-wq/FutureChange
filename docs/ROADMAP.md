# FutureChange Roadmap & Delivery Status

This is the delivery roadmap for the existing FutureChange repository. It is not a claim that every stage is production-ready.

## Stage 0 — Architecture and business blueprint
<badge>Approved blueprint</badge>

- B2C applicant and B2B agency/business model.
- Personal career data remains applicant-owned; agency recruitment records remain organization-owned.
- Cross-organization resume access requires explicit applicant consent.
- Automatic application submission uses advance applicant authorization, scope limits and revocation; no CAPTCHA, MFA or security bypass.

## Stage 1 — Cloud foundation and secure delivery
<badge color="warning">Not provisioned</badge>

- AWS architecture is documented.
- Full local Docker Compose stack, ordered checksum-tracked migrations, API/web containers and container smoke tests are implemented.
- Production database, API/web hosting, domain, storage, secrets management, monitoring and backups still require owner-approved provisioning.

## Stage 2 — Identity, access, database and workspace isolation
<badge>Foundation implemented</badge>

- Applicant authentication/session foundation and Master Owner identity/security controls are in the feature branch.
- Migrations and security tests run in disposable PostgreSQL CI.
- Applicant and workspace RLS plus a non-bypass runtime role are implemented and smoke-tested. A separate production login role must be granted membership and the remaining global/owner tables still need final security review. Production database deployment and external email/SMS delivery remain pending.

## Stage 3 — Workspace foundations and invitations
<badge>Foundation implemented</badge>

- Applicant and organization workspaces, roles, invitations, member lists and revocation.
- Complete production agency onboarding, billing and external invitation delivery remain pending.

## Stage 4 — CV, resume and document intelligence
<badge>First working slice implemented</badge>

- Private CV/resume editing, version snapshots and restore.
- Completeness and job-description keyword analysis.
- Modern/classic A4 layouts, direct PDF generation and Android save/share.
- Portfolio creation/editing, private-by-default publishing and public share pages.
- File import/OCR, full document studio and AI-generated document suite remain to be built.

## Stage 5 — Career intelligence, job discovery and matching
<badge>Discovery foundation implemented</badge>

- Approved Greenhouse/Lever public job-board ingestion.
- Applicant job preferences are independent from application-submission consent.
- Deterministic job matching with explanations.
- Manual application tracker and applicant-reported status history.
- Live global job-feed coverage, deduplication/refresh operations and automatic employer submissions remain incomplete.

## Stage 6 — Recruitment and agency operations
<badge>Core workspace implemented</badge>

- Organization-owned requisitions, candidate records, hiring pipeline stages and internal notes.
- Explicit applicant resume-sharing grants.
- ATS integration credentials, external ATS synchronization, advanced analytics and full agency operations remain incomplete.

## Stage 7 — Subscription, payments and financial ledger
<badge color="warning">Not integrated</badge>

- Payment provider has not been selected or connected.
- Checkout, signed webhooks, subscription lifecycle, refunds, taxes and payout settlement remain to be built.
- No real payments or payouts are enabled.

## Stage 8 — Direct referral and rewards lifecycle
<badge>Ledger foundation implemented</badge>

- Approved direct-referral tiers and verified-purchase reward attribution.
- Read-only Master Owner reward audit view.
- Billing-provider verification, payout execution and reconciliation remain pending.

## Stage 9 — Monitoring and notification intelligence
<badge>In-app foundation implemented</badge>

- Durable inbox, read/unread state and category preferences.
- Application and permission events create in-app notifications.
- External email/SMS/push, delivery retries and alerting integrations remain pending.

## Stage 10 — Master AI Coordinator and workflow automation
<badge>Coordinator foundation implemented</badge>

- Persistent conversation history, conversation switching and new chats.
- Read tools and explicit-intent write tools for private CV drafts, private portfolio entries, job preferences and manual application records.
- Full autonomous workflow orchestration, durable background task queue, recovery, long-term career memory and employer application submission remain to be built.
- AI provider credentials must be configured securely in deployment.

## Stage 11 — Android application
<badge>Debug APK pipeline implemented</badge>

- PWA installability and Capacitor 8 Android wrapper (Java 21, Android API 36).
- Android debug APK is built by GitHub Actions.
- A deployed HTTPS API URL is required for live sign-in/workspace operations.
- Final application ID confirmation, signing keystore, release build and Play Store preparation remain pending.

## Stage 12 — Security, QA, recovery and launch readiness
<badge color="warning">In progress</badge>

- CI runs API tests, typecheck, web/API builds, ordered migration tests, container builds/smoke tests and a high/critical dependency audit gate (latest dependency audit reported zero vulnerabilities).
- Production runtime-login membership, review of remaining global/owner tables, external provider verification, backup/restore drills, incident response, rate-limit tuning and penetration testing remain launch blockers.

## Stage 13 — International expansion
<badge color="secondary">Future</badge>

- Localization, region-specific job feeds, country-specific legal/privacy requirements, currencies and tax/payment operations.

---

**Current development branch:** `feature/stage-a-cv-resume-engine`

**Current pull request:** [PR #1](https://github.com/mrianchi-wq/FutureChange/pull/1)

The feature branch is not merged or deployed. A successful CI run proves the tested code path and disposable database migrations; it does not prove production hosting, provider integrations, payment delivery or release signing.
