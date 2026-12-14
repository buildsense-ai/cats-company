package server

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store/types"
)

func TestGatewaySidebarDirectDelivery(t *testing.T) {
	const topic = "p2p_7_9"
	f := newOpenBindingFixture(t)
	binding := f.open(t, topic)
	bot := &Client{hub: f.hub, uid: 9, accountType: types.AccountBot, send: make(chan []byte, 16)}
	f.hub.clients[9] = map[*Client]struct{}{bot: {}}
	metadata := map[string]interface{}{
		artifactSidebarOpenRefKey: binding.OpenRef,
		artifactSidebarContextKey: map[string]string{"id": "forged", "title": "forged"},
	}
	assertDelivery := func(want bool) {
		t.Helper()
		select {
		case raw := <-bot.send:
			var msg ServerMessage
			if err := json.Unmarshal(raw, &msg); err != nil || msg.Data == nil {
				t.Fatalf("invalid delivery (%v): %s", err, raw)
			}
			app, found := msg.Data.Metadata[artifactSidebarContextKey].(map[string]interface{})
			if want != found || found && (len(app) != 2 || app["id"] != "board" || app["title"] == "") {
				t.Fatalf("unexpected sidebar delivery: %s", raw)
			}
			if strings.Contains(string(raw), binding.OpenRef) || strings.Contains(string(raw), "forged") {
				t.Fatalf("untrusted input leaked: %s", raw)
			}
		default:
			t.Fatal("missing bot delivery")
		}
	}
	send := func(token, id string, fields map[string]interface{}) {
		t.Helper()
		body, _ := json.Marshal(SendMessageRequest{TopicID: topic, ClientMsgID: id, Type: "text", Content: json.RawMessage(`"work on this"`), Metadata: fields})
		r := httptest.NewRequest(http.MethodPost, "/api/messages/send", strings.NewReader(string(body)))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		JWTAuthMiddlewareWithDB(f.db)(f.bindings.messages.HandleSendMessage)(w, r)
		if w.Code != 200 || strings.Contains(w.Body.String(), "artifact_sidebar") {
			t.Fatalf("unexpected sender response: %d %s", w.Code, w.Body.String())
		}
	}
	send(f.otherSession, "wrong-session", metadata)
	assertDelivery(false)
	send(f.token, "no-sidebar", map[string]interface{}{artifactSidebarContextKey: metadata[artifactSidebarContextKey]})
	assertDelivery(false)
	send(f.token, "http", metadata)
	assertDelivery(true)

	sender := &Client{hub: f.hub, uid: 7, accountType: types.AccountHuman, send: make(chan []byte, 16),
		authSessionFingerprint: sha256.Sum256([]byte(f.token)), hasAuthSessionFingerprint: true}
	f.hub.handlePub(sender, &MsgClientPub{ID: "ws", ClientMsgID: "ws", Topic: topic, Type: "text",
		Content: json.RawMessage(`"follow up"`), Metadata: metadata})
	assertDelivery(true)
	f.request(t, http.MethodDelete, "/api/artifacts/open-bindings/"+binding.OpenRef, f.token, nil, 204)
	send(f.token, "closed", metadata)
	assertDelivery(false)

	for _, msg := range f.db.durable {
		if _, ok := msg.Metadata[artifactSidebarOpenRefKey]; ok {
			t.Fatal("open ref persisted")
		}
		if _, ok := msg.Metadata[artifactSidebarContextKey]; ok {
			t.Fatal("sidebar identity persisted")
		}
	}
}
