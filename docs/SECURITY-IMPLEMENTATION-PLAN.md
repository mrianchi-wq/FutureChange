# Stage 2 security foundation

Status: design and database foundation in progress. This is not production-ready authentication.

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

The `stage-2-security-foundation` branch now contains an initial API implementation for:
- one-time Master Owner bootstrap guarded by a private `OWNER_SETUP_TOKEN` environment variable;
- owner-selected password hashing with Argon2id;
- email/password login;
- opaque random session tokens with only SHA-256 token digests stored in PostgreSQL;
- HttpOnly, SameSite=Strict session cookies (Secure in production);
- session lookup, logout/revocation and basic per-route rate limits;
- a separate platform-role record for the Master Owner.

This code has **not** been typechecked, integration-tested or security-reviewed in a running environment. It is not production-ready. The database migration must be applied to a disposable local database before exercising these routes. The web setup/login interface, ordinary user registration, password recovery, CSRF strategy for any future cross-site deployment, database row-level security, full authorization middleware and tenant-isolation tests remain outstanding.

## Explicitly not done

- No password or setup secret has been created.
- No production database or cloud resource has been provisioned.
- No production authentication endpoint is enabled.
- No user or Master Owner account has been created.
- The migration has not been executed against a database.
- The branch implementation has not yet passed typecheck, integration tests or security review.
