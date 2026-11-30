# Master Owner access and identity management

## Scope and preservation

This is an additive security change on `feature/master-owner-identity-management`. It does not replace ordinary account authentication, the existing Master Owner password/PIN hashes, offline password recovery codes, session records, or scoped Owner action grants. It does not modify `main` or deploy infrastructure.

## Private entry and authentication

- The browser exposes the Owner entry only inside the Settings menu.
- Ordinary sign-in uses `POST /auth/login`; a Master Owner role is explicitly rejected there after password verification.
- Master Owner sign-in uses `POST /auth/owner/login`.
- The private deployment bootstrap endpoint remains `POST /auth/owner/setup`, protected by `OWNER_SETUP_TOKEN`, and now also requires the one-time verified bootstrap email challenge.
- The initial email must exactly match `OWNER_SETUP_EMAIL`.
- The single-active-Owner database index and transactional enrollment check remain in place.

## Bootstrap sequence

1. Configure `OWNER_SETUP_EMAIL`, a unique `OWNER_SETUP_TOKEN` (at least 32 characters), `OWNER_VERIFICATION_PEPPER` (at least 32 random bytes), `OWNER_VERIFICATION_DELIVERY_URL`, `OWNER_VERIFICATION_DELIVERY_TOKEN`, and `APP_ALLOWED_ORIGINS` in the private deployment environment.
2. Obtain a CSRF token from `GET /auth/csrf`.
3. Call `POST /auth/owner/setup/email/request` with the configured email and deployment setup token.
4. The delivery provider sends the six-digit OTP to the configured email address.
5. Call `POST /auth/owner/setup` with the same email, deployment setup token, OTP, display name, and the password personally chosen by the Owner.
6. The bootstrap route consumes the challenge in the same transaction that creates the Owner record and marks the email verified. Duplicate enrollment remains blocked.

The setup token and password must be supplied directly by the deployment operator/Owner through a secure deployment process; never put them in source control, chat, logs, or issue descriptions. No default Owner credentials are created.

## Verification delivery contract

The API calls the configured HTTPS webhook with an authenticated JSON POST:

```json
{
  "channel": "email",
  "destination": "owner@example.com",
  "event": "email_change",
  "code": "six-digit-code",
  "expiresInMinutes": 10
}
```

For old-contact notifications, `code` is omitted and `event` identifies the notification. `channel` is `email` or `sms`. The webhook must return a 2xx status only after accepting the message for delivery. The API never returns OTP values to the browser and stores only keyed HMAC-SHA-256 OTP digests. Recovery codes are random high-entropy values; only SHA-256 digests are stored.

The webhook is a provider adapter contract, not a configured email/SMS service. No provider credentials or delivery endpoint are currently configured in this repository. Until a real provider is configured and tested, verification requests fail closed with 503 and no email/phone identity is changed. The provider must not log OTPs or retain them beyond delivery.

## Owner identity routes

- `GET /auth/owner/account`: current email and phone plus verified flags.
- `POST /auth/owner/identity/email/request`: Owner session, fresh `owner.security.manage` grant, current password, and new email; sends OTP to new address and notifies the previous address where possible.
- `POST /auth/owner/identity/phone/request`: same protection for E.164 phone number and SMS OTP.
- `POST /auth/owner/identity/confirm`: verifies the newest unexpired challenge, activates the replacement, audits it, and revokes other sessions.
- `POST /auth/owner/identity/recovery-codes`: generates eight one-time offline identity-recovery codes after scoped Owner authorization and password reauthentication.
- `POST /auth/owner/identity/recover/request` and `/recover/confirm`: replacement contact recovery using the current registered email as account identifier, Owner password, one unused offline identity-recovery code, and OTP delivered to the replacement contact. Successful recovery consumes the code and revokes every active session. Notification of the old contact is attempted where possible.

Identity recovery codes are separate from existing password recovery codes. They must be generated and stored offline before contact loss.

## CSRF and Origin enforcement

The API issues a random, two-hour `fc_csrf` HttpOnly/SameSite=Strict cookie and returns the matching token from `GET /auth/csrf`. Browser mutation requests send the token in `x-csrf-token`. The API rejects mutation requests without a matching cookie/header pair and an exact allowed Origin. Configure `APP_ALLOWED_ORIGINS` as a comma-separated list of exact web and WebView origins; production has no permissive default.

Session cookies remain HttpOnly and SameSite=Strict, with Secure enabled in production. Owner action grants remain short-lived, single-use, session-bound, and scope-bound.

## Database migration

Apply `database/009_owner_identity_management.sql` after migration 008. It adds verified email/phone fields, short-lived challenge records, separate hashed identity recovery codes, and a database trigger that rejects update/delete operations on `audit_events`. It does not rewrite or delete existing Owner credential/session/recovery records. Existing accounts receive null verified-contact timestamps until their contact is verified through an approved process.

The GitHub Actions migration job applies all migrations to a disposable PostgreSQL 16 database only. No persistent database has been migrated.

## Verification status and release blockers

Automated checks are being run on the feature branch. The test additions cover CSRF/Origin rejection and Owner-vs-ordinary login separation; existing tests cover password/PIN hashing, scoped grants, sessions, recovery codes, and ordinary authentication. Full integration coverage is still required for bootstrap OTP consumption, duplicate bootstrap races, email/SMS delivery and replacement, failed/expired/replayed OTPs, contact-loss recovery, concurrent recovery-code consumption, session revocation, and audit history.

No email or SMS provider is configured or delivery claimed as working. Before release, complete provider integration tests, run the full CI suite successfully on the final branch head, review the identity-recovery threat model, and test migration/restore against a disposable database. Do not merge to `main`, migrate a persistent database, or deploy without the owner's separate approval.
