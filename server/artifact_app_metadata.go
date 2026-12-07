package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"path"
	"strconv"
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
// An edit keeps unknown provenance rather than claiming it, while a publication
// that was never recorded is recorded from the retry that repeats it.
// Ownership and authorship are separate facts: the artifact belongs to the
// caller's owner, while the creator is the human who asked for the publication
// in that conversation. The two differ when a friend publishes through somebody
// else's bot (§9.3), so neither can be derived from the other.
//
// Nothing is written here. The row is reserved only after the gateway has stored
// the entry (see reserveMetadata), because a request the gateway refuses must not
// leave behind an id that its owner can neither publish nor delete.
func (h *ArtifactAppsHandler) metadataForPublication(ctx context.Context, uid, owner int64, request artifactAppRequest, existing artifactApp, found bool) (store.ArtifactAppMetadata, *artifactAppsFailure) {
	// Without the store there is nowhere for a resolved identity to go, and this
	// path never carried one: every SQL adapter provides it, so this only keeps a
	// store that cannot record metadata from refusing publications it never had
	// to prove.
	if _, ok := h.db.(store.ArtifactAppMetadataStore); !ok {
		return store.ArtifactAppMetadata{}, nil
	}
	item := store.ArtifactAppMetadata{
		AppID:       strings.TrimSpace(request.ID),
		AgentUID:    publisherUID(uid, existing, found),
		OwnerUID:    owner,
		Title:       strings.TrimSpace(request.Title),
		Description: existing.Description,
		IconURL:     existing.IconURL,
	}
	if found {
		// An update keeps the recorded presentation and provenance; only a legacy
		// entry without a row yet is recorded from the gateway's copy. Its creator
		// is resolved again because a publication whose gateway write succeeded
		// but whose reservation never ran is retried as an update, and that retry
		// is then the only record of who asked for the application. A refusal is
		// not fatal on this path — an update may carry no source at all — so an
		// unverified request leaves the creator unrecorded rather than failing.
		if creator, failure := h.verifiedCreator(ctx, uid, request); failure == nil {
			item.CreatorUID = creator
		}
		item.Title = existing.Title
		return item, nil
	}
	creator, failure := h.verifiedCreator(ctx, uid, request)
	if failure != nil {
		return item, failure
	}
	item.CreatorUID = creator
	return item, nil
}

// verifiedCreator resolves the human who asked for this publication: the caller
// when a person is publishing, and the author of the source message when a bot
// publishes on somebody's behalf. The bot's own read access is what verifies
// that message, so the request body never decides who is credited.
func (h *ArtifactAppsHandler) verifiedCreator(ctx context.Context, uid int64, request artifactAppRequest) (int64, *artifactAppsFailure) {
	user, err := h.db.GetUser(uid)
	if err != nil || user == nil {
		return 0, appMetadataFailure()
	}
	if user.AccountType != types.AccountBot {
		return uid, nil
	}
	invalid := &artifactAppsFailure{status: http.StatusBadRequest, value: "artifact_source_message_required"}
	if request.SourceMessageID <= 0 || request.SourceTopicID == "" {
		return 0, invalid
	}
	hub := &Hub{db: h.db}
	if code, _ := hub.validateTopicReadAccess(uid, user.AccountType, request.SourceTopicID); code != 0 {
		return 0, invalid
	}
	messages, err := h.db.GetMessagesSince(request.SourceTopicID, request.SourceMessageID-1, 1)
	if err != nil {
		return 0, appMetadataFailure()
	}
	if len(messages) != 1 || messages[0].ID != request.SourceMessageID || messages[0].TopicID != request.SourceTopicID {
		return 0, invalid
	}
	human, err := h.db.GetUser(messages[0].FromUID)
	if err != nil {
		return 0, appMetadataFailure()
	}
	if human == nil || (human.AccountType != types.AccountHuman && human.AccountType != "") {
		return 0, invalid
	}
	return messages[0].FromUID, nil
}

// reserveMetadata records what a publication resolved once the gateway has
// accepted the entry. Order matters: the row is keyed by app id and belongs to
// one account, so a row written before a refused gateway write would answer 503
// to every later publication of that id, while DELETE has nothing to remove
// because the gateway never stored it. Inserting afterwards keeps the id
// available, and a retry after a lost answer still records the initiator, because
// metadataForPublication re-resolves the same verified source on that path.
func (h *ArtifactAppsHandler) reserveMetadata(ctx context.Context, item store.ArtifactAppMetadata) *artifactAppsFailure {
	metadata, ok := h.db.(store.ArtifactAppMetadataStore)
	if !ok {
		return nil
	}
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
// gateway's records. caller is the authenticated uid, ownerUID the owner the
// listed applications belong to: they are equal for a person's own catalogue and
// differ when an accessible Agent is queried.
func (h *ArtifactAppsHandler) decorateApps(ctx context.Context, caller, ownerUID int64, apps []artifactApp) *artifactAppsFailure {
	// Permission and provenance are platform facts, never trusted gateway fields.
	for i := range apps {
		apps[i].CanManage = false
		apps[i].CanManageAnnotations = false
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
	// A publishing Agent and its owner are read once per catalogue, not once per
	// entry: an owner usually has a handful of Agents and a full list of theirs.
	publishers := make(map[int64]bool, len(apps))
	publishedByBot := func(agentUID int64) bool {
		if bot, seen := publishers[agentUID]; seen {
			return bot
		}
		bot := false
		if user, err := h.db.GetUser(agentUID); err == nil && user != nil {
			bot = user.AccountType == types.AccountBot
		}
		publishers[agentUID] = bot
		return bot
	}
	for i := range apps {
		if item, exists := items[apps[i].ID]; exists {
			apps[i].Title, apps[i].Description, apps[i].IconURL = item.Title, item.Description, item.IconURL
			apps[i].CreatorUID = item.CreatorUID
		}
		agentUID, _ := strconv.ParseInt(strings.TrimSpace(apps[i].Agent), 10, 64)
		// The person behind the artifact manages it, and so does the person who
		// asked for it. A caller acting as the publishing Agent itself is that
		// Agent, not the account behind it, so its own token grants nothing.
		publishingAgent := caller == agentUID
		owning := !publishingAgent && caller == ownerUID
		asked := !publishingAgent && apps[i].CreatorUID == caller
		apps[i].CanManage = owning
		// Direct human publications are owned by the authenticated human.
		if publishingAgent && apps[i].CreatorUID == caller {
			apps[i].CanManage = true
		}
		// Annotation settings only exist for an application published by a bot:
		// the review conversation is held with that Agent.
		apps[i].CanManageAnnotations = (owning || asked) && agentUID > 0 && publishedByBot(agentUID)
	}
	return nil
}

// artifactAppsWantsNames reports whether the caller asked for the presentation
// names. They are opt-in because the same list backs the conversation's registry
// poll every few seconds, which matches addresses and shows no label.
func artifactAppsWantsNames(r *http.Request) bool {
	switch strings.TrimSpace(r.URL.Query().Get("names")) {
	case "1", "true":
		return true
	default:
		return false
	}
}

// decorateAppNames labels each application with the Agent that published it and
// the person who asked for it. Both are decoration: an account that cannot be
// read leaves the label off rather than failing the catalogue, and each uid is
// read once however many applications name it.
func (h *ArtifactAppsHandler) decorateAppNames(ctx context.Context, apps []artifactApp) {
	if h.db == nil {
		return
	}
	names := make(map[int64]string, len(apps))
	displayName := func(uid int64) string {
		if uid <= 0 {
			return ""
		}
		if cached, done := names[uid]; done {
			return cached
		}
		value := ""
		if user, err := h.db.GetUser(uid); err == nil && user != nil {
			value = userDisplayName(user)
			if value == "" {
				value = userUsername(user)
			}
		}
		names[uid] = value
		return value
	}
	for i := range apps {
		agentUID, _ := strconv.ParseInt(strings.TrimSpace(apps[i].Agent), 10, 64)
		apps[i].AgentName = displayName(agentUID)
		apps[i].CreatorName = displayName(apps[i].CreatorUID)
	}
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
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "artifact_app_not_found"})
		return
	}
	apps := []artifactApp{app}
	if failure := h.decorateApps(r.Context(), uid, appOwner, apps); failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}
	// The account behind the artifact edits it; the Agent that published it does
	// not, even with its own credentials. A person who published directly is the
	// account and stays free to edit.
	if !apps[0].CanManage {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "artifact_app_forbidden"})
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
	// The switch is made before the platform writes its own copy. The gateway is
	// what enforces it, so an edit whose switch is refused must not leave a saved
	// presentation behind a page that is still open, and a caller that retries
	// then repeats both halves rather than only the half that worked.
	if input.Visibility != nil && *input.Visibility != apps[0].Visibility {
		if failure := h.setAppVisibility(r.Context(), apps[0], appOwner, *input.Visibility); failure != nil {
			writeArtifactAppsFailure(w, failure)
			return
		}
		apps[0].Visibility = *input.Visibility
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
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, app)
}

// setAppVisibility moves one application between public and private. The
// gateway enforces visibility, so it has to be told through the same
// registration endpoint that created the entry: there is no separate visibility
// route, and the entry must keep its title, key and owner while it changes.
//
// The answer is checked, not assumed. A gateway that predates the field ignores
// it and keeps serving the page publicly, and one that cannot guard the entry
// (no owner recorded) reports it as public too. Answering the request as applied
// would then promise a closed page that is open, so a visibility the gateway did
// not confirm is a failure to report. Only the private direction is verified: a
// gateway that has no notion of the field already serves every entry publicly, so
// asking for public cannot be refused by one, and requiring its echo would fail a
// switch that changed nothing.
func (h *ArtifactAppsHandler) setAppVisibility(ctx context.Context, app artifactApp, owner int64, visibility string) *artifactAppsFailure {
	// The title is not forwarded. The gateway keeps the stored one on an update,
	// and its ceiling is lower than the platform's editable title, so sending the
	// platform's copy would fail a visibility change for a title the platform
	// accepted; the sidebar's presentation comes from the platform's row anyway.
	payload := map[string]any{
		"id":         app.ID,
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
	if err := json.Unmarshal(responseBody, &registration); err != nil || registration.ID != app.ID {
		return &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"}
	}
	if visibility == artifactAppVisibilityPrivate && registration.Visibility != artifactAppVisibilityPrivate {
		return &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_visibility_not_applied"}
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
