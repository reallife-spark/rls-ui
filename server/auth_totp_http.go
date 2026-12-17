package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
)

// Second factor for the cockpit login. The secret is sealed with the service
// vault, the recovery codes are stored as hashes, and a used TOTP step is
// recorded so a code cannot be replayed.

func (a *authService) openTOTPSecret(ctx context.Context, userID string) (totpState, string, error) {
	state, err := a.store.getTOTP(ctx, userID)
	if err != nil {
		return totpState{}, "", err
	}
	if state.Secret == "" {
		return state, "", nil
	}
	secret, err := a.vault.open(state.Secret)
	if err != nil {
		return totpState{}, "", err
	}
	return state, secret, nil
}

func (a *authService) totpEnabled(ctx context.Context, userID string) bool {
	state, err := a.store.getTOTP(ctx, userID)
	return err == nil && state.Enabled && state.Secret != ""
}

// checkSecondFactor accepts a TOTP code or a one-time recovery code. It returns
// whether the login may proceed and, for a TOTP code, the consumed step.
func (a *authService) checkSecondFactor(ctx context.Context, userID, code string) (bool, uint64) {
	state, secret, err := a.openTOTPSecret(ctx, userID)
	if err != nil || !state.Enabled || secret == "" {
		return false, 0
	}
	if step, ok := verifyTOTP(secret, code, nowUTCtime(), state.LastStep); ok {
		return true, step
	}
	// Recovery codes are single use: a match removes it.
	trimmed := strings.TrimSpace(code)
	if trimmed == "" {
		return false, 0
	}
	var hashes []string
	if err := json.Unmarshal([]byte(state.Recovery), &hashes); err != nil {
		return false, 0
	}
	want := recoveryCodeHash(trimmed)
	kept := make([]string, 0, len(hashes))
	found := false
	for _, hash := range hashes {
		if !found && hash == want {
			found = true
			continue
		}
		kept = append(kept, hash)
	}
	if !found {
		return false, 0
	}
	encoded, err := json.Marshal(kept)
	if err != nil {
		return false, 0
	}
	_ = a.store.setTOTP(ctx, userID, state.Secret, true, state.LastStep, string(encoded))
	return true, state.LastStep
}

// checkLoginSecondFactor accepts the permanent operator PIN as well as the
// normal TOTP/recovery code. The PIN is never consumed and is not accepted by
// the disable-TOTP path, so it cannot silently turn two-factor off.
func (a *authService) checkLoginSecondFactor(ctx context.Context, userID, code string) (bool, uint64) {
	trimmed := strings.TrimSpace(code)
	if trimmed != "" {
		if hash, err := a.store.getEmergencyPin(ctx, userID); err == nil && hash != "" && verifyPassword(hash, trimmed) {
			return true, 0
		}
	}
	return a.checkSecondFactor(ctx, userID, code)
}

func (a *authService) commitTOTPStep(ctx context.Context, userID string, step uint64) {
	if step == 0 {
		return
	}
	state, err := a.store.getTOTP(ctx, userID)
	if err != nil {
		return
	}
	if step > state.LastStep {
		_ = a.store.setTOTP(ctx, userID, state.Secret, state.Enabled, step, state.Recovery)
	}
}

// totpSetupHandler starts enrollment: a fresh sealed secret, not yet enabled.
func (a *authService) totpSetupHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	user, ok := userFromRequest(r)
	if !ok {
		a.unauthorized(w)
		return
	}
	if a.totpEnabled(r.Context(), user.ID) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "two-factor authentication is already enabled"})
		return
	}
	secret, err := newTOTPSecret()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not generate a secret"})
		return
	}
	sealed, err := a.vault.seal(secret)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not store the secret"})
		return
	}
	if err := a.store.setTOTP(r.Context(), user.ID, sealed, false, 0, "[]"); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not store the secret"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"secret":  secret,
		"otpauth": totpProvisioningURL(user.Username, secret),
		"digits":  totpDigits,
		"period":  totpPeriod,
	})
}

// totpEnableHandler verifies one code against the pending secret and returns
// the recovery codes exactly once.
func (a *authService) totpEnableHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	user, ok := userFromRequest(r)
	if !ok {
		a.unauthorized(w)
		return
	}
	var body struct {
		Code string `json:"code"`
	}
	if err := jsonBody(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	state, secret, err := a.openTOTPSecret(r.Context(), user.ID)
	if err != nil || secret == "" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "start two-factor setup first"})
		return
	}
	step, ok := verifyTOTP(secret, body.Code, nowUTCtime(), 0)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "that code is not valid; check the time on your device"})
		return
	}
	codes, hashes, err := newRecoveryCodes()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not generate recovery codes"})
		return
	}
	encoded, err := json.Marshal(hashes)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not store recovery codes"})
		return
	}
	if err := a.store.setTOTP(r.Context(), user.ID, state.Secret, true, step, string(encoded)); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not enable two-factor authentication"})
		return
	}
	a.store.audit(r.Context(), user.ID, "totp-enable", user.ID, "authenticator app")
	writeJSON(w, http.StatusOK, map[string]any{"enabled": true, "recoveryCodes": codes})
}

// totpDisableHandler turns the second factor off. It needs the password and, if
// enabled, a current code or a recovery code.
func (a *authService) totpDisableHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "POST required"})
		return
	}
	user, ok := userFromRequest(r)
	if !ok {
		a.unauthorized(w)
		return
	}
	var body struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if err := jsonBody(r, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	_, hash, err := a.store.findUserByUsername(r.Context(), user.Username)
	if err != nil || !verifyPassword(hash, body.Password) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "password is wrong"})
		return
	}
	if a.totpEnabled(r.Context(), user.ID) {
		if ok, _ := a.checkSecondFactor(r.Context(), user.ID, body.Code); !ok {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "a current code is required to disable two-factor authentication"})
			return
		}
	}
	if err := a.store.setTOTP(r.Context(), user.ID, "", false, 0, "[]"); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not disable two-factor authentication"})
		return
	}
	a.store.audit(r.Context(), user.ID, "totp-disable", user.ID, "operator request")
	writeJSON(w, http.StatusOK, map[string]bool{"enabled": false})
}
