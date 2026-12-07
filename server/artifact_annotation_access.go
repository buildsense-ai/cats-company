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

func artifactAnnotationAllowed(ctx context.Context, db store.Store, appID string, agentUID, actorUID int64) (bool, error) {
	status, err := annotationAccessStatus(ctx, db, actorUID, agentUID, appID)
	return status == "owner" || status == "approved", err
}

func artifactAnnotationManager(ctx context.Context, db store.Store, appID string, agentUID, ownerUID, actorUID int64) (bool, error) {
	if actorUID <= 0 {
		return false, nil
	}
	if ownerUID == actorUID {
		return true, nil
	}
	metadata, ok := db.(store.ArtifactAppMetadataStore)
	if !ok {
		return false, nil
	}
	items, err := metadata.ListArtifactAppMetadata(ctx, agentUID)
	return items[appID].CreatorUID == actorUID, err
}

func artifactAnnotationFriendAllowed(ctx context.Context, db store.Store, appID string, agentUID, ownerUID, actorUID int64) (bool, error) {
	if ownerUID <= 0 {
		return false, nil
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
	ownerUID, err := db.GetBotOwner(agentUID)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	canManage, err := artifactAnnotationManager(r.Context(), db, app.ID, agentUID, ownerUID, claims.UID)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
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
	mode := store.ArtifactAnnotationModeApproval
	if access, ok := db.(store.ArtifactAnnotationAccessStore); ok {
		mode, err = access.GetArtifactAnnotationMode(r.Context(), app.ID, agentUID)
		if err != nil {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"allowed": true, "can_manage": true, "friends": result, "mode": mode})
}

func (h *ArtifactOpenBindingHandler) setAnnotationAccess(w http.ResponseWriter, r *http.Request,
	grants store.ArtifactAnnotationGrantStore, app artifactApp, agentUID, ownerUID int64) {
	var input struct {
		FriendUID int64  `json:"friend_uid"`
		Granted   *bool  `json:"granted"`
		Mode      string `json:"mode"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if json.NewDecoder(r.Body).Decode(&input) != nil {
		openBindingFailure(w, http.StatusBadRequest, "artifact_request_invalid")
		return
	}
	db := h.hub.db
	if input.Mode != "" {
		if input.FriendUID != 0 || input.Granted != nil || (input.Mode != store.ArtifactAnnotationModeApproval && input.Mode != store.ArtifactAnnotationModeOpen) {
			openBindingFailure(w, http.StatusBadRequest, "artifact_request_invalid")
			return
		}
		access, ok := db.(store.ArtifactAnnotationAccessStore)
		if !ok || access.SetArtifactAnnotationMode(r.Context(), app.ID, agentUID, input.Mode) != nil {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"mode": input.Mode})
		return
	}
	if input.FriendUID <= 0 || input.FriendUID == ownerUID || input.Granted == nil {
		openBindingFailure(w, http.StatusBadRequest, "artifact_request_invalid")
		return
	}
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
		if !ok || metadata.EnsureArtifactAppMetadata(r.Context(), store.ArtifactAppMetadata{
			AppID: app.ID, AgentUID: agentUID, Title: app.Title, Description: app.Description, IconURL: app.IconURL,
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
