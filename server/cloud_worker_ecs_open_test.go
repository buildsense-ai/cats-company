package server

import (
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type openECSFake struct {
	*ecsFake
	blocked  error
	failures int
}

func (f *openECSFake) CheckOpenECS(CloudWorkerLifecycle) error { return f.blocked }
func (f *openECSFake) RecordECSProbeFailure(CloudWorkerLifecycle) error {
	f.failures++
	return nil
}

func TestCloudWorkerECSOpen(t *testing.T) {
	d := t.TempDir()
	script := filepath.Join(d, "probe.sh")
	body := `#!/bin/sh
echo "$*" >> "$CALLS"
echo "$PROBE"
`
	if runtime.GOOS == "windows" {
		script += ".cmd"
		body = "@echo off\r\n>>\"%CALLS%\" echo %*\r\necho %PROBE%\r\n"
	}
	if err := os.WriteFile(script, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	calls := filepath.Join(d, "calls")
	t.Setenv("CALLS", calls)
	t.Setenv("PROBE", `{"expires_at":"2027-02-01T00:00:00Z","auto_renew":false,"instance_id":"i-open"}`)
	h, _ := newCloudWorkerTestHandlerCfg(CloudWorkerConfig{RenewScript: script})
	f := &openECSFake{ecsFake: &ecsFake{lifecycleSweepStub: &lifecycleSweepStub{}, state: types.ECSRenewal{Policy: "monthly"}}}
	h.credits = f
	l := CloudWorkerLifecycle{ID: 1, WorkerUID: 44, OwnerUID: 9, TenantName: "bot-open", BillingMode: "month", State: "active"}
	now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	if out := h.processECS(f, l, "monthly", now); out.Status != "unchanged" || f.state.Expires == nil || !f.state.Expires.Equal(now.AddDate(0, 1, 0)) {
		t.Fatalf("periodic: %+v", out)
	}
	f.state.Pending, f.state.Target = &now, &now
	f.state.Warning = "pending"
	if out := h.processECS(f, l, "monthly", now); out.Status != "review" {
		t.Fatalf("lost pending: %+v", out)
	}
	control := func(action, policy string, want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		h.handleECSControl(w, l, sharedCloudWorkerTermInput{WorkerUID: l.WorkerUID, Action: action, RenewalPolicy: policy, ConfirmCharge: true})
		if w.Code != want {
			t.Fatalf("%s: %d %s", action, w.Code, w.Body)
		}
		return w.Body.String()
	}
	if got := control("sync_provider_term", "", 200); !strings.Contains(got, "pending") || !strings.Contains(got, "2027-02-01") || !strings.Contains(got, `"provider_auto_renew":false`) {
		t.Fatal(got)
	}
	for _, policy := range []string{"monthly", "package", "off"} {
		control("set_renewal_policy", policy, 409)
	}
	f.state.Policy = "package"
	for _, source := range []string{"manual", "package"} {
		if out := h.processECS(f, l, source, now); out.Status != types.CloudWorkerRenewNotCovered {
			t.Fatal(out)
		}
	}
	if h.allowECSExpiry(f, l, now.AddDate(1, 0, 0)) {
		t.Fatal("allowed cleanup")
	}
	t.Setenv("PROBE", `{}`)
	control("sync_provider_term", "", 409)
	f.blocked = errors.New("external")
	control("sync_provider_term", "", 409)
	got, err := os.ReadFile(calls)
	if err != nil || strings.ReplaceAll(string(got), "\r\n", "\n") != strings.Repeat("--name bot-open --probe-only\n", 4) || f.claims != 0 || f.failures != 1 {
		t.Fatalf("calls=%q err=%v claims=%d failures=%d", got, err, f.claims, f.failures)
	}
}

func TestCloudWorkerECSManualAutoRenewSteadyState(t *testing.T) {
	d := t.TempDir()
	script := filepath.Join(d, "probe.sh")
	body := "#!/bin/sh\necho \"$PROBE\"\n"
	if runtime.GOOS == "windows" {
		script += ".cmd"
		body = "@echo off\r\necho %PROBE%\r\n"
	}
	if err := os.WriteFile(script, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	h, _ := newCloudWorkerTestHandlerCfg(CloudWorkerConfig{RenewScript: script})
	f := &openECSFake{ecsFake: &ecsFake{lifecycleSweepStub: &lifecycleSweepStub{}, state: types.ECSRenewal{Policy: "monthly"}}}
	h.credits = f
	l := CloudWorkerLifecycle{ID: 23, WorkerUID: 1611, OwnerUID: 1598, TenantName: "bot-manual", BillingMode: "month", State: "active"}
	now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	t.Setenv("PROBE", `{"expires_at":"2027-02-01T00:00:00Z","auto_renew":true,"instance_id":"i-manual"}`)
	if out := h.processECS(f, l, "monthly", now); out.Status != types.CloudWorkerRenewUnchanged {
		t.Fatalf("far manual auto-renew should be steady state: %+v", out)
	}
	if f.claims != 0 {
		t.Fatalf("manual auto-renew claimed a renewal: %d", f.claims)
	}
	t.Setenv("PROBE", `{"expires_at":"2027-01-05T00:00:00Z","auto_renew":true,"instance_id":"i-manual"}`)
	if out := h.processECS(f, l, "monthly", now); out.Status != "review" {
		t.Fatalf("near-expiry auto-renew must stay review: %+v", out)
	}
}
