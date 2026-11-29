# FutureChange Platform

**Build Your Career. Shape Your Future.**

Initial source foundation for the FutureChange AI Career & Recruitment Technology platform.

## Status
- Foundation scaffold only; not production-ready.
- No cloud resources, external services, secrets, or live integrations are configured.
- Architecture and commercial choices remain subject to owner approval.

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
