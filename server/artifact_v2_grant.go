package server

import (
	"bytes"
	"context"
	"crypto/hmac"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html/template"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openchat/openchat/server/store/types"
)

const (
	artifactV2GrantPrefix    = "catsco-grant-v1:"
	artifactV2GrantTokenVer  = "cgt1"
	artifactV2CSRFPrefix     = "catsco-grant-csrf-v1:"
	artifactV2CSRFTTL        = 15 * time.Minute
	artifactV2MaxInjectRunes = 16000
)

type artifactV2CanonicalApp struct {
	ID    string `json:"id"`
	Slug  string `json:"slug"`
	Title string `json:"title"`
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

const artifactV2GrantBaseCSS = `body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f1115; color: #f3f4f6; margin: 0; padding: 24px; }
.card { max-width: 480px; margin: 40px auto; background: #181c24; border: 1px solid #2b3240; border-radius: 12px; padding: 24px; }
h1 { font-size: 18px; margin: 0 0 8px; }
p { font-size: 14px; color: #b8c0cc; line-height: 1.5; }
label.opt { display: flex; align-items: center; gap: 10px; padding: 10px 12px; margin: 8px 0; border: 1px solid #2b3240; border-radius: 8px; cursor: pointer; }
label.opt:hover { border-color: #4f7cff; }
button { margin-top: 16px; width: 100%; padding: 10px 16px; border: none; border-radius: 8px; background: #4f7cff; color: #fff; font-size: 15px; font-weight: 600; cursor: pointer; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
.meta { font-size: 12px; color: #8c96a6; margin-top: 12px; }`

var artifactV2GrantFormTmpl = template.Must(template.New("artifact_v2_grant_form").Parse(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorize Artifact Session Grant</title>
<style>` + artifactV2GrantBaseCSS + `</style>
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
<style>` + artifactV2GrantBaseCSS + `</style>
</head>
<body>
<div class="card">
  <h1>Session Grant Approved / 已完成授权</h1>
  <p>Artifact <strong>{{.DisplayLabel}}</strong> can now post visible messages to <strong>{{.TopicName}}</strong> ({{.TopicID}}).</p>
  <p>You may close this tab and return to your Artifact.</p>
</div>
</body>
</html>`))

func (h *ArtifactV2Handler) resolveCanonicalArtifact(ctx context.Context, user *types.User, ref string) (artifactV2CanonicalApp, int, string) {
	ref = strings.TrimSpace(ref)
	if !isValidArtifactV2Ref(ref) {
		return artifactV2CanonicalApp{}, http.StatusBadRequest, "invalid_artifact_ref"
	}
	endpoint := fmt.Sprintf("%s/v1/apps/%s", h.cfg.BaseURL, url.PathEscape(ref))
	upReq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return artifactV2CanonicalApp{}, http.StatusInternalServerError, "upstream_request_failed"
	}
	upReq.Header.Set("Accept", "application/json")
	h.attachUpstreamIdentityCookie(upReq, user)

	resp, err := h.httpClient.Do(upReq)
	if err != nil {
		return artifactV2CanonicalApp{}, http.StatusBadGateway, "artifact_v2_upstream_error"
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return artifactV2CanonicalApp{}, http.StatusNotFound, "artifact_not_found"
	case http.StatusUnauthorized, http.StatusForbidden:
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return artifactV2CanonicalApp{}, http.StatusForbidden, "artifact_access_denied"
	default:
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return artifactV2CanonicalApp{}, http.StatusBadGateway, "artifact_v2_upstream_error"
	}

	var app artifactV2CanonicalApp
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&app); err != nil {
		return artifactV2CanonicalApp{}, http.StatusBadGateway, "artifact_v2_invalid_response"
	}
	app.ID = strings.TrimSpace(app.ID)
	app.Slug = strings.TrimSpace(app.Slug)
	app.Title = strings.TrimSpace(app.Title)
	if app.ID == "" {
		return artifactV2CanonicalApp{}, http.StatusBadGateway, "artifact_v2_invalid_response"
	}
	return app, 0, ""
}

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

	artifactRef := firstNonEmpty(
		strings.TrimSpace(r.URL.Query().Get("artifact_id")),
		strings.TrimSpace(r.URL.Query().Get("artifact")),
		strings.TrimSpace(r.URL.Query().Get("slug")),
	)
	if artifactRef == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_id is required"})
		return
	}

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

	app, status, errCode := h.resolveCanonicalArtifact(r.Context(), user, artifactRef)
	if status != 0 {
		writeJSON(w, status, map[string]string{"error": errCode})
		return
	}

	topics, err := h.listGrantableConversations(r.Context(), user.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list conversations"})
		return
	}

	csrfToken, err := h.mintCSRFToken(user.ID, app.ID)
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
		ArtifactID:   app.ID,
		Slug:         app.Slug,
		DisplayLabel: firstNonEmpty(app.Title, app.Slug, app.ID),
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
// resolves the canonical Artifact ID from catsco-artifacts, mints a signed
// grant_token bound to (uid, topic_id, canonical_artifact_id), registers the
// Session Grant with catsco-artifacts, and redirects or renders confirmation.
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

	var artifactID, artifactParam, slug, topicID, returnURL, csrfToken string
	contentType := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
	if strings.HasPrefix(contentType, "application/json") {
		var body struct {
			ArtifactID string `json:"artifact_id"`
			Artifact   string `json:"artifact"`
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
		artifactParam = strings.TrimSpace(body.Artifact)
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
		artifactParam = strings.TrimSpace(r.FormValue("artifact"))
		slug = strings.TrimSpace(r.FormValue("slug"))
		topicID = strings.TrimSpace(r.FormValue("topic_id"))
		returnURL = strings.TrimSpace(r.FormValue("return_url"))
		csrfToken = strings.TrimSpace(r.FormValue("csrf_token"))
	}

	artifactRef := firstNonEmpty(artifactID, artifactParam, slug)
	if artifactRef == "" || topicID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_id and topic_id are required"})
		return
	}

	if returnURL != "" {
		if _, _, ok := h.parseAppRedirectURL(returnURL); !ok {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_return_url"})
			return
		}
	}

	app, status, errCode := h.resolveCanonicalArtifact(r.Context(), user, artifactRef)
	if status != 0 {
		writeJSON(w, status, map[string]string{"error": errCode})
		return
	}

	// Cookie-authenticated POST requests must carry a valid HMAC-bound CSRF token.
	if extractArtifactV2Bearer(r) == "" {
		if !h.verifyCSRFToken(csrfToken, user.ID, app.ID) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_csrf_token"})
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
		ArtifactID: app.ID,
		Slug:       app.Slug,
		IssuedAt:   h.now().UTC().Unix(),
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "grant_token_mint_failed"})
		return
	}

	if err := h.registerGrantUpstream(r.Context(), user, app.ID, topicID, topicName, grantToken); err != nil {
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
		DisplayLabel: firstNonEmpty(app.Title, app.Slug, app.ID),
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
	h.attachUpstreamIdentityCookie(upReq, user)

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

type externalSessionMessageRequest struct {
	GrantToken  string `json:"grant_token,omitempty"`
	ArtifactID  string `json:"artifact_id,omitempty"`
	Slug        string `json:"slug,omitempty"`
	UserID      string `json:"user_id,omitempty"`
	SessionID   string `json:"session_id,omitempty"`
	Message     string `json:"message,omitempty"`
	Content     string `json:"content,omitempty"`
	ClientMsgID string `json:"client_msg_id,omitempty"`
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

	// If the internal secret header is provided, validate it strictly.
	if provided := strings.TrimSpace(r.Header.Get(artifactV2InternalSecretHeader)); provided != "" {
		if h.cfg.InternalSecret == "" || !constantTimeEqualString(provided, h.cfg.InternalSecret) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
			return
		}
	}

	var req externalSessionMessageRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 128<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
		return
	}

	grantToken := firstNonEmpty(
		extractArtifactV2Bearer(r),
		strings.TrimSpace(r.Header.Get("X-Grant-Token")),
		strings.TrimSpace(req.GrantToken),
	)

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
