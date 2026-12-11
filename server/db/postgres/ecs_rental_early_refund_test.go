package postgres

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestECSRentalUndeliveredHoldEligibility(t *testing.T) {
	const recovering = `{"provider":"aliyun","state":"recovering"}`
	const done = `{"provider":"aliyun","state":"done"}`
	for _, tt := range []struct {
		name, state, machines string
		count                 int
		charged               int64
		want                  bool
	}{
		{"recovering", store.ECSRentalReleasing, recovering, 1, 0, true},
		{"closed", store.ECSRentalFailed, done, 1, 0, true},
		{"all off delivery path", store.ECSRentalReleasing, recovering + "," + done, 2, 0, true},
		{"partial delivery", store.ECSRentalReleasing, recovering + `,{"provider":"aliyun","state":"done","delivered":true}`, 2, 0, false},
		{"can still deliver", store.ECSRentalReleasing, recovering + `,{"provider":"aliyun","state":"verified"}`, 2, 0, false},
		{"mixed provider", store.ECSRentalReleasing, recovering + `,{"provider":"ctyun","state":"releasing"}`, 2, 0, false},
		{"billable machine", store.ECSRentalReleasing, `{"provider":"aliyun","state":"done","charged_units":1}`, 1, 0, false},
		{"charged order", store.ECSRentalFailed, done, 1, 1, false},
		{"missing machine", store.ECSRentalReleasing, recovering, 2, 0, false},
		{"premature terminal", store.ECSRentalFailed, recovering, 1, 0, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := store.ECSRental{State: tt.state, ChargedUnits: tt.charged, Document: json.RawMessage(`{"machines":[` + tt.machines + `]}`)}
			if got := ecsRentalUndelivered(r, tt.count); got != tt.want {
				t.Fatalf("early refund eligibility = %t, want %t", got, tt.want)
			}
		})
	}
}

func TestPostgresECSRentalRefundsUndeliveredBeforeCleanup(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Microsecond)
	uid := createCreditTopupTestUser(t, db, "ecs-early-refund-buyer")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 100, "topup:ecs-early-refund")
	unit := store.ModelCreditUnitsPerCredit
	quote := store.ECSRental{ID: "ecs_early_refund", UID: uid, MaxUnits: 30 * unit,
		MachineCount: 1, CreatedAt: now, ExpiresAt: now.Add(time.Minute),
		Document: json.RawMessage(`{"machines":[{"provider":"aliyun","state":"creating"}]}`)}
	if err := db.CreateECSRentalQuote(ctx, quote); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ConfirmECSRental(ctx, uid, quote.ID, quote.MaxUnits, now); err != nil {
		t.Fatal(err)
	}
	assertBalance := func(want int64) {
		t.Helper()
		if got := computeTaskAccount(t, db, uid).PaidUnits; got != want*unit {
			t.Fatalf("paid balance = %d, want %d", got, want*unit)
		}
	}
	claim := func() *store.ECSRental {
		t.Helper()
		r, err := db.ClaimECSRental(ctx, now, time.Minute)
		if err != nil || r == nil || r.ID != quote.ID {
			t.Fatalf("claim = %+v, %v", r, err)
		}
		return r
	}
	assertBalance(70)
	rental := claim()
	rental.State = store.ECSRentalReleasing
	recovery := json.RawMessage(`{"machines":[{"provider":"aliyun","state":"recovering"}]}`)
	rental.Document = recovery
	invalid := store.ComputeTaskReceipt{ReceiptID: "ecs-refund-bad", Payload: json.RawMessage(`{`)}
	if err := db.SaveECSRental(ctx, *rental, now, []store.ComputeTaskReceipt{invalid}); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("invalid receipt returned %v", err)
	}
	assertBalance(70)
	if err := db.SaveECSRental(ctx, *rental, now, nil); err != nil {
		t.Fatal(err)
	}
	assertBalance(100)

	// Cleanup remains claimable. Simulate an older worker document codec that
	// serializes machine progress without the store-owned JSON receipt flag.
	rental = claim()
	var doc struct {
		HoldReleased bool `json:"undelivered_hold_released"`
	}
	if err := json.Unmarshal(rental.Document, &doc); err != nil || !doc.HoldReleased || rental.State != store.ECSRentalReleasing {
		t.Fatalf("hold release and live cleanup checkpoint were not committed together: %v", err)
	}
	rental.State = store.ECSRentalActive
	if err := db.SaveECSRental(ctx, *rental, now, nil); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("already-refunded rental became deliverable again: %v", err)
	}
	rental.State = store.ECSRentalReleasing
	rental.Document = recovery
	if err := db.SaveECSRental(ctx, *rental, now, nil); err != nil {
		t.Fatal(err)
	}
	assertBalance(100)

	rental = claim()
	rental.State = store.ECSRentalFailed
	rental.Document = json.RawMessage(`{"machines":[{"provider":"aliyun","state":"done"}]}`)
	if err := db.SaveECSRental(ctx, *rental, time.Time{}, nil); err != nil {
		t.Fatal(err)
	}
	assertBalance(100)
	var events int
	if err := db.db.QueryRowContext(ctx, `SELECT count(*) FROM model_credit_ledger_events
		WHERE uid=$1 AND request_id=$2 AND event_type='release'`, uid, "ecs-rental:"+quote.ID).Scan(&events); err != nil || events != 1 {
		t.Fatalf("release events = %d, err = %v", events, err)
	}
}
