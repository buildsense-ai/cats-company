package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func appMetadataFailure() *artifactAppsFailure {
	return &artifactAppsFailure{status: http.StatusServiceUnavailable, value: "artifact_management_unavailable"}
}

func (h *ArtifactAppsHandler) findApp(ctx context.Context, id string) (artifactApp, bool, *artifactAppsFailure) {
	_, body, failure := h.call(ctx, http.MethodGet, artifactAppsGatewayPath, nil)
	if failure != nil {
		return artifactApp{}, false, failure
	}
	var result struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return artifactApp{}, false, &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"}
	}
	for _, app := range result.Apps {
		if app.ID == id {
			return app, true, nil
		}
	}
	return artifactApp{}, false, nil
}

// A bot supplies the original request message, never an arbitrary creator UID.
// Legacy applications keep unknown provenance rather than being claimed on edit.
// Ownership and authorship are separate facts: the artifact belongs to the
// caller's owner, while the creator is the human who asked for the publication
// in that conversation. The two differ when a friend publishes through somebody
// else's bot (§9.3), so neither can be derived from the other.
func (h *ArtifactAppsHandler) prepareMetadata(ctx context.Context, uid, owner int64, request artifactAppRequest, existing artifactApp, found bool) *artifactAppsFailure {
	metadata, ok := h.db.(store.ArtifactAppMetadataStore)
	if !ok {
		return nil
	}
	items, err := metadata.ListArtifactAppMetadata(ctx, owner)
	if err != nil {
		return appMetadataFailure()
	}
	id := strings.TrimSpace(request.ID)
	if _, exists := items[id]; exists {
		return nil
	}
	creator := int64(0)
	title := strings.TrimSpace(request.Title)
	if found {
		title = existing.Title
	} else {
		user, err := h.db.GetUser(uid)
		if err != nil || user == nil {
			return appMetadataFailure()
		}
		creator = uid
		if user.AccountType == types.AccountBot {
			invalid := &artifactAppsFailure{status: http.StatusBadRequest, value: "artifact_source_message_required"}
			if request.SourceMessageID <= 0 || request.SourceTopicID == "" {
				return invalid
			}
			hub := &Hub{db: h.db}
			if code, _ := hub.validateTopicReadAccess(uid, user.AccountType, request.SourceTopicID); code != 0 {
				return invalid
			}
			messages, err := h.db.GetMessagesSince(request.SourceTopicID, request.SourceMessageID-1, 1)
			if err != nil {
				return appMetadataFailure()
			}
			if len(messages) != 1 || messages[0].ID != request.SourceMessageID || messages[0].TopicID != request.SourceTopicID {
				return invalid
			}
			creator = messages[0].FromUID
			human, err := h.db.GetUser(creator)
			if err != nil {
				return appMetadataFailure()
			}
			if human == nil || (human.AccountType != types.AccountHuman && human.AccountType != "") {
				return invalid
			}
		}
	}
	// Reserve once before publishing so retries cannot change the initiator, even
	// if publishing succeeds but its response is lost. Content retries preserve it.
	// agent_uid records the first publisher: a retry through another one of the
	// owner's bots must not take authorship away from the bot that started it.
	item := store.ArtifactAppMetadata{AppID: id, AgentUID: publisherUID(uid, existing, found), OwnerUID: owner, CreatorUID: creator, Title: title, Description: existing.Description, IconURL: existing.IconURL}
	if err := metadata.EnsureArtifactAppMetadata(ctx, item); err != nil {
		// The conflict this reports is an operator problem, not a caller's: the
		// row belongs to an account this publication did not resolve to. Log the
		// two identities so it can be traced without reproducing the request.
		log.Printf("[artifact_apps] metadata could not be reserved app=%s owner=%d agent=%d: %v", item.AppID, item.OwnerUID, item.AgentUID, err)
		return appMetadataFailure()
	}
	return nil
}

// decorateApps merges the platform's presentation and permissions into the
// gateway's records. viewerOwner is the caller's effective owner, ownerUID the
// owner the listed applications belong to: they are equal for the caller's own
// artifacts and differ when an accessible Agent is queried.
func (h *ArtifactAppsHandler) decorateApps(ctx context.Context, viewerOwner, ownerUID int64, apps []artifactApp) *artifactAppsFailure {
	// Permission and provenance are platform facts, never trusted gateway fields.
	for i := range apps {
		apps[i].CanManage = false
		apps[i].CreatorUID = 0
		// A legacy gateway entry records no owner. Say so instead of filling one
		// in: it is listed under the owner derived from its first publisher, but
		// the empty value is what tells an operator the entry predates ownership.
		if apps[i].Visibility == "" {
			apps[i].Visibility = artifactAppVisibilityPublic
		}
	}
	metadata, ok := h.db.(store.ArtifactAppMetadataStore)
	if !ok {
		return nil
	}
	items, err := metadata.ListArtifactAppMetadata(ctx, ownerUID)
	if err != nil {
		return appMetadataFailure()
	}
	for i := range apps {
		if item, exists := items[apps[i].ID]; exists {
			apps[i].Title, apps[i].Description, apps[i].IconURL = item.Title, item.Description, item.IconURL
			apps[i].CreatorUID = item.CreatorUID
		}
		// Only the owner may manage an artifact; which bot published it and who
		// asked for it no longer grant anything.
		apps[i].CanManage = viewerOwner == ownerUID
	}
	return nil
}

func (h *ArtifactAppsHandler) handleMetadataUpdate(w http.ResponseWriter, r *http.Request) {
	uid, ok := h.caller(w, r)
	if !ok {
		return
	}
	metadata, available := h.db.(store.ArtifactAppMetadataStore)
	if !available {
		writeArtifactAppsFailure(w, appMetadataFailure())
		return
	}
	id, valid := artifactAppsItemID(r.URL.Path)
	if !valid {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "artifact_app_not_found"})
		return
	}
	owner, ok := h.callerOwner(w, r, uid)
	if !ok {
		return
	}
	app, found, failure := h.findApp(r.Context(), id)
	if failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}
	if !found {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "artifact_app_not_found"})
		return
	}
	appOwner, err := h.appOwner(r.Context(), app)
	if err != nil {
		writeArtifactAppsFailure(w, appMetadataFailure())
		return
	}
	if appOwner != owner {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "artifact_app_forbidden"})
		return
	}
	apps := []artifactApp{app}
	if failure := h.decorateApps(r.Context(), owner, appOwner, apps); failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}
	body, ok := readArtifactAppsBody(w, r)
	if !ok {
		return
	}
	// Full presentation replacement, with no tunnel or ownership fields accepted.
	var input struct {
		Title       string  `json:"title"`
		Description string  `json:"description"`
		IconURL     string  `json:"icon_url"`
		Visibility  *string `json:"visibility"`
	}
	if json.Unmarshal(body, &input) != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_request_invalid"})
		return
	}
	if input.Visibility != nil && *input.Visibility != artifactAppVisibilityPublic && *input.Visibility != artifactAppVisibilityPrivate {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_app_visibility_invalid"})
		return
	}
	input.Title, input.Description, input.IconURL = strings.TrimSpace(input.Title), strings.TrimSpace(input.Description), strings.TrimSpace(input.IconURL)
	if input.Title == "" || utf8.RuneCountInString(input.Title) > artifactAppsMaxTitleLen || strings.ContainsAny(input.Title, "\r\n\x00") || utf8.RuneCountInString(input.Description) > 1000 || strings.ContainsRune(input.Description, '\x00') || !validAppIconURL(input.IconURL) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "artifact_app_metadata_invalid"})
		return
	}
	item := store.ArtifactAppMetadata{AppID: id, AgentUID: publisherUID(uid, app, true), OwnerUID: appOwner, CreatorUID: apps[0].CreatorUID, Title: input.Title, Description: input.Description, IconURL: input.IconURL}
	if err := metadata.EnsureArtifactAppMetadata(r.Context(), item); err != nil {
		log.Printf("[artifact_apps] metadata could not be ensured app=%s owner=%d agent=%d: %v", item.AppID, item.OwnerUID, item.AgentUID, err)
		writeArtifactAppsFailure(w, appMetadataFailure())
		return
	}
	if err := metadata.UpdateArtifactAppMetadata(r.Context(), item); err != nil {
		writeArtifactAppsFailure(w, appMetadataFailure())
		return
	}
	app = apps[0]
	app.Title, app.Description, app.IconURL = input.Title, input.Description, input.IconURL
	if input.Visibility != nil && *input.Visibility != app.Visibility {
		if failure := h.setAppVisibility(r.Context(), app, appOwner, *input.Visibility); failure != nil {
			writeArtifactAppsFailure(w, failure)
			return
		}
		app.Visibility = *input.Visibility
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, app)
}

// setAppVisibility moves one application between public and private. The
// gateway enforces visibility, so it has to be told through the same
// registration endpoint that created the entry: there is no separate visibility
// route, and the entry must keep its title, key and owner while it changes.
func (h *ArtifactAppsHandler) setAppVisibility(ctx context.Context, app artifactApp, owner int64, visibility string) *artifactAppsFailure {
	payload := map[string]any{
		"id":         app.ID,
		"title":      app.Title,
		"agent":      app.Agent,
		"ownerUid":   fmt.Sprint(owner),
		"visibility": visibility,
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return &artifactAppsFailure{status: http.StatusInternalServerError, value: "artifact_request_invalid"}
	}
	_, responseBody, failure := h.call(ctx, http.MethodPost, artifactAppsGatewayPath, encoded)
	if failure != nil {
		return failure
	}
	var registration artifactAppRegistration
	if err := json.Unmarshal(responseBody, &registration); err != nil || registration.ID == "" {
		return &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"}
	}
	return nil
}

func validAppIconURL(value string) bool {
	if value == "" {
		return true
	}
	if len(value) > 2048 || strings.ContainsAny(value, "\r\n\x00\\") {
		return false
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.User != nil {
		return false
	}
	return (parsed.Scheme == "https" && parsed.Host != "") || (parsed.Scheme == "" && parsed.Host == "" && strings.HasPrefix(path.Clean(parsed.Path), "/uploads/"))
}
