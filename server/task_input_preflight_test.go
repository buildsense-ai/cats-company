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
	for _, scenario := range []string{"success", "public", "unbound", "cleanup", "put"} {
		t.Run(scenario, func(t *testing.T) {
			var mu sync.Mutex
			var key string
			var manifest, data []byte
			var aborted, deleted, completed bool
			z, client := inputStorage(t, func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				q := r.URL.Query()
				path := strings.TrimPrefix(r.URL.Path, "/private/")
				w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
				w.Header().Set("ETag", `"test"`)
				switch {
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
					if !completed {
						fmt.Fprintf(w, "<Upload><Key>%s</Key><UploadId>test</UploadId></Upload>", key)
					}
					fmt.Fprint(w, "</ListMultipartUploadsResult>")
				case path != key && path != key+".json":
					t.Error("touched sibling")
					w.WriteHeader(400)
				case r.Method == "DELETE":
					if q.Get("uploadId") == "test" {
						aborted = true
					} else if path == key {
						deleted = true
					} else {
						manifest = nil
					}
					w.WriteHeader(204)
				case r.Method == "HEAD":
					if deleted && scenario != "cleanup" {
						w.WriteHeader(404)
					} else {
						w.Header().Set("Content-Length", fmt.Sprint(len(data)))
					}
				case r.Method == "GET" && r.Header.Get("Authorization") == "" && !q.Has("X-Amz-Signature"):
					if scenario != "public" {
						w.WriteHeader(403)
					}
				case path == key+".json":
					if r.Method == "PUT" {
						manifest, _ = io.ReadAll(r.Body)
					} else {
						w.Write(manifest)
					}
				case r.Method == "PUT":
					if scenario == "put" || q.Get("X-Amz-Signature") == "" {
						w.WriteHeader(403)
						return
					}
					data, _ = io.ReadAll(r.Body)
				case r.Method == "POST":
					completed = true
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
			if (err == nil) != (scenario == "success") || !deleted || manifest != nil || aborted != (scenario == "put") {
				t.Fatalf("probe result=%v deleted=%v aborted=%v", err, deleted, aborted)
			}
		})
	}
}
