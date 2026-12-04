package server

import (
	"bytes"
	"embed"
	"encoding/json"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/openchat/openchat/server/store/types"
)

//go:embed account_admin.html
var accountAdminAssets embed.FS

// AccountAdminHandler serves account operations over the SSH-only routes and
// the explicitly authorized Relay portal routes.
type AccountAdminHandler struct {
	users                    AccountAdminUserLookup
	services                 AccountServiceVerifier
	serviceStore             AccountAdminServiceStore
	commercial               CommercialStore
	cloudWorkerCredits       CloudWorkerCreditAdminStore
	commercialPayments       *CommercialPaymentHandler
	relayAdmin               *RelayAdminClient
	commercialRelaySyncer    *CommercialRelaySyncer
	commercialEnforceEnabled bool
	commercialEnforceUIDs    map[int64]bool
	// cloudWorkerRenewer resumes provider-frozen cloud workers after a paid
	// period is committed (payment fulfillment or operator renewal extension).
	// It reports each instance outcome so the auto-renew run log can show what
	// happened to every bound worker alongside the package extension.
	cloudWorkerRenewer func(uid int64) *types.CloudWorkerRenewReport
	// cloudWorkerCounter counts platform-managed (bound) cloud workers owned
	// by a uid; the internal auto-renew console shows the number so an
	// operator knows a package renewal also renews those instances.
	cloudWorkerCounter func(uid int64) int
	// modelCatalog answers which models a paid plan may sell. It is read from
	// the relay rather than hardcoded so an onboarded model becomes sellable
	// without a deploy. Optional: nil means the catalog cannot be verified.
	modelCatalog *CommercialModelCatalog
}

// SetCommercialModelCatalog wires the relay-backed model catalog used to
// validate official paid plan model sets. Optional so focused tests and
// non-relay deployments keep working; without it an official paid plan save is
// refused rather than validated against a stale list.
func (h *AccountAdminHandler) SetCommercialModelCatalog(catalog *CommercialModelCatalog) {
	if h != nil {
		h.modelCatalog = catalog
	}
}

// SetCloudWorkerCreditAdmin wires the operator-only manual credit grant
// surface. It is optional so focused account-admin tests and non-Postgres
// deployments remain compatible.
func (h *AccountAdminHandler) SetCloudWorkerCreditAdmin(store CloudWorkerCreditAdminStore) {
	if h != nil {
		h.cloudWorkerCredits = store
	}
}

func (h *AccountAdminHandler) SetCommercialPaymentHandler(handler *CommercialPaymentHandler) {
	if h != nil {
		h.commercialPayments = handler
	}
}

func (h *AccountAdminHandler) SetCommercialRelaySyncer(syncer *CommercialRelaySyncer) {
	if h != nil {
		h.commercialRelaySyncer = syncer
	}
}

// SetCloudWorkerRenewer wires the cloud-worker resume hook so an operator
// renewal extension revives frozen workers the same way a paid renewal does.
func (h *AccountAdminHandler) SetCloudWorkerRenewer(renew func(uid int64) *types.CloudWorkerRenewReport) {
	if h != nil {
		h.cloudWorkerRenewer = renew
	}
}

// SetCloudWorkerCounter wires the bound-worker counter surfaced next to the
// auto-renew switch in the internal console.
func (h *AccountAdminHandler) SetCloudWorkerCounter(count func(uid int64) int) {
	if h != nil {
		h.cloudWorkerCounter = count
	}
}

type AccountAdminUserLookup interface {
	AccountUserLookup
	GetUserByUsername(username string) (*types.User, error)
	GetUserByEmail(email string) (*types.User, error)
	ListAdminUsers(query string, accountType types.AccountType, limit, offset int) ([]*types.User, error)
	CountAdminUsers(query string, accountType types.AccountType) (int, error)
	SearchUsers(query string, limit int) ([]*types.User, error)
	UpdateUserState(uid int64, state int) error
}

type AccountAdminBotLookup interface {
	GetBotConfig(uid int64) (*types.BotConfig, error)
}

type AccountAdminServiceStore interface {
	CreateAuthService(service *types.AuthService) (int64, error)
	ListAuthServices() ([]*types.AuthService, error)
	RevokeAuthService(id int64) error
}

func NewAccountAdminHandler(users AccountAdminUserLookup, services AccountServiceVerifier, serviceStore AccountAdminServiceStore, commercial ...CommercialStore) *AccountAdminHandler {
	var commercialStore CommercialStore
	if len(commercial) > 0 {
		commercialStore = commercial[0]
	}
	return &AccountAdminHandler{users: users, services: services, serviceStore: serviceStore, commercial: commercialStore}
}

func (h *AccountAdminHandler) SetCommercialRelayAdmin(client *RelayAdminClient, enforceEnabled bool, enforceUIDs ...map[int64]bool) {
	if h == nil {
		return
	}
	h.relayAdmin = client
	h.commercialEnforceEnabled = enforceEnabled
	h.commercialEnforceUIDs = map[int64]bool{}
	if len(enforceUIDs) > 0 {
		for uid, enabled := range enforceUIDs[0] {
			if uid > 0 && enabled {
				h.commercialEnforceUIDs[uid] = true
			}
		}
	}
}

func (h *AccountAdminHandler) HandlePage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if !h.requireAccountAdminAccess(w, r) {
		return
	}

	body, err := accountAdminAssets.ReadFile("account_admin.html")
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "admin page unavailable"})
		return
	}
	if isAccountAdminPortal(r) {
		body = bytes.Replace(body, []byte(`<body data-admin-base="/local/account-admin">`),
			[]byte(`<body data-admin-base="`+AccountAdminPortalPath+`" data-embedded>`), 1)
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	w.Write(body)
}

func (h *AccountAdminHandler) HandleUserLookup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if !h.requireAccountAdminAccess(w, r) {
		return
	}

	uid, err := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("uid")), 10, 64)
	if err != nil || uid <= 0 {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid uid"})
		return
	}

	user, err := h.users.GetUser(uid)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}
	if user == nil {
		writeAccountAdminJSON(w, http.StatusNotFound, map[string]string{"error": "user not found"})
		return
	}

	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{
		"user": h.accountAdminUserPayload(user),
	})
}

func (h *AccountAdminHandler) HandleUserList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if !h.requireAccountAdminAccess(w, r) {
		return
	}

	page := parseAccountAdminPositiveInt(r.URL.Query().Get("page"), 1)
	pageSize := parseAccountAdminPositiveInt(r.URL.Query().Get("page_size"), 20)
	if pageSize > 100 {
		pageSize = 100
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	accountType, ok := parseAccountAdminAccountType(r.URL.Query().Get("account_type"))
	if !ok {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported account type"})
		return
	}
	offset := (page - 1) * pageSize

	users, err := h.users.ListAdminUsers(query, accountType, pageSize, offset)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}
	count, err := h.users.CountAdminUsers(query, accountType)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}
	payload := make([]accountUserResponse, 0, len(users))
	for _, user := range users {
		payload = append(payload, h.accountAdminUserPayload(user))
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{
		"users":        payload,
		"count":        count,
		"page":         page,
		"page_size":    pageSize,
		"total_page":   accountAdminTotalPages(count, pageSize),
		"query":        query,
		"account_type": string(accountType),
	})
}

func (h *AccountAdminHandler) HandleUserSearch(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if !h.requireLocal(w, r) {
		return
	}

	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "empty query"})
		return
	}

	users, err := h.searchUsers(query)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}

	payload := make([]accountUserResponse, 0, len(users))
	for _, user := range users {
		payload = append(payload, h.accountAdminUserPayload(user))
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{
		"users": payload,
		"count": len(payload),
	})
}

func (h *AccountAdminHandler) HandleUserState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if !h.requireAccountAdminAccess(w, r) {
		return
	}

	var req struct {
		UID   int64 `json:"uid"`
		State int   `json:"state"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.UID <= 0 {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid user state request"})
		return
	}
	if req.State != 0 && req.State != 1 {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported user state"})
		return
	}
	user, err := h.users.GetUser(req.UID)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}
	if user == nil {
		writeAccountAdminJSON(w, http.StatusNotFound, map[string]string{"error": "user not found"})
		return
	}
	if err := h.users.UpdateUserState(req.UID, req.State); err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to update user state"})
		return
	}
	user.State = req.State
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{
		"ok":   true,
		"user": h.accountAdminUserPayload(user),
	})
}

func (h *AccountAdminHandler) accountAdminUserPayload(user *types.User) accountUserResponse {
	resp := accountUserPayload(user)
	if h == nil || user == nil || user.AccountType != types.AccountBot {
		return resp
	}
	bots, ok := h.users.(AccountAdminBotLookup)
	if !ok {
		return resp
	}
	config, err := bots.GetBotConfig(user.ID)
	if err != nil || config == nil || config.OwnerID <= 0 {
		return resp
	}
	resp.Owner = &accountUserOwner{UID: config.OwnerID}
	owner, err := h.users.GetUser(config.OwnerID)
	if err != nil || owner == nil {
		return resp
	}
	resp.Owner.Username = owner.Username
	resp.Owner.DisplayName = owner.DisplayName
	return resp
}

func (h *AccountAdminHandler) searchUsers(query string) ([]*types.User, error) {
	const limit = 20

	seen := map[int64]bool{}
	var out []*types.User
	add := func(user *types.User) {
		if user == nil || seen[user.ID] {
			return
		}
		seen[user.ID] = true
		out = append(out, user)
	}

	if uid, err := strconv.ParseInt(query, 10, 64); err == nil && uid > 0 {
		user, err := h.users.GetUser(uid)
		if err != nil {
			return nil, err
		}
		add(user)
		return out, nil
	}

	if strings.Contains(query, "@") {
		user, err := h.users.GetUserByEmail(query)
		if err != nil {
			return nil, err
		}
		add(user)
	}

	user, err := h.users.GetUserByUsername(query)
	if err != nil {
		return nil, err
	}
	add(user)

	matches, err := h.users.SearchUsers(query, limit)
	if err != nil {
		return nil, err
	}
	for _, match := range matches {
		if match == nil || seen[match.ID] {
			continue
		}
		full, err := h.users.GetUser(match.ID)
		if err != nil {
			return nil, err
		}
		add(full)
		if len(out) >= limit {
			break
		}
	}
	return out, nil
}

func parseAccountAdminPositiveInt(raw string, fallback int) int {
	value, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || value <= 0 {
		return fallback
	}
	return value
}

func parseAccountAdminAccountType(raw string) (types.AccountType, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "all":
		return "", true
	case string(types.AccountHuman):
		return types.AccountHuman, true
	case string(types.AccountBot):
		return types.AccountBot, true
	default:
		return "", false
	}
}

func accountAdminTotalPages(count, pageSize int) int {
	if count <= 0 || pageSize <= 0 {
		return 0
	}
	return (count + pageSize - 1) / pageSize
}

func (h *AccountAdminHandler) HandleServices(w http.ResponseWriter, r *http.Request) {
	if !h.requireAccountAdminAccess(w, r) {
		return
	}
	if h.serviceStore == nil {
		writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "auth service store unavailable"})
		return
	}

	switch r.Method {
	case http.MethodGet:
		h.handleListServices(w, r)
	case http.MethodPost:
		h.handleCreateService(w, r)
	default:
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func (h *AccountAdminHandler) HandleRevokeService(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if !h.requireAccountAdminAccess(w, r) {
		return
	}
	if h.serviceStore == nil {
		writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "auth service store unavailable"})
		return
	}

	var req struct {
		ID int64 `json:"id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ID <= 0 {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid service id"})
		return
	}
	if err := h.serviceStore.RevokeAuthService(req.ID); err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to revoke service"})
		return
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"ok": true})
}

func (h *AccountAdminHandler) handleListServices(w http.ResponseWriter, _ *http.Request) {
	services, err := h.serviceStore.ListAuthServices()
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list services"})
		return
	}
	if services == nil {
		services = []*types.AuthService{}
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"services": services})
}

func (h *AccountAdminHandler) handleCreateService(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Slug   string   `json:"slug"`
		Name   string   `json:"name"`
		Scopes []string `json:"scopes"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}

	slug := normalizeAuthServiceSlug(req.Slug)
	if slug == "" {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid slug"})
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = slug
	}
	scopes := normalizeAuthServiceScopes(req.Scopes)
	token, tokenPrefix, tokenHash, err := GenerateAccountServiceToken()
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to generate token"})
		return
	}

	id, err := h.serviceStore.CreateAuthService(&types.AuthService{
		Slug:        slug,
		Name:        name,
		TokenPrefix: tokenPrefix,
		TokenHash:   tokenHash,
		Scopes:      scopes,
		State:       0,
	})
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to create service"})
		return
	}

	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{
		"ok": true,
		"service": map[string]interface{}{
			"id":           id,
			"slug":         slug,
			"name":         name,
			"token_prefix": tokenPrefix,
			"scopes":       scopes,
			"state":        0,
		},
		"token": token,
	})
}

func (h *AccountAdminHandler) requireAccountAdminAccess(w http.ResponseWriter, r *http.Request) bool {
	return isAccountAdminPortal(r) || h.requireLocal(w, r)
}

func (h *AccountAdminHandler) requireLocal(w http.ResponseWriter, r *http.Request) bool {
	if isLocalAdminRequest(r) {
		return true
	}
	writeAccountAdminJSON(w, http.StatusForbidden, map[string]string{"error": "local access only"})
	return false
}

func isLocalAdminRequest(r *http.Request) bool {
	if !isLocalAdminAddress(r.RemoteAddr) {
		return false
	}
	for _, raw := range forwardedAdminAddresses(r) {
		if !isLocalAdminAddress(raw) {
			return false
		}
	}
	return true
}

func isLocalAdminAddress(raw string) bool {
	host, _, err := net.SplitHostPort(strings.TrimSpace(raw))
	if err != nil {
		host = raw
	}
	host = strings.Trim(strings.TrimSpace(host), `"[]`)
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	// SSH tunnels and Docker host port forwarding commonly appear as loopback
	// or a private bridge address inside the container. Public clients are not
	// accepted here, and the route is not exposed by public nginx config.
	return ip.IsLoopback() || ip.IsPrivate()
}

func forwardedAdminAddresses(r *http.Request) []string {
	var out []string
	for _, item := range strings.Split(r.Header.Get("X-Forwarded-For"), ",") {
		item = strings.TrimSpace(item)
		if item != "" {
			out = append(out, item)
		}
	}
	if realIP := strings.TrimSpace(r.Header.Get("X-Real-IP")); realIP != "" {
		out = append(out, realIP)
	}
	for _, forwarded := range r.Header.Values("Forwarded") {
		for _, section := range strings.Split(forwarded, ",") {
			for _, part := range strings.Split(section, ";") {
				key, value, ok := strings.Cut(strings.TrimSpace(part), "=")
				if ok && strings.EqualFold(key, "for") {
					out = append(out, strings.TrimSpace(value))
				}
			}
		}
	}
	return out
}

var authServiceSlugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]$`)

func normalizeAuthServiceSlug(slug string) string {
	slug = strings.ToLower(strings.TrimSpace(slug))
	if !authServiceSlugPattern.MatchString(slug) {
		return ""
	}
	return slug
}

func normalizeAuthServiceScopes(scopes []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, scope := range scopes {
		scope = strings.ToLower(strings.TrimSpace(scope))
		if scope == "" || seen[scope] {
			continue
		}
		seen[scope] = true
		out = append(out, scope)
	}
	return out
}

func writeAccountAdminJSON(w http.ResponseWriter, status int, data interface{}) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}
