package server

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestECSJobTransferZOS(t *testing.T) {
	ctx := context.Background()
	h, s, a := testJobRental(t)
	if res, _, err := h.call(ctx, 38, 57, a); err != nil || res.IsError {
		t.Fatal("submit")
	}
	content := "synthetic private output"
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(content)))
	etag := fmt.Sprintf("%x", md5.Sum([]byte(content)))
	id := strings.Repeat("a", 64)
	d := ecsJobDoc{Key: remoteTestKey, State: "completed", Artifacts: []jobArtifact{{ID: id, Size: int64(len(content)), Path: "/output/a.zip", SHA: digest}}}
	s.job.Document, _ = json.Marshal(d)
	final := jobObjectKey(d, id)
	old := jobTransferPrefix + strings.Repeat("3", 32) + "/001"
	fresh := jobTransferPrefix + strings.Repeat("2", 32) + "/000"
	now := time.Now().UTC()
	var mu sync.Mutex
	var temp string
	var copied, aborted int
	var objects = map[string]string{old: "stale", fresh: "active"}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		key := strings.TrimPrefix(r.URL.Path, "/private/")
		if r.URL.Query().Get("list-type") == "2" {
			if r.URL.Query().Get("prefix") != jobTransferPrefix {
				t.Error("broad cleanup")
			}
			fmt.Fprint(w, "<ListBucketResult>")
			for _, k := range []string{old, fresh, final, "uploads/files/attachment.zip", jobTransferPrefix + "unexpected"} {
				ts := now.Add(-2 * time.Hour)
				if k == fresh {
					ts = now
				}
				fmt.Fprintf(w, "<Contents><Key>%s</Key><LastModified>%s</LastModified></Contents>", k, ts.Format(time.RFC3339))
			}
			fmt.Fprint(w, "</ListBucketResult>")
			return
		}
		switch r.Method {
		case "POST":
			if key != final {
				t.Error("foreign multipart destination")
			}
			if r.URL.Query().Has("uploads") {
				fmt.Fprint(w, `<InitiateMultipartUploadResult><UploadId>job-copy</UploadId></InitiateMultipartUploadResult>`)
			} else {
				fmt.Fprintf(w, `<CompleteMultipartUploadResult><Bucket>private</Bucket><Key>job</Key><ETag>"%s"</ETag></CompleteMultipartUploadResult>`, etag)
			}
		case "PUT":
			if key == final {
				if r.Header.Get("X-Amz-Copy-Source-If-Match") != etag || temp == "" || !strings.HasSuffix(r.Header.Get("X-Amz-Copy-Source"), temp) || r.Header.Get("Authorization") == "" {
					t.Error("bad ZOS copy")
				}
				if r.URL.Query().Has("uploadId") {
					copied++
					if copied == 3 {
						http.Error(w, "precondition failed", 412)
						return
					}
					fmt.Fprintf(w, `<CopyPartResult><ETag>"%s"</ETag><LastModified>2025-09-12T11:10:10Z</LastModified></CopyPartResult>`, etag)
					return
				}
				objects[final] = objects[temp]
				fmt.Fprintf(w, `<CopyObjectResult><ETag>"%s"</ETag><LastModified>2025-09-12T11:10:10Z</LastModified></CopyObjectResult>`, etag)
				return
			}
			if !jobTransferKey.MatchString(key) || r.URL.Query().Get("X-Amz-Signature") == "" || r.URL.Query().Get("X-Amz-SignedHeaders") != "content-length;host" || r.ContentLength != int64(len(content)) {
				t.Error("unscoped PUT")
			}
			temp = key
			data, _ := io.ReadAll(r.Body)
			objects[key] = string(data)
			w.Header().Set("ETag", `"`+etag+`"`)
		case "HEAD":
			w.Header().Set("Last-Modified", now.Format(http.TimeFormat))
			w.Header().Set("ETag", `"`+etag+`"`)
			w.Header().Set("Content-Length", fmt.Sprint(len(objects[key])))
		case "GET":
			if key != final || r.URL.Query().Get("X-Amz-Signature") == "" || r.URL.Query().Get("X-Amz-Expires") != "300" {
				t.Error("bad download grant")
			}
			fmt.Fprint(w, objects[key])
		case "DELETE":
			if key == final && r.URL.Query().Get("uploadId") == "job-copy" {
				aborted++
				w.WriteHeader(204)
				return
			}
			if key != temp && key != old {
				t.Errorf("unsafe deletion: %s", key)
			}
			delete(objects, key)
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected %s", r.Method)
			http.Error(w, "bad", 400)
		}
	}))
	defer server.Close()
	client, err := minio.New(strings.TrimPrefix(server.URL, "https://"), &minio.Options{Secure: true, Transport: server.Client().Transport, Region: "local", BucketLookup: minio.BucketLookupPath, Creds: credentials.NewStaticV4("synthetic-id", "synthetic-secret", "")})
	if err != nil {
		t.Fatal(err)
	}
	z := &zosUploadStorage{client: client, bucket: "private"}
	h.SetJobStorage(z)
	h.commandRunner = func(_ context.Context, _, _, _, cmd string, opts rentalCommandOptions) (rentalCommandResult, error) {
		if strings.Contains(cmd, "Signature") || bytes.Contains(opts.Stdin, []byte("synthetic-secret")) {
			t.Fatal("exposed grant or secret")
		}
		var args []json.RawMessage
		var urls []string
		if json.Unmarshal(opts.Stdin, &args) != nil || len(args) != 4 || json.Unmarshal(args[3], &urls) != nil || len(urls) != 1 {
			t.Fatal("invalid grant")
		}
		req, _ := http.NewRequest("PUT", urls[0], strings.NewReader(content))
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return rentalCommandResult{Stdout: fmt.Sprintf(`{"SHA":"%s","ETags":["%s"]}`, digest, etag)}, nil
	}
	f := jobRemoteFile{Path: "/output/a.zip", Size: int64(len(content)), SHA256: digest}
	if err := h.saveJobFile(ctx, jobTarget{}, f, final); err != nil {
		t.Fatal(err)
	}
	if err := h.saveJobFile(ctx, jobTarget{}, f, "uploads/files/another.zip"); err == nil {
		t.Fatal("accepted foreign key")
	}
	a.Action = "get_artifact"
	a.DirectDownload = true
	a.ArtifactID = id
	if res, v, _ := h.call(ctx, 39, 57, a); !res.IsError || v != nil {
		t.Fatal("cross-user access")
	}
	a.ArtifactID = strings.Repeat("0", 64)
	if res, v, _ := h.call(ctx, 38, 57, a); !res.IsError || v != nil {
		t.Fatal("unknown file")
	}
	a.ArtifactID = id
	res, v, err := h.call(ctx, 38, 57, a)
	if err != nil || res.IsError {
		t.Fatal("authorized request failed")
	}
	data := v.(map[string]any)
	u, err := url.Parse(data["download_url"].(string))
	if err != nil || data["sha256"] != digest || data["content_base64"] != nil || u.Scheme != "https" {
		t.Fatal("invalid response")
	}
	resp, err := server.Client().Get(u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	if string(out) != content {
		t.Fatal("corrupt download")
	}
	mu.Lock()
	part := minio.CopySrcOptions{Bucket: z.bucket, Object: temp, MatchETag: etag}
	mu.Unlock()
	f.Size = jobTransferPart + 1
	if err := z.copyJobParts(ctx, final, f, []minio.CopySrcOptions{part, part}); err != nil {
		t.Fatal(err)
	}
	if err := z.copyJobParts(ctx, final, f, []minio.CopySrcOptions{part, part}); err == nil {
		t.Fatal("copy failure ignored")
	}
	z.sweepTransfers(ctx, now)
	mu.Lock()
	defer mu.Unlock()
	if aborted != 1 || copied != 3 || temp == "" || objects[temp] != "" || objects[old] != "" || objects[fresh] != "active" || objects[final] != content {
		t.Fatal("cleanup violated object lifetime")
	}
}

// Execute the real host-side program with an in-process HTTPSConnection double.
// The Go test above separately exercises the signed requests against TLS.
func TestECSJobTransferPython(t *testing.T) {
	shell := newRemoteTestShell(t)
	body := `import http.client, hashlib, io, json, sys, os
class Connection:
    def __init__(self,host,timeout):
        assert host=='private.invalid'
        self.data=bytearray()
    def putrequest(self,method,path):
        assert method=='PUT' and path.startswith('/temp')
    def putheader(self,name,value):
        assert name=='Content-Length'
        self.length=int(value)
    def endheaders(self): pass
    def send(self,data):
        assert len(data)<=1<<20
        self.data.extend(data)
    def getresponse(self):
        assert len(self.data)==self.length
        self.status=200
        return self
    def getheader(self,name,default): return hashlib.md5(self.data).hexdigest()
    def close(self): pass
http.client.HTTPSConnection=Connection
with open('input.zip','wb') as f:
    f.write(b'x'*(1<<20)+b'y')
sys.stdin=io.StringIO(json.dumps([os.getcwd()+'/input.zip',(1<<20)+1,1<<20,['https://private.invalid/temp1','https://private.invalid/temp2']]))
`
	out := shell.must("python3 -ISB -X utf8 - <<'JOB'\n" + body + jobTransferScript + "\nJOB")
	expected := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Repeat("x", 1<<20)+"y")))
	if !strings.Contains(out, expected) {
		t.Fatalf("bad transfer: %.160s", out)
	}
}
