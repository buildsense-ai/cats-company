package server

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestECSSoftwareRuntime(t *testing.T) {
	h, p := softwareTestHandler(t)
	p.Runtime = &softwareRuntime{Profile: "blender-cycles-v1", Bytes: 512, SHA256: strings.Repeat("c", 64)}
	write := func() {
		t.Helper()
		data, err := json.Marshal(softwareManifest{Buckets: map[string]string{softwareZOSRegion: "test-private"}, Packages: []softwarePackage{p}})
		if err != nil || os.WriteFile(h.cfg.SoftwareManifest, data, 0600) != nil {
			t.Fatal("write fixture")
		}
	}
	good := *p.Runtime
	for _, bad := range []softwareRuntime{{}, {"custom", good.SHA256, 512}, {good.Profile, p.SHA256, 1}, {good.Profile, "../lib", 1}, {good.Profile, good.SHA256, 257 << 20}} {
		p.Runtime = &bad
		write()
		if _, err := h.softwareManifest(); err == nil {
			t.Fatal("accepted invalid runtime")
		}
	}
	p.Runtime = &good
	write()
	res, _, err := h.softwareCatalog()
	raw, _ := json.Marshal(res.Content)
	if err != nil || res.IsError || !strings.Contains(string(raw), good.Profile) || strings.Contains(string(raw), "test-private") {
		t.Fatal("runtime not discoverable or leaked storage details")
	}
	now := time.Now()
	m := rentalExecTestMachine(t, h, "cats-test", now, true)
	m.Provider, m.Cloud.Region, m.DueAt = "ctyun", "200000002530", now.Add(90*time.Second)
	lease, _ := rentalExecTestLease(m)
	lease.Document, _ = json.Marshal(ecsRentalDocument{Machines: []ecsRentalMachine{m}})
	h.store = &testJobStore{rental: lease}
	index := 0
	a := ecsRentalArgs{QuoteID: lease.ID, Action: "software_fetch", SoftwareID: p.id(), MachineIndex: &index}
	calls := 0
	var reply rentalCommandResult
	h.commandRunner = func(_ context.Context, host, _, _, cmd string, o rentalCommandOptions) (rentalCommandResult, error) {
		calls++
		var request struct{ App, Libs string }
		if json.Unmarshal(o.Stdin, &request) != nil || host != m.Cloud.PrivateIP || strings.Contains(cmd, "test-private") || strings.Contains(cmd, "X-Amz-") || !strings.HasSuffix(cmd, " runtime") || o.Timeout > time.Minute || o.MaxStderr != 0 {
			t.Fatal("unexpected delivery channel or timeout")
		}
		for grant, suffix := range map[string]string{request.App: p.Key, request.Libs: "software/blender/4.5.18/linux-x64/runtime-" + good.SHA256 + ".tar.gz"} {
			u, err := url.Parse(grant)
			if err != nil || u.Host != "huanan-2-internal.zos.ctyun.cn" || u.Path != "/test-private/"+suffix || u.Query().Get("X-Amz-Signature") == "" {
				t.Fatal("bad regional grant")
			}
		}
		if request.App == request.Libs {
			t.Fatal("missing distinct grant")
		}
		return reply, nil
	}
	check := func(want string) {
		t.Helper()
		res, view, err := h.call(t.Context(), 38, 0, a)
		data, _ := json.Marshal([]any{res, view})
		if err != nil || res.IsError != (want != "") || strings.Contains(string(data), "injected") || strings.Contains(string(data), "test-private") || !strings.Contains(string(data), want) {
			t.Fatalf("unexpected response for %q", want)
		}
		if want == "" {
			v := view.(map[string]any)
			if v["executable"] != "/root/.cats-software/"+p.SHA256+"/env-"+good.SHA256+"/run" || v["runtime_ready"] != true || v["runtime_reused"] != true || v["transfer_ms"] != 50 {
				t.Fatal("bad runtime result")
			}
		}
	}
	a.SoftwareSource = "mirrors"
	check("compute_software_mirrors_unavailable")
	a.SoftwareSource = "internal"
	if calls != 0 {
		t.Fatal("mirror path must not send grants")
	}
	for code, want := range map[int]string{30: "runtime_bundle_failed", 31: "runtime_unpack_failed", 32: "runtime_dependencies_failed", 33: "runtime_probe_failed", 34: "budget_exhausted", 127: "fetch_failed"} {
		reply = rentalCommandResult{ExitCode: code, Stdout: "injected", Stderr: "injected"}
		check(want)
	}
	for _, output := range []string{"downloaded\n", "ready 0 1 50\ninjected", "ready 2 0 0\n", "ready 0 0 90000\n"} {
		reply = rentalCommandResult{Stdout: output}
		check("fetch_failed")
	}
	reply = rentalCommandResult{Stdout: "ready 0 1 50\n"}
	check("")
	m.DueAt = time.Now().Add(36 * time.Second)
	lease.Document, _ = json.Marshal(ecsRentalDocument{Machines: []ecsRentalMachine{m}})
	h.store = &testJobStore{rental: lease}
	check("budget_exhausted")
	if calls != 11 {
		t.Fatalf("unexpected call count %d", calls)
	}
}

func TestECSSoftwareRuntimeGuest(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("guest uses Linux flock and symlinks")
	}
	cmd := exec.CommandContext(t.Context(), "python3", "-ISB", "ecs_software_runtime_test.py")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("guest: %v %s", err, out)
	}
}
