package server

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type ecsFake struct {
	ecsStore
	*lifecycleSweepStub
	state  types.ECSRenewal
	claims int
}

func (f *ecsFake) RecordECSProbeFailure(CloudWorkerLifecycle) error { return nil }
func (f *ecsFake) ECSState(int64) (types.ECSRenewal, error)         { return f.state, nil }
func (f *ecsFake) SaveECS(_ CloudWorkerLifecycle, p types.ECSProbe) error {
	f.state.Expires = &p.Expires
	return nil
}
func (f *ecsFake) ClaimECS(_ CloudWorkerLifecycle, _ string, p types.ECSProbe) error {
	f.claims++
	f.state.Pending = &p.Expires
	return nil
}

func TestCloudWorkerECSFence(t *testing.T) {
	d := t.TempDir()
	script := filepath.Join(d, "renew.sh")
	body := `#!/bin/sh
if [ "$3" = --probe-only ]; then
 if [ -f "$FLAG" ]; then echo "$AFTER"; else echo "$BEFORE"; fi
elif [ "$3 $4 $5 $6 $7 $8" = '--cycle-count 1 --expected-provider-expiry 2026-12-10T00:00:00Z --expected-instance-id i' ]; then
 touch "$FLAG"; exit 1
else exit 2; fi
`
	if runtime.GOOS == "windows" {
		script += ".cmd"
		body = `@echo off
if "%3"=="--probe-only" goto probe
if not "%3 %4 %5 %6 %7 %8"=="--cycle-count 1 --expected-provider-expiry 2026-12-10T00:00:00Z --expected-instance-id i" exit /b 2
echo charged>"%FLAG%"
exit /b 1
:probe
if exist "%FLAG%" (echo %AFTER%) else (echo %BEFORE%)
`
	}
	if err := os.WriteFile(script, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	h, _ := newCloudWorkerTestHandlerCfg(CloudWorkerConfig{RenewScript: script})
	h.scriptTimeout = 5 * time.Second
	end := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	l := CloudWorkerLifecycle{ID: 1, TenantName: "bot-test", WorkerUID: 44, OwnerUID: 9, BillingMode: "month", PackageExpiresAt: end}
	const old = `{"expires_at":"2026-12-10T00:00:00Z","auto_renew":false,"instance_id":"i"}`
	const paid = `{"expires_at":"2027-01-10T00:00:00Z","auto_renew":false,"instance_id":"i"}`
	for _, tc := range []struct {
		name, policy, source, before, after, status string
		days, claims                                int
	}{
		{"paid pending", "monthly", "monthly", paid, paid, "unchanged", -10, 0},
		{"off", "off", "monthly", old, old, "unchanged", 3, 0},
		{"outside", "monthly", "monthly", old, old, "unchanged", 8, 0},
		{"separate", "monthly", "package", old, old, "not_covered", 3, 0},
		{"unverified", "monthly", "monthly", `{}`, old, "review", 3, 0},
		{"native", "monthly", "monthly", `{"expires_at":"2026-12-10T00:00:00Z","auto_renew":true,"instance_id":"i"}`, old, "review", 3, 0},
		{"timeout", "monthly", "monthly", old, old, "review", 3, 1},
		{"confirmed despite timeout", "monthly", "monthly", old, paid, "applied", 7, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("FLAG", filepath.Join(t.TempDir(), "flag"))
			t.Setenv("BEFORE", tc.before)
			t.Setenv("AFTER", tc.after)
			f := &ecsFake{state: types.ECSRenewal{Policy: tc.policy}}
			now := end.AddDate(0, 0, -tc.days)
			if h.allowECSExpiry(f, l, now) {
				t.Fatal("unsafe expiry")
			}
			out := h.processECS(f, l, tc.source, now)
			if out.Status != tc.status || f.claims != tc.claims {
				t.Fatalf("out=%+v claims=%d", out, f.claims)
			}
			if tc.claims == 1 {
				h.processECS(f, l, tc.source, now)
				if f.claims != 1 {
					t.Fatal("repeated purchase")
				}
			}
		})
	}
	h.credits = &ecsFake{lifecycleSweepStub: &lifecycleSweepStub{}}
	for _, uid := range []int64{9, 44} {
		w := httptest.NewRecorder()
		h.handleECSControl(w, l, sharedCloudWorkerTermInput{WorkerUID: uid, Action: "set_renewal_policy", RenewalPolicy: "monthly", ConfirmCharge: uid == 9})
		if w.Code != 409 {
			t.Fatal(w.Code)
		}
	}
}
