package postgres

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

// A postpaid admission parks a zero-unit receipt so a crash keeps an audit
// trail. When the run dies before settling, that row can never close on its
// own; the reaper closes it after the grace window but must never touch a
// receipt whose task may still settle or that held real credits.
func TestPostgresModelCreditAbandonedAdmissions(t *testing.T) {
	db := modelCreditDatabase(t)
	ctx := context.Background()
	uid := modelCreditTestUser(t, db, "credit-abandoned")
	modelCreditTestPermission(t, db, uid)
	seeded := modelCreditFund(t, db, uid, store.ModelCreditBucketMonthly, 5, "seed-abandoned")

	terminal := modelCreditTestTask(t, db, uid, "abandoned-done")
	live := modelCreditTestTask(t, db, uid, "abandoned-live")
	funded := modelCreditTestTask(t, db, uid, "abandoned-hold")
	reserve := func(request string, root *store.ModelCreditTaskDecision, postpaid bool, units int64) {
		t.Helper()
		input := store.ModelCreditReserveInput{UID: uid, RequestID: request, RootTaskID: root.TaskID, Postpaid: postpaid, Units: units}
		if _, _, err := db.ReserveModelCredits(ctx, input); err != nil {
			t.Fatalf("reserve %s: %v", request, err)
		}
	}
	reserve("adm-done", terminal, true, 0)
	reserve("adm-live", live, true, 0)
	reserve("adm-funded", funded, false, 2)
	for _, taskID := range []string{"abandoned-done", "abandoned-hold"} {
		if _, err := db.ApplyModelCreditTask(ctx, store.ModelCreditTaskInput{
			UID: uid, TaskID: taskID, Action: store.ModelCreditTaskActionFinish,
		}); err != nil {
			t.Fatalf("finish %s: %v", taskID, err)
		}
	}

	now := time.Now().UTC()
	if closed, err := db.ReleaseAbandonedModelCreditAdmissions(ctx, now, 10); err != nil || closed != 0 {
		t.Fatalf("a live lease must not be reaped: closed=%d err=%v", closed, err)
	}
	cutoff := now.Add(store.ModelCreditReservationLease + time.Minute)
	closed, err := db.ReleaseAbandonedModelCreditAdmissions(ctx, cutoff, 10)
	if err != nil || closed != 1 {
		t.Fatalf("closed=%d err=%v, want only the terminal zero-hold receipt", closed, err)
	}
	state := func(request string) (string, bool) {
		t.Helper()
		var value string
		var released bool
		if err := db.db.QueryRow(`SELECT state, released_at IS NOT NULL FROM model_credit_reservations
			WHERE uid = $1 AND request_id = $2`, uid, request).Scan(&value, &released); err != nil {
			t.Fatalf("read %s: %v", request, err)
		}
		return value, released
	}
	if value, released := state("adm-done"); value != store.ModelCreditReservationReleased || !released {
		t.Fatalf("abandoned admission = %s released=%t", value, released)
	}
	if value, _ := state("adm-live"); value != store.ModelCreditReservationReserved {
		t.Fatalf("running task admission = %s", value)
	}
	if value, _ := state("adm-funded"); value != store.ModelCreditReservationReserved {
		t.Fatalf("funded hold = %s", value)
	}
	var events int
	if err := db.db.QueryRow(`SELECT count(*) FROM model_credit_ledger_events
		WHERE uid = $1 AND request_id = 'adm-done'`, uid).Scan(&events); err != nil || events != 0 {
		t.Fatalf("closing a zero-hold receipt must not write ledger events: events=%d err=%v", events, err)
	}
	if _, _, err := db.SettleModelCredits(ctx, store.ModelCreditSettleInput{
		UID: uid, RequestID: "adm-done", ActualUnits: 1,
	}); !errors.Is(err, store.ErrModelCreditConflict) {
		t.Fatalf("a settled-after-close receipt must conflict instead of double booking: %v", err)
	}
	if closed, err := db.ReleaseAbandonedModelCreditAdmissions(ctx, cutoff, 10); err != nil || closed != 0 {
		t.Fatalf("replay closed=%d err=%v", closed, err)
	}
	account, err := db.GetModelCreditAccount(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	if account.MonthlyUnits != seeded.MonthlyUnits-2 || account.GiftUnits != seeded.GiftUnits ||
		account.PaidUnits != seeded.PaidUnits || account.DebtUnits != seeded.DebtUnits {
		t.Fatalf("closing receipts must not move credits: %+v", account)
	}
	if _, err := db.ReleaseAbandonedModelCreditAdmissions(ctx, time.Time{}, 10); !errors.Is(err, store.ErrModelCreditInvalid) {
		t.Fatalf("zero cutoff must be rejected: %v", err)
	}
	if _, err := db.ReleaseAbandonedModelCreditAdmissions(ctx, cutoff, 0); !errors.Is(err, store.ErrModelCreditInvalid) {
		t.Fatalf("zero limit must be rejected: %v", err)
	}
}
