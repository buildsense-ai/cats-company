package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"

	"strings"
	"sync"
	"testing"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"github.com/openchat/openchat/server/store/types"
)

func TestChatAttachmentBoundary(t *testing.T) {
	for _, size := range []int64{2 << 30, 2<<30 + 1, 16 << 30} {
		payload := map[string]any{"size": size, "name": "result.csv"}
		file, _ := json.Marshal(map[string]any{"type": "file", "payload": payload})
		for _, req := range []SendMessageRequest{{TopicID: "p2p_38_57", Type: "file", Content: file}, {TopicID: "p2p_38_57", ContentBlocks: []types.ContentBlock{{Type: "file", Payload: payload}}}} {
			_, err := normalizeMessageRequest(&req)
			if (err != nil) != (size > chatAttachmentMax) {
				t.Fatalf("size %d: %v", size, err)
			}
		}
	}
	h := NewUploadHandler(t.TempDir(), "/uploads")
	for _, n := range []int64{2<<30 + 1, 16 << 30, 16<<30 + 1} {
		postDeliveryChunk(t, h, 57, "", "a.zip", 0, 1, n, strings.NewReader("a"), 413)
	}
}

func TestPrivateChatDownload(t *testing.T) {
	ctx := context.Background()
	const topic = "p2p_38_57"
	const owner = int64(38)
	const agent = int64(57)
	const size = int64(2<<30 + 1)
	stale := chatFilePrefix + strings.Repeat("b", 32)
	fresh := chatFilePrefix + strings.Repeat("c", 32)
	now := time.Now().UTC()
	d := ecsJobDoc{Key: remoteTestKey, State: "completed", Artifacts: []jobArtifact{{ID: strings.Repeat("a", 64), Path: "/output/result.zip", SHA: strings.Repeat("b", 64), Size: size}}}
	final := jobObjectKey(d, d.Artifacts[0].ID)
	var mu sync.Mutex
	var deleted []string
	store := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimPrefix(r.URL.Path, "/private/")
		switch r.Method {
		case "HEAD":
			if key != final && key != fresh {
				t.Errorf("unknown object %s", key)
			}
			w.Header().Set("Last-Modified", now.Format(http.TimeFormat))
			w.Header().Set("Content-Length", fmt.Sprint(size))
			w.Header().Set("ETag", `"ee"`)
		case "DELETE":
			mu.Lock()
			deleted = append(deleted, key)
			mu.Unlock()
			w.WriteHeader(204)
		case "GET":
			if r.URL.Query().Get("list-type") == "2" {
				if r.URL.Query().Get("prefix") != chatFilePrefix {
					t.Error("unsafe listing")
				}
				fmt.Fprint(w, "<ListBucketResult>")
				for _, k := range []string{stale, fresh, final, "uploads/files/permanent.zip", chatFilePrefix + "other"} {
					ts := now.Add(-48 * time.Hour)
					if k == fresh {
						ts = now
					}
					fmt.Fprintf(w, "<Contents><Key>%s</Key><LastModified>%s</LastModified></Contents>", k, ts.Format(time.RFC3339))
				}
				fmt.Fprint(w, "</ListBucketResult>")
				return
			}
			if key != final || r.URL.Query().Get("X-Amz-Signature") == "" || r.URL.Query().Get("X-Amz-Expires") != "300" || !strings.HasPrefix(r.URL.Query().Get("response-content-disposition"), "attachment") {
				t.Error("bad signed GET")
			}
			fmt.Fprint(w, "synthetic")
		default:
			t.Error("unnecessary data transfer")
			w.WriteHeader(400)
		}
	}))
	defer store.Close()
	client, err := minio.New(strings.TrimPrefix(store.URL, "https://"), &minio.Options{Secure: true, Transport: store.Client().Transport, Region: "local", BucketLookup: minio.BucketLookupPath, Creds: credentials.NewStaticV4("test", "synthetic", "")})
	if err != nil {
		t.Fatal(err)
	}
	z := &zosUploadStorage{client: client, bucket: "private"}
	up := NewUploadHandler(t.TempDir(), "/uploads")
	up.metrics = &transferMetrics{}
	up.SetStorage(z)
	t.Setenv("CATSCO_UPLOAD_STAGING_DIR", t.TempDir())
	start := func(uid, size int64, topic string, want int) {
		req := httptest.NewRequest("POST", "/api/chat-files", strings.NewReader("a"))
		req.Header.Set("Content-Range", fmt.Sprintf("bytes 0-0/%d", size))
		req.Header.Set(rawUploadFileNameHeader, "data.bin")
		req.Header.Set(rawUploadFileSizeHeader, fmt.Sprint(size))
		req.Header.Set("X-CatsCo-Topic", topic)
		w := httptest.NewRecorder()
		up.HandleLinkUpload(w, req.WithContext(context.WithValue(ctx, uidKey, uid)))
		if w.Code != want {
			t.Fatalf("size %d: %d want %d", size, w.Code, want)
		}
		if want == 202 {
			var v struct {
				ID string `json:"upload_id"`
			}
			json.Unmarshal(w.Body.Bytes(), &v)
			if v.ID == "" {
				t.Fatal("missing ID")
			}
			if _, _, code := up.chunks.acquire(uid, v.ID, "data.bin", "", "grp_100", size, 1); code != 409 {
				t.Fatal("accepted topic substitution")
			}
			up.chunks.discard(v.ID)
		}
	}
	start(agent, size, topic, 503)
	allowed := true
	up.links = newChatLinks(z, "https://app.example", func(uid int64, s string) bool { return allowed && s == topic && (uid == owner || uid == agent) })
	start(0, size, topic, 401)
	start(99, size, topic, 403)
	start(agent, size, "grp_100", 403)
	start(agent, 2<<30, topic, 400)
	start(agent, size, topic, 202)
	start(agent, 16<<30, topic, 202)
	start(agent, 16<<30+1, topic, 413)
	h, s, a := testJobRental(t)
	if res, _, err := h.call(ctx, owner, agent, a); err != nil || res.IsError {
		t.Fatal("submit")
	}
	s.job.Document, _ = json.Marshal(d)
	a.Action = "get_artifact"
	a.ArtifactID = d.Artifacts[0].ID
	a.ChatLinkTopic = topic
	if res, _, _ := h.call(ctx, owner, agent, a); !res.IsError {
		t.Fatal("fallback without ZOS")
	}
	h.SetJobStorage(z)
	h.UseChatLinks(up)
	if res, _, _ := h.call(ctx, 99, agent, a); !res.IsError {
		t.Fatal("foreign job")
	}
	a.ChatLinkTopic = "grp_100"
	if res, _, _ := h.call(ctx, owner, agent, a); !res.IsError {
		t.Fatal("foreign topic")
	}
	a.ChatLinkTopic = topic
	res, result, err := h.call(ctx, owner, agent, a)
	if err != nil || res.IsError {
		t.Fatal("link issue")
	}
	data := result.(map[string]any)
	link, _ := data["chat_link"].(string)
	if !strings.HasPrefix(link, "https://app.example"+chatDownloadPath) || strings.Contains(link, final) || data["content_base64"] != nil || data["download_url"] != nil {
		t.Fatal("leaked storage or missing link")
	}
	ticket := strings.TrimPrefix(link, "https://app.example"+chatDownloadPath)
	if _, ok := up.links.open(ticket, owner, now.Add(25*time.Hour)); ok {
		t.Fatal("expired")
	}
	if _, ok := up.links.open(ticket+"a", owner, now); ok {
		t.Fatal("tampered")
	}
	if _, err := up.links.issue(ctx, chatDownload{Topic: topic, Name: "other.zip", Key: "uploads/files/other.zip", Size: size}); err == nil {
		t.Fatal("foreign key")
	}
	if _, err := up.links.issue(ctx, chatDownload{Topic: topic, Name: "data.bin", Key: fresh, Size: size}); err != nil {
		t.Fatal(err)
	}
	grant := func(uid int64, want int) string {
		req := httptest.NewRequest("POST", link, nil)
		req.SetPathValue("ticket", ticket)
		rec := httptest.NewRecorder()
		up.HandleDownloadGrant(rec, req.WithContext(context.WithValue(ctx, uidKey, uid)))
		if rec.Code != want {
			t.Fatalf("grant %d want %d", rec.Code, want)
		}
		if want != 200 {
			return ""
		}
		var v struct {
			URL  string `json:"download_url"`
			Name string `json:"name"`
			Size int64  `json:"size"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil || v.Name != "result.zip" || v.Size != size || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("missing or invalid download metadata")
		}
		return v.URL
	}
	grant(0, 403)
	grant(99, 403)
	allowed = false
	grant(owner, 403)
	allowed = true
	signed := grant(owner, 200)
	checkTransferCounts(t, up.metrics, map[string][2]int64{"download_granted": {1, 0}, "download_denied": {3, 0}})
	feedback := func(uid int64, token, body string, want int) {
		t.Helper()
		req := httptest.NewRequest("POST", link+"/feedback", strings.NewReader(body))
		req.SetPathValue("ticket", token)
		w := httptest.NewRecorder()
		up.HandleDownloadFeedback(w, req.WithContext(context.WithValue(ctx, uidKey, uid)))
		if w.Code != want || w.Body.Len() != 0 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("feedback status %d, want %d and empty uncached response", w.Code, want)
		}
	}
	const saved = `{"result":"saved","resumed":true}`
	feedback(0, ticket, saved, 403)
	feedback(99, ticket, saved, 403)
	feedback(owner, ticket+"a", saved, 403)
	allowed = false
	feedback(owner, ticket, saved, 403)
	allowed = true
	for _, bad := range []string{`{}`, saved + `{}`, saved + strings.Repeat(" ", 256),
		`{"result":"saved","size":1,"resumed":false}`, `{"result":"direct_completed","resumed":true}`,
		`{"result":"saved","resumed":null}`, `{"result":"failed","resumed":"true"}`} {
		feedback(owner, ticket, bad, 400)
	}
	feedback(owner, ticket, saved, 204)
	feedback(owner, ticket, `{"result":"failed","resumed":false}`, 204)
	feedback(agent, ticket, `{"result":"cancelled","resumed":false}`, 204)
	checkTransferCounts(t, up.metrics, map[string][2]int64{
		"download_saved": {1, size}, "download_failed": {1, 0}, "download_resumed": {1, 0}, "download_cancelled": {1, 0},
	})
	u, err := url.Parse(signed)
	if err != nil || u.Scheme != "https" {
		t.Fatal("missing signed GET")
	}
	resp, err := store.Client().Get(signed)
	if err != nil {
		t.Fatal("download")
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if string(b) != "synthetic" {
		t.Fatal("bad response")
	}
	page := httptest.NewRecorder()
	up.HandleDownloadPage(page, httptest.NewRequest("GET", link, nil))
	if page.Code != 200 || strings.Contains(page.Body.String(), signed) || page.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatal("insecure landing page")
	}
	csp := page.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "connect-src 'self' "+store.URL+";") || !strings.Contains(csp, "frame-ancestors 'none'") ||
		strings.Contains(page.Body.String(), "__NONCE__") || page.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("download page must only connect to CatsCo and configured storage")
	}
	up.links.sweep(ctx, now)
	mu.Lock()
	defer mu.Unlock()
	if len(deleted) != 1 || deleted[0] != stale {
		t.Fatal("unsafe cleanup")
	}
}
