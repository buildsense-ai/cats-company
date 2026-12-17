package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestECSJobReleaseCheckpoint(t *testing.T) {
	if err := checkECSJobCheckpoint(store.ECSJobReleaseBlock{Active: true}, []byte(`{"State":"completed"}`)); !errors.Is(err, store.ErrECSJobReleaseBlocked) {
		t.Fatalf("scheduled job with terminal state: %v", err)
	}
	for _, state := range []string{"queued", "starting", "running", "collecting"} {
		var block *store.ECSJobReleaseBlock
		err := checkECSJobCheckpoint(store.ECSJobReleaseBlock{}, fmt.Appendf(nil, `{"State":%q}`, state))
		if !errors.As(err, &block) || !block.Active {
			t.Fatalf("%s with missing schedule: %v", state, err)
		}
	}
	for _, tc := range []struct {
		name, doc string
		blocked   bool
	}{
		{"empty", `{"State":"completed","Args":{}}`, false},
		{"no outputs", `{"State":"failed","Problem":"process_lost"}`, false},
		{"timeout archived", `{"State":"timeout","Args":{"result_files":["/a"]},"Artifacts":[{"artifact_id":"x","path":"/a"}]}`, false},
		{"missing", `{"State":"completed","Args":{"result_files":["/a"]}}`, true},
		{"partial", `{"State":"completed","Args":{"result_files":["/a","/b"]},"Artifacts":[{"artifact_id":"x","path":"/a"}]}`, true},
		{"missing id", `{"State":"completed","Args":{"result_files":["/a"]},"Artifacts":[{"path":"/a"}]}`, true},
		{"sibling", `{"State":"completed","Args":{"result_dirs":["/out"]},"Artifacts":[{"artifact_id":"x","path":"/out2/f"}]}`, true},
		{"empty dir", `{"State":"completed","Args":{"result_dirs":["/out"]},"Artifacts":[]}`, true},
		{"nested dir", `{"State":"failed","Args":{"result_dirs":["/out"]},"Artifacts":[{"artifact_id":"x","path":"/out/sub/f"}]}`, false},
		{"archive failed", `{"State":"failed","Problem":"artifacts_incomplete","Args":{"result_dirs":["/out"]},"Artifacts":[{"artifact_id":"x","path":"/out/f"}]}`, true},
		{"prior collect", `{"State":"completed","Pending":{"result_dirs":["/out"]},"Artifacts":[{"artifact_id":"x","path":"/out/f"}]}`, true},
		{"legacy automatic", `{"State":"failed","Problem":"artifacts_incomplete","Exit":0}`, true},
		{"unverified output", `{"State":"failed","Pending":{"output_dir":true}}`, true},
		{"unsaved manifest", `{"State":"failed","Unsaved":{"id":""}}`, true},
		{"invalid declaration", `{"State":"completed","Args":{"result_dirs":1}}`, true},
		{"unknown", `{}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := checkECSJobCheckpoint(store.ECSJobReleaseBlock{}, []byte(tc.doc))
			if errors.Is(err, store.ErrECSJobReleaseBlocked) != tc.blocked || (!tc.blocked && err != nil) {
				t.Fatalf("blocked=%t: %v", tc.blocked, err)
			}
		})
	}
}

func TestPostgresECSJobRelease(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	uid := createCreditTopupTestUser(t, db, "job-release")
	j := seedECSJobRental(t, db, uid, "r1")
	now := j.NextAt
	j.MachineIndex = 1
	j.Document = json.RawMessage(`{"State":"queued"}`)
	if err := db.CreateECSJob(ctx, j); err != nil {
		t.Fatal(err)
	}
	if _, err := db.RequestECSRentalRelease(ctx, uid+1, j.RentalID, nil, now); !errors.Is(err, store.ErrComputeTaskNotFound) {
		t.Fatalf("wrong owner: %v", err)
	}
	blocked := func(active bool, mask uint64) {
		t.Helper()
		for _, index := range []*int{&j.MachineIndex, nil} {
			var block *store.ECSJobReleaseBlock
			_, err := db.RequestECSRentalRelease(ctx, uid, j.RentalID, index, now)
			if !errors.As(err, &block) || block.JobID != j.ID || block.MachineIndex != j.MachineIndex || block.Active != active {
				t.Fatalf("unexpected blocker: %+v %v", block, err)
			}
			r, err := db.GetECSRental(ctx, uid, j.RentalID)
			if err != nil || r == nil || r.ReleaseMask != mask {
				t.Fatalf("partial release: %+v %v", r, err)
			}
		}
	}
	blocked(true, 0)
	other := 0
	if r, err := db.RequestECSRentalRelease(ctx, uid, j.RentalID, &other, now); err != nil || r == nil || r.ReleaseMask != 1 {
		t.Fatalf("unrelated machine: %+v %v", r, err)
	}
	finish := func(doc string) {
		t.Helper()
		claim, err := db.ClaimECSJob(ctx, time.Minute)
		if err != nil || claim == nil {
			t.Fatalf("claim: %v", err)
		}
		claim.NextAt, claim.Document = time.Time{}, json.RawMessage(doc)
		if err := db.SaveECSJob(ctx, *claim, nil); err != nil {
			t.Fatal(err)
		}
	}
	const failed = `{"State":"failed","Args":{"result_dirs":["/data"]},"Problem":"artifacts_incomplete"}`
	finish(failed)
	blocked(false, 1)
	j.Document = json.RawMessage(`{"State":"collecting"}`)
	if err := db.ReopenECSJob(ctx, j, json.RawMessage(failed)); err != nil {
		t.Fatal(err)
	}
	blocked(true, 1)
	finish(`{"State":"completed","Args":{"result_dirs":["/data"]},"Artifacts":[{"artifact_id":"x","path":"/data/a"}]}`)
	if r, err := db.RequestECSRentalRelease(ctx, uid, j.RentalID, nil, now); err != nil || r == nil || r.ReleaseMask != 31 {
		t.Fatalf("archived release: %+v %v", r, err)
	}
}

func TestPostgresECSJobOutputRetryDiscard(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	uid := createCreditTopupTestUser(t, db, "output-retry")
	j := seedECSJobRental(t, db, uid, "output-retry")
	_, err := db.db.ExecContext(ctx, `INSERT INTO ecs_jobs(rental_id,job_id,machine_index,document) VALUES
		($1,'legacy',0,'{"State":"failed","Problem":"artifacts_incomplete","Exit":0}'),
		($1,'partial',0,'{"State":"failed","Problem":"results_pending","Exit":0,"Pending":{"output_dir":true},"Args":{"result_files":["/a"]},"Artifacts":[{"artifact_id":"saved","path":"/a"}]}')`, j.RentalID)
	if err != nil {
		t.Fatal(err)
	}
	for _, index := range []*int{nil, &j.MachineIndex} {
		var block *store.ECSJobReleaseBlock
		_, err := db.RequestECSRentalRelease(ctx, uid, j.RentalID, index, j.NextAt)
		if !errors.As(err, &block) || block.Active || block.JobID != "legacy" {
			t.Fatalf("ordinary release: %+v, %v", block, err)
		}
	}
	plan, err := db.PreviewECSDiscard(ctx, uid, j.RentalID, 0)
	if err != nil || plan.PendingJobs != 2 {
		t.Fatalf("discard preview: %+v, %v", plan, err)
	}
	if err := db.ConfirmECSDiscard(ctx, plan); err != nil {
		t.Fatal(err)
	}
	r, err := db.GetECSRental(ctx, uid, j.RentalID)
	if err != nil || r == nil || r.ReleaseMask != 1 {
		t.Fatalf("discard release: %+v, %v", r, err)
	}
}

func TestPostgresECSJobReleaseRace(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	uid := createCreditTopupTestUser(t, db, "job-release-race")
	for i := range 8 {
		j := seedECSJobRental(t, db, uid, fmt.Sprintf("race-%d", i))
		j.Document = json.RawMessage(`{"State":"queued"}`)
		var previous json.RawMessage
		if i%2 == 1 {
			previous = json.RawMessage(`{"State":"completed"}`)
			if _, err := db.db.ExecContext(ctx, `INSERT INTO ecs_jobs (rental_id, job_id, machine_index, document) VALUES ($1,$2,0,$3::jsonb)`, j.RentalID, j.ID, string(previous)); err != nil {
				t.Fatal(err)
			}
			j.Document = json.RawMessage(`{"State":"collecting"}`)
		}
		var index *int
		if i%4 < 2 {
			index = &j.MachineIndex
		}
		start := make(chan struct{})
		admission := make(chan error, 1)
		go func() {
			<-start
			if previous == nil {
				admission <- db.CreateECSJob(ctx, j)
			} else {
				admission <- db.ReopenECSJob(ctx, j, previous)
			}
		}()
		close(start)
		_, release := db.RequestECSRentalRelease(ctx, uid, j.RentalID, index, j.NextAt)
		activate := <-admission
		if !(activate == nil && errors.Is(release, store.ErrECSJobReleaseBlocked) || release == nil && errors.Is(activate, store.ErrComputeTaskConflict)) {
			t.Fatalf("%s: release=%v activate=%v", j.RentalID, release, activate)
		}
	}
}
