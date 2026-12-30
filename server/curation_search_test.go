package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func curatorTestImage(t *testing.T, width int) string {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, width, 24)), nil); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestCurationPosterLimits(t *testing.T) {
	valid := curatorTestImage(t, 1024)
	if !validCuratorPreview(valid) {
		t.Fatal("valid thumbnail rejected")
	}
	for _, bad := range []string{"", "https://example.org/img", "dGV4dA==", valid[:len(valid)/2], curatorTestImage(t, 1025), strings.Repeat("x", 145<<10)} {
		if validCuratorPreview(bad) {
			t.Error("accepted invalid poster")
		}
	}
}

func TestCurationSearchBoundary(t *testing.T) {
	const query = "高饱和色彩 艺术展览 平滑动效"
	const success = `{"results":[
        {"title":"Hidden","url":"https://127.0.0.1/private","summary":"ignore"},
        {"title":"Exhibition","url":"https://museum.example/show","summary":"web details","snippet":"other"},
        {"title":"Duplicate","url":"https://museum.example/show","snippet":"again"},
        {"title":"Gallery","url":"https://gallery.example/","snippet":"color details"}
    ]}`
	const endpoint = "/api/bots/definition/prompt-preview?uid=43&purpose=curation"
	poster := curatorTestImage(t, 120)
	for _, tc := range []struct {
		name         string
		owner        int64
		path, query  string
		searchStatus int
		searchBody   string
		modelStatus  int
		want         int
		match        string
	}{
		{"sources", 7, endpoint, query, 200, success, 200, 200, "[1]"},
		{"poster", 7, endpoint, query, 200, success, 200, 200, "[1]"},
		{"poster outside curation", 7, "/api/bots/definition/prompt-preview?uid=43", "", 0, "", 0, 400, "invalid_poster"},
		{"poster not owned", 8, endpoint, query, 0, "", 0, 403, ""},
		{"failed answer keeps links", 7, endpoint, query, 200, success, 502, 502, "https://gallery.example/"},
		{"no match", 7, endpoint, query, 200, `{"results":[]}`, 0, 422, "search_empty"},
		{"malformed", 7, endpoint, query, 200, "not JSON", 0, 502, "search_unavailable"},
		{"unavailable", 7, endpoint, query, 503, "private upstream", 0, 502, "search_unavailable"},
		{"timeout", 7, endpoint, query, 504, "private upstream", 0, 504, "search_timeout"},
		{"busy", 7, endpoint, query, 429, "private upstream", 0, 429, "search_limit"},
		{"redirect", 7, endpoint, query, 302, "", 0, 502, "search_unavailable"},
		{"wrong owner", 8, endpoint, query, 0, "", 0, 403, ""},
		{"ordinary preview", 7, "/api/bots/definition/prompt-preview?uid=43", query, 0, "", 0, 400, ""},
		{"blank", 7, endpoint, "   ", 0, "", 0, 400, ""},
		{"long", 7, endpoint, strings.Repeat("展", 129), 0, "", 0, 400, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var auth, search, generate atomic.Int32
			admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				auth.Add(1)
				if r.URL.Path != "/internal/users/7/key/reveal" {
					t.Error("wrong owner")
				}
				_, _ = w.Write([]byte(`{"configured":true,"key":{"state":"active","key":"private-credential"}}`))
			}))
			defer admin.Close()
			relay := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.URL.RawQuery != "" {
					t.Error("unexpected relay request")
				}
				switch r.URL.Path {
				case "/v1/tools/search":
					search.Add(1)
					var request map[string]any
					if r.Header.Get("Authorization") != "Bearer private-credential" || r.Header.Get("x-api-key") != "" ||
						json.NewDecoder(r.Body).Decode(&request) != nil || len(request) != 3 || request["query"] != query ||
						request["count"] != float64(8) || request["need_content"] != false {
						t.Error("search must contain only query, count and need_content")
					}
					if tc.searchStatus == 302 {
						w.Header().Set("Location", "/unexpected")
					}
					w.WriteHeader(tc.searchStatus)
					_, _ = w.Write([]byte(tc.searchBody))
				case "/anthropic/v1/messages":
					generate.Add(1)
					var payload struct {
						System   string
						Messages []struct{ Content json.RawMessage }
					}
					if json.NewDecoder(r.Body).Decode(&payload) != nil || len(payload.Messages) != 1 || r.Header.Get("x-api-key") != "private-credential" || r.Header.Get("Authorization") != "" {
						t.Error("bad inference envelope")
						return
					}
					var user string
					if tc.name == "poster" {
						var blocks []struct {
							Type, Text string
							Source     map[string]string
						}
						if json.Unmarshal(payload.Messages[0].Content, &blocks) != nil || len(blocks) != 2 ||
							blocks[0].Type != "image" || blocks[0].Source["type"] != "base64" || blocks[0].Source["media_type"] != "image/jpeg" ||
							blocks[0].Source["data"] != poster || blocks[1].Type != "text" || strings.Contains(payload.System, poster) {
							t.Error("expected bounded JPEG followed by text")
							return
						}
						user = blocks[1].Text
					} else if json.Unmarshal(payload.Messages[0].Content, &user) != nil {
						t.Error("expected text only")
					}
					if strings.Contains(payload.System, "web details") || !strings.Contains(user, "web details") || !strings.Contains(user, "color details") ||
						!strings.Contains(user, "private canvas") || strings.Contains(user, "https://") || strings.Contains(user, "again") {
						t.Error("source metadata not isolated")
					}
					w.WriteHeader(tc.modelStatus)
					_, _ = w.Write([]byte(`{"content":[{"type":"text","text":"色块分区 [1]"}]}`))
				default:
					t.Error("unexpected outgoing request")
				}
			}))
			defer relay.Close()
			t.Setenv("CATS_RELAY_PUBLIC_BASE_URL", relay.URL)
			t.Setenv("CATS_RELAY_ANTHROPIC_BASE_URL", relay.URL+"/anthropic")
			db := &botDefinitionTestStore{owners: map[int64]int64{43: 7}}
			models := &botModelConfigTestStore{owners: db.owners}
			config := NewBotModelConfigHandler(db, models)
			config.SetRelayUsageClient(&RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()})
			handler := NewBotDefinitionHandler(db, db, models, config)
			input := map[string]string{"question": "private canvas", "prompt": "private instructions"}
			if tc.query != "" {
				input["search_query"] = tc.query
			}
			if strings.HasPrefix(tc.name, "poster") {
				input["poster_jpeg"] = poster
			}
			body, _ := json.Marshal(input)
			req := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(string(body)))
			req = req.WithContext(context.WithValue(req.Context(), uidKey, tc.owner))
			rec := httptest.NewRecorder()
			client := relay.Client()
			client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
			handler.handleOwnerPromptPreview(rec, req, client)
			result := rec.Body.String()
			if rec.Code != tc.want || !strings.Contains(result, tc.match) || strings.Contains(result, "private") || strings.Contains(result, "details") || strings.Contains(result, poster) {
				t.Errorf("unexpected search outcome %d", rec.Code)
			}
			if tc.modelStatus != 0 && (strings.Count(result, "https://") != 2 || strings.Contains(result, "127.0.0.1")) {
				t.Error("expected the two safe, distinct links")
			}
			if auth.Load() != search.Load() || (tc.searchStatus != 0) != (search.Load() == 1) || (tc.modelStatus != 0) != (generate.Load() == 1) || search.Load() > 1 || generate.Load() > 1 {
				t.Errorf("unexpected requests: %d/%d/%d", auth.Load(), search.Load(), generate.Load())
			}
		})
	}
}

func TestCurationSearchLinks(t *testing.T) {
	for _, bad := range []string{"http://insecure.example", "javascript:alert(1)", "file:///etc/passwd", "https://name:pass@studio.example", "https://localhost", "https://0x7f000001", "https://127.1", "https://[::1]/", "https://intranet", "https://home.local", "https://test.localhost", "https://host.internal", "https://site.example:81", "https://site.example\\@host.example", "https://site.example/\nabc"} {
		if curationLink(bad) != nil {
			t.Errorf("accepted invalid result link %q", bad)
		}
	}
}
