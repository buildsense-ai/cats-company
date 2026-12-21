// Package softwarehub resolves public release metadata, never caller-supplied URLs.
package softwarehub

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"syscall"
	"time"
)

type Query struct {
	Repo     string `json:"repo"`
	Name     string `json:"name"`
	Version  string `json:"version"`
	Platform string `json:"platform"`
	Filename string `json:"filename"`
}

type Asset struct {
	Query
	Bytes  int64    `json:"bytes"`
	SHA256 string   `json:"sha256,omitempty"`
	SHA512 string   `json:"sha512,omitempty"`
	URLs   []string `json:"urls"`
}

const (
	maxBytes    = 8 << 30
	maxMetadata = 4 << 20
	maxAssets   = 64
)

var (
	errInvalid  = errors.New("invalid software query")
	errMetadata = errors.New("invalid or unavailable release metadata")
	errMissing  = errors.New("no matching trusted release file")
	filenameRE  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$`)
	sha256RE    = regexp.MustCompile(`^[a-f0-9]{64}$`)
	sha512RE    = regexp.MustCompile(`^[a-f0-9]{128}$`)
)

func Repositories() []string { return []string{"blender", "conda", "node", "npm", "pypi"} }

func ValidQuery(q Query) bool {
	if (q.Platform != "linux-x64" && q.Platform != "linux-arm64") ||
		(q.Filename != "" && !filenameRE.MatchString(q.Filename)) ||
		len(q.Name) > 200 || len(q.Version) > 100 {
		return false
	}
	switch q.Repo {
	case "blender", "node":
		return q.Name == q.Repo && releaseVersion.MatchString(q.Version) &&
			(q.Filename == "" || q.Filename == releaseFilename(q))
	case "npm":
		return npmName.MatchString(q.Name) && (q.Version == "latest" || npmVersion.MatchString(q.Version)) &&
			(q.Filename == "" || q.Version == "latest" || q.Filename == npmFilename(q))
	case "pypi":
		return pythonName.MatchString(q.Name) && (q.Version == "latest" || pythonVersion.MatchString(q.Version)) &&
			(q.Filename == "" || q.Version == "latest" || pythonFile(q))
	case "conda":
		return condaName.MatchString(q.Name) && condaVersion.MatchString(q.Version) &&
			(q.Filename == "" || condaFile(q))
	}
	return false
}

// The first URL must be the exact official file. Other URLs may only be
// distinct, fixed mirror mappings of that same file, never metadata sources.
func ValidAsset(a Asset) bool {
	if a.Filename == "" || a.Version == "latest" || !ValidQuery(a.Query) ||
		a.Bytes <= 0 || a.Bytes > maxBytes || len(a.URLs) < 1 || len(a.URLs) > 4 {
		return false
	}
	if a.Repo == "npm" {
		if a.SHA256 != "" || !sha512RE.MatchString(a.SHA512) {
			return false
		}
	} else if a.SHA512 != "" || !sha256RE.MatchString(a.SHA256) {
		return false
	}
	var allowed []string
	switch a.Repo {
	case "blender", "node":
		allowed = releaseURLs(a.Query)
	case "npm":
		allowed = []string{npmURL(a.Query)}
	case "pypi":
		if a.Name != normalizePython(a.Name) {
			return false
		}
		allowed = pythonURLs(a.Query, a.URLs[0])
	case "conda":
		if !condaURL(a.Query, a.URLs[0]) {
			return false
		}
		allowed = a.URLs[:1]
	}
	if len(allowed) == 0 || a.URLs[0] != allowed[0] {
		return false
	}
	for i, raw := range a.URLs {
		if Site(raw) == "" || !slices.Contains(allowed, raw) || slices.Contains(a.URLs[:i], raw) {
			return false
		}
	}
	return true
}

func Resolve(ctx context.Context, q Query) ([]Asset, error) {
	return resolve(ctx, q, http.DefaultTransport)
}

func resolve(ctx context.Context, q Query, transport http.RoundTripper) ([]Asset, error) {
	if !ValidQuery(q) {
		return nil, errInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	r := resolver{ctx, &http.Client{
		Transport: transport, Timeout: 10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	var files []Asset
	var err error
	switch q.Repo {
	case "blender", "node":
		files, err = r.release(q)
	case "npm":
		files, err = r.npm(q)
	case "pypi":
		files, err = r.pypi(q)
	case "conda":
		files, err = r.conda(q)
	}
	if ctx.Err() == context.Canceled {
		return nil, context.Canceled
	}
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, errMissing
	}
	if len(files) > maxAssets {
		return nil, errors.New("too many release files; specify filename")
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Filename < files[j].Filename })
	for i, a := range files {
		if !ValidAsset(a) || (i > 0 && files[i-1].Filename == a.Filename) {
			return nil, errMetadata
		}
	}
	return files, nil
}

type resolver struct {
	ctx    context.Context
	client *http.Client
}

var errUnavailable = errors.New("release metadata temporarily unreachable")

// Unavailable permits a previously verified exact-version cache entry only
// for transient failures, never for a withdrawal, bad metadata or TLS error.
func Unavailable(err error) bool { return errors.Is(err, errUnavailable) }

func transportError(err error) error {
	var n net.Error
	var dns *net.DNSError
	var op *net.OpError
	if (errors.As(err, &n) && n.Timeout()) ||
		(errors.As(err, &dns) && dns.IsTemporary) ||
		(errors.As(err, &op) && op.Op == "dial" && dns == nil) ||
		errors.Is(err, syscall.ENETUNREACH) || errors.Is(err, syscall.EHOSTUNREACH) ||
		errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ECONNRESET) {
		return errUnavailable
	}
	return errMetadata
}

// raw is constructed only from fixed roots and validated components. Never
// expose transport errors, redirect locations or server response text.
func (r resolver) request(method, raw string, probe bool) (*http.Response, error) {
	req, err := http.NewRequestWithContext(r.ctx, method, raw, nil)
	if err != nil {
		return nil, errMetadata
	}
	req.Header.Set("Accept-Encoding", "identity")
	status := http.StatusOK
	if probe {
		req.Header.Set("Range", "bytes=0-0")
		status = http.StatusPartialContent
	}
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, transportError(err)
	}
	if resp.StatusCode == 429 || (resp.StatusCode >= 500 && resp.StatusCode <= 599) {
		resp.Body.Close()
		return nil, errUnavailable
	}
	if enc := resp.Header.Get("Content-Encoding"); resp.StatusCode != status || (enc != "" && enc != "identity") ||
		(!probe && resp.Header.Get("Content-Range") != "") {
		resp.Body.Close()
		return nil, errMetadata
	}
	return resp, nil
}

func (r resolver) metadata(raw string, limit int64) ([]byte, error) {
	resp, err := r.request(http.MethodGet, raw, false)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.ContentLength > limit {
		return nil, errMetadata
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, transportError(err)
	}
	if int64(len(b)) > limit {
		return nil, errMetadata
	}
	return b, nil
}

func (r resolver) json(raw string, v any) error {
	b, err := r.metadata(raw, maxMetadata)
	if err != nil {
		return err
	}
	if json.Unmarshal(b, v) != nil {
		return errMetadata
	}
	return nil
}

var byteRange = regexp.MustCompile(`^bytes 0-0/([1-9][0-9]{0,9})$`)

func (r resolver) size(raw string) (int64, error) {
	resp, err := r.request(http.MethodHead, raw, false)
	if err != nil {
		return 0, err
	}
	resp.Body.Close()
	if resp.ContentLength >= 0 {
		return resp.ContentLength, nil
	}
	// npm's CDN can omit Content-Length on HEAD. Accept only the first
	// byte range, never download an archive to determine its size.
	resp, err = r.request(http.MethodGet, raw, true)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	m := byteRange.FindStringSubmatch(resp.Header.Get("Content-Range"))
	if m == nil || len(resp.Header.Values("Content-Range")) != 1 || resp.ContentLength > 1 {
		return 0, errMetadata
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 2))
	if err != nil {
		return 0, transportError(err)
	}
	if len(b) != 1 {
		return 0, errMetadata
	}
	n, _ := strconv.ParseInt(m[1], 10, 64)
	return n, nil
}
