package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func testBetaOps(now time.Time, size int) *BetaOps {
	return &BetaOps{start: now.Add(-time.Hour), end: now.Add(time.Hour), events: make(chan store.BetaOpsEvent, size)}
}

func TestBetaOpsOnlyEnqueuesAcceptedChat(t *testing.T) {
	b := testBetaOps(time.Now(), 1)
	b.recordChat(10, &normalizedMessagePayload{DisplayType: "thinking", StoredType: "text"}, &savedMessageResult{ID: 1})
	b.recordChat(10, &normalizedMessagePayload{DisplayType: "text", Role: "assistant"}, &savedMessageResult{ID: 2})
	b.recordChat(10, &normalizedMessagePayload{DisplayType: "text"}, &savedMessageResult{ID: 3, Duplicate: true})
	b.recordChat(10, &normalizedMessagePayload{DisplayType: "text"}, &savedMessageResult{ID: 4})
	b.recordChat(10, &normalizedMessagePayload{DisplayType: "text"}, &savedMessageResult{ID: 5})
	if len(b.events) != 1 || b.dropped.Load() != 1 {
		t.Fatalf("queued=%d dropped=%d", len(b.events), b.dropped.Load())
	}
	event := <-b.events
	if event.UID != 10 || event.Key != "4" || event.Kind != "chat" {
		t.Fatalf("unexpected chat event: %+v", event)
	}
}

func TestBetaOpsPageEventsKeepTimestampAndRejectPartialValidation(t *testing.T) {
	now := time.Now().UTC()
	b := testBetaOps(now, 1)
	page := betaOpsPageEvent{ID: "0123456789abcdef0123456789abcdef", Kind: "view", Surface: "artifact", OccurredAt: now.Add(-time.Second)}
	invalid := page
	invalid.Surface = "private-page"
	post := func(uid int64, events ...betaOpsPageEvent) *httptest.ResponseRecorder {
		payload, err := json.Marshal(map[string]any{"events": events})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/beta-ops/page-events", bytes.NewReader(payload))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, uid))
		res := httptest.NewRecorder()
		b.HandlePageEvents(res, req)
		return res
	}
	if response := post(0, page); response.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized status = %d", response.Code)
	}
	if response := post(8, page, invalid); response.Code != http.StatusBadRequest || len(b.events) != 0 {
		t.Fatalf("invalid status=%d queued=%d", response.Code, len(b.events))
	}
	if response := post(8, page); response.Code != http.StatusAccepted {
		t.Fatalf("valid status = %d: %s", response.Code, response.Body)
	}
	if response := post(8, page); response.Code != http.StatusServiceUnavailable {
		t.Fatalf("queue full status = %d", response.Code)
	}
	event := <-b.events
	if event.UID != 8 || event.Surface != "artifact" || !event.OccurredAt.Equal(page.OccurredAt) {
		t.Fatalf("unexpected page event: %+v", event)
	}
}

func TestBetaOpsReportReadOnlyAllowlist(t *testing.T) {
	const path = "/local/commercial-ops/api/beta-ops?section=overview"
	if !relayAdminPathAllowed(path) || !relayAdminMethodAllowed(http.MethodGet, path) || relayAdminMethodAllowed(http.MethodPost, path) {
		t.Fatal("beta ops proxy must allow only reads")
	}
	for _, tc := range []struct {
		name   string
		method string
		query  string
		scope  []string
		remote string
		status int
	}{
		{name: "unscoped", method: http.MethodGet, status: http.StatusForbidden},
		{name: "external", method: http.MethodGet, scope: []string{commercialOpsReadScope}, remote: "203.0.113.8:443", status: http.StatusForbidden},
		{name: "post", method: http.MethodPost, scope: []string{commercialOpsReadScope}, status: http.StatusMethodNotAllowed},
		{name: "bad limit", method: http.MethodGet, query: "section=overview&limit=101", scope: []string{commercialOpsReadScope}, status: http.StatusBadRequest},
		{name: "bad filter", method: http.MethodGet, query: "section=redemptions&filter=raw-code", scope: []string{commercialOpsReadScope}, status: http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ops := NewCommercialOpsHandler(nil, commercialOpsTestVerifier{service: AccountService{Slug: "beta-test", Scopes: tc.scope}}, nil)
			req := commercialOpsRequest(tc.method, "/api/account/commercial-ops/beta-ops?"+tc.query, "")
			if tc.remote != "" {
				req.RemoteAddr = tc.remote
			}
			response := httptest.NewRecorder()
			ops.BetaOpsReadHandler(testBetaOps(time.Now(), 1))(response, req)
			if response.Code != tc.status {
				t.Fatalf("status=%d, want %d: %s", response.Code, tc.status, response.Body)
			}
		})
	}
}

func BenchmarkBetaOpsChatHook(b *testing.B) {
	payload := &normalizedMessagePayload{DisplayType: "text"}
	result := &savedMessageResult{ID: 1234567}
	b.Run("disabled", func(b *testing.B) {
		var ops *BetaOps
		for b.Loop() {
			ops.recordChat(10, payload, result)
		}
	})
	b.Run("enabled", func(b *testing.B) {
		ops := testBetaOps(time.Now(), 1)
		for b.Loop() {
			ops.recordChat(10, payload, result)
			<-ops.events
		}
	})
}

type betaOpsNoHubMessageStore struct{ store.Store }

func (betaOpsNoHubMessageStore) CreateTopic(string, string, int64) error { return nil }
func (betaOpsNoHubMessageStore) SaveMessage(string, int64, string, string) (int64, error) {
	return 7, nil
}

func TestBetaOpsSendMessageWithoutHub(t *testing.T) {
	handler := NewMessageHandler(betaOpsNoHubMessageStore{}, nil)
	req := httptest.NewRequest(http.MethodPost, "/api/messages/send", bytes.NewBufferString(`{"topic_id":"p2p_1_2","content":"hello"}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(1)))
	res := httptest.NewRecorder()
	handler.HandleSendMessage(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("status=%d: %s", res.Code, res.Body)
	}
}
