package softwarehub

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func reply(s string) *http.Response {
	return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(s)), ContentLength: int64(len(s))}
}

func fixtures(t *testing.T, routes map[string]*http.Response) roundTrip {
	return func(req *http.Request) (*http.Response, error) {
		key := req.Method + " " + req.URL.String()
		resp := routes[key]
		if resp == nil || req.Header.Get("Authorization") != "" || req.Header.Get("Cookie") != "" {
			t.Fatalf("unexpected request: %s", key)
		}
		if resp.StatusCode == 206 && req.Header.Get("Range") != "bytes=0-0" {
			t.Fatal("unbounded download")
		}
		delete(routes, key)
		return resp, nil
	}
}

const sum = "1109ac2261edee8d1074283ddefc6f150a7590e1d6c73ac00144ce64cc81ffad"

func TestRelease(t *testing.T) {
	for _, tc := range []struct {
		q                   Query
		dir, manifest, file string
		urls                int
	}{
		{Query{"blender", "blender", "4.5.18", "linux-x64", ""}, "https://download.blender.org/release/Blender4.5/", "blender-4.5.18.sha256", "blender-4.5.18-linux-x64.tar.xz", 4},
		{Query{"node", "node", "22.14.0", "linux-arm64", ""}, "https://nodejs.org/dist/v22.14.0/", "SHASUMS256.txt", "node-v22.14.0-linux-arm64.tar.xz", 1},
	} {
		head := reply("")
		head.ContentLength = 377791068
		line := sum + "  " + tc.file + "\r\n"
		get := "GET " + tc.dir + tc.manifest
		files, err := resolve(t.Context(), tc.q, fixtures(t, map[string]*http.Response{get: reply(line), "HEAD " + tc.dir + tc.file: head}))
		if err != nil || len(files) != 1 || files[0].SHA256 != sum || files[0].Bytes != head.ContentLength || len(files[0].URLs) != tc.urls {
			t.Fatalf("%v %v", files, err)
		}
		for _, bad := range []string{line + line, line[:10] + "  " + tc.file, line + strings.Repeat(" ", 256<<10), strings.Replace(line, "linux-", "win-", 1)} {
			if _, err := resolve(t.Context(), tc.q, fixtures(t, map[string]*http.Response{get: reply(bad)})); err == nil || Unavailable(err) {
				t.Error("bad checksum accepted")
			}
		}
	}
}

func TestAssetBoundary(t *testing.T) {
	q := Query{"blender", "blender", "4.5.18", "linux-x64", "blender-4.5.18-linux-x64.tar.xz"}
	a := Asset{Query: q, Bytes: 8 << 30, SHA256: sum, URLs: releaseURLs(q)}
	if !ValidAsset(a) {
		t.Fatal("invalid fixture")
	}
	for _, mutate := range []func(*Asset){
		func(a *Asset) { a.Bytes++ }, func(a *Asset) { a.Bytes = 0 }, func(a *Asset) { a.SHA512 = sum + sum }, func(a *Asset) { a.SHA256 = "" },
		func(a *Asset) { a.Name = "node" }, func(a *Asset) { a.Version = "latest" }, func(a *Asset) { a.Platform = "linux-arm64" },
		func(a *Asset) { a.URLs = nil }, func(a *Asset) { a.URLs = []string{a.URLs[0], a.URLs[0]} }, func(a *Asset) { a.URLs = a.URLs[1:] },
	} {
		b := a
		mutate(&b)
		if ValidAsset(b) {
			t.Errorf("accepted tampered asset: %v", b)
		}
	}
	for _, bad := range []string{"http://download.blender.org/", "https://download.blender.org.evil/", "https://user@download.blender.org/", "https://download.blender.org:443/", "https://download.blender.org/%2e%2e/", "https://download.blender.org/../", "https://download.blender.org/'/"} {
		b := a
		raw := strings.Replace(a.URLs[0], "https://download.blender.org/", bad, 1)
		b.URLs = []string{raw}
		if Site(raw) != "" || ValidAsset(b) {
			t.Error(raw)
		}
	}
	for _, bad := range []string{".a", "-a", "foo/bar", "a?", "a\n", "a\\b", "a'b", "a@b", "a\"b", "你好", strings.Repeat("x", 201)} {
		if ValidQuery(Query{"pypi", "abc", "latest", "linux-x64", bad}) {
			t.Error(bad)
		}
	}
}

func TestNPM(t *testing.T) {
	q := Query{"npm", "@types/node", "latest", "linux-arm64", ""}
	const endpoint = "GET https://registry.npmjs.org/@types%2fnode/latest"
	const tarball = "https://registry.npmjs.org/@types/node/-/node-22.10.1.tgz"
	sri := base64.StdEncoding.EncodeToString(make([]byte, 64))
	data := `{"name":"@types/node","version":"22.10.1","cpu":["arm64"],"dist":{"tarball":"` + tarball + `","integrity":"sha512-` + sri + `","unpackedSize":99999}}`
	head := reply("")
	head.ContentLength = -1
	one := reply("x")
	one.StatusCode = 206
	one.Header.Set("Content-Range", "bytes 0-0/418873")
	files, err := resolve(t.Context(), q, fixtures(t, map[string]*http.Response{endpoint: reply(data), "HEAD " + tarball: head, "GET " + tarball: one}))
	if err != nil || len(files) != 1 || files[0].SHA512 != strings.Repeat("0", 128) || files[0].Version != "22.10.1" || files[0].Bytes != 418873 {
		t.Fatalf("%v %v", files, err)
	}
	for _, bad := range []string{"node/-/other-22.10.1.tgz", "node/-/node-22.10.1.tgz?token=secret", "node/-/../node.tgz"} {
		b := files[0]
		b.URLs = []string{npmRoot + "@types/" + bad}
		if ValidAsset(b) {
			t.Error(bad)
		}
	}
	for _, pair := range [][2]string{{"sha512-", "sha1-"}, {sri, "xxxx"}, {"arm64", "!arm64"}, {"arm64", "x64"}, {tarball, tarball + "?token=secret"}, {"/-/node-", "/-/bad-"}, {"registry.npmjs.org", "evil.example"}} {
		bad := strings.Replace(data, pair[0], pair[1], 1)
		if _, err := resolve(t.Context(), q, fixtures(t, map[string]*http.Response{endpoint: reply(bad)})); err == nil || Unavailable(err) {
			t.Error(pair)
		}
	}
}

func TestPyPI(t *testing.T) {
	q := Query{"pypi", "Foo_Bar", "latest", "linux-x64", ""}
	const get = "GET https://pypi.org/pypi/foo-bar/json"
	file := func(name string) string {
		kind := "bdist_wheel"
		if strings.HasSuffix(name, ".tar.gz") {
			kind = "sdist"
		}
		return fmt.Sprintf(`{"filename":%q,"size":57,"url":"https://files.pythonhosted.org/packages/aa/bb/%s/%s","digests":{"sha256":"%s"},"packagetype":%q}`, name, sum[:60], name, sum, kind)
	}
	query := func(entries ...string) ([]Asset, error) {
		body := `{"info":{"name":"Foo.Bar","version":"1.0"},"urls":[` + strings.Join(entries, ",") + `]}`
		return resolve(t.Context(), q, fixtures(t, map[string]*http.Response{get: reply(body)}))
	}
	const wheel = "foo_bar-1.0-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl"
	const anyWheel = "foo_bar-1.0-py3-none-any.whl"
	entries := []string{file(wheel), file(anyWheel), file("foo_bar-1.0.tar.gz"), file("foo_bar-1.0-cp39-cp39-win_amd64.whl"), file(strings.ReplaceAll(wheel, "x86_64", "aarch64")), file(strings.Replace(wheel, "x86_64", "aarch64", 1))}
	files, err := query(entries...)
	if err != nil || len(files) != 3 || files[0].Name != "foo-bar" || len(files[0].URLs) != 4 {
		t.Fatalf("%v %v", files, err)
	}
	files[0].URLs[1] = strings.Replace(files[0].URLs[1], "/aa/", "/bb/", 1)
	if ValidAsset(files[0]) {
		t.Fatal("mirror path changed")
	}
	for _, bad := range [][]string{{file(wheel), file(wheel)}, {file("wrong-1.0.tar.gz")}, {strings.Replace(file(wheel), "/aa/", "/../", 1)}, {strings.Replace(file(wheel), "\"size\"", "\"yanked\":true,\"size\"", 1)}} {
		if _, err := query(bad...); err == nil || Unavailable(err) {
			t.Error("untrusted python release")
		}
	}
	var many []string
	for i := range 65 {
		many = append(many, file(fmt.Sprintf("foo_bar-1.0-%d-py3-none-any.whl", i)))
	}
	if _, err := query(many...); err == nil {
		t.Fatal("candidate cap ignored")
	}
	q.Filename = wheel
	if files, err := query(entries...); err != nil || len(files) != 1 || files[0].Version != "1.0" || files[0].Filename != wheel {
		t.Fatalf("%v %v", files, err)
	}
}

func TestConda(t *testing.T) {
	q := Query{"conda", "zlib", "1.3.1", "linux-arm64", ""}
	entry := `{"labels":["main"],"basename":"linux-64/zlib-1.3.1-h123_0.conda","version":"1.3.1","size":900,"attrs":{"subdir":"linux-64"},"download_url":"//conda.anaconda.org/conda-forge/linux-64/zlib-1.3.1-h123_0.conda","sha256":"` + sum + `"}`
	data := `{"distributions":[` + entry + `,` + strings.ReplaceAll(entry, "linux-64", "linux-aarch64") + `]}`
	files, err := resolve(t.Context(), q, fixtures(t, map[string]*http.Response{"GET https://api.anaconda.org/release/conda-forge/zlib/1.3.1": reply(data)}))
	if err != nil || len(files) != 1 || !strings.Contains(files[0].URLs[0], "linux-aarch64") {
		t.Fatalf("%v %v", files, err)
	}
	if _, err := resolve(t.Context(), q, fixtures(t, map[string]*http.Response{"GET https://api.anaconda.org/release/conda-forge/zlib/1.3.1": reply(strings.ReplaceAll(data, `"main"`, `"broken"`))})); err == nil || Unavailable(err) {
		t.Error("withdrawn build")
	}
	files[0].Platform = "linux-x64"
	if ValidAsset(files[0]) {
		t.Fatal("mixed architectures")
	}
}

func TestUnavailable(t *testing.T) {
	for _, tc := range []struct {
		status    int
		cause     error
		transient bool
	}{
		{200, nil, false}, {302, nil, false}, {404, nil, false}, {410, nil, false}, {429, nil, true}, {503, nil, true},
		{0, context.DeadlineExceeded, true}, {0, &net.OpError{Op: "dial", Err: errors.New("secret")}, true}, {0, errors.New("secret"), false},
	} {
		calls := 0
		_, err := resolve(t.Context(), Query{"pypi", "abc", "1", "linux-x64", ""}, roundTrip(func(req *http.Request) (*http.Response, error) {
			calls++
			if tc.cause != nil {
				return nil, tc.cause
			}
			resp := reply("secret")
			resp.StatusCode = tc.status
			resp.Header.Set("Location", "https://secret.example/")
			return resp, nil
		}))
		if calls != 1 || err == nil || strings.Contains(err.Error(), "secret") || Unavailable(fmt.Errorf("wrapped: %w", err)) != tc.transient {
			t.Errorf("%v: calls=%d err=%v", tc, calls, err)
		}
	}
}

func TestPublicMetadata(t *testing.T) {
	if os.Getenv("SOFTWAREHUB_LIVE_TEST") != "1" {
		t.Skip("explicit opt-in only")
	}
	for _, q := range []Query{
		{"blender", "blender", "4.5.18", "linux-x64", ""}, {"node", "node", "22.14.0", "linux-arm64", ""},
		{"pypi", "requests", "2.32.3", "linux-x64", ""}, {"npm", "@types/node", "22.10.1", "linux-x64", ""}, {"conda", "zlib", "1.3.1", "linux-x64", ""},
	} {
		t.Run(q.Repo, func(t *testing.T) {
			files, err := Resolve(t.Context(), q)
			if err != nil || len(files) == 0 {
				t.Fatal(err)
			}
			t.Logf("candidates=%d first=%s bytes=%d", len(files), files[0].Filename, files[0].Bytes)
		})
	}
}
