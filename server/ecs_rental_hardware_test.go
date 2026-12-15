package server

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
	"github.com/openchat/openchat/server/store"
)

type ecsHardwareCloud struct {
	ecsNATQuoteCloud
	calls [][]string
	hw    rental.Hardware
}

func (c *ecsHardwareCloud) QuoteHardware(_ context.Context, names []string) map[string]rental.Hardware {
	c.calls = append(c.calls, names)
	return map[string]rental.Hardware{"same1": c.hw}
}

func TestECSRentalHardwareSnapshot(t *testing.T) {
	base := ecsNATQuoteCloud{price: rental.Price{HourlyUnits: 35_200_000, SharedNAT: true}}
	cpu := &ecsHardwareCloud{ecsNATQuoteCloud: base, hw: rental.Hardware{VCPU: 4, MemoryGiB: 16, GPUCount: new(0)}}
	gpu := &ecsHardwareCloud{ecsNATQuoteCloud: base, hw: rental.Hardware{VCPU: 8, MemoryGiB: 30.5, GPUCount: new(2), GPUType: "A10", GPUMemoryGiB: 24}}
	h := ECSRentalHandler{cloud: cpu, clouds: map[string]ecsCloud{"aliyun": gpu}, cfg: ecsRentalConfig{AllAccounts: true, MaxMachines: 4, MaxDurationSeconds: 3600, GraceSeconds: 30}}
	spec := ecsRentalMachineSpec{Spec: rental.Spec{FlavorName: "same1", BandwidthMbps: 10}, DurationSeconds: 1200, EgressBudgetGB: 1}
	other, missing := spec, spec
	other.Provider, missing.FlavorName = "aliyun", "unknown1"
	req := ecsRentalRequest{Machines: []ecsRentalMachineSpec{spec, other, other, missing}}
	r, doc, err := h.quote(t.Context(), 7, 0, req, time.Now())
	if err != nil || r.MaxUnits != 4*17_893_334 {
		t.Fatalf("max units %v, err=%v", r.MaxUnits, err)
	}
	if len(gpu.calls) != 1 || !slices.Equal(gpu.calls[0], []string{"same1"}) || len(cpu.calls) != 1 {
		t.Fatalf("unexpected lookups: %v %v", gpu.calls, cpu.calls)
	}
	check := func(view map[string]any) {
		t.Helper()
		rows := view["machines"].([]map[string]any)
		for i, want := range []rental.Hardware{cpu.hw, gpu.hw, gpu.hw} {
			got, _ := json.Marshal(rows[i]["hardware"])
			expected, _ := json.Marshal(want)
			if string(got) != string(expected) {
				t.Fatalf("machine %d: got %s want %s", i, got, expected)
			}
		}
		if _, ok := rows[3]["hardware"]; ok {
			t.Fatal("unknown flavor inherited hardware")
		}
	}
	check(rentalView(r, doc, time.Now()))
	var stored ecsRentalDocument
	if err := json.Unmarshal(r.Document, &stored); err != nil {
		t.Fatal(err)
	}
	r.State = store.ECSRentalActive
	check(rentalView(r, stored, time.Now()))
	raw, _ := json.Marshal(req)
	msg, view, err := h.call(t.Context(), 7, 0, ecsRentalArgs{Action: "preview", Rental: raw})
	if err != nil || msg.IsError {
		t.Fatalf("preview failed: %v %v", msg, err)
	}
	check(view.(map[string]any))
}
