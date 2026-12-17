package postgres

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

const (
	termBase  = 49_666_667
	termExtra = 6_666_667
)

func confirmedTermRental(t *testing.T, db *Adapter, now time.Time, monthly int64) store.ECSRental {
	t.Helper()
	uid := createCreditTopupTestUser(t, db, "ecs-term")
	if monthly > 0 {
		grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketMonthly, monthly, "monthly:ecs-term")
	}
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 100, "paid:ecs-term")
	q := store.ECSRental{ID: "ecs_term", UID: uid, MaxUnits: termBase, MachineCount: 1, CreatedAt: now, ExpiresAt: now.Add(time.Minute),
		Document: json.RawMessage(fmt.Sprintf(`{"machines":[{"state":"ready","delivered":true,"due_at":%q,"hard_deadline":%q,"early_reminded":true,"reminded":true,"spec":{"duration_seconds":600,"remind_before_expiry_seconds":120},"max_units":%d}]}`,
			now.Add(10*time.Minute).Format(time.RFC3339Nano), now.Add(11*time.Minute).Format(time.RFC3339Nano), termBase))}
	if err := db.CreateECSRentalQuote(t.Context(), q); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ConfirmECSRental(t.Context(), uid, q.ID, q.MaxUnits, now); err != nil {
		t.Fatal(err)
	}
	return q
}

func claimTermRental(t *testing.T, db *Adapter, now time.Time) *store.ECSRental {
	t.Helper()
	r, err := db.ClaimECSRental(t.Context(), now, time.Minute)
	if err != nil || r == nil {
		t.Fatalf("claim: %v, %v", r, err)
	}
	return r
}

func TestPostgresECSRentalLegacyExtensionSettlement(t *testing.T) {
	for _, charge := range []int64{0, 1_000_000, 51_000_000, termBase + termExtra} {
		t.Run(fmt.Sprint(charge), func(t *testing.T) {
			db := newComputeTaskTestAdapter(t)
			ctx, now := t.Context(), time.Now().UTC().Truncate(time.Microsecond)
			q := confirmedTermRental(t, db, now, 0)
			// Write an authentic duration-keyed reservation, as made before term revisions.
			tx, err := db.db.BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			base := "ecs-rental:" + q.ID
			extra := base + ":extend:0:1200"
			if err := reservePrepaidResourceCredits(ctx, tx, prepaidResourceHold{Label: "extension", UID: q.UID, RequestID: extra, Units: termExtra}, now); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.ExecContext(ctx, `UPDATE ecs_rentals SET state='awaiting_bill', max_units=max_units+$1, document='{"machines":[{"state":"awaiting_bill","delivered":true}]}' WHERE id=$2`, termExtra, q.ID); err != nil {
				t.Fatal(err)
			}
			if err := tx.Commit(); err != nil {
				t.Fatal(err)
			}
			r := claimTermRental(t, db, now)
			r.State, r.ChargedUnits = store.ECSRentalSettled, charge
			if err := db.SaveECSRental(ctx, *r, time.Time{}, nil); err != nil {
				t.Fatal(err)
			}
			if err := db.SaveECSRental(ctx, *r, time.Time{}, nil); !errors.Is(err, store.ErrComputeTaskConflict) {
				t.Fatalf("stale replay: %v", err)
			}
			if got := computeTaskAccount(t, db, q.UID).PaidUnits; got != 100_000_000-charge {
				t.Fatalf("paid=%d", got)
			}
			for key, reserved := range map[string]int64{base: termBase, extra: termExtra} {
				var used, returned int64
				if err := db.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(units) FILTER (WHERE event_type='settle'),0), COALESCE(SUM(units) FILTER (WHERE event_type='release'),0) FROM model_credit_ledger_events WHERE uid=$1 AND request_id=$2`, q.UID, key).Scan(&used, &returned); err != nil {
					t.Fatal(err)
				}
				want := min(charge, int64(termBase))
				if key == extra {
					want = charge - want
				}
				if used != want || used+returned != reserved {
					t.Fatalf("%s: used=%d returned=%d", key, used, returned)
				}
			}
			if next, err := db.ClaimECSRental(ctx, now.Add(time.Hour), time.Minute); err != nil || next != nil {
				t.Fatalf("terminal rental reclaimed: %v %v", next, err)
			}
		})
	}
}

func TestPostgresECSRentalConcurrentTermRetry(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx, now := t.Context(), time.Now().UTC().Truncate(time.Microsecond)
	q := confirmedTermRental(t, db, now, 52)
	r := claimTermRental(t, db, now)
	r.State = store.ECSRentalActive
	if err := db.SaveECSRental(ctx, *r, now.Add(time.Hour), nil); err != nil {
		t.Fatal(err)
	}
	start, done := make(chan struct{}), make(chan error, 2)
	for range 2 {
		go func() {
			<-start
			_, err := db.AdjustECSRental(ctx, q.UID, q.ID, 0, 600, termExtra, now, 0)
			done <- err
		}()
	}
	close(start)
	a, b := <-done, <-done
	if a == nil {
		a, b = b, a
	}
	if b != nil || !errors.Is(a, store.ErrComputeTaskConflict) {
		t.Fatalf("expected one adjustment and one conflict, got %v and %v", a, b)
	}
	var requests, units int64
	err := db.db.QueryRowContext(ctx, `SELECT count(DISTINCT request_id), sum(units) FROM model_credit_ledger_events
		WHERE uid=$1 AND request_id LIKE $2 AND event_type='reserve'`, q.UID, "ecs-rental:"+q.ID+":extend:%").Scan(&requests, &units)
	if err != nil || requests != 1 || units != termExtra {
		t.Fatalf("requests=%d units=%d err=%v", requests, units, err)
	}
}

func TestPostgresECSRentalTermRevisions(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx, now := t.Context(), time.Now().UTC().Truncate(time.Microsecond)
	q := confirmedTermRental(t, db, now, 52)
	r := claimTermRental(t, db, now)
	r.State = store.ECSRentalActive
	if err := db.SaveECSRental(ctx, *r, now.Add(time.Hour), []store.ComputeTaskReceipt{
		{ReceiptID: "old", Status: "expiring_soon", Payload: json.RawMessage(`{"machine_index":0}`)},
		{ReceiptID: "keep", Status: "ready", Payload: json.RawMessage(`{"machine_index":0}`)},
	}); err != nil {
		t.Fatal(err)
	}
	for n, step := range []struct {
		delta, duration, remind int
		units                   int64
	}{{600, 1200, 1080, termExtra}, {-600, 600, 480, 0}, {600, 1200, 1080, termExtra}, {-1140, 60, 0, 0}} {
		updated, err := db.AdjustECSRental(ctx, q.UID, q.ID, 0, step.delta, step.units, now, int64(n))
		if err != nil {
			t.Fatal(err)
		}
		var doc struct {
			Machines []struct {
				Revision int64     `json:"term_revision"`
				Due      time.Time `json:"due_at"`
				Hard     time.Time `json:"hard_deadline"`
				Remind   time.Time `json:"remind_at"`
				Early    bool      `json:"early_reminded"`
				Reminded bool
			}
		}
		if err := json.Unmarshal(updated.Document, &doc); err != nil {
			t.Fatal(err)
		}
		m := doc.Machines[0]
		due := now.Add(time.Duration(step.duration) * time.Second)
		if m.Revision != int64(n+1) || m.Reminded || m.Early || !m.Due.Equal(due) || !m.Hard.Equal(due.Add(time.Minute)) || !m.Remind.Equal(now.Add(time.Duration(step.remind)*time.Second)) {
			t.Fatalf("step %d: %+v", n, m)
		}
		if _, err := db.AdjustECSRental(ctx, q.UID, q.ID, 0, 600, termExtra, now, int64(n)); !errors.Is(err, store.ErrComputeTaskConflict) {
			t.Fatalf("stale revision: %v", err)
		}
	}
	if pending, err := db.ListUndeliveredECSRentalReceipts(ctx, 10); err != nil || len(pending) != 1 || pending[0].ReceiptID != "keep" {
		t.Fatalf("pending=%v, %v", pending, err)
	}
	r = claimTermRental(t, db, now)
	if r.MaxUnits != termBase+2*termExtra {
		t.Fatalf("reserved: %d", r.MaxUnits)
	}
	r.State, r.ChargedUnits = store.ECSRentalSettled, 51_000_000
	if err := db.SaveECSRental(ctx, *r, time.Time{}, nil); err != nil {
		t.Fatal(err)
	}
	if got := computeTaskAccount(t, db, q.UID); got.MonthlyUnits != 1_000_000 || got.PaidUnits != 100_000_000 {
		t.Fatalf("wrong split: %+v", got)
	}
}

func TestPostgresECSRentalMissingExtensionRollsBack(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx, now := t.Context(), time.Now().UTC().Truncate(time.Microsecond)
	q := confirmedTermRental(t, db, now, 0)
	if _, err := db.db.ExecContext(ctx, `UPDATE ecs_rentals SET max_units=max_units+$1, state='awaiting_bill' WHERE id=$2`, termExtra, q.ID); err != nil {
		t.Fatal(err)
	}
	r := claimTermRental(t, db, now)
	r.State, r.ChargedUnits = store.ECSRentalSettled, 1
	if err := db.SaveECSRental(ctx, *r, time.Time{}, nil); !errors.Is(err, store.ErrModelCreditConflict) {
		t.Fatalf("missing hold: %v", err)
	}
	current, err := db.GetECSRental(ctx, q.UID, q.ID)
	if err != nil || current.State != store.ECSRentalAwaitingBill || computeTaskAccount(t, db, q.UID).PaidUnits != 100_000_000-termBase {
		t.Fatalf("partial commit: %+v %v", current, err)
	}
}
