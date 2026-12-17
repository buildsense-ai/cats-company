package server

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/internal/rental"
	"github.com/openchat/openchat/server/store"
)

type trafficQuoteCloud struct {
	ecsNATQuoteCloud
	enabled bool
}

func (c *trafficQuoteCloud) TrafficMeteringEnabled() bool { return c.enabled }

type trafficQuoteStore struct {
	store.ECSRentalStore
	quote store.ECSRental
}

func (s *trafficQuoteStore) CreateECSRentalQuote(_ context.Context, r store.ECSRental) error {
	s.quote = r
	return nil
}

func (s *trafficQuoteStore) GetECSRental(context.Context, int64, string) (*store.ECSRental, error) {
	return &s.quote, nil
}

func TestECSTrafficPreviewQuoteAndStatus(t *testing.T) {
	cloud := &trafficQuoteCloud{ecsNATQuoteCloud: ecsNATQuoteCloud{price: rental.Price{HourlyUnits: 36_000_000, TrafficUnitsPerGB: 80_000_000}}}
	st := &trafficQuoteStore{}
	h := ECSRentalHandler{clouds: map[string]ecsCloud{"aliyun": cloud}, store: st, cfg: ecsRentalConfig{AllAccounts: true, MaxMachines: 1, MaxDurationSeconds: 3600}}
	check := func(action, want string) {
		t.Helper()
		args := ecsRentalArgs{Action: action, Provider: "aliyun", QuoteID: st.quote.ID, Rental: json.RawMessage(`{"machines":[{"bandwidth_mbps":10,"duration_seconds":300,"egress_budget_gb":1}]}`)}
		result, raw, err := h.call(t.Context(), 42, 0, args)
		if err != nil || result == nil || result.IsError || !strings.Contains(result.Content[0].(*mcp.TextContent).Text, "无法自动执行") {
			t.Fatalf("%s: missing warning %v %v", action, result, err)
		}
		view := raw.(map[string]any)
		m := view["machines"].([]map[string]any)[0]
		if m["egress_metering"] != want || m["egress_budget_enforced"] != false || m["observed_egress_bytes"] != nil || m["estimated_egress_units"] != nil {
			t.Fatalf("%s: unexpected traffic state %+v", action, m)
		}
		if view["reserve_breakdown"].(ecsRentalReserveBreakdown).EgressUnits != 80_000_000 || view["max_units"] != int64(89_000_000) {
			t.Fatalf("%s changed held amount: %+v", action, view)
		}
	}
	check("preview", "disabled")
	check("quote", "disabled")
	check("status", "disabled")
	cloud.enabled = true
	check("status", "pending")
}

func TestECSTrafficVerifiedPrefixAndBudget(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	enabled := true
	m := ecsRentalMachine{Provider: "aliyun", State: "ready", ReadyAt: now.Add(-10 * time.Minute), trafficEnabled: &enabled,
		Spec: ecsRentalMachineSpec{EgressBudgetGB: 1}, LastTrafficBytes: 2_000_000_000, Cloud: rental.Machine{ID: "i-test", PublicIPAttached: true}}
	if m.billableTrafficBytes() != 0 || m.trafficBudgetReached() {
		t.Fatal("legacy bytes counted as verified")
	}
	if !m.recordTraffic(rental.TrafficUsage{BudgetBytes: 1_000_000_000, Incomplete: true}, nil, now) || !m.trafficBudgetReached() || m.billableTrafficBytes() != 0 {
		t.Fatal("missing first minute should not hide later verified usage or charge it")
	}
	m.TrafficBudgetBytes = 0
	good := rental.TrafficUsage{Bytes: 250_000_000, Through: now.Add(-time.Minute)}
	if !m.recordTraffic(good, nil, now) || m.trafficBudgetReached() || m.billableTrafficBytes() != good.Bytes {
		t.Fatal("verified snapshot did not replace legacy bytes")
	}
	if status, _ := m.trafficStatus(now); status != "monitoring" {
		t.Fatalf("healthy traffic marked %s", status)
	}
	if status, _ := m.trafficStatus(now.Add(4 * time.Minute)); status != "incomplete" {
		t.Fatalf("stale traffic marked %s", status)
	}
	if m.recordTraffic(rental.TrafficUsage{}, context.DeadlineExceeded, now) || !m.TrafficIncomplete || m.billableTrafficBytes() != good.Bytes {
		t.Fatal("query failure hid evidence or failed to mark degradation")
	}
	gap := rental.TrafficUsage{Bytes: good.Bytes, Through: good.Through, BudgetBytes: 1_000_000_000, Incomplete: true}
	if !m.recordTraffic(gap, nil, now) || !m.trafficBudgetReached() || m.billableTrafficBytes() != good.Bytes {
		t.Fatal("usage beyond a gap must protect budget without entering settlement")
	}
	m.ReleasedAt = now
	m.TrafficThrough = now.Add(time.Minute)
	if m.billableTrafficBytes() != 0 {
		t.Fatal("out-of-term traffic accepted")
	}
}

func TestECSTrafficSharedNATUnchanged(t *testing.T) {
	m := ecsRentalMachine{Provider: "ctyun", Price: rental.Price{SharedNAT: true}, Cloud: rental.Machine{Internal: true}}
	doc := ecsRentalDocument{Machines: []ecsRentalMachine{m}}
	view := rentalView(store.ECSRental{}, doc, time.Now())["machines"].([]map[string]any)[0]
	if view["egress_billing"] != "shared_nat" || view["egress_metering"] != nil || trafficNotice(doc, time.Now()) != "" {
		t.Fatalf("unexpected NAT change %+v", view)
	}
}

func TestECSTrafficAliyunReclamationAndSettlement(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	for _, tc := range []struct {
		name  string
		usage rental.TrafficUsage
		want  int64
	}{
		{"continuous", rental.TrafficUsage{Bytes: 1_000_000_000, Through: now.Add(-time.Minute)}, 86_000_000},
		{"gap", rental.TrafficUsage{Bytes: 250_000_000, Through: now.Add(-5 * time.Minute), BudgetBytes: 1_000_000_000, Incomplete: true}, 26_000_000},
		{"no_prefix", rental.TrafficUsage{BudgetBytes: 1_000_000_000, Incomplete: true}, 6_000_000},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cloud := &ecsLifecycleCloud{traffic: tc.usage}
			h := ECSRentalHandler{clouds: map[string]ecsCloud{"aliyun": cloud}}
			m := ecsRentalMachine{Provider: "aliyun", Delivered: true, State: "ready", ReadyAt: now.Add(-10 * time.Minute),
				Spec: ecsRentalMachineSpec{EgressBudgetGB: 1}, Cloud: rental.Machine{ID: "i-test", PublicIPAttached: true},
				Price: rental.Price{HourlyUnits: 36_000_000, TrafficUnitsPerGB: 80_000_000}, MaxUnits: 100_000_000,
				LastTrafficBytes: 2_000_000_000, Ciphertext: "test"}
			h.advanceMachine(t.Context(), 1, &m, now)
			if m.State != "releasing" || m.Ciphertext != "" || !m.NextCheck.Equal(now) {
				t.Fatalf("budget did not trigger reclamation: %+v", m)
			}
			m.State, m.ReleasedAt = "awaiting_bill", now
			h.advanceMachine(t.Context(), 1, &m, now)
			if !m.Billed || m.ChargedUnits != tc.want {
				t.Fatalf("settlement charged %d, want %d", m.ChargedUnits, tc.want)
			}
		})
	}
}
