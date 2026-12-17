package postgres

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestPostgresECSJobDiscard(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	uid := createCreditTopupTestUser(t, db, "job-discard")
	j := seedECSJobRental(t, db, uid, "discard")
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.db.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	preview := func() (store.ECSDiscardSnapshot, error) { return db.PreviewECSDiscard(ctx, uid, j.RentalID, 1) }
	conflict := func(err error) {
		t.Helper()
		if !errors.Is(err, store.ErrComputeTaskConflict) {
			t.Fatalf("expected conflict, got %v", err)
		}
	}
	if _, err := db.PreviewECSDiscard(ctx, uid+1, j.RentalID, 1); !errors.Is(err, store.ErrComputeTaskNotFound) {
		t.Fatalf("owner: %v", err)
	}
	for _, i := range []int{-1, 1, 2, 3, 4, 5} {
		_, err := db.PreviewECSDiscard(ctx, uid, j.RentalID, i)
		conflict(err)
	}
	exec(`INSERT INTO ecs_jobs(rental_id,job_id,machine_index,document) VALUES
 ('discard','lost',1,'{"State":"failed","Problem":"process_lost","Args":{"result_files":["/out"]}}'),
 ('discard','exhausted',1,'{"State":"failed","Collections":4,"Exit":0,"Args":{"result_files":["/a","/b"]},"Artifacts":[{"artifact_id":"kept","path":"/a"}]}'),
 ('discard','ok',1,'{"State":"completed"}'),('discard','other',0,'{"State":"running"}')`)
	// The store uses PostgreSQL's clock. Bound the exact TTL with that same
	// clock rather than comparing it with the Go host's wall clock.
	dbNow := func() time.Time {
		t.Helper()
		var now time.Time
		if err := db.db.QueryRowContext(ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
			t.Fatal(err)
		}
		return now
	}
	before := dbNow()
	plan, err := preview()
	after := dbNow()
	if err != nil || plan.PendingJobs != 2 || plan.ExpiresAt.Before(before.Add(time.Minute)) || plan.ExpiresAt.After(after.Add(time.Minute)) {
		t.Fatalf("preview between %v and %v: %+v %v", before, after, plan, err)
	}
	_, err = db.RequestECSRentalRelease(ctx, uid, j.RentalID, &plan.MachineIndex, time.Now())
	if !errors.Is(err, store.ErrECSJobReleaseBlocked) {
		t.Fatal(err)
	}
	expired := plan
	expired.ExpiresAt = before.Add(-time.Second)
	conflict(db.ConfirmECSDiscard(ctx, expired))
	assertState := func(mask uint64, count int) {
		t.Helper()
		r, err := db.GetECSRental(ctx, uid, j.RentalID)
		if err != nil || r.ReleaseMask != mask {
			t.Fatalf("mask: %+v %v", r, err)
		}
		var n int
		if err := db.db.QueryRowContext(ctx, `SELECT count(*) FROM ecs_jobs WHERE rental_id='discard' AND document ? 'DiscardedAt'`).Scan(&n); err != nil || n != count {
			t.Fatalf("markers: %d %v", n, err)
		}
	}
	assertState(0, 0)
	exec(`UPDATE ecs_rentals SET document=jsonb_set(document,'{machines,1,term_revision}','1') WHERE id='discard'`)
	conflict(db.ConfirmECSDiscard(ctx, plan))
	plan, err = preview()
	if err != nil {
		t.Fatal(err)
	}
	for _, doc := range []string{`{"State":"failed","Args":{"result_files":1}}`, `{"State":"running"}`, `{"State":"collecting"}`, `{"State":"unknown"}`} {
		exec(`UPDATE ecs_jobs SET document=$1::jsonb WHERE rental_id='discard' AND job_id='ok'`, doc)
		_, err := preview()
		conflict(err)
	}
	exec(`UPDATE ecs_jobs SET document='{"State":"completed","Seq":2}' WHERE rental_id='discard' AND job_id='ok'`)
	conflict(db.ConfirmECSDiscard(ctx, plan))
	assertState(0, 0)
	plan, err = preview()
	if err != nil {
		t.Fatal(err)
	}
	if err := db.ConfirmECSDiscard(ctx, plan); err != nil {
		t.Fatal(err)
	}
	conflict(db.ConfirmECSDiscard(ctx, plan))
	assertState(2, 2)
	for _, id := range []string{"lost", "exhausted"} {
		saved, err := db.GetECSJob(ctx, uid, j.RentalID, id)
		var d ecsReleaseCheckpoint
		if err != nil || json.Unmarshal(saved.Document, &d) != nil || d.DiscardedAt.IsZero() || !d.pending() || id == "exhausted" && (len(d.Artifacts) != 1 || d.Artifacts[0].ID != "kept") {
			t.Fatalf("job %s: %+v %v", id, d, err)
		}
	}
}

func TestPostgresECSJobDiscardRace(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	uid := createCreditTopupTestUser(t, db, "discard-race")
	const doc = `{"State":"failed","Exit":0,"Args":{"result_files":["/a"]}}`
	for i := range 6 {
		j := seedECSJobRental(t, db, uid, fmt.Sprintf("discard-%d", i))
		if _, err := db.db.ExecContext(ctx, `INSERT INTO ecs_jobs(rental_id,job_id,machine_index,document) VALUES ($1,$2,0,$3::jsonb)`, j.RentalID, j.ID, doc); err != nil {
			t.Fatal(err)
		}
		plan, err := db.PreviewECSDiscard(ctx, uid, j.RentalID, 0)
		if err != nil {
			t.Fatal(err)
		}
		j.Document = json.RawMessage(`{"State":"collecting"}`)
		results := make(chan error, 2)
		start := make(chan struct{})
		go func() { <-start; results <- db.ConfirmECSDiscard(ctx, plan) }()
		go func() {
			<-start
			if i%2 == 0 {
				results <- db.ReopenECSJob(ctx, j, json.RawMessage(doc))
			} else {
				results <- db.ConfirmECSDiscard(ctx, plan)
			}
		}()
		close(start)
		a, b := <-results, <-results
		if (a == nil) == (b == nil) || !errors.Is(errors.Join(a, b), store.ErrComputeTaskConflict) {
			t.Fatalf("race: %v %v", a, b)
		}
		r, err := db.GetECSRental(ctx, uid, j.RentalID)
		if err != nil {
			t.Fatal(err)
		}
		saved, err := db.GetECSJob(ctx, uid, j.RentalID, j.ID)
		if err != nil || saved.NextAt.IsZero() != (r.ReleaseMask == 1) {
			t.Fatalf("inconsistent release: %v", err)
		}
		conflict := db.ConfirmECSDiscard(ctx, plan)
		if !errors.Is(conflict, store.ErrComputeTaskConflict) {
			t.Fatalf("replay: %v", conflict)
		}
	}
}
