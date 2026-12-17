package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestPostgresECSRentalCreateIntentRetainsAndFencesClaim(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Microsecond)
	uid := createCreditTopupTestUser(t, db, "ecs-create-intent")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 100, "topup:ecs-create-intent")
	quote := store.ECSRental{ID: "ecs_create_intent", UID: uid, MaxUnits: store.ModelCreditUnitsPerCredit,
		MachineCount: 2, CreatedAt: now, ExpiresAt: now.Add(time.Minute),
		Document: json.RawMessage(`{"machines":[{"state":"prepared"},{"state":"prepared"}]}`)}
	if err := db.CreateECSRentalQuote(ctx, quote); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ConfirmECSRental(ctx, uid, quote.ID, quote.MaxUnits, now); err != nil {
		t.Fatal(err)
	}
	rental, err := db.ClaimECSRental(ctx, now, time.Minute)
	if err != nil || rental == nil {
		t.Fatalf("claim = %+v, %v", rental, err)
	}
	intent := json.RawMessage(`{"state":"creating","create_uncertain":true}`)
	if err := db.SaveECSRentalCreateIntent(ctx, *rental, 0, intent); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveECSRentalCreateIntent(ctx, *rental, 0, intent); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("replayed create intent = %v", err)
	}
	if other, err := db.ClaimECSRental(ctx, now, time.Minute); err != nil || other != nil {
		t.Fatalf("checkpoint did not retain the claim: %+v, %v", other, err)
	}
	got, err := db.GetECSRental(ctx, uid, quote.ID)
	if err != nil || got == nil {
		t.Fatalf("read saved create intent: %+v, %v", got, err)
	}
	var document struct{ Machines []map[string]any }
	if err := json.Unmarshal(got.Document, &document); err != nil || len(document.Machines) != 2 ||
		document.Machines[0]["state"] != "creating" || document.Machines[1]["state"] != "prepared" {
		t.Fatalf("expected only the chosen machine to be saved: %s, %v", got.Document, err)
	}
	second := 1
	if _, err := db.RequestECSRentalRelease(ctx, uid, quote.ID, &second, now); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveECSRentalCreateIntent(ctx, *rental, second, intent); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("release must fence the pending create intent: %v", err)
	}
}

func TestPostgresECSRentalReleaseFencesCheckpointAndSettlement(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Microsecond)
	unit := store.ModelCreditUnitsPerCredit
	uid := createCreditTopupTestUser(t, db, "ecs-rental-buyer")
	bot := createCreditTopupTestUser(t, db, "ecs-rental-notify")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 100, "topup:ecs-rental")

	quote := store.ECSRental{ID: "ecs_rental_test", UID: uid, NotifyBotUID: bot, MaxUnits: 30 * unit,
		MachineCount: 32, CreatedAt: now, ExpiresAt: now.Add(time.Minute), Document: json.RawMessage(`{"phase":"planned"}`)}
	if err := db.CreateECSRentalQuote(ctx, quote); err != nil {
		t.Fatal(err)
	}
	for _, confirmedAt := range []time.Time{now, quote.ExpiresAt} {
		rental, err := db.ConfirmECSRental(ctx, uid, quote.ID, quote.MaxUnits, confirmedAt)
		if err != nil || rental == nil || rental.State != store.ECSRentalProvisioning || !rental.ConfirmedAt.Equal(now) {
			t.Fatalf("confirm/replay = %+v, %v", rental, err)
		}
	}
	assertBalance := func(want int64) {
		t.Helper()
		if got := computeTaskAccount(t, db, uid).PaidUnits; got != want*unit {
			t.Fatalf("paid balance = %d, want %d", got, want*unit)
		}
	}
	assertBalance(70)

	claim := func(at time.Time) *store.ECSRental {
		t.Helper()
		rental, err := db.ClaimECSRental(ctx, at, time.Minute)
		if err != nil || rental == nil || rental.ID != quote.ID || rental.LeaseID == "" {
			t.Fatalf("claim = %+v, %v", rental, err)
		}
		return rental
	}
	armed := claim(now)
	armed.Document = json.RawMessage(`{"phase":"armed","ciphertext":"opaque"}`)
	due := now.Add(time.Second)
	if err := db.SaveECSRental(ctx, *armed, due, nil); err != nil {
		t.Fatal(err)
	}
	if rental, err := db.ClaimECSRental(ctx, now, time.Minute); err != nil || rental != nil {
		t.Fatalf("claim before next phase = %+v, %v", rental, err)
	}
	stale := claim(due)
	var doc map[string]string
	if err := json.Unmarshal(stale.Document, &doc); err != nil || doc["phase"] != "armed" || doc["ciphertext"] != "opaque" || stale.LeaseID == armed.LeaseID {
		t.Fatalf("checkpoint was not restored under a fresh lease: %v, %v", doc, err)
	}
	lastMachine := 31
	mask := uint64(1) << lastMachine
	if r, err := db.RequestECSRentalRelease(ctx, uid, quote.ID, &lastMachine, due); err != nil || r == nil || r.ReleaseMask != mask {
		t.Fatalf("release during claim = %+v, %v", r, err)
	}
	stale.State = store.ECSRentalActive
	stale.Document = json.RawMessage(`{"phase":"delivered"}`)
	ready := store.ComputeTaskReceipt{ReceiptID: "ecs-test-ready", Status: "ready", Payload: json.RawMessage(`{}`)}
	if err := db.SaveECSRental(ctx, *stale, due, []store.ComputeTaskReceipt{ready}); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("stale checkpoint returned %v", err)
	}
	if receipts, err := db.ListUndeliveredECSRentalReceipts(ctx, 10); err != nil || len(receipts) != 0 {
		t.Fatalf("stale checkpoint exposed receipts: %+v, %v", receipts, err)
	}

	current := claim(due)
	if current.State != store.ECSRentalProvisioning || current.ReleaseMask != mask || current.LeaseID == stale.LeaseID {
		t.Fatalf("reclaimed rental = %+v", current)
	}
	current.State = store.ECSRentalFailed
	failed := store.ComputeTaskReceipt{ReceiptID: "ecs-test-failed", CallerUID: bot, NotifyBotUID: uid,
		QuoteID: "different-rental", Status: store.ECSRentalFailed, Payload: json.RawMessage(`{}`)}
	invalid := store.ComputeTaskReceipt{ReceiptID: "ecs-test-invalid", Payload: json.RawMessage(`{`)}
	if err := db.SaveECSRental(ctx, *current, time.Time{}, []store.ComputeTaskReceipt{failed, invalid}); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("terminal checkpoint with invalid receipt returned %v", err)
	}
	assertBalance(70)
	if receipts, err := db.ListUndeliveredECSRentalReceipts(ctx, 10); err != nil || len(receipts) != 0 {
		t.Fatalf("rolled-back transaction exposed receipts: %+v, %v", receipts, err)
	}
	cleanup := store.ComputeTaskReceipt{ReceiptID: "ecs-test-cleanup", Status: "reclaimed", Payload: json.RawMessage(`{}`)}
	if err := db.SaveECSRental(ctx, *current, time.Time{}, []store.ComputeTaskReceipt{failed, cleanup}); err != nil {
		t.Fatal(err)
	}
	assertBalance(100)
	if r, err := db.GetECSRental(ctx, uid, quote.ID); err != nil || r == nil || r.State != store.ECSRentalFailed || r.ChargedUnits != 0 || r.ReleaseMask != mask {
		t.Fatalf("terminal rental = %+v, %v", r, err)
	}
	receipts, err := db.ListUndeliveredECSRentalReceipts(ctx, 10)
	if err != nil || len(receipts) != 2 {
		t.Fatalf("terminal receipts = %+v, %v", receipts, err)
	}
	for _, receipt := range receipts {
		if receipt.CallerUID != uid || receipt.NotifyBotUID != bot || receipt.QuoteID != quote.ID {
			t.Fatalf("receipt was not bound to the rental: %+v", receipt)
		}
	}
	if err := db.TouchECSRentalReceiptDelivery(ctx, failed.ReceiptID); err != nil {
		t.Fatal(err)
	}
	if err := db.MarkECSRentalReceiptDelivered(ctx, cleanup.ReceiptID); err != nil {
		t.Fatal(err)
	}
	if pending, err := db.ListUndeliveredECSRentalReceipts(ctx, 10); err != nil || len(pending) != 0 {
		t.Fatalf("unexpected immediate retry: %+v, %v", pending, err)
	}
	if _, err := db.db.ExecContext(ctx, `UPDATE ecs_rental_receipts SET next_attempt_at=now() WHERE receipt_id=$1`, failed.ReceiptID); err != nil {
		t.Fatal(err)
	}
	receipts, err = db.ListUndeliveredECSRentalReceipts(ctx, 10)
	if err != nil || len(receipts) != 1 || receipts[0].ReceiptID != failed.ReceiptID || receipts[0].DeliveryAttempts != 1 {
		t.Fatalf("pending receipt after delivery = %+v, %v", receipts, err)
	}
}

func TestPostgresECSRentalSkipsLockedClaimsAndCapsSettlement(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	uid := createCreditTopupTestUser(t, db, "ecs-rental-cap-buyer")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 100, "topup:ecs-rental-cap")
	unit := store.ModelCreditUnitsPerCredit
	now := time.Now().UTC().Truncate(time.Microsecond)
	past := now.Add(-time.Minute)
	quote := store.ECSRental{UID: uid, MaxUnits: 30 * unit, MachineCount: 1, CreatedAt: past,
		ExpiresAt: now.Add(time.Minute), Document: json.RawMessage(`{}`)}
	for _, id := range []string{"ecs_locked", "ecs_runnable"} {
		quote.ID = id
		if err := db.CreateECSRentalQuote(ctx, quote); err != nil {
			t.Fatal(err)
		}
		if _, err := db.ConfirmECSRental(ctx, uid, id, quote.MaxUnits, past); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := db.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `SELECT id FROM ecs_rentals WHERE id = 'ecs_locked' FOR UPDATE`); err != nil {
		t.Fatal(err)
	}
	expired, err := db.ClaimECSRental(ctx, past, time.Second)
	if err != nil || expired == nil || expired.ID != quote.ID {
		t.Fatalf("claim with locked first rental = %+v, %v", expired, err)
	}
	expired.State = store.ECSRentalSettled
	expired.ChargedUnits = quote.MaxUnits + unit
	if err := db.SaveECSRental(ctx, *expired, time.Time{}, nil); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("expired claim save returned %v", err)
	}
	current, err := db.ClaimECSRental(ctx, now, time.Minute)
	if err != nil || current == nil || current.ID != quote.ID || current.LeaseID == expired.LeaseID {
		t.Fatalf("claim after expiry = %+v, %v", current, err)
	}
	current.State = expired.State
	current.ChargedUnits = expired.ChargedUnits
	if err := db.SaveECSRental(ctx, *current, time.Time{}, nil); err != nil {
		t.Fatal(err)
	}
	settled, err := db.GetECSRental(ctx, uid, quote.ID)
	if err != nil || settled == nil || settled.State != store.ECSRentalSettled || settled.ChargedUnits != quote.MaxUnits {
		t.Fatalf("capped settlement = %+v, %v", settled, err)
	}
	if got := computeTaskAccount(t, db, uid).PaidUnits; got != 40*unit {
		t.Fatalf("balance after both reservations and capped settlement = %d, want %d", got, 40*unit)
	}
}

// TestPostgresECSRentalAdjustAllowsUnclaimedRental covers the state a rental is
// in before any worker claims it: lease_id empty and lease_expires_at NULL.
func TestPostgresECSRentalAdjustAllowsUnclaimedRental(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Microsecond)
	uid := createCreditTopupTestUser(t, db, "ecs-adjust-unclaimed")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 1000, "topup:ecs-adjust-unclaimed")

	due := now.Add(10 * time.Minute).Format(time.RFC3339Nano)
	hard := now.Add(11 * time.Minute).Format(time.RFC3339Nano)
	document := json.RawMessage(`{"machines":[{"state":"ready","delivered":true,"due_at":"` + due +
		`","hard_deadline":"` + hard + `","spec":{"duration_seconds":600},"max_units":10000000}]}`)
	quote := store.ECSRental{ID: "ecs_adjust_unclaimed", UID: uid, MaxUnits: 10_000_000,
		MachineCount: 1, CreatedAt: now, ExpiresAt: now.Add(time.Minute), Document: document}
	if err := db.CreateECSRentalQuote(ctx, quote); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ConfirmECSRental(ctx, uid, quote.ID, quote.MaxUnits, now); err != nil {
		t.Fatal(err)
	}

	adjusted, err := db.AdjustECSRental(ctx, uid, quote.ID, 0, 600, 6_666_667, now, 0)
	if err != nil {
		t.Fatalf("adjust on an unclaimed rental = %v", err)
	}
	if adjusted.MaxUnits != 16_666_667 {
		t.Fatalf("max units after extend = %d", adjusted.MaxUnits)
	}
	var decoded struct {
		Machines []struct {
			Spec struct {
				DurationSeconds int `json:"duration_seconds"`
			} `json:"spec"`
		} `json:"machines"`
	}
	if err := json.Unmarshal(adjusted.Document, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Machines[0].Spec.DurationSeconds != 1200 {
		t.Fatalf("duration after extend = %d", decoded.Machines[0].Spec.DurationSeconds)
	}
}

func TestPostgresECSRentalRemovesOnlyStaleQuotes(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Microsecond)
	uid := createCreditTopupTestUser(t, db, "ecs-expire-quotes")
	document := json.RawMessage(`{"machines":[{"state":"planned"}]}`)

	stale := store.ECSRental{ID: "ecs_expire_stale", UID: uid, MaxUnits: 10_000_000, MachineCount: 1,
		CreatedAt: now.Add(-time.Hour), ExpiresAt: now.Add(-time.Minute), Document: document}
	fresh := store.ECSRental{ID: "ecs_expire_fresh", UID: uid, MaxUnits: 10_000_000, MachineCount: 1,
		CreatedAt: now, ExpiresAt: now.Add(time.Minute), Document: document}
	for _, quote := range []store.ECSRental{stale, fresh} {
		if err := db.CreateECSRentalQuote(ctx, quote); err != nil {
			t.Fatal(err)
		}
	}

	deleted, err := db.DeleteExpiredECSRentalQuotes(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if deleted != 1 {
		t.Fatalf("deleted = %d, want 1", deleted)
	}
	if gone, err := db.GetECSRental(ctx, uid, stale.ID); err == nil && gone != nil {
		t.Fatalf("stale quote was not removed: %+v", gone)
	}
	got, err := db.GetECSRental(ctx, uid, fresh.ID)
	if err != nil || got.State != store.ECSRentalQuoted {
		t.Fatalf("fresh quote = %+v, %v", got, err)
	}
	if _, err := db.ConfirmECSRental(ctx, uid, stale.ID, stale.MaxUnits, now); err == nil {
		t.Fatal("a removed quote must not be confirmable")
	}
}
