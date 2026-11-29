# Stage 2 security foundation

Status: initial API and database foundation exists on the development branch. Verification is in progress. This is not production-ready authentication.

## Approved requirements

- Individuals and agency/business users authenticate with their own accounts.
- The Master Owner personally creates and controls their own password in the product setup flow.
- The assistant, developers and support staff must never ask the owner to disclose that password.
- Passwords are stored only as strong one-way hashes. Plaintext passwords must never be logged, emailed, committed or stored.
- The Master Owner has full platform-administration authority, including account and organization administration, configuration, monitoring and operational controls.
- Platform roles are distinct from workspace membership roles.
- Individual-owned career profiles, resumes and private documents remain governed by the individual's ownership and explicit access grants. Owner administration does not silently transfer ownership or grant unrestricted content access.
- Owner and administrator actions are audited.

## Password policy and implementation

- Use Argon2id with parameters selected against current OWASP guidance and the production runtime.
- Use a vetted password-hashing library; do not implement hashing primitives manually.
- Never use reversible encryption or a fast general-purpose hash for passwords.
- Validate password length and reject known-compromised/common passwords at the application boundary.
- Do not impose arbitrary frequent password rotation.
- Password reset uses short-lived, single-use, hashed reset tokens and revokes active sessions after a successful reset.
- Authentication responses must not reveal whether an email address exists.
- Rate-limit login and recovery endpoints and apply progressive throttling without creating easy account-lockout denial of service.

## Sessions

- Generate cryptographically random opaque session tokens.
- Send tokens only in Secure, HttpOnly, SameSite cookies over HTTPS in production.
- Store only a SHA-256 digest of each random session token in the database.
- Rotate session tokens after authentication and privilege changes.
- Revoke sessions on logout, password reset, account suspension and owner security events.
- Enforce server-side expiry and revocation on every authenticated request.
- Do not put session tokens in localStorage, URLs, logs or analytics.

## Master Owner bootstrap

- The first Master Owner account is created through a one-time setup flow, not a hardcoded username/password or a seeded password.
- The owner chooses and enters their password directly in the FutureChange setup interface.
- Bootstrap authorization must be a one-time high-entropy setup secret supplied through deployment configuration and stored only as a hash if persisted. It must not be committed to GitHub or sent through chat.
- The setup flow must close permanently after the first active Master Owner is created.
- There must be at most one active Master Owner account. Recovery must be a documented, audited break-glass process.
- Do not create a default password, sample password or hidden backdoor.

## Authorization and data ownership

- Deny by default; enforce authorization in the API, not only in the UI.
- A platform role does not automatically confer access to an individual's private documents.
- Agency access to an individual's profile/document requires a current, explicit, purpose-bound access grant.
- Membership in one organization never grants access to another organization's records.
- Sensitive access and administrative actions must produce audit events.
- Support and platform-admin roles must be narrower than Master Owner.

## Delivery sequence

1. Review and apply the additive database migration in a disposable local database.
2. Select and approve the production database/runtime and deployment secret-management approach.
3. Implement password registration/login, rate limiting, session issuance/rotation/revocation and recovery using a vetted library.
4. Implement the one-time Master Owner setup and platform authorization guard.
5. Add tenant-isolation and negative authorization tests.
6. Perform security review and restore/recovery tests before production use.

## Implementation checkpoint — branch only

The `stage-2-security-foundation` branch contains an initial API implementation for:
- one-time Master Owner bootstrap guarded by a private `OWNER_SETUP_TOKEN` environment variable;
- owner-selected password hashing with Argon2id;
- email/password login;
- opaque random session tokens with only SHA-256 token digests stored in PostgreSQL;
- HttpOnly, SameSite=Strict session cookies (Secure in production);
- session lookup, logout/revocation and basic per-route rate limits;
- a separate platform-role record for the Master Owner.

Read-only compatibility review confirmed that `database/001_initial_foundation.sql` defines the `app_users` UUID primary key and the `email` and `display_name` columns used by the owner setup route. The additive security migration references that existing UUID key.

The current implementation still requires remediation and verification:
- login failures for unknown email addresses create audit events without recording the submitted email address;
- unknown-account login attempts perform a dummy Argon2id verification to reduce response-time differences that could reveal whether an account exists;
- permanent account lockout has been removed to prevent attackers from denying a legitimate user access by repeatedly submitting wrong passwords; failed-attempt counters are retained in a rolling 15-minute window and the login route remains rate-limited per client IP;
- the current Fastify rate-limit store is process-local; production multi-instance deployments must use a shared store (for example, Redis) and validate trusted-proxy/IP configuration before exposure;
- authorization middleware and protected administrative endpoints are not implemented;
- database row-level security and tenant-isolation policies are not implemented;
- password recovery, ordinary user registration and the web setup/login interface are not implemented;
- session rotation after privilege changes and a complete CSRF strategy remain outstanding;
- an API authentication regression test file and an npm test script now cover unknown-account generic failures/audit privacy and the absence of permanent account lockout; these tests have been added but have not yet been executed;
- no CI workflow has yet been established for this security foundation;
- dummy Argon2 verification reduces, but does not prove elimination of, account-enumeration timing differences; this requires measurement in the deployed runtime;
- login rate limiting is currently process-local and is not sufficient by itself for a horizontally scaled production deployment.

The code has **not** been typechecked, integration-tested or security-reviewed in a running environment. It is not production-ready. No database migration has been applied to a live or disposable database.

## Explicitly not done

- No password or setup secret has been created.
- No production database or cloud resource has been provisioned.
- No production authentication endpoint is enabled.
- No user or Master Owner account has been created.
- The migration has not been executed against a database.
- No tests have been run or passed.
- No production deployment or merge to `main` has occurred.

## Tenant-isolation implementation guardrails

The initial schema defines personal workspaces, organization workspaces, memberships and explicit individual-to-organization access grants. Row-level security must be implemented against those ownership rules rather than treating organization membership as ownership of an individual's private records.

Before enabling RLS on tenant-owned tables, the API must:
- authenticate the request and derive the user UUID from the verified server-side session; never accept a user UUID or tenant identity from an untrusted request header/body as authority;
- acquire one database client and run each tenant-scoped operation in a transaction;
- set a transaction-local user context with parameterized `set_config('app.current_user_id', $1, true)` after authentication, then execute all tenant queries on that same client;
- ensure tenant-scoped code cannot fall back to unscoped `pool.query` calls;
- use a restricted application database role that does not own protected tables and does not have `BYPASSRLS`; enable and force RLS where appropriate;
- apply both `USING` and `WITH CHECK` policies to prevent cross-tenant reads and writes;
- authorize organization records through active workspace membership, while personal workspace records remain controlled by their individual owner;
- authorize access to an individual's private profile/document only through a current, unrevoked, purpose-bound `data_access_grants` record; a platform role or agency membership alone is not sufficient.

Required negative tests before any RLS migration is considered verified:
- Agency A cannot select, update, delete or insert records for Agency B;
- a user cannot read or modify another individual's personal workspace;
- an agency member cannot access an individual's private profile/document without an active matching grant;
- revoked or expired grants immediately deny access;
- changing a request-supplied user/organization ID cannot change the database security context;
- transaction completion/rollback clears the local context before a pooled connection is reused.

Do not add permissive placeholder policies or apply an RLS migration to a live database before the transaction-context helper, restricted database role and negative tests exist.


## Master Owner Security PIN — implementation status

Added the development migration `database/003_owner_security_pin.sql` and API routes:
- `POST /auth/owner/security-pin/setup`: authenticated Master Owner only; accepts matching 6–12 digit PIN values once; stores an Argon2id hash only.
- `POST /auth/owner/security-pin/verify`: authenticated Master Owner only; verifies the PIN, audits success/failure, and temporarily locks verification after five consecutive failures.

Important limitations and deployment gates:
- The migration has not been applied to any database.
- No actual PIN has been created; the owner must enter it privately through a trusted FutureChange setup interface.
- These routes are API foundations, not a complete user-facing setup screen.
- A successful verification currently returns a response only; it does not yet issue a short-lived, action-scoped authorization grant or protect sensitive Owner actions. Do not treat the PIN as an active enforcement barrier until that authorization layer and its tests are implemented.
- Do not send a PIN through chat, source control, logs, environment variables, or support channels.


### Master Owner PIN setup interface — branch implementation

The web app now contains a development setup screen that:
- signs in through the existing email/password API and verifies the returned session role is `master_owner`;
- keeps the password and PIN only in component memory, clears the password after sign-in and clears PIN fields after successful setup/sign-out;
- submits the PIN and confirmation over a credentialed HTTPS-capable API request;
- does not place credentials in localStorage, URLs, analytics or source code.

Deployment/integration requirements remain:
- configure the web app and API behind the same origin/reverse proxy, or implement and review an explicit allowlisted CORS policy with credentials; do not use wildcard origins with credentialed requests;
- apply migrations 002 and 003 only in a reviewed disposable development database before trying the setup flow;
- provide the one-time owner bootstrap secret through secure deployment configuration, never through the repository or chat;
- the PIN verification endpoint still does not issue an action-scoped authorization grant, and sensitive Owner operations are not yet gated on PIN verification;
- this UI replaces the current landing-page component on the development branch and is not yet a production-ready multi-route account experience.

The UI and API have not been built or run in an integrated environment. Do not treat the presence of the screen as proof that a PIN has been successfully created.


### Scoped PIN authorization grants — implementation checkpoint

Added migration `database/004_owner_action_grants.sql` and backend support:
- PIN verification now requires a defined action scope and issues a cryptographically random five-minute authorization token in an HttpOnly, SameSite=Strict cookie.
- Only the SHA-256 digest is stored in `owner_action_grants`; the raw grant is not returned in JSON.
- `consumeOwnerActionGrant(pool, request, reply, requiredScope)` verifies the authenticated Master Owner session and atomically consumes a non-expired, unused grant bound to the exact requested scope and the exact session-token digest that created it.
- Successful consumption and denied attempts are audited. Logout revokes outstanding grants and clears the grant cookie.
- Added tests for one-time consumption and scope mismatch.

The web screen now reads authenticated PIN-configuration status and can request a scoped verification grant. It explicitly warns that actual sensitive Owner operation routes still need to call the grant-consumption helper before acting. No sensitive business operation has been represented as protected until that integration exists.

Outstanding security work:
- PIN enrollment still needs a recent-password reauthentication challenge.
- The five-failure lockout update and verification should be concurrency-tested against PostgreSQL; current in-memory mocks do not prove database race behavior.
- The API helper must be applied to every sensitive Owner mutation, with route-specific scopes, before any such operations are enabled.
- Add tests for expired grants, revoked sessions, non-owner sessions, lockout expiry and audit behavior.
- The browser/API deployment origin and credentialed cookie configuration must be reviewed before deployment.
- Migrations 002–004 have not been applied; no PIN or grant exists in a running database.
- No integrated build or test result is claimed until the GitHub Actions run is observed and reviewed.


Owner PIN enrollment now also requires the owner to re-enter their current password. The web setup form includes this reauthentication field and clears it after successful enrollment. This reduces the risk of a stolen active session being used to set an attacker-chosen PIN. Password reauthentication failures are audited without recording the submitted password.
