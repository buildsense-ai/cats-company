package server

import (
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store"
)

// The worker writes progress with DisallowUnknownFields on the server side, so
// one field the worker uses but the store does not declare rejects the entire
// save. That is exactly how a busy cluster turned into a failed expansion:
// cluster_busy_since was written, the platform answered 400, and the wait
// degraded into reconcile. Keep every field the worker writes in this fixture.
func TestComputeTaskProgressAcceptsEveryWorkerField(t *testing.T) {
	body := `{
		"phase": "expand_intent",
		"problem": "waiting for the cluster to finish another job",
		"phase_since": "2026-12-02T07:00:00Z",
		"retry_phase": "expand_intent",
		"queue_name": "ct0123456789abc",
		"queue_id": "queue-1",
		"queue_create_operation": "job-create",
		"queue_delete_operation": "job-delete",
		"master_order_id": "order-1",
		"instance_ids": ["instance-1"],
		"volume_ids": ["volume-1"],
		"node_ids": ["node-1"],
		"node_names": ["wn01"],
		"expand_operation": "job-expand",
		"expand_sent_at": "2026-12-02T07:00:00Z",
		"lease_acquired_at": "2026-12-02T07:00:00Z",
		"provision_started_at": "2026-12-02T07:00:00Z",
		"cluster_busy_since": "2026-12-02T07:00:30Z",
		"slurm_job_id": "42",
		"slurm_state": "RUNNING",
		"slurm_exit_code": "0:0",
		"slurm_elapsed_seconds": 12,
		"slurm_allocated_cpus": 2,
		"slurm_requested_memory": "512Mn",
		"slurm_node_list": ["wn01"],
		"slurm_done_at": "2026-12-02T07:10:00Z",
		"shrink_operation": "job-shrink",
		"released_at": "2026-12-02T07:20:00Z",
		"settled_at": "2026-12-02T07:15:00Z",
		"output": "hostname\nwn01\nnproc\n2"
	}`
	var progress store.ComputeTaskProgress
	if err := decodeComputeTaskJSON(strings.NewReader(body), 8<<10, &progress); err != nil {
		t.Fatalf("worker progress must decode: %v", err)
	}
	if progress.ClusterBusySince == nil {
		t.Fatal("cluster_busy_since was dropped")
	}
	if progress.Output != "hostname\nwn01\nnproc\n2" {
		t.Fatalf("job output was dropped: %q", progress.Output)
	}
	if progress.Phase != "expand_intent" || progress.RetryPhase != "expand_intent" || progress.SlurmJobID != "42" {
		t.Fatalf("progress lost fields: %+v", progress)
	}
}
