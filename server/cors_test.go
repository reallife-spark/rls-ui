package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWithLoopbackCORSAppliesToAnyHandler(t *testing.T) {
	inner := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	handler := withLoopbackCORS(inner)

	for _, tc := range []struct{ origin, want string }{
		{"http://localhost:5173", "http://localhost:5173"},
		{"http://[::1]:5173", "http://[::1]:5173"},
		{"https://example.test", ""},
		{"", ""},
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/repos", nil)
		if tc.origin != "" {
			req.Header.Set("Origin", tc.origin)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)

		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != tc.want {
			t.Errorf("origin %q: Access-Control-Allow-Origin = %q, want %q", tc.origin, got, tc.want)
		}
		if got := rec.Header().Get("Vary"); got != "Origin" {
			t.Errorf("origin %q: Vary = %q, want Origin", tc.origin, got)
		}
		if rec.Code != http.StatusNoContent {
			t.Errorf("origin %q: status = %d, want 204", tc.origin, rec.Code)
		}
	}
}
