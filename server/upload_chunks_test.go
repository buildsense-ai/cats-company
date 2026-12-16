package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func postDeliveryChunk(t *testing.T, h *UploadHandler, uid int64, id, name string, start, length, size int64, body io.Reader, want int) string {
	t.Helper()
	req := httptest.NewRequest("POST", "/api/upload?type=file&raw=1", body)
	req.Header.Set(rawUploadFileNameHeader, name)
	req.Header.Set(rawUploadFileSizeHeader, fmt.Sprint(size))
	req.Header.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, start+length-1, size))
	req.Header.Set("X-CatsCo-Upload-Id", id)
	rec := httptest.NewRecorder()
	h.HandleUpload(rec, req.WithContext(context.WithValue(req.Context(), uidKey, uid)))
	if rec.Code != want {
		t.Fatalf("at %d: %d, want %d: %s", start, rec.Code, want, rec.Body)
	}
	switch want {
	case 202:
		var part struct {
			ID   string `json:"upload_id"`
			Next int64  `json:"next_offset_bytes"`
		}
		if json.Unmarshal(rec.Body.Bytes(), &part) != nil || part.ID == "" || (id != "" && id != part.ID) || part.Next != start+length {
			t.Fatal(rec.Body.String())
		}
		return part.ID
	case 200:
		var file uploadPayload
		if json.Unmarshal(rec.Body.Bytes(), &file) != nil || file.Size != size || file.Type != "file" || file.Name != name || file.URL != "/uploads/files/"+file.FileKey {
			t.Fatal(rec.Body.String())
		}
		return file.URL
	}
	return ""
}

func TestDeliveryChunkIsolation(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("CATSCO_UPLOAD_STAGING_DIR", dir)
	h := NewUploadHandler(t.TempDir(), "/uploads")
	send := func(uid int64, id, name string, offset, size int64, want int) string {
		t.Helper()
		return postDeliveryChunk(t, h, uid, id, name, offset, 2, size, strings.NewReader("ab"), want)
	}
	send(0, "", "a.zip", 0, 4, 401)
	send(7, "", "a.jpg", 0, 4, 400)
	send(7, "", "a.zip", 0, 16<<30+1, 413)
	send(7, "", "a.zip", 2, 4, 409)
	id := send(7, "", "a.zip", 0, 4, 202)
	send(7, "", "a.zip", 0, 4, 429)
	send(8, id, "a.zip", 2, 4, 409)
	send(7, id, "b.zip", 2, 4, 409)
	send(7, id, "a.zip", 2, 5, 409)
	send(7, id, "a.zip", 1, 4, 409)
	path := send(7, id, "a.zip", 2, 4, 200)
	send(7, id, "a.zip", 2, 4, 409)
	rec := httptest.NewRecorder()
	h.HandleServeFile(rec, httptest.NewRequest("GET", path, nil))
	if rec.Code != 200 || rec.Body.String() != "abab" {
		t.Fatal(rec.Code, rec.Body.String())
	}
	for _, bad := range []string{"x", "xyz"} {
		id = send(7, "", "a.zip", 0, 16<<30, 202)
		send(8, "", "other.zip", 0, 4, 429)
		postDeliveryChunk(t, h, 7, id, "a.zip", 2, 2, 16<<30, io.NopCloser(strings.NewReader(bad)), 400)
	}
	postDeliveryChunk(t, h, 7, "", "a.zip", 0, uploadChunkMax+1, 16<<30, nil, 400)
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
		t.Fatalf("staging leak: %v %v", entries, err)
	}
}

func TestDeliveryJobLimits(t *testing.T) {
	record := func(size int64, path string) string {
		return fmt.Sprintf("%d %064x %s\n", size, 1, base64.StdEncoding.EncodeToString([]byte(path)))
	}
	if _, err := parseJobManifest("2\n" + record(16<<30, "/a") + record(16<<30, "/b")); err != nil {
		t.Fatal(err)
	}
	if _, err := parseJobManifest("1\n" + record(16<<30+1, "/a")); err == nil {
		t.Fatal("oversized file accepted")
	}
	h, _, _ := testJobRental(t)
	h.commandRunner = func(_ context.Context, _, _, _, _ string, opts rentalCommandOptions) (rentalCommandResult, error) {
		if opts.Timeout != jobManifestTimeout || opts.Timeout <= rentalExecMaxTimeout {
			t.Fatal("manifest still on probe timeout")
		}
		return rentalCommandResult{Stdout: "1\n" + record(3<<30, "/a")}, nil
	}
	d := ecsJobDoc{Key: remoteTestKey, State: "collecting", Artifacts: []jobArtifact{{Size: 16 << 30}, {Size: 13<<30 + 1}}}
	h.jobStream = func(context.Context, jobTarget, string, io.Writer) error {
		t.Fatal("over-quota transfer started")
		return nil
	}
	if err := h.advanceJob(context.Background(), &d, jobTarget{}, 1, time.Now(), time.Now()); err == nil || err.Error() != "output quota exceeded" {
		t.Fatal(err)
	}
}

// Explicit opt-in: uses up to 18 GiB of scratch space. No network or database.
func TestDeliverySixGiB(t *testing.T) {
	if os.Getenv("CATSCO_TEST_LARGE_DELIVERY") != "1" {
		t.Skip("requires 18 GiB scratch space")
	}
	const size int64 = 6 << 30
	t.Setenv("CATSCO_UPLOAD_STAGING_DIR", t.TempDir())
	h, _, _ := testJobRental(t)
	up := NewUploadHandler(t.TempDir(), "/uploads")
	stream := func(w io.Writer) error {
		block := make([]byte, 1<<20)
		for i := int64(0); i < size; i += int64(len(block)) {
			block[0] = byte(i >> 28)
			block[len(block)-1] = byte(i >> 20)
			if _, err := w.Write(block); err != nil {
				return err
			}
		}
		return nil
	}
	hash := sha256.New()
	if err := stream(hash); err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", hash.Sum(nil))
	h.commandRunner = func(_ context.Context, _, _, _, _ string, _ rentalCommandOptions) (rentalCommandResult, error) {
		return rentalCommandResult{Stdout: fmt.Sprintf("1\n%d %s L2Euemlw\n", size, digest)}, nil
	}
	h.jobStream = func(_ context.Context, _ jobTarget, _ string, w io.Writer) error { return stream(w) }
	code := 0
	d := ecsJobDoc{Key: remoteTestKey, State: "collecting", Exit: &code}
	ctx := context.Background()
	if err := h.advanceJob(ctx, &d, jobTarget{}, 1, time.Now(), time.Now()); err != nil || d.State != "completed" || len(d.Artifacts) != 1 {
		t.Fatal(err, d.State)
	}
	a := ecsRentalArgs{MaxBytes: rentalFileMaxGetBytes}
	a.ArtifactID = d.Artifacts[0].ID
	a.Offset = size - 1
	res, data, err := h.getJobArtifact(ctx, d, a)
	if err != nil || res.IsError || data.(map[string]any)["content_base64"] != "/w==" {
		t.Fatal("bad private range", err)
	}
	src, err := h.jobStorage.Open(ctx, jobObjectKey(d, a.ArtifactID))
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	id := ""
	for start := int64(0); start < size; start += uploadChunkMax {
		status := 202
		if start+uploadChunkMax == size {
			status = 200
		}
		id = postDeliveryChunk(t, up, 7, id, "a.zip", start, uploadChunkMax, size, io.LimitReader(src, uploadChunkMax), status)
	}
	body, err := up.storage.Open(ctx, strings.TrimPrefix(id, "/"))
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	hash.Reset()
	if n, err := io.Copy(hash, body); err != nil || n != size || fmt.Sprintf("%x", hash.Sum(nil)) != digest {
		t.Fatal(n, err)
	}
	req := httptest.NewRequest("GET", id, nil)
	req.Header.Set("Range", "bytes=-2")
	rec := httptest.NewRecorder()
	up.HandleServeFile(rec, req)
	if rec.Code != 206 || !bytes.Equal(rec.Body.Bytes(), []byte{0, 255}) {
		t.Fatal(rec.Code, rec.Body.Len())
	}
	t.Logf("%d bytes, SHA-256 %s, HTTP %d", size, digest, rec.Code)
}
