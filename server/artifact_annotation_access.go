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

// artifactAppOwnerRows is the read that recovers what the platform recorded for
// an application when it was published. It is narrower than
// store.ArtifactAppMetadataStore because these paths need one row by id.
type artifactAppOwnerRows interface {
	ListArtifactAppMetadataByAppIDs(context.Context, []string) (map[string]store.ArtifactAppMetadata, error)
}

// artifactAnnotationRecorded reads the ownership the platform recorded for one
// application: the account it belongs to, the Agent that first published it, and
// the person who asked for it. A missing row answers false rather than an error,
// because "not recorded" is the caller's fallback to decide.
func artifactAnnotationRecorded(ctx context.Context, db store.Store, appID string) (store.ArtifactAppMetadata, bool, error) {
	rows, ok := db.(artifactAppOwnerRows)
	if !ok {
		return store.ArtifactAppMetadata{}, false, nil
	}
	appID = strings.TrimSpace(appID)
	items, err := rows.ListArtifactAppMetadataByAppIDs(ctx, []string{appID})
	if err != nil {
		return store.ArtifactAppMetadata{}, false, err
	}
	item, exists := items[appID]
	return item, exists, nil
}

// artifactAnnotationIdentities fills the owner and the publisher a caller could
// not supply. The delivery path has no gateway answer at hand, so it reads the
// recorded row instead; the publisher's current owner is the last resort, the
// same fallback the catalogue takes for an entry the platform never attributed.
func artifactAnnotationIdentities(ctx context.Context, db store.Store, appID string, ownerUID, publisherUID int64) (int64, int64, error) {
	if ownerUID > 0 && publisherUID > 0 {
		return ownerUID, publisherUID, nil
	}
	recorded, exists, err := artifactAnnotationRecorded(ctx, db, appID)
	if err != nil {
		return 0, 0, err
	}
	if exists {
		if ownerUID <= 0 {
			ownerUID = recorded.OwnerUID
		}
		if publisherUID <= 0 {
			publisherUID = recorded.AgentUID
		}
	}
	if ownerUID <= 0 && publisherUID > 0 {
		owner, err := artifactOwnerFor(db, publisherUID)
		switch {
		case err == nil:
			ownerUID = owner
		case exists && recorded.CreatorUID > 0:
			// The publishing bot has no record to read its owner from. The account
			// that asked for the publication is then the only person the record
			// names, which is the fallback the catalogue takes for the same state.
			ownerUID = recorded.CreatorUID
		default:
			return 0, 0, err
		}
	}
	// A publisher that is its own owner has no human behind it, so the recorded
	// creator answers here exactly as it does in the catalogue.
	if ownerUID == publisherUID && exists && recorded.CreatorUID > 0 {
		ownerUID = recorded.CreatorUID
	}
	return ownerUID, publisherUID, nil
}

// artifactAnnotationPublisher reads the Agent that published the application.
// When nothing was recorded, the Agent the message addresses answers instead: a
// legacy entry without a row was published by the conversation's Agent, which is
// the only Agent a gateway annotation document can name (§9.4).
func artifactAnnotationPublisher(ctx context.Context, db store.Store, appID string, fallback int64) (int64, error) {
	recorded, exists, err := artifactAnnotationRecorded(ctx, db, appID)
	if err != nil {
		return 0, err
	}
	if exists && recorded.AgentUID > 0 {
		return recorded.AgentUID, nil
	}
	return fallback, nil
}

// artifactAnnotationAllowed reports whether actorUID may annotate appID. The
// owner is the one the catalogue and the edit routes resolve — the gateway's
// ownerUid, then the recorded row, then the publisher's current owner
// (appOwner) — so annotation settings cannot name a different account than
// listing and editing do. The Agent is the one that published the application:
// grants are filed against that Agent's friend list, which is why a conversation
// with another of the owner's bots still finds them (§9.4). A zero hint is
// filled from the recorded row, which is how the delivery path, with no gateway
// answer at hand, reads the first publisher.
func artifactAnnotationAllowed(ctx context.Context, db store.Store, appID string, ownerUID, publisherUID, actorUID int64) (bool, error) {
	ownerUID, publisherUID, err := artifactAnnotationIdentities(ctx, db, appID, ownerUID, publisherUID)
	if err != nil {
		return false, err
	}
	if actorUID <= 0 {
		return false, nil
	}
	status, err := annotationAccessStatusForOwner(ctx, db, actorUID, publisherUID, ownerUID, appID)
	return status == "owner" || status == "approved", err
}

// artifactAnnotationManager reports whether actorUID decides who may annotate
// this application: its owner, and the person who asked for it. The creator is
// read by application id rather than from the owner's list, because the row is
// the only place that records who asked, and it answers for an application whose
// owner moved.
func artifactAnnotationManager(ctx context.Context, db store.Store, appID string, ownerUID, actorUID int64) (bool, error) {
	if actorUID <= 0 {
		return false, nil
	}
	if ownerUID > 0 && ownerUID == actorUID {
		return true, nil
	}
	recorded, exists, err := artifactAnnotationRecorded(ctx, db, appID)
	if err != nil {
		return false, err
	}
	return exists && recorded.CreatorUID > 0 && recorded.CreatorUID == actorUID, nil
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
	// The owner of an application is resolved exactly as the catalogue, the
	// edit routes and the open binding resolve it. Reading the row first made
	// annotation settings follow a different account whenever the gateway
	// attributed the entry elsewhere.
	ownerUID, err := h.apps.appOwner(r.Context(), app)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	canManage, err := artifactAnnotationManager(r.Context(), db, app.ID, ownerUID, claims.UID)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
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
		if !ok {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
		recorded, exists, err := artifactAnnotationRecorded(r.Context(), db, app.ID)
		if err != nil {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
		// The row is written only when it does not carry an owner yet. A row that
		// already names one is left alone: Ensure answers a conflict when the
		// gateway attributes the application to a different account, and that
		// conflict is not a reason to refuse the gateway's owner the settings it
		// can see in its own catalogue (§14.7).
		if (!exists || recorded.OwnerUID <= 0) && metadata.EnsureArtifactAppMetadata(r.Context(), store.ArtifactAppMetadata{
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
