package server

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/store"
)

type blockedJobStore struct {
	*testJobStore
	active bool
}

func (s blockedJobStore) RequestECSRentalRelease(context.Context, int64, string, *int, time.Time) (*store.ECSRental, error) {
	return nil, fmt.Errorf("private diagnostics: %w", &store.ECSJobReleaseBlock{JobID: "sum-1", MachineIndex: 0, Active: s.active})
}

func TestECSJobReleaseBlockedResponse(t *testing.T) {
	h, s, args := testJobRental(t)
	args.Action = "release"
	args.Note = "授权放弃结果"
	for _, active := range []bool{true, false} {
		h.store = blockedJobStore{s, active}
		res, _, err := h.call(t.Context(), 38, 57, args)
		if err != nil || res == nil || !res.IsError {
			t.Fatalf("release: %+v, %v", res, err)
		}
		text := res.Content[0].(*mcp.TextContent).Text
		prefix := "compute_release_blocked: "
		if active {
			prefix = "compute_release_active: "
		}
		if !strings.HasPrefix(text, prefix+"machine_index=0 job_id=sum-1") || !strings.Contains(text, "exec_status") || strings.Contains(text, "private") || strings.Contains(text, "list_artifacts") == active {
			t.Fatalf("active=%t: %s", active, text)
		}
	}
}

func TestECSJobReleaseCollectPreservesDeclarations(t *testing.T) {
	h, s, a := testJobRental(t)
	exit := 0
	d := ecsJobDoc{State: "failed", Problem: "artifacts_incomplete", Exit: &exit,
		Args:      ecsJobArgs{Files: []string{"/file"}, Dirs: []string{"/out"}},
		Artifacts: []jobArtifact{{ID: "partial", Path: "/out/part"}}}
	s.job = store.ECSJob{RentalID: a.QuoteID, UID: s.rental.UID, ID: a.JobID}
	call := func(action string) map[string]any {
		t.Helper()
		a.Action = action
		res, data, err := h.call(t.Context(), s.rental.UID, 57, a)
		if err != nil || res == nil || res.IsError {
			t.Fatalf("%s: %+v, %v", action, res, err)
		}
		return data.(map[string]any)
	}
	collect := func(files, dirs []string, artifact jobArtifact) map[string]any {
		t.Helper()
		s.job.Document, _ = json.Marshal(d)
		a.Files, a.Dirs = files, dirs
		call("collect")
		d = ecsJobDoc{}
		if err := json.Unmarshal(s.job.Document, &d); err != nil || d.State != "collecting" {
			t.Fatalf("reopened: %+v, %v", d, err)
		}
		d.State = "completed"
		d.Artifacts = append(d.Artifacts, artifact)
		s.job.NextAt = time.Time{}
		s.job.Document, _ = json.Marshal(d)
		return call("exec_status")
	}
	view := collect([]string{"/other"}, nil, jobArtifact{ID: "other", Path: "/other"})
	pending, ok := view["pending_results"].(store.ECSJobResults)
	if !ok || !slices.Equal(pending.Files, []string{"/file"}) || !slices.Equal(pending.Dirs, []string{"/out"}) {
		t.Fatalf("unrelated collect cleared declarations: %+v", view)
	}
	view = collect([]string{"/file"}, []string{"/out"}, jobArtifact{ID: "result", Path: "/file"})
	if _, ok := view["pending_results"]; ok {
		t.Fatalf("successful retry still blocked: %+v", view)
	}
}
