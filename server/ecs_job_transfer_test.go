package server

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

func TestECSJobTransferScope(t *testing.T) {
	d := ecsJobDoc{Key: strings.Repeat("a", 32)}
	id, digest := strings.Repeat("b", 64), strings.Repeat("c", 64)
	key := jobObjectKey(d, id)
	prefix := jobTransferDir(key, digest)
	if !jobTransferKey.MatchString(prefix+"000") || prefix != jobTransferDir(key, digest) ||
		prefix == jobTransferDir(key, strings.Repeat("d", 64)) || prefix == jobTransferDir(jobObjectKey(d, digest), digest) {
		t.Fatal("transfer prefix must be stable and artifact-specific")
	}
	d.Key = strings.Repeat("e", 32)
	if prefix == jobTransferDir(jobObjectKey(d, id), digest) {
		t.Fatal("shared transfer prefix across jobs")
	}
}

func TestECSJobTransferGrantRefresh(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		client, err := minio.New("private.invalid", &minio.Options{
			Secure: true, Region: "local", BucketLookup: minio.BucketLookupPath,
			Creds: credentials.NewStaticV4("synthetic-id", "synthetic-secret", ""),
			Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method != http.MethodHead {
					t.Error("unexpected publication without receipt")
				}
				return &http.Response{StatusCode: 404, Header: make(http.Header), Body: http.NoBody, Request: r}, nil
			}),
		})
		if err != nil {
			t.Fatal(err)
		}
		z := &zosUploadStorage{client: client, bucket: "private"}
		f := jobRemoteFile{Path: "/output/a.zip", Size: jobTransferPart + 1, SHA256: strings.Repeat("a", 64)}
		key := jobObjectKey(ecsJobDoc{Key: remoteTestKey}, strings.Repeat("b", 64))
		prefix := jobTransferDir(key, f.SHA256)
		deadline := time.Now().Add(317500 * time.Millisecond)
		ctx, cancel := context.WithDeadline(t.Context(), deadline)
		defer cancel()
		called := false
		run := func(_ context.Context, _ jobTarget, _ string, exchange func(io.Reader, io.Writer) error) error {
			called = true
			stdout, requests := io.Pipe()
			responses, stdin := io.Pipe()
			defer requests.Close()
			defer responses.Close()
			done := make(chan error, 1)
			go func() {
				done <- exchange(stdout, stdin)
				stdout.Close()
				stdin.Close()
			}()
			dec := json.NewDecoder(responses)
			var manifest json.RawMessage
			if dec.Decode(&manifest) != nil || bytes.Contains(manifest, []byte("Signature")) {
				t.Fatal("unexpected eager grant")
			}
			request := func(i int, seconds string) {
				t.Helper()
				var grant string
				fmt.Fprintln(requests, "PUT", i)
				if dec.Decode(&grant) != nil {
					t.Fatal("missing grant")
				}
				u, err := url.Parse(grant)
				if err != nil || u.Scheme != "https" || u.Path != fmt.Sprintf("/private/%s%03d", prefix, i) {
					t.Fatal("wrong grant scope")
				}
				q := u.Query()
				signed, err := time.Parse("20060102T150405Z", q.Get("X-Amz-Date"))
				if err != nil || !signed.Equal(time.Now()) || q.Get("X-Amz-Expires") != seconds ||
					q.Get("X-Amz-Signature") == "" || q.Get("X-Amz-SignedHeaders") != "content-length;host" {
					t.Fatalf("expected fresh grant for part %d with TTL %ss, got %ss", i, seconds, q.Get("X-Amz-Expires"))
				}
			}
			request(0, "300")
			time.Sleep(301 * time.Second) // earlier grant expired during the first PUT
			request(1, "16")
			time.Sleep(time.Second)
			request(1, "15") // retry only the tail, with a fresh signature
			time.Sleep(15 * time.Second)
			fmt.Fprintln(requests, "PUT 1")
			requests.Close()
			var extra string
			if dec.Decode(&extra) != io.EOF {
				t.Fatal("rounded the last half-second up to a new grant")
			}
			return <-done
		}
		if z.transferJobObject(ctx, jobTarget{}, f, key, run) != errJobTransfer || !called {
			t.Fatal("unexpected transfer result")
		}
		time.Sleep(time.Second)
		// A nil signer ensures we fail before even invoking the SDK.
		if grant, err := (&zosUploadStorage{}).jobPartGrant(ctx, false, prefix+"000", 1); err == nil || grant != "" {
			t.Fatal("issued grant after deadline")
		}
	})
}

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
			if _, ok := objects[key]; !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			if key == final {
				w.Header().Set("X-Amz-Meta-Sha256", digest)
			}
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
	var attempt int
	run := func(_ context.Context, _ jobTarget, cmd string, exchange func(io.Reader, io.Writer) error) error {
		attempt++
		output := fmt.Sprintf(`{"SHA":"%s","ETags":["%s"]}`, digest, etag)
		switch attempt {
		case 1:
			output = "PUT 0\n" // receipt lost after the PUT
		case 2:
			output = fmt.Sprintf(`{"SHA":"%s","ETags":["%s"]}`, digest, strings.Repeat("0", 32))
		}
		var stdin bytes.Buffer
		err := exchange(strings.NewReader(output), &stdin)
		if strings.Contains(cmd, "Signature") || bytes.Contains(stdin.Bytes(), []byte("synthetic-secret")) {
			t.Fatal("exposed grant or secret")
		}
		var args []json.RawMessage
		var candidates []string
		var expected string
		dec := json.NewDecoder(&stdin)
		if dec.Decode(&args) != nil || len(args) != 5 || json.Unmarshal(args[3], &candidates) != nil ||
			len(candidates) != 1 || json.Unmarshal(args[4], &expected) != nil || expected != digest {
			t.Fatal("invalid grant")
		}
		var grant string
		if attempt == 1 {
			if candidates[0] != "" {
				t.Fatal("missing part marked complete")
			}
			if dec.Decode(&grant) != nil || err == nil {
				t.Fatal("missing grant or accepted missing receipt")
			}
			req, _ := http.NewRequest("PUT", grant, strings.NewReader(content))
			res, putErr := server.Client().Do(req)
			if putErr != nil {
				t.Fatal("temporary PUT failed")
			}
			res.Body.Close()
		} else if candidates[0] != etag || dec.Decode(&grant) != io.EOF {
			t.Fatal("retry did not recover the committed part without another grant")
		}
		return err
	}
	f := jobRemoteFile{Path: "/output/a.zip", Size: int64(len(content)), SHA256: digest}
	for _, failure := range []string{"lost receipt", "incorrect receipt ETag"} {
		if err := z.transferJobObject(ctx, jobTarget{}, f, final, run); err != errJobTransfer {
			t.Fatalf("accepted %s", failure)
		}
		mu.Lock()
		retained := objects[temp] == content && objects[final] == ""
		mu.Unlock()
		if !retained {
			t.Fatalf("lost temporary part or published final after %s", failure)
		}
	}
	if err := z.transferJobObject(ctx, jobTarget{}, f, final, run); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	_, retained := objects[temp]
	mu.Unlock()
	if retained {
		t.Fatal("successful retry did not immediately remove the part")
	}
	if err := z.transferJobObject(ctx, jobTarget{}, f, final, run); err != nil || attempt != 3 {
		t.Fatal("lost checkpoint caused a second upload of the committed file")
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
	body := `import http.client, hashlib, io, json, sys, os, time
time.sleep=lambda delay: None
puts=[]
class Connection:
    def __init__(self,host,timeout):
        assert host=='private.invalid'
        self.data=bytearray()
    def putrequest(self,method,path):
        assert method=='PUT' and path.startswith('/temp')
        puts.append(path)
    def putheader(self,name,value):
        assert name=='Content-Length'
        self.length=int(value)
    def endheaders(self): pass
    def send(self,data):
        assert len(data)<=1<<20
        self.data.extend(data)
    def getresponse(self):
        assert len(self.data)==self.length
        if len(puts)==1: raise ConnectionResetError()
        self.status=403 if len(puts)==4 else 200
        return self
    def getheader(self,name,default):
        if len(puts)==3: return '0'*32
        return hashlib.md5(self.data).hexdigest()
    def close(self): pass
http.client.HTTPSConnection=Connection
width=2<<20
blocks=[b'a'*width, b'b'*width, b'c']
payload=b''.join(blocks)
with open('input.zip','wb') as f:
    f.write(payload)
urls=['https://private.invalid/temp%d?attempt=%d' % (i, n) for n,i in enumerate([1,1,2,2,2])]
correct=[hashlib.md5(block).hexdigest() for block in blocks]
# A verified part, a same-size stale part, and a missing tail.
args=[os.getcwd()+'/input.zip',len(payload),width,[correct[0],'0'*32,''],hashlib.sha256(payload).hexdigest()]
`
	program := func(setup, checks string) string {
		return "python3 -ISB -X utf8 - <<'JOB'\n" + body + setup + "\nsys.stdin=io.StringIO('\\n'.join(map(json.dumps,[args]+urls)))\n" + jobTransferScript + checks + "\nJOB"
	}
	out := shell.must(program("", `
assert puts==['/temp1?attempt=0','/temp1?attempt=1','/temp2?attempt=2','/temp2?attempt=3','/temp2?attempt=4']
assert etags==correct
`))
	if !strings.HasPrefix(out, "PUT 1\nPUT 1\nPUT 2\nPUT 2\nPUT 2\n") || !strings.Contains(out, `"SHA"`) {
		t.Fatal("missing transfer receipt")
	}
	shell.reject(program("args[3]=correct; args[4]='0'*64", ""))
	for _, tc := range []struct{ setup, requests string }{
		{"urls[0]='http://private.invalid/temp1'", "PUT 1\n"},
		{"Connection.getheader=lambda *args: '0'*32", "PUT 1\nPUT 1\nPUT 1\n"},
	} {
		if out, err := shell.run(program(tc.setup, "")); err == nil || out != tc.requests {
			t.Fatal("expected only grant requests and no success receipt on failure")
		}
	}
}
