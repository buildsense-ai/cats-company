package softwarecache

import (
	"bytes"
	"context"
	"crypto/sha512"
	"fmt"
	"github.com/openchat/openchat/server/internal/softwarehub"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func sample() softwarehub.Asset {
	return softwarehub.Asset{Query: softwarehub.Query{Repo: "npm", Name: "demo", Version: "1.0.0", Platform: "linux-x64", Filename: "demo-1.0.0.tgz"}, Bytes: 4, SHA512: fmt.Sprintf("%x", sha512.Sum512([]byte("demo"))), URLs: []string{"https://registry.npmjs.org/demo/-/demo-1.0.0.tgz"}}
}
func TestDemand(t *testing.T) {
	dir := t.TempDir()
	a := sample()
	now := time.Now()
	if err := Save(dir, a, now); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Go(func() {
			if Observe(dir, a, "sensitive-lease", i != 0, i == 1, time.Second, now) != nil {
				t.Error("observe")
			}
		})
	}
	wg.Wait()
	rows, err := Scan(dir)
	if err != nil || len(rows) != 1 || rows[0].Heat(now) != 1 || rows[0].Successes != 11 || rows[0].Failures != 1 || rows[0].Reused != 1 || rows[0].ElapsedMS != 12000 {
		t.Fatal("incorrect concurrent counters")
	}
	k := Key(a)
	file := filepath.Join(dir, k[:2], k[:40]+".json")
	raw, _ := os.ReadFile(file)
	if bytes.Contains(raw, []byte("sensitive-lease")) {
		t.Fatal("lease stored")
	}
	if _, err := Lookup(dir, ID(a), now.Add(LockTTL+time.Second)); err == nil {
		t.Fatal("stale pin")
	}
	if _, err := Lookup(dir, strings.Replace(ID(a), "x64", "arm64", 1), now); err == nil {
		t.Fatal("wrong platform")
	}
	if err := os.WriteFile(file, bytes.Replace(raw, []byte("registry.npmjs.org"), []byte("other.invalid"), 1), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Lookup(dir, ID(a), now); err == nil {
		t.Fatal("untrusted route")
	}
	if _, err := Scan(dir); err == nil {
		t.Fatal("corrupt record")
	}
}

type fakeCloud struct {
	puts, deletes int
	bad           bool
	data          []byte
}

func (c *fakeCloud) Put(_ context.Context, key, file string, n int64) error {
	if key != Object(sample()) || n != 4 {
		return ErrState
	}
	c.puts++
	data, err := os.ReadFile(file)
	c.data = data
	return err
}
func (c *fakeCloud) Get(context.Context, string) (io.ReadCloser, error) {
	if c.bad {
		return io.NopCloser(strings.NewReader("oops")), nil
	}
	return io.NopCloser(bytes.NewReader(c.data)), nil
}
func (c *fakeCloud) Delete(_ context.Context, key string) error {
	if key != Object(sample()) {
		return ErrState
	}
	c.deletes++
	return nil
}

type source string

func (s source) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.String() != sample().URLs[0] || r.Header.Get("Authorization") != "" {
		return nil, ErrState
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(s))), ContentLength: int64(len(s))}, nil
}
func TestPublish(t *testing.T) {
	a := sample()
	now := time.Now().UTC()
	dir := t.TempDir()
	catalog := filepath.Join(t.TempDir(), "published.json")
	cloud := map[string]*fakeCloud{"cn-shanghai": {}, "cn-hangzhou": {bad: true}, "cn-huanan-02": {}}
	policy := Policy{StateDir: dir, PublishedFile: catalog, Buckets: map[string]string{"cn-shanghai": "sh-private", "cn-hangzhou": "hz-private", "cn-huanan-02": "ct-private"}, Approved: []string{"npm"}, Packages: map[string][]string{"npm": {"demo"}}, MinRentals: 2, WindowDays: 7, RetainDays: 14, MaxCopies: 3, MaxBytes: 12, MaxStored: 12}
	unsafe := policy
	unsafe.Packages = nil
	if unsafe.valid() || policy.approved(softwarehub.Query{Repo: "npm", Name: "another"}) {
		t.Fatal("registry approval is not a license for every project")
	}
	fresh := a
	p := Publisher{Policy: policy, Open: func(region, _ string) (Target, error) { return cloud[region], nil }, transport: source("demo"), resolve: func(context.Context, softwarehub.Query) ([]softwarehub.Asset, error) {
		return []softwarehub.Asset{fresh}, nil
	}}
	if err := Observe(dir, a, "one", true, false, 0, now); err != nil {
		t.Fatal(err)
	}
	if r, err := p.Run(t.Context(), now); err != nil || r.Hot != 0 {
		t.Fatal("early promotion")
	}
	if err := Observe(dir, a, "two", true, false, 0, now); err != nil {
		t.Fatal(err)
	}
	if r, err := p.Run(t.Context(), now); err != nil || r.Planned != 3 || r.Published != 0 || r.PlannedBytes != 12 || r.StoredBytes != 0 || r.PendingBytes != 0 {
		t.Fatal("dry run", r, err)
	}
	if _, err := os.Stat(catalog); !os.IsNotExist(err) {
		t.Fatal("dry run changed inventory")
	}
	p.Apply = true
	fresh.SHA512 = strings.Repeat("a", 128)
	if r, err := p.Run(t.Context(), now); err == nil || r.Published != 0 {
		t.Fatal("upstream change not blocked")
	}
	fresh = a
	p.transport = source("oops")
	if r, err := p.Run(t.Context(), now); err == nil || r.Published != 0 || r.StoredBytes != 0 || r.PendingBytes != 0 {
		t.Fatal("source corruption not blocked")
	}
	p.transport = source("demo")
	if r, err := p.Run(t.Context(), now); err == nil || r.Published != 2 || r.Failed != 1 || r.StoredBytes != 8 || r.PendingBytes != 4 {
		t.Fatal("regional isolation", r, err)
	}
	c, err := ReadCatalog(catalog)
	if err != nil || !slices.Equal(c.Regions(a, policy.Buckets), []string{"cn-huanan-02", "cn-shanghai"}) {
		t.Fatal("advertised unverified region")
	}
	if c[Key(a)].Copies["cn-hangzhou"].Pending == 0 {
		t.Fatal("lost failed upload")
	}
	cloud["cn-hangzhou"].bad = false
	if r, err := p.Run(t.Context(), now); err != nil || r.Published != 1 || r.PendingBytes != 0 || r.StoredBytes != 12 || cloud["cn-shanghai"].puts != 1 {
		t.Fatal("retry only missing", r, err)
	}
	if r, err := p.Run(t.Context(), now); err != nil || r.Planned != 0 {
		t.Fatal("repeat upload")
	}
	p.Prune = true
	if r, err := p.Run(t.Context(), now.AddDate(0, 0, 15)); err != nil || r.Retired != 3 || r.Removed != 0 {
		t.Fatal("grace", r, err)
	}
	c, _ = ReadCatalog(catalog)
	if len(c.Regions(a, policy.Buckets)) != 0 {
		t.Fatal("still granting")
	}
	if r, err := p.Run(t.Context(), now.AddDate(0, 0, 16)); err != nil || r.Removed != 3 {
		t.Fatal("cold removal", r, err)
	}
	p.Prune = false
	p.Apply = false
	p.Policy.Prewarm = []softwarehub.Query{a.Query}
	p.Policy.MaxBytes = 4
	if r, err := p.Run(t.Context(), now.AddDate(0, 0, 17)); err != nil || r.Planned != 1 || r.Deferred != 2 {
		t.Fatal("prewarm cap", r, err)
	}
}
