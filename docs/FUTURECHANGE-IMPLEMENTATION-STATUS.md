# FutureChange implementation status

This document describes the current feature branch. It does not imply production deployment.

## Implemented in this branch

### Applicant CV and resume
- Authenticated applicant-owned resume profile storage.
- Editable contact details, headline, summary, skills, work experience, education and certifications.
- Version snapshots, version-history display and restore-as-new-version.
- Modern and classic A4 browser print layouts, direct PDF generation, and native Android save/share export.
- Deterministic CV completeness and job-description keyword comparison. This is not a guaranteed ATS score or hiring prediction.

### Portfolio
- Applicant-owned portfolio profile and entries with add, edit and remove controls.
- Private by default.
- Explicit public visibility and publish state.
- Public share page at \`/p/{slug}\`. Only published public portfolios are returned by the public API.

### Job discovery
- Master Owner can register Greenhouse and Lever public job-board identifiers.
- Source terms must be reviewed and explicitly approved before ingestion.
- Ingestion requests use fixed provider hosts, not arbitrary URLs.
- Imported vacancies are normalized into the existing trusted job catalogue.
- Applicant job preferences are stored separately from automation consent, so job discovery does not require permission to submit applications. Only reviewed approved sources can be selected.
- Existing deterministic job matching returns match scores and explanations.

### Notifications
- Durable in-app inbox, unread count, read and read-all actions.
- Applicant controls for application, automation, account and referral notification categories.
- Category preferences are available through the API.
- Automation permission grant, pause and revoke create in-app notifications.
- Applicants can record applications they submitted themselves, update their reported status, and view application activity history; these are explicitly applicant-reported, not employer-confirmed events.
- External email and push delivery are not configured.

### Smart AI
- Private conversation history.
- OpenAI-compatible provider adapter configured only through server environment variables.
- Read tools: read own CV, read own portfolio, list own applications and search own matching jobs.
- Explicit-intent write tools can save a private CV draft, add a private portfolio entry, save job preferences or record an application the applicant says they already submitted. These tools cannot publish a portfolio or submit a job application.
- The assistant must not claim a job was submitted unless an application record confirms it.
- Provider must be configured before Smart AI can answer. The provider is not selected or configured in this repository.

### Agency and business recruitment
- Organization/workspace onboarding, role-based membership, one-time email-bound invitations, member/invitation lists and invitation revocation.
- Workspace members and pending invitations can be viewed by authorized members/managers.
- Agencies can create draft requisitions, maintain organization-owned candidate records and manage hiring pipeline stages.
- Internal hiring notes are stored against pipeline applications and can be reviewed by authorized workspace members.
- An agency can link a FutureChange applicant only when the individual has an active, explicit resume-sharing grant for that organization; resume access re-checks the grant.
- Invitation email delivery, advanced sourcing/ATS integrations, team analytics and complete commercial agency billing are not configured.

### Referral rewards
- Direct referral codes and one-time attribution.
- Only active verified subscribers receive referral codes and can attribute a new customer.
- Reward ledger tiers: ₹100 / ₹200 / ₹300 / ₹500 for 1 / 3 / 6 / 12 month purchases.
- Reward creation is idempotent and checks that the referrer was an active subscriber at the referred customer's verified purchase time.
- The verified-purchase processor is an integration contract for a future payment-provider webhook. No payment provider, checkout, webhook verification or payout service is configured yet.
- Master Owner has a read-only referral reward audit view; manual payout/ledger mutation is not exposed.

### Existing foundations preserved
- Master Owner identity/security controls.
- Applicant advance-application permission model, filters, limits, pause/revoke and history.
- Existing organization/workspace and explicit data-access grant foundations.

## Not yet operational

- Automatic job application submission. The permission UI is authorization storage only; \`submissionEnabled\` remains false. Employer-specific Greenhouse/Lever application endpoints require employer-generated API credentials, dynamic required-field mapping and applicant resume attachments. Those integrations are not configured.
- Employer response/status ingestion and external email/push notification delivery.
- Payment checkout, verified provider webhooks and reward payouts.
- Full B2B agency recruitment workflows.
- Production email/SMS identity verification provider.
- Production database, hosting, storage, domain, Android app package/signing and release APK.
- Production Smart AI provider credentials.

## Database migrations added
Apply in order after migrations 001–009:
- \`010_applicant_resume_profiles.sql\`
- \`011_applicant_portfolios.sql\`
- \`012_job_source_connectors.sql\`
- \`013_applicant_notifications.sql\`
- \`014_assistant_conversations.sql\`
- \`015_referral_rewards.sql\`
- \`016_organization_recruitment.sql\`
- \`017_applicant_job_preferences.sql\`

The GitHub Actions workflow applies the full migration sequence to a disposable PostgreSQL database.

## Required private server configuration for Smart AI
Set these only in a private deployment environment, never in Git:
- \`AI_API_BASE_URL\` — HTTPS base URL for an OpenAI-compatible chat-completions API.
- \`AI_API_KEY\` — secret API key.
- \`AI_MODEL\` — provider model identifier.

The assistant can read workspace data and perform only the listed private draft/record actions after an explicit user request. It cannot publish portfolios or submit applications. No production AI provider is selected by default.

## Current delivery boundary
The feature branch is source code, not a deployed service. Before a usable live website or APK can be released, the project still needs a production database and API/web hosting, private environment configuration, storage for resume files, a verified payment integration, employer application credentials/consent where required, and an approved Android application ID and signing process.
