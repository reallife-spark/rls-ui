# 0031 — TOTP as the single second factor for the cockpit login

Date: 2026-12-11
Status: Accepted
Relates to: ADR 0021 (local accounts), ADR 0030 (one identity, provisioned everywhere),
`server/totp.go`, `server/auth_totp_http.go`, `src/auth.ts`, `src/ui/settings-panel.ts`,
rls-mobile `src/rls/session.ts`, `app/rls/signin.tsx`, `app/rls/totp.tsx`

## Context

The cockpit is reachable from the public internet, and the operator chose a short, guessable
admin password. One login now opens every service — OpenCode, Gitea and Collabora ride the
same session (ADR 0030) — so that one password guards all of them. Adding a second factor
per service would mean an enrollment per service and a second code prompt, which is exactly
the duplication this identity work removed.

The session is also the only credential the phone has, and the phone re-signs in
automatically with the stored password when it starts, so the second factor has to work for
a header-based native client as well as a browser cookie.

## Decision

**TOTP on the rls-ui account is the second factor; the services inherit it through the
session.**

- RFC 6238, SHA-1, 6 digits, 30-second step, ±1 step drift. A consumed step is recorded and
  refused again, so a code cannot be replayed.
- The secret is sealed with the same AES-256-GCM vault that holds the per-service
  credentials. Eight single-use recovery codes are stored as SHA-256 hashes only.
- **Login protocol:** with TOTP enabled, a correct password alone issues no session. The
  handler answers `401 {"code":"totp_required"}` and the client resubmits with `code`. A
  recovery code is accepted once in place of the 6-digit code.
- **Enrollment:** `POST /api/auth/totp/setup` returns the secret and the `otpauth://` URL;
  `POST /api/auth/totp/enable` verifies one code and returns the recovery codes exactly once;
  `POST /api/auth/totp/disable` requires the password and a current code or a recovery code.
  `GET /api/auth/me` reports `totpEnabled`.
- **Surfaces:** the web login form gains a code step and Settings has a Two-factor section;
  the phone shows the same code step and a Two-factor screen under Security. Enrollment is
  per user, not per service.
- **Services:** Gitea (nginx `auth_request` + `X-WEBAUTH-USER`), the phone WebViews (the
  `/ui/sso` cookie bridge), the OpenCode proxy and the WOPI tokens all key off the session,
  so they are covered without any per-service 2FA.

## Consequences

- The phone's automatic re-sign-in (which replays the stored password) cannot satisfy TOTP;
  once the session expires the user signs in with password + code. The recovery codes are
  the fallback, and a lockout needs an operator with database access.
- The login rate limiter already throttles password guessing; it also throttles code
  guessing because a wrong code is a failed login.
- There is no visible "trust this device" token; the session TTL (7 days) is the trust
  window, renewed on every start when TOTP is off.
- Per-service 2FA (a Gitea-only OTP) is deliberately not offered: a service that only the
  cockpit reaches does not add security, it duplicates the prompt.
- Future: WebAuthn/passkeys as a second factor, and an admin action to reset another user's
  TOTP for lockouts (the same pattern as `set-password`).

## Verification

With a temporary user against the live daemon: setup returned a 32-character secret and an
`otpauth://` URL; enable returned `200` with 8 recovery codes; a password-only login returned
`401 totp_required`; the next-step code returned `200`; replaying it returned `401`; a
recovery code returned `200` and its reuse `401`. Go tests cover drift, replay and the
challenge; the web login/settings and the phone screens were typechecked and the phone APK
built.
