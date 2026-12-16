package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestChatDirect(t *testing.T) {
	const topic = "p2p_38_57"
	const size = 16 << 30
	var count atomic.Int32
	var aborted atomic.Bool
	md := strings.Repeat("a", 32)
	z, _ := inputStorage(t, func(w http.ResponseWriter, r *http.Request) {
		if !chatFileKey.MatchString(strings.TrimPrefix(r.URL.Path, "/private/")) {
			t.Error("wrong namespace")
		}
		q := r.URL.Query()
		switch {
		case q.Has("uploads"):
			fmt.Fprint(w, "<InitiateMultipartUploadResult><UploadId>test</UploadId></InitiateMultipartUploadResult>")
		case r.Method == "HEAD":
			w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
			w.Header().Set("ETag", `"abc"`)
			w.Header().Set("Content-Length", fmt.Sprint(size))
		case q.Get("uploadId") != "test":
			t.Error("unexpected object transfer")
			w.WriteHeader(400)
		case r.Method == "GET":
			fmt.Fprint(w, "<ListPartsResult>")
			for i := 1; i <= int(count.Load()); i++ {
				fmt.Fprintf(w, `<Part><PartNumber>%d</PartNumber><ETag>"%s"</ETag><Size>%d</Size></Part>`, i, md, taskInputPart)
			}
			fmt.Fprint(w, "</ListPartsResult>")
		case r.Method == "POST":
			fmt.Fprint(w, `<CompleteMultipartUploadResult><Bucket>private</Bucket><ETag>"abc"</ETag></CompleteMultipartUploadResult>`)
		case r.Method == "DELETE":
			aborted.Store(true)
			w.WriteHeader(204)
		default:
			t.Error("unexpected method")
			w.WriteHeader(400)
		}
	})
	h := NewUploadHandler(t.TempDir(), "/uploads")
	h.metrics = &transferMetrics{}
	allowed := true
	h.links = newChatLinks(z, "https://app.example", func(uid int64, top string) bool { return allowed })
	call := func(uid int64, top string, req map[string]any, want int) map[string]any {
		t.Helper()
		body, _ := json.Marshal(req)
		r := httptest.NewRequest("POST", "/api/chat-files/direct", bytes.NewReader(body))
		r.Header.Set("X-CatsCo-Topic", top)
		w := httptest.NewRecorder()
		h.HandleChatDirect(w, r.WithContext(context.WithValue(r.Context(), uidKey, uid)))
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s got %d want %d", req["action"], w.Code, want)
		}
		var result map[string]any
		if json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal("response")
		}
		return result
	}
	digests := make([]string, 128)
	for i := range digests {
		digests[i] = strings.Repeat(md, 3)
	}
	create := map[string]any{"action": "create", "name": "large.bin", "size": size + 1, "digests": digests}
	call(0, topic, create, 401)
	call(57, topic, create, 413)
	create["size"] = 2 << 30
	call(57, topic, create, 400)
	create["size"] = size
	id := call(57, topic, create, 200)["id"].(string)
	call(57, topic, create, 429)
	put := map[string]any{"action": "put", "id": id, "part": 128}
	call(38, topic, put, 409)
	call(57, "grp_123", put, 409)
	allowed = false
	call(57, topic, put, 403)
	allowed = true
	grant := call(57, topic, put, 200)["url"].(string)
	if !strings.Contains(grant, "partNumber=128") || !strings.Contains(grant, "content-length%3Bcontent-md5%3Bhost") {
		t.Fatal("unbound grant")
	}
	put["part"] = 129
	call(57, topic, put, 400)
	finish := map[string]any{"action": "complete", "id": id}
	count.Store(127)
	call(57, topic, finish, 409)
	count.Store(128)
	payload := call(57, topic, finish, 200)
	link := payload["url"].(string)
	if payload["type"] != "chat_link" || payload["size"] != float64(size) || !strings.HasPrefix(link, "https://app.example"+chatDownloadPath) {
		t.Fatal("bad link")
	}
	if d, ok := h.links.open(strings.TrimPrefix(link, "https://app.example"+chatDownloadPath), 38, time.Now()); !ok || d.Topic != topic || d.Size != size {
		t.Fatal("bad ticket")
	}
	call(57, topic, finish, 409)
	id = call(57, topic, create, 200)["id"].(string)
	call(57, topic, map[string]any{"action": "abort", "id": id}, 200)
	checkTransferCounts(t, h.metrics, map[string][2]int64{
		"direct_started": {2, 0}, "direct_rejected": {1, 0}, "direct_aborted": {1, 0},
		"direct_completed": {1, size}, "direct_error": {1, 0},
	})
	if !aborted.Load() {
		t.Fatal("missing abort")
	}
}
