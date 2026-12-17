package server

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/store"
)

type testJobStore struct {
	store.ECSRentalStore
	store.ECSJobStore
	rental   store.ECSRental
	job      store.ECSJob
	receipts []store.ComputeTaskReceipt
	creates  int
}

func (s *testJobStore) GetECSRental(_ context.Context, uid int64, id string) (*store.ECSRental, error) {
	if uid != s.rental.UID || s.rental.ID != id {
		return nil, store.ErrComputeTaskNotFound
	}
	return &s.rental, nil
}
func (s *testJobStore) GetECSJob(_ context.Context, uid int64, rid, id string) (*store.ECSJob, error) {
	j := s.job
	if uid != j.UID || rid != j.RentalID || id != j.ID {
		return nil, store.ErrComputeTaskNotFound
	}
	return &j, nil
}
func (s *testJobStore) CreateECSJob(_ context.Context, j store.ECSJob) error {
	s.job = j
	s.creates++
	return nil
}
func (s *testJobStore) StartECSJob(_ context.Context, j store.ECSJob) error {
	var d ecsJobDoc
	if string(j.Document) != string(s.job.Document) || json.Unmarshal(j.Document, &d) != nil || d.State != "queued" {
		return store.ErrComputeTaskConflict
	}
	d.State, d.Command = "starting", ""
	s.job.Document, _ = json.Marshal(d)
	return nil
}
func (s *testJobStore) SaveECSJob(_ context.Context, j store.ECSJob, rs []store.ComputeTaskReceipt) error {
	s.job = j
	s.receipts = append(s.receipts, rs...)
	return nil
}
func (s *testJobStore) ReopenECSJob(_ context.Context, j store.ECSJob, prev json.RawMessage) error {
	if string(prev) != string(s.job.Document) {
		return store.ErrComputeTaskConflict
	}
	s.job = j
	return nil
}

func testJobRental(t *testing.T) (*ECSRentalHandler, *testJobStore, ecsRentalArgs) {
	h := newRentalExecTestHandler(t)
	now := time.Now().UTC()
	m := rentalExecTestMachine(t, h, "job", now, true)
	m.DueAt = now.Add(15 * time.Minute)
	r, doc := rentalExecTestLease(m)
	r.Document, _ = json.Marshal(doc)
	r.NotifyBotUID = 57
	s := &testJobStore{rental: r}
	h.store = s
	h.SetJobStorage(NewLocalUploadStorage(t.TempDir()))
	var a ecsRentalArgs
	if err := json.Unmarshal([]byte(`{"action":"exec","job_id":"sum-1","background":true,"command":"echo private-command","remind_after_seconds":60,"wake_instruction":"verify sum"}`), &a); err != nil {
		t.Fatal(err)
	}
	a.QuoteID = r.ID
	return h, s, a
}

func TestECSJobExecResultRouting(t *testing.T) {
	for _, field := range []string{"result_files", "result_dirs"} {
		t.Run(field, func(t *testing.T) {
			h, s, a := testJobRental(t)
			h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
				t.Fatal("exec with declared results ran synchronously")
				return rentalCommandResult{}, nil
			}
			a.ecsJobArgs = ecsJobArgs{}
			if err := json.Unmarshal([]byte(`{"`+field+`":["/tmp/report"]}`), &a); err != nil {
				t.Fatal(err)
			}
			res, _, err := h.call(t.Context(), 38, 57, a)
			if err != nil || res == nil || !res.IsError || s.creates != 0 {
				t.Fatalf("missing job_id: %v %+v creates=%d", err, res, s.creates)
			}
			text := res.Content[0].(*mcp.TextContent).Text
			if !strings.Contains(text, "未执行") || !strings.Contains(text, "background=true") || !strings.Contains(text, "job_id") {
				t.Fatalf("missing managed retry guidance: %s", text)
			}

			a.JobID = "report-1"
			for _, background := range []bool{false, true} {
				a.Background = background
				res, data, err := h.call(t.Context(), 38, 57, a)
				if err != nil || res == nil || res.IsError || s.creates != 1 || data.(map[string]any)["state"] != "queued" {
					t.Fatalf("background=%t: %v %+v creates=%d", background, err, res, s.creates)
				}
			}
			var doc ecsJobDoc
			if err := json.Unmarshal(s.job.Document, &doc); err != nil || !doc.Args.Background || !slices.Equal(doc.Args.Files, a.Files) || !slices.Equal(doc.Args.Dirs, a.Dirs) {
				t.Fatalf("lost declared results: %v %+v", err, doc.Args)
			}
		})
	}
}

func TestECSJobExecWithoutResultsStaysSynchronous(t *testing.T) {
	h, s, a := testJobRental(t)
	a.ecsJobArgs = ecsJobArgs{}
	calls := 0
	h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
		calls++
		return rentalCommandResult{Stdout: "ok"}, nil
	}
	res, data, err := h.call(t.Context(), 38, 57, a)
	if err != nil || res == nil || res.IsError || calls != 1 || s.creates != 0 || data.(map[string]any)["stdout"] != "ok" {
		t.Fatalf("sync exec: %v %+v calls=%d creates=%d", err, res, calls, s.creates)
	}
	text := res.Content[0].(*mcp.TextContent).Text
	for _, want := range []string{"不自动归档", "background=true", "job_id", "$CATS_OUTPUT_DIR", "list_artifacts", "release"} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q in %s", want, text)
		}
	}
}

func TestECSJobArtifactSchema(t *testing.T) {
	schema := computeTaskInputSchema(3600)
	addECSRentalInputSchema(schema, ecsRentalConfig{MaxMachines: 1})
	branches := map[string][]string{}
	for _, raw := range schema["oneOf"].([]any) {
		branch := raw.(map[string]any)
		props := branch["properties"].(map[string]any)
		if props["mode"].(map[string]any)["const"] == "ecs" {
			action := props["action"].(map[string]any)["const"].(string)
			branches[action] = branch["required"].([]string)
		}
	}
	for _, action := range []string{"exec_status", "exec_logs", "collect", "list_artifacts", "get_artifact"} {
		required := branches[action]
		if !slices.Contains(required, "quote_id") || !slices.Contains(required, "job_id") || (action == "get_artifact" && !slices.Contains(required, "artifact_id")) {
			t.Errorf("missing or incomplete schema for %s: %v", action, required)
		}
	}
}

func TestECSJobGuidance(t *testing.T) {
	on, off := true, false
	for _, tc := range []struct {
		name string
		wake *bool
		want bool
	}{{"default", nil, true}, {"enabled", &on, true}, {"disabled", &off, false}} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			h, s, a := testJobRental(t)
			a.Wake = tc.wake
			check := func(action, state string, terminal bool) {
				t.Helper()
				a.Action = action
				res, data, err := h.call(ctx, 38, 57, a)
				if err != nil || res == nil || res.IsError {
					t.Fatalf("%s: %v %+v", action, err, res)
				}
				view := data.(map[string]any)
				if view["wake_on_finish"] != tc.want || view["state"] != state || view["terminal"] != terminal || view["wake_instruction"] != "verify sum" {
					t.Fatalf("%s: %+v", action, view)
				}
				text := res.Content[0].(*mcp.TextContent).Text
				if strings.Contains(text, "自动回执") != (!terminal && tc.want) {
					t.Fatalf("misleading wake guidance: %s", text)
				}
				want := []string{"已托管", "不要 sleep", "循环查询 exec_status/exec_logs", "不要重复执行或 release", "按需查"}
				if terminal {
					want = []string{"不等于业务成功", "内部失败", "list_artifacts", "聊天交付", "发送附件"}
				} else if tc.want {
					want = append(want, "无其他工作", "简短告知用户", "结束当前回合", "quote_id", "job_id", "job_completed", "job_failed")
				} else {
					want = append(want, "成功不会自动唤醒", "job_failed", "按需用 exec_status")
				}
				if state == "collecting" {
					want = append(want, "暂不可取不代表永久失败", "本次收集结束后", "发送附件")
				}
				for _, part := range want {
					if !strings.Contains(text, part) {
						t.Fatalf("%s missing %q: %s", action, part, text)
					}
				}
			}
			check("exec", "queued", false)
			// Follow-up requests cannot override the original job's wake policy.
			opposite := !tc.want
			a.Wake = &opposite
			step := func(stdout string) {
				t.Helper()
				h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
					return rentalCommandResult{Stdout: stdout}, nil
				}
				if err := h.stepJob(ctx, s, s.job, s.job.NextAt); err != nil {
					t.Fatal(err)
				}
			}
			step("")
			check("exec_status", "starting", false)
			step("running -1  \n")
			check("exec_logs", "running", false)
			step("completed 0  \n")
			check("list_artifacts", "collecting", false)
			step("0\n")
			check("exec_status", "completed", true)
			a.Files = []string{"/tmp/result.txt"}
			check("collect", "collecting", false)
			a.Action, a.ArtifactID = "get_artifact", "pending"
			res, _, err := h.call(ctx, 38, 57, a)
			if err != nil || !res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "暂不可取") {
				t.Fatalf("pending artifact: %v %+v", err, res)
			}
			step("0\n")
			check("exec_status", "failed", true)
			if (tc.want && len(s.receipts) != 2) || (!tc.want && len(s.receipts) != 1) || s.receipts[len(s.receipts)-1].Status != "job_failed" {
				t.Fatalf("unexpected receipts: %d", len(s.receipts))
			}
		})
	}
}

func TestECSJobReceiptAndArtifactLifecycle(t *testing.T) {
	ctx := context.Background()
	h, s, a := testJobRental(t)
	h.metrics = &transferMetrics{}
	call := func(uid int64, action string, fail bool) map[string]any {
		t.Helper()
		args := a
		args.Action = action
		res, v, e := h.call(ctx, uid, 57, args)
		if e != nil || res == nil || res.IsError != fail {
			t.Fatalf("%s: %v %+v", action, e, res)
		}
		if fail {
			return nil
		}
		return v.(map[string]any)
	}
	call(38, "exec", false)
	call(38, "exec", false)
	if s.creates != 1 || strings.Contains(string(s.job.Document), a.Command) {
		t.Fatal("not idempotent or stored plaintext")
	}
	a.Command += " changed"
	call(38, "exec", true)
	now := s.job.NextAt
	var d ecsJobDoc
	step := func() {
		t.Helper()
		if err := h.stepJob(ctx, s, s.job, now); err != nil {
			t.Fatal(err)
		}
		if json.Unmarshal(s.job.Document, &d) != nil {
			t.Fatal("invalid checkpoint")
		}
		now = now.Add(7 * time.Second)
	}
	body := "sum=42"
	sha := fmt.Sprintf("%x", sha256.Sum256([]byte(body)))
	manifest := fmt.Sprintf("1\n%d %s %s\n", len(body), sha, base64.StdEncoding.EncodeToString([]byte("/tmp/sum.txt")))
	n := 0
	h.commandRunner = func(_ context.Context, host, pass, fp, script string, _ rentalCommandOptions) (rentalCommandResult, error) {
		n++
		if host != "192.168.3.77" || pass == "" || fp == "" {
			t.Fatal("missing private route")
		}
		switch n {
		case 1:
			return rentalCommandResult{}, errors.New("lost launch reply")
		case 2:
			if script != jobProbeScript(d.Key) {
				t.Fatal("uncertain launch repeated")
			}
			return rentalCommandResult{Stdout: "running -1  \n"}, nil
		case 3:
			return rentalCommandResult{Stdout: "completed 0 c3VtPTQy \n"}, nil
		default:
			return rentalCommandResult{Stdout: manifest}, nil
		}
	}
	transfers := 0
	h.jobStream = func(_ context.Context, _ jobTarget, _ string, w io.Writer) error {
		transfers++
		_, err := io.WriteString(w, body)
		return err
	}
	step()
	now = now.Add(time.Minute)
	step()
	step()
	if d.State != "collecting" || len(s.receipts) != 1 || s.receipts[0].Status != "job_reminder" {
		t.Fatal("premature success or missing reminder")
	}
	if !strings.Contains(string(s.receipts[0].Payload), "结束当前回合") {
		t.Fatal("reminder must not invite polling")
	}
	step()
	if d.State != "completed" || len(d.Artifacts) != 1 || len(s.receipts) != 2 || !s.job.NextAt.IsZero() {
		t.Fatal("missing result")
	}
	var msg MsgComputeTaskReceipt
	rec := s.receipts[1]
	if json.Unmarshal(rec.Payload, &msg) != nil || msg.Kind != "ecs" || msg.Event != "job_completed" || msg.Status != msg.Event || msg.ReceiptID != rec.ReceiptID || rec.NotifyBotUID != 57 || !strings.Contains(string(msg.Progress), "job_id=sum-1") || strings.Contains(string(rec.Payload), d.Key) || strings.Contains(string(rec.Payload), body) {
		t.Fatal("bad receipt contract")
	}
	if msg.JobID != "sum-1" {
		t.Fatal("missing structured job ID")
	}
	if strings.Contains(string(s.job.Document), body) || !strings.Contains(string(call(38, "exec_logs", false)["logs"].(json.RawMessage)), body) {
		t.Fatal("logs not protected or missing")
	}
	a.Files = []string{"/tmp/sum.txt"}
	call(38, "collect", false)
	step()
	checkTransferCounts(t, h.metrics, map[string][2]int64{"archive_saved": {1, int64(len(body))}})
	if transfers != 1 || len(s.receipts) != 3 || s.receipts[2].ReceiptID == rec.ReceiptID {
		t.Fatal("collection dedup")
	}
	if !strings.Contains(string(s.receipts[2].Payload), "发送附件") || !strings.Contains(string(msg.Progress), "内部失败") {
		t.Fatal("missing verification or delivery guidance")
	}
	s.rental.ReleaseMask = 1
	s.rental.State = store.ECSRentalSettled
	call(38, "collect", true)
	call(38, "list_artifacts", false)
	a.ArtifactID = d.Artifacts[0].ID
	call(39, "get_artifact", true)
	a.MaxBytes = 4
	first := call(38, "get_artifact", false)
	a.Offset = first["next_offset_bytes"].(int64)
	second := call(38, "get_artifact", false)
	if first["name"] != "sum.txt" || second["name"] != "sum.txt" {
		t.Fatal("missing artifact name")
	}
	if first["content_base64"] != "c3VtPQ==" || second["content_base64"] != "NDI=" || second["sha256"] != sha || second["next_offset_bytes"] != nil {
		t.Fatal("corrupt result after release")
	}
	upload := NewUploadHandler(t.TempDir(), "")
	upload.SetStorage(h.jobStorage)
	rr := httptest.NewRecorder()
	upload.HandleServeFile(rr, httptest.NewRequest("GET", "/"+jobObjectKey(d, a.ArtifactID), nil))
	if rr.Code != 404 {
		t.Fatal("public access to job file")
	}
}

func TestECSJobFailsClosed(t *testing.T) {
	for _, scenario := range []string{"timeout", "broken_upload", "released"} {
		t.Run(scenario, func(t *testing.T) {
			h, s, a := testJobRental(t)
			h.metrics = &transferMetrics{}
			ctx := context.Background()
			wake := false
			a.Wake = &wake
			res, _, err := h.call(ctx, 38, 57, a)
			if err != nil || res.IsError {
				t.Fatal("submit")
			}
			n := 0
			h.commandRunner = func(_ context.Context, _, _, _, _ string, _ rentalCommandOptions) (rentalCommandResult, error) {
				n++
				switch n {
				case 1:
					return rentalCommandResult{}, nil
				case 2:
					if scenario == "timeout" {
						return rentalCommandResult{Stdout: "timeout 124  \n"}, nil
					}
					return rentalCommandResult{Stdout: "completed 0  \n"}, nil
				}
				if scenario == "timeout" {
					return rentalCommandResult{Stdout: "0\n"}, nil
				}
				return rentalCommandResult{Stdout: "1\n1 " + strings.Repeat("0", 64) + " L3RtcC94\n"}, nil
			}
			h.jobStream = func(_ context.Context, _ jobTarget, _ string, w io.Writer) error {
				_, err := io.WriteString(w, "x")
				return err
			}
			if scenario == "released" {
				s.rental.ReleaseMask = 1
			}
			for i := 0; i < 6 && !s.job.NextAt.IsZero(); i++ {
				if err = h.stepJob(ctx, s, s.job, s.job.NextAt); err != nil {
					t.Fatal(err)
				}
			}
			var d ecsJobDoc
			if json.Unmarshal(s.job.Document, &d) != nil || !s.job.NextAt.IsZero() || len(s.receipts) != 1 || s.receipts[0].Status != "job_failed" || len(d.Artifacts) != 0 {
				t.Fatal("missing failure")
			}
			if !strings.Contains(string(s.receipts[0].Payload), "内部失败") || strings.Contains(string(s.receipts[0].Payload), "结束当前回合") {
				t.Fatal("failure receipt must guide verification, not waiting")
			}
			if scenario == "broken_upload" {
				checkTransferCounts(t, h.metrics, map[string][2]int64{"archive_error": {int64(n - 2), 0}})
			} else {
				checkTransferCounts(t, h.metrics, nil)
			}
			if scenario == "released" && n != 0 || scenario == "timeout" && d.State != "timeout" || scenario == "broken_upload" && d.Problem != "artifacts_incomplete" {
				t.Fatalf("%s: %s %s", scenario, d.State, d.Problem)
			}
		})
	}
}

func TestECSJobZOSRange(t *testing.T) {
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Range") != "bytes=4-5" {
			t.Errorf("unexpected range %q", r.Header.Get("Range"))
		}
		w.Header().Set("Last-Modified", "Mon, 09 Nov 2026 00:00:00 GMT")
		w.Header().Set("Content-Range", "bytes 4-5/6")
		w.WriteHeader(http.StatusPartialContent)
		_, _ = io.WriteString(w, "42")
	}))
	defer endpoint.Close()
	storage, err := newZOSUploadStorage(zosUploadConfig{Endpoint: endpoint.URL, Region: "cn-huanan-02", Bucket: "test-bucket", AccessKeyID: "test-key", SecretAccessKey: "test-secret"})
	if err != nil {
		t.Fatal(err)
	}
	h := &ECSRentalHandler{jobStorage: storage}
	d := ecsJobDoc{Key: "example", Artifacts: []jobArtifact{{ID: "f", Path: "/tmp/sum.txt", Size: 6}}}
	result, data, err := h.getJobArtifact(context.Background(), d, ecsRentalArgs{ecsJobArgs: ecsJobArgs{ArtifactID: "f", Offset: 4}})
	if err != nil || (result != nil && result.IsError) || data.(map[string]any)["content_base64"] != "NDI=" {
		t.Fatal("range read failed")
	}
}

type heartbeatJobStore struct {
	*testJobStore
	renew func(context.Context) error
	saves int
}

func (s *heartbeatJobStore) RenewECSJob(ctx context.Context, j store.ECSJob, lease time.Duration) error {
	if lease != time.Minute || j.LeaseID != s.job.LeaseID || j.ID != s.job.ID {
		return errors.New("wrong claim")
	}
	return s.renew(ctx)
}

func (s *heartbeatJobStore) SaveECSJob(ctx context.Context, j store.ECSJob, rs []store.ComputeTaskReceipt) error {
	s.saves++
	return s.testJobStore.SaveECSJob(ctx, j, rs)
}

func TestECSJobHeartbeatCollection(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h, base, _ := testJobRental(t)
		exit := 0
		base.job = store.ECSJob{UID: base.rental.UID, RentalID: base.rental.ID, ID: "job", LeaseID: "owner", NextAt: time.Now()}
		base.job.Document, _ = json.Marshal(ecsJobDoc{Key: remoteTestKey, State: "collecting", Exit: &exit})
		renewed := 0
		s := &heartbeatJobStore{testJobStore: base, renew: func(context.Context) error {
			renewed++
			return nil
		}}
		h.commandRunner = func(ctx context.Context, _, _, _, script string, opt rentalCommandOptions) (rentalCommandResult, error) {
			deadline, _ := ctx.Deadline()
			if time.Until(deadline) != 45*time.Minute || opt.Timeout != 10*time.Minute || script != jobManifestScript(remoteTestKey, nil, nil) {
				t.Fatal("collection deadline or command changed")
			}
			time.Sleep(76 * time.Second)
			return rentalCommandResult{Stdout: "0\n"}, ctx.Err()
		}
		if err := h.stepJob(t.Context(), s, s.job, time.Now()); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Minute)
		if renewed != 5 || s.saves != 1 || !s.job.NextAt.IsZero() || len(s.receipts) != 1 || s.receipts[0].Status != "job_completed" {
			t.Fatalf("renewals=%d saves=%d receipts=%d", renewed, s.saves, len(s.receipts))
		}
	})
}

func TestECSJobLeaseLossAndRecovery(t *testing.T) {
	for _, failure := range []error{store.ErrComputeTaskConflict, errors.New("database unavailable"), context.DeadlineExceeded} {
		t.Run(failure.Error(), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h, base, a := testJobRental(t)
				ctx := t.Context()
				if res, _, err := h.call(ctx, 38, 57, a); err != nil || res.IsError {
					t.Fatal("submit")
				}
				s := &heartbeatJobStore{testJobStore: base, renew: func(ctx context.Context) error {
					if failure == context.DeadlineExceeded {
						<-ctx.Done()
						return ctx.Err()
					}
					return failure
				}}
				s.job.LeaseID = "old"
				var d ecsJobDoc
				h.commandRunner = func(step context.Context, _, _, _, _ string, _ rentalCommandOptions) (rentalCommandResult, error) {
					if json.Unmarshal(s.job.Document, &d) != nil || d.State != "starting" || d.Command != "" {
						t.Fatal("launch not durably fenced")
					}
					<-step.Done()
					return rentalCommandResult{}, nil // late SSH success must not be saved
				}
				start := time.Now()
				err := h.stepJob(ctx, s, s.job, start)
				if !errors.Is(err, failure) || time.Since(start) >= time.Minute || s.saves != 0 || len(s.receipts) != 0 {
					t.Fatalf("loss: %v after %v, saves=%d", err, time.Since(start), s.saves)
				}
				time.Sleep(time.Minute)
				s.job.LeaseID = "successor"
				for _, reply := range []string{"running -1  \n", "completed 0  \n", "0\n"} {
					h.commandRunner = func(_ context.Context, _, _, _, script string, _ rentalCommandOptions) (rentalCommandResult, error) {
						want := jobProbeScript(d.Key)
						if reply == "0\n" {
							want = jobManifestScript(d.Key, nil, nil)
						}
						if script != want {
							t.Fatal("replayed command or wrong recovery phase")
						}
						return rentalCommandResult{Stdout: reply}, nil
					}
					if err := h.stepJob(ctx, s, s.job, time.Now()); err != nil {
						t.Fatal(err)
					}
				}
				if !s.job.NextAt.IsZero() || s.saves != 3 || s.receipts[len(s.receipts)-1].Status != "job_completed" {
					t.Fatal("recovery incomplete")
				}
			})
		})
	}
}

func TestECSJobProcessLost(t *testing.T) {
	for _, reply := range []string{"missing -1  \n", "lost -1  \n"} {
		h, s, _ := testJobRental(t)
		s.job = store.ECSJob{UID: s.rental.UID, RentalID: s.rental.ID, ID: "job", LeaseID: "owner", NextAt: time.Now()}
		s.job.Document, _ = json.Marshal(ecsJobDoc{Key: remoteTestKey, State: "running", Logs: "previous"})
		h.commandRunner = func(_ context.Context, _, _, _, script string, _ rentalCommandOptions) (rentalCommandResult, error) {
			if script != jobProbeScript(remoteTestKey) {
				t.Fatal("replayed command")
			}
			return rentalCommandResult{Stdout: reply}, nil
		}
		if err := h.stepJob(t.Context(), s, s.job, time.Now()); err != nil {
			t.Fatal(err)
		}
		var d ecsJobDoc
		if json.Unmarshal(s.job.Document, &d) != nil || d.State != "failed" || d.Exit != nil || d.Logs != "previous" || !s.job.NextAt.IsZero() || len(s.receipts) != 1 || s.receipts[0].Status != "job_failed" || !strings.Contains(string(s.receipts[0].Payload), "process_lost") {
			t.Fatalf("lost process not reported: %s", s.job.Document)
		}
	}
}
