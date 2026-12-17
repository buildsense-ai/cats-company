package server

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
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
)

func TestTaskInputBounds(t *testing.T) {
	for _, c := range []struct {
		size  int64
		count int
		last  int64
		valid bool
	}{
		{0, 0, 0, false}, {1, 1, 1, true}, {20 << 30, 160, taskInputPart, true}, {300<<30 + 7, 2401, 7, true}, {512 << 30, 4096, taskInputPart, true}, {512<<30 + 1, 4097, 1, false},
	} {
		m := taskInputManifest{Size: c.size, Digests: make([]string, c.count)}
		for i := range m.Digests {
			m.Digests[i] = strings.Repeat("a", 96)
		}
		body, _ := json.Marshal(m)
		if m.valid() != c.valid || m.length(c.count) != c.last || m.length(c.count+1) != 0 || len(body) > taskInputBodyLimit {
			t.Fatal(c)
		}
	}
}

func inputStorage(t *testing.T, f http.HandlerFunc) (*zosUploadStorage, *http.Client) {
	s := httptest.NewTLSServer(f)
	t.Cleanup(s.Close)
	c, err := minio.New(strings.TrimPrefix(s.URL, "https://"), &minio.Options{Creds: credentials.NewStaticV4("test", "synthetic", ""), Secure: true, Region: "us-east-1", BucketLookup: minio.BucketLookupPath, Transport: s.Client().Transport})
	if err != nil {
		t.Fatal(err)
	}
	return &zosUploadStorage{client: c, bucket: "private"}, s.Client()
}

func TestTaskInputSession(t *testing.T) {
	h, st, _ := testJobRental(t)
	h.UseChatLinks(&UploadHandler{metrics: &transferMetrics{}})
	data := []byte("synthetic private input")
	md := fmt.Sprintf("%x", md5.Sum(data))
	sha := fmt.Sprintf("%x", sha256.Sum256(data))
	var manifest, part, final []byte
	var mu sync.Mutex
	z, client := inputStorage(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		key := strings.TrimPrefix(r.URL.Path, "/private/")
		q := r.URL.Query()
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		w.Header().Set("ETag", `"`+md+`"`)
		switch {
		case q.Has("list-type"):
			if q.Get("prefix") != taskInputPrefix+"38/" {
				t.Error("unscoped listing")
			}
			fmt.Fprint(w, "<ListBucketResult/>")
		case !strings.HasPrefix(key, taskInputPrefix+"38/"):
			w.WriteHeader(404)
		case strings.HasSuffix(key, ".json"):
			if r.Method == "PUT" {
				manifest, _ = io.ReadAll(r.Body)
			} else {
				w.Write(manifest)
			}
		case q.Has("uploads"):
			fmt.Fprint(w, "<InitiateMultipartUploadResult><UploadId>synthetic</UploadId></InitiateMultipartUploadResult>")
		case r.Method == "HEAD":
			if final == nil {
				w.WriteHeader(404)
				return
			}
			w.Header().Set("Content-Length", fmt.Sprint(len(final)))
		case q.Get("uploadId") != "synthetic":
			t.Error("bad session")
			w.WriteHeader(400)
		case r.Method == "PUT":
			if q.Get("partNumber") != "1" || q.Get("X-Amz-Signature") == "" || q.Get("X-Amz-Expires") != "900" || q.Get("X-Amz-SignedHeaders") != "content-length;content-md5;host" {
				t.Error("invalid grant")
			}
			part, _ = io.ReadAll(r.Body)
			sum := md5.Sum(part)
			if r.Header.Get("Content-MD5") != base64.StdEncoding.EncodeToString(sum[:]) || r.ContentLength != int64(len(data)) {
				t.Error("incorrect PUT headers")
			}
		case r.Method == "GET":
			fmt.Fprint(w, "<ListPartsResult>")
			if part != nil {
				fmt.Fprintf(w, `<Part><PartNumber>1</PartNumber><ETag>"%x"</ETag><Size>%d</Size></Part>`, md5.Sum(part), len(part))
			}
			fmt.Fprint(w, "</ListPartsResult>")
		case r.Method == "POST":
			body, _ := io.ReadAll(r.Body)
			if !bytes.Contains(body, []byte(md)) {
				t.Error("unpinned completion")
			}
			final = part
			fmt.Fprint(w, "<CompleteMultipartUploadResult><Bucket>private</Bucket><ETag>done</ETag></CompleteMultipartUploadResult>")
		}
	})
	h.SetJobStorage(z)
	call := func(uid int64, body any, want int) map[string]any {
		t.Helper()
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest("POST", "/api/task-inputs", bytes.NewReader(raw))
		req = req.WithContext(contextWithClaims(req.Context(), &JWTClaims{UID: uid}))
		w := httptest.NewRecorder()
		h.HandleTaskInput(w, req)
		if w.Code != want {
			t.Fatalf("unexpected status %d want %d for %s", w.Code, want, raw)
		}
		var v map[string]any
		if json.Unmarshal(w.Body.Bytes(), &v) != nil {
			t.Fatal("bad JSON")
		}
		return v
	}
	call(0, taskInputRequest{}, 403)
	call(38, map[string]string{"url": "https://example.invalid"}, 400)
	id := call(38, taskInputRequest{Action: "create", Size: int64(len(data)), Digests: []string{md + sha}}, 200)["id"].(string)
	q := taskInputRequest{Action: "complete", ID: id}
	call(38, q, 409)
	q.Action = "put"
	q.Part = 1
	call(39, q, 404)
	u := call(38, q, 200)["url"].(string)
	req, _ := http.NewRequest("PUT", u, bytes.NewReader(data))
	sum := md5.Sum(data)
	req.Header.Set("Content-MD5", base64.StdEncoding.EncodeToString(sum[:]))
	res, err := client.Do(req)
	if err != nil {
		t.Fatal("put failed")
	}
	res.Body.Close()
	q.Action = "status"
	if v := call(38, q, 200); v["ready"] != false || len(v["uploaded"].([]any)) != 1 {
		t.Fatal("resume")
	}
	mu.Lock()
	part = []byte(strings.Repeat("x", len(data)))
	mu.Unlock()
	q.Action = "complete"
	call(38, q, 502)
	mu.Lock()
	part = data
	mu.Unlock()
	call(38, q, 200)
	call(38, q, 200)
	mu.Lock()
	equal := bytes.Equal(data, final)
	mu.Unlock()
	if !equal {
		t.Fatal("bad object")
	}
	runs := 0
	h.commandRunner = func(_ context.Context, host, password, fp, cmd string, opt rentalCommandOptions) (rentalCommandResult, error) {
		runs++
		var a []any
		if json.Unmarshal(opt.Stdin, &a) != nil || strings.Contains(cmd, "https:") || fp == "" || host == "" || password == "" {
			t.Fatal("bad SSH")
		}
		grant, err := url.Parse(a[6].(string))
		if err != nil || grant.Query().Get("X-Amz-SignedHeaders") != "host;range" || grant.Query().Get("X-Amz-Expires") != "180" || a[5] != sha {
			t.Fatal("bad range grant")
		}
		return rentalCommandResult{Stdout: sha}, nil
	}
	q.Action = "pull"
	q.Machine = new(int)
	q.Quote = st.rental.ID
	call(39, q, 404)
	st.rental.UID = 39
	call(38, q, 409)
	st.rental.UID = 38
	st.rental.ReleaseMask = 1
	call(38, q, 409)
	st.rental.ReleaseMask = 0
	*q.Machine = 1
	call(38, q, 409)
	*q.Machine = 0
	if v := call(38, q, 200); v["path"] != taskInputDir+"/"+id || v["url"] != nil || runs != 1 {
		t.Fatal("bad delivery")
	}
	mu.Lock()
	var m taskInputManifest
	json.Unmarshal(manifest, &m)
	m.Expires = time.Now().Add(-time.Second)
	manifest, _ = json.Marshal(m)
	mu.Unlock()
	checkTransferCounts(t, h.metrics, map[string][2]int64{
		"input_started": {1, 0}, "input_error": {2, 0}, "input_completed": {1, int64(len(data))},
	})
	for _, action := range []string{"pull", "status", "complete", "put"} {
		q.Action = action
		call(38, q, 410)
	}
}

func TestTaskInputVerificationReceipts(t *testing.T) {
	q := taskInputRequest{Part: 2, ID: strings.Repeat("a", 32)}
	m := taskInputManifest{Digests: []string{strings.Repeat("b", 96), strings.Repeat("c", 96)}}
	for _, raw := range []string{"verify 1", "repair 1", "repair 2"} {
		reply := map[string]any{}
		if taskPullReceipt(raw, q, m, reply) != nil || reply["path"] != nil || len(reply) != 1 {
			t.Fatalf("unexpected intermediate receipt %q: %v", raw, reply)
		}
	}
	for _, raw := range []string{"verify 2", "repair 0", "repair 3", "repair 1 extra", "verify -1", m.Digests[0][32:]} {
		if taskPullReceipt(raw, q, m, map[string]any{}) == nil {
			t.Fatalf("invalid final receipt accepted: %q", raw)
		}
	}
	q.Part = 1
	if taskPullReceipt("verify 1", q, m, map[string]any{}) == nil {
		t.Fatal("non-final range returned verification progress")
	}
}

func TestTaskInputCleanup(t *testing.T) {
	old := taskInputPrefix + "38/" + strings.Repeat("a", 32)
	fresh := taskInputPrefix + "38/" + strings.Repeat("b", 32)
	var mu sync.Mutex
	deleted := map[string]bool{}
	z, _ := inputStorage(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		q := r.URL.Query()
		if r.Method == "DELETE" {
			deleted[strings.TrimPrefix(r.URL.Path, "/private/")+q.Get("uploadId")] = true
			w.WriteHeader(204)
			return
		}
		if q.Get("prefix") != taskInputPrefix {
			t.Error("wrong prefix")
		}
		fmt.Fprint(w, "<Result>")
		for _, key := range []string{old, old + ".json", fresh, taskInputPrefix + "weird", "uploads/files/a", jobTransferPrefix + "other"} {
			date := time.Now().Add(-8 * 24 * time.Hour)
			if key == fresh {
				date = time.Now()
			}
			if q.Has("uploads") {
				fmt.Fprintf(w, "<Upload><Key>%s</Key><Initiated>%s</Initiated><UploadId>pending</UploadId></Upload>", key, date.Format(time.RFC3339))
			} else {
				fmt.Fprintf(w, "<Contents><Key>%s</Key><LastModified>%s</LastModified></Contents>", key, date.Format(time.RFC3339))
			}
		}
		fmt.Fprint(w, "</Result>")
	})
	ok := z.sweepTaskInputs(context.Background(), time.Now())
	mu.Lock()
	defer mu.Unlock()
	if !ok || len(deleted) != 3 || !deleted[old] || !deleted[old+".json"] || !deleted[old+"pending"] {
		t.Fatal(deleted)
	}
}
