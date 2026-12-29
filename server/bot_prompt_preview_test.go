package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestOwnerPromptPreview(t *testing.T) {
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/users/7/key/reveal" || r.Method != http.MethodPost {
			t.Errorf("unexpected credential scope %s %s", r.Method, r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"configured":true,"key":{"state":"active","key":"test-token"}}`))
	}))
	defer admin.Close()
	model := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if r.URL.Path != "/v1/messages" || r.Header.Get("x-api-key") != "test-token" || body["model"] != previewModel || body["tools"] != nil || body["thinking"] != nil ||
			!strings.Contains(body["system"].(string), "draft setting") {
			t.Error("unexpected text preview request")
		}
		_, _ = w.Write([]byte(`{"content":[{"type":"thinking","text":"private"},{"type":"text","text":"trial answer"}]}`))
	}))
	defer model.Close()
	t.Setenv("CATS_RELAY_ANTHROPIC_BASE_URL", model.URL)
	db := &botDefinitionTestStore{owners: map[int64]int64{43: 7}}
	models := &botModelConfigTestStore{owners: db.owners}
	config := NewBotModelConfigHandler(db, models)
	config.SetRelayUsageClient(&RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()})
	handler := NewBotDefinitionHandler(db, db, models, config)
	for _, tc := range []struct {
		owner  int64
		input  string
		status int
	}{
		{0, "{}", http.StatusUnauthorized},
		{8, "{}", http.StatusForbidden},
		{7, `{"question":" "}`, http.StatusBadRequest},
		{7, `{"prompt":"draft setting","question":"what next?"}`, http.StatusOK},
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/bots/definition/prompt-preview?uid=43", strings.NewReader(tc.input))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, tc.owner))
		rec := httptest.NewRecorder()
		handler.handleOwnerPromptPreview(rec, req, model.Client())
		if rec.Code != tc.status {
			t.Fatalf("status %d, want %d: %s", rec.Code, tc.status, rec.Body)
		}
		if tc.status == http.StatusOK {
			var response map[string]string
			if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil || len(response) != 1 || response["answer"] != "trial answer" {
				t.Fatalf("unexpected preview response: %s", rec.Body)
			}
		}
	}
	if len(db.records) != 0 {
		t.Fatal("preview wrote a definition")
	}
}

func TestOwnerPromptPreviewCuration(t *testing.T) {
	for _, tc := range []struct {
		name                             string
		firstKeyStatus, nextKeyStatus    int
		modelStatus                      int
		modelBody                        string
		wantStatus, keyCalls, modelCalls int
		wantText                         string
	}{
		{"preflight recovers", 503, 200, 200, `{"content":[{"type":"thinking","text":"private"},{"type":"text","text":"展览参考"}]}`, 200, 2, 1, "展览参考"},
		{"relay unavailable", 502, 503, 0, "", 503, 2, 0, "preview_relay_unavailable"},
		{"permission denied", 403, 200, 0, "", 503, 1, 0, "preview_relay_unavailable"},
		{"disabled", 403, 200, 0, "", 503, 1, 0, "preview_key_inactive"},
		{"rate limited", 429, 200, 0, "", 503, 1, 0, "preview_relay_unavailable"},
		{"inactive", 200, 200, 0, "", 503, 1, 0, "preview_key_inactive"},
		{"inference failed", 200, 200, 503, "private", 502, 1, 1, "模型暂时无法试答"},
		{"truncated", 200, 200, 200, `{"stop_reason":"max_tokens","content":[{"type":"text","text":"private"}]}`, 502, 1, 1, "策展回复未完成"},
		{"no text", 200, 200, 200, `{"content":[{"type":"thinking","text":"private"}]}`, 502, 1, 1, "模型没有返回文字"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var keyCalls, modelCalls atomic.Int32
			admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.URL.Path != "/internal/users/7/key/reveal" {
					t.Error("unexpected credential path")
				}
				status := tc.firstKeyStatus
				if keyCalls.Add(1) > 1 {
					status = tc.nextKeyStatus
				}
				w.WriteHeader(status)
				switch {
				case tc.name == "disabled":
					_, _ = w.Write([]byte(`{"error":"relay key is disabled"}`))
				case status != 200:
					_, _ = w.Write([]byte(`{"error":"private relay detail"}`))
				case tc.name == "inactive":
					_, _ = w.Write([]byte(`{"configured":false,"key":{"state":"inactive"}}`))
				default:
					_, _ = w.Write([]byte(`{"configured":true,"key":{"state":"active","key":"private-test-key"}}`))
				}
			}))
			defer admin.Close()
			model := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				modelCalls.Add(1)
				var body struct {
					Thinking  struct{ Type string }
					MaxTokens int `json:"max_tokens"`
				}
				if json.NewDecoder(r.Body).Decode(&body) != nil || body.Thinking.Type != "disabled" || body.MaxTokens != 1024 || r.Header.Get("x-api-key") != "private-test-key" {
					t.Error("unexpected curation request")
				}
				w.WriteHeader(tc.modelStatus)
				_, _ = w.Write([]byte(tc.modelBody))
			}))
			defer model.Close()
			t.Setenv("CATS_RELAY_ANTHROPIC_BASE_URL", model.URL)
			db := &botDefinitionTestStore{owners: map[int64]int64{43: 7}}
			models := &botModelConfigTestStore{owners: db.owners}
			config := NewBotModelConfigHandler(db, models)
			config.SetRelayUsageClient(&RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()})
			handler := NewBotDefinitionHandler(db, db, models, config)
			req := httptest.NewRequest(http.MethodPost, "/api/bots/definition/prompt-preview?uid=43&purpose=curation", strings.NewReader(`{"question":"找找艺术展览参考"}`))
			req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
			rec := httptest.NewRecorder()
			handler.handleOwnerPromptPreview(rec, req, model.Client())
			if rec.Code != tc.wantStatus || !strings.Contains(rec.Body.String(), tc.wantText) || strings.Contains(rec.Body.String(), "private") ||
				int(keyCalls.Load()) != tc.keyCalls || int(modelCalls.Load()) != tc.modelCalls {
				t.Fatalf("unexpected curation result: status=%d key calls=%d model calls=%d", rec.Code, keyCalls.Load(), modelCalls.Load())
			}
		})
	}
}
