package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

type appMetadataTestStore struct {
	*agentTestStore
	items    map[string]store.ArtifactAppMetadata
	messages []*types.Message
	fail     bool
}

func newAppMetadataTestStore() *appMetadataTestStore {
	return &appMetadataTestStore{
		agentTestStore: &agentTestStore{
			users:       map[int64]*types.User{7: {ID: 7}, 8: {ID: 8}, 9: {ID: 9}, 99: {ID: 99}, 42: {ID: 42, AccountType: types.AccountBot}},
			owners:      map[int64]int64{42: 7},
			friendPairs: map[string]bool{agentPairKey(8, 42): true, agentPairKey(9, 42): true},
		},
		items: map[string]store.ArtifactAppMetadata{},
	}
}

// ListArtifactAppMetadata and DeleteArtifactAppMetadata are keyed by owner, and
// Ensure/Update match rows by owner_uid, mirroring the SQL stores (§14.7).
// ListArtifactAppMetadataByAppIDs reads by app id, because a legacy gateway
// entry has no owner to look it up by.
func (s *appMetadataTestStore) ListArtifactAppMetadata(_ context.Context, owner int64) (map[string]store.ArtifactAppMetadata, error) {
	if s.fail {
		return nil, errors.New("offline")
	}
	result := map[string]store.ArtifactAppMetadata{}
	for id, item := range s.items {
		if item.OwnerUID == owner {
			result[id] = item
		}
	}
	return result, nil
}

// ListArtifactAppMetadataByAppIDs is the read behind the legacy ownership
// fallback; the fixture's map is already keyed by app id.
func (s *appMetadataTestStore) ListArtifactAppMetadataByAppIDs(_ context.Context, ids []string) (map[string]store.ArtifactAppMetadata, error) {
	if s.fail {
		return nil, errors.New("offline")
	}
	result := make(map[string]store.ArtifactAppMetadata, len(ids))
	for _, id := range ids {
		if item, ok := s.items[strings.TrimSpace(id)]; ok {
			result[item.AppID] = item
		}
	}
	return result, nil
}
func (s *appMetadataTestStore) EnsureArtifactAppMetadata(_ context.Context, item store.ArtifactAppMetadata) error {
	if existing, exists := s.items[item.AppID]; exists {
		// A row an instance that predated ownership wrote is unattributed; the
		// owner the gateway records claims it once, as the SQL stores do.
		if existing.OwnerUID == 0 && item.OwnerUID > 0 {
			existing.OwnerUID = item.OwnerUID
			s.items[item.AppID] = existing
			return nil
		}
		// A row the backfill attributed to the publishing bot names no person.
		// Only its recorded creator may claim it, and only from that bot, as the
		// SQL stores allow.
		if existing.OwnerUID == existing.AgentUID && existing.AgentUID > 0 &&
			existing.CreatorUID == item.OwnerUID && item.OwnerUID > 0 {
			existing.OwnerUID = item.OwnerUID
			s.items[item.AppID] = existing
			return nil
		}
		if existing.OwnerUID != item.OwnerUID {
			return errors.New("application metadata belongs to another owner")
		}
		return nil
	}
	s.items[item.AppID] = item
	return nil
}
func (s *appMetadataTestStore) UpdateArtifactAppMetadata(_ context.Context, item store.ArtifactAppMetadata) error {
	existing, exists := s.items[item.AppID]
	if !exists || existing.OwnerUID != item.OwnerUID {
		return errors.New("application metadata not found")
	}
	item.CreatorUID = existing.CreatorUID
	s.items[item.AppID] = item
	return nil
}

func (s *appMetadataTestStore) DeleteArtifactAppMetadata(_ context.Context, owner int64, id string) error {
	item, exists := s.items[id]
	if exists && (item.OwnerUID == owner || item.OwnerUID == 0) {
		delete(s.items, id)
	}
	return nil
}
func (s *appMetadataTestStore) GetMessagesSince(topic string, since int64, limit int) ([]*types.Message, error) {
	for _, msg := range s.messages {
		if msg.TopicID == topic && msg.ID > since {
			return []*types.Message{msg}, nil
		}
	}
	return nil, nil
}

func TestArtifactAppMetadataPermissionsAndSharedRead(t *testing.T) {
	for _, tc := range []struct {
		name    string
		uid     int64
		allowed bool
		want    int
	}{
		// Management is the owner's alone. A friend, a creator who is not the
		// owner, and a stranger all lose the old agent/creator grants (§5 #5),
		// and hear nothing about the artifact they cannot manage.
		{"owner", 7, true, http.StatusOK},
		{"creator", 8, false, http.StatusNotFound},
		{"friend", 9, false, http.StatusNotFound},
		// The publishing Agent is not the person behind the artifact, so its own
		// token manages nothing: the owner edits through their own session.
		{"publishing bot", 42, false, http.StatusForbidden},
		{"stranger", 99, false, http.StatusNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gateway := newArtifactAppsGateway(t)
			gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "Original"})
			db := newAppMetadataTestStore()
			db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, OwnerUID: 7, CreatorUID: 8, Title: "Original"}
			handler := gateway.handler()
			handler.SetStore(db)
			response := httptest.NewRecorder()
			handler.HandleApps(response, artifactAppsRequest(tc.uid, http.MethodPatch, "/api/artifacts/apps/board", `{"title":"Shared title","description":"Shared description","icon_url":"/uploads/app.png","creator_uid":99,"agent":"99","publicKey":"stolen"}`))
			want := tc.want
			if response.Code != want {
				t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
			}
			if db.items["board"].CreatorUID != 8 {
				t.Fatal("metadata edit reassigned creator")
			}
			for _, call := range gateway.recorded() {
				if call.method != http.MethodGet {
					t.Fatal("presentation edit mutated tunnel")
				}
			}
			if !tc.allowed {
				return
			}
			// A different friend sees the same metadata, with no management permission.
			other := httptest.NewRecorder()
			handler.HandleApps(other, artifactAppsRequest(9, http.MethodGet, "/api/artifacts/apps?agent=42", ""))
			var result struct {
				Apps []artifactApp `json:"apps"`
			}
			json.Unmarshal(other.Body.Bytes(), &result)
			if other.Code != 200 || len(result.Apps) != 1 {
				t.Fatalf("shared list: %s", other.Body.String())
			}
			app := result.Apps[0]
			if app.Title != "Shared title" || app.Description != "Shared description" || app.IconURL != "/uploads/app.png" || app.CanManage {
				t.Fatalf("unexpected shared view: %+v", app)
			}
		})
	}
}

func TestArtifactAppContentRepublishPreservesMetadataAndCreator(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	handler.SetStore(db)
	db.messages = []*types.Message{{ID: 12, TopicID: "p2p_8_42", FromUID: 8}}
	publish := func(body string) *httptest.ResponseRecorder {
		r := httptest.NewRecorder()
		handler.HandleApps(r, artifactAppsRequest(42, http.MethodPost, "/api/artifacts/apps", body))
		return r
	}
	first := publish(`{"id":"board","title":"Original","publicKey":"key","source_topic_id":"p2p_8_42","source_message_id":12,"creator_uid":99}`)
	if first.Code != 201 || db.items["board"].CreatorUID != 8 {
		t.Fatalf("first publish: %s %+v", first.Body.String(), db.items)
	}
	gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "Original"})
	edited := httptest.NewRecorder()
	handler.HandleApps(edited, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board", `{"title":"Edited","description":"Keep me","icon_url":"https://example.com/icon.png"}`))
	if edited.Code != 200 {
		t.Fatal(edited.Body.String())
	}
	retry := publish(`{"id":"board","title":"Generated replacement","creator_uid":7}`)
	if retry.Code != 201 {
		t.Fatal(retry.Body.String())
	}
	var app artifactApp
	json.Unmarshal(retry.Body.Bytes(), &app)
	if app.Title != "Edited" || app.Description != "Keep me" || app.IconURL != "https://example.com/icon.png" || app.CreatorUID != 8 {
		t.Fatalf("republish lost metadata: %+v", app)
	}
}

// The sidebar labels each application with the Agent that published it and the
// person who asked for it: the catalogue belongs to the person, so neither is
// implied by the conversation. Names cost a user read per distinct uid, so they
// are only in the answer when the caller asks for them.
func TestArtifactAppListLabelsPublisherAndCreatorOnRequest(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Title: "Board"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.users[42].DisplayName = "设计助手"
	db.users[8].DisplayName = "小明"
	db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, OwnerUID: 7, CreatorUID: 8, Title: "Board"}
	handler.SetStore(db)

	read := func(path string) []artifactApp {
		r := httptest.NewRecorder()
		handler.HandleApps(r, artifactAppsRequest(7, http.MethodGet, path, ""))
		if r.Code != http.StatusOK {
			t.Fatalf("%s status = %d, body = %s", path, r.Code, r.Body.String())
		}
		var payload struct {
			Apps []artifactApp `json:"apps"`
		}
		if err := json.Unmarshal(r.Body.Bytes(), &payload); err != nil {
			t.Fatal(err)
		}
		return payload.Apps
	}

	labelled := read("/api/artifacts/apps?names=1")
	if len(labelled) != 1 || labelled[0].AgentName != "设计助手" || labelled[0].CreatorName != "小明" {
		t.Fatalf("labelled = %+v, want the publishing Agent and the creator", labelled)
	}
	// The registry poll asks for the same list and must not pay for the names.
	plain := read("/api/artifacts/apps")
	if len(plain) != 1 || plain[0].AgentName != "" || plain[0].CreatorName != "" {
		t.Fatalf("unlabelled = %+v, want no names without the request", plain)
	}
}

// A registration the gateway refuses must leave no reservation behind: the row
// is keyed by app id and belongs to one account, so a leftover row answers 503 to
// every later publication of that id, while DELETE cannot clean it up because the
// gateway never stored an entry to remove.
func TestArtifactAppRefusedRegistrationLeavesNoReservation(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setRespond(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"maxBody is not an nginx size"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"apps":[]}`))
	})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	handler.SetStore(db)

	refused := httptest.NewRecorder()
	handler.HandleApps(refused, artifactAppsRequest(7, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"看板","publicKey":"key"}`))
	if refused.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, body = %s", refused.Code, refused.Body.String())
	}
	if item, exists := db.items["board"]; exists {
		t.Fatalf("a refused registration reserved the id: %+v", item)
	}

	// The id is still free for the next publisher, which is what the leftover row
	// prevented: its reservation belonged to the account that never published.
	gateway.setRespond(nil)
	taken := httptest.NewRecorder()
	handler.HandleApps(taken, artifactAppsRequest(8, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"Board","publicKey":"key"}`))
	if taken.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", taken.Code, taken.Body.String())
	}
	if item := db.items["board"]; item.OwnerUID != 8 || item.CreatorUID != 8 {
		t.Fatalf("metadata = %+v, want owner 8 / creator 8", item)
	}
}

func TestArtifactAppRejectsUnprovenCreatorBeforePublishing(t *testing.T) {
	for _, tc := range []struct {
		name, topic     string
		messageID, from int64
	}{
		{"no source", "", 0, 8}, {"unrelated topic", "p2p_7_8", 12, 8}, {"missing message", "p2p_8_42", 13, 8}, {"bot source", "p2p_8_42", 12, 42},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gateway := newArtifactAppsGateway(t)
			handler := gateway.handler()
			db := newAppMetadataTestStore()
			handler.SetStore(db)
			db.messages = []*types.Message{{ID: 12, TopicID: "p2p_8_42", FromUID: tc.from}}
			body, _ := json.Marshal(map[string]any{"id": "board", "title": "title", "source_topic_id": tc.topic, "source_message_id": tc.messageID})
			r := httptest.NewRecorder()
			handler.HandleApps(r, artifactAppsRequest(42, http.MethodPost, "/api/artifacts/apps", string(body)))
			if r.Code != 400 {
				t.Fatalf("status=%d body=%s", r.Code, r.Body.String())
			}
			if len(db.items) != 0 {
				t.Fatal("invalid creator was persisted")
			}
			for _, call := range gateway.recorded() {
				if call.method != http.MethodGet {
					t.Fatal("invalid source published")
				}
			}
		})
	}
}

func TestArtifactAppLegacyEditDoesNotInventCreator(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "legacy", Agent: "42", Title: "Legacy"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	handler.SetStore(db)
	r := httptest.NewRecorder()
	handler.HandleApps(r, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/legacy", `{"title":"Renamed"}`))
	if r.Code != 200 || db.items["legacy"].CreatorUID != 0 {
		t.Fatalf("legacy edit: %s %+v", r.Body.String(), db.items)
	}
	db.fail = true
	failed := httptest.NewRecorder()
	handler.HandleApps(failed, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps?agent=42", ""))
	if failed.Code != 503 {
		t.Fatal("metadata outage silently returned stale gateway metadata")
	}
}

func TestArtifactAppTitleLengthMatchesRegistrationAndMetadataUpdate(t *testing.T) {
	for _, character := range []string{"a", "界", "😀"} {
		for _, length := range []int{127, 128, 129} {
			title := strings.Repeat(character, length)
			for _, method := range []string{http.MethodPost, http.MethodPatch} {
				t.Run(fmt.Sprintf("%s/%s/%d", method, character, length), func(t *testing.T) {
					gateway := newArtifactAppsGateway(t)
					gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "Before"})
					handler := gateway.handler()
					handler.SetStore(newAppMetadataTestStore())
					body, err := json.Marshal(map[string]string{"id": "board", "title": title})
					if err != nil {
						t.Fatal(err)
					}
					uid, route, want := int64(42), "/api/artifacts/apps", http.StatusCreated
					if method == http.MethodPatch {
						uid, route, want = 7, route+"/board", http.StatusOK
					}
					if length > artifactAppsMaxTitleLen {
						want = http.StatusBadRequest
					}
					response := httptest.NewRecorder()
					handler.HandleApps(response, artifactAppsRequest(uid, method, route, string(body)))
					if response.Code != want {
						t.Fatalf("status=%d, want %d: %s", response.Code, want, response.Body.String())
					}
				})
			}
		}
	}
}

func TestArtifactAppRejectsInvalidMetadata(t *testing.T) {
	for _, body := range []string{`{"title":""}`, `{"title":"ok","icon_url":"javascript:alert(1)"}`, `{"title":"ok","icon_url":"//evil.example/icon"}`, `{"title":"ok","icon_url":"/uploads/../api/me"}`} {
		gateway := newArtifactAppsGateway(t)
		gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "Before"})
		handler := gateway.handler()
		handler.SetStore(newAppMetadataTestStore())
		r := httptest.NewRecorder()
		handler.HandleApps(r, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board", body))
		if r.Code != 400 {
			t.Fatalf("accepted %s: %d", body, r.Code)
		}
	}
}

func TestArtifactAppDirectHumanPublicationAndLegacyDeleteCleanup(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	handler.SetStore(db)
	r := httptest.NewRecorder()
	handler.HandleApps(r, artifactAppsRequest(8, http.MethodPost, "/api/artifacts/apps", `{"id":"human-app","title":"Mine","creator_uid":7}`))
	if r.Code != http.StatusCreated || db.items["human-app"].CreatorUID != 8 {
		t.Fatalf("human publish: %s", r.Body.String())
	}
	var app artifactApp
	json.Unmarshal(r.Body.Bytes(), &app)
	if !app.CanManage {
		t.Fatal("human creator cannot manage own app")
	}
	gateway.setApps(artifactApp{ID: "human-app", Agent: "8", Title: "Mine"})
	r = httptest.NewRecorder()
	handler.HandleApps(r, artifactAppsRequest(8, http.MethodDelete, "/api/artifacts/apps/human-app", ""))
	if r.Code != http.StatusOK {
		t.Fatal(r.Body.String())
	}
	if _, exists := db.items["human-app"]; exists {
		t.Fatal("deleted application's provenance would leak into a new app with the same ID")
	}
}

// T7: visibility is an owner-only setting and it has to reach the gateway, which
// is what actually enforces private. A presentation-only edit must stay local,
// so the gateway write happens only when the value changes.
func TestArtifactAppPatchChangesVisibilityThroughTheGateway(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Visibility: artifactAppVisibilityPublic, Title: "Board"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	handler.SetStore(db)

	private := httptest.NewRecorder()
	handler.HandleApps(private, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board",
		`{"title":"Board","visibility":"private"}`))
	if private.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", private.Code, private.Body.String())
	}
	var updated artifactApp
	if err := json.Unmarshal(private.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.Visibility != artifactAppVisibilityPrivate {
		t.Fatalf("visibility = %q, want private", updated.Visibility)
	}
	forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
	if forwarded["visibility"] != artifactAppVisibilityPrivate || forwarded["ownerUid"] != "7" || forwarded["agent"] != "42" || forwarded["id"] != "board" {
		t.Fatalf("forwarded visibility change = %v", forwarded)
	}
	// The platform's title ceiling is higher than the gateway's, and the gateway
	// keeps its stored title on an update, so the switch must not carry it.
	if title, present := forwarded["title"]; present {
		t.Fatalf("visibility change forwarded the platform title: %v", title)
	}

	// A title the platform accepts but the gateway would refuse still changes
	// visibility: it is never forwarded.
	longTitle := strings.Repeat("长", 70)
	renamed := httptest.NewRecorder()
	handler.HandleApps(renamed, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board",
		`{"title":"`+longTitle+`","visibility":"private"}`))
	if renamed.Code != http.StatusOK {
		t.Fatalf("long title status = %d, body = %s", renamed.Code, renamed.Body.String())
	}
	if forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway)); forwarded["title"] != nil {
		t.Fatalf("long title was forwarded: %v", forwarded["title"])
	}
	if item := db.items["board"]; item.Title != longTitle || item.OwnerUID != 7 {
		t.Fatalf("metadata = %+v, want the platform title kept locally", item)
	}

	// An unknown mode is refused before anything is written.
	before := len(gateway.recorded())
	invalid := httptest.NewRecorder()
	handler.HandleApps(invalid, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board",
		`{"title":"Board","visibility":"everyone"}`))
	if invalid.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400: %s", invalid.Code, invalid.Body.String())
	}
	if calls := gateway.recorded()[before:]; len(calls) != 1 || calls[0].method != http.MethodGet {
		t.Fatalf("invalid visibility wrote to the gateway: %+v", calls)
	}

	// Only the owner may change it.
	other := httptest.NewRecorder()
	handler.HandleApps(other, artifactAppsRequest(8, http.MethodPatch, "/api/artifacts/apps/board",
		`{"title":"Board","visibility":"private"}`))
	if other.Code != http.StatusNotFound {
		t.Fatalf("non-owner status = %d, want 404", other.Code)
	}
}

func TestArtifactAppPatchWithoutVisibilityKeepsTheGatewayUntouched(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Visibility: artifactAppVisibilityPrivate, Title: "Board"})
	handler := gateway.handler()
	handler.SetStore(newAppMetadataTestStore())

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board",
		`{"title":"Renamed"}`))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	for _, call := range gateway.recorded() {
		if call.method != http.MethodGet {
			t.Fatalf("presentation edit mutated the gateway: %+v", call)
		}
	}
}

// A private switch is reported only when the gateway says it will serve the entry
// privately. A gateway that predates the field accepts the registration and keeps
// the page open; answering "saved" would promise a closed link that works for
// everybody.
func TestArtifactAppPrivateIsReportedOnlyWhenTheGatewayConfirmsIt(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setRespond(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode(map[string]any{"apps": []artifactApp{
				{ID: "board", Agent: "42", OwnerUID: "7", Title: "Board"},
			}})
			return
		}
		// No visibility in the answer: the entry stays public.
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": "board", "status": "updated"})
	})
	handler := gateway.handler()
	handler.SetStore(newAppMetadataTestStore())

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board",
		`{"title":"Board","visibility":"private"}`))
	if recorder.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502: %s", recorder.Code, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "artifact_visibility_not_applied") {
		t.Fatalf("body = %s, want the visibility failure", recorder.Body.String())
	}
}

// A publication whose gateway write succeeded but whose answer never reached the
// platform is retried as an update. That retry carries the same verified source
// and is the only remaining record of who asked for the application.
func TestArtifactAppRetryRecordsTheCreatorOfTheLostPublication(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Visibility: artifactAppVisibilityPublic, Title: "首发"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.messages = []*types.Message{{ID: 12, TopicID: "p2p_7_42", FromUID: 8}}
	handler.SetStore(db)

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(42, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"首发","publicKey":"ssh-ed25519 AAAA","source_topic_id":"p2p_7_42","source_message_id":12}`))
	if recorder.Code != http.StatusCreated {
		t.Fatalf("retry status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	item, exists := db.items["board"]
	if !exists || item.CreatorUID != 8 || item.OwnerUID != 7 || item.AgentUID != 42 {
		t.Fatalf("metadata = %+v, want creator 8 / owner 7 / agent 42", item)
	}

	// An update that carries no source at all still goes through; it simply
	// records no creator, because nothing verifies one.
	gateway.setApps(artifactApp{ID: "second", Agent: "42", OwnerUID: "7", Visibility: artifactAppVisibilityPublic, Title: "第二"})
	unverified := httptest.NewRecorder()
	handler.HandleApps(unverified, artifactAppsRequest(42, http.MethodPost, "/api/artifacts/apps",
		`{"id":"second","title":"第二"}`))
	if unverified.Code != http.StatusCreated {
		t.Fatalf("unverified update status = %d, body = %s", unverified.Code, unverified.Body.String())
	}
	if item := db.items["second"]; item.CreatorUID != 0 {
		t.Fatalf("unverified update claimed a creator: %+v", item)
	}
}

// A row an instance that predated ownership reserved has owner_uid = 0. It is
// unattributed, not somebody else's: the next write from the owner claims it,
// instead of answering 503 until the next boot's backfill.
func TestArtifactAppUpdateClaimsARowAnOlderInstanceLeftUnattributed(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Visibility: artifactAppVisibilityPublic, Title: "Board"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, CreatorUID: 8, Title: "Board"}
	handler.SetStore(db)

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board",
		`{"title":"Renamed"}`))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if item := db.items["board"]; item.OwnerUID != 7 || item.Title != "Renamed" || item.CreatorUID != 8 {
		t.Fatalf("metadata = %+v, want owner 7 / creator 8 / title Renamed", item)
	}
}

// An unattributed row goes with the application it describes. Left behind, it
// would hand its presentation and creator to whoever publishes that id next.
func TestArtifactAppDeleteRemovesAnUnattributedRow(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Visibility: artifactAppVisibilityPublic, Title: "Board"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, CreatorUID: 8, Title: "Former owner's title"}
	handler.SetStore(db)

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(7, http.MethodDelete, "/api/artifacts/apps/board", ""))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if _, exists := db.items["board"]; exists {
		t.Fatalf("unattributed row survived the delete: %+v", db.items["board"])
	}

	// The id is free again, and the next publisher records its own copy.
	gateway.setApps()
	republished := httptest.NewRecorder()
	handler.HandleApps(republished, artifactAppsRequest(8, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"New"}`))
	if republished.Code != http.StatusCreated {
		t.Fatalf("republish status = %d, body = %s", republished.Code, republished.Body.String())
	}
	if item := db.items["board"]; item.OwnerUID != 8 || item.CreatorUID != 8 || item.Title != "New" {
		t.Fatalf("republished metadata = %+v, want the new publisher's own copy", item)
	}
}
