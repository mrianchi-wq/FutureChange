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

## Mobile API authentication
- The API now has native mobile login, 15-minute opaque bearer access tokens, and rotating 30-day refresh tokens.
- Refresh-token reuse revokes the associated device session and removes its access tokens.
- The API accepts the bearer access token through the shared session loader, so career profile and job-application routes can use the same identity checks.
- The React app uses the Capacitor secure-storage plugin for mobile tokens. The browser continues using HttpOnly cookies.
- CORS is allowlisted for the Capacitor local origin and explicit WEB_ORIGINS entries; do not use wildcard origins with credentials.
- Android app-data backup is disabled in the CI-generated native manifest so encrypted secure-storage preferences are not copied into cloud/device backups.

## Required deployment configuration
- Set GitHub repository variable `FUTURECHANGE_API_BASE_URL` to the deployed API's HTTPS base URL before producing a functional Android release.
- Configure API environment variable `WEB_ORIGINS` as a comma-separated list of exact production web origins.
- Configure the API database and all other production secrets in the hosting environment, never in source code.
- The debug APK can compile without the production API URL, but the mobile client deliberately refuses to send credentials to an unset or non-HTTPS API address.

## Owner release setup steps
1. Create and retain the Android upload/signing keystore on a device or computer you control. Keep at least one offline backup in a secure location.
2. In GitHub, open the repository Settings → Secrets and variables → Actions.
3. Add repository secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`. Encode the keystore file as Base64 locally; do not paste the keystore or any password into ChatGPT.
4. Add repository variable `FUTURECHANGE_API_BASE_URL` containing the real deployed API HTTPS URL.
5. Configure `WEB_ORIGINS` in the API hosting environment with the exact production website origin(s).
6. After production API deployment and device verification, open Actions → FutureChange Android preview APK → Run workflow and select `release=true`. The release job verifies all required values exist, signs the release APK, runs apksigner verification, and uploads APK plus SHA-256 checksum.

Do not run the signed release job until the production API is deployed and tested. The current debug APK is not a substitute for a working deployment.
