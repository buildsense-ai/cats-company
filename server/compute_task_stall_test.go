package server

import (
	"context"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

type stallWatchFake struct {
	stalls   []store.ComputeTaskStall
	requeued []string
	cutoff   time.Time
}

func (f *stallWatchFake) ListStalledComputeTasks(_ context.Context, cutoff time.Time, _ int) ([]store.ComputeTaskStall, error) {
	f.cutoff = cutoff
	return f.stalls, nil
}

func (f *stallWatchFake) RequeueStalledComputeTask(_ context.Context, id string, _, _ time.Time) (bool, error) {
	for _, stall := range f.stalls {
		if stall.ID != id {
			continue
		}
		if stall.HasNodes {
			return false, nil
		}
		// Mirror the SQL guard: only phases that never reached Slurm requeue.
		switch stall.Phase {
		case "slurm_running", "slurm_done", "shrink_intent", "shrink_sent", "nodes_released", "delete_intent", "released", "rejected":
			return false, nil
		}
		f.requeued = append(f.requeued, id)
		return true, nil
	}
	return false, nil
}

// A task stuck before Slurm has no running job to protect, so the watch puts it
// back in the queue. A task that already owns nodes or instances must only be
// reported even in an early phase: the queue deadline would cancel it and refund
// it while the provider keeps billing those resources.
func TestComputeTaskStallWatchRequeuesOnlyPreSlurmPhases(t *testing.T) {
	fake := &stallWatchFake{stalls: []store.ComputeTaskStall{
		{ID: "hpc_00000000000000000000000000000001", Phase: "expand_intent"},
		{ID: "hpc_00000000000000000000000000000002", Phase: "slurm_running", HasNodes: true},
		{ID: "hpc_00000000000000000000000000000003", Phase: "create_intent"},
		{ID: "hpc_00000000000000000000000000000005", Phase: "expand_sent", HasNodes: true},
	}}
	sweepStalledComputeTasks(fake, 15*time.Minute, map[string]time.Time{})
	if len(fake.requeued) != 2 || fake.requeued[0] != "hpc_00000000000000000000000000000001" ||
		fake.requeued[1] != "hpc_00000000000000000000000000000003" {
		t.Fatalf("requeued = %v, want only the pre-Slurm tasks", fake.requeued)
	}
	if time.Since(fake.cutoff) < 14*time.Minute {
		t.Fatalf("cutoff %v is not the stall window behind now", fake.cutoff)
	}
}

func TestComputeTaskStallWatchKeepsReportingQuietForAnHour(t *testing.T) {
	fake := &stallWatchFake{stalls: []store.ComputeTaskStall{
		{ID: "hpc_00000000000000000000000000000004", Phase: "slurm_running", HasNodes: true},
	}}
	alerted := map[string]time.Time{}
	sweepStalledComputeTasks(fake, time.Minute, alerted)
	first := alerted["hpc_00000000000000000000000000000004"]
	if first.IsZero() {
		t.Fatal("the first sweep must record the alert")
	}
	sweepStalledComputeTasks(fake, time.Minute, alerted)
	if !alerted["hpc_00000000000000000000000000000004"].Equal(first) {
		t.Fatal("a repeated sweep inside the hour must not re-alert")
	}
	sentinel := first.Add(-2 * time.Hour)
	alerted["hpc_00000000000000000000000000000004"] = sentinel
	sweepStalledComputeTasks(fake, time.Minute, alerted)
	if !alerted["hpc_00000000000000000000000000000004"].After(sentinel) {
		t.Fatalf("an alert older than an hour must be repeated: %v", alerted["hpc_00000000000000000000000000000004"])
	}
}
