# FutureChange Platform

**Build Your Career. Shape Your Future.**

Stage 2 development foundation for the FutureChange AI Career & Recruitment Technology platform.

## Current development status
- Active development is on `stage-2-security-foundation`; `main` is intentionally preserved.
- Authentication, Master Owner security controls, workspace/organization onboarding, invitation workflows, individual data-access consent, and applicant-controlled automation permissions have development implementations.
- Automated CI checks TypeScript, API tests, API/web builds, and additive migrations against a disposable PostgreSQL 16 database.
- **Not production-ready:** PostgreSQL Row-Level Security (RLS) is not enabled; a restricted runtime database role is not configured; no persistent database, hosting, cloud resource, or deployment is configured.
- The job-application agent does not submit applications yet. Submission workers, source integrations, submission-time quota enforcement, and tracking/notification workflows remain future work.
- Shared production rate limiting, complete CSRF/origin controls, backup/restore testing, and independent security review remain release blockers.

See [Stage 2 Security Implementation Plan](docs/SECURITY-IMPLEMENTATION-PLAN.md) and [Tenant Isolation Rollout](docs/TENANT-ISOLATION-ROLLOUT.md) for implementation details and release gates.

## Structure
- `apps/web`: React + TypeScript web application
- `apps/api`: Node.js + TypeScript API
- `packages/shared`: shared API types
- `database`: PostgreSQL foundation schema
- `docs`: architecture, security, approvals and roadmap

## Prerequisites
Node.js 20+, npm 10+, Docker (optional for local PostgreSQL).

## Local setup
1. Copy `.env.example` to `.env` and review every value.
2. Install dependencies: `npm install`
3. Run web and API in development: `npm run dev`
4. Optional database: `docker compose up -d db`

Do not put credentials or production data in this repository.

## Approval boundary
This package is prepared locally. Creating a remote repository, pushing commits,
connecting cloud services, changing approved requirements, provisioning resources,
and deploying require explicit owner approval.
