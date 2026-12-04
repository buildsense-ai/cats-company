package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const artifactAnnotationPermissionRequired = "artifact_annotation_permission_required"

var errArtifactAnnotationPermissionRequired = errors.New(artifactAnnotationPermissionRequired)

// artifactAppOwnerRows is the read that recovers an application's recorded
// owner. It is narrower than store.ArtifactAppMetadataStore because this path
// only needs the owner of one id.
type artifactAppOwnerRows interface {
	ListArtifactAppMetadataByAppIDs(context.Context, []string) (map[string]store.ArtifactAppMetadata, error)
}

// artifactAnnotationOwner resolves the account that owns the application: the
// person who published it, not the bot that hosts it. Ownership belongs to
// people (§14.7), so the row's owner_uid is authoritative and the Agent's owner
// is only the fallback for an entry that has no row. Grants are filed under this
// value, which is what lets the owner of an application published through
// somebody else's bot administer annotations on it (§9.3).
func artifactAnnotationOwner(ctx context.Context, db store.Store, appID string, agentUID int64) (int64, error) {
	if rows, ok := db.(artifactAppOwnerRows); ok {
		items, err := rows.ListArtifactAppMetadataByAppIDs(ctx, []string{appID})
		if err != nil {
			return 0, err
		}
		if item, exists := items[strings.TrimSpace(appID)]; exists && item.OwnerUID > 0 {
			return item.OwnerUID, nil
		}
	}
	return db.GetBotOwner(agentUID)
}

func artifactAnnotationAllowed(ctx context.Context, db store.Store, appID string, agentUID, actorUID int64) (bool, error) {
	ownerUID, err := artifactAnnotationOwner(ctx, db, appID, agentUID)
	if err != nil || ownerUID <= 0 {
		return false, err
	}
	if ownerUID == actorUID {
		return true, nil
	}
	friends, err := db.AreFriends(actorUID, agentUID)
	if err != nil || !friends {
		return false, err
	}
	grants, ok := db.(store.ArtifactAnnotationGrantStore)
	if !ok {
		return false, nil
	}
	allowed, err := grants.ListArtifactAnnotationGrants(ctx, appID, agentUID, ownerUID)
	return allowed[actorUID], err
}

type artifactAnnotationFriend struct {
	UID     int64  `json:"uid"`
	Name    string `json:"name"`
	Granted bool   `json:"granted"`
}

func (h *ArtifactOpenBindingHandler) HandleAnnotationAccess(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	claims, _, status, code := h.session(r)
	if status != 0 {
		openBindingFailure(w, status, code)
		return
	}
	appID := strings.TrimSpace(r.URL.Query().Get("app"))
	if !artifactLaunchAppPattern.MatchString(appID) {
		openBindingFailure(w, http.StatusBadRequest, "artifact_app_invalid")
		return
	}
	if h.apps == nil || !h.apps.Enabled() {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_gateway_unavailable")
		return
	}
	app, found, err := h.apps.gatewayApp(r.Context(), appID)
	if err != nil {
		openBindingFailure(w, http.StatusBadGateway, "artifact_gateway_unavailable")
		return
	}
	agentUID, parseErr := strconv.ParseInt(app.Agent, 10, 64)
	if !found || parseErr != nil || agentUID <= 0 {
		openBindingFailure(w, http.StatusNotFound, "artifact_app_not_found")
		return
	}
	db := h.hub.db
	agent, err := db.GetUser(agentUID)
	if err != nil || agent == nil || agent.AccountType != types.AccountBot || agent.State != 0 {
		openBindingFailure(w, http.StatusNotFound, "artifact_app_not_found")
		return
	}
	ownerUID, err := artifactAnnotationOwner(r.Context(), db, app.ID, agentUID)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	canManage := ownerUID > 0 && claims.UID == ownerUID
	if r.Method == http.MethodGet && !canManage {
		allowed, err := artifactAnnotationAllowed(r.Context(), db, app.ID, agentUID, claims.UID)
		if err != nil {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"allowed": allowed, "can_manage": false})
		return
	}
	if !canManage {
		openBindingFailure(w, http.StatusForbidden, artifactAnnotationPermissionRequired)
		return
	}
	grants, ok := db.(store.ArtifactAnnotationGrantStore)
	if !ok {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	if r.Method == http.MethodPut {
		h.setAnnotationAccess(w, r, grants, app, agentUID, ownerUID)
		return
	}
	friends, err := db.GetFriends(agentUID)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	list, err := grants.ListArtifactAnnotationGrants(r.Context(), app.ID, agentUID, ownerUID)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	result := make([]artifactAnnotationFriend, 0, len(friends))
	for _, friend := range friends {
		if friend == nil || friend.AccountType != types.AccountHuman || friend.ID == ownerUID {
			continue
		}
		name := friend.DisplayName
		if name == "" {
			name = friend.Username
		}
		result = append(result, artifactAnnotationFriend{UID: friend.ID, Name: name, Granted: list[friend.ID]})
	}
	writeJSON(w, http.StatusOK, map[string]any{"allowed": true, "can_manage": true, "friends": result})
}

func (h *ArtifactOpenBindingHandler) setAnnotationAccess(w http.ResponseWriter, r *http.Request,
	grants store.ArtifactAnnotationGrantStore, app artifactApp, agentUID, ownerUID int64) {
	var input struct {
		FriendUID int64 `json:"friend_uid"`
		Granted   *bool `json:"granted"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if json.NewDecoder(r.Body).Decode(&input) != nil || input.FriendUID <= 0 || input.FriendUID == ownerUID || input.Granted == nil {
		openBindingFailure(w, http.StatusBadRequest, "artifact_request_invalid")
		return
	}
	db := h.hub.db
	if *input.Granted {
		friend, err := db.GetUser(input.FriendUID)
		if err != nil || friend == nil || friend.AccountType != types.AccountHuman || friend.State != 0 {
			openBindingFailure(w, http.StatusForbidden, "artifact_annotation_friend_required")
			return
		}
		isFriend, err := db.AreFriends(input.FriendUID, agentUID)
		if err != nil || !isFriend {
			openBindingFailure(w, http.StatusForbidden, "artifact_annotation_friend_required")
			return
		}
		metadata, ok := db.(store.ArtifactAppMetadataStore)
		// The row is keyed by app id and belongs to the owner, so the reservation
		// carries it: without it an existing row would look like somebody else's
		// and the grant would answer 503 for every application that already has
		// metadata (§14.7).
		if !ok || metadata.EnsureArtifactAppMetadata(r.Context(), store.ArtifactAppMetadata{
			AppID: app.ID, AgentUID: agentUID, OwnerUID: ownerUID, Title: app.Title, Description: app.Description, IconURL: app.IconURL,
		}) != nil {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
	}
	if err := grants.SetArtifactAnnotationGrant(r.Context(), app.ID, agentUID, ownerUID, input.FriendUID, *input.Granted); err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	list, err := grants.ListArtifactAnnotationGrants(r.Context(), app.ID, agentUID, ownerUID)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"granted": list[input.FriendUID]})
}
