package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// annotationAccessStatusForOwner resolves what actor may do with an
// application. The owner is passed in rather than read from the publishing
// Agent, so the review flow answers with the account the catalogue, the edit
// routes and the open binding name.
func annotationAccessStatusForOwner(ctx context.Context, db store.Store, actor, agent, owner int64, app string) (string, error) {
	manager, err := artifactAnnotationManager(ctx, db, app, owner, actor)
	if err != nil {
		return "", err
	}
	if manager {
		return "owner", nil
	}
	status := "none"
	access, ok := db.(store.ArtifactAnnotationAccessStore)
	if ok {
		mode, err := access.GetArtifactAnnotationMode(ctx, app, agent)
		if err != nil {
			return "", err
		}
		if mode == store.ArtifactAnnotationModeOpen {
			return "approved", nil
		}
		row, err := access.GetArtifactAnnotationAccess(ctx, app, agent, actor)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", err
		}
		if err == nil {
			status = row.Status
		}
		if status == "approved" {
			return status, nil
		}
	}
	if granted, err := artifactAnnotationFriendAllowed(ctx, db, app, agent, owner, actor); granted || err != nil {
		return "approved", err
	}
	return status, nil
}

func (h *ArtifactOpenBindingHandler) reviewApp(r *http.Request, id string) (artifactApp, int64, int, string) {
	if !artifactLaunchAppPattern.MatchString(id) {
		return artifactApp{}, 0, http.StatusBadRequest, "artifact_app_invalid"
	}
	if h.apps == nil || !h.apps.Enabled() {
		return artifactApp{}, 0, http.StatusServiceUnavailable, "artifact_gateway_unavailable"
	}
	app, found, err := h.apps.gatewayApp(r.Context(), id)
	if err != nil {
		return artifactApp{}, 0, http.StatusBadGateway, "artifact_gateway_unavailable"
	}
	agent, parseErr := strconv.ParseInt(app.Agent, 10, 64)
	if !found || parseErr != nil || agent <= 0 {
		return artifactApp{}, 0, http.StatusNotFound, "artifact_app_not_found"
	}
	bot, err := h.hub.db.GetUser(agent)
	if err != nil || bot == nil || bot.State != 0 || bot.AccountType != types.AccountBot {
		return artifactApp{}, 0, http.StatusNotFound, "artifact_app_not_found"
	}
	for _, raw := range append([]string{app.URL}, app.URLs...) {
		if _, ok := gatewayAppOrigin(raw, app.ID, h.origins); !ok {
			return artifactApp{}, 0, http.StatusBadGateway, "artifact_gateway_app_invalid"
		}
	}
	return app, agent, 0, ""
}

func (h *ArtifactOpenBindingHandler) HandleArtifactReviewAccess(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	claims, _, status, code := h.session(r)
	if code != "" {
		openBindingFailure(w, status, code)
		return
	}
	db, ok := h.hub.db.(store.ArtifactAnnotationAccessStore)
	if !ok {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	app, agent, status, code := h.reviewApp(r, r.PathValue("app"))
	if code != "" {
		openBindingFailure(w, status, code)
		return
	}
	owner, err := h.apps.appOwner(r.Context(), app)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	state, err := annotationAccessStatusForOwner(r.Context(), h.hub.db, claims.UID, agent, owner, app.ID)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	isOwner := state == "owner"
	switch r.PathValue("section") {
	case "members":
		if !isOwner {
			openBindingFailure(w, http.StatusForbidden, "artifact_annotation_owner_required")
			return
		}
		rows, err := db.ListArtifactAnnotationAccess(r.Context(), app.ID, agent)
		if err != nil {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
		members := make([]store.ArtifactAnnotationAccess, 0, len(rows))
		for _, row := range rows {
			if row.ViewerUID != claims.UID {
				members = append(members, row)
			}
		}
		mode, err := db.GetArtifactAnnotationMode(r.Context(), app.ID, agent)
		if err != nil {
			openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"members": members, "mode": mode})
		return
	case "conversation":
		h.readAnnotationConversation(w, r, db, app.ID, agent, claims.UID, state)
		return
	case "":
	default:
		openBindingFailure(w, http.StatusNotFound, "not_found")
		return
	}
	if r.Method == http.MethodGet {
		title := app.Title
		if metadata, ok := h.hub.db.(store.ArtifactAppMetadataStore); ok {
			if values, err := metadata.ListArtifactAppMetadata(r.Context(), agent); err == nil {
				if item, ok := values[app.ID]; ok && strings.TrimSpace(item.Title) != "" {
					title = item.Title
				}
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"status": state, "app": map[string]any{"id": app.ID, "title": title}})
		return
	}
	var body struct {
		Action string `json:"action"`
		Viewer int64  `json:"viewer_uid"`
		Note   string `json:"note"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	dec.DisallowUnknownFields()
	if dec.Decode(&body) != nil || utf8.RuneCountInString(body.Note) > 500 {
		openBindingFailure(w, http.StatusBadRequest, "artifact_annotation_request_invalid")
		return
	}
	switch body.Action {
	case "request":
		if isOwner || body.Viewer != 0 {
			openBindingFailure(w, http.StatusBadRequest, "artifact_annotation_request_invalid")
			return
		}
		body.Viewer = claims.UID
	case "approve", "deny", "grant", "revoke":
		if !isOwner {
			openBindingFailure(w, http.StatusForbidden, "artifact_annotation_owner_required")
			return
		}
		person, err := h.hub.db.GetUser(body.Viewer)
		if err != nil || person == nil || person.State != 0 || person.AccountType != types.AccountHuman || body.Viewer == claims.UID {
			openBindingFailure(w, http.StatusBadRequest, "artifact_annotation_member_invalid")
			return
		}
	default:
		openBindingFailure(w, http.StatusBadRequest, "artifact_annotation_request_invalid")
		return
	}
	row, err := db.ChangeArtifactAnnotationAccess(r.Context(), app.ID, agent, body.Viewer, body.Action, strings.TrimSpace(body.Note))
	if errors.Is(err, store.ErrArtifactAnnotationDecision) {
		openBindingFailure(w, http.StatusConflict, "artifact_annotation_status_changed")
		return
	}
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": row.Status})
}

func (h *ArtifactOpenBindingHandler) readAnnotationConversation(w http.ResponseWriter, r *http.Request, db store.ArtifactAnnotationAccessStore, app string, agent, viewer int64, state string) {
	if state != "approved" && state != "owner" {
		openBindingFailure(w, http.StatusForbidden, "artifact_annotation_approval_required")
		return
	}
	row, err := db.GetArtifactAnnotationAccess(r.Context(), app, agent, viewer)
	if errors.Is(err, sql.ErrNoRows) || err == nil && row.GroupID == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"messages": []any{}})
		return
	}
	if err != nil {
		openBindingFailure(w, http.StatusForbidden, "artifact_annotation_approval_required")
		return
	}
	messages, err := h.hub.db.GetLatestMessages(fmt.Sprintf("grp_%d", row.GroupID), 50, 0)
	if err != nil {
		openBindingFailure(w, http.StatusServiceUnavailable, "artifact_annotation_conversation_unavailable")
		return
	}
	result := make([]map[string]any, 0, len(messages))
	for _, message := range messages {
		if message == nil || (message.FromUID != agent && message.FromUID != viewer) {
			continue
		}
		content := decodeStoredContent(message.Content)
		displayType := inferDisplayTypeFromStoredMessage(message.MsgType, message.Content, message.ContentBlocks)
		if isInternalAgentWorkingMessage(displayType, content, message.ContentBlocks) {
			continue
		}
		blocks := make([]types.ContentBlock, 0, len(message.ContentBlocks))
		for _, block := range message.ContentBlocks {
			switch block.Type {
			case "text", "assistant_text", "image", "file", "voice", "video", "link":
				blocks = append(blocks, types.ContentBlock{Type: block.Type, Text: block.Text, Payload: block.Payload})
			}
		}
		entry := map[string]any{
			"id": message.ID, "from_agent": message.FromUID == agent, "content": content,
			"msg_type": displayType, "content_blocks": blocks,
		}
		// Only expose the reviewer's own comment text for this application.
		if raw, ok := message.Metadata[gatewayAnnotationsMetadataKey]; ok && message.FromUID == viewer {
			if doc, err := normalizeGatewayAnnotations(raw); err == nil && doc != nil && doc.AgentUID == agent && doc.AppID == app && len(doc.Annotations) > 1 {
				comments := make([]string, 0, len(doc.Annotations))
				for _, note := range doc.Annotations {
					comments = append(comments, note.Body)
				}
				entry["annotation_comments"] = comments
			}
		}
		result = append(result, entry)
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": result})
}

func (h *ArtifactOpenBindingHandler) prepareReviewLaunch(r *http.Request, id string) (artifactOpenBindingRecord, artifactApp, int, string) {
	var empty artifactOpenBindingRecord
	claims, fingerprint, status, code := h.session(r)
	if code != "" {
		return empty, artifactApp{}, status, code
	}
	app, agent, status, code := h.reviewApp(r, id)
	if code != "" {
		return empty, artifactApp{}, status, code
	}
	db, ok := h.hub.db.(store.ArtifactAnnotationAccessStore)
	if !ok {
		return empty, artifactApp{}, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable"
	}
	owner, err := h.apps.appOwner(r.Context(), app)
	if err != nil {
		return empty, artifactApp{}, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable"
	}
	state, err := annotationAccessStatusForOwner(r.Context(), h.hub.db, claims.UID, agent, owner, id)
	if err != nil || (state != "owner" && state != "approved") {
		return empty, artifactApp{}, http.StatusForbidden, "artifact_annotation_approval_required"
	}
	mayOpenWithoutReviewGrant := state == "owner"
	if !mayOpenWithoutReviewGrant {
		mayOpenWithoutReviewGrant, err = artifactAnnotationFriendAllowed(r.Context(), h.hub.db, id, agent, owner, claims.UID)
		if err != nil {
			return empty, artifactApp{}, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable"
		}
	}
	groupID, err := db.OpenArtifactAnnotationGroup(r.Context(), id, agent, claims.UID, mayOpenWithoutReviewGrant)
	if errors.Is(err, store.ErrArtifactAnnotationDecision) {
		return empty, artifactApp{}, http.StatusForbidden, "artifact_annotation_approval_required"
	}
	if err != nil {
		return empty, artifactApp{}, http.StatusServiceUnavailable, "artifact_annotation_access_unavailable"
	}
	topic := fmt.Sprintf("grp_%d", groupID)
	record := h.newBindingRecord(claims, fingerprint, id, topic, agent)
	record.annotationReview = true
	return record, app, 0, ""
}
