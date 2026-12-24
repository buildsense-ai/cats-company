package server

import (
	"crypto/sha256"
	"fmt"
	"hash"
	"io"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/minio/minio-go/v7"
)

// Only streamed delivery paths may use this limit. Single HTTP requests,
// images and channels that buffer/encode whole files keep their own bounds.
const (
	deliveryFileMax  int64 = 16 << 30
	uploadChunkMax         = 256 << 20 // below the existing 300 MiB reverse proxy limit
	chunkIdleTimeout       = 15 * time.Minute
	maxChunkSessions       = 4
)

// Sequential chunks stay on one API process. Never use a client ID as a path.
// A restart or a request to another process requires restarting from byte 0.
type uploadChunks struct {
	mu     sync.Mutex
	active map[string]*chunkSession
}

type chunkSession struct {
	uid, size, next   int64
	name, mime, topic string
	digest            hash.Hash
	file              *os.File
	idle              *time.Timer
}

// A nil timer means the session is in use. A timer callback that has already
// fired must not remove the file while a request is writing or persisting it.
func (c *uploadChunks) acquire(uid int64, id, name, mime, topic string, size, start int64) (string, *chunkSession, int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if id != "" {
		s := c.active[id]
		if s == nil || s.uid != uid || s.topic != topic || s.name != name || s.mime != mime || s.size != size || s.idle == nil || s.next != start || !s.idle.Stop() {
			return "", nil, http.StatusConflict
		}
		s.idle = nil
		return id, s, 0
	}
	if start != 0 {
		return "", nil, http.StatusConflict
	}
	if len(c.active) >= maxChunkSessions {
		return "", nil, http.StatusTooManyRequests
	}
	// Reserve the declared size, not just the bytes already received. Keep
	// combined chat staging within the previous 4 x 4 GiB process budget.
	available := deliveryFileMax
	for _, s := range c.active {
		available -= s.size
		if s.uid == uid {
			return "", nil, http.StatusTooManyRequests
		}
	}
	if size > available {
		return "", nil, http.StatusTooManyRequests
	}
	dir := uploadStagingDir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", nil, http.StatusInternalServerError
	}
	file, err := os.CreateTemp(dir, "chunks-*")
	if err != nil {
		return "", nil, http.StatusInternalServerError
	}
	if c.active == nil {
		c.active = make(map[string]*chunkSession)
	}
	id = generateSessionID()
	s := &chunkSession{uid: uid, name: name, mime: mime, topic: topic, size: size, file: file, digest: sha256.New()}
	c.active[id] = s
	return id, s, 0
}

func (c *uploadChunks) discard(id string) {
	c.mu.Lock()
	s := c.active[id]
	delete(c.active, id)
	c.mu.Unlock()
	if s != nil {
		_ = s.file.Close()
		_ = os.Remove(s.file.Name())
	}
}

func (h *UploadHandler) receiveChunk(w http.ResponseWriter, r *http.Request, name string, size int64) (uploadPayload, bool) {
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeUploadJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return uploadPayload{}, false
	}
	topic := ""
	limit := chatAttachmentMax
	if r.URL.Path == "/api/chat-files" {
		limit = deliveryFileMax
		topic = r.Header.Get("X-CatsCo-Topic")
		if size <= chatAttachmentMax || !validCanonicalTopicID(topic) {
			writeUploadMetadataInvalid(w)
			return uploadPayload{}, false
		}
		if h.links == nil {
			writeUploadJSON(w, 503, map[string]string{"error": "private ZOS delivery unavailable"})
			return uploadPayload{}, false
		}
		if !h.links.allowed(uid, topic) {
			writeUploadJSON(w, 403, map[string]string{"error": "topic access denied"})
			return uploadPayload{}, false
		}
	}
	if size > limit {
		writeUploadJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"code": uploadTooLargeCode, "error": "file too large", "max_size_mb": limit >> 20})
		return uploadPayload{}, false
	}
	raw := r.Header.Get("Content-Range")
	var start, end, total int64
	_, err := fmt.Sscanf(raw, "bytes %d-%d/%d", &start, &end, &total)
	if err != nil || raw != fmt.Sprintf("bytes %d-%d/%d", start, end, total) || total != size ||
		start < 0 || end < start || end >= size || end-start >= uploadChunkMax ||
		(r.ContentLength >= 0 && r.ContentLength != end-start+1) {
		writeUploadMetadataInvalid(w)
		return uploadPayload{}, false
	}
	id, s, status := h.chunks.acquire(uid, r.Header.Get("X-CatsCo-Upload-Id"), name, r.Header.Get("Content-Type"), topic, size, start)
	if status != 0 {
		writeUploadJSON(w, status, map[string]string{"error": "upload session unavailable"})
		return uploadPayload{}, false
	}
	keep := false
	defer func() {
		if !keep {
			h.chunks.discard(id)
		}
	}()
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(chunkIdleTimeout))
	length := end - start + 1
	var dst io.Writer = io.MultiWriter(s.file, s.digest)
	n, err := io.Copy(dst, http.MaxBytesReader(w, r.Body, length))
	if err != nil || n != length {
		writeUploadIncomplete(w)
		return uploadPayload{}, false
	}
	if end+1 < size {
		h.chunks.mu.Lock()
		s.next = end + 1
		s.idle = time.AfterFunc(chunkIdleTimeout, func() { h.chunks.discard(id) })
		h.chunks.mu.Unlock()
		keep = true
		writeUploadJSON(w, http.StatusAccepted, map[string]any{"upload_id": id, "next_offset_bytes": end + 1})
		return uploadPayload{}, false
	}
	ext, mime := normalizedUploadMetadata(uploadFileExtension(name), s.mime, s.file)
	key := generateFileKey(ext)
	if s.file.Sync() != nil || s.file.Close() != nil {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return uploadPayload{}, false
	}
	if topic != "" {
		h.finishLinkUpload(w, r, s)
		return uploadPayload{}, false
	}
	written, _, err := persistStagedUpload(r.Context(), h.storage, "uploads/files/"+key, s.file.Name(), mime)
	if err != nil || written != size {
		writeUploadJSON(w, http.StatusInternalServerError, map[string]string{"error": "upload failed"})
		return uploadPayload{}, false
	}
	return uploadPayload{FileKey: key, URL: h.baseURL + "/files/" + key, Name: name, Size: size, SHA256: fmt.Sprintf("%x", s.digest.Sum(nil)), Type: "file", MimeType: mime}, true
}

// ServeContent handles HEAD and byte ranges without staging a second multi-GiB
// copy per download. ZOS Open normally hides Seek behind its buffered reader.
func (h *UploadHandler) serveLargeFile(w http.ResponseWriter, r *http.Request, name string, size int64) {
	if size > deliveryFileMax {
		http.Error(w, "file too large", http.StatusRequestEntityTooLarge)
		return
	}
	ctx, key := r.Context(), "uploads/files/"+name
	var file io.ReadSeekCloser
	if s, ok := h.storage.(*zosUploadStorage); ok {
		obj, err := s.client.GetObject(ctx, s.bucket, key, minio.GetObjectOptions{})
		if err == nil {
			info, statErr := obj.Stat()
			if statErr == nil && info.Size == size {
				file = obj
			} else {
				_ = obj.Close()
			}
		}
	}
	if file == nil && (!h.storage.Remote() || h.storage.LocalFallbackEnabled()) {
		store := h.storage
		if store.Remote() {
			store = NewLocalUploadStorage(h.baseDir)
		}
		body, err := store.Open(ctx, key)
		if err == nil {
			if seeker, ok := body.(io.ReadSeekCloser); ok {
				file = seeker
			} else {
				_ = body.Close()
			}
		}
	}
	if file == nil {
		http.Error(w, "upload storage unavailable", http.StatusServiceUnavailable)
		return
	}
	defer file.Close()
	if end, err := file.Seek(0, io.SeekEnd); err != nil || end != size {
		http.Error(w, "upload storage unavailable", http.StatusServiceUnavailable)
		return
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		http.Error(w, "upload storage unavailable", http.StatusServiceUnavailable)
		return
	}
	http.ServeContent(w, r, name, time.Time{}, file)
}
