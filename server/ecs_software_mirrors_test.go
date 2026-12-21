package server

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestECSSoftwareMirrorConfiguration(t *testing.T) {
	h, p := softwareTestHandler(t)
	file := path.Base(p.Key)
	for _, invalid := range []softwareMirror{
		{"https://example.org", file}, {"nju", "https://example.org/" + file}, {"nju", "//host/" + file},
		{"nju", "../" + file}, {"nju", "dir/%2f/" + file}, {"nju", file + "?query"}, {"nju", "other"},
	} {
		p.Mirrors = []softwareMirror{invalid}
		if p.validMirrors() {
			t.Errorf("accepted %+v", invalid)
		}
	}
	p.Mirrors = []softwareMirror{{"nju", file}, {"nju", file}}
	if p.validMirrors() {
		t.Fatal("duplicate site")
	}
	schema := computeTaskInputSchema(3600)
	addECSRentalInputSchema(schema, h.cfg)
	source := schema["properties"].(map[string]any)["software_source"].(map[string]any)
	if !slices.Equal(source["enum"].([]string), []string{"internal", "mirrors"}) {
		t.Fatal("source schema")
	}
	const prefix = `{"mode":"ecs","action":"software_fetch","quote_id":"ecs_test","machine_index":0,"software_id":"blender@4.5.18/linux-x64"`
	if !validSoftwareFetchArgs([]byte(prefix+`}`)) || !validSoftwareFetchArgs([]byte(prefix+`,"software_source":"mirrors","timeout_seconds":10}`)) {
		t.Fatal("rejected valid calls")
	}
	for _, field := range []string{`"url":"https://example.org"`, `"path":"custom"`, `"command":"echo"`, `"software_source":"auto"`, `"SOFTWARE_SOURCE":"mirrors"`, `"software_source":null`, `"timeout_seconds":0`, `"timeout_seconds":121`, `"timeout_seconds":"15"`} {
		if validSoftwareFetchArgs([]byte(prefix + "," + field + "}")) {
			t.Errorf("accepted %s", field)
		}
	}
}

func TestECSSoftwareMirrorDispatch(t *testing.T) {
	h, p := softwareTestHandler(t)
	now := time.Now()
	m := rentalExecTestMachine(t, h, "cats-mirror", now, false)
	m.Provider, m.Cloud.Region, m.Cloud.PublicIPAttached = "aliyun", "cn-hangzhou", true
	m.Spec.BandwidthMbps, m.Spec.EgressBudgetGB = 10, 1
	m.DueAt = now.Add(time.Minute)
	r, doc := rentalExecTestLease(m)
	idx := 0
	a := ecsRentalArgs{QuoteID: r.ID, Action: "software_fetch", SoftwareID: p.id(), SoftwareSource: "mirrors", MachineIndex: &idx, TimeoutSeconds: 40}
	calls := 0
	reply := rentalCommandResult{Stdout: "downloaded 3 1 123\n"}
	h.commandRunner = func(_ context.Context, host, _, _, cmd string, opts rentalCommandOptions) (rentalCommandResult, error) {
		calls++
		var urls []string
		if host != m.Cloud.IP || opts.Timeout > 30*time.Second || opts.Timeout < 10*time.Second || !strings.HasSuffix(cmd, " mirrors") || strings.Contains(cmd, "mirrors.nju") || json.Unmarshal(opts.Stdin, &urls) != nil || !slices.Equal(urls, p.mirrorURLs()) || strings.ContainsAny(string(opts.Stdin), "?@") {
			t.Fatal("unexpected route, time budget or public mirror input")
		}
		return reply, nil
	}
	check := func(uid int64, want string) {
		t.Helper()
		res, view, err := h.fetchSoftware(t.Context(), uid, r, doc, a)
		raw, _ := json.Marshal([]any{res, view})
		if err != nil || res.IsError != (want != "") || !strings.Contains(string(raw), want) || strings.Contains(string(raw), "secret-host") || strings.Contains(string(raw), "https:") {
			t.Fatalf("unexpected response; want %q: %s", want, raw)
		}
		if want == "" && (!strings.Contains(string(raw), `"mirror_sites":["nju","blender"]`) || !strings.Contains(string(raw), `"resumed_bytes":123`)) {
			t.Fatalf("missing safe transfer stats: %s", raw)
		}
	}
	check(38, "compute_software_mirrors_unavailable")
	p.Mirrors = []softwareMirror{{"nju", "blender/release/Blender4.5/" + path.Base(p.Key)}, {"blender", "release/Blender4.5/" + path.Base(p.Key)}}
	data, _ := json.Marshal(softwareManifest{Buckets: map[string]string{softwareZOSRegion: "only-private"}, Packages: []softwarePackage{p}})
	if err := os.WriteFile(h.cfg.SoftwareManifest, data, 0600); err != nil {
		t.Fatal(err)
	}
	catalog, _, _ := h.softwareCatalog()
	text, _ := json.Marshal(catalog.Content)
	if !strings.Contains(string(text), `mirror_count\":2`) || strings.Contains(string(text), "blender/release/") || strings.Contains(string(text), "only-private") {
		t.Fatal("catalog must expose availability but no routing inputs")
	}
	check(39, "compute_rental_not_ready")
	a.SoftwareSource = ""
	check(38, "compute_software_region_unavailable")
	a.SoftwareSource = "mirrors"
	a.MachineIndex = nil
	check(38, "compute_software_invalid_request")
	a.MachineIndex = &idx
	doc.Machines[0].Cloud.PublicIPAttached = false
	check(38, "compute_software_mirrors_unavailable")
	doc.Machines[0] = m
	doc.Machines[0].DueAt = now.Add(35 * time.Second)
	check(38, "compute_software_budget_exhausted")
	doc.Machines[0] = m
	if calls != 0 {
		t.Fatal("rejected requests reached the host")
	}
	check(38, "")
	for _, raw := range []string{"downloaded 4 0 0\n", "downloaded 0 0 0\n", "downloaded 1 0 -1\n", "downloaded 1 0 0\nsecret-host"} {
		reply.Stdout = raw
		check(38, "compute_software_fetch_failed")
	}
	for exit, code := range map[int]string{20: "mirrors_exhausted", 21: "integrity_failed", 22: "budget_exhausted", 23: "partial_progress"} {
		reply = rentalCommandResult{ExitCode: exit, Stdout: "secret-host"}
		check(38, "compute_software_"+code)
	}
}

func TestECSSoftwareMirrorDownloader(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		python, err = exec.LookPath("python")
	}
	if err != nil {
		t.Skip("requires Python 3")
	}
	cmd := exec.CommandContext(t.Context(), python, "-ISB", "ecs_software_mirrors_test.py", t.TempDir())
	cmd.Stdin = strings.NewReader(mirrorScript + "\n" + softwareScript)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("mirror tests: %v\n%s", err, out)
	}
}

func TestECSSoftwareMirrorMCP(t *testing.T) {
	h, p := softwareTestHandler(t)
	p.Mirrors = []softwareMirror{{"nju", "release/" + path.Base(p.Key)}}
	data, _ := json.Marshal(softwareManifest{Buckets: map[string]string{softwareZOSRegion: "only-private"}, Packages: []softwarePackage{p}})
	if err := os.WriteFile(h.cfg.SoftwareManifest, data, 0600); err != nil {
		t.Fatal(err)
	}
	m := rentalExecTestMachine(t, h, "cats-mcp", time.Now(), false)
	m.Provider, m.Cloud.Region, m.Cloud.PublicIPAttached = "aliyun", "cn-hangzhou", true
	m.Spec.BandwidthMbps, m.Spec.EgressBudgetGB = 10, 1
	r, doc := rentalExecTestLease(m)
	r.Document, _ = json.Marshal(doc)
	h.store = &testJobStore{rental: r}
	called := make(chan bool, 2)
	h.commandRunner = func(_ context.Context, _, _, _, command string, opts rentalCommandOptions) (rentalCommandResult, error) {
		if opts.Timeout != 17*time.Second || !strings.HasSuffix(command, " 16 mirrors") || !strings.Contains(string(opts.Stdin), p.mirrorURLs()[0]) {
			t.Error("MCP did not forward mirror mode or budget")
		}
		select {
		case called <- true:
		default:
			t.Error("unexpected extra SSH request")
		}
		return rentalCommandResult{Stdout: "downloaded 1 0 2048\n"}, nil
	}
	handler := NewServiceAgentsMCPHandler(newFakeServiceAgentStore())
	handler.SetECSRentals(h)
	srv := httptest.NewServer(mcpAuthStub(r.UID, handler))
	t.Cleanup(srv.Close)
	session := newMCPSession(t, srv.URL)
	call := func(args map[string]any, want string, failed bool) {
		t.Helper()
		res, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: computeToolName, Arguments: args})
		if err != nil || res.IsError != failed {
			t.Fatalf("MCP expected %q, got %+v, err=%v", want, res, err)
		}
		raw, _ := json.Marshal(res)
		body, _ := json.Marshal(res.StructuredContent)
		if failed {
			body = raw
		}
		if !strings.Contains(string(body), want) || strings.Contains(string(raw), "only-private") || strings.Contains(string(raw), "https://") || strings.Contains(string(raw), "release/") {
			t.Fatalf("unexpected MCP response for %q: %s", want, raw)
		}
	}
	call(map[string]any{"mode": "ecs", "action": "software_catalog"}, `"mirror_count":1`, false)
	args := map[string]any{"mode": "ecs", "action": "software_fetch", "quote_id": r.ID, "software_id": p.id(), "machine_index": 0}
	call(args, "compute_software_region_unavailable", true)
	args["software_source"], args["timeout_seconds"] = "mirrors", 17
	args["command"] = "unexpected"
	call(args, "compute_software_invalid_request", true)
	delete(args, "command")
	call(args, `"resumed_bytes":2048`, false)
	if len(called) != 1 {
		t.Fatal("expected only the explicit, valid public fetch to reach SSH")
	}
}
