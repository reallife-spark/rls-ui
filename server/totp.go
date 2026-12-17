package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"net/url"
	"strings"
	"time"
)

// TOTP (RFC 6238) with SHA-1, 6 digits and a 30-second step. No external
// dependency: the algorithm is short and the secrets stay in the vault.

const (
	totpDigits   = 6
	totpPeriod   = 30
	totpDrift    = 1 // accept the previous and next step
	totpIssuer   = "Real-Life Spark"
	totpRecovery = 8
)

func newTOTPSecret() (string, error) {
	raw := make([]byte, 20)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(raw), nil
}

func totpCodeAt(secret string, at time.Time) (string, uint64, error) {
	key, err := decodeTOTPSecret(secret)
	if err != nil {
		return "", 0, err
	}
	step := uint64(at.Unix() / totpPeriod)
	return hotp(key, step), step, nil
}

func decodeTOTPSecret(secret string) ([]byte, error) {
	return base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.ToUpper(strings.TrimSpace(secret)))
}

func hotp(key []byte, step uint64) string {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], step)
	mac := hmac.New(sha1.New, key)
	mac.Write(buf[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	value := (uint32(sum[offset]&0x7f) << 24) |
		(uint32(sum[offset+1]) << 16) |
		(uint32(sum[offset+2]) << 8) |
		uint32(sum[offset+3])
	mod := uint32(1)
	for i := 0; i < totpDigits; i++ {
		mod *= 10
	}
	return fmt.Sprintf("%0*d", totpDigits, value%mod)
}

// verifyTOTP accepts the current step and its neighbours, refuses a step that
// was already used (replay) and returns the step to store.
func verifyTOTP(secret, code string, at time.Time, lastStep uint64) (uint64, bool) {
	code = strings.TrimSpace(code)
	if len(code) != totpDigits {
		return 0, false
	}
	key, err := decodeTOTPSecret(secret)
	if err != nil {
		return 0, false
	}
	step := int64(at.Unix() / totpPeriod)
	for offset := -totpDrift; offset <= totpDrift; offset++ {
		candidate := uint64(step + int64(offset))
		want := hotp(key, candidate)
		if subtle.ConstantTimeCompare([]byte(want), []byte(code)) != 1 {
			continue
		}
		if candidate <= lastStep {
			return 0, false
		}
		return candidate, true
	}
	return 0, false
}

func totpProvisioningURL(account, secret string) string {
	label := url.PathEscape(totpIssuer + ":" + account)
	query := url.Values{}
	query.Set("secret", secret)
	query.Set("issuer", totpIssuer)
	query.Set("algorithm", "SHA1")
	query.Set("digits", fmt.Sprint(totpDigits))
	query.Set("period", fmt.Sprint(totpPeriod))
	return "otpauth://totp/" + label + "?" + query.Encode()
}

func recoveryCodeHash(code string) string {
	normalized := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(code), "-", ""))
	sum := sha256.Sum256([]byte(normalized))
	return fmt.Sprintf("%x", sum[:])
}

func newRecoveryCodes() ([]string, []string, error) {
	codes := make([]string, 0, totpRecovery)
	hashes := make([]string, 0, totpRecovery)
	for i := 0; i < totpRecovery; i++ {
		raw := make([]byte, 5)
		if _, err := rand.Read(raw); err != nil {
			return nil, nil, err
		}
		value := strings.ToUpper(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(raw))
		codes = append(codes, value[:4]+"-"+value[4:])
		hashes = append(hashes, recoveryCodeHash(value))
	}
	return codes, hashes, nil
}

func nowUTCtime() time.Time { return time.Now().UTC() }
