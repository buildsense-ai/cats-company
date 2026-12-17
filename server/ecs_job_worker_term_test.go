package server

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestECSJobTermProbe(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h, s, a := testJobRental(t)
		a.TimeoutSeconds = 1800
		if res, _, err := h.call(t.Context(), 38, 57, a); err != nil || res.IsError {
			t.Fatal("submit")
		}
		var doc ecsRentalDocument
		var d ecsJobDoc
		if json.Unmarshal(s.rental.Document, &doc) != nil || json.Unmarshal(s.job.Document, &d) != nil {
			t.Fatal("invalid fixture")
		}
		m := &doc.Machines[0]
		for i, change := range []time.Duration{0, time.Hour, -time.Hour, 0} {
			if change != 0 {
				m.TermRevision++
				m.DueAt = m.DueAt.Add(change)
			}
			s.rental.Document, _ = json.Marshal(doc)
			want := jobTermProbeScript(d.Key, m.TermRevision, m.DueAt)
			if i == 0 {
				want = jobLaunchTermScript(d.Key, a.Command, 870*time.Second, 1800, 0, m.DueAt)
			}
			calls := 0
			h.commandRunner = func(_ context.Context, _, _, _, script string, _ rentalCommandOptions) (rentalCommandResult, error) {
				calls++
				if script != want {
					t.Fatalf("wrong launch or probe on step %d", i)
				}
				if i == 0 {
					return rentalCommandResult{}, errors.New("lost launch reply")
				}
				return rentalCommandResult{Stdout: "running -1  \n"}, nil
			}
			if err := h.stepJob(t.Context(), s, s.job, time.Now()); err != nil || calls != 1 {
				t.Fatalf("step %d calls=%d err=%v", i, calls, err)
			}
			time.Sleep(6 * time.Second)
		}
	})
}

type jobTermQueue struct {
	*testJobStore
	jobs []store.ECSJob
}

func (s *jobTermQueue) ClaimECSJob(context.Context, time.Duration) (*store.ECSJob, error) {
	if len(s.jobs) == 0 {
		return nil, nil
	}
	j := s.jobs[0]
	s.jobs = s.jobs[1:]
	return &j, nil
}

func TestECSJobTermProbeDuringCollection(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h, base, _ := testJobRental(t)
		s := &jobTermQueue{testJobStore: base}
		for _, id := range []string{"busy", "deferred", "probe"} {
			state := "collecting"
			if id == "probe" {
				state = "running"
			}
			raw, _ := json.Marshal(ecsJobDoc{Key: remoteTestKey, State: state})
			s.jobs = append(s.jobs, store.ECSJob{ID: id, UID: s.rental.UID, RentalID: s.rental.ID, Document: raw, NextAt: time.Now()})
		}
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		busy := make(chan struct{})
		h.commandRunner = func(step context.Context, _, _, _, script string, _ rentalCommandOptions) (rentalCommandResult, error) {
			if script == jobManifestScript(remoteTestKey, nil, nil) {
				close(busy)
				<-step.Done()
				return rentalCommandResult{}, step.Err()
			}
			<-busy
			if script != jobProbeScript(remoteTestKey) || s.job.ID != "deferred" || !s.job.NextAt.After(time.Now()) {
				t.Error("expected a deferred collection followed by a probe")
			}
			return rentalCommandResult{Stdout: "running -1  \n"}, nil
		}
		h.runJobWorker(ctx, s)
		if s.job.ID != "probe" || len(s.receipts) != 0 {
			t.Fatalf("probe blocked by artifact collection: saved %q", s.job.ID)
		}
	})
}
