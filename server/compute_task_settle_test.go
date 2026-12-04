package server

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

// TestComputeTaskProgressAcceptsSettledAt keeps the worker's settle marker
// decodable: the worker handler rejects unknown JSON fields, and a rejected save
// leaves the task stuck between settlement and teardown.
func TestComputeTaskProgressAcceptsSettledAt(t *testing.T) {
	body := `{"phase":"slurm_done","settled_at":"2026-12-01T09:00:00Z","submit_intent_at":"2026-12-01T08:45:00Z","queue_delete_sent_at":"2026-12-01T09:05:00Z"}`
	var progress store.ComputeTaskProgress
	if err := decodeComputeTaskJSON(strings.NewReader(body), 16<<10, &progress); err != nil {
		t.Fatalf("worker progress with settled_at must decode: %v", err)
	}
	if progress.SettledAt == nil || progress.SubmitIntentAt == nil || progress.QueueDeleteSentAt == nil {
		t.Fatal("worker timestamps must decode")
	}
}

func earlySettlementFixture() (*store.ComputeTaskRun, store.ComputeTaskProgress, time.Time) {
	confirmed := time.Now().UTC().Add(-time.Hour)
	started := confirmed.Add(31 * time.Minute)
	progress := store.ComputeTaskProgress{
		Phase: "slurm_done", QueueID: "queue-1", ExpandOperation: "job-expand",
		ProvisionStartedAt: &started, NodeIDs: []string{"n1"}, NodeNames: []string{"wn01"},
		InstanceIDs: []string{"i1"}, VolumeIDs: []string{"v1"},
		SlurmJobID: "42", SlurmState: "COMPLETED", SlurmExitCode: "0:0",
		SlurmNodeList: []string{"wn01"}, SlurmAllocatedCPUs: 2, SlurmElapsed: 540,
	}
	run := &store.ComputeTaskRun{
		State: store.ComputeTaskActive, Progress: progress, ConfirmedAt: &confirmed,
		ComputeTaskQuote: store.ComputeTaskQuote{
			Spec:           store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 2, MemoryMiB: 3400, WallSeconds: 1200},
			Rate:           store.ComputeTaskRate{UnitsPerNodePeriod: 1_000_000, PeriodSeconds: 3600, IncrementSeconds: 60},
			MaxUnits:       300_000,
			MaxNodeSeconds: 1200,
		},
	}
	return run, progress, started
}

func TestComputeTaskSettlementChargesElapsedDespiteDelayedObservationAndRelease(t *testing.T) {
	run, progress, started := earlySettlementFixture()
	observed := started.Add(15 * time.Minute)
	progress.SlurmDoneAt = &observed
	run.Progress = progress
	amount, success, valid := computeTaskEarlySettlement(run, progress, observed)
	if !valid || !success || amount != 150_000 {
		t.Fatalf("early settlement = %d, %v, %v; want 150000, true, true", amount, success, valid)
	}
	released := observed.Add(4 * time.Minute)
	progress.Phase, progress.ShrinkOperation, progress.QueueDeleteOperation = "released", "shrink-1", "delete-1"
	progress.ReleasedAt = &released
	run.Progress = progress
	if final, ok, valid := computeTaskSettlement(run, progress, released); !valid || !ok || final != amount {
		t.Fatalf("released settlement = %d, %v, %v; want %d", final, ok, valid, amount)
	}
	progress.SlurmState, progress.SlurmExitCode, progress.SlurmElapsed = "TIMEOUT", "1:0", 1201
	run.Progress = progress
	if final, ok, valid := computeTaskSettlement(run, progress, released); !valid || ok || final != run.MaxUnits {
		t.Fatalf("capped timeout = %d, %v, %v; want %d", final, ok, valid, run.MaxUnits)
	}
}

func TestComputeTaskSettlementRequiresAccountingForZeroSecondAllocation(t *testing.T) {
	run, progress, started := earlySettlementFixture()
	progress.SlurmElapsed = 0
	run.Progress = progress
	if _, _, valid := computeTaskEarlySettlement(run, progress, started); valid {
		t.Fatal("missing accounting must not be priced as a zero-second allocation")
	}
	progress.SlurmRequestedMem = "3400Mn"
	run.Progress = progress
	if amount, success, valid := computeTaskEarlySettlement(run, progress, started); !valid || !success || amount != 16_667 {
		t.Fatalf("zero-second allocation = %d, %v, %v; want one billing increment", amount, success, valid)
	}
}

func TestComputeTaskSettlementRefundsUnsubmittedJobAfterVerifiedRelease(t *testing.T) {
	run, progress, started := earlySettlementFixture()
	sent := started.Add(time.Minute)
	absent := sent.Add(10 * time.Minute)
	released := absent.Add(time.Minute)
	progress.Phase, progress.SlurmState, progress.SlurmExitCode = "released", "NOT_SUBMITTED", ""
	progress.SlurmJobID, progress.SlurmElapsed, progress.SlurmAllocatedCPUs, progress.SlurmNodeList = "", 0, 0, nil
	progress.SubmitIntentAt, progress.SlurmDoneAt, progress.ReleasedAt = &sent, &absent, &released
	progress.ShrinkOperation, progress.QueueDeleteOperation = "shrink-1", "delete-1"
	run.Progress = progress
	if amount, success, valid := computeTaskSettlement(run, progress, released); !valid || success || amount != 0 {
		t.Fatalf("verified unsubmitted job must settle at zero: %d %v %v", amount, success, valid)
	}
	for _, adjust := range []func(*store.ComputeTaskProgress){
		func(p *store.ComputeTaskProgress) { p.SubmitIntentAt = nil },
		func(p *store.ComputeTaskProgress) { p.SlurmDoneAt = &sent },
		func(p *store.ComputeTaskProgress) { p.SlurmJobID = "42" },
		func(p *store.ComputeTaskProgress) { p.ShrinkOperation = "" },
	} {
		invalid := progress
		adjust(&invalid)
		run.Progress = invalid
		if _, _, valid := computeTaskSettlement(run, invalid, released); valid {
			t.Fatalf("accepted incomplete or conflicting evidence: %+v", invalid)
		}
	}
}

func TestComputeTaskEarlySettlementNeedsTheJobEvidence(t *testing.T) {
	run, base, started := earlySettlementFixture()
	now := started.Add(10 * time.Minute)
	if _, _, valid := computeTaskEarlySettlement(run, base, now); !valid {
		t.Fatal("the job evidence must settle")
	}
	// A stale payload (progress moved on) is refused rather than priced.
	stale := base
	stale.Phase = "shrink_intent"
	if _, _, valid := computeTaskEarlySettlement(run, stale, now); valid {
		t.Fatal("a payload that no longer matches the stored progress must not settle")
	}
	// A job that never reached Slurm costs nothing.
	never := base
	never.SlurmState, never.SlurmExitCode, never.SlurmElapsed = "PENDING", "", 0
	never.SlurmAllocatedCPUs = 0
	never.Problem = "No nodes satisfy JobId=38 requirements"
	neverRun := *run
	neverRun.Progress = never
	if amount, success, valid := computeTaskEarlySettlement(&neverRun, never, now); !valid || success || amount != 0 {
		t.Fatalf("a job that never started must settle at zero: %d %v %v", amount, success, valid)
	}
}

// The scheduler's own verdict is the evidence for an unsuccessful job. Requiring
// the free-text note made a plain FAILED job unprocessable (422), and the worker
// could only retry it into reconcile — which is how one task kept its node alive
// for hours after the job had already died.
func TestComputeTaskEarlySettlementAcceptsAFailedJobWithoutAProseNote(t *testing.T) {
	run, progress, started := earlySettlementFixture()
	done := started.Add(time.Minute)
	progress.SlurmState, progress.SlurmExitCode, progress.SlurmElapsed = "FAILED", "255:0", 61
	progress.SlurmDoneAt, progress.Problem = &done, ""
	run.Progress = progress
	amount, success, valid := computeTaskEarlySettlement(run, progress, done.Add(time.Minute))
	if !valid || success || amount <= 0 {
		t.Fatalf("a failed job with scheduler evidence must settle: %d %v %v", amount, success, valid)
	}
	// A failure with neither a recorded state nor a note stays unverified.
	bare, bareRun := progress, *run
	bare.SlurmState, bare.SlurmExitCode = "", ""
	bareRun.Progress = bare
	if _, _, valid := computeTaskEarlySettlement(&bareRun, bare, done.Add(time.Minute)); valid {
		t.Fatal("a failure with no evidence at all must not settle")
	}
	// A job the scheduler calls COMPLETED is never laundered into a cheap
	// "failed" settlement just because the rest of the payload disagrees.
	mismatch, mismatchRun := progress, *run
	mismatch.SlurmState, mismatch.SlurmExitCode = "COMPLETED", "0:0"
	mismatch.SlurmNodeList = []string{"wn02"}
	mismatchRun.Progress = mismatch
	if _, _, valid := computeTaskEarlySettlement(&mismatchRun, mismatch, done.Add(time.Minute)); valid {
		t.Fatal("a COMPLETED job with inconsistent evidence must not settle")
	}
}

func TestComputeTaskSettlementAcceptsAFailedJobWithoutAProseNote(t *testing.T) {
	run, progress, started := earlySettlementFixture()
	released := started.Add(10 * time.Minute)
	progress.Phase, progress.SlurmState, progress.SlurmExitCode = "released", "FAILED", "255:0"
	progress.ShrinkOperation, progress.QueueDeleteOperation, progress.Problem = "job-shrink", "job-delete", ""
	progress.ReleasedAt = &released
	run.Progress = progress
	amount, success, valid := computeTaskSettlement(run, progress, released.Add(time.Minute))
	if !valid || success || amount <= 0 {
		t.Fatalf("a failed job with scheduler evidence must finish: %d %v %v", amount, success, valid)
	}
}

func TestComputeTaskEarlySettlementIsDeterministic(t *testing.T) {
	// The settlement must remain stable when a request is replayed minutes later.
	run, progress, started := earlySettlementFixture()
	done := started.Add(5 * time.Minute)
	progress.SlurmDoneAt = &done
	run.Progress = progress
	first, _, valid := computeTaskEarlySettlement(run, progress, done.Add(time.Second))
	if !valid {
		t.Fatal("the job evidence must settle")
	}
	second, _, valid := computeTaskEarlySettlement(run, progress, done.Add(10*time.Minute))
	if !valid || first != second {
		t.Fatalf("a replayed settle must price the same window: %d then %d", first, second)
	}
}

func TestComputeTaskQueueETA(t *testing.T) {
	if eta := computeTaskQueueETA(nil); eta != nil {
		t.Fatalf("no position has no estimate: %v", eta)
	}
	position := 3
	if eta := computeTaskQueueETA(&position); eta == nil || *eta != 3*390 {
		t.Fatalf("third in queue: %v", eta)
	}
}

func TestComputeTaskStatusViewReportsSettledWhileReclaiming(t *testing.T) {
	confirmed := time.Now().UTC().Add(-time.Hour)
	settledAt := confirmed.Add(20 * time.Minute)
	units := int64(1_000_000)
	succeeded := true
	handler := &ComputeTaskHandler{store: &computeSettlementStore{}, queueTimeout: 30 * time.Minute}
	run := &store.ComputeTaskRun{
		State: store.ComputeTaskActive, ConfirmedAt: &confirmed,
		SettledAt: &settledAt, SettledUnits: &units, SettledSucceeded: &succeeded,
	}
	view := handler.statusView(context.Background(), 7, "hpc_0123456789abcdef0123456789abcdef", run)
	if view.State != store.ComputeTaskCompleted || view.ChargedUnits == nil || *view.ChargedUnits != units || !view.Reclaiming {
		t.Fatalf("settled task must read as completed while reclaiming: %#v", view)
	}
}

func TestComputeTaskProvisionETACountsDownTheMeasuredRound(t *testing.T) {
	confirmed := time.Now().UTC().Add(-90 * time.Second)
	eta := computeTaskProvisionETA(&store.ComputeTaskRun{ConfirmedAt: &confirmed}, time.Now().UTC())
	if eta == nil || *eta < 290 || *eta > 310 {
		t.Fatalf("ninety seconds in: %v", eta)
	}
	// A caller who has waited longer than the measured round still gets a real
	// answer, never "0 minutes" while the platform is still working.
	late := time.Now().UTC().Add(-time.Hour)
	if eta = computeTaskProvisionETA(&store.ComputeTaskRun{ConfirmedAt: &late}, time.Now().UTC()); eta == nil || *eta != 60 {
		t.Fatalf("floor: %v", eta)
	}
	if eta = computeTaskProvisionETA(&store.ComputeTaskRun{}, time.Now().UTC()); eta != nil {
		t.Fatalf("an unconfirmed task has no estimate: %v", eta)
	}
}

func TestComputeTaskStatusTextSaysHowMuchLonger(t *testing.T) {
	eta := 300
	view := computeTaskStatusView{
		ComputeTaskRun: &store.ComputeTaskRun{
			State:    store.ComputeTaskActive,
			Progress: store.ComputeTaskProgress{Phase: "expand_intent"},
		},
		ProvisionETA: &eta,
	}
	text := computeTaskStatusText(view)
	if !strings.Contains(text, "expand_intent") || !strings.Contains(text, "预计还需约 5 分钟") {
		t.Fatalf("status text = %q", text)
	}
}

// A finished job can still be tearing its nodes down, and the provider may be
// busy with another teardown. That note is not a failure reason: the caller
// sees a success and a settled charge, not "原因：waiting for the cluster".
func TestComputeTaskStatusTextDoesNotExplainACompletedTask(t *testing.T) {
	charged := int64(1_000_000)
	completed := computeTaskStatusView{
		ComputeTaskRun: &store.ComputeTaskRun{
			State:        store.ComputeTaskCompleted,
			ChargedUnits: &charged,
			Progress: store.ComputeTaskProgress{
				Phase:   "slurm_done",
				Problem: "waiting for the cluster to finish another job: shrink is waiting",
			},
		},
	}
	text := computeTaskStatusText(completed)
	if strings.Contains(text, "原因") {
		t.Fatalf("a completed task must not show a teardown note as a reason: %q", text)
	}
	if !strings.Contains(text, "已完成") || !strings.Contains(text, "扣 1 积分") {
		t.Fatalf("status text = %q", text)
	}

	failed := completed
	failed.State = store.ComputeTaskFailed
	if text = computeTaskStatusText(failed); !strings.Contains(text, "原因：waiting for the cluster") {
		t.Fatalf("a failed task must still explain itself: %q", text)
	}
}
