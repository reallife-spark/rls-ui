# 0032 — Operator emergency PIN for the cockpit account

Date: 2026-12-12
Status: Accepted
Relates to: ADR 0031 (TOTP second factor), `server/auth_store.go`,
`server/auth_totp_http.go`, `server/auth_http.go`

## Context

The operator wants a permanent, six-digit fallback so a lost or unenrolled
authenticator cannot lock the admin out of the cockpit. TOTP stays enabled; the
fallback must work from the same login form (web and phone) and must not be
changeable from the UI.

## Decision

**The `raxxaradmin` account has a permanent emergency PIN in addition to TOTP.**

- A new `users.emergency_pin_hash` column stores a PBKDF2-SHA256 hash (same
  parameters as the password hash). The plaintext PIN is never stored in the
  repository or a config file.
- `checkLoginSecondFactor` accepts the PIN for **login only**. It is never
  consumed, so it works on every login. The normal TOTP code and the one-time
  recovery codes continue to work.
- The disable-TOTP path still uses `checkSecondFactor`, so the emergency PIN
  cannot be used to turn two-factor off.
- The login rate limiter covers PIN guessing; the PIN is fixed by design and
  can only be changed by an operator with database access.
- The safety trade-off is explicit: a static second factor bypasses TOTP. It is
  accepted because the alternative is a permanent admin lockout; the password,
  the rate limiter and the network boundary remain the other controls.

## Consequences

- The web login (`/ui/`) and the rls-mobile cockpit sign-in both accept the PIN
  in the code field; no client change is needed.
- Rotating the PIN requires an operator update of the hash; there is no UI.
- The account rename to `raxxaradmin` preserves the user id, sessions, admin
  role, Home workspace and service grants; the Gitea `userMap` key follows the
  new username.
