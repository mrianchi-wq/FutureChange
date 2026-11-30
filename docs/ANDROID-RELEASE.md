# Android application build

## Approved direction
FutureChange uses Capacitor to package the existing React web application. The Android app shares the existing Fastify API and PostgreSQL backend; it does not create a second product or database.

## Current scaffold
- Capacitor app id: `com.futurechange.app` (provisional; confirm before public Play Store release because changing an Android application id later creates a different app).
- App name: FutureChange.
- Web assets are built from `apps/web` into `apps/web/dist`.
- The Android preview workflow generates the native wrapper, syncs the web app, assembles a debug APK, and uploads it as a short-lived GitHub Actions artifact.
- The debug APK is for internal installation and UI/integration testing only. It is not a production release.

## Security requirements before production APK
1. Implement and test a dedicated mobile authentication flow using short-lived access tokens and rotating, revocable refresh tokens.
2. Store mobile refresh credentials only in Android Keystore-backed secure storage. Never put tokens in localStorage, source code, build logs, or chat.
3. Keep website authentication on its existing secure HttpOnly cookie flow.
4. Configure the real HTTPS API origin and verify CORS/origin handling, session revocation, logout, token rotation and replay resistance.
5. Complete tenant-isolation and mobile authorization tests.
6. Produce a release APK signed with a keystore controlled by the Master Owner. Signing secrets must be entered directly in GitHub Actions secrets and must never be committed or shared in chat.
7. Verify the signed APK, package id, version, SHA-256 checksum, install/launch behavior and backend connectivity before calling it safe to distribute.

## Signing
The repository must never contain a signing keystore, signing password, alias password, or API credential. The release workflow must fail closed when required signing secrets are absent. A debug artifact must never be described as a signed production release.

## Current limitation
The preview workflow can build an installable debug APK, but it does not by itself make the product production-ready. No production API host or mobile bearer-token authentication is assumed by this scaffold.
