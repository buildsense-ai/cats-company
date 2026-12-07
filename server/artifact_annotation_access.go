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
// owner and first publisher. It is narrower than store.ArtifactAppMetadataStore
// because these paths only need one id.
type artifactAppOwnerRows interface {
	ListArtifactAppMetadataByAppIDs(context.Context, []string) (map[string]store.ArtifactAppMetadata, error)
}

// artifactAnnotationRecorded reads the ownership the platform recorded for one
// application: the account it belongs to and the Agent that first published it.
// A missing row answers zeros rather than an error, because "not recorded" is
// the caller's fallback to decide.
func artifactAnnotationRecorded(ctx context.Context, db store.Store, appID string) (int64, int64, error) {
	rows, ok := db.(artifactAppOwnerRows)
	if !ok {
		return 0, 0, nil
	}
	appID = strings.TrimSpace(appID)
	items, err := rows.ListArtifactAppMetadataByAppIDs(ctx, []string{appID})
	if err != nil {
		return 0, 0, err
	}
	if item, exists := items[appID]; exists {
		return item.OwnerUID, item.AgentUID, nil
	}
	return 0, 0, nil
}

// artifactAnnotationAllowed reports whether actorUID may annotate appID. The
// owner is the one the catalogue and the edit routes resolve — the gateway's
// ownerUid, then the recorded row, then the publisher's current owner
// (appOwner) — so annotation settings cannot name a different account than
// listing and editing do. The Agent is the one that published the application:
// grants are filed against that Agent's friend list, which is why a
// conversation with another of the owner's bots still finds them (§9.4). A zero
// hint is filled from the recorded row, which is how the delivery path, with no
// gateway answer at hand, reads the first publisher.
func artifactAnnotationAllowed(ctx context.Context, db store.Store, appID string, ownerUID, publisherUID, actorUID int64) (bool, error) {
	if ownerUID <= 0 || publisherUID <= 0 {
		recordedOwner, recordedPublisher, err := artifactAnnotationRecorded(ctx, db, appID)
		if err != nil {
			return false, err
		}
		if ownerUID <= 0 {
			ownerUID = recordedOwner
		}
		if publisherUID <= 0 {
			publisherUID = recordedPublisher
		}
	}
	if ownerUID <= 0 && publisherUID > 0 {
		owner, err := artifactOwnerFor(db, publisherUID)
		if err != nil {
			return false, err
		}
		ownerUID = owner
	}
	if ownerUID > 0 && ownerUID == actorUID {
		return true, nil
	}
	if publisherUID <= 0 {
		return false, nil
	}
	friends, err := db.AreFriends(actorUID, publisherUID)
	if err != nil || !friends {
		return false, err
	}
	grants, ok := db.(store.ArtifactAnnotationGrantStore)
	if !ok {
		return false, nil
	}
	allowed, err := grants.ListArtifactAnnotationGrants(ctx, appID, publisherUID, ownerUID)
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
	// The owner of an application is resolved exactly as the catalogue, the
	// edit routes and the open binding resolve it. Reading the row first made
	// annotation settings follow a different account whenever the gateway
	// attributed the entry elsewhere.
	ownerUID, err := h.apps.appOwner(r.Context(), app)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	canManage := ownerUID > 0 && claims.UID == ownerUID
	if r.Method == http.MethodGet && !canManage {
		allowed, err := artifactAnnotationAllowed(r.Context(), db, app.ID, ownerUID, agentUID, claims.UID)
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
		if !ok {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
		recordedOwner, _, err := artifactAnnotationRecorded(r.Context(), db, app.ID)
		if err != nil {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
		// The row is written only when it does not carry an owner yet. A row that
		// already names one is left alone: Ensure answers a conflict when the
		// gateway attributes the application to a different account, and that
		// conflict is not a reason to refuse the gateway's owner the settings it
		// can see in its own catalogue (§14.7).
		if recordedOwner <= 0 && metadata.EnsureArtifactAppMetadata(r.Context(), store.ArtifactAppMetadata{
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
