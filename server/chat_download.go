package server

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/minio/minio-go/v7"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const chatAttachmentMax int64 = 2 << 30
const chatFilePrefix = "catsco-transfer/chat-v1/"
const chatLinkLifetime = 24 * time.Hour
const chatDownloadPath = "/api/chat-download/"

var chatFileKey = regexp.MustCompile(`^catsco-transfer/chat-v1/[a-f0-9]{32}$`)

type chatDownload struct {
	Topic, Key, Name string
	Size, Expires    int64
}

type chatLinks struct {
	direct  chatDirectSessions
	z       *zosUploadStorage
	allowed func(int64, string) bool
	seal    cipher.AEAD
	origin  string
}

func (h *UploadHandler) EnableChatLinks(ctx context.Context, hub *Hub, storage UploadStorage) {
	z, ok := storage.(*zosUploadStorage)
	origin, err := configuredPublicBaseURL()
	if !ok || !z.directJobs() || err != nil || hub == nil || hub.db == nil {
		return
	}
	links := newChatLinks(z, origin, func(uid int64, topic string) bool {
		if uid <= 0 || !validCanonicalTopicID(topic) {
			return false
		}
		user, err := hub.db.GetUser(uid)
		if err != nil || user == nil {
			return false
		}
		code, _ := hub.validateTopicReadAccess(uid, user.AccountType, topic)
		return code == 0
	})
	h.links = links
	go links.cleanup(ctx)
}
func (h *ECSRentalHandler) UseChatLinks(up *UploadHandler) {
	h.links, h.metrics = up.links, up.metrics
}

// Domain separation keeps encrypted download tickets distinct from auth tokens.
// No object path, grant, or storage credential is accepted from the browser.
func newChatLinks(z *zosUploadStorage, origin string, allowed func(int64, string) bool) *chatLinks {
	mac := hmac.New(sha256.New, jwtSecret)
	fmt.Fprintf(mac, "catsco:chat-download:v1:%s:%s", origin, z.bucket)
	block, _ := aes.NewCipher(mac.Sum(nil))
	seal, _ := cipher.NewGCMWithRandomNonce(block)
	return &chatLinks{z: z, origin: origin, allowed: allowed, seal: seal}
}
func (d chatDownload) valid() bool {
	return (chatFileKey.MatchString(d.Key) || jobFinalKey.MatchString(d.Key)) && validCanonicalTopicID(d.Topic) && d.Size > chatAttachmentMax && d.Size <= deliveryFileMax && len(d.Name) > 0 && len(d.Name) <= 255 && !strings.ContainsAny(d.Name, "\r\n\x00/\\")
}
func (l *chatLinks) issue(ctx context.Context, d chatDownload) (string, error) {
	if !d.valid() {
		return "", errors.New("invalid download metadata")
	}
	info, err := l.z.client.StatObject(ctx, l.z.bucket, d.Key, minio.StatObjectOptions{})
	if err != nil || info.Size != d.Size {
		return "", errors.New("object unavailable")
	}
	d.Expires = time.Now().Add(chatLinkLifetime).Unix()
	raw, err := json.Marshal(d)
	if err != nil {
		return "", err
	}
	return l.origin + chatDownloadPath + base64.RawURLEncoding.EncodeToString(l.seal.Seal(nil, nil, raw, nil)), nil
}
func (l *chatLinks) open(ticket string, uid int64, now time.Time) (chatDownload, bool) {
	var d chatDownload
	if len(ticket) > 2048 || uid <= 0 {
		return d, false
	}
	buf, err := base64.RawURLEncoding.Strict().DecodeString(ticket)
	if err != nil {
		return d, false
	}
	raw, err := l.seal.Open(nil, nil, buf, nil)
	if err != nil || json.Unmarshal(raw, &d) != nil || !d.valid() || now.Unix() >= d.Expires || !l.allowed(uid, d.Topic) {
		return chatDownload{}, false
	}
	return d, true
}

func (h *UploadHandler) HandleLinkUpload(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.WriteHeader(405)
		return
	}
	name, err := url.PathUnescape(r.Header.Get(rawUploadFileNameHeader))
	size, parseErr := strconv.ParseInt(r.Header.Get(rawUploadFileSizeHeader), 10, 64)
	if err != nil || parseErr != nil || len(name) == 0 || len(name) > 255 || name == "." || name == ".." || filepath.Base(name) != name || strings.ContainsAny(name, "\r\n\x00/\\") {
		writeUploadMetadataInvalid(w)
		return
	}
	// Opaque, attachment-only downloads never enter image decoding or previews.
	h.receiveChunk(w, r, name, size)
}
func (h *UploadHandler) finishLinkUpload(w http.ResponseWriter, r *http.Request, s *chunkSession) {
	key := chatFilePrefix + generateSessionID()
	z := h.links.z
	digest := fmt.Sprintf("%x", s.digest.Sum(nil))
	err := z.putObject(r.Context(), key, s.file.Name(), s.size, digest, "application/octet-stream")
	var link string
	if err == nil {
		link, err = h.links.issue(r.Context(), chatDownload{Key: key, Topic: s.topic, Name: s.name, Size: s.size})
	}
	if err != nil {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 10*time.Second)
		defer cancel()
		h.links.remove(ctx, key)
		writeUploadJSON(w, 503, map[string]string{"error": "private ZOS delivery failed"})
		return
	}
	writeUploadJSON(w, 200, uploadPayload{URL: link, Name: s.name, Type: "chat_link", Size: s.size})
}
func (l *chatLinks) remove(ctx context.Context, key string) {
	if chatFileKey.MatchString(key) && l.z.client.RemoveObject(ctx, l.z.bucket, key, minio.RemoveObjectOptions{}) != nil {
		log.Print("chat download cleanup failed")
	}
}
func (l *chatLinks) sweep(ctx context.Context, now time.Time) {
	for item := range l.z.client.ListObjects(ctx, l.z.bucket, minio.ListObjectsOptions{Prefix: chatFilePrefix, Recursive: true}) {
		if item.Err != nil {
			log.Print("chat download listing failed")
			return
		}
		// Allow for upload verification and already-issued GETs.
		if !item.LastModified.IsZero() && now.Sub(item.LastModified) > chatLinkLifetime+time.Hour {
			l.remove(ctx, item.Key)
		}
	}
}
func (l *chatLinks) cleanup(ctx context.Context) {
	tick := time.NewTicker(15 * time.Minute)
	defer tick.Stop()
	for ctx.Err() == nil {
		scan, cancel := context.WithTimeout(ctx, 2*time.Minute)
		l.sweep(scan, time.Now())
		l.sweepDirect(scan, time.Now())
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
func (h *UploadHandler) HandleDownloadGrant(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if h.links == nil {
		w.WriteHeader(503)
		return
	}
	d, ok := h.links.open(r.PathValue("ticket"), UIDFromContext(r.Context()), time.Now())
	if !ok {
		h.metrics.record("download_denied", 0)
		w.WriteHeader(403)
		return
	}
	params := url.Values{"response-content-disposition": {mime.FormatMediaType("attachment", map[string]string{"filename": d.Name})}, "response-content-type": {"application/octet-stream"}}
	z := h.links.z
	ttl := min(5*time.Minute, time.Until(time.Unix(d.Expires, 0)))
	if ttl < time.Second {
		h.metrics.record("download_denied", 0)
		w.WriteHeader(403)
		return
	}
	u, err := z.client.PresignedGetObject(r.Context(), z.bucket, d.Key, ttl, params)
	if err != nil || u.Scheme != "https" {
		w.WriteHeader(503)
		return
	}
	// Includes renewals and ordinary downloads. A grant is not a saved file.
	h.metrics.record("download_granted", 0)
	writeUploadJSON(w, 200, map[string]any{"download_url": u.String(), "name": d.Name, "size": d.Size})
}

// HandleDownloadFeedback accepts untrusted UX signals only, never billing data.
// Recheck access even after a successful grant; a download may take hours.
func (h *UploadHandler) HandleDownloadFeedback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if h.links == nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	d, ok := h.links.open(r.PathValue("ticket"), UIDFromContext(r.Context()), time.Now())
	if !ok {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	var feedback struct {
		Result  string `json:"result"`
		Resumed *bool  `json:"resumed"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256))
	dec.DisallowUnknownFields()
	if dec.Decode(&feedback) != nil || dec.Decode(new(any)) != io.EOF || feedback.Resumed == nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	switch feedback.Result {
	case "saved":
		h.metrics.record("download_saved", d.Size)
	case "failed":
		h.metrics.record("download_failed", 0)
	case "cancelled":
		h.metrics.record("download_cancelled", 0)
	default:
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if *feedback.Resumed {
		h.metrics.record("download_resumed", 0)
	}
	w.WriteHeader(http.StatusNoContent)
}

//go:embed chat_download.html
var chatDownloadHTML string

func (h *UploadHandler) HandleDownloadPage(w http.ResponseWriter, r *http.Request) {
	nonce := generateSessionID()
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	connect := "'self'"
	if h.links != nil && h.links.z != nil && h.links.z.directJobs() {
		connect += " https://" + h.links.z.client.EndpointURL().Host
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; connect-src "+connect+"; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'")
	_, _ = w.Write([]byte(strings.ReplaceAll(chatDownloadHTML, "__NONCE__", nonce)))
}
