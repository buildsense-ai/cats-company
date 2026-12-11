package server

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func reserveTestMachine(hourly, egress int64, seconds int, budget, maximum int64) ecsRentalMachine {
	m := ecsRentalMachine{MaxUnits: maximum, State: "planned"}
	m.Price.HourlyUnits = hourly
	m.Price.TrafficUnitsPerGB = egress
	m.Spec.DurationSeconds = seconds
	m.Spec.EgressBudgetGB = budget
	return m
}

func TestECSRentalQuoteReserveBreakdown(t *testing.T) {
	l20 := reserveTestMachine(1462510400, 80000000, 180, 1, 409064840)
	// Rounding the three time components independently would cost 3 units,
	// even though the original quote charges only 1 unit for combined compute.
	rounding := reserveTestMachine(1, 1, 60, 2, 3)
	doc := ecsRentalDocument{GraceSeconds: 30, Machines: []ecsRentalMachine{l20, rounding}}
	r := store.ECSRental{State: store.ECSRentalQuoted, MaxUnits: 409064843}
	view := rentalView(r, doc, time.Time{})
	machines := view["machines"].([]map[string]any)
	wantL20 := ecsRentalReserveBreakdown{RentalUnits: 73125520, StartupUnits: 243751734, GraceUnits: 12187586, EgressUnits: 80000000}
	wantRounding := ecsRentalReserveBreakdown{RentalUnits: 1, EgressUnits: 2}
	if machines[0]["reserve_breakdown"] != wantL20 || machines[1]["reserve_breakdown"] != wantRounding {
		t.Fatalf("unexpected per-machine amounts: %+v, %+v", machines[0]["reserve_breakdown"], machines[1]["reserve_breakdown"])
	}
	if view["max_units"] != r.MaxUnits || wantL20.total() != l20.MaxUnits || wantRounding.total() != rounding.MaxUnits {
		t.Fatal("breakdown does not reconcile to the original quoted amounts")
	}
	got, err := json.Marshal(view["reserve_breakdown"])
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"rental_units":73125521,"startup_units":243751734,"grace_units":12187586,"egress_units":80000002}`
	if string(got) != want {
		t.Fatalf("whole-order breakdown = %s; want %s", got, want)
	}
}

func TestECSRentalQuoteReserveBreakdownOmitsInconsistentOrFinalAmounts(t *testing.T) {
	m := reserveTestMachine(3600, 2, 60, 1, 692)
	doc := ecsRentalDocument{GraceSeconds: 30, Machines: []ecsRentalMachine{m}}
	r := store.ECSRental{State: store.ECSRentalQuoted, MaxUnits: m.MaxUnits}
	for _, state := range []string{store.ECSRentalProvisioning, store.ECSRentalActive, store.ECSRentalSettled} {
		r.State = state
		view := rentalView(r, doc, time.Time{})
		if view["reserve_breakdown"] != nil || view["machines"].([]map[string]any)[0]["reserve_breakdown"] != nil {
			t.Fatalf("quote-only breakdown shown for %s", state)
		}
	}
	r.State = store.ECSRentalQuoted
	r.MaxUnits++
	if view := rentalView(r, doc, time.Time{}); view["reserve_breakdown"] != nil {
		t.Fatal("whole-order breakdown shown despite a mismatched maximum")
	}
	doc.Machines[0].MaxUnits++
	view := rentalView(r, doc, time.Time{})
	if view["reserve_breakdown"] != nil || view["machines"].([]map[string]any)[0]["reserve_breakdown"] != nil {
		t.Fatal("unreconciled legacy machine amount shown as a quote breakdown")
	}
}
