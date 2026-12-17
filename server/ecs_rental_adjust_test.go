package server

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/internal/ctyunrental"
	"github.com/openchat/openchat/server/store"
)

func TestECSRentalTermReminderIdentity(t *testing.T) {
	now := time.Now().UTC()
	r := store.ECSRental{ID: "ecs_sample", State: store.ECSRentalActive}
	var receipts []store.ComputeTaskReceipt
	for rev := int64(0); rev <= 2; rev++ {
		doc := ecsRentalDocument{Machines: []ecsRentalMachine{{State: "ready", Delivered: true, TermRevision: rev,
			RemindAt: now, DueAt: now.Add(time.Minute), HardDeadline: now.Add(2 * time.Minute)}}}
		if rev < 2 {
			applyRentalDeadlines(r, &doc, now, now, &receipts)
			applyRentalDeadlines(r, &doc, now, now, &receipts)
		}
		applyRentalDeadlines(r, &doc, now.Add(time.Minute), now, &receipts)
	}
	want := []string{"expiring_soon_0", "expiring_0", "expiring_soon_0_r1", "expiring_0_r1", "expiring_0_r2"}
	if len(receipts) != len(want) {
		t.Fatalf("got %d reminders", len(receipts))
	}
	for i, suffix := range want {
		var msg MsgComputeTaskReceipt
		got := receipts[i]
		if json.Unmarshal(got.Payload, &msg) != nil || got.ReceiptID != "ecr_sample_"+suffix || msg.ReceiptID != got.ReceiptID || msg.Event != got.Status {
			t.Fatalf("unexpected reminder %s", got.Payload)
		}
	}
}

type ecsAdjustStore struct {
	store.ECSRentalStore
	calls int
	index int
	delta int
	units int64
	err   error
}

func (s *ecsAdjustStore) AdjustECSRental(_ context.Context, _ int64, _ string, index, delta int, units int64, now time.Time, revision int64) (*store.ECSRental, error) {
	s.calls++
	s.index, s.delta, s.units = index, delta, units
	if s.err != nil {
		return nil, s.err
	}
	doc := ecsRentalDocument{Machines: []ecsRentalMachine{{
		State: "ready", Delivered: true,
		DueAt:        now.Add(time.Duration(delta) * time.Second),
		HardDeadline: now.Add(time.Duration(delta+30) * time.Second),
		Spec:         ecsRentalMachineSpec{DurationSeconds: 600 + delta},
	}}}
	raw, err := json.Marshal(doc)
	if err != nil {
		return nil, err
	}
	return &store.ECSRental{ID: "ecs_" + strings.Repeat("d", 32), UID: 38, MaxUnits: 63_000_000 + units, Document: raw}, nil
}

func ecsAdjustTestRental(now time.Time) (store.ECSRental, ecsRentalDocument) {
	return store.ECSRental{ID: "ecs_" + strings.Repeat("d", 32), UID: 38, MaxUnits: 63_000_000},
		ecsRentalDocument{Machines: []ecsRentalMachine{{
			State: "ready", Delivered: true,
			DueAt:        now.Add(600 * time.Second),
			HardDeadline: now.Add(630 * time.Second),
			Spec:         ecsRentalMachineSpec{DurationSeconds: 600},
			Price:        ctyunrental.Price{HourlyUnits: 36_000_000, TrafficUnitsPerGB: 36_000_000},
		}}}
}

func TestECSRentalExtendReservesTheExtraTerm(t *testing.T) {
	now := time.Now().UTC()
	st := &ecsAdjustStore{}
	h := &ECSRentalHandler{store: st, cfg: ecsRentalConfig{AllAccounts: true, MaxDurationSeconds: 86400}}
	rental, doc := ecsAdjustTestRental(now)
	index := 0

	result, _, err := h.adjustTerm(context.Background(), rental, doc, ecsRentalArgs{Action: "extend", MachineIndex: &index, AdditionalSeconds: 1800}, now)
	if err != nil || result == nil || result.IsError {
		t.Fatalf("extend failed: %v %+v", err, result)
	}
	if st.calls != 1 || st.index != 0 {
		t.Fatalf("unexpected adjustment call: %+v", st)
	}
	if st.delta != 1800 || st.units != 18_000_000 {
		t.Fatalf("extend reserved %d units for %d seconds", st.units, st.delta)
	}
}

func TestECSRentalShortenMovesTheDeadlineWithoutReserving(t *testing.T) {
	now := time.Now().UTC()
	st := &ecsAdjustStore{}
	h := &ECSRentalHandler{store: st, cfg: ecsRentalConfig{AllAccounts: true, MaxDurationSeconds: 86400}}
	rental, doc := ecsAdjustTestRental(now)
	index := 0

	result, _, err := h.adjustTerm(context.Background(), rental, doc, ecsRentalArgs{Action: "shorten", MachineIndex: &index, RemainingSeconds: 120}, now)
	if err != nil || result == nil || result.IsError {
		t.Fatalf("shorten failed: %v %+v", err, result)
	}
	if st.delta != -480 || st.units != 0 {
		t.Fatalf("shorten moved %d seconds and reserved %d units", st.delta, st.units)
	}
}

func TestECSRentalShortenRejectsNonShrinkingRequests(t *testing.T) {
	now := time.Now().UTC()
	st := &ecsAdjustStore{}
	h := &ECSRentalHandler{store: st, cfg: ecsRentalConfig{AllAccounts: true, MaxDurationSeconds: 86400}}
	rental, doc := ecsAdjustTestRental(now)
	index := 0

	for _, tc := range []struct {
		name    string
		args    ecsRentalArgs
		wantErr string
	}{
		{"at the current remaining time", ecsRentalArgs{Action: "shorten", MachineIndex: &index, RemainingSeconds: 600}, "invalid_compute_rental"},
		{"too short to be useful", ecsRentalArgs{Action: "shorten", MachineIndex: &index, RemainingSeconds: 30}, "invalid_compute_rental"},
		{"missing machine", ecsRentalArgs{Action: "shorten", RemainingSeconds: 120}, "invalid_compute_rental"},
		{"extend past the cap", ecsRentalArgs{Action: "extend", MachineIndex: &index, AdditionalSeconds: 90000}, "invalid_compute_rental"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result, _, err := h.adjustTerm(context.Background(), rental, doc, tc.args, now)
			if err != nil || result == nil || !result.IsError {
				t.Fatalf("expected a tool error, got %+v %v", result, err)
			}
			text := result.Content[0].(*mcp.TextContent).Text
			if !strings.Contains(text, tc.wantErr) {
				t.Fatalf("error %q does not mention %q", text, tc.wantErr)
			}
		})
	}
	if st.calls != 0 {
		t.Fatalf("a rejected adjustment must not reach the store: %+v", st)
	}
}

func TestECSRentalAdjustRejectsUnreleasedMachines(t *testing.T) {
	now := time.Now().UTC()
	st := &ecsAdjustStore{}
	h := &ECSRentalHandler{store: st, cfg: ecsRentalConfig{AllAccounts: true, MaxDurationSeconds: 86400}}
	rental, doc := ecsAdjustTestRental(now)
	rental.ReleaseMask = 1
	index := 0

	result, _, err := h.adjustTerm(context.Background(), rental, doc, ecsRentalArgs{Action: "extend", MachineIndex: &index, AdditionalSeconds: 600}, now)
	if err != nil || result == nil || !result.IsError {
		t.Fatalf("a released machine must not be adjusted: %+v %v", result, err)
	}
	if st.calls != 0 {
		t.Fatal("a released machine reached the store")
	}
}
