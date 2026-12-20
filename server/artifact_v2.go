package server

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const (
	defaultArtifactV2AppDomain     = "app.catsco.fun"
	artifactV2InternalSecretHeader = "X-Internal-Secret"
	artifactV2HandoffPrefix        = "catsco-handoff-v1:"
	artifactV2HandoffTTL           = 30 * time.Second
)

// ArtifactV2Config configures the opt-in thin adapter connecting legacy
// cats-company with the standalone catsco-artifacts V2 service.
// It stays completely inactive unless BaseURL (CATSCO_ARTIFACT_V2_URL) is set.
type ArtifactV2Config struct {
	BaseURL               string
	AppDomain             string
	HandoffSecret         string
	InternalSecret        string
	GrantSecret           string
	AllowInsecureRedirect bool
}

// ArtifactV2ConfigFromEnv loads the Artifact V2 adapter configuration from
// environment variables. When CATSCO_ARTIFACT_V2_URL is empty, Enabled() is false.
func ArtifactV2ConfigFromEnv() ArtifactV2Config {
	appDomain := normalizeArtifactV2Domain(os.Getenv("CATSCO_ARTIFACT_V2_APP_DOMAIN"))
	if appDomain == "" {
		appDomain = defaultArtifactV2AppDomain
	}
	allowInsecure := strings.TrimSpace(os.Getenv("CATSCO_ARTIFACT_V2_INSECURE")) == "1" ||
		strings.EqualFold(strings.TrimSpace(os.Getenv("CATSCO_ARTIFACT_V2_APP_SCHEME")), "http")

	return ArtifactV2Config{
		BaseURL:               strings.TrimRight(strings.TrimSpace(os.Getenv("CATSCO_ARTIFACT_V2_URL")), "/"),
		AppDomain:             appDomain,
		HandoffSecret:         strings.TrimSpace(os.Getenv("CATSCO_ARTIFACT_V2_HANDOFF_SECRET")),
		InternalSecret:        strings.TrimSpace(os.Getenv("CATSCO_ARTIFACT_V2_INTERNAL_SECRET")),
		GrantSecret:           strings.TrimSpace(os.Getenv("CATSCO_ARTIFACT_V2_GRANT_SECRET")),
		AllowInsecureRedirect: allowInsecure,
	}
}

// Enabled reports whether CATSCO_ARTIFACT_V2_URL is configured to a valid HTTP(S) URL.
func (c ArtifactV2Config) Enabled() bool {
	if strings.TrimSpace(c.BaseURL) == "" {
		return false
	}
	u, err := url.Parse(c.BaseURL)
	if err != nil {
		return false
	}
	return (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

func (c ArtifactV2Config) normalizedAppDomain() string {
	if d := normalizeArtifactV2Domain(c.AppDomain); d != "" {
		return d
	}
	return defaultArtifactV2AppDomain
}

func (c ArtifactV2Config) effectiveGrantSecret() []byte {
	for _, s := range []string{c.GrantSecret, c.InternalSecret, c.HandoffSecret} {
		if trimmed := strings.TrimSpace(s); trimmed != "" {
			return []byte(trimmed)
		}
	}
	return jwtSecret
}

func normalizeArtifactV2Domain(raw string) string {
	return strings.Trim(strings.ToLower(strings.TrimSpace(raw)), ".")
}

// ArtifactV2Handler serves the strictly opt-in thin adapter endpoints for
// catsco-artifacts V2: auth verification, cross-domain silent handoff,
// minimal HTML session grant authorization, visible message injection,
// and sidebar app listing/resolution.
type ArtifactV2Handler struct {
	cfg           ArtifactV2Config
	db            store.Store
	hub           *Hub
	conversations *ConversationHandler
	httpClient    *http.Client
	now           func() time.Time
}

// NewArtifactV2Handler constructs an ArtifactV2Handler with explicit configuration.
func NewArtifactV2Handler(cfg ArtifactV2Config, db store.Store, hub *Hub, conversations *ConversationHandler) *ArtifactV2Handler {
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	cfg.AppDomain = cfg.normalizedAppDomain()
	return &ArtifactV2Handler{
		cfg:           cfg,
		db:            db,
		hub:           hub,
		conversations: conversations,
		httpClient:    &http.Client{Timeout: 10 * time.Second},
		now:           func() time.Time { return time.Now().UTC() },
	}
}

// NewArtifactV2HandlerFromEnv constructs an ArtifactV2Handler from environment variables.
func NewArtifactV2HandlerFromEnv(db store.Store, hub *Hub, conversations *ConversationHandler) *ArtifactV2Handler {
	return NewArtifactV2Handler(ArtifactV2ConfigFromEnv(), db, hub, conversations)
}

// Enabled reports whether the Artifact V2 thin adapter is active.
func (h *ArtifactV2Handler) Enabled() bool {
	return h != nil && h.cfg.Enabled()
}

// RegisterRoutes mounts the Artifact V2 adapter routes on mux.
// When the adapter is disabled, zero routes are registered.
func (h *ArtifactV2Handler) RegisterRoutes(mux *http.ServeMux) {
	if !h.Enabled() || mux == nil {
		return
	}
	mux.HandleFunc("POST /internal/auth/verify", h.HandleInternalAuthVerify)
	mux.HandleFunc("GET /auth/artifact-handoff", h.HandleArtifactHandoff)
	mux.HandleFunc("GET /oauth/artifact-grant", h.HandleArtifactGrantPage)
	mux.HandleFunc("POST /oauth/artifact-grant", h.HandleArtifactGrantSubmit)
	mux.HandleFunc("POST /v1/external/sessions/{topic}/messages", h.HandleExternalSessionMessage)
	mux.HandleFunc("POST /v1/external/sessions/inject", h.HandleExternalSessionMessage)
	mux.HandleFunc("GET /api/v1/artifact-v2/apps", h.HandleListApps)
	mux.HandleFunc("POST /api/v1/artifact-v2/apps/{id}/open-binding", h.HandleCreateOpenBinding)
	mux.HandleFunc("GET /api/v1/artifact-v2/apps/{id}/grant-context", h.HandleGetGrantContext)
	mux.HandleFunc("PUT /api/v1/artifact-v2/apps/{id}/grant", h.HandlePutGrant)
	mux.HandleFunc("PATCH /api/v1/artifact-v2/apps/{id}/grant/{grantID}", h.HandlePatchGrant)
	mux.HandleFunc("DELETE /api/v1/artifact-v2/apps/{id}/grant/{grantID}", h.HandleDeleteGrant)
}

type artifactV2VerifyResponse struct {
	Authenticated bool   `json:"authenticated"`
	UserID        string `json:"user_id,omitempty"`
	DisplayName   string `json:"display_name,omitempty"`
	IsFriend      bool   `json:"is_friend,omitempty"`
}

// HandleInternalAuthVerify resolves Visitor identity (from user JWT or
// catsco_artifact_id cookie) and optional friendship status against
// friend_of_owner. It also supports user_id + friend_of_owner friend-only
// lookup for PAT and app-session callers from catsco-artifacts.
func (h *ArtifactV2Handler) HandleInternalAuthVerify(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.Enabled() || h.db == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_v2_unavailable"})
		return
	}
	if h.cfg.InternalSecret == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_v2_internal_secret_unconfigured"})
		return
	}

	if !h.verifyInternalSecret(r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return
	}

	userIDParam := strings.TrimSpace(r.URL.Query().Get("user_id"))
	friendOfOwner := strings.TrimSpace(r.URL.Query().Get("friend_of_owner"))

	if r.Body != nil {
		var body struct {
			UserID        string `json:"user_id"`
			FriendOfOwner string `json:"friend_of_owner"`
		}
		decErr := json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&body)
		if decErr == nil {
			if userIDParam == "" {
				userIDParam = strings.TrimSpace(body.UserID)
			}
			if friendOfOwner == "" {
				friendOfOwner = strings.TrimSpace(body.FriendOfOwner)
			}
		}
	}

	var user *types.User
	if token := extractArtifactV2Bearer(r); token != "" {
		if claims, err := ParseToken(token); err == nil && claims != nil {
			if active, status, _ := activeUserByID(claims.UID, h.db.GetUser); status == 0 && active != nil {
				user = active
			}
		}
		// Explicit Bearer token was supplied: do not fall back to cookie or user_id
		// if the Bearer token itself was invalid.
		if user == nil {
			writeJSON(w, http.StatusOK, artifactV2VerifyResponse{Authenticated: false})
			return
		}
	}

	if user == nil {
		if _, err := r.Cookie(artifactIdentityCookieName); err == nil {
			if uid, _, _, ok := readArtifactIdentityCookie(r); ok {
				if active, status, _ := activeUserByID(uid, h.db.GetUser); status == 0 && active != nil {
					user = active
				}
			}
			if user == nil {
				writeJSON(w, http.StatusOK, artifactV2VerifyResponse{Authenticated: false})
				return
			}
		}
	}

	// Friend-only lookup for PAT / app-session callers requires friend_of_owner
	// so bare user_id cannot spoof identity without an explicit friend check.
	if user == nil && userIDParam != "" && friendOfOwner != "" {
		if uid, err := strconv.ParseInt(userIDParam, 10, 64); err == nil && uid > 0 {
			if active, status, _ := activeUserByID(uid, h.db.GetUser); status == 0 && active != nil {
				user = active
			}
		}
	}

	if user == nil {
		writeJSON(w, http.StatusOK, artifactV2VerifyResponse{Authenticated: false})
		return
	}

	isFriend := false
	if friendOfOwner != "" {
		if ownerUID, err := strconv.ParseInt(friendOfOwner, 10, 64); err == nil && ownerUID > 0 {
			if ownerUID == user.ID {
				isFriend = true
			} else if areFriends, err := h.db.AreFriends(user.ID, ownerUID); err == nil && areFriends {
				isFriend = true
			}
		}
	}

	writeJSON(w, http.StatusOK, artifactV2VerifyResponse{
		Authenticated: true,
		UserID:        strconv.FormatInt(user.ID, 10),
		DisplayName:   artifactV2DisplayName(user),
		IsFriend:      isFriend,
	})
}

func (h *ArtifactV2Handler) verifyInternalSecret(r *http.Request) bool {
	expected := h.cfg.InternalSecret
	if expected == "" {
		return false
	}
	provided := strings.TrimSpace(r.Header.Get(artifactV2InternalSecretHeader))
	return provided != "" && constantTimeEqualString(provided, expected)
}

func constantTimeEqualString(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

func extractArtifactV2Bearer(r *http.Request) string {
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authz) > 7 && strings.EqualFold(authz[:7], "Bearer ") {
		return strings.TrimSpace(authz[7:])
	}
	return ""
}

func artifactV2DisplayName(u *types.User) string {
	if u == nil {
		return ""
	}
	return firstNonEmpty(strings.TrimSpace(u.DisplayName), strings.TrimSpace(u.Username))
}

func computeArtifactV2MAC(secret []byte, prefix, payloadB64 string) []byte {
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(prefix))
	_, _ = mac.Write([]byte(payloadB64))
	return mac.Sum(nil)
}

func isValidArtifactV2Ref(id string) bool {
	if len(id) == 0 || len(id) > 128 || id == "." || id == ".." {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if c <= 0x20 || c >= 0x7f || c == '/' || c == '\\' || c == '?' || c == '#' || c == '%' {
			return false
		}
	}
	return true
}

func (h *ArtifactV2Handler) authenticateHumanBearer(r *http.Request) (*types.User, int, string) {
	if h == nil || h.db == nil || r == nil {
		return nil, http.StatusUnauthorized, "unauthorized"
	}
	token := extractArtifactV2Bearer(r)
	if token == "" {
		return nil, http.StatusUnauthorized, "unauthorized"
	}
	claims, err := ParseToken(token)
	if err != nil || claims == nil {
		return nil, http.StatusUnauthorized, "unauthorized"
	}
	active, status, errMsg := activeUserByID(claims.UID, h.db.GetUser)
	if status != 0 || active == nil {
		if status == 0 {
			return nil, http.StatusUnauthorized, "unauthorized"
		}
		return nil, status, errMsg
	}
	if active.AccountType != types.AccountHuman {
		return nil, http.StatusForbidden, "human_account_required"
	}
	return active, 0, ""
}

func (h *ArtifactV2Handler) authenticateUserFromRequest(r *http.Request) *types.User {
	if h == nil || h.db == nil || r == nil {
		return nil
	}
	if token := extractArtifactV2Bearer(r); token != "" {
		claims, err := ParseToken(token)
		if err != nil || claims == nil {
			return nil
		}
		active, status, _ := activeUserByID(claims.UID, h.db.GetUser)
		if status != 0 {
			return nil
		}
		return active
	}
	if uid, _, _, ok := readArtifactIdentityCookie(r); ok {
		active, status, _ := activeUserByID(uid, h.db.GetUser)
		if status != 0 {
			return nil
		}
		return active
	}
	return nil
}

func (h *ArtifactV2Handler) issueIdentityCookie(w http.ResponseWriter, r *http.Request, user *types.User) {
	if !h.Enabled() || user == nil || user.ID <= 0 {
		return
	}
	issueArtifactIdentityCookieForHost(
		w,
		r,
		artifactIdentityDefaultDomains,
		artifactIdentityDefaultTTL,
		!h.cfg.AllowInsecureRedirect,
		true,
		user.ID,
		user.Username,
	)
}

func (h *ArtifactV2Handler) attachUpstreamIdentityCookie(upReq *http.Request, user *types.User) {
	if upReq == nil || user == nil || user.ID <= 0 {
		return
	}
	cookieVal := formatArtifactIdentityCookieValue(user.ID, h.now().UTC().Add(time.Minute), user.Username)
	upReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: cookieVal})
}

type artifactV2HandoffClaims struct {
	UserID      string `json:"user_id"`
	DisplayName string `json:"display_name,omitempty"`
	Slug        string `json:"slug"`
	Nonce       string `json:"nonce"`
	Exp         int64  `json:"exp"`
}

// HandleArtifactHandoff authenticates a signed-in .cc/.cn user, validates the
// redirect target against *.<app-domain>, mints a 30s catsco-handoff-v1 signed
// handoff_code, and 302-redirects to /__catsco_auth on the target subdomain.
func (h *ArtifactV2Handler) HandleArtifactHandoff(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.Enabled() || h.db == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_v2_unavailable"})
		return
	}
	if h.cfg.HandoffSecret == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_v2_handoff_unconfigured"})
		return
	}

	targetURL, slug, ok := h.parseAppRedirectURL(r.URL.Query().Get("redirect"))
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_redirect"})
		return
	}

	user := h.authenticateUserFromRequest(r)
	if user == nil {
		if isArtifactV2BrowserRequest(r) {
			http.Redirect(w, r, "/login?next="+url.QueryEscape(r.URL.RequestURI()), http.StatusFound)
			return
		}
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	code, err := h.mintHandoffCode(strconv.FormatInt(user.ID, 10), artifactV2DisplayName(user), slug)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "handoff_mint_failed"})
		return
	}

	var nextPath string
	if targetURL.Path == "/__catsco_auth" {
		nextPath = sanitizeArtifactV2NextPath(targetURL.Query().Get("next"))
	} else {
		rawNext := targetURL.EscapedPath()
		if rawNext == "" {
			rawNext = "/"
		}
		if targetURL.RawQuery != "" {
			rawNext += "?" + targetURL.RawQuery
		}
		nextPath = sanitizeArtifactV2NextPath(rawNext)
	}

	q := url.Values{}
	q.Set("code", code)
	if nextPath != "/" {
		q.Set("next", nextPath)
	}
	callback := fmt.Sprintf("%s://%s/__catsco_auth?%s", targetURL.Scheme, targetURL.Host, q.Encode())
	http.Redirect(w, r, callback, http.StatusFound)
}

func (h *ArtifactV2Handler) mintHandoffCode(userID, displayName, slug string) (string, error) {
	userID = strings.TrimSpace(userID)
	slug = strings.ToLower(strings.TrimSpace(slug))
	if userID == "" || slug == "" {
		return "", errors.New("user_id and slug are required")
	}
	nonceBytes := make([]byte, 16)
	if _, err := rand.Read(nonceBytes); err != nil {
		return "", fmt.Errorf("generate handoff nonce: %w", err)
	}
	claims := artifactV2HandoffClaims{
		UserID:      userID,
		DisplayName: strings.TrimSpace(displayName),
		Slug:        slug,
		Nonce:       hex.EncodeToString(nonceBytes),
		Exp:         h.now().UTC().Add(artifactV2HandoffTTL).Unix(),
	}
	raw, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	payloadB64 := base64.RawURLEncoding.EncodeToString(raw)
	sig := computeArtifactV2MAC([]byte(h.cfg.HandoffSecret), artifactV2HandoffPrefix, payloadB64)
	return payloadB64 + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

func (h *ArtifactV2Handler) parseAppRedirectURL(raw string) (*url.URL, string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.ContainsAny(trimmed, "\r\n") {
		return nil, "", false
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Opaque != "" || u.User != nil || u.Host == "" {
		return nil, "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && !(scheme == "http" && h.cfg.AllowInsecureRedirect) {
		return nil, "", false
	}
	hostname := strings.ToLower(u.Hostname())
	appDomain := h.cfg.normalizedAppDomain()
	suffix := "." + appDomain
	if !strings.HasSuffix(hostname, suffix) {
		return nil, "", false
	}
	slug := strings.TrimSuffix(hostname, suffix)
	if !isValidArtifactV2Slug(slug) {
		return nil, "", false
	}
	u.Scheme = scheme
	return u, slug, true
}

func isValidArtifactV2Slug(slug string) bool {
	if len(slug) == 0 || len(slug) > 63 {
		return false
	}
	for i := 0; i < len(slug); i++ {
		c := slug[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
		if !isAlphaNum && c != '-' {
			return false
		}
		if (i == 0 || i == len(slug)-1) && c == '-' {
			return false
		}
	}
	return true
}

func sanitizeArtifactV2NextPath(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || !strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, "//") || strings.ContainsAny(trimmed, "\r\n\\") {
		return "/"
	}
	if strings.HasPrefix(trimmed, "/__catsco_auth") {
		return "/"
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme != "" || u.Host != "" {
		return "/"
	}
	return trimmed
}

func isArtifactV2BrowserRequest(r *http.Request) bool {
	if r == nil || r.Method != http.MethodGet {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Requested-With")), "XMLHttpRequest") {
		return false
	}
	accept := strings.ToLower(r.Header.Get("Accept"))
	return strings.Contains(accept, "text/html") || strings.Contains(accept, "application/xhtml")
}
