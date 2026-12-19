package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func softwareTestHandler(t *testing.T) (*ECSRentalHandler, softwarePackage) {
	t.Helper()
	h := newRentalExecTestHandler(t)
	h.cfg.SoftwareManifest = filepath.Join(t.TempDir(), "manifest.json")
	h.cfg.Cloud.RegionID = "200000002530"
	p := softwarePackage{Name: "blender", Version: "4.5.18", Platform: "linux-x64", Key: "software/blender/4.5.18/linux-x64/blender-4.5.18-linux-x64.tar.xz", Bytes: 377791068, SHA256: "1109ac2261edee8d1074283ddefc6f150a7590e1d6c73ac00144ce64cc81ffad"}
	data, _ := json.Marshal(softwareManifest{Buckets: map[string]string{"cn-shanghai": "test-private"}, Packages: []softwarePackage{p}})
	if err := os.WriteFile(h.cfg.SoftwareManifest, data, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ALIYUN_ACCESS_KEY_ID", "test-id")
	t.Setenv("ALIYUN_ACCESS_KEY_SECRET", "test-secret")
	t.Setenv("CATSCO_UPLOAD_ZOS_ACCESS_KEY_ID", "test-id")
	t.Setenv("CATSCO_UPLOAD_ZOS_SECRET_ACCESS_KEY", "test-secret")
	t.Setenv("CATSCO_UPLOAD_ZOS_SECURITY_TOKEN", "")
	return h, p
}

func TestECSSoftwareCatalog(t *testing.T) {
	h, p := softwareTestHandler(t)
	for _, enabled := range []bool{false, true} {
		cfg := h.cfg
		if !enabled {
			cfg.SoftwareManifest = ""
		}
		handler := &ECSRentalHandler{cfg: cfg}
		hint := handler.softwarePrepHint()
		if strings.Contains(hint, "software_catalog") != enabled || !strings.Contains(hint, "国内镜像") || !strings.Contains(hint, "提前上传") {
			t.Fatalf("unexpected pre-rental guidance: %s", hint)
		}
		schema := computeTaskInputSchema(3600)
		addECSRentalInputSchema(schema, cfg)
		props := schema["properties"].(map[string]any)
		actions := props["action"].(map[string]any)["enum"].([]string)
		if slices.Contains(actions, "software_catalog") != enabled || slices.Contains(actions, "software_fetch") != enabled || (props["software_id"] != nil) != enabled {
			t.Fatal("unexpected software schema")
		}
	}
	query := func(want string) {
		t.Helper()
		res, view, err := h.call(t.Context(), 38, 0, ecsRentalArgs{Action: "software_catalog"})
		raw, _ := json.Marshal([]any{res, view})
		for _, text := range []string{"国内镜像", "用户本地", "任务输入", "官方 SHA-256", "断点续传"} {
			if !strings.Contains(string(raw), text) {
				t.Fatalf("missing software source guidance: %s", text)
			}
		}
		if err != nil || res.IsError != (want == "") || !strings.Contains(string(raw), want) || strings.Contains(string(raw), "test-private") || strings.Contains(string(raw), p.Key) {
			t.Fatal("unexpected public catalog")
		}
	}
	query(p.id())
	original, _ := os.ReadFile(h.cfg.SoftwareManifest)
	for _, bad := range []string{"https://example.org/x", "../x", "software/blender/4.5.18/linux-x64/../x", "other/private"} {
		if err := os.WriteFile(h.cfg.SoftwareManifest, []byte(strings.ReplaceAll(string(original), p.Key, bad)), 0600); err != nil {
			t.Fatal(err)
		}
		query("")
	}
	if err := os.WriteFile(h.cfg.SoftwareManifest, []byte(strings.ReplaceAll(string(original), p.Version, "4.6.0")), 0600); err != nil {
		t.Fatal(err)
	}
	query("blender@4.6.0/linux-x64")
}

func TestECSSoftwareDeviceChoice(t *testing.T) {
	h, p := softwareTestHandler(t)
	// Only the CTyun region has Blender. That must not rule out an Aliyun GPU.
	data, err := json.Marshal(softwareManifest{Buckets: map[string]string{softwareZOSRegion: "test-private"}, Packages: []softwarePackage{p}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(h.cfg.SoftwareManifest, data, 0600); err != nil {
		t.Fatal(err)
	}
	res, _, err := h.call(t.Context(), 38, 0, ecsRentalArgs{Action: "software_catalog"})
	if err != nil || res.IsError {
		t.Fatalf("single-region catalog failed: %v", err)
	}
	raw, err := json.Marshal(res.Content)
	if err != nil || !strings.Contains(string(raw), softwareZOSRegion) || !strings.Contains(string(raw), p.id()) {
		t.Fatal("missing single-region Blender catalog")
	}
	for source, hint := range map[string]string{"preview": h.softwarePrepHint(), "catalog": string(raw)} {
		for _, required := range []string{"不限制算力", "工作负载", "Cycles", "报价前比较", "单卡 GPU", "CPU", "总耗时", "准备、计算、回传", "积分", "选择依据", "实际限制", "可信国内镜像", "经同意", "提前上传", "官方 SHA-256"} {
			if !strings.Contains(hint, required) {
				t.Errorf("%s missing %q: %s", source, required, hint)
			}
		}
	}
}

func TestECSSoftwareGrant(t *testing.T) {
	h, p := softwareTestHandler(t)
	for _, tc := range []struct{ provider, region, host string }{
		{"aliyun", "cn-hangzhou", "test-private.oss-cn-hangzhou-internal.aliyuncs.com"},
		{"aliyun", "cn-shanghai", "test-private.oss-cn-shanghai-internal.aliyuncs.com"},
		{"ctyun", "", "huanan-2-internal.zos.ctyun.cn"},
	} {
		m := ecsRentalMachine{Provider: tc.provider}
		m.Cloud.Region = tc.region
		raw, err := softwareGrant(t.Context(), h.softwareRegion(m), "test-private", p.Key, 45*time.Second)
		u, parseErr := url.Parse(raw)
		if err != nil || parseErr != nil || u.Host != tc.host || u.Scheme != "https" || strings.Contains(raw, "test-secret") {
			t.Fatalf("invalid grant for %s", tc.host)
		}
		sig, ttl, key := "x-oss-signature", "x-oss-expires", "/"+p.Key
		if tc.provider == "ctyun" {
			sig, ttl, key = "X-Amz-Signature", "X-Amz-Expires", "/test-private/"+p.Key
		}
		if u.Path != key || u.Query().Get(sig) == "" || u.Query().Get(ttl) != "45" {
			t.Fatalf("invalid signed object or expiry for %s", tc.host)
		}
	}
	h.cfg.Cloud.RegionID = "200000004421"
	if h.softwareRegion(ecsRentalMachine{}) != "" {
		t.Fatal("unexpected fallback from different pool")
	}
}

func TestECSSoftwareFetch(t *testing.T) {
	h, p := softwareTestHandler(t)
	now := time.Now()
	m := rentalExecTestMachine(t, h, "cats-test", now, true)
	m.Provider, m.Cloud.Region, m.DueAt = "aliyun", "cn-shanghai", now.Add(time.Minute)
	lease, _ := rentalExecTestLease(m)
	a := ecsRentalArgs{QuoteID: lease.ID, Action: "software_fetch", SoftwareID: p.id(), Provider: "ctyun", Path: "/tmp/override"}
	calls := 0
	h.commandRunner = func(_ context.Context, host, _, _, cmd string, o rentalCommandOptions) (rentalCommandResult, error) {
		calls++
		if host != m.Cloud.PrivateIP || strings.Contains(cmd, "test-id") || strings.Contains(cmd, "test-private") || strings.Contains(cmd, "override") || o.Timeout > time.Minute || !strings.HasPrefix(string(o.Stdin), "https://test-private.oss-cn-shanghai-internal.aliyuncs.com/"+p.Key+"?") {
			t.Fatal("unexpected grant channel, deadline or route")
		}
		if calls == 1 {
			return rentalCommandResult{Stdout: "downloaded\n"}, nil
		}
		return rentalCommandResult{Stdout: string(o.Stdin), Stderr: string(o.Stdin)}, errors.New(string(o.Stdin))
	}
	check := func(uid int64, r store.ECSRental, machine ecsRentalMachine, args ecsRentalArgs, want string) {
		t.Helper()
		r.Document, _ = json.Marshal(ecsRentalDocument{Machines: []ecsRentalMachine{machine}})
		h.store = &testJobStore{rental: r}
		res, view, err := h.call(t.Context(), uid, 0, args)
		raw, _ := json.Marshal([]any{res, view})
		if err != nil || res.IsError != (want != "") || !strings.Contains(string(raw), want) || strings.Contains(string(raw), "test-private") || strings.Contains(string(raw), "test-id") {
			t.Fatalf("unexpected response (expected %q)", want)
		}
		if strings.Contains(string(raw), "国内镜像") != strings.HasPrefix(want, "compute_software_") {
			t.Fatalf("unexpected download guidance for %q", want)
		}
		if want == "" && !strings.Contains(string(raw), "/root/.cats-software/"+p.SHA256+"/") {
			t.Fatal("missing verified path")
		}
	}
	check(39, lease, m, a, "compute_task_not_found")
	badLease := lease
	badLease.ReleaseMask = 1
	check(38, badLease, m, a, "compute_rental_not_ready")
	badLease = lease
	badLease.State = store.ECSRentalSettled
	check(38, badLease, m, a, "compute_rental_not_ready")
	for _, change := range []func(*ecsRentalMachine){func(x *ecsRentalMachine) { x.State = "starting" }, func(x *ecsRentalMachine) { x.Delivered = false }, func(x *ecsRentalMachine) { x.HardDeadline = now }, func(x *ecsRentalMachine) { x.DueAt = now }} {
		bad := m
		change(&bad)
		check(38, lease, bad, a, "compute_rental_not_ready")
	}
	for _, region := range []string{"", "cn-hangzhou", "cn-beijing", softwareZOSRegion} {
		bad := m
		bad.Cloud.Region = region
		check(38, lease, bad, a, "compute_software_region_unavailable")
	}
	badArgs := a
	badArgs.SoftwareID = "https://example.org"
	check(38, lease, m, badArgs, "compute_software_not_found")
	if calls != 0 {
		t.Fatal("invalid requests reached machine")
	}
	check(38, lease, m, a, "")
	check(38, lease, m, a, "compute_software_fetch_failed")
}

// Run the embedded downloader against deterministic TLS response doubles. Windows
// lacks flock, directory descriptors and alarm; only stub those OS primitives there.
func TestECSSoftwareDownload(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		python, err = exec.LookPath("python")
	}
	if err != nil {
		t.Skip("requires Python 3")
	}
	const fake = `import http.client, io, os, signal, sys, types
case = sys.argv.pop()
os.uname = lambda: types.SimpleNamespace(machine="x86_64")
if os.name == "nt":
    sys.modules["fcntl"] = types.SimpleNamespace(flock=lambda *_: None, LOCK_EX=1, LOCK_NB=2)
    signal.alarm = lambda _: None
    os.O_DIRECTORY, os.O_NOFOLLOW, os.O_NONBLOCK = -1, 0, 0
    original = os.open
    os.open = lambda path, flags, *args: 0 if flags == -1 else original(path, flags | os.O_BINARY, *args)
class Connection:
    def __init__(self, host, timeout):
        assert host == "example.invalid" and case != "cached"
    def request(self, method, path, headers):
        assert method == "GET" and path == "/obj?grant"
        resume = case in ("resume", "bad-range")
        assert headers == ({"Range":"bytes=3-"} if resume else {})
        self.status = 206 if resume else (302 if case == "redirect" else 200)
        self.headers = {"Content-Length":"3" if resume else "6", "Content-Range":"bytes 3-5/6" if case == "resume" else "bytes 2-4/6"}
        self.read = io.BytesIO({"short":b"abc", "bad":b"ABCDEF"}.get(case, b"def" if resume else b"abcdef")).read
    def getresponse(self): return self
    def getheader(self, key): return self.headers.get(key)
    def close(self): pass
http.client.HTTPSConnection = Connection
`
	target := filepath.Join(t.TempDir(), "archive.tar.xz")
	run := func(scenario, want string) {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), python, "-ISB", "-c", fake+softwareScript, target, "6", fmt.Sprintf("%x", sha256.Sum256([]byte("abcdef"))), "linux-x64", "10", scenario)
		cmd.Stdin = strings.NewReader("https://example.invalid/obj?grant")
		out, err := cmd.CombinedOutput()
		if (err == nil) != (want != "") || strings.TrimSpace(string(out)) != want {
			t.Fatalf("%s: %v %q", scenario, err, out)
		}
		data, err := os.ReadFile(target)
		if want == "" && !os.IsNotExist(err) || want != "" && string(data) != "abcdef" {
			t.Fatalf("unexpected published content: %s", scenario)
		}
	}
	run("redirect", "")
	run("bad", "")
	if _, err := os.Stat(target + ".part"); !os.IsNotExist(err) {
		t.Fatal("bad digest retained")
	}
	run("short", "")
	run("bad-range", "")
	run("resume", "downloaded")
	run("cached", "reused")
	if err := os.WriteFile(target, []byte("wrong!"), 0600); err != nil {
		t.Fatal(err)
	}
	run("full", "downloaded")
}
