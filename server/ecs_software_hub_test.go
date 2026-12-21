package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/internal/softwarecache"
	"github.com/openchat/openchat/server/internal/softwarehub"
)

func TestECSSoftwareResolveMCP(t *testing.T) {
	h, _ := softwareTestHandler(t)
	h.cfg.SoftwareManifest = ""
	h.cfg.MaxMachines = 1
	c := &softwareHubConfig{StateDir: t.TempDir(), PublishedFile: filepath.Join(t.TempDir(), "inventory.json"), Repositories: []string{"npm"}, Buckets: map[string]string{"cn-hangzhou": "hub-private"}}
	a := softwarehub.Asset{Query: softwarehub.Query{Repo: "npm", Name: "demo", Version: "1.0.0", Platform: "linux-x64", Filename: "demo-1.0.0.tgz"}, SHA512: strings.Repeat("a", 128), Bytes: 3333, URLs: []string{"https://registry.npmjs.org/demo/-/demo-1.0.0.tgz"}}
	var calls, ssh, outage atomic.Int32
	c.resolve = func(_ context.Context, q softwarehub.Query) ([]softwarehub.Asset, error) {
		calls.Add(1)
		switch outage.Load() {
		case 1:
			// An already expired deadline fails before any network request.
			ctx, cancel := context.WithDeadline(context.Background(), time.Unix(1, 0))
			defer cancel()
			return softwarehub.Resolve(ctx, q)
		case 2:
			return nil, errors.New("withdrawn")
		}
		if q.Name != a.Name || q.Version != "latest" || q.Platform != a.Platform || q.Repo != a.Repo {
			t.Error("query not forwarded")
		}
		return []softwarehub.Asset{a}, nil
	}
	h.cfg.SoftwareHub = c
	m := rentalExecTestMachine(t, h, "hub-machine", time.Now(), false)
	m.Provider, m.Cloud.Region, m.Cloud.PublicIPAttached = "aliyun", "cn-hangzhou", true
	m.Spec.BandwidthMbps, m.Spec.EgressBudgetGB = 10, 1
	r, doc := rentalExecTestLease(m)
	r.Document, _ = json.Marshal(doc)
	h.store = &testJobStore{rental: r}
	h.commandRunner = func(_ context.Context, _, _, _, cmd string, o rentalCommandOptions) (rentalCommandResult, error) {
		if !strings.Contains(cmd, a.SHA512+"/"+a.Filename) || strings.Contains(cmd, "https:") {
			t.Error("incorrect local target")
		}
		if ssh.Add(1) == 1 {
			if !strings.HasSuffix(cmd, " mirrors") || !strings.Contains(string(o.Stdin), a.URLs[0]) {
				t.Error("wrong public route")
			}
			return rentalCommandResult{Stdout: "downloaded 1 0 0\n"}, nil
		}
		if !strings.HasSuffix(cmd, " internal") || !strings.Contains(string(o.Stdin), "hub-private.oss-cn-hangzhou-internal.aliyuncs.com/"+softwarecache.Object(a)+"?") {
			t.Error("expected exact scoped internal grant")
		}
		return rentalCommandResult{Stdout: "reused\n"}, nil
	}
	handler := NewServiceAgentsMCPHandler(newFakeServiceAgentStore())
	handler.SetECSRentals(h)
	srv := httptest.NewServer(mcpAuthStub(r.UID, handler))
	t.Cleanup(srv.Close)
	session := newMCPSession(t, srv.URL)
	call := func(args map[string]any, expected string) {
		t.Helper()
		res, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: computeToolName, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(res)
		body, _ := json.Marshal(res.StructuredContent)
		if res.IsError {
			body = raw
		}
		if res.IsError != strings.HasPrefix(expected, "compute_") || !strings.Contains(string(body), expected) || strings.Contains(string(raw), "hub-private") || strings.Contains(string(raw), "https://") {
			t.Fatalf("unexpected response, expected %s", expected)
		}
	}
	call(map[string]any{"mode": "ecs", "action": "software_catalog"}, `"repositories":["npm"]`)
	q := map[string]any{"mode": "ecs", "action": "software_resolve", "software_repo": "npm", "software_name": "demo", "software_platform": "linux-x64", "software_version": "latest"}
	for _, field := range []string{"quote_id", "command", "url", "path", "software_source", "Software_Name"} {
		q[field] = "private"
		call(q, "compute_software_resolve_invalid")
		delete(q, field)
	}
	q["software_name"] = "../bad"
	call(q, "compute_software_resolve_invalid")
	q["software_name"] = "demo"
	if calls.Load() != 0 {
		t.Fatal("invalid query reached registry")
	}
	if !acquireQuery(r.UID) {
		t.Fatal("query unexpectedly busy")
	}
	func() { defer releaseQuery(r.UID); call(q, "compute_software_resolve_busy") }()
	call(q, softwarecache.ID(a))
	id := softwarecache.ID(a)
	f := map[string]any{"mode": "ecs", "action": "software_fetch", "quote_id": r.ID, "machine_index": 0, "software_id": id}
	call(f, "compute_software_region_unavailable")
	f["software_source"] = "mirrors"
	call(f, `"sha512":"`+a.SHA512+`"`)
	catalog := softwarecache.Catalog{softwarecache.Key(a): {Asset: a, Copies: map[string]softwarecache.Copy{"cn-hangzhou": {Bucket: "hub-private", Verified: time.Now().Unix()}}}}
	if err := catalog.Publish(c.PublishedFile); err != nil {
		t.Fatal(err)
	}
	call(q, `"regions":["cn-hangzhou"]`)
	outage.Store(1)
	call(q, "compute_software_resolve_unavailable") // never guess latest
	q["software_version"] = a.Version
	call(q, `"from_inventory":true`)
	outage.Store(2)
	call(q, "compute_software_resolve_unavailable")
	outage.Store(1)
	other := a
	other.SHA512 = strings.Repeat("b", 128)
	catalog[softwarecache.Key(other)] = softwarecache.Entry{Asset: other, Copies: catalog[softwarecache.Key(a)].Copies}
	if err := catalog.Publish(c.PublishedFile); err != nil {
		t.Fatal(err)
	}
	call(q, "compute_software_resolve_unavailable")
	delete(f, "software_source")
	call(f, `"reused":true`)
	f["software_id"] = "hub-" + strings.Repeat("f", 40) + "@1/linux-x64"
	call(f, "compute_software_lock_expired")
	rows, err := softwarecache.Scan(c.StateDir)
	if err != nil || len(rows) != 1 || rows[0].Successes != 2 || rows[0].Reused != 1 || rows[0].Heat(time.Now().Add(-time.Hour)) != 1 || ssh.Load() != 2 {
		t.Fatal("wrong usage accounting")
	}
}
