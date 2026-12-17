package server

import (
	"context"
	"mime"
	"net/http"
	"strconv"

	"github.com/openchat/openchat/server/store/types"
)

const AccountAdminPortalPath = relayAdminRewritePrefix + "/account-admin"
const ComputeOpsPortalPath = relayAdminRewritePrefix + "/compute-ops"

type accountAdminPortalKey struct{}

func isAccountAdminPortal(r *http.Request) bool {
	allowed, _ := r.Context().Value(accountAdminPortalKey{}).(bool)
	return allowed
}

// AccountAdminPortal serves the account console inside the Relay panel. The
// Relay session identifies the user, while current Cats admin permissions are
// checked on every request, including requests using a previously issued cookie.
func (h *RelayAdminProxyHandler) AccountAdminPortal(admin *AccountAdminHandler) http.HandlerFunc {
	// Keep one snapshot cache per portal, shared across authenticated requests.
	opsStore, _ := admin.commercial.(CommercialOperationsStore)
	ops := NewCommercialOpsHandler(admin, nil, opsStore)
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		uid := UIDFromContext(r.Context())
		if uid <= 0 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		if !h.config.allows(uid) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "需要 Relay 管理员权限"})
			return
		}

		var handler http.HandlerFunc
		var read, write bool
		switch r.URL.Path {
		case AccountAdminPortalPath, AccountAdminPortalPath + "/", ComputeOpsPortalPath:
			handler, read = admin.HandlePage, true
		case AccountAdminPortalPath + "/compute-ops":
			handler, read = func(w http.ResponseWriter, r *http.Request) {
				ops.serveComputeOps(w, r, "relay-account-admin-"+strconv.FormatInt(uid, 10))
			}, true
		case AccountAdminPortalPath + "/users":
			handler, read = admin.HandleUserLookup, true
		case AccountAdminPortalPath + "/users/list":
			handler, read = admin.HandleUserList, true
		case AccountAdminPortalPath + "/users/state":
			handler, write = admin.HandleUserState, true
		case AccountAdminPortalPath + "/services":
			handler, read, write = admin.HandleServices, true, true
		case AccountAdminPortalPath + "/services/revoke":
			handler, write = admin.HandleRevokeService, true
		default:
			http.NotFound(w, r)
			return
		}
		isWrite := r.Method == http.MethodPost
		if !(r.Method == http.MethodGet && read || isWrite && write) {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		if ok, retryAfter := h.allow(uid, r.RemoteAddr, isWrite); !ok {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
			return
		}
		user, status, message := activeUserByID(uid, admin.users.GetUser)
		if status != 0 {
			writeJSON(w, status, map[string]string{"error": message})
			return
		}
		if user.AccountType != types.AccountHuman || !isAdminUsername(user.Username) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "需要 Cats 平台管理员权限"})
			return
		}
		if isWrite {
			mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if err != nil || mediaType != "application/json" || r.Header.Get("Sec-Fetch-Site") != "same-origin" || r.Header.Get("X-Cats-Account-Admin-Write") != "1" {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "需要从账号管理页面提交"})
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
		}
		ctx := context.WithValue(r.Context(), accountAdminPortalKey{}, true)
		handler(w, r.WithContext(ctx))
	}
}
