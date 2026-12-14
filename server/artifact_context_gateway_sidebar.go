package server

import (
	"context"
	"net/http"
	"strings"

	"github.com/openchat/openchat/server/store/types"
)

const (
	artifactSidebarOpenRefKey = "artifact_sidebar_open_ref"
	artifactSidebarContextKey = "artifact_sidebar"
)

type artifactSidebarIdentity struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Resolve the sending browser's existing open binding once, at message ingress.
// Neither the open ref nor the resolved identity is written to message history.
func (h *Hub) resolveArtifactSidebar(ctx context.Context, uid int64, topic string, metadata map[string]interface{}, fingerprint [32]byte) *artifactContextDeliveryRef {
	ref, _ := metadata[artifactSidebarOpenRefKey].(string)
	if ref == "" || fingerprint == ([32]byte{}) || h.artifactOpenBindings == nil {
		return nil
	}
	bindings := h.artifactOpenBindings
	binding, ok := bindings.store.lookup(ref, uid, fingerprint, bindings.now(), false)
	if !ok || binding.TopicID != topic || binding.annotationReview {
		return nil
	}
	actor, err := h.db.GetUser(uid)
	if err != nil || actor == nil || actor.State != 0 || actor.AccountType != types.AccountHuman {
		return nil
	}
	current, code, _ := bindings.topicAgent(uid, topic)
	if code != 0 || current != binding.AgentUID {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, artifactContextResolutionTimeout)
	defer cancel()
	request := (&http.Request{}).WithContext(ctx)
	app, code, _ := bindings.authorizedApp(request, binding.AppID, current, uid)
	if code != 0 || ctx.Err() != nil {
		return nil
	}
	// A person opening their own private App does not share it with another owner's Bot.
	if app.Visibility == artifactAppVisibilityPrivate {
		owner, err := bindings.apps.ownerFor(ctx, current)
		appOwner, appErr := bindings.apps.appOwner(ctx, app)
		if err != nil || appErr != nil || owner != appOwner {
			return nil
		}
	}
	for _, raw := range append([]string{app.URL}, app.URLs...) {
		if origin, ok := gatewayAppOrigin(raw, binding.AppID, bindings.origins); ok && origin == binding.AppOrigin {
			return &artifactContextDeliveryRef{AgentUID: current, Sidebar: &artifactSidebarIdentity{
				ID: app.ID, Title: firstNonEmpty(strings.TrimSpace(app.Title), app.ID),
			}}
		}
	}
	return nil
}
