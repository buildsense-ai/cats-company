package server

import (
	"context"
	"crypto/md5"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestTaskInputPreflight(t *testing.T) {
	for _, scenario := range []string{"success", "public", "public-jobs", "public-chat", "public-transfer", "unbound", "cleanup", "put", "retained"} {
		t.Run(scenario, func(t *testing.T) {
			var mu sync.Mutex
			var key string
			var manifest, data []byte
			var aborted, deleted, completed bool
			objects := map[string]bool{}
			z, client := inputStorage(t, func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				q := r.URL.Query()
				path := strings.TrimPrefix(r.URL.Path, "/private/")
				w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
				w.Header().Set("ETag", `"test"`)
				switch {
				case q.Has("versions"):
					k := q.Get("prefix")
					if k == "" {
						t.Error("unscoped versions")
					}
					fmt.Fprint(w, "<ListVersionsResult><Version><Key>sibling</Key><VersionId>foreign</VersionId></Version>")
					if objects[k] || (scenario == "retained" && deleted && k == key) {
						fmt.Fprintf(w, "<Version><Key>%s</Key><VersionId>mine</VersionId></Version>", k)
					}
					fmt.Fprint(w, "</ListVersionsResult>")
				case q.Has("list-type"):
					if !strings.HasPrefix(q.Get("prefix"), taskInputPrefix+"preflight/") {
						t.Error("unexpected list scope")
					}
					fmt.Fprint(w, "<ListBucketResult/>")
				case q.Has("uploads") && r.Method == "POST":
					key = path
					fmt.Fprint(w, "<InitiateMultipartUploadResult><UploadId>test</UploadId></InitiateMultipartUploadResult>")
				case q.Has("uploads"):
					if q.Get("prefix") != key {
						t.Error("unscoped cleanup")
					}
					fmt.Fprint(w, "<ListMultipartUploadsResult><Upload><Key>sibling</Key><UploadId>other</UploadId></Upload>")
					if !completed && !aborted {
						fmt.Fprintf(w, "<Upload><Key>%s</Key><UploadId>test</UploadId></Upload>", key)
					}
					fmt.Fprint(w, "</ListMultipartUploadsResult>")
				case path != key && path != key+".json" && !jobFinalKey.MatchString(path) && !jobTransferKey.MatchString(path) && !chatFileKey.MatchString(path):
					t.Error("touched sibling")
					w.WriteHeader(400)
				case r.Method == "DELETE":
					if q.Get("uploadId") == "test" {
						aborted = true
					} else {
						if !objects[path] || q.Get("versionId") != "mine" {
							t.Error("wrong version")
						}
						delete(objects, path)
						if path == key {
							deleted = true
						} else if path == key+".json" {
							manifest = nil
						}
					}
					w.WriteHeader(204)
				case r.Method == "HEAD":
					if !objects[path] && scenario != "cleanup" {
						w.WriteHeader(404)
					} else {
						w.Header().Set("Content-Length", fmt.Sprint(len(data)))
					}
				case r.Method == "GET" && r.Header.Get("Authorization") == "" && !q.Has("X-Amz-Signature"):
					public := scenario == "public" || scenario == "public-jobs" && jobFinalKey.MatchString(path) || scenario == "public-chat" && chatFileKey.MatchString(path) || scenario == "public-transfer" && jobTransferKey.MatchString(path)
					if !public {
						w.WriteHeader(403)
					}
				case path == key+".json":
					if r.Method == "PUT" {
						objects[path] = true
						manifest, _ = io.ReadAll(r.Body)
					} else {
						w.Write(manifest)
					}
				case r.Method == "PUT" && path != key:
					objects[path] = true
				case r.Method == "PUT":
					if scenario == "put" || q.Get("X-Amz-Signature") == "" {
						w.WriteHeader(403)
						return
					}
					data, _ = io.ReadAll(r.Body)
				case r.Method == "POST":
					completed = true
					objects[path] = true
					fmt.Fprint(w, "<CompleteMultipartUploadResult><Bucket>private</Bucket><ETag>test</ETag></CompleteMultipartUploadResult>")
				case q.Has("uploadId"):
					fmt.Fprintf(w, `<ListPartsResult><Part><PartNumber>1</PartNumber><ETag>"%x"</ETag><Size>%d</Size></Part></ListPartsResult>`, md5.Sum(data), len(data))
				case r.Header.Get("Range") == "bytes=0-1":
					if scenario != "unbound" {
						w.WriteHeader(403)
					}
				default:
					start := 0
					if strings.HasPrefix(r.Header.Get("Range"), "bytes=1-") {
						start = 1
					}
					w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(data)-1, len(data)))
					w.WriteHeader(206)
					w.Write(data[start:])
				}
			})
			err := z.checkTaskInputStorage(context.Background(), client)
			mu.Lock()
			defer mu.Unlock()
			if (err == nil) != (scenario == "success") || deleted != completed || len(objects) != 0 || manifest != nil || aborted != (scenario == "put") {
				t.Fatalf("probe result=%v deleted=%v aborted=%v", err, deleted, aborted)
			}
		})
	}
}

func TestTaskInputStorageSelection(t *testing.T) {
	t.Setenv("CATSCO_UPLOAD_ZOS_ENDPOINT", "http://internal.example")
	t.Setenv("CATSCO_UPLOAD_ZOS_REGION", "legacy")
	t.Setenv("CATSCO_UPLOAD_ZOS_BUCKET", "public")
	t.Setenv("CATSCO_UPLOAD_ZOS_ACCESS_KEY_ID", "synthetic")
	t.Setenv("CATSCO_UPLOAD_ZOS_SECRET_ACCESS_KEY", "synthetic")
	t.Setenv("CATSCO_UPLOAD_ZOS_SECURITY_TOKEN", "")
	t.Setenv("CATSCO_UPLOAD_LOCAL_FALLBACK", "true")
	for _, backend := range []string{"local", "zos"} {
		t.Setenv("CATSCO_UPLOAD_STORAGE", backend)
		t.Setenv("CATSCO_TASK_ZOS_ENDPOINT", "https://private.example")
		t.Setenv("CATSCO_TASK_ZOS_REGION", "test")
		t.Setenv("CATSCO_TASK_ZOS_BUCKET", "private")
		ordinary, err := NewUploadStorageFromEnv(t.TempDir())
		if err != nil || ordinary.Remote() != (backend == "zos") {
			t.Fatal("ordinary upload configuration changed")
		}
		task, err := NewTaskStorageFromEnv()
		if err != nil || task.(*zosUploadStorage).bucket != "private" || !task.(*zosUploadStorage).directJobs() || task.LocalFallbackEnabled() {
			t.Fatal("private storage not selected")
		}
		t.Setenv("CATSCO_TASK_ZOS_ENDPOINT", "http://private.example")
		if _, err := NewTaskStorageFromEnv(); err == nil {
			t.Fatal("accepted HTTP")
		}
		t.Setenv("CATSCO_TASK_ZOS_ENDPOINT", "")
		if _, err := NewTaskStorageFromEnv(); err == nil {
			t.Fatal("accepted partial override")
		}
		t.Setenv("CATSCO_TASK_ZOS_REGION", "")
		t.Setenv("CATSCO_TASK_ZOS_BUCKET", "")
		if _, err := NewTaskStorageFromEnv(); err == nil {
			t.Fatal("accepted local or insecure implicit storage")
		}
	}
	t.Setenv("CATSCO_UPLOAD_ZOS_ENDPOINT", "https://storage.example")
	if _, err := NewTaskStorageFromEnv(); err != nil {
		t.Fatal("existing HTTPS configuration rejected")
	}
	t.Setenv("CATSCO_UPLOAD_ZOS_SECRET_ACCESS_KEY", "")
	if _, err := NewTaskStorageFromEnv(); err == nil || strings.Contains(err.Error(), "synthetic") {
		t.Fatal("incomplete credentials must fail without leaking values")
	}
}
