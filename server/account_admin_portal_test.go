package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func TestAccountAdminPortalRelayNavigation(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte(`<a class="button-link" href="http://127.0.0.1:26061/local/account-admin" target="_blank" rel="noreferrer">Cats 账号管理</a><a href="/local/">总览</a>`))
	}))
	defer upstream.Close()
	proxy := NewRelayAdminProxyHandler(relayAdminConfig{relayURL: upstream.URL, allowedUIDs: []int64{38}})
	req := httptest.NewRequest(http.MethodGet, relayAdminRewritePrefix+"/local/usage-admin", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	proxy.HandleProxy(rec, req)
	body := rec.Body.String()
	if rec.Code != http.StatusOK || !strings.Contains(body, `href="`+AccountAdminPortalPath+`">Cats 账号管理`) ||
		strings.Count(body, `href="`+ComputeOpsPortalPath+`">算力运营</a>`) != 1 ||
		!strings.Contains(body, `href="`+relayAdminRewritePrefix+`/local/"`) ||
		strings.Contains(body, "127.0.0.1:26061") || strings.Contains(body, `target="_blank"`) {
		t.Fatalf("unexpected embedded navigation: HTTP %d %s", rec.Code, body)
	}
}

type portalComputeStore struct {
	CommercialStore
	CommercialOperationsStore
	store.ComputeOpsReader
	reads  int
	events []types.CommercialOperatorEvent
}

func (s *portalComputeStore) ComputeOpsSnapshot(_ context.Context, start, end, now time.Time) (*store.ComputeSnapshot, error) {
	s.reads++
	return &store.ComputeSnapshot{Overview: store.ComputeOverview{Start: start, End: end, AsOf: now,
		Summary: store.ComputeSummary{ComputeTotals: store.ComputeTotals{Orders: 7}}}}, nil
}

func (s *portalComputeStore) RecordCommercialOperatorEvent(e *types.CommercialOperatorEvent) error {
	s.events = append(s.events, *e)
	return nil
}

func TestAccountAdminPortalAuthorizationAndRoutes(t *testing.T) {
	t.Setenv("OC_ADMIN_USERNAMES", "portal-admin,platform-only,disabled-admin,bot-admin")
	users := accountTestUserLookup{users: map[int64]*types.User{
		38: {ID: 38, Username: "portal-admin", AccountType: types.AccountHuman},
		39: {ID: 39, Username: "relay-only", AccountType: types.AccountHuman},
		40: {ID: 40, Username: "platform-only", AccountType: types.AccountHuman},
		41: {ID: 41, Username: "disabled-admin", State: 1, AccountType: types.AccountHuman},
		42: {ID: 42, Username: "bot-admin", AccountType: types.AccountBot},
	}}
	services := newAccountTestAuthServiceStore()
	compute := &portalComputeStore{}
	admin := NewAccountAdminHandler(users, nil, services, compute)
	proxy := NewRelayAdminProxyHandler(relayAdminConfig{allowedUIDs: []int64{38, 39, 41, 42}})
	portal := proxy.AuthMiddleware(func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		}
	})(proxy.AccountAdminPortal(admin))

	request := func(uid int64, method, path, site, marker, body string) *httptest.ResponseRecorder {
		if !strings.HasPrefix(path, ComputeOpsPortalPath) {
			path = AccountAdminPortalPath + path
		}
		req := httptest.NewRequest(method, "https://app.example"+path, strings.NewReader(body))
		if uid > 0 {
			cookies := httptest.NewRecorder()
			proxy.issueSessionCookie(cookies, uid, true)
			req.AddCookie(cookies.Result().Cookies()[0])
		}
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Sec-Fetch-Site", site)
			req.Header.Set("X-Cats-Account-Admin-Write", marker)
		}
		rec := httptest.NewRecorder()
		portal(rec, req)
		return rec
	}
	for _, tc := range []struct {
		name         string
		uid          int64
		method, path string
		want         int
	}{
		{"anonymous HTML", 0, http.MethodGet, "", http.StatusUnauthorized},
		{"anonymous JSON", 0, http.MethodGet, "/users/list", http.StatusUnauthorized},
		{"Relay only", 39, http.MethodGet, "", http.StatusForbidden},
		{"Cats only", 40, http.MethodGet, "/users/list", http.StatusForbidden},
		{"disabled", 41, http.MethodGet, "/users/list", http.StatusForbidden},
		{"bot", 42, http.MethodGet, "/users/list", http.StatusForbidden},
		{"compute page anonymous", 0, http.MethodGet, ComputeOpsPortalPath, http.StatusUnauthorized},
		{"compute page Relay only", 39, http.MethodGet, ComputeOpsPortalPath, http.StatusForbidden},
		{"compute page Cats only", 40, http.MethodGet, ComputeOpsPortalPath, http.StatusForbidden},
		{"compute page POST", 38, http.MethodPost, ComputeOpsPortalPath, http.StatusMethodNotAllowed},
		{"compute page", 38, http.MethodGet, ComputeOpsPortalPath, http.StatusOK},
		{"nested page", 38, http.MethodGet, ComputeOpsPortalPath + "/unknown", http.StatusNotFound},
		{"compute anonymous", 0, http.MethodGet, "/compute-ops", http.StatusUnauthorized},
		{"compute Relay only", 39, http.MethodGet, "/compute-ops", http.StatusForbidden},
		{"compute Cats only", 40, http.MethodGet, "/compute-ops", http.StatusForbidden},
		{"compute disabled", 41, http.MethodGet, "/compute-ops", http.StatusForbidden},
		{"compute bot", 42, http.MethodGet, "/compute-ops", http.StatusForbidden},
		{"compute POST", 38, http.MethodPost, "/compute-ops", http.StatusMethodNotAllowed},
		{"compute HEAD", 38, http.MethodHead, "/compute-ops", http.StatusMethodNotAllowed},
		{"compute nested", 38, http.MethodGet, "/compute-ops/detail", http.StatusNotFound},
		{"other admin endpoints", 38, http.MethodGet, "/commercial/orders", http.StatusNotFound},
		{"lookup", 38, http.MethodGet, "/users?uid=38", http.StatusOK},
		{"list", 38, http.MethodGet, "/users/list", http.StatusOK},
		{"services", 38, http.MethodGet, "/services", http.StatusOK},
		{"method", 38, http.MethodGet, "/users/state", http.StatusMethodNotAllowed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if rec := request(tc.uid, tc.method, tc.path, "", "", ""); rec.Code != tc.want {
				t.Fatalf("HTTP %d, want %d", rec.Code, tc.want)
			}
		})
	}
	if compute.reads != 0 || len(compute.events) != 0 {
		t.Fatal("rejected requests reached compute handler")
	}
	report := request(38, http.MethodGet, "/compute-ops?view=overview&period=7d", "", "", "")
	if report.Code != http.StatusOK || !strings.Contains(report.Body.String(), `"orders":7`) || report.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected compute report: %d %s", report.Code, report.Body.String())
	}
	if compute.reads != 1 || len(compute.events) != 1 || compute.events[0].Service != "relay-account-admin-38" || compute.events[0].TargetRef != "overview:7d" {
		t.Fatalf("compute read not attributed to portal administrator: %+v", compute.events)
	}
	users.users[38].State = 1
	if rec := request(38, http.MethodGet, "/compute-ops?period=7d", "", "", ""); rec.Code != http.StatusForbidden || len(compute.events) != 1 {
		t.Fatal("disabled administrator obtained a cached compute report")
	}
	users.users[38].State = 0
	page := request(38, http.MethodGet, "", "", "", "")
	if page.Code != http.StatusOK || !strings.Contains(page.Body.String(), `data-admin-base="`+AccountAdminPortalPath+`" data-embedded`) ||
		!strings.Contains(page.Body.String(), `data-admin-tab="compute"`) ||
		!strings.Contains(page.Body.String(), `href="`+relayAdminRewritePrefix+`/local/usage-admin"`) ||
		page.Header().Get("X-Frame-Options") != "SAMEORIGIN" || page.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected portal page: HTTP %d, headers %v", page.Code, page.Header())
	}
	const change = `{"uid":39,"state":1}`
	if rec := request(38, http.MethodPost, "/users/state", "same-site", "1", change); rec.Code != http.StatusForbidden || users.users[39].State != 0 {
		t.Fatal("same-site request changed account state")
	}
	if rec := request(38, http.MethodPost, "/users/state", "same-origin", "", change); rec.Code != http.StatusForbidden || users.users[39].State != 0 {
		t.Fatal("write without marker changed account state")
	}
	if rec := request(38, http.MethodPost, "/users/state", "same-origin", "1", change); rec.Code != http.StatusOK || users.users[39].State != 1 {
		t.Fatalf("same-origin state update failed: HTTP %d", rec.Code)
	}
	if rec := request(38, http.MethodPost, "/services", "same-origin", "1", `{"slug":"fixture-service","scopes":["account.users.read"]}`); rec.Code != http.StatusOK || services.services[1] == nil {
		t.Fatalf("same-origin service creation failed: HTTP %d", rec.Code)
	}
	if rec := request(38, http.MethodPost, "/services/revoke", "same-origin", "1", `{"id":1}`); rec.Code != http.StatusOK || services.services[1].State != 1 {
		t.Fatalf("same-origin service revocation failed: HTTP %d", rec.Code)
	}
}
