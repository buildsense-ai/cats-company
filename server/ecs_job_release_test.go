package server

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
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

func TestECSJobManifestFailureBeforeMachineLoss(t *testing.T) {
	h, s, a := testJobRental(t)
	exit := 0
	d := ecsJobDoc{Key: remoteTestKey, State: "collecting", Exit: &exit}
	s.job = store.ECSJob{RentalID: a.QuoteID, UID: s.rental.UID, ID: a.JobID, NextAt: time.Now().UTC()}
	s.job.Document, _ = json.Marshal(d)
	h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
		return rentalCommandResult{}, io.ErrUnexpectedEOF
	}
	for range 2 {
		if err := h.stepJob(t.Context(), s, s.job, s.job.NextAt); err != nil {
			t.Fatal(err)
		}
		s.rental.ReleaseMask = 1
	}
	var final ecsJobDoc
	if err := json.Unmarshal(s.job.Document, &final); err != nil || final.Problem != "resource_unavailable" || !final.pendingResults().OutputDir {
		t.Fatalf("lost pending output: problem=%s err=%v", final.Problem, err)
	}
}

func TestECSJobRetryCollection(t *testing.T) {
	const output = "/root/.cats-jobs/" + remoteTestKey + "/output/"
	for _, scenario := range []string{"automatic", "legacy", "explicit", "mixed", "disappears"} {
		t.Run(scenario, func(t *testing.T) {
			h, s, a := testJobRental(t)
			exit := 0
			d := ecsJobDoc{Key: remoteTestKey, State: "collecting", Exit: &exit}
			s.job = store.ECSJob{RentalID: a.QuoteID, UID: s.rental.UID, ID: a.JobID, NextAt: time.Now().UTC()}
			switch scenario {
			case "legacy":
				d.State, d.Problem, s.job.NextAt = "failed", "artifacts_incomplete", time.Time{}
			case "explicit":
				d.Args.Files = []string{"/a", "/b"}
			case "mixed":
				d.Args.Files = []string{"/a"}
			}
			s.job.Document, _ = json.Marshal(d)
			call := func(action string, fail bool, files ...string) map[string]any {
				t.Helper()
				a.Action, a.Files = action, files
				res, data, err := h.call(t.Context(), s.rental.UID, 57, a)
				if err != nil || res == nil || res.IsError != fail {
					t.Fatalf("%s: %v, %+v", action, err, res)
				}
				if fail {
					return nil
				}
				encoded, _ := json.Marshal(data)
				if strings.Contains(string(encoded), remoteTestKey) || strings.Contains(string(encoded), ".cats-jobs") {
					t.Fatal("private output path in response")
				}
				return data.(map[string]any)
			}
			broken := true
			h.jobStream = func(_ context.Context, _ jobTarget, script string, w io.Writer) error {
				if broken && script != jobReadScript("/a") {
					return io.ErrUnexpectedEOF
				}
				_, err := io.WriteString(w, "x")
				return err
			}
			step := func(paths ...string) {
				t.Helper()
				manifest := fmt.Sprintf("%d\n", len(paths))
				for _, p := range paths {
					manifest += fmt.Sprintf("1 %x %s\n", sha256.Sum256([]byte("x")), base64.StdEncoding.EncodeToString([]byte(p)))
				}
				h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
					return rentalCommandResult{Stdout: manifest}, nil
				}
				if err := h.stepJob(t.Context(), s, s.job, s.job.NextAt); err != nil {
					t.Fatal(err)
				}
			}
			check := func(problem string, saved int, automatic bool, files ...string) {
				t.Helper()
				view := call("exec_status", false)
				pending, ok := view["pending_results"].(store.ECSJobResults)
				state, event := "failed", "job_failed"
				if problem == "" {
					state, event = "completed", "job_completed"
				}
				if view["state"] != state || view["problem"] != problem || view["terminal"] != true || *view["exit_code"].(*int) != exit || len(view["artifacts"].([]jobArtifact)) != saved ||
					ok != (problem != "") || pending.OutputDir != automatic || !slices.Equal(pending.Files, files) || len(pending.Dirs) != 0 {
					t.Fatalf("unexpected result: %+v", view)
				}
				if len(s.receipts) != 1 || s.receipts[0].Status != event {
					t.Fatalf("unexpected receipts: %+v", s.receipts)
				}
				s.receipts = nil
			}
			switch scenario {
			case "explicit":
				for range 3 {
					step("/a", "/b")
				}
				check("artifacts_incomplete", 1, false, "/b")
				broken = false
				call("collect", true)
				call("collect", false, "/other")
				step("/other")
				check("results_pending", 2, false, "/b")
				call("collect", false, "/b")
				step("/b")
				check("", 3, false)
				return
			case "mixed":
				for range 3 {
					step("/a", output+"b")
				}
				check("artifacts_incomplete", 1, true)
				broken = false
				call("collect", false)
				step(output + "b")
				check("", 2, false)
				return
			case "automatic":
				for range 3 {
					step(output+"a", output+"b")
				}
				check("artifacts_incomplete", 0, true)
			case "disappears":
				step(output + "b")
				step()
				check("results_pending", 0, true)
			}
			broken = false
			call("collect", false, "/other")
			call("collect", true)
			step("/other")
			check("results_pending", 1, true)
			call("collect", false)
			step()
			check("results_pending", 1, true)
			saved := 2
			if scenario == "automatic" {
				call("collect", false)
				step(output + "a")
				check("results_pending", 2, true)
				saved++
			}
			call("collect", false)
			step(output + "b")
			check("", saved, false)
			call("collect", true)
			if scenario == "automatic" {
				call("collect", true, "/fifth")
			}
		})
	}
}

func TestECSJobManifestLimitFailure(t *testing.T) {
	h, s, a := testJobRental(t)
	exit := 0
	d := ecsJobDoc{Key: remoteTestKey, State: "collecting", Exit: &exit, Args: ecsJobArgs{Dirs: []string{"/root/sc/out"}}}
	s.job = store.ECSJob{RentalID: a.QuoteID, UID: s.rental.UID, ID: a.JobID, NextAt: time.Now().UTC()}
	s.job.Document, _ = json.Marshal(d)
	h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
		return rentalCommandResult{ExitCode: 1, Stderr: "job output limit exceeded\n"}, nil
	}
	for range 3 {
		if err := h.stepJob(t.Context(), s, s.job, s.job.NextAt); err != nil {
			t.Fatal(err)
		}
	}
	var final ecsJobDoc
	if err := json.Unmarshal(s.job.Document, &final); err != nil || final.State != "failed" || final.Problem != "artifacts_limit" {
		t.Fatalf("manifest limit: state=%s problem=%s err=%v", final.State, final.Problem, err)
	}
	pending := final.pendingResults()
	if len(pending.Dirs) != 1 || pending.Dirs[0] != "/root/sc/out" {
		t.Fatalf("manifest limit lost pending dirs: %+v", pending)
	}
	a.Action = "exec_status"
	res, data, err := h.call(t.Context(), s.rental.UID, 57, a)
	if err != nil || res == nil || res.IsError {
		t.Fatalf("manifest limit status: %+v %v", res, err)
	}
	view := data.(map[string]any)
	if view["problem"] != "artifacts_limit" || view["pending_results"] == nil {
		t.Fatalf("manifest limit status view: %+v", view)
	}
	text := res.Content[0].(*mcp.TextContent).Text
	if !strings.Contains(text, "最多32个普通文件") || !strings.Contains(text, "打包") {
		t.Fatalf("manifest limit guidance: %s", text)
	}
}

func TestECSJobResultsMissingTreatsLimitAsPending(t *testing.T) {
	results := store.ECSJobResults{Dirs: []string{"/out"}}
	missing := results.Missing(nil, "artifacts_limit", nil)
	if !slices.Equal(missing.Dirs, []string{"/out"}) {
		t.Fatalf("explicit dirs cleared: %+v", missing)
	}
	automatic := store.ECSJobResults{}
	if missing = automatic.Missing(nil, "artifacts_limit", nil); !missing.OutputDir {
		t.Fatalf("automatic output cleared: %+v", missing)
	}
}
