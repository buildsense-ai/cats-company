package server

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const (
	defaultArtifactV2AppDomain = "app.catsco.fun"
	artifactV2HandoffPrefix    = "catsco-handoff-v1:"
	artifactV2HandoffTTL       = 30 * time.Second
	artifactV2GrantPrefix      = "catsco-grant-v1:"
	artifactV2GrantTokenVer    = "cgt1"
	artifactV2CSRFPrefix       = "catsco-grant-csrf-v1:"
	artifactV2CSRFTTL          = 15 * time.Minute
	artifactV2MaxInjectRunes   = 16000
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
// minimal HTML session grant authorization, and visible message injection.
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
	mux.HandleFunc("GET /internal/auth/verify", h.HandleInternalAuthVerify)
	mux.HandleFunc("GET /auth/artifact-handoff", h.HandleArtifactHandoff)
	mux.HandleFunc("GET /oauth/artifact-grant", h.HandleArtifactGrantPage)
	mux.HandleFunc("POST /oauth/artifact-grant", h.HandleArtifactGrantSubmit)
	mux.HandleFunc("POST /v1/external/sessions/{topic}/messages", h.HandleExternalSessionMessage)
	mux.HandleFunc("POST /v1/external/sessions/inject", h.HandleExternalSessionMessage)
	mux.HandleFunc("GET /api/v1/artifact-v2/apps", h.HandleListApps)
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

	okSecret, bearerWasSecret := h.verifyInternalSecret(r)
	if !okSecret {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return
	}

	userIDParam := strings.TrimSpace(r.URL.Query().Get("user_id"))
	friendOfOwner := strings.TrimSpace(r.URL.Query().Get("friend_of_owner"))

	if r.Method == http.MethodPost && r.Body != nil {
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
	if !bearerWasSecret {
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
	}

	if user == nil {
		if _, err := r.Cookie(artifactIdentityCookieName); err == nil {
			if uid, _, _, ok := (ArtifactIdentityConfig{}).readCookie(r); ok {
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

	if user == nil && userIDParam != "" {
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

func (h *ArtifactV2Handler) verifyInternalSecret(r *http.Request) (ok bool, bearerWasSecret bool) {
	expected := h.cfg.InternalSecret
	if expected == "" {
		return false, false
	}
	for _, header := range []string{"X-Artifact-V2-Secret", "X-Internal-Secret", "X-Internal-Token"} {
		if provided := strings.TrimSpace(r.Header.Get(header)); provided != "" {
			return constantTimeEqualString(provided, expected), false
		}
	}
	if bearer := extractArtifactV2Bearer(r); bearer != "" && constantTimeEqualString(bearer, expected) {
		return true, true
	}
	return false, false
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
	if uid, _, _, ok := (ArtifactIdentityConfig{}).readCookie(r); ok {
		active, status, _ := activeUserByID(uid, h.db.GetUser)
		if status != 0 {
			return nil
		}
		return active
	}
	return nil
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
	mac := hmac.New(sha256.New, []byte(h.cfg.HandoffSecret))
	_, _ = mac.Write([]byte(artifactV2HandoffPrefix))
	_, _ = mac.Write([]byte(payloadB64))
	return payloadB64 + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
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

type artifactV2GrantTopic struct {
	TopicID string
	Name    string
	IsGroup bool
}

type artifactV2GrantClaims struct {
	UserID     int64  `json:"uid"`
	TopicID    string `json:"topic_id"`
	ArtifactID string `json:"artifact_id"`
	Slug       string `json:"slug,omitempty"`
	IssuedAt   int64  `json:"iat"`
}

type artifactV2CSRFClaims struct {
	UserID     int64  `json:"uid"`
	ArtifactID string `json:"artifact_id"`
	Exp        int64  `json:"exp"`
}

var artifactV2GrantFormTmpl = template.Must(template.New("artifact_v2_grant_form").Parse(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorize Artifact Session Grant</title>
<style>
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f1115; color: #f3f4f6; margin: 0; padding: 24px; }
.card { max-width: 480px; margin: 40px auto; background: #181c24; border: 1px solid #2b3240; border-radius: 12px; padding: 24px; }
h1 { font-size: 18px; margin: 0 0 8px; }
p { font-size: 14px; color: #b8c0cc; line-height: 1.5; }
label.opt { display: flex; align-items: center; gap: 10px; padding: 10px 12px; margin: 8px 0; border: 1px solid #2b3240; border-radius: 8px; cursor: pointer; }
label.opt:hover { border-color: #4f7cff; }
button { margin-top: 16px; width: 100%; padding: 10px 16px; border: none; border-radius: 8px; background: #4f7cff; color: #fff; font-size: 15px; font-weight: 600; cursor: pointer; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
.meta { font-size: 12px; color: #8c96a6; margin-top: 12px; }
</style>
</head>
<body>
<div class="card">
  <h1>Authorize Artifact Session Grant / 授权应用向会话发消息</h1>
  <p>Artifact <strong>{{.DisplayLabel}}</strong> requests permission to send visible messages to one of your existing XiaoBa conversations as <strong>{{.UserName}}</strong>.</p>
  {{if .Topics}}
  <form method="POST" action="/oauth/artifact-grant">
    <input type="hidden" name="artifact_id" value="{{.ArtifactID}}">
    <input type="hidden" name="slug" value="{{.Slug}}">
    <input type="hidden" name="return_url" value="{{.ReturnURL}}">
    <input type="hidden" name="csrf_token" value="{{.CSRFToken}}">
    {{range $i, $t := .Topics}}
    <label class="opt">
      <input type="radio" name="topic_id" value="{{$t.TopicID}}"{{if eq $i 0}} checked{{end}} required>
      <span>{{$t.Name}} <small>({{$t.TopicID}})</small></span>
    </label>
    {{end}}
    <button type="submit">Approve Grant / 确认授权</button>
  </form>
  {{else}}
  <p>No eligible XiaoBa conversations were found for your account.</p>
  {{end}}
  <p class="meta">You can pause or revoke this Session Grant at any time in the Artifact Control Plane.</p>
</div>
</body>
</html>`))

var artifactV2GrantConfirmTmpl = template.Must(template.New("artifact_v2_grant_confirm").Parse(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Session Grant Approved</title>
<style>
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f1115; color: #f3f4f6; margin: 0; padding: 24px; }
.card { max-width: 480px; margin: 40px auto; background: #181c24; border: 1px solid #2b3240; border-radius: 12px; padding: 24px; }
h1 { font-size: 18px; margin: 0 0 8px; }
p { font-size: 14px; color: #b8c0cc; line-height: 1.5; }
</style>
</head>
<body>
<div class="card">
  <h1>Session Grant Approved / 已完成授权</h1>
  <p>Artifact <strong>{{.DisplayLabel}}</strong> can now post visible messages to <strong>{{.TopicName}}</strong> ({{.TopicID}}).</p>
  <p>You may close this tab and return to your Artifact.</p>
</div>
</body>
</html>`))

// HandleArtifactGrantPage renders a minimal server-side HTML confirmation page
// listing the signed-in user's eligible XiaoBa conversations.
func (h *ArtifactV2Handler) HandleArtifactGrantPage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.Enabled() || h.db == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_v2_unavailable"})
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
	if user.AccountType != types.AccountHuman {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "human_account_required"})
		return
	}

	artifactID := firstNonEmpty(strings.TrimSpace(r.URL.Query().Get("artifact_id")), strings.TrimSpace(r.URL.Query().Get("slug")))
	if artifactID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_id is required"})
		return
	}
	slug := firstNonEmpty(strings.TrimSpace(r.URL.Query().Get("slug")), artifactID)

	if hintUID := strings.TrimSpace(r.URL.Query().Get("user_id")); hintUID != "" && hintUID != strconv.FormatInt(user.ID, 10) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "user_mismatch"})
		return
	}

	returnURL := strings.TrimSpace(r.URL.Query().Get("return_url"))
	if returnURL != "" {
		if _, _, ok := h.parseAppRedirectURL(returnURL); !ok {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_return_url"})
			return
		}
	}

	topics, err := h.listGrantableConversations(r.Context(), user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list conversations"})
		return
	}

	csrfToken, err := h.mintCSRFToken(user.ID, artifactID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to create csrf token"})
		return
	}

	var buf bytes.Buffer
	err = artifactV2GrantFormTmpl.Execute(&buf, struct {
		ArtifactID   string
		Slug         string
		DisplayLabel string
		UserName     string
		ReturnURL    string
		CSRFToken    string
		Topics       []artifactV2GrantTopic
	}{
		ArtifactID:   artifactID,
		Slug:         slug,
		DisplayLabel: firstNonEmpty(slug, artifactID),
		UserName:     artifactV2DisplayName(user),
		ReturnURL:    returnURL,
		CSRFToken:    csrfToken,
		Topics:       topics,
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to render grant page"})
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}

// HandleArtifactGrantSubmit validates the user's selected XiaoBa conversation,
// mints a signed grant_token bound to (uid, topic_id, artifact_id), registers
// the Session Grant with catsco-artifacts, and redirects or renders confirmation.
func (h *ArtifactV2Handler) HandleArtifactGrantSubmit(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.Enabled() || h.db == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_v2_unavailable"})
		return
	}

	user := h.authenticateUserFromRequest(r)
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if user.AccountType != types.AccountHuman {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "human_account_required"})
		return
	}

	var artifactID, slug, topicID, returnURL, csrfToken string
	contentType := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
	if strings.HasPrefix(contentType, "application/json") {
		var body struct {
			ArtifactID string `json:"artifact_id"`
			Slug       string `json:"slug"`
			TopicID    string `json:"topic_id"`
			ReturnURL  string `json:"return_url"`
			CSRFToken  string `json:"csrf_token"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
			return
		}
		artifactID = strings.TrimSpace(body.ArtifactID)
		slug = strings.TrimSpace(body.Slug)
		topicID = strings.TrimSpace(body.TopicID)
		returnURL = strings.TrimSpace(body.ReturnURL)
		csrfToken = strings.TrimSpace(body.CSRFToken)
	} else {
		r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
		if err := r.ParseForm(); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_form"})
			return
		}
		artifactID = strings.TrimSpace(r.FormValue("artifact_id"))
		slug = strings.TrimSpace(r.FormValue("slug"))
		topicID = strings.TrimSpace(r.FormValue("topic_id"))
		returnURL = strings.TrimSpace(r.FormValue("return_url"))
		csrfToken = strings.TrimSpace(r.FormValue("csrf_token"))
	}

	if artifactID == "" {
		artifactID = slug
	}
	if artifactID == "" || topicID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_id and topic_id are required"})
		return
	}
	if slug == "" {
		slug = artifactID
	}

	// Cookie-authenticated POST requests must carry a valid HMAC-bound CSRF token.
	if extractArtifactV2Bearer(r) == "" {
		if !h.verifyCSRFToken(csrfToken, user.ID, artifactID) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_csrf_token"})
			return
		}
	}

	if returnURL != "" {
		if _, _, ok := h.parseAppRedirectURL(returnURL); !ok {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_return_url"})
			return
		}
	}

	if !h.isGrantableAgentTopic(user.ID, topicID) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "topic_not_allowed"})
		return
	}

	topicName := h.resolveGrantTopicName(r.Context(), user.ID, topicID)

	grantToken, err := h.mintGrantToken(artifactV2GrantClaims{
		UserID:     user.ID,
		TopicID:    topicID,
		ArtifactID: artifactID,
		Slug:       slug,
		IssuedAt:   h.now().UTC().Unix(),
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "grant_token_mint_failed"})
		return
	}

	if err := h.registerGrantUpstream(r.Context(), r, user, artifactID, topicID, topicName, grantToken); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "failed to register session grant"})
		return
	}

	if returnURL != "" {
		http.Redirect(w, r, returnURL, http.StatusSeeOther)
		return
	}

	var buf bytes.Buffer
	err = artifactV2GrantConfirmTmpl.Execute(&buf, struct {
		DisplayLabel string
		TopicName    string
		TopicID      string
	}{
		DisplayLabel: firstNonEmpty(slug, artifactID),
		TopicName:    topicName,
		TopicID:      topicID,
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to render confirmation"})
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}

func (h *ArtifactV2Handler) listGrantableConversations(ctx context.Context, uid int64) ([]artifactV2GrantTopic, error) {
	convHandler := h.conversations
	if convHandler == nil {
		convHandler = NewConversationHandler(h.db, h.hub)
	}
	all, err := convHandler.listConversations(ctx, uid, false)
	if err != nil {
		return nil, err
	}
	out := make([]artifactV2GrantTopic, 0, len(all))
	for _, conv := range all {
		if conv == nil || strings.TrimSpace(conv.ID) == "" {
			continue
		}
		if !h.isGrantableAgentTopic(uid, conv.ID) {
			continue
		}
		out = append(out, artifactV2GrantTopic{
			TopicID: conv.ID,
			Name:    firstNonEmpty(strings.TrimSpace(conv.Name), conv.ID),
			IsGroup: conv.IsGroup,
		})
	}
	return out, nil
}

func (h *ArtifactV2Handler) isGrantableAgentTopic(uid int64, topicID string) bool {
	topicID = strings.TrimSpace(topicID)
	if uid <= 0 || topicID == "" || h.db == nil {
		return false
	}
	if code, _ := sessionForkPublishError(h.db, topicID); code != 0 {
		return false
	}
	if h.hub != nil {
		if code, _ := h.hub.validateMessagePublish(uid, types.AccountHuman, topicID, false); code != 0 {
			return false
		}
		if _, ok := h.hub.artifactAgentForTopic(uid, topicID); !ok {
			return false
		}
		return true
	}
	if !isGroupTopic(topicID) {
		peerUID := extractPeerUID(topicID, uid)
		if peerUID <= 0 {
			return false
		}
		_, _, status, err := accessibleAgentUser(h.db, uid, peerUID)
		return err == nil && status == 0
	}
	return false
}

func (h *ArtifactV2Handler) resolveGrantTopicName(ctx context.Context, uid int64, topicID string) string {
	topics, err := h.listGrantableConversations(ctx, uid)
	if err == nil {
		for _, t := range topics {
			if t.TopicID == topicID && t.Name != "" {
				return t.Name
			}
		}
	}
	return topicID
}

func (h *ArtifactV2Handler) registerGrantUpstream(
	ctx context.Context,
	origReq *http.Request,
	user *types.User,
	artifactID, topicID, harnessLabel, grantToken string,
) error {
	allowCreate := false
	payload := struct {
		GrantToken         string `json:"grant_token"`
		UserID             string `json:"user_id"`
		TargetSessionID    string `json:"target_session_id"`
		HarnessLabel       string `json:"harness_label,omitempty"`
		AllowCreateSession *bool  `json:"allow_create_session"`
		Status             string `json:"status"`
	}{
		GrantToken:         grantToken,
		UserID:             strconv.FormatInt(user.ID, 10),
		TargetSessionID:    topicID,
		HarnessLabel:       strings.TrimSpace(harnessLabel),
		AllowCreateSession: &allowCreate,
		Status:             "active",
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	endpoint := fmt.Sprintf("%s/v1/apps/%s/grants", h.cfg.BaseURL, url.PathEscape(artifactID))
	upReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	upReq.Header.Set("Content-Type", "application/json")
	if authz := strings.TrimSpace(origReq.Header.Get("Authorization")); authz != "" {
		upReq.Header.Set("Authorization", authz)
	}
	if cookie := strings.TrimSpace(origReq.Header.Get("Cookie")); cookie != "" {
		upReq.Header.Set("Cookie", cookie)
	}

	resp, err := h.httpClient.Do(upReq)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		return fmt.Errorf("upstream grant endpoint returned %d", resp.StatusCode)
	}
	return nil
}

func (h *ArtifactV2Handler) mintGrantToken(claims artifactV2GrantClaims) (string, error) {
	raw, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	payloadB64 := base64.RawURLEncoding.EncodeToString(raw)
	sig := computeArtifactV2MAC(h.cfg.effectiveGrantSecret(), artifactV2GrantPrefix, payloadB64)
	return artifactV2GrantTokenVer + "." + payloadB64 + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

func (h *ArtifactV2Handler) verifyGrantToken(token string) (artifactV2GrantClaims, bool) {
	parts := strings.Split(strings.TrimSpace(token), ".")
	if len(parts) != 3 || parts[0] != artifactV2GrantTokenVer || parts[1] == "" || parts[2] == "" {
		return artifactV2GrantClaims{}, false
	}
	gotSig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return artifactV2GrantClaims{}, false
	}
	wantSig := computeArtifactV2MAC(h.cfg.effectiveGrantSecret(), artifactV2GrantPrefix, parts[1])
	if !hmac.Equal(gotSig, wantSig) {
		return artifactV2GrantClaims{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return artifactV2GrantClaims{}, false
	}
	var claims artifactV2GrantClaims
	if err := json.Unmarshal(raw, &claims); err != nil {
		return artifactV2GrantClaims{}, false
	}
	claims.TopicID = strings.TrimSpace(claims.TopicID)
	claims.ArtifactID = strings.TrimSpace(claims.ArtifactID)
	claims.Slug = strings.TrimSpace(claims.Slug)
	if claims.UserID <= 0 || claims.TopicID == "" || claims.ArtifactID == "" {
		return artifactV2GrantClaims{}, false
	}
	return claims, true
}

func (h *ArtifactV2Handler) mintCSRFToken(uid int64, artifactID string) (string, error) {
	claims := artifactV2CSRFClaims{
		UserID:     uid,
		ArtifactID: artifactID,
		Exp:        h.now().UTC().Add(artifactV2CSRFTTL).Unix(),
	}
	raw, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	payloadB64 := base64.RawURLEncoding.EncodeToString(raw)
	sig := computeArtifactV2MAC(h.cfg.effectiveGrantSecret(), artifactV2CSRFPrefix, payloadB64)
	return payloadB64 + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

func (h *ArtifactV2Handler) verifyCSRFToken(token string, uid int64, artifactID string) bool {
	parts := strings.Split(strings.TrimSpace(token), ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return false
	}
	gotSig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return false
	}
	wantSig := computeArtifactV2MAC(h.cfg.effectiveGrantSecret(), artifactV2CSRFPrefix, parts[0])
	if !hmac.Equal(gotSig, wantSig) {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return false
	}
	var claims artifactV2CSRFClaims
	if err := json.Unmarshal(raw, &claims); err != nil {
		return false
	}
	if claims.UserID != uid || claims.ArtifactID != artifactID {
		return false
	}
	return h.now().UTC().Unix() <= claims.Exp
}

func computeArtifactV2MAC(secret []byte, prefix, payloadB64 string) []byte {
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(prefix))
	_, _ = mac.Write([]byte(payloadB64))
	return mac.Sum(nil)
}

type externalSessionMessageRequest struct {
	GrantToken  string                 `json:"grant_token,omitempty"`
	ArtifactID  string                 `json:"artifact_id,omitempty"`
	Slug        string                 `json:"slug,omitempty"`
	UserID      string                 `json:"user_id,omitempty"`
	SessionID   string                 `json:"session_id,omitempty"`
	Message     string                 `json:"message,omitempty"`
	Content     string                 `json:"content,omitempty"`
	ClientMsgID string                 `json:"client_msg_id,omitempty"`
	Metadata    map[string]interface{} `json:"metadata,omitempty"`
}

// HandleExternalSessionMessage validates a signed Session Grant token and topic
// ownership, then persists and fans out a normal visible `[Artifact: <slug>]`
// chat message into the bound conversation so both the user and online XiaoBa
// receive it. Supports both `POST /v1/external/sessions/{topic}/messages` and
// `POST /v1/external/sessions/inject` (used by catsco-artifacts chathub.HTTPClient).
func (h *ArtifactV2Handler) HandleExternalSessionMessage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.Enabled() || h.db == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_v2_unavailable"})
		return
	}

	// If a dedicated internal secret header is provided, validate it strictly.
	for _, header := range []string{"X-Artifact-V2-Secret", "X-Internal-Secret", "X-Internal-Token"} {
		if provided := strings.TrimSpace(r.Header.Get(header)); provided != "" {
			if h.cfg.InternalSecret == "" || !constantTimeEqualString(provided, h.cfg.InternalSecret) {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
				return
			}
		}
	}

	var req externalSessionMessageRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 128<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
		return
	}

	grantToken := ""
	if bearer := extractArtifactV2Bearer(r); bearer != "" {
		if h.cfg.InternalSecret != "" && constantTimeEqualString(bearer, h.cfg.InternalSecret) {
			grantToken = firstNonEmpty(strings.TrimSpace(r.Header.Get("X-Grant-Token")), strings.TrimSpace(req.GrantToken))
		} else {
			grantToken = bearer
		}
	} else {
		grantToken = firstNonEmpty(strings.TrimSpace(r.Header.Get("X-Grant-Token")), strings.TrimSpace(req.GrantToken))
	}

	claims, ok := h.verifyGrantToken(grantToken)
	if !ok {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_grant_token"})
		return
	}

	topic := firstNonEmpty(
		strings.TrimSpace(r.PathValue("topic")),
		strings.TrimSpace(req.SessionID),
		claims.TopicID,
	)
	if topic != claims.TopicID {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "grant_topic_mismatch"})
		return
	}
	if reqUser := strings.TrimSpace(req.UserID); reqUser != "" && reqUser != strconv.FormatInt(claims.UserID, 10) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "grant_user_mismatch"})
		return
	}
	if reqArt := strings.TrimSpace(req.ArtifactID); reqArt != "" && reqArt != claims.ArtifactID {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "grant_artifact_mismatch"})
		return
	}

	user, status, errMsg := activeUserByID(claims.UserID, h.db.GetUser)
	if status != 0 {
		writeJSON(w, status, map[string]string{"error": errMsg})
		return
	}
	if user.AccountType != types.AccountHuman {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "human_account_required"})
		return
	}

	if code, text := sessionForkPublishError(h.db, topic); code != 0 {
		writeJSON(w, code, map[string]string{"error": text})
		return
	}
	if h.hub != nil {
		if code, text := h.hub.validateMessagePublish(claims.UserID, types.AccountHuman, topic, true); code != 0 {
			writeJSON(w, code, map[string]string{"error": text})
			return
		}
	}

	rawContent := firstNonEmpty(strings.TrimSpace(req.Message), strings.TrimSpace(req.Content))
	if rawContent == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "message is required"})
		return
	}
	if utf8.RuneCountInString(rawContent) > artifactV2MaxInjectRunes {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "message exceeds maximum length"})
		return
	}

	label := firstNonEmpty(strings.TrimSpace(claims.Slug), strings.TrimSpace(req.Slug), strings.TrimSpace(claims.ArtifactID))
	formatted := fmt.Sprintf("[Artifact: %s] %s", label, rawContent)
	encoded, err := json.Marshal(formatted)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to encode message"})
		return
	}

	payload, err := normalizeMessageRequest(&SendMessageRequest{
		TopicID:     topic,
		Type:        "text",
		Content:     encoded,
		ClientMsgID: strings.TrimSpace(req.ClientMsgID),
	})
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	if !isGroupTopic(topic) {
		_ = h.db.CreateTopic(topic, "p2p", claims.UserID)
	}

	result, err := saveNormalizedMessage(h.db, topic, claims.UserID, 0, payload)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to save message"})
		return
	}
	if !result.Duplicate && h.hub != nil {
		h.hub.fanoutNormalizedMessage(claims.UserID, topic, 0, payload, result.ID, nil)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"message_id": strconv.FormatInt(result.ID, 10),
		"session_id": topic,
		"id":         result.ID,
		"topic_id":   topic,
		"from_uid":   claims.UserID,
		"content":    formatted,
	})
}

// HandleListApps proxies GET /api/v1/artifact-v2/apps to catsco-artifacts
// GET /v1/apps for the signed-in user, returning all visible V2 Artifacts
// (owned, friend-shared, and public) alongside the configured app_domain.
func (h *ArtifactV2Handler) HandleListApps(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.Enabled() || h.db == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_v2_unavailable"})
		return
	}

	user := h.authenticateUserFromRequest(r)
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	MaybeIssueArtifactIdentityCookie(w, r, user.ID, user.Username)

	endpoint, err := url.Parse(h.cfg.BaseURL + "/v1/apps")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "invalid_upstream_url"})
		return
	}
	q := endpoint.Query()
	if mine := strings.TrimSpace(r.URL.Query().Get("mine")); mine != "" {
		q.Set("mine", mine)
	}
	if vis := strings.TrimSpace(r.URL.Query().Get("visibility")); vis != "" {
		q.Set("visibility", vis)
	}
	endpoint.RawQuery = q.Encode()

	upReq, err := http.NewRequestWithContext(r.Context(), http.MethodGet, endpoint.String(), nil)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "upstream_request_failed"})
		return
	}
	upReq.Header.Set("Accept", "application/json")
	if authz := strings.TrimSpace(r.Header.Get("Authorization")); authz != "" {
		upReq.Header.Set("Authorization", authz)
	}
	if cookie := strings.TrimSpace(r.Header.Get("Cookie")); cookie != "" {
		upReq.Header.Set("Cookie", cookie)
	}

	resp, err := h.httpClient.Do(upReq)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "artifact_v2_upstream_error"})
		return
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "artifact_v2_upstream_read_failed"})
		return
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		writeJSON(w, resp.StatusCode, map[string]string{"error": "unauthorized"})
		return
	}
	if resp.StatusCode != http.StatusOK {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "artifact_v2_upstream_error"})
		return
	}

	var upstream struct {
		Artifacts []json.RawMessage `json:"artifacts"`
	}
	if err := json.Unmarshal(body, &upstream); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "artifact_v2_invalid_response"})
		return
	}
	apps := upstream.Artifacts
	if apps == nil {
		apps = []json.RawMessage{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"apps":       apps,
		"app_domain": h.cfg.normalizedAppDomain(),
	})
}

// ArtifactV2SidebarResolver resolves turn-scoped sidebar identity for an open
// V2 Artifact by verifying viewer access against catsco-artifacts.
type ArtifactV2SidebarResolver interface {
	ResolveArtifactV2Sidebar(ctx context.Context, user *types.User, artifactID string) (*artifactSidebarIdentity, bool)
}

// SetArtifactV2SidebarResolver installs the optional V2 Artifact sidebar
// resolver on Hub. It stays nil unless CATSCO_ARTIFACT_V2_URL is configured.
func (h *Hub) SetArtifactV2SidebarResolver(resolver ArtifactV2SidebarResolver) {
	if h == nil {
		return
	}
	h.artifactV2SidebarResolver = resolver
}

func isValidArtifactV2Ref(id string) bool {
	if len(id) == 0 || len(id) > 128 {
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

func signArtifactIdentityCookieValue(uid int64, username string, exp time.Time) string {
	payload := fmt.Sprintf("%s:%d:%d:%s", artifactIdentityPayloadVersion, uid, exp.Unix(), artifactIdentityField(username))
	return payload + "." + artifactIdentitySign(payload)
}

// ResolveArtifactV2Sidebar verifies that user can access artifactID on
// catsco-artifacts (GET /v1/apps/{id}/access) and returns its canonical
// sidebar identity ({id, title}) for turn-scoped delivery to XiaoBa.
func (h *ArtifactV2Handler) ResolveArtifactV2Sidebar(ctx context.Context, user *types.User, artifactID string) (*artifactSidebarIdentity, bool) {
	if !h.Enabled() || user == nil || user.ID <= 0 {
		return nil, false
	}
	artifactID = strings.TrimSpace(artifactID)
	if !isValidArtifactV2Ref(artifactID) {
		return nil, false
	}

	endpoint := fmt.Sprintf("%s/v1/apps/%s/access", h.cfg.BaseURL, url.PathEscape(artifactID))
	upReq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, false
	}
	upReq.Header.Set("Accept", "application/json")
	cookieVal := signArtifactIdentityCookieValue(user.ID, user.Username, h.now().UTC().Add(time.Minute))
	upReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: cookieVal})

	resp, err := h.httpClient.Do(upReq)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return nil, false
	}

	var access struct {
		Allowed bool   `json:"allowed"`
		AppID   string `json:"app_id"`
		Slug    string `json:"slug"`
		Title   string `json:"title"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32<<10)).Decode(&access); err != nil {
		return nil, false
	}
	if !access.Allowed {
		return nil, false
	}
	id := firstNonEmpty(strings.TrimSpace(access.AppID), strings.TrimSpace(access.Slug))
	if id == "" {
		return nil, false
	}
	title := firstNonEmpty(strings.TrimSpace(access.Title), strings.TrimSpace(access.Slug), id)
	return &artifactSidebarIdentity{
		ID:    id,
		Title: title,
	}, true
}

// resolveArtifactV2Sidebar resolves an incoming turn's artifact_v2_id metadata
// against catsco-artifacts without ever persisting it to message history.
func (h *Hub) resolveArtifactV2Sidebar(ctx context.Context, uid int64, topic string, metadata map[string]interface{}) *artifactContextDeliveryRef {
	if h == nil || h.artifactV2SidebarResolver == nil || h.db == nil || metadata == nil {
		return nil
	}
	rawID, _ := metadata[artifactV2IDMetadataKey].(string)
	artifactID := strings.TrimSpace(rawID)
	if !isValidArtifactV2Ref(artifactID) {
		return nil
	}
	actor, err := h.db.GetUser(uid)
	if err != nil || actor == nil || actor.State != 0 || actor.AccountType != types.AccountHuman {
		return nil
	}
	agentUID, ok := h.artifactAgentForTopic(uid, topic)
	if !ok {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, artifactContextResolutionTimeout)
	defer cancel()
	sidebar, ok := h.artifactV2SidebarResolver.ResolveArtifactV2Sidebar(ctx, actor, artifactID)
	if !ok || sidebar == nil || ctx.Err() != nil {
		return nil
	}
	return &artifactContextDeliveryRef{
		AgentUID: agentUID,
		Sidebar:  sidebar,
	}
}
