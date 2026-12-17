package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/minio/minio-go/v7"
)

// Only control requests go through Cats. A per-process reservation binds a
// random ID to the original principal, topic, immutable manifest and ZOS key.
// A restart fails closed; the multipart sweep also collects those orphans.
type chatDirectSessions struct {
	mu     sync.Mutex
	active map[string]*chatDirectSession
}

type chatDirectSession struct {
	uid      int64
	download chatDownload
	manifest taskInputManifest
	busy     bool
}

func (d *chatDirectSessions) reserve(id string, s *chatDirectSession) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.active == nil {
		d.active = make(map[string]*chatDirectSession)
	}
	if len(d.active) >= maxChunkSessions || d.active[id] != nil {
		return false
	}
	for _, other := range d.active {
		if other.uid == s.uid {
			return false
		}
	}
	s.busy = true
	d.active[id] = s
	return true
}
func (d *chatDirectSessions) acquire(id string, uid int64, topic string) *chatDirectSession {
	d.mu.Lock()
	defer d.mu.Unlock()
	s := d.active[id]
	if s == nil || s.busy || s.uid != uid || topic != s.download.Topic || !time.Now().Before(s.manifest.Expires) {
		return nil
	}
	s.busy = true
	return s
}
func (d *chatDirectSessions) release(id string, remove bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if remove {
		delete(d.active, id)
	} else {
		d.active[id].busy = false
	}
}

func (h *UploadHandler) HandleChatDirect(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int) {
		writeUploadJSON(w, code, map[string]string{"error": "private chat upload unavailable"})
	}
	if r.Method != http.MethodPost {
		fail(405)
		return
	}
	uid := UIDFromContext(r.Context())
	topic := r.Header.Get("X-CatsCo-Topic")
	l := h.links
	if uid <= 0 {
		fail(401)
		return
	}
	if l == nil {
		fail(503)
		return
	}
	if !validCanonicalTopicID(topic) || !l.allowed(uid, topic) {
		fail(403)
		return
	}
	var q struct {
		Action  string   `json:"action"`
		ID      string   `json:"id"`
		Name    string   `json:"name"`
		Size    int64    `json:"size"`
		Digests []string `json:"digests"`
		Part    int      `json:"part"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&q) != nil || dec.Decode(new(any)) != io.EOF {
		fail(400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	core := minio.Core{Client: l.z.client}
	bucket := l.z.bucket
	if q.Action == "create" {
		if q.Size > deliveryFileMax {
			fail(413)
			return
		}
		id := generateSessionID()
		s := &chatDirectSession{uid: uid, download: chatDownload{Topic: topic, Key: chatFilePrefix + generateSessionID(), Name: q.Name, Size: q.Size}, manifest: taskInputManifest{Size: q.Size, Digests: q.Digests, Expires: time.Now().Add(12 * time.Hour)}}
		if q.ID != "" || q.Name == "." || q.Name == ".." || !s.download.valid() || !s.manifest.valid() {
			fail(400)
			return
		}
		if !l.direct.reserve(id, s) {
			h.metrics.record("direct_rejected", 0)
			fail(429)
			return
		}
		upload, err := core.NewMultipartUpload(ctx, bucket, s.download.Key, minio.PutObjectOptions{ContentType: "application/octet-stream"})
		if err != nil || upload == "" {
			l.direct.release(id, true)
			h.metrics.record("direct_error", 0)
			fail(502)
			return
		}
		s.manifest.Upload = upload
		l.direct.release(id, false)
		h.metrics.record("direct_started", 0)
		writeUploadJSON(w, 200, map[string]string{"id": id})
		return
	}
	s := l.direct.acquire(q.ID, uid, topic)
	if s == nil {
		fail(409)
		return
	}
	remove := false
	defer func() { l.direct.release(q.ID, remove) }()
	m, key := s.manifest, s.download.Key
	switch q.Action {
	case "put":
		if m.length(q.Part) == 0 {
			fail(400)
			return
		}
		grant, err := l.z.taskInputPUT(ctx, key, m, q.Part)
		if err != nil {
			fail(502)
			return
		}
		writeUploadJSON(w, 200, map[string]string{"url": grant})
	case "abort":
		if core.AbortMultipartUpload(ctx, bucket, key, m.Upload) != nil {
			h.metrics.record("direct_error", 0)
			fail(502)
			return
		}
		remove = true
		h.metrics.record("direct_aborted", 0)
		writeUploadJSON(w, 200, map[string]bool{"aborted": true})
	case "complete":
		parts, err := l.z.taskInputParts(ctx, key, m)
		if err != nil || len(parts) != len(m.Digests) {
			h.metrics.record("direct_error", 0)
			fail(409)
			return
		}
		if _, err = core.CompleteMultipartUpload(ctx, bucket, key, m.Upload, parts, minio.PutObjectOptions{}); err != nil {
			h.metrics.record("direct_error", 0)
			fail(502)
			return
		}
		remove = true
		link, err := l.issue(ctx, s.download)
		if err != nil {
			clean, stop := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
			defer stop()
			l.remove(clean, key)
			h.metrics.record("direct_error", 0)
			fail(502)
			return
		}
		h.metrics.record("direct_completed", m.Size)
		writeUploadJSON(w, 200, uploadPayload{URL: link, Name: s.download.Name, Type: "chat_link", Size: m.Size})
	default:
		fail(400)
	}
}

func (l *chatLinks) sweepDirect(ctx context.Context, now time.Time) {
	d := &l.direct
	d.mu.Lock()
	for id, s := range d.active {
		if !s.busy && !now.Before(s.manifest.Expires) {
			delete(d.active, id)
		}
	}
	d.mu.Unlock()
	core := minio.Core{Client: l.z.client}
	var key, upload string
	for ctx.Err() == nil {
		page, err := core.ListMultipartUploads(ctx, l.z.bucket, chatFilePrefix, key, upload, "", 1000)
		if err != nil {
			return
		}
		for _, u := range page.Uploads {
			if chatFileKey.MatchString(u.Key) && u.UploadID != "" && !u.Initiated.IsZero() && now.Sub(u.Initiated) > 13*time.Hour {
				_ = core.AbortMultipartUpload(ctx, l.z.bucket, u.Key, u.UploadID)
			}
		}
		if !page.IsTruncated || (key == page.NextKeyMarker && upload == page.NextUploadIDMarker) {
			return
		}
		key, upload = page.NextKeyMarker, page.NextUploadIDMarker
	}
}
