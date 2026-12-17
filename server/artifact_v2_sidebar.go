package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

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

// ResolveArtifactV2Sidebar verifies that user can access artifactID on
// catsco-artifacts (GET /v1/apps/{id}/access) and returns its canonical
// sidebar identity ({id, title}) for turn-scoped delivery to XiaoBa.
// For private Artifacts, it enforces the same Bot-owner match rule as gateway
// sidebar delivery so a user's private Artifact never leaks to another owner's Bot.
func (h *ArtifactV2Handler) ResolveArtifactV2Sidebar(ctx context.Context, user *types.User, agentUID int64, artifactID string) (*artifactSidebarIdentity, bool) {
	if !h.Enabled() || user == nil || user.ID <= 0 || agentUID <= 0 {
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
	h.attachUpstreamIdentityCookie(upReq, user)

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
		Allowed    bool   `json:"allowed"`
		AppID      string `json:"app_id"`
		Slug       string `json:"slug"`
		Title      string `json:"title"`
		Visibility string `json:"visibility"`
		OwnerID    string `json:"owner_id"`
		IsOwner    bool   `json:"is_owner"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32<<10)).Decode(&access); err != nil {
		return nil, false
	}
	if !access.Allowed {
		return nil, false
	}

	vis := strings.ToLower(strings.TrimSpace(access.Visibility))
	if vis != "friends" && vis != "public" {
		// Private (or unspecified) Artifact: the target Bot must belong to the
		// Artifact's owner, matching server/artifact_context_gateway_sidebar.go.
		botOwnerUID, err := artifactOwnerFor(h.db, agentUID)
		if err != nil || botOwnerUID <= 0 {
			return nil, false
		}
		appOwnerUID := user.ID
		if rawOwner := strings.TrimSpace(access.OwnerID); rawOwner != "" {
			parsedOwner, parseErr := strconv.ParseInt(rawOwner, 10, 64)
			if parseErr != nil || parsedOwner <= 0 {
				return nil, false
			}
			appOwnerUID = parsedOwner
		}
		if botOwnerUID != appOwnerUID {
			return nil, false
		}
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
