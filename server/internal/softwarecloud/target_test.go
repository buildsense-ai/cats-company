package softwarecloud

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

const (
	testBucket = "test-private-software"
	testKey    = "software/hub/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/package.bin"
)

func publisherEnv(t *testing.T) {
	t.Helper()
	t.Setenv("CATSCO_SOFTWARE_ZOS_ACCESS_KEY_ID", "fake-zos-id")
	t.Setenv("CATSCO_SOFTWARE_ZOS_SECRET_ACCESS_KEY", "fake-zos-secret")
	t.Setenv("CATSCO_SOFTWARE_OSS_ACCESS_KEY_ID", "fake-oss-id")
	t.Setenv("CATSCO_SOFTWARE_OSS_ACCESS_KEY_SECRET", "fake-oss-secret")
}

func TestOpen(t *testing.T) {
	publisherEnv(t)
	for _, region := range []string{"", "cn-beijing", "cn-hangzhou ", "cn-huanan-02.example", "https://example.org"} {
		if _, err := Open(region, testBucket); err == nil {
			t.Errorf("accepted region %q", region)
		}
	}
	for _, bucket := range []string{"", "ab", "-abc", "abc-", "ABC", "aaa.bbb", "abc/path", "abc@host", "abc:80", "abc\n", strings.Repeat("a", 64)} {
		if _, err := Open("cn-shanghai", bucket); err == nil {
			t.Errorf("accepted bucket %q", bucket)
		}
	}
	for _, name := range []string{"CATSCO_UPLOAD_ZOS_ACCESS_KEY_ID", "CATSCO_UPLOAD_ZOS_SECRET_ACCESS_KEY", "ALIYUN_ACCESS_KEY_ID", "ALIYUN_ACCESS_KEY_SECRET"} {
		t.Setenv(name, "not-a-publisher")
	}
	for name, region := range map[string]string{
		"CATSCO_SOFTWARE_ZOS_ACCESS_KEY_ID":     "cn-huanan-02",
		"CATSCO_SOFTWARE_ZOS_SECRET_ACCESS_KEY": "cn-huanan-02",
		"CATSCO_SOFTWARE_OSS_ACCESS_KEY_ID":     "cn-hangzhou",
		"CATSCO_SOFTWARE_OSS_ACCESS_KEY_SECRET": "cn-shanghai",
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := Open(region, testBucket); err != nil {
				t.Fatal(err)
			}
			t.Setenv(name, " \t")
			if _, err := Open(region, testBucket); err == nil || strings.Contains(err.Error(), "fake-") {
				t.Fatal("missing publisher credential not rejected safely")
			}
		})
	}
}

type mockTransport func(*http.Request) *http.Response

func (f mockTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Body != nil {
		defer req.Body.Close()
	}
	resp := f(req)
	resp.Request = req
	return resp, nil
}

func response(status int, body string) *http.Response {
	h := make(http.Header)
	h.Set("Content-Length", strconv.Itoa(len(body)))
	h.Set("Last-Modified", "Tue, 02 Jan 2024 12:00:00 GMT")
	h.Set("ETag", `"test-etag"`)
	return &http.Response{StatusCode: status, Status: http.StatusText(status), Header: h,
		ContentLength: int64(len(body)), Body: io.NopCloser(strings.NewReader(body))}
}

// Exercise the real SDK signers and serializers without opening sockets.
func offline(t *testing.T, region string, serve mockTransport) *Target {
	t.Helper()
	publisherEnv(t)
	host, path, id := testBucket+".oss-"+region+".aliyuncs.com", "/"+testKey, "fake-oss-id"
	if region == "cn-huanan-02" {
		host, path, id = "huanan2.zos.ctyun.cn", "/"+testBucket+"/"+testKey, "fake-zos-id"
	}
	target, err := open(region, testBucket, mockTransport(func(req *http.Request) *http.Response {
		if req.URL.Scheme != "https" || req.URL.Host != host || req.URL.Path != path || req.URL.User != nil {
			t.Fatal("wrong request destination")
		}
		auth := req.Header.Get("Authorization")
		if !strings.Contains(auth, "Credential="+id+"/") || !strings.Contains(auth, "/"+region+"/") || strings.Contains(req.URL.RawQuery, "fake-") {
			t.Fatal("unexpected signing identity, region or query credentials")
		}
		return serve(req)
	}))
	if err != nil {
		t.Fatal(err)
	}
	return target
}

func localFile(t *testing.T, size int64) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "package.bin")
	if err := os.WriteFile(path, []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(path, size); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestRejectBeforeIO(t *testing.T) {
	target := offline(t, "cn-shanghai", func(*http.Request) *http.Response {
		t.Fatal("unexpected request")
		return nil
	})
	path := localFile(t, 1)
	ctx := t.Context()
	for _, key := range []string{"", "software/other/file", "/" + testKey, testKey + "\n", testKey + "?acl", testKey + "/../other",
		strings.Replace(testKey, "hub/", "hub/%2f", 1), strings.Replace(testKey, "0123", "ABC0", 1),
		strings.Replace(testKey, "0123", "012", 1), strings.Replace(testKey, "0123", "01234", 1),
		strings.Replace(testKey, "package.bin", "packageXbin", 1), strings.ReplaceAll(testKey, "/", `\`)} {
		_, err := target.Get(ctx, key)
		if err != errKey || target.Delete(ctx, key) != errKey || target.Put(ctx, key, path, 1) != errKey {
			t.Errorf("invalid key %q", key)
		}
	}
	for _, size := range []int64{-1, 0, 2, 8<<30 + 1} {
		if target.Put(ctx, testKey, path, size) == nil {
			t.Errorf("accepted size %d", size)
		}
	}
	if target.Put(ctx, testKey, t.TempDir(), 1) == nil {
		t.Error("accepted directory")
	}
}

func TestDeclaredSizeBoundary(t *testing.T) {
	for _, region := range []string{"cn-huanan-02", "cn-shanghai"} {
		for _, size := range []int64{0, 8 << 30, 8<<30 + 1} {
			target := offline(t, region, func(*http.Request) *http.Response {
				resp := response(200, "")
				resp.ContentLength = size
				resp.Header.Set("Content-Length", strconv.FormatInt(size, 10))
				return resp
			})
			body, err := target.Get(t.Context(), testKey)
			if body != nil {
				body.Close()
			}
			if (err == nil) != (size == 8<<30) {
				t.Errorf("%s: incorrect handling of declared length %d", region, size)
			}
		}
	}
}

func TestPinnedTransport(t *testing.T) {
	guard := pinnedTransport{zosHost, "/" + testBucket + "/", mockTransport(func(*http.Request) *http.Response {
		t.Fatal("untrusted destination reached transport")
		return nil
	})}
	for _, base := range []string{"http://" + zosHost + "/" + testBucket, "https://example.org/" + testBucket,
		"https://" + zosHost + "/other-bucket", "https://other@" + zosHost + "/" + testBucket} {
		req, err := http.NewRequest("DELETE", base+"/"+testKey, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := guard.RoundTrip(req); err == nil {
			t.Fatal("allowed invalid destination")
		}
	}
}

func TestObjectOperations(t *testing.T) {
	for _, region := range []string{"cn-huanan-02", "cn-hangzhou", "cn-shanghai"} {
		t.Run(region, func(t *testing.T) {
			var methods []string
			target := offline(t, region, func(req *http.Request) *http.Response {
				methods = append(methods, req.Method)
				if req.URL.RawQuery != "" {
					t.Error("unexpected query")
				}
				switch req.Method {
				case "PUT":
					acl := "X-Oss-Object-Acl"
					if region == "cn-huanan-02" {
						acl = "X-Amz-Acl"
					}
					data, err := io.ReadAll(req.Body)
					if err != nil || string(data) != "x" || req.ContentLength != 1 || req.Header.Get(acl) != "private" {
						t.Error("incorrect body, size or ACL")
					}
					return response(200, "")
				case "GET":
					return response(200, "x")
				default:
					return response(204, "")
				}
			})
			if err := target.Put(t.Context(), testKey, localFile(t, 1), 1); err != nil {
				t.Fatal(err)
			}
			body, err := target.Get(t.Context(), testKey)
			if err != nil {
				t.Fatal(err)
			}
			data, err := io.ReadAll(body)
			if body.Close() != nil || err != nil || string(data) != "x" {
				t.Fatal("bad readback")
			}
			if err := target.Delete(t.Context(), testKey); err != nil || !slices.Equal(methods, []string{"PUT", "GET", "DELETE"}) {
				t.Fatalf("operations %v: %v", methods, err)
			}
		})
	}
}

func TestRedirectAndErrorRedaction(t *testing.T) {
	for _, region := range []string{"cn-huanan-02", "cn-hangzhou"} {
		for _, status := range []int{307, 403} {
			calls := 0
			target := offline(t, region, func(req *http.Request) *http.Response {
				calls++
				resp := response(status, "<Error><Code>AccessDenied</Code><Message>fake-id fake-secret</Message></Error>")
				resp.Header.Set("Location", req.URL.Path+"?fake-secret")
				return resp
			})
			err := target.Delete(t.Context(), testKey)
			if calls != 1 || err == nil || strings.Contains(err.Error(), "fake-") {
				t.Errorf("%s %d: redirect followed or error not sanitized (%d calls)", region, status, calls)
			}
		}
	}
}

func TestMultipart(t *testing.T) {
	path := localFile(t, partSize+1)
	for _, region := range []string{"cn-huanan-02", "cn-shanghai"} {
		for _, mode := range []string{"success", "cancel", "complete-error", "abort-error"} {
			t.Run(region+"/"+mode, func(t *testing.T) {
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				var operations []string
				target := offline(t, region, func(req *http.Request) *http.Response {
					q := req.URL.Query()
					if req.Method == "POST" && q.Has("uploads") {
						operations = append(operations, "init")
						if region == "cn-huanan-02" && req.Header.Get("X-Amz-Acl") != "private" {
							t.Error("missing private ACL at initiate")
						}
						return response(200, `<InitiateMultipartUploadResult><UploadId>this-upload</UploadId></InitiateMultipartUploadResult>`)
					}
					if q.Get("uploadId") != "this-upload" {
						t.Fatal("operation on another upload or object")
					}
					switch req.Method {
					case "PUT":
						part := q.Get("partNumber")
						operations = append(operations, part)
						if mode == "cancel" || mode == "abort-error" {
							cancel()
							return response(403, "")
						}
						n, err := io.Copy(io.Discard, req.Body)
						if err != nil || n != req.ContentLength || (part == "1" && n != partSize) || (part == "2" && n != 1) {
							t.Errorf("part %s: incorrect length %d", part, n)
						}
						res := response(200, "")
						res.Header.Set("ETag", `"tag-`+part+`"`)
						return res
					case "POST":
						operations = append(operations, "complete")
						if region == "cn-shanghai" && req.Header.Get("X-Oss-Object-Acl") != "private" {
							t.Error("missing private ACL at complete")
						}
						data, err := io.ReadAll(req.Body)
						if err != nil || !strings.Contains(string(data), "tag-1") || !strings.Contains(string(data), "tag-2") {
							t.Error("missing part tags")
						}
						if mode == "complete-error" {
							return response(403, "")
						}
						return response(200, `<CompleteMultipartUploadResult><ETag>final</ETag><Bucket>`+testBucket+`</Bucket><Key>`+testKey+`</Key></CompleteMultipartUploadResult>`)
					case "DELETE":
						operations = append(operations, "abort")
						if _, ok := req.Context().Deadline(); !ok || req.Context().Err() != nil {
							t.Error("abort must have independent bounded context")
						}
						if mode == "abort-error" {
							return response(403, "")
						}
						return response(204, "")
					default:
						t.Fatal("unexpected operation")
						return nil
					}
				})
				err := target.Put(ctx, testKey, path, partSize+1)
				want := "init 1 2 complete"
				if mode == "complete-error" {
					want += " abort"
				} else if mode != "success" {
					want = "init 1 abort"
					if !errors.Is(err, context.Canceled) || strings.Contains(err.Error(), "abort failed") != (mode == "abort-error") {
						t.Errorf("unexpected cleanup error: %v", err)
					}
				}
				if (err == nil) != (mode == "success") || strings.Join(operations, " ") != want {
					t.Errorf("operations %v: %v", operations, err)
				}
			})
		}
	}
}
