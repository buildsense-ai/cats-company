package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

// HandleListApps proxies GET /api/v1/artifact-v2/apps to catsco-artifacts
// GET /v1/apps for the signed-in user, returning all visible V2 Artifacts
// (owned, friend-shared, and public) alongside the configured app_domain.
// It also issues the narrow catsco_artifact_id cookie for the signed-in user
// so browser navigations to /auth/artifact-handoff, /oauth/artifact-grant,
// and the Control Plane work standalone when only CATSCO_ARTIFACT_V2_* is enabled.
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
	h.issueIdentityCookie(w, r, user)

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
	h.attachUpstreamIdentityCookie(upReq, user)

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
// V2 Artifact by verifying viewer access and private Bot-owner isolation
// against catsco-artifacts.
type ArtifactV2SidebarResolver interface {
	ResolveArtifactV2Sidebar(ctx context.Context, user *types.User, agentUID int64, artifactID string) (*artifactSidebarIdentity, bool)
}

// SetArtifactV2SidebarResolver installs the optional V2 Artifact sidebar
// resolver on Hub. It stays nil unless CATSCO_ARTIFACT_V2_URL is configured.
func (h *Hub) SetArtifactV2SidebarResolver(resolver ArtifactV2SidebarResolver) {
	if h == nil {
		return
	}
	h.artifactV2SidebarResolver = resolver
}

type artifactV2ResolvedAccess struct {
	ID    string
	Slug  string
	Title string
	URL   string
}

func (h *ArtifactV2Handler) resolveArtifactV2Access(ctx context.Context, user *types.User, agentUID int64, artifactID string) (artifactV2ResolvedAccess, bool) {
	if !h.Enabled() || user == nil || user.ID <= 0 || agentUID <= 0 {
		return artifactV2ResolvedAccess{}, false
	}
	artifactID = strings.TrimSpace(artifactID)
	if !isValidArtifactV2Ref(artifactID) {
		return artifactV2ResolvedAccess{}, false
	}

	endpoint := fmt.Sprintf("%s/v1/apps/%s/access", h.cfg.BaseURL, url.PathEscape(artifactID))
	upReq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return artifactV2ResolvedAccess{}, false
	}
	upReq.Header.Set("Accept", "application/json")
	h.attachUpstreamIdentityCookie(upReq, user)

	resp, err := h.httpClient.Do(upReq)
	if err != nil {
		return artifactV2ResolvedAccess{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return artifactV2ResolvedAccess{}, false
	}

	var access struct {
		Allowed    bool   `json:"allowed"`
		AppID      string `json:"app_id"`
		Slug       string `json:"slug"`
		Title      string `json:"title"`
		URL        string `json:"url"`
		Visibility string `json:"visibility"`
		OwnerID    string `json:"owner_id"`
		IsOwner    bool   `json:"is_owner"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32<<10)).Decode(&access); err != nil {
		return artifactV2ResolvedAccess{}, false
	}
	if !access.Allowed {
		return artifactV2ResolvedAccess{}, false
	}

	vis := strings.ToLower(strings.TrimSpace(access.Visibility))
	if vis != "friends" && vis != "public" {
		// Private (or unspecified) Artifact: the target Bot must belong to the
		// Artifact's owner, matching server/artifact_context_gateway_sidebar.go.
		botOwnerUID, err := artifactOwnerFor(h.db, agentUID)
		if err != nil || botOwnerUID <= 0 {
			return artifactV2ResolvedAccess{}, false
		}
		appOwnerUID := user.ID
		if rawOwner := strings.TrimSpace(access.OwnerID); rawOwner != "" {
			parsedOwner, parseErr := strconv.ParseInt(rawOwner, 10, 64)
			if parseErr != nil || parsedOwner <= 0 {
				return artifactV2ResolvedAccess{}, false
			}
			appOwnerUID = parsedOwner
		}
		if botOwnerUID != appOwnerUID {
			return artifactV2ResolvedAccess{}, false
		}
	}

	slug := strings.ToLower(strings.TrimSpace(access.Slug))
	id := firstNonEmpty(strings.TrimSpace(access.AppID), slug)
	if id == "" {
		return artifactV2ResolvedAccess{}, false
	}
	title := firstNonEmpty(strings.TrimSpace(access.Title), slug, id)
	return artifactV2ResolvedAccess{
		ID:    id,
		Slug:  slug,
		Title: title,
		URL:   strings.TrimSpace(access.URL),
	}, true
}

func formatCanonicalOrigin(scheme, host, port string) string {
	if port == "" || (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		return scheme + "://" + host
	}
	return scheme + "://" + host + ":" + port
}

func (h *ArtifactV2Handler) buildArtifactV2AppOrigin(slug, upstreamURL string) string {
	appDomain := h.cfg.normalizedAppDomain()
	domainHost := appDomain
	domainPort := ""
	if host, port, err := net.SplitHostPort(appDomain); err == nil && host != "" {
		domainHost = host
		domainPort = port
	}

	defaultScheme := "https"
	if h.cfg.AllowInsecureRedirect {
		defaultScheme = "http"
	}
	expectedHost := slug + "." + domainHost

	if upstreamURL != "" {
		if u, err := url.Parse(upstreamURL); err == nil && u.Opaque == "" && u.User == nil && u.Host != "" {
			uScheme := strings.ToLower(u.Scheme)
			schemeOK := uScheme == "https" || (uScheme == "http" && h.cfg.AllowInsecureRedirect)
			uHost := strings.ToLower(u.Hostname())
			uPort := u.Port()
			portOK := domainPort == "" || uPort == domainPort
			if schemeOK && uHost == expectedHost && portOK {
				return formatCanonicalOrigin(uScheme, uHost, uPort)
			}
		}
	}

	return formatCanonicalOrigin(defaultScheme, expectedHost, domainPort)
}

// HandleCreateOpenBinding handles POST /api/v1/artifact-v2/apps/{id}/open-binding.
// It verifies the human JWT, resolves the conversation's single active Bot via
// topicAgent, validates viewer access and private Bot-owner isolation against
// catsco-artifacts, and mints an open_ref in the existing artifactOpenBindingStore
// so the V2 sidebar plugs directly into server/artifact_webmcp.go unchanged.
func (h *ArtifactV2Handler) HandleCreateOpenBinding(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.Enabled() || h.db == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_v2_unavailable"})
		return
	}
	if h.hub == nil || h.hub.artifactOpenBindings == nil || h.hub.artifactOpenBindings.store == nil ||
		h.hub.artifactOpenBindings.hub == nil || h.hub.artifactOpenBindings.hub.db == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_open_binding_unavailable"})
		return
	}

	claims, status, errMsg := ownerClaimsFromRequest(r, h.db.GetUser)
	if status != 0 {
		writeJSON(w, status, map[string]string{"error": errMsg})
		return
	}
	token := extractToken(r)
	fingerprint := sha256.Sum256([]byte(token))

	user, err := h.db.GetUser(claims.UID)
	if err != nil || user == nil || user.State != 0 || user.AccountType != types.AccountHuman {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	artifactID := strings.TrimSpace(r.PathValue("id"))
	if !isValidArtifactV2Ref(artifactID) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_artifact_ref"})
		return
	}

	if r.Body == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_topic_invalid"})
		return
	}
	var req struct {
		TopicID string `json:"topic_id"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_request_invalid"})
		return
	}
	topicID := strings.TrimSpace(req.TopicID)
	if topicID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_topic_invalid"})
		return
	}

	bindings := h.hub.artifactOpenBindings
	agentUID, status, errMsg := bindings.topicAgent(claims.UID, topicID)
	if status != 0 {
		writeJSON(w, status, map[string]string{"error": errMsg})
		return
	}

	resolved, ok := h.resolveArtifactV2Access(r.Context(), user, agentUID, artifactID)
	if !ok {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "artifact_app_not_authorized"})
		return
	}
	if !isValidArtifactV2Slug(resolved.Slug) {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "artifact_v2_invalid_response"})
		return
	}

	now := time.Now().UTC()
	if h.now != nil {
		now = h.now().UTC()
	}

	record := bindings.newBindingRecord(claims, fingerprint, resolved.ID, topicID, agentUID)
	record.AppOrigin = h.buildArtifactV2AppOrigin(resolved.Slug, resolved.URL)
	if !now.Before(record.ExpiresAt) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	issued, err := bindings.store.issue(record, now)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "artifact_open_binding_unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, issued)
}

// ResolveArtifactV2Sidebar verifies that user can access artifactID on
// catsco-artifacts (GET /v1/apps/{id}/access) and returns its canonical
// sidebar identity ({id, title}) for turn-scoped delivery to XiaoBa.
// For private Artifacts, it enforces the same Bot-owner match rule as gateway
// sidebar delivery so a user's private Artifact never leaks to another owner's Bot.
func (h *ArtifactV2Handler) ResolveArtifactV2Sidebar(ctx context.Context, user *types.User, agentUID int64, artifactID string) (*artifactSidebarIdentity, bool) {
	resolved, ok := h.resolveArtifactV2Access(ctx, user, agentUID, artifactID)
	if !ok {
		return nil, false
	}
	return &artifactSidebarIdentity{
		ID:    resolved.ID,
		Title: resolved.Title,
	}, true
}

// resolveTurnArtifactV2Sidebar resolves an incoming turn's artifact_v2_id
// metadata against catsco-artifacts without ever persisting it to message
// history. Shared by HTTP sendMessage, WS P2P handlePub, and WS handleGroupPub.
func (h *Hub) resolveTurnArtifactV2Sidebar(
	ctx context.Context,
	uid int64,
	topic string,
	duplicate bool,
	taskRef *artifactTaskDeliveryRef,
	existingRef *artifactContextDeliveryRef,
	metadata map[string]interface{},
) *artifactContextDeliveryRef {
	if h == nil || h.artifactV2SidebarResolver == nil || h.db == nil ||
		duplicate || taskRef != nil || existingRef != nil || metadata == nil {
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
	sidebar, ok := h.artifactV2SidebarResolver.ResolveArtifactV2Sidebar(ctx, actor, agentUID, artifactID)
	if !ok || sidebar == nil || ctx.Err() != nil {
		return nil
	}
	return &artifactContextDeliveryRef{
		AgentUID: agentUID,
		Sidebar:  sidebar,
	}
}
