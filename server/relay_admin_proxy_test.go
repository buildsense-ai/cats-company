package server

import (
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type relayAdminManagedBudgetTestStore struct {
	budgets map[int64][]*types.CommercialManagedRelayBudget
	err     error
}

func (s relayAdminManagedBudgetTestStore) ListCommercialManagedRelayBudgets(uid int64) ([]*types.CommercialManagedRelayBudget, error) {
	return s.budgets[uid], s.err
}

func TestRelayAdminConfigFromEnv(t *testing.T) {
	t.Setenv("CATSCO_ADMIN_UID_WHITELIST", "38, 2")
	t.Setenv("CATSCO_RELAY_ADMIN_URL", "http://127.0.0.1:18090")
	cfg := relayAdminConfigFromEnv()
	if !cfg.allows(38) || !cfg.allows(2) || cfg.allows(7) {
		t.Fatalf("whitelist mismatch: %+v", cfg)
	}
	if cfg.relayURL != "http://127.0.0.1:18090" {
		t.Fatalf("relay url: %s", cfg.relayURL)
	}
	t.Setenv("CATSCO_ADMIN_UID_WHITELIST", "")
	if relayAdminConfigFromEnv().allows(38) {
		t.Fatal("empty whitelist must disable access")
	}
	if relayAdminConfigFromEnv().relayURL != "http://127.0.0.1:18090" {
		t.Fatal("default relay url expected")
	}
}

func TestRelayAdminProxyTimeoutCoversLongPricingWindows(t *testing.T) {
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: "http://127.0.0.1:18090"})
	if h.client.Timeout != relayAdminProxyTimeout {
		t.Fatalf("relay admin proxy timeout=%s, want %s", h.client.Timeout, relayAdminProxyTimeout)
	}
}

func TestRelayAdminProvisionSurvivesOrdinaryProxyTimeout(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(100 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		fmt.Fprint(w, `{"deployment_status":"provisioned","runtime_status":"not_connected"}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.client.Timeout = 10 * time.Millisecond
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{http.MethodPost, "/local/commercial-ops/api/cloud-worker-provision", http.StatusCreated},
		{http.MethodPost, "/local/commercial-ops/api/cloud-worker-provision/", http.StatusCreated},
		{http.MethodGet, "/local/commercial-ops/api/cloud-workers", http.StatusBadGateway},
	} {
		req := httptest.NewRequest(tc.method, relayAdminRewritePrefix+tc.path, strings.NewReader(`{"uid":38}`))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
		rec := httptest.NewRecorder()
		h.HandleProxy(rec, req)
		if rec.Code != tc.status {
			t.Fatalf("%s: status=%d body=%s", tc.path, rec.Code, rec.Body.String())
		}
		if tc.status == http.StatusCreated && !strings.Contains(rec.Body.String(), `"runtime_status":"not_connected"`) {
			t.Fatal(rec.Body.String())
		}
	}
	if h.client.Timeout != 10*time.Millisecond {
		t.Fatal("shared client timeout changed")
	}
}

func TestRelayAdminPathWhitelist(t *testing.T) {
	ok := []string{
		"/local",
		"/local/",
		"/local/?from=panel",
		"/local/usage-admin",
		"/local/usage-summary?window=24h",
		"/local/usage-users?limit=10",
		"/local/pricing-analytics",
		"/local/pricing-analytics/data?window=24h",
		"/local/pricing-analytics/user?uid=2",
		"/local/pricing-rules",
		"/local/provider-capacity",
		"/local/provider-capacity/api/accounts",
		"/local/provider-capacity/api/accounts/",
		"/local/provider-capacity/api/accounts?refresh=1",
		"/local/provider-capacity/api/accounts/state",
		"/local/provider-capacity/api/accounts/state/",
		"/local/commercial-ops",
		"/local/commercial-ops/api/overview",
		"/local/commercial-ops/api/relay-sync?uid=38",
		"/local/commercial-ops/api/auto-renew",
		"/local/commercial-ops/api/auto-renew?uid=38",
		"/local/commercial-ops/api/adjustments",
		"/local/commercial-ops/api/order-refunds",
		"/local/commercial-ops/api/cloud-worker-credits",
		"/local/commercial-ops/api/cloud-workers",
		"/local/commercial-ops/api/cloud-workers/import",
		"/local/commercial-ops/api/cloud-workers/billing",
		"/local/commercial-ops/api/cloud-workers/billing/",
		"/local/users/38/key/state",
		"/local/users/38/key/limits",
		"/local/users/38/key/usage-reset",
		"/local/users/38/credits",
		"/local/commercial-ops/api/model-credit-balance",
		"/local/commercial-ops/api/model-credit-grants",
	}
	for _, p := range ok {
		if !relayAdminPathAllowed(p) {
			t.Fatalf("expected allowed: %s", p)
		}
	}
	bad := []string{
		"/internal/usage/users", "/internal/keys/38",
		"/public/me", "/public/session",
		"/health", "/api/foo", "/local/other",
		"/local/commercial-ops/api/unknown",
		"/local/commercial-ops/api/auto-renew/delete",
		"/local/commercial-ops/api/cloud-workers/billing/extra",
		"/local/commercial-ops/api/cloud-workers/delete",
		"/local/commercial-ops/private",
		"/local/provider-capacity-extra",
		"/local/provider-capacity/private",
		"/local/provider-capacity/api/accounts-extra",
		"/local/provider-capacity/api/accounts/delete",
		"/local/provider-capacity/api/accounts/state/extra",
		"/local/provider-capacity/api/accounts/../../internal/keys",
		"/local/provider-capacity/api/accounts/%2e%2e/state",
	}
	for _, p := range bad {
		if relayAdminPathAllowed(p) {
			t.Fatalf("expected denied: %s", p)
		}
	}
}

func TestRelayAdminAccessAndProxy(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/local/usage-admin":
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, `<html><body><a href="/local/usage-summary">s</a><script>fetch('/local/usage-users')</script></body></html>`)
		case "/local/usage-summary":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"model":"gpt-5.6","quota":1}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer relay.Close()

	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38, 2}})
	h.setRateLimit(1000, 60)

	// access: allowed uid
	req := httptest.NewRequest(http.MethodGet, "/api/admin/relay/access", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleAccess(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"allowed":true`) {
		t.Fatalf("access allowed: %d %s", rec.Code, rec.Body.String())
	}
	// access: denied uid
	req = httptest.NewRequest(http.MethodGet, "/api/admin/relay/access", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec = httptest.NewRecorder()
	h.HandleAccess(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"allowed":false`) {
		t.Fatalf("access denied: %d %s", rec.Code, rec.Body.String())
	}
	// proxy: whitelisted path, allowed uid, response rewritten
	req = httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-admin", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec = httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("proxy status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if !strings.Contains(body, "/api/admin/relay/local/usage-summary") ||
		!strings.Contains(body, "/api/admin/relay/local/usage-users") ||
		strings.Contains(body, `href="/local/usage-summary"`) {
		t.Fatalf("rewrite failed: %s", body)
	}
	// proxy: non-whitelist path
	req = httptest.NewRequest(http.MethodGet, "/api/admin/relay/internal/usage/users", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec = httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("internal path must be forbidden: %d", rec.Code)
	}
	// proxy: non-whitelist uid
	req = httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-admin", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec = httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("non-whitelist uid must be forbidden: %d", rec.Code)
	}
}

type testWriter struct{ lines *[]string }

func (w testWriter) Write(p []byte) (int, error) {
	*w.lines = append(*w.lines, string(p))
	return len(p), nil
}

func TestRelayAdminRateLimitAndAudit(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	var auditLines []string
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.auditLogger = log.New(testWriter{&auditLines}, "", 0)
	h.setRateLimit(3, 60)

	do := func() int {
		req := httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-summary", nil)
		req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
		req.RemoteAddr = "10.0.0.1:1234"
		rec := httptest.NewRecorder()
		h.HandleProxy(rec, req)
		return rec.Code
	}
	for i := 0; i < 3; i++ {
		if code := do(); code != http.StatusOK {
			t.Fatalf("req %d status=%d", i, code)
		}
	}
	if code := do(); code != http.StatusTooManyRequests {
		t.Fatalf("expected 429, got %d", code)
	}
	if len(auditLines) < 4 {
		t.Fatalf("audit missing entries: %d lines %v", len(auditLines), auditLines)
	}
	joined := strings.Join(auditLines, "\n")
	if !strings.Contains(joined, "uid=38") || !strings.Contains(joined, "/local/usage-summary") {
		t.Fatalf("audit content: %s", joined)
	}
}

func TestRelayAdminSessionCookie(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)

	req := httptest.NewRequest(http.MethodGet, "/api/admin/relay/access", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleAccess(rec, req)
	var sessionCookie *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == relayAdminCookieName {
			sessionCookie = c
		}
	}
	if sessionCookie == nil || !sessionCookie.HttpOnly || sessionCookie.Path != "/api/admin/relay/" {
		t.Fatalf("expected scoped HttpOnly cookie, got %+v", rec.Header())
	}

	// Proxy with the cookie, no context uid -> allowed.
	req = httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-summary", nil)
	req.AddCookie(sessionCookie)
	rec = httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("cookie proxy status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Tampered cookie -> rejected.
	tampered := &http.Cookie{Name: relayAdminCookieName, Value: sessionCookie.Value + "x"}
	req = httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-summary", nil)
	req.AddCookie(tampered)
	rec = httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("tampered cookie status=%d", rec.Code)
	}
}

func TestRelayAdminUnauthorized(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	req := httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-summary", nil)
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without any credential, got %d", rec.Code)
	}
}

func TestRelayAdminEncodedPathRejected(t *testing.T) {
	for _, p := range []string{
		"/local/usage-admin%2e%2e%2fetc",
		"/local/usage-admin/%2e%2e/x",
		"/local/usage-users%2f..%2f",
		"/local%5c..%5cusers",
		"/local/usage-admin%00x",
	} {
		if relayAdminPathAllowed(p) {
			t.Fatalf("encoded path must be rejected: %s", p)
		}
	}
	// Proxy-level 403 for encoded traversal.
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-admin%2e%2e%2fetc", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("encoded traversal proxy status=%d", rec.Code)
	}
}

func TestRelayAdminPricingWriteMarker(t *testing.T) {
	var sawMarker bool
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/local/pricing-rules" && r.Method == http.MethodPost {
			sawMarker = r.Header.Get("X-Cats-Relay-Local-Write") == "pricing-rules"
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodPost, "/api/admin/relay/local/pricing-rules", strings.NewReader(`{}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("pricing write status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !sawMarker {
		t.Fatal("relay did not receive the local pricing write marker")
	}
}

func TestRelayAdminCommercialOpsWriteMarker(t *testing.T) {
	var sawMarker bool
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/local/commercial-ops/api/grants" && r.Method == http.MethodPost {
			sawMarker = r.Header.Get("X-Cats-Relay-Local-Write") == "commercial-ops"
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodPost, "/api/admin/relay/local/commercial-ops/api/grants", strings.NewReader(`{"uid":38}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("commercial write status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !sawMarker {
		t.Fatal("relay did not receive the local commercial write marker")
	}
}

func TestRelayAdminAutoRenewWriteMarker(t *testing.T) {
	var sawMarker bool
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/local/commercial-ops/api/auto-renew" && r.Method == http.MethodPost {
			sawMarker = r.Header.Get("X-Cats-Relay-Local-Write") == "commercial-ops"
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodPost, "/api/admin/relay/local/commercial-ops/api/auto-renew", strings.NewReader(`{"uid":38,"enabled":true}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("auto-renew write status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !sawMarker {
		t.Fatal("relay did not receive the local commercial write marker")
	}
}

func TestRelayAdminProviderCapacityThroughPortal(t *testing.T) {
	const payload = `{"provider":"test-provider","enabled":false}`
	for _, tc := range []struct {
		method, path, marker string
	}{
		{http.MethodGet, "/local/usage-admin", ""},
		{http.MethodGet, "/local/provider-capacity", ""},
		{http.MethodGet, "/local/provider-capacity/api/accounts?refresh=1", ""},
		{http.MethodPost, "/local/provider-capacity/api/accounts", "provider-capacity"},
		{http.MethodPost, "/local/provider-capacity/api/accounts/", "provider-capacity"},
		{http.MethodPost, "/local/provider-capacity/api/accounts/state", "provider-capacity"},
		{http.MethodPost, "/local/provider-capacity/api/accounts/state/", "provider-capacity"},
	} {
		t.Run(tc.method+tc.path, func(t *testing.T) {
			calls := 0
			relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				if r.Method != tc.method || r.URL.RequestURI() != tc.path {
					t.Errorf("upstream request: %s %s", r.Method, r.URL.RequestURI())
				}
				if got := r.Header.Get("X-Cats-Relay-Local-Write"); got != tc.marker {
					t.Errorf("write marker=%q want=%q", got, tc.marker)
				}
				for _, header := range []string{"Authorization", "Cookie", "Origin"} {
					if r.Header.Get(header) != "" {
						t.Errorf("forwarded sensitive header: %s", header)
					}
				}
				if r.Method == http.MethodPost {
					body, err := io.ReadAll(r.Body)
					if err != nil || string(body) != payload || r.ContentLength != int64(len(payload)) || r.Header.Get("Content-Type") != "application/json" {
						t.Error("capacity write body or content headers were not preserved")
					}
				}
				switch r.URL.Path {
				case "/local/usage-admin":
					w.Header().Set("Content-Type", "text/html")
					fmt.Fprint(w, `<a href="/local/provider-capacity">上游容量</a>`)
				case "/local/provider-capacity":
					w.Header().Set("Content-Type", "text/html")
					fmt.Fprint(w, `<script>const api = "/local/provider-capacity/api"; fetch(api + "/accounts");</script>`)
				default:
					w.Header().Set("Content-Type", "application/json")
					fmt.Fprint(w, `{"accounts":[],"note":"/local/provider-capacity"}`)
				}
			}))
			defer relay.Close()
			h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
			access := httptest.NewRequest(http.MethodGet, "/api/admin/relay/access", nil)
			access = access.WithContext(context.WithValue(access.Context(), uidKey, int64(38)))
			accessRec := httptest.NewRecorder()
			h.HandleAccess(accessRec, access)
			cookies := accessRec.Result().Cookies()
			if len(cookies) != 1 {
				t.Fatal("missing portal session cookie")
			}
			req := httptest.NewRequest(tc.method, relayAdminRewritePrefix+tc.path, strings.NewReader(payload))
			req.AddCookie(cookies[0]) // iframe requests have no context UID or JWT.
			req.Header.Set("Origin", "https://portal.example")
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Cats-Relay-Local-Write", "caller-controlled")
			rec := httptest.NewRecorder()
			h.AuthMiddleware(func(http.HandlerFunc) http.HandlerFunc {
				return func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusUnauthorized) }
			})(h.HandleProxy)(rec, req)
			if rec.Code != http.StatusOK || calls != 1 {
				t.Fatalf("portal status=%d upstream calls=%d", rec.Code, calls)
			}
			body := rec.Body.String()
			if strings.HasPrefix(rec.Header().Get("Content-Type"), "text/html") {
				if !strings.Contains(body, relayAdminRewritePrefix+"/local/provider-capacity") {
					t.Fatalf("capacity link/API not rewritten: %s", body)
				}
			} else if !strings.Contains(body, `"note":"/local/provider-capacity"`) {
				t.Fatalf("JSON response was rewritten: %s", body)
			}
		})
	}
}

func TestRelayAdminProviderCapacityRejectsUnauthorizedAccess(t *testing.T) {
	for _, path := range []string{"/local/provider-capacity", "/local/provider-capacity/api/accounts", "/local/provider-capacity/api/accounts/state"} {
		for _, method := range []string{http.MethodGet, http.MethodPost} {
			for _, uid := range []int64{0, 7} {
				h := NewRelayAdminProxyHandler(relayAdminConfig{allowedUIDs: []int64{38}})
				req := httptest.NewRequest(method, relayAdminRewritePrefix+path, nil)
				req = req.WithContext(context.WithValue(req.Context(), uidKey, uid))
				req.Header.Set("X-Cats-Relay-Local-Write", "provider-capacity")
				rec := httptest.NewRecorder()
				h.HandleProxy(rec, req)
				want := http.StatusForbidden
				if uid == 0 {
					want = http.StatusUnauthorized
				}
				if rec.Code != want {
					t.Errorf("%s %s uid=%d: status=%d want=%d", method, path, uid, rec.Code, want)
				}
			}
		}
	}
}

func TestRelayAdminLimitsWritePreservesBody(t *testing.T) {
	const payload = `{"monthly_budget":321,"provider_configs":[]}`
	var received string
	var contentLength int64
	var transferEncoding []string
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		received = string(body)
		contentLength = r.ContentLength
		transferEncoding = append([]string(nil), r.TransferEncoding...)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodPost, "/api/admin/relay/local/users/7/key/limits", strings.NewReader(payload))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusOK || received != payload {
		t.Fatalf("status=%d received=%q body=%s", rec.Code, received, rec.Body.String())
	}
	if contentLength != int64(len(payload)) {
		t.Fatalf("content length=%d want=%d", contentLength, len(payload))
	}
	if len(transferEncoding) != 0 {
		t.Fatalf("unexpected transfer encoding: %v", transferEncoding)
	}
}

func TestRelayAdminRejectsCommercialManagedLimitsWrite(t *testing.T) {
	upstreamCalls := 0
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls++
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	store := relayAdminManagedBudgetTestStore{budgets: map[int64][]*types.CommercialManagedRelayBudget{
		38: {{UID: 38, Model: "deepseek-v4-flash"}},
	}}
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}}, store)
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodPost, "/api/admin/relay/local/users/38/key/limits", strings.NewReader(`{}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "商业化页面") {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if upstreamCalls != 0 {
		t.Fatalf("commercial-managed write reached relay %d time(s)", upstreamCalls)
	}
}

func TestRelayAdminManagedBudgetCheckFailureDoesNotWrite(t *testing.T) {
	upstreamCalls := 0
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls++
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(
		relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}},
		relayAdminManagedBudgetTestStore{err: fmt.Errorf("database unavailable")},
	)
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodPost, "/api/admin/relay/local/users/38/key/limits", strings.NewReader(`{}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusBadGateway || upstreamCalls != 0 {
		t.Fatalf("status=%d upstreamCalls=%d body=%s", rec.Code, upstreamCalls, rec.Body.String())
	}
}

func TestRelayAdminSecurityHeaders(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-summary", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("missing Cache-Control no-store: %q", cc)
	}
	if xfo := rec.Header().Get("X-Frame-Options"); xfo != "SAMEORIGIN" {
		t.Fatalf("missing X-Frame-Options SAMEORIGIN: %q", xfo)
	}
	if nosniff := rec.Header().Get("X-Content-Type-Options"); nosniff != "nosniff" {
		t.Fatalf("missing X-Content-Type-Options nosniff: %q", nosniff)
	}
}

func TestRelayAdminAuthMiddleware(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)

	jwtCalls := 0
	fakeJWT := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			jwtCalls++
			uid := UIDFromContext(r.Context())
			if uid <= 0 {
				writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
				return
			}
			next(w, r)
		}
	}
	auth := h.AuthMiddleware(fakeJWT)

	// 1. Cookie path: obtain the scoped cookie via HandleAccess, then pass through
	// the middleware with the cookie and NO JWT context — must NOT hit the JWT layer.
	req := httptest.NewRequest(http.MethodGet, "/api/admin/relay/access", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleAccess(rec, req)
	var sessionCookie *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == relayAdminCookieName {
			sessionCookie = c
		}
	}
	if sessionCookie == nil {
		t.Fatal("no session cookie issued")
	}

	req = httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-summary", nil)
	req.AddCookie(sessionCookie)
	rec = httptest.NewRecorder()
	auth(h.HandleProxy)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("cookie path status=%d body=%s", rec.Code, rec.Body.String())
	}
	if jwtCalls != 0 {
		t.Fatalf("cookie path must not hit JWT layer, jwtCalls=%d", jwtCalls)
	}

	// 2. JWT fallback: no cookie, JWT layer injects uid into context.
	req = httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-summary", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec = httptest.NewRecorder()
	auth(h.HandleProxy)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("jwt path status=%d body=%s", rec.Code, rec.Body.String())
	}
	if jwtCalls != 1 {
		t.Fatalf("jwt fallback must be used once, jwtCalls=%d", jwtCalls)
	}

	// 3. JWT rejection: no cookie, no uid -> 401 from the JWT layer.
	req = httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-summary", nil)
	rec = httptest.NewRecorder()
	auth(h.HandleProxy)(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d", rec.Code)
	}
	if jwtCalls != 2 {
		t.Fatalf("jwt fallback must be called for unauthenticated, jwtCalls=%d", jwtCalls)
	}
}

func TestRelayAdminQueryTokenStripped(t *testing.T) {
	var relayQuery string
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		relayQuery = r.URL.RawQuery
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodGet, "/api/admin/relay/local/usage-users?limit=10&token=SECRET&api_key=SECRET2", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	if strings.Contains(relayQuery, "token") || strings.Contains(relayQuery, "api_key") {
		t.Fatalf("credential query leaked to relay: %q", relayQuery)
	}
	if !strings.Contains(relayQuery, "limit=10") {
		t.Fatalf("legitimate query params lost: %q", relayQuery)
	}
}

func TestRelayAdminCloudWorkerBillingWriteMarker(t *testing.T) {
	var sawMarker bool
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/local/commercial-ops/api/cloud-workers/billing" && r.Method == http.MethodPost {
			sawMarker = r.Header.Get("X-Cats-Relay-Local-Write") == "commercial-ops"
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer relay.Close()
	h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
	h.setRateLimit(1000, 60)
	req := httptest.NewRequest(http.MethodPost, "/api/admin/relay/local/commercial-ops/api/cloud-workers/billing", strings.NewReader(`{"tenant_name":"owned-test","action":"suspend"}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	h.HandleProxy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("commercial write status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !sawMarker {
		t.Fatal("relay did not receive the local commercial write marker")
	}
}

func TestRelayAdminCommercialActionsProxy(t *testing.T) {
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodGet, "/local/commercial-ops/api/actions?uid=116&operation_id=ops-one", ""},
		{http.MethodPost, "/local/commercial-ops/api/actions", `{"uid":116,"preview":true}`},
		{http.MethodPost, "/local/commercial-ops/api/actions/", `{"uid":116,"preview":false,"operation_id":"ops-one"}`},
	} {
		t.Run(tc.method+tc.path+tc.body, func(t *testing.T) {
			calls := 0
			relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				body, _ := io.ReadAll(r.Body)
				expected := httptest.NewRequest(tc.method, tc.path, nil).URL
				if r.Method != tc.method || r.URL.Path != expected.Path || r.URL.Query().Encode() != expected.Query().Encode() || string(body) != tc.body {
					t.Errorf("forwarded %s %s %s", r.Method, r.URL.RequestURI(), body)
				}
				if tc.method == http.MethodPost && r.Header.Get("X-Cats-Relay-Local-Write") != "commercial-ops" {
					t.Error("missing trusted write marker")
				}
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprint(w, `{"ok":true}`)
			}))
			defer relay.Close()
			h := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: relay.URL, allowedUIDs: []int64{38}})
			for _, uid := range []int64{7, 38} {
				req := httptest.NewRequest(tc.method, relayAdminRewritePrefix+tc.path, strings.NewReader(tc.body))
				req = req.WithContext(context.WithValue(req.Context(), uidKey, uid))
				rec := httptest.NewRecorder()
				h.HandleProxy(rec, req)
				want := http.StatusForbidden
				if uid == 38 {
					want = http.StatusOK
				}
				if rec.Code != want {
					t.Fatalf("uid=%d status=%d body=%s", uid, rec.Code, rec.Body.String())
				}
			}
			if calls != 1 {
				t.Fatalf("upstream calls=%d, want 1", calls)
			}
		})
	}
	for _, path := range []string{"/local/commercial-ops/api/actions/delete", "/local/commercial-ops/api/actions-extra"} {
		if relayAdminPathAllowed(path) {
			t.Fatalf("unexpected allowed path: %s", path)
		}
	}
	if relayAdminMethodAllowed(http.MethodDelete, "/local/commercial-ops/api/actions") {
		t.Fatal("DELETE must remain blocked")
	}
}
