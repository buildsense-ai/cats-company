package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
)

// Only Cats can write the manifest and initiate/complete the multipart upload.
// Neither key is within the public attachment namespace. No in-memory session
// or sticky routing is required, even across a restart during a long upload.
const (
	taskInputPrefix          = "catsco-task-input/v1/"
	taskInputPart      int64 = 128 << 20
	taskInputMax       int64 = 512 << 30
	taskInputTTL             = 7 * 24 * time.Hour
	taskInputBodyLimit       = 512 << 10
)

var (
	taskInputID     = regexp.MustCompile(`^[a-f0-9]{32}$`)
	taskInputDigest = regexp.MustCompile(`^[a-f0-9]{96}$`)
	errTaskInput    = errors.New("invalid task input")
)

type taskInputRequest struct {
	Action  string   `json:"action"`
	ID      string   `json:"id"`
	Size    int64    `json:"size"`
	Digests []string `json:"digests"`
	Part    int      `json:"part"`
	Quote   string   `json:"quote_id"`
	Machine *int     `json:"machine_index"`
}

type taskInputManifest struct {
	Upload  string
	Expires time.Time
	Size    int64
	// MD5 for Content-MD5 and ZOS part ETag, SHA-256 for the machine.
	Digests []string
}

func (m taskInputManifest) valid() bool {
	if m.Size < 1 || m.Size > taskInputMax || int64(len(m.Digests)) != (m.Size+taskInputPart-1)/taskInputPart {
		return false
	}
	for _, d := range m.Digests {
		if !taskInputDigest.MatchString(d) {
			return false
		}
	}
	return true
}

func (m taskInputManifest) length(n int) int64 {
	if n < 1 || n > len(m.Digests) {
		return 0
	}
	return min(taskInputPart, m.Size-int64(n-1)*taskInputPart)
}

func (h *ECSRentalHandler) HandleTaskInput(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, reason string) { writeJSON(w, code, map[string]string{"error": reason}) }
	if r.Method != http.MethodPost {
		fail(405, "POST required")
		return
	}
	uid := UIDFromContext(r.Context())
	if !h.allowed(uid) {
		fail(403, "rental access required")
		return
	}
	z, ok := h.jobStorage.(*zosUploadStorage)
	if !ok || !z.directJobs() {
		fail(503, "private HTTPS storage required")
		return
	}
	var q taskInputRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, taskInputBodyLimit))
	dec.DisallowUnknownFields()
	if dec.Decode(&q) != nil || dec.Decode(new(any)) != io.EOF {
		fail(400, "invalid request")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Minute)
	defer cancel()
	prefix := fmt.Sprintf("%s%d/", taskInputPrefix, uid)
	if q.Action == "create" {
		m := taskInputManifest{Size: q.Size, Digests: q.Digests, Expires: time.Now().UTC().Add(taskInputTTL)}
		if !m.valid() || q.ID != "" {
			fail(400, "invalid size or digests")
			return
		}
		id := generateSessionID()
		if err := z.createTaskInput(ctx, prefix, id, m); err != nil {
			h.metrics.record("input_error", 0)
			fail(503, "storage unavailable or session limit reached")
			return
		}
		h.metrics.record("input_started", 0)
		writeJSON(w, 200, map[string]any{"id": id, "expires": m.Expires})
		return
	}
	if !taskInputID.MatchString(q.ID) {
		fail(400, "invalid id")
		return
	}
	key := prefix + q.ID
	m, err := z.loadTaskInput(ctx, key)
	if err != nil {
		fail(404, "input unavailable")
		return
	}
	if !time.Now().Before(m.Expires) {
		fail(410, "input expired")
		return
	}
	reply := map[string]any{"size": m.Size, "parts": len(m.Digests), "expires": m.Expires}
	switch q.Action {
	case "status", "complete":
		if !z.taskInputReady(ctx, key, m.Size) {
			parts, err := z.taskInputParts(ctx, key, m)
			if err != nil {
				if q.Action == "complete" {
					h.metrics.record("input_error", 0)
				}
				fail(502, "cannot verify uploaded parts")
				return
			}
			if q.Action == "complete" {
				if len(parts) != len(m.Digests) || !time.Now().Before(m.Expires) {
					h.metrics.record("input_error", 0)
					fail(409, "incomplete or expired")
					return
				}
				core := minio.Core{Client: z.client}
				if _, err := core.CompleteMultipartUpload(ctx, z.bucket, key, m.Upload, parts, minio.PutObjectOptions{}); err != nil || !z.taskInputReady(ctx, key, m.Size) {
					h.metrics.record("input_error", 0)
					fail(502, "completion unconfirmed")
					return
				}
				// Only the call that finalized the object, not status or an idempotent replay.
				h.metrics.record("input_completed", m.Size)
			} else {
				uploaded := make([]int, 0, len(parts))
				for _, p := range parts {
					uploaded = append(uploaded, p.PartNumber)
				}
				reply["uploaded"] = uploaded
			}
		}
		_, pending := reply["uploaded"]
		reply["ready"] = !pending
		reply["digests"] = m.Digests
	case "put":
		if m.length(q.Part) == 0 {
			fail(400, "invalid part")
			return
		}
		signed, err := z.taskInputPUT(ctx, key, m, q.Part)
		if err != nil {
			fail(502, "grant unavailable")
			return
		}
		reply["url"] = signed
	case "pull":
		if m.length(q.Part) == 0 || q.Machine == nil || !ecsRentalID.MatchString(q.Quote) {
			fail(400, "invalid target or part")
			return
		}
		if !z.taskInputReady(ctx, key, m.Size) {
			fail(409, "input not ready")
			return
		}
		if err := h.pullTaskInput(ctx, z, uid, key, q, m, reply); err != nil {
			fail(409, "target unavailable or transfer failed")
			return
		}
	default:
		fail(400, "invalid action")
		return
	}
	writeJSON(w, 200, reply)
}

func (z *zosUploadStorage) createTaskInput(ctx context.Context, prefix, id string, m taskInputManifest) error {
	// A soft per-owner bound; object-store quotas remain authoritative across replicas.
	scan, cancel := context.WithCancel(ctx)
	defer cancel()
	count := 0
	for obj := range z.client.ListObjects(scan, z.bucket, minio.ListObjectsOptions{Prefix: prefix, Recursive: true}) {
		if obj.Err != nil {
			return obj.Err
		}
		if strings.HasSuffix(obj.Key, ".json") {
			count++
			if count >= 4 {
				return errTaskInput
			}
		}
	}
	core := minio.Core{Client: z.client}
	key := prefix + id
	upload, err := core.NewMultipartUpload(ctx, z.bucket, key, minio.PutObjectOptions{ContentType: "application/octet-stream"})
	if err != nil || upload == "" {
		return errTaskInput
	}
	m.Upload = upload
	body, err := json.Marshal(m)
	if err == nil && len(body) <= taskInputBodyLimit {
		_, err = z.client.PutObject(ctx, z.bucket, key+".json", bytes.NewReader(body), int64(len(body)), minio.PutObjectOptions{ContentType: "application/json", DisableMultipart: true, SendContentMd5: true})
		if err == nil {
			return nil
		}
	}
	cleanup, stop := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer stop()
	_ = core.AbortMultipartUpload(cleanup, z.bucket, key, upload)
	return errTaskInput
}

func (z *zosUploadStorage) loadTaskInput(ctx context.Context, key string) (taskInputManifest, error) {
	var m taskInputManifest
	core := minio.Core{Client: z.client}
	body, _, _, err := core.GetObject(ctx, z.bucket, key+".json", minio.GetObjectOptions{})
	if err != nil {
		return m, err
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, taskInputBodyLimit+1))
	if err != nil || len(data) > taskInputBodyLimit || json.Unmarshal(data, &m) != nil || !m.valid() || m.Upload == "" {
		return m, errTaskInput
	}
	return m, nil
}

func (z *zosUploadStorage) taskInputReady(ctx context.Context, key string, size int64) bool {
	obj, err := z.client.StatObject(ctx, z.bucket, key, minio.StatObjectOptions{})
	return err == nil && obj.Size == size
}

func (z *zosUploadStorage) taskInputPUT(ctx context.Context, key string, m taskInputManifest, n int) (string, error) {
	digest, _ := hex.DecodeString(m.Digests[n-1][:32])
	headers := http.Header{"Content-Length": {strconv.FormatInt(m.length(n), 10)}, "Content-Md5": {base64.StdEncoding.EncodeToString(digest)}}
	query := url.Values{"uploadId": {m.Upload}, "partNumber": {strconv.Itoa(n)}}
	ttl := min(15*time.Minute, time.Until(m.Expires))
	if ttl < time.Second {
		return "", errTaskInput
	}
	u, err := z.client.PresignHeader(ctx, http.MethodPut, z.bucket, key, ttl, query, headers)
	if err != nil || u.Scheme != "https" || u.Query().Get("X-Amz-SignedHeaders") != "content-length;content-md5;host" {
		return "", errTaskInput
	}
	return u.String(), nil
}

// Use the provider's authoritative list, not a client checkpoint. Complete with
// those exact ETags so a concurrent PUT cannot silently change the assembly.
func (z *zosUploadStorage) taskInputParts(ctx context.Context, key string, m taskInputManifest) ([]minio.CompletePart, error) {
	core := minio.Core{Client: z.client}
	var parts []minio.CompletePart
	marker := 0
	for {
		page, err := core.ListObjectParts(ctx, z.bucket, key, m.Upload, marker, 1000)
		if err != nil {
			return nil, err
		}
		for _, p := range page.ObjectParts {
			n := p.PartNumber
			if n <= marker || n > len(m.Digests) || p.Size != m.length(n) || strings.Trim(p.ETag, `"`) != m.Digests[n-1][:32] {
				return nil, errTaskInput
			}
			parts = append(parts, minio.CompletePart{PartNumber: n, ETag: p.ETag})
			marker = n
		}
		if !page.IsTruncated {
			return parts, nil
		}
		if len(page.ObjectParts) == 0 || page.NextPartNumberMarker != marker {
			return nil, errTaskInput
		}
	}
}
