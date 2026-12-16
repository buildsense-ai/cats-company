package server

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/openchat/openchat/server/store"
)

// CheckTaskInputs is an offline deployment mode, not an HTTP endpoint. Never
// return SDK/HTTP errors: they may contain credentials or presigned URLs.
func CheckTaskInputs() error {
	driver := strings.ToLower(strings.TrimSpace(os.Getenv("OC_DB_DRIVER")))
	if driver != "postgres" && driver != "postgresql" {
		return errors.New("PostgreSQL required")
	}
	// Validate the same rental configuration without connecting to a database,
	// starting the rental loop, issuing a JWT, or selecting a real account.
	h, err := NewECSRentalHandlerFromEnv(struct{ store.ECSRentalStore }{})
	if err != nil || h == nil || (!h.cfg.AllAccounts && len(h.cfg.Accounts) == 0) || h.allowed(0) {
		return errors.New("rental access configuration unavailable")
	}
	storage, err := NewUploadStorageFromEnv("./uploads")
	z, ok := storage.(*zosUploadStorage)
	if err != nil || !ok || !z.directJobs() {
		return errors.New("HTTPS ZOS required")
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	ctx, cancel := context.WithTimeout(context.Background(), 65*time.Second)
	defer cancel()
	return z.checkTaskInputStorage(ctx, client)
}

func (z *zosUploadStorage) checkTaskInputStorage(ctx context.Context, client *http.Client) (result error) {
	prefix := taskInputPrefix + "preflight/" + generateSessionID() + "/"
	id := generateSessionID()
	key := prefix + id
	core := minio.Core{Client: z.client}
	// The independent cleanup deadline also covers a lost create/complete
	// response. Never delete a sibling or abort an unrelated upload.
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		defer cancel()
		if !z.cleanTaskInputProbe(cleanup, key) {
			result = errors.Join(result, errors.New("probe cleanup unconfirmed"))
		}
	}()
	data := []byte("Cats task input synthetic probe\n")
	sum := md5.Sum(data)
	m := taskInputManifest{Size: int64(len(data)), Digests: []string{fmt.Sprintf("%x%x", sum, sha256.Sum256(data))}, Expires: time.Now().Add(3 * time.Minute)}
	if z.createTaskInput(ctx, prefix, id, m) != nil {
		return errors.New("multipart initiation or manifest write failed")
	}
	loaded, err := z.loadTaskInput(ctx, key)
	if err != nil || loaded.Size != m.Size || loaded.Digests[0] != m.Digests[0] {
		return errors.New("manifest read failed")
	}
	put, err := z.taskInputPUT(ctx, key, loaded, 1)
	if err != nil {
		return errors.New("UploadPart grant failed")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, put, bytes.NewReader(data))
	if err != nil {
		return errors.New("UploadPart request failed")
	}
	req.Header.Set("Content-MD5", base64.StdEncoding.EncodeToString(sum[:]))
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("UploadPart transport failed")
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("UploadPart HTTP %d", resp.StatusCode)
	}
	parts, err := z.taskInputParts(ctx, key, loaded)
	if err != nil || len(parts) != 1 {
		return errors.New("ListParts or ETag failed")
	}
	if _, err = core.CompleteMultipartUpload(ctx, z.bucket, key, loaded.Upload, parts, minio.PutObjectOptions{}); err != nil || !z.taskInputReady(ctx, key, m.Size) {
		return errors.New("completion or HEAD failed")
	}
	span := fmt.Sprintf("bytes=1-%d", m.Size-1)
	u, err := z.client.PresignHeader(ctx, http.MethodGet, z.bucket, key, time.Minute, nil, http.Header{"Range": {span}})
	if err != nil || u.Scheme != "https" || u.Query().Get("X-Amz-SignedHeaders") != "host;range" {
		return errors.New("Range grant failed")
	}
	for _, suffix := range []string{"", ".json"} {
		anon := *u
		anon.RawQuery = ""
		anon.Path += suffix
		anon.RawPath = ""
		if !probeDenied(ctx, client, anon.String(), "") {
			return errors.New("anonymous denial unconfirmed")
		}
	}
	if !probeDenied(ctx, client, u.String(), "bytes=0-1") {
		return errors.New("Range signature binding unconfirmed")
	}
	for _, span := range []string{span, fmt.Sprintf("bytes=0-%d", m.Size-1)} {
		grant, err := z.client.PresignHeader(ctx, http.MethodGet, z.bucket, key, time.Minute, nil, http.Header{"Range": {span}})
		if err != nil || grant.Scheme != "https" {
			return errors.New("Range grant failed")
		}
		req, err = http.NewRequestWithContext(ctx, http.MethodGet, grant.String(), nil)
		if err != nil {
			return errors.New("Range request failed")
		}
		req.Header.Set("Range", span)
		resp, err = client.Do(req)
		if err != nil {
			return errors.New("Range transport failed")
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, m.Size+1))
		resp.Body.Close()
		want := data
		if strings.HasPrefix(span, "bytes=1-") {
			want = data[1:]
		}
		if err != nil || resp.StatusCode != 206 || resp.Header.Get("Content-Range") != fmt.Sprintf("bytes %s/%d", span[6:], m.Size) || !bytes.Equal(body, want) {
			return fmt.Errorf("Range content failed (HTTP %d)", resp.StatusCode)
		}
	}
	return nil
}

func probeDenied(ctx context.Context, client *http.Client, target, span string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return false
	}
	if span != "" {
		req.Header.Set("Range", span)
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == 401 || resp.StatusCode == 403
}

func (z *zosUploadStorage) cleanTaskInputProbe(ctx context.Context, key string) bool {
	core := minio.Core{Client: z.client}
	page, err := core.ListMultipartUploads(ctx, z.bucket, key, "", "", "", 1000)
	ok := err == nil && !page.IsTruncated
	for _, upload := range page.Uploads {
		if upload.Key == key && upload.UploadID != "" && core.AbortMultipartUpload(ctx, z.bucket, key, upload.UploadID) != nil {
			ok = false
		}
	}
	for _, name := range []string{key, key + ".json"} {
		if z.client.RemoveObject(ctx, z.bucket, name, minio.RemoveObjectOptions{}) != nil {
			ok = false
		}
		_, err := z.client.StatObject(ctx, z.bucket, name, minio.StatObjectOptions{})
		if minio.ToErrorResponse(err).StatusCode != http.StatusNotFound {
			ok = false
		}
	}
	return ok
}
