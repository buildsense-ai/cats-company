package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// Artifact apps are the lightweight applications a bot serves from its own
// machine. Their public address and tunnel belong to the Artifact gateway, but
// the gateway's control token lets whoever holds it publish for any account, so
// a bot never gets one. A bot therefore asks this endpoint to publish on its
// behalf: the request carries the bot's own platform credential — its API key,
// or a person's login when a person is publishing — and only after the platform
// knows who is calling does it use the shared gateway token, the same credential
// artifact_launch.go uses for a launch handoff, to write the gateway
// configuration.
//
// The platform checks catalog access and mutation permissions because the
// gateway trusts its control token. The publishing Agent comes from the session;
// human attribution and editable presentation live separately in the platform.
const (
	artifactAppsGatewayPath = "/_gateway/apps"
	artifactAppsAPIPath     = "/api/artifacts/apps"
	artifactAppsUserAgent   = "catsco-artifact-apps/1.0"
	artifactAppsMaxBody     = 16 << 10
	artifactAppsMaxTitleLen = 128
	artifactAppsMaxKeyLen   = 4096
	// Keep the platform's public contract to a small set of predictable upload
	// presets. The gateway itself accepts a bounded nginx-size string (`maxBody`)
	// rather than this integer; the registration adapter below performs that
	// conversion. The field is omitted when absent, so the gateway keeps an
	// existing app's maxBody on updates; a new app then gets the gateway's 1m
	// default. One MiB remains an explicit preset for callers that want it.
	artifactAppsDefaultUploadLimitMB = 1
	// Bound on the gateway's own error text before it is relayed to a caller.
	artifactAppsMaxErrorTextLen = 200
	// The only two access modes the gateway enforces. A missing visibility on a
	// stored entry reads as public, so a legacy entry never becomes private
	// silently.
	artifactAppVisibilityPublic  = "public"
	artifactAppVisibilityPrivate = "private"
)

// ArtifactAppsHandler publishes, lists and removes the caller's own Artifact
// applications. It mirrors ArtifactLaunchHandler: environment configuration, a
// bounded timeout, a bounded response, and an error mapping that keeps our own
// credential problems out of the caller's view.
type ArtifactAppsHandler struct {
	gatewayURL string
	token      string
	httpClient *http.Client
	configErr  error
	db         store.Store
}

// SetStore supplies the account store used to derive artifact ownership and to
// verify that a queried Agent belongs to the caller or is an accepted friend.
// Every route needs it: ownership is a platform fact, so no request can be
// authorized without it.
func (h *ArtifactAppsHandler) SetStore(db store.Store) { h.db = db }

// artifactAppRequest is what a publishing bot sends. There is no owner field:
// the owner is the authenticated caller, and accepting one from the body would
// let a bot publish an application under another account's identity, because the
// gateway has no way to tell the difference.
type artifactAppRequest struct {
	SourceTopicID   string `json:"source_topic_id,omitempty"`
	SourceMessageID int64  `json:"source_message_id,omitempty"`
	ID              string `json:"id"`
	Title           string `json:"title"`
	PublicKey       string `json:"publicKey"`
	LocalPort       *int   `json:"localPort,omitempty"`
	UploadLimitMB   *int   `json:"uploadLimitMb,omitempty"`
}

// artifactApp is the gateway's view of a registered application. remote_port and
// the tunnel transport are assigned by the gateway, so nothing here is echoed
// back from a request. agent is the first publisher; owner_uid and visibility are
// the platform's ownership and access fields, and an entry written before they
// existed leaves them empty — a legacy entry whose owner the platform recorded
// separately, and which the gateway serves as public.
type artifactApp struct {
	CanManageAnnotations bool   `json:"can_manage_annotations,omitempty"`
	CreatorUID           int64  `json:"creator_uid,omitempty"`
	Description          string `json:"description"`
	IconURL              string `json:"icon_url"`
	CanManage            bool   `json:"can_manage"`
	ID                   string `json:"id"`
	Title                string `json:"title"`
	Agent                string `json:"agent"`
	// AgentName and CreatorName are the label under the title: the Agent that
	// published the application and the person who asked for it. They are
	// resolved only when the caller asks (`names=1`), because the same list backs
	// the conversation's registry poll, which matches addresses and never shows
	// a label.
	AgentName   string   `json:"agent_name,omitempty"`
	CreatorName string   `json:"creator_name,omitempty"`
	OwnerUID    string   `json:"owner_uid"`
	Visibility  string   `json:"visibility"`
	RemotePort  int      `json:"remote_port"`
	URL         string   `json:"url"`
	URLs        []string `json:"urls,omitempty"`
	UpdatedAt   string   `json:"updated_at,omitempty"`
}

// artifactAppRegistration is the gateway's answer to a publish. `status` is
// "registered" for a new id and "updated" for one the gateway already stores.
type artifactAppRegistration struct {
	artifactApp
	Status       string `json:"status"`
	TransportURL string `json:"transport_url,omitempty"`
}

func NewArtifactAppsHandlerFromEnv() *ArtifactAppsHandler {
	h := &ArtifactAppsHandler{
		gatewayURL: strings.TrimRight(strings.TrimSpace(os.Getenv("CATSCO_ARTIFACT_GATEWAY_URL")), "/"),
		token:      strings.TrimSpace(os.Getenv("CATSCO_ARTIFACT_GATEWAY_TOKEN")),
		httpClient: &http.Client{Timeout: artifactUpstreamTimeout},
	}
	if h.gatewayURL == "" || h.token == "" {
		h.configErr = errors.New("artifact gateway is not configured")
		return h
	}
	if !validGatewayOrigin(h.gatewayURL) {
		h.configErr = errors.New("invalid CATSCO_ARTIFACT_GATEWAY_URL")
		return h
	}
	return h
}

// Enabled reports whether the handler can serve requests, so callers can decide
// between returning 503 and registering the route at all.
func (h *ArtifactAppsHandler) Enabled() bool {
	return h != nil && h.configErr == nil
}

// HandleApps serves both route shapes under /api/artifacts/apps, so every method
// on the collection and on one application is answered here instead of falling
// through to the artifact-ID subtree, which would read "apps" as an artifact id.
func (h *ArtifactAppsHandler) HandleApps(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == artifactAppsAPIPath || r.URL.Path == artifactAppsAPIPath+"/" {
		h.HandleCollection(w, r)
		return
	}
	h.HandleItem(w, r)
}

func (h *ArtifactAppsHandler) HandleCollection(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		h.handleRegister(w, r)
	case http.MethodGet:
		h.handleList(w, r)
	default:
		w.Header().Set("Allow", http.MethodGet+", "+http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method_not_allowed"})
	}
}

func (h *ArtifactAppsHandler) HandleItem(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.handleGet(w, r)
	case http.MethodDelete:
		h.handleDelete(w, r)
	case http.MethodPatch:
		h.handleMetadataUpdate(w, r)
	default:
		w.Header().Set("Allow", http.MethodGet+", "+http.MethodDelete+", "+http.MethodPatch)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method_not_allowed"})
	}
}

// handleRegister publishes a new application, or updates the caller's own one if
// the id is already known.
func (h *ArtifactAppsHandler) handleRegister(w http.ResponseWriter, r *http.Request) {
	uid, ok := h.caller(w, r)
	if !ok {
		return
	}
	body, ok := readArtifactAppsBody(w, r)
	if !ok {
		return
	}

	var request artifactAppRequest
	if err := json.Unmarshal(body, &request); err != nil {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadRequest, value: "artifact_request_invalid"})
		return
	}
	app := strings.TrimSpace(request.ID)
	// The same rule the launch endpoint applies, so an id accepted here is one
	// the gateway can route on.
	if !artifactLaunchAppPattern.MatchString(app) {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadRequest, value: "artifact_app_invalid"})
		return
	}
	title := strings.TrimSpace(request.Title)
	if title == "" || utf8.RuneCountInString(title) > artifactAppsMaxTitleLen || strings.ContainsAny(title, "\r\n\x00") {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadRequest, value: "artifact_app_title_invalid"})
		return
	}
	publicKey := strings.TrimSpace(request.PublicKey)
	// A key is optional: an update that does not rotate it has to be able to omit
	// it, because the stored key cannot be read back. Whether one is required is
	// decided where the stored value lives — the gateway refuses a first
	// registration without one, and keeps the existing key when none is sent.
	if len(publicKey) > artifactAppsMaxKeyLen || strings.ContainsAny(publicKey, "\r\n\x00") {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadRequest, value: "artifact_app_key_invalid"})
		return
	}
	if request.LocalPort != nil && (*request.LocalPort < 1 || *request.LocalPort > 65535) {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadRequest, value: "artifact_app_port_invalid"})
		return
	}
	if request.UploadLimitMB != nil && !validArtifactAppsUploadLimitMB(*request.UploadLimitMB) {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadRequest, value: "artifact_app_upload_limit_invalid"})
		return
	}

	// The owner is derived from the caller's platform account, never read from
	// the request: the gateway cannot tell one account's bot from another's, so a
	// body field naming an owner would let a caller publish under somebody else.
	owner, ok := h.callerOwner(w, r, uid)
	if !ok {
		return
	}
	// A publisher that resolves to itself has no person behind it. When the
	// request names the message that asked for the publication, that message's
	// author is the person the artifact belongs to; recording the bot would hide
	// the application from every person's catalogue, which is the state the read
	// paths have to repair. A request that names no source keeps the historical
	// answer — the publisher itself — rather than failing: that path has no
	// person to record, so refusing it would break existing runtimes without
	// making the application attributable.
	if owner == uid {
		if creator, failure := h.verifiedCreator(r.Context(), uid, request); failure == nil && creator > 0 {
			owner = creator
		}
	}

	// A registration can also be an update, and the gateway replaces an entry by
	// id alone — it has no account of its own to check against. Without this
	// step any signed-in caller could take over somebody else's application by
	// naming its id: the owner, the public key and therefore the tunnel would all
	// move to the caller. The read paths filter by owner; registration cannot,
	// because "not mine" and "does not exist" mean different things here.
	existing, found, failure := h.findApp(r.Context(), app)
	if failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	} else if found {
		existingOwner, err := h.appOwner(r.Context(), existing)
		if err != nil {
			// Ownership cannot be established, so it cannot be granted either.
			writeArtifactAppsFailure(w, appMetadataFailure())
			return
		}
		if existingOwner != owner {
			// The account that published the entry keeps the right to update it:
			// a publisher with no owner is the only one it has, and the read paths
			// attribute that entry to the creator, so the caller's own owner is no
			// longer the owner the row records. That account cannot push the entry
			// anywhere — the owner stays the one the reads resolved — it only keeps
			// the tunnel and the content registration alive. Any other caller gets
			// the same answer GET and DELETE give, so this route cannot be used to
			// tell "somebody else has it" from "nothing has it".
			if !artifactAppPublishedBy(existing, uid) {
				writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusNotFound, value: "artifact_app_not_found"})
				return
			}
			owner = existingOwner
		}
	}
	item, failure := h.metadataForPublication(r.Context(), uid, owner, request, existing, found)
	if failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}

	payload := map[string]any{
		"id":    app,
		"title": title,
		// The gateway routes the tunnel by this field and cannot verify it, so it
		// is taken from the session only. A body that carries an "agent" of its
		// own is simply never read. On an update the platform sends the stored
		// first publisher back, so a gateway that has not learned to ignore the
		// field yet still cannot rewrite provenance through an update.
		"agent": fmt.Sprint(publisherUID(uid, existing, found)),
	}
	if !found {
		// A new entry is registered for the owner the platform resolved, and is
		// public until that owner chooses otherwise.
		payload["ownerUid"] = fmt.Sprint(owner)
		payload["visibility"] = artifactAppVisibilityPublic
	} else if strings.TrimSpace(existing.OwnerUID) == "" {
		// A legacy entry carries no owner in the gateway, and the gateway adopts
		// one when it is sent; the gate needs it for a private page. An entry that
		// already names an owner keeps it: a different one is refused as
		// `409 owner_mismatch`, and an update that carries none of its own leaves
		// the stored value alone.
		payload["ownerUid"] = fmt.Sprint(owner)
	}
	if publicKey != "" {
		// Omitted rather than sent empty, so the gateway can tell "rotate to this
		// key" from "leave the key alone".
		payload["publicKey"] = publicKey
	}
	if request.LocalPort != nil {
		// Omitted rather than sent as zero: the gateway assigns a port when it is
		// not asked for one, and 0 is not a port it could honour.
		payload["localPort"] = *request.LocalPort
	}
	if request.UploadLimitMB != nil {
		// The platform-facing Skill contract uses an integer MiB value. The
		// gateway-facing contract deliberately uses nginx syntax so it can render
		// the value verbatim without a unit-conversion ambiguity.
		payload["maxBody"] = fmt.Sprintf("%dm", *request.UploadLimitMB)
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusInternalServerError, value: "artifact_request_invalid"})
		return
	}

	status, responseBody, failure := h.call(r.Context(), http.MethodPost, artifactAppsGatewayPath, encoded)
	if failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}
	var registration artifactAppRegistration
	// The id is checked rather than just required: a proxy or a gateway answer
	// for another entry must not be described as this publication's.
	if err := json.Unmarshal(responseBody, &registration); err != nil || registration.ID != app {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"})
		return
	}
	// Only now is there an entry to describe, so only now may the reservation be
	// written. A refusal above leaves no row behind and the id stays free.
	if failure := h.reserveMetadata(r.Context(), item); failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}
	decorated := []artifactApp{registration.artifactApp}
	if failure := h.decorateApps(r.Context(), uid, owner, decorated); failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}
	registration.artifactApp = decorated[0]
	writeJSON(w, status, registration)
}

func validArtifactAppsUploadLimitMB(value int) bool {
	switch value {
	case artifactAppsDefaultUploadLimitMB, 16, 64, 128, 256:
		return true
	default:
		return false
	}
}

// publisherUID is the uid recorded as an application's first publisher. A new
// registration records the caller; an update keeps whatever the gateway already
// stored, so another of the owner's bots can update the entry without claiming
// authorship.
func publisherUID(caller int64, existing artifactApp, found bool) int64 {
	if found {
		if first, err := strconv.ParseInt(strings.TrimSpace(existing.Agent), 10, 64); err == nil && first > 0 {
			return first
		}
	}
	return caller
}

// handleList defaults to every application owned by the caller, whichever bot
// published it. `publisher` is the conversation's view: the applications one
// Agent published, which is what its sidebar shows. `agent` stays available as a
// query window — it must be the caller's own bot or an accepted friend — but it
// selects that person's applications, not only the ones that one bot published,
// and their private ones stay hidden. Filter here because the authenticated
// gateway catalog covers every account.
func (h *ArtifactAppsHandler) handleList(w http.ResponseWriter, r *http.Request) {
	uid, ok := h.caller(w, r)
	if !ok {
		return
	}
	owner, ok := h.callerOwner(w, r, uid)
	if !ok {
		return
	}
	targetOwner := owner
	// The sidebar of a conversation lists what its Agent published, which is a
	// narrower answer than the person behind the Agent owning the application.
	// The Agent is still identified the same way as in the `agent` window, so a
	// stranger's bot cannot be read through this parameter either.
	publisher := int64(0)
	if rawPublisher := strings.TrimSpace(r.URL.Query().Get("publisher")); rawPublisher != "" {
		parsed, err := strconv.ParseInt(rawPublisher, 10, 64)
		if err != nil || parsed <= 0 {
			writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadRequest, value: "agent_invalid"})
			return
		}
		if parsed != uid {
			_, _, status, accessErr := accessibleAgentUser(h.db, uid, parsed)
			if accessErr != nil || status != 0 {
				if status == 0 {
					status = http.StatusForbidden
				}
				writeArtifactAppsFailure(w, &artifactAppsFailure{status: status, value: "agent_forbidden"})
				return
			}
		}
		// The owner of the Agent is not resolved here: an Agent whose bot_config
		// row is gone has none, and its applications are still the ones it
		// published.
		publisher = parsed
	}
	if rawAgent := strings.TrimSpace(r.URL.Query().Get("agent")); rawAgent != "" {
		parsed, err := strconv.ParseInt(rawAgent, 10, 64)
		if err != nil || parsed <= 0 {
			writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadRequest, value: "agent_invalid"})
			return
		}
		if parsed != uid {
			_, _, status, accessErr := accessibleAgentUser(h.db, uid, parsed)
			if accessErr != nil || status != 0 {
				if status == 0 {
					status = http.StatusForbidden
				}
				writeArtifactAppsFailure(w, &artifactAppsFailure{status: status, value: "agent_forbidden"})
				return
			}
		}
		targetOwner, err = h.ownerFor(r.Context(), parsed)
		if err != nil {
			writeArtifactAppsFailure(w, appMetadataFailure())
			return
		}
	}
	var apps []artifactApp
	var failure *artifactAppsFailure
	if publisher > 0 {
		// The conversation's view is the Agent's publications, not the catalogue
		// of the person behind it. The caller already passed the access check.
		apps, failure = h.publisherCatalogue(r.Context(), uid, owner, publisher)
		if failure != nil {
			writeArtifactAppsFailure(w, failure)
			return
		}
	} else {
		apps, failure = h.listApps(r.Context(), targetOwner)
		if failure != nil {
			writeArtifactAppsFailure(w, failure)
			return
		}
		if owner != targetOwner {
			// Querying somebody else's window must not expose their private
			// artifacts, even as metadata: D5 makes private mean the owner alone,
			// and the gateway only refuses the page, not the catalogue entry. A
			// legacy entry has no visibility and is public, so "not private" — not
			// "public" — is what is kept here.
			visible := make([]artifactApp, 0, len(apps))
			for _, app := range apps {
				if app.Visibility == artifactAppVisibilityPrivate {
					continue
				}
				visible = append(visible, app)
			}
			apps = visible
		}
		if failure := h.decorateApps(r.Context(), uid, targetOwner, apps); failure != nil {
			writeArtifactAppsFailure(w, failure)
			return
		}
	}
	if artifactAppsWantsNames(r) {
		h.decorateAppNames(r.Context(), apps)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"apps": apps})
}

// publisherCatalogue answers one Agent's applications for the caller. The
// entries the caller owns come first, and are manageable. A public entry somebody
// else owns is still something this Agent published — an ownerless Agent's
// earlier entries belong to nobody, and a friend's Agent publishes for the friend
// — so it is listed without management rights, which is what the sidebar always
// showed. A private entry stays with its owner.
func (h *ArtifactAppsHandler) publisherCatalogue(ctx context.Context, caller, owner, publisher int64) ([]artifactApp, *artifactAppsFailure) {
	entries, failure := h.catalogue(ctx)
	if failure != nil {
		return nil, failure
	}
	own := make([]artifactApp, 0, len(entries))
	others := make(map[int64][]artifactApp)
	order := make([]int64, 0, 2)
	for _, entry := range entries {
		if agentUID, err := strconv.ParseInt(strings.TrimSpace(entry.app.Agent), 10, 64); err != nil || agentUID != publisher {
			continue
		}
		if entry.owner == owner {
			own = append(own, entry.app)
			continue
		}
		if entry.app.Visibility == artifactAppVisibilityPrivate {
			continue
		}
		if _, seen := others[entry.owner]; !seen {
			order = append(order, entry.owner)
		}
		others[entry.owner] = append(others[entry.owner], entry.app)
	}
	apps := make([]artifactApp, 0, len(own))
	if len(own) > 0 {
		// Management follows the person who owns the entry, so the caller's own
		// entries are decorated as theirs.
		if failure := h.decorateApps(ctx, caller, owner, own); failure != nil {
			return nil, failure
		}
		apps = append(apps, own...)
	}
	for _, otherOwner := range order {
		group := others[otherOwner]
		if failure := h.decorateApps(ctx, caller, otherOwner, group); failure != nil {
			return nil, failure
		}
		apps = append(apps, group...)
	}
	return apps, nil
}

func (h *ArtifactAppsHandler) handleGet(w http.ResponseWriter, r *http.Request) {
	uid, ok := h.caller(w, r)
	if !ok {
		return
	}
	id, ok := artifactAppsItemID(r.URL.Path)
	if !ok {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusNotFound, value: "artifact_app_not_found"})
		return
	}
	owner, ok := h.callerOwner(w, r, uid)
	if !ok {
		return
	}
	app, failure := h.ownedApp(r.Context(), owner, id)
	if failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}
	apps := []artifactApp{app}
	if failure := h.decorateApps(r.Context(), uid, owner, apps); failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}
	writeJSON(w, http.StatusOK, apps[0])
}

// handleDelete removes an application owned by the caller. Ownership is proven
// against the gateway list first, because the gateway's delete takes an id and
// has no account of its own to check it against: without this step any caller
// could remove somebody else's public address by guessing its id.
func (h *ArtifactAppsHandler) handleDelete(w http.ResponseWriter, r *http.Request) {
	uid, ok := h.caller(w, r)
	if !ok {
		return
	}
	id, ok := artifactAppsItemID(r.URL.Path)
	if !ok {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusNotFound, value: "artifact_app_not_found"})
		return
	}
	owner, ok := h.callerOwner(w, r, uid)
	if !ok {
		return
	}
	app, failure := h.ownedApp(r.Context(), owner, id)
	if failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}

	_, responseBody, failure := h.call(r.Context(), http.MethodDelete, artifactAppsGatewayPath+"/"+id, nil)
	if failure != nil {
		writeArtifactAppsFailure(w, failure)
		return
	}
	// The answer is parsed rather than relayed, so a proxy or an empty 200 cannot
	// be turned into a removal the gateway never confirmed. The id reported back
	// is the one that was asked for, not whatever the body happened to contain.
	var removed struct {
		Status string `json:"status"`
		ID     string `json:"id"`
	}
	if err := json.Unmarshal(responseBody, &removed); err != nil {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"})
		return
	}
	if access, ok := h.db.(store.ArtifactAnnotationAccessStore); ok {
		// The rows belong to the Agent that published the application, which is
		// not necessarily the caller: the owner deletes through their own session.
		publisher, _ := strconv.ParseInt(strings.TrimSpace(app.Agent), 10, 64)
		if err := access.DeleteArtifactAnnotationAccess(r.Context(), id, publisher); err != nil {
			writeArtifactAppsFailure(w, appMetadataFailure())
			return
		}
	}
	if metadata, ok := h.db.(store.ArtifactAppMetadataStore); ok {
		if err := metadata.DeleteArtifactAppMetadata(r.Context(), owner, id); err != nil {
			writeArtifactAppsFailure(w, appMetadataFailure())
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "removed", "id": id})
}

// GatewayAppOwner resolves the owning account of one registered application
// from the gateway's unfiltered list, using the same rule the read paths use:
// the recorded owner_uid, else the ownership the platform recorded at
// publication, else the first publisher's current owner. A legacy entry that
// predates ownership therefore answers with the account that owned it, not with
// whoever owns the publishing bot now. It backs gateway annotation
// authorization: annotations may only reference an app owned by the
// conversation's Agent's owner, because ownership belongs to the person and any
// of their bots may publish (§9.4). Errors mean the answer is unknown, so
// callers fail closed.
func (h *ArtifactAppsHandler) GatewayAppOwner(ctx context.Context, appID string) (string, bool, error) {
	app, found, err := h.gatewayApp(ctx, appID)
	if err != nil || !found {
		return "", false, err
	}
	owner, err := h.appOwner(ctx, app)
	if err != nil {
		return "", false, err
	}
	return strconv.FormatInt(owner, 10), true, nil
}

// gatewayApp returns one exact registry record, rejecting ambiguous duplicate
// IDs. Binding authorization also needs its canonical public URLs.
func (h *ArtifactAppsHandler) gatewayApp(ctx context.Context, appID string) (artifactApp, bool, error) {
	if !h.Enabled() {
		return artifactApp{}, false, errors.New("artifact gateway is not configured")
	}
	_, body, failure := h.call(ctx, http.MethodGet, artifactAppsGatewayPath, nil)
	if failure != nil {
		return artifactApp{}, false, errors.New("artifact gateway unavailable")
	}
	var payload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return artifactApp{}, false, errors.New("artifact gateway unavailable")
	}
	var result artifactApp
	found := false
	for _, app := range payload.Apps {
		if app.ID == appID {
			if found {
				return artifactApp{}, false, errors.New("ambiguous gateway app")
			}
			result, found = app, true
		}
	}
	return result, found, nil
}

// caller resolves the authenticated caller, or writes the response that refuses
// the request. Every route starts here, so no route can reach the gateway
// without an account to scope it to.
func (h *ArtifactAppsHandler) caller(w http.ResponseWriter, r *http.Request) (int64, bool) {
	if !h.Enabled() {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusServiceUnavailable, value: "artifact_gateway_unavailable"})
		return 0, false
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return 0, false
	}
	return uid, true
}

// callerOwner resolves the authenticated caller's owner, or writes the refusal.
// Every artifact permission check starts here.
func (h *ArtifactAppsHandler) callerOwner(w http.ResponseWriter, r *http.Request, uid int64) (int64, bool) {
	owner, err := h.ownerFor(r.Context(), uid)
	if err != nil {
		writeArtifactAppsFailure(w, appMetadataFailure())
		return 0, false
	}
	return owner, true
}

// ownerFor resolves the account a caller publishes for. An artifact belongs to
// the person behind the bot, not to the bot: a bot publishes for its owner and a
// human for themselves. A failed lookup is returned as an error instead of a
// guess: ownership is fixed on first publication, so attributing an artifact to
// the wrong account is not something a later edit can repair.
func (h *ArtifactAppsHandler) ownerFor(ctx context.Context, uid int64) (int64, error) {
	if h == nil {
		return 0, errors.New("artifact account store unavailable")
	}
	return artifactOwnerFor(h.db, uid)
}

// artifactOwnerFor is the ownership rule shared by the artifact handlers and the
// gateway annotation authorization: a bot publishes for its owner, a human for
// themselves, and a bot whose owner_id is unset (GetBotOwner reports 0) falls
// back to itself — the same rule the metadata backfill uses.
func artifactOwnerFor(db store.Store, uid int64) (int64, error) {
	if uid <= 0 {
		return 0, errors.New("invalid caller uid")
	}
	if db == nil {
		return 0, errors.New("artifact account store unavailable")
	}
	user, err := db.GetUser(uid)
	if err != nil {
		return 0, err
	}
	if user == nil {
		return 0, errors.New("caller account not found")
	}
	if user.AccountType != types.AccountBot {
		return uid, nil
	}
	owner, err := db.GetBotOwner(uid)
	if err != nil {
		return 0, err
	}
	if owner <= 0 {
		return uid, nil
	}
	return owner, nil
}

// appOwner resolves who one gateway application belongs to. An entry registered
// after ownership moved to people carries owner_uid and needs no lookup. An older
// entry has none and takes the ownership the platform recorded when it was
// published, which is the value the metadata backfill wrote. When that was never
// recorded, the publisher's current owner answers; and when the publisher has no
// human behind it, the account that asked for the publication does, because it is
// the only person the record names. When nothing establishes an owner the answer
// is an error, never a default: ownership is what permissions compare.
func (h *ArtifactAppsHandler) appOwner(ctx context.Context, app artifactApp) (int64, error) {
	return h.appOwnerFrom(ctx, app, nil)
}

// artifactAppRecord is what the platform recorded for one application when it was
// published. Zero means the column was never written.
type artifactAppRecord struct {
	OwnerUID   int64
	CreatorUID int64
}

// appOwnerCache is the per-call state of one catalogue read: what the platform
// recorded for its legacy entries, and the publisher fallback memo. Keying the
// fallback by first publisher makes it cost one GetUser/GetBotOwner pair per
// distinct publisher. Both are deliberately call-scoped: a cache that survived
// the request would keep answering with an owner an operator has since corrected
// in the database.
type appOwnerCache struct {
	recorded   map[string]artifactAppRecord
	publishers map[int64]int64
}

// appOwnerFrom is appOwner with an optional pre-fetched cache. A nil cache reads
// the recorded ownership of this one application; a non-nil one has already read
// every legacy entry in the catalogue, so an id missing from it means "nothing
// recorded" rather than "not read".
func (h *ArtifactAppsHandler) appOwnerFrom(ctx context.Context, app artifactApp, cache *appOwnerCache) (int64, error) {
	// The publisher's uid is needed by every branch that can end on it, so it is
	// parsed once. An entry that names neither a publisher nor an owner cannot be
	// attributed at all, which the publisher branch below reports.
	agentUID, agentErr := strconv.ParseInt(strings.TrimSpace(app.Agent), 10, 64)

	// What the platform recorded when the app was published, or what the startup
	// backfill copied from the account that owned the publisher then. Reading it
	// first is what keeps the recorded owner authoritative — a bot's applications
	// do not move when the bot is re-pointed — and what keeps a deleted bot's
	// artifacts manageable by the rest of the owner's bots (§9.8). A deployment
	// with no metadata store, or a row the backfill left unset, falls through to
	// the publisher's current owner.
	recorded, hasRecord := artifactAppRecord{}, false
	if cache != nil {
		recorded, hasRecord = cache.recorded[app.ID]
	} else {
		var err error
		recorded, hasRecord, err = h.recordedApp(ctx, app.ID)
		if err != nil {
			return 0, err
		}
	}

	var owner int64
	switch {
	case strings.TrimSpace(app.OwnerUID) != "":
		parsed, err := strconv.ParseInt(strings.TrimSpace(app.OwnerUID), 10, 64)
		if err != nil || parsed <= 0 {
			return 0, errors.New("invalid gateway owner uid")
		}
		owner = parsed
	case hasRecord && recorded.OwnerUID > 0:
		owner = recorded.OwnerUID
	default:
		if agentErr != nil || agentUID <= 0 {
			return 0, errors.New("invalid gateway agent uid")
		}
		resolved, err := h.publisherOwner(ctx, agentUID, cache)
		if err != nil {
			// The publisher has no record to read its owner from: its config row
			// is gone, or the account itself is. The artifact must not disappear
			// with it, and the account that asked for the publication still names
			// a person.
			if hasRecord && recorded.CreatorUID > 0 {
				return recorded.CreatorUID, nil
			}
			return 0, err
		}
		owner = resolved
	}
	// A bot cannot own an artifact, and every field of a record can still name
	// one: the gateway copies the owner the platform derived (the publisher
	// itself when it had no owner), and the startup backfill copies
	// COALESCE(owner_id, agent_uid) — so the recorded owner of an ownerless
	// publisher is that publisher, not zero. Checking the resolved owner here,
	// after every branch, is what makes those rows reach the creator. Without a
	// creator the answer stays the bot: unattributed rather than guessed.
	if agentErr == nil && agentUID > 0 && owner == agentUID && hasRecord && recorded.CreatorUID > 0 {
		return recorded.CreatorUID, nil
	}
	return owner, nil
}

// artifactAppPublishedBy reports whether uid is the account that first published
// the entry. That account may update its own application but not present it: the
// presentation stays with the person the reads attribute it to (§5 #5).
func artifactAppPublishedBy(app artifactApp, uid int64) bool {
	agent, err := strconv.ParseInt(strings.TrimSpace(app.Agent), 10, 64)
	return err == nil && agent > 0 && agent == uid
}

// artifactAppOwnerIsPublisher reports whether the gateway's owner field names
// the publishing Agent itself. The platform sends the owner it derived, and a
// publisher with no owner derives to itself, so the field can carry a bot. Such
// an entry has no person in its owner field and has to be attributed from the
// platform's record like an entry that carries none.
func artifactAppOwnerIsPublisher(app artifactApp) bool {
	owner, err := strconv.ParseInt(strings.TrimSpace(app.OwnerUID), 10, 64)
	if err != nil || owner <= 0 {
		return false
	}
	agent, err := strconv.ParseInt(strings.TrimSpace(app.Agent), 10, 64)
	return err == nil && agent > 0 && owner == agent
}

// publisherOwner resolves a publishing bot's owner, memoised for the catalogue
// read in progress.
func (h *ArtifactAppsHandler) publisherOwner(ctx context.Context, agentUID int64, cache *appOwnerCache) (int64, error) {
	if cache != nil {
		if owner, ok := cache.publishers[agentUID]; ok {
			return owner, nil
		}
	}
	owner, err := h.ownerFor(ctx, agentUID)
	if err != nil {
		return 0, err
	}
	if cache != nil {
		cache.publishers[agentUID] = owner
	}
	return owner, nil
}

// recordedApps reads what the platform recorded for these app ids in one query.
// An absent metadata store, and a row the backfill left at zero, both mean "not
// recorded" rather than "unowned": the caller falls back to the publisher. A read
// failure is returned, because ownership that cannot be read cannot be replaced
// by a guess.
func (h *ArtifactAppsHandler) recordedApps(ctx context.Context, ids []string) (map[string]artifactAppRecord, error) {
	if h == nil || len(ids) == 0 {
		return nil, nil
	}
	metadata, ok := h.db.(store.ArtifactAppMetadataStore)
	if !ok {
		return nil, nil
	}
	items, err := metadata.ListArtifactAppMetadataByAppIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	records := make(map[string]artifactAppRecord, len(items))
	for id, item := range items {
		if item.OwnerUID > 0 || item.CreatorUID > 0 {
			records[id] = artifactAppRecord{OwnerUID: item.OwnerUID, CreatorUID: item.CreatorUID}
		}
	}
	return records, nil
}

func (h *ArtifactAppsHandler) recordedApp(ctx context.Context, appID string) (artifactAppRecord, bool, error) {
	records, err := h.recordedApps(ctx, []string{appID})
	if err != nil {
		return artifactAppRecord{}, false, err
	}
	record, ok := records[appID]
	return record, ok, nil
}

// ownedArtifactApp is one catalogue entry with the owner it resolves to. The
// ownership has to survive the read: a list filtered here cannot answer "whose
// entries did this Agent publish" as well as "which of them are mine".
type ownedArtifactApp struct {
	app   artifactApp
	owner int64
}

// listApps reads every registered application and keeps the owner's. A malformed
// or oversized answer is treated as a gateway failure: an empty list here would
// otherwise read as "you have no applications".
func (h *ArtifactAppsHandler) listApps(ctx context.Context, owner int64) ([]artifactApp, *artifactAppsFailure) {
	entries, failure := h.catalogue(ctx)
	if failure != nil {
		return nil, failure
	}
	apps := make([]artifactApp, 0, len(entries))
	for _, entry := range entries {
		if entry.owner == owner {
			apps = append(apps, entry.app)
		}
	}
	return apps, nil
}

// catalogue reads every registered application with the person it belongs to.
func (h *ArtifactAppsHandler) catalogue(ctx context.Context) ([]ownedArtifactApp, *artifactAppsFailure) {
	_, body, failure := h.call(ctx, http.MethodGet, artifactAppsGatewayPath, nil)
	if failure != nil {
		return nil, failure
	}
	var payload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"}
	}
	// One metadata read covers every entry the platform has to attribute itself,
	// so the ownership check does not turn into a query per entry as the
	// catalogue grows. An entry whose owner field names its own publisher is
	// included even though the field is set: that is what the platform records
	// for a publisher with no owner, so the field names a bot, not a person.
	legacy := make([]string, 0, len(payload.Apps))
	for _, app := range payload.Apps {
		if strings.TrimSpace(app.OwnerUID) == "" || artifactAppOwnerIsPublisher(app) {
			legacy = append(legacy, app.ID)
		}
	}
	recorded, err := h.recordedApps(ctx, legacy)
	if err != nil {
		// Membership is decided by ownership, so a partial answer would silently
		// hide every legacy artifact instead of reporting the fault.
		return nil, appMetadataFailure()
	}
	cache := &appOwnerCache{recorded: recorded, publishers: make(map[int64]int64, len(recorded))}
	entries := make([]ownedArtifactApp, 0, len(payload.Apps))
	for _, app := range payload.Apps {
		entryOwner, err := h.appOwnerFrom(ctx, app, cache)
		if err != nil {
			// An entry whose ownership cannot be established is granted to
			// nobody. Skip it rather than fail the whole catalogue: the caller's
			// own owner was resolved before this call, so a lookup failure here
			// covers one entry alone. An entry that never recorded a publisher was
			// never listed either, so only the loss of a resolvable one is logged:
			// that is the case where an artifact silently vanishes from its
			// owner's list and nothing else would say so.
			if strings.TrimSpace(app.Agent) != "" {
				log.Printf("[artifact_apps] skipped app=%s agent=%s: %v", app.ID, app.Agent, err)
			}
			continue
		}
		entries = append(entries, ownedArtifactApp{app: app, owner: entryOwner})
	}
	return entries, nil
}

// ownedApp resolves one of the owner's applications. Ownership is decided by the
// same rule every other route uses rather than by scanning the catalogue: a scan
// cannot tell "you do not own it" from "its ownership could not be read", so a
// metadata fault would be answered as a 404. An id that belongs to another
// account and an id that does not exist are still answered the same way, so the
// endpoint cannot be used to probe for ids in use.
func (h *ArtifactAppsHandler) ownedApp(ctx context.Context, owner int64, id string) (artifactApp, *artifactAppsFailure) {
	app, found, failure := h.findApp(ctx, id)
	if failure != nil {
		return artifactApp{}, failure
	}
	if !found {
		return artifactApp{}, &artifactAppsFailure{status: http.StatusNotFound, value: "artifact_app_not_found"}
	}
	appOwner, err := h.appOwner(ctx, app)
	if err != nil {
		return artifactApp{}, appMetadataFailure()
	}
	if appOwner != owner {
		return artifactApp{}, &artifactAppsFailure{status: http.StatusNotFound, value: "artifact_app_not_found"}
	}
	return app, nil
}

// call performs one gateway request and translates a non-2xx answer. The 2xx
// status is handed back so a publish can keep the gateway's own distinction
// between a created and an updated application.
func (h *ArtifactAppsHandler) call(ctx context.Context, method, path string, payload []byte) (int, []byte, *artifactAppsFailure) {
	var body io.Reader
	if payload != nil {
		body = strings.NewReader(string(payload))
	}
	request, err := http.NewRequestWithContext(ctx, method, h.gatewayURL+path, body)
	if err != nil {
		return 0, nil, &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"}
	}
	request.Header.Set("Accept", "application/json")
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	request.Header.Set("Authorization", "Bearer "+h.token)
	request.Header.Set("User-Agent", artifactAppsUserAgent)

	response, err := h.httpClient.Do(request)
	if err != nil {
		return 0, nil, &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"}
	}
	defer response.Body.Close()
	responseBody, readErr := readArtifactResponse(response.Body)
	if readErr != nil {
		return 0, nil, &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"}
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return response.StatusCode, responseBody, artifactAppsGatewayFailure(response.StatusCode, responseBody)
	}
	return response.StatusCode, responseBody, nil
}

// artifactAppsFailure is a refusal already translated for the caller. value is
// what goes out in the response's "error" field: one of our codes, except for a
// gateway validation error, which is relayed as the gateway worded it because
// only the caller can fix it.
type artifactAppsFailure struct {
	status int
	value  string
}

func writeArtifactAppsFailure(w http.ResponseWriter, failure *artifactAppsFailure) {
	writeJSON(w, failure.status, map[string]string{"error": failure.value})
}

// artifactAppsGatewayFailure maps a non-2xx gateway answer. A 400 is the
// caller's to fix, so its message is passed on; 401/403 means our own shared
// token is wrong, which stays a platform problem and never reads as the caller
// failing to authenticate. Everything else is the gateway being unavailable.
func artifactAppsGatewayFailure(status int, body []byte) *artifactAppsFailure {
	switch status {
	case http.StatusBadRequest:
		value := artifactAppsUpstreamErrorText(body)
		if value == "" {
			value = "artifact_request_invalid"
		}
		return &artifactAppsFailure{status: http.StatusBadRequest, value: value}
	case http.StatusNotFound:
		return &artifactAppsFailure{status: http.StatusNotFound, value: "artifact_app_not_found"}
	case http.StatusConflict:
		// The gateway refused a cross-account update. That only happens if the
		// ownership pre-check raced with another registration, and it must read
		// the same as "not yours" rather than as a gateway fault.
		return &artifactAppsFailure{status: http.StatusNotFound, value: "artifact_app_not_found"}
	case http.StatusUnauthorized, http.StatusForbidden:
		return &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unauthorized"}
	default:
		return &artifactAppsFailure{status: http.StatusBadGateway, value: "artifact_gateway_unavailable"}
	}
}

// artifactAppsUpstreamErrorText reads the gateway's own error text without
// echoing its body: the single documented "error" field is relayed, and anything
// that is not a plain string is dropped in favour of our own code.
func artifactAppsUpstreamErrorText(body []byte) string {
	var payload struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return ""
	}
	text := strings.TrimSpace(payload.Error)
	if len(text) > artifactAppsMaxErrorTextLen {
		text = text[:artifactAppsMaxErrorTextLen]
	}
	return strings.NewReplacer("\r", " ", "\n", " ").Replace(text)
}

// readArtifactAppsBody applies the same bounded read as the launch endpoint, so
// an unreadable or oversized body is rejected before it reaches the gateway.
func readArtifactAppsBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	body, err := io.ReadAll(io.LimitReader(r.Body, artifactAppsMaxBody+1))
	if err != nil {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusBadRequest, value: "artifact_request_invalid"})
		return nil, false
	}
	if len(body) > artifactAppsMaxBody {
		writeArtifactAppsFailure(w, &artifactAppsFailure{status: http.StatusRequestEntityTooLarge, value: "artifact_request_too_large"})
		return nil, false
	}
	return body, true
}

// artifactAppsItemID reads the application id out of the item route. A malformed
// id is answered as "not found" rather than "invalid", matching the existing
// artifact-ID routes: an id that cannot exist is indistinguishable from one that
// does not.
func artifactAppsItemID(path string) (string, bool) {
	rest := strings.TrimPrefix(path, artifactAppsAPIPath+"/")
	if rest == "" || strings.Contains(rest, "/") {
		return "", false
	}
	id, err := url.PathUnescape(rest)
	if err != nil || !artifactLaunchAppPattern.MatchString(id) {
		return "", false
	}
	return id, true
}
