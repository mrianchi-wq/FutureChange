# Deployment preparation

See [PRODUCTION_RUNBOOK.md](./PRODUCTION_RUNBOOK.md) for the deployment topology, container build checks, required environment variables and release gates.

The Dockerfiles are build artifacts only. They do not provision infrastructure, create a database, run migrations, configure DNS/TLS, or deploy a service.
