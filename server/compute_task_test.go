package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/store"
)

type computeSettlementStore struct {
	store.ComputeTaskStore
	run      *store.ComputeTaskRun
	charged  int64
	finished bool
}

func (s *computeSettlementStore) GetComputeTaskForWorker(context.Context, string) (*store.ComputeTaskRun, error) {
	return s.run, nil
}

func (s *computeSettlementStore) FinishComputeTask(_ context.Context, _, _ string, _ store.ComputeTaskProgress, charge int64, success bool, _ time.Time) error {
	s.charged, s.finished = charge, success
	return nil
}

func TestComputeWorkerRequiresSavedReleaseBeforeSettlement(t *testing.T) {
	id := "hpc_" + strings.Repeat("1", 32)
	lease := "hpc_" + strings.Repeat("2", 32)
	confirmed := time.Now().UTC().Add(-time.Hour)
	started := confirmed.Add(time.Minute)
	released := started.Add(20 * time.Minute)
	st := &computeSettlementStore{run: &store.ComputeTaskRun{
		ConfirmedAt: &confirmed,
		ComputeTaskQuote: store.ComputeTaskQuote{
			Spec:     store.ComputeTaskSpec{Nodes: 2, LogicalCPUs: 2, MemoryMiB: 1024, WallSeconds: 60},
			Rate:     store.ComputeTaskRate{UnitsPerNodePeriod: 30_000_000, PeriodSeconds: 3600, IncrementSeconds: 60},
			MaxUnits: 900_000, MaxNodeSeconds: 600,
		},
	}}
	handler := &ComputeTaskHandler{store: st, workerToken: strings.Repeat("t", 32)}
	progress := store.ComputeTaskProgress{
		Phase: "released", QueueID: "pt-owned", QueueCreateOperation: "job-create", QueueDeleteOperation: "job-delete",
		ExpandOperation: "job-expand", ShrinkOperation: "job-shrink", ProvisionStartedAt: &started, ReleasedAt: &released,
		NodeIDs: []string{"nd-a", "nd-b"}, NodeNames: []string{"wn1", "wn2"}, InstanceIDs: []string{"ecs-a", "ecs-b"}, VolumeIDs: []string{"evs-a", "evs-b"},
		SlurmJobID: "12", SlurmState: "COMPLETED", SlurmExitCode: "0:0", SlurmNodeList: []string{"wn2", "wn1"}, SlurmElapsed: 15, SlurmAllocatedCPUs: 4,
	}
	for _, tc := range []struct {
		name   string
		change func(*store.ComputeTaskProgress)
		saved  bool
		want   int
	}{
		{name: "unpersisted", want: http.StatusUnprocessableEntity},
		{name: "disk still present", change: func(p *store.ComputeTaskProgress) { p.ReleasedAt = nil }, saved: true, want: http.StatusUnprocessableEntity},
		{name: "unverified shrink", change: func(p *store.ComputeTaskProgress) { p.ShrinkOperation = "" }, saved: true, want: http.StatusUnprocessableEntity},
		{name: "different Slurm nodes", change: func(p *store.ComputeTaskProgress) { p.SlurmNodeList = []string{"wn1", "wn3"} }, saved: true, want: http.StatusUnprocessableEntity},
		{name: "settle at the confirmed cap", saved: true, want: http.StatusNoContent},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := progress
			if tc.change != nil {
				tc.change(&p)
			}
			if tc.saved {
				st.run.Progress = p
			}
			body, err := json.Marshal(map[string]any{"action": "finish", "quote_id": id, "lease": lease, "progress": p})
			if err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, computeTaskWorkerRoute, strings.NewReader(string(body)))
			req.Header.Set("Authorization", "Bearer "+handler.workerToken)
			response := httptest.NewRecorder()
			handler.serveWorker(response, req)
			if response.Code != tc.want {
				t.Fatalf("HTTP %d, want %d: %s", response.Code, tc.want, response.Body)
			}
			if tc.want == http.StatusNoContent && (!st.finished || st.charged != st.run.MaxUnits) {
				t.Fatalf("settlement: success=%v charged=%d", st.finished, st.charged)
			}
		})
	}
}

type computeTaskMCPStore struct {
	store.ComputeTaskStore
	uid   int64
	quote store.ComputeTaskQuote
}

func (s *computeTaskMCPStore) CreateComputeTaskQuote(_ context.Context, uid int64, quote store.ComputeTaskQuote) error {
	s.uid, s.quote = uid, quote
	return nil
}

func (s *computeTaskMCPStore) GetComputeTask(_ context.Context, uid int64, id string) (*store.ComputeTaskRun, error) {
	if uid != s.uid || id != s.quote.ID {
		return nil, store.ErrComputeTaskNotFound
	}
	return &store.ComputeTaskRun{ComputeTaskQuote: s.quote, State: "quoted"}, nil
}

func (s *computeTaskMCPStore) ConfirmComputeTask(_ context.Context, uid int64, id string, maxUnits int64, now time.Time) (*store.ComputeTaskRun, error) {
	if uid != s.uid || id != s.quote.ID {
		return nil, store.ErrComputeTaskNotFound
	}
	if maxUnits != s.quote.MaxUnits {
		return nil, store.ErrComputeTaskConflict
	}
	return &store.ComputeTaskRun{ComputeTaskQuote: s.quote, State: "queued", ConfirmedAt: &now}, nil
}

// 回执目标：报价时把发起报价的 bot 记进报价快照，结算后由投递器先推给它。
// 只有调用方自己名下的 bot 才能登记——回执绝不能落到别人的会话里。
func TestComputeTaskMCPQuoteRecordsNotifyBot(t *testing.T) {
	const uid, botUID = 461, 962
	ctx := context.Background()
	newHandler := func(identity ServiceAgentBotIdentity) (*ServiceAgentsMCPHandler, *computeTaskMCPStore) {
		st := &computeTaskMCPStore{}
		handler := NewServiceAgentsMCPHandler(newFakeServiceAgentStore())
		handler.SetBotIdentity(identity)
		handler.SetComputeTasks(&ComputeTaskHandler{
			store: st, allowed: map[int64]bool{uid: true}, maxWallSeconds: 3600,
			catalog: []computeTaskSKU{{
				ID: "c8e.large.2", LogicalCPUs: 2, MemoryMiB: 3584,
				Tariff: computeSlurmRate{CNYMicrosPerNode: 300_000, PeriodS: 3600, IncrementS: 60, ValidUntil: time.Now().Add(time.Hour)},
			}},
		})
		handler.NotifySubscriptionChanged(uid)
		return handler, st
	}
	handler, st := newHandler(newFakeBotIdentity(botUID, uid, nil))
	server := httptest.NewServer(mcpAuthStub(uid, handler))
	t.Cleanup(server.Close)
	session := newMCPSession(t, server.URL)
	spec := store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 2, MemoryMiB: 1024, WallSeconds: 600}
	quoted, err := session.CallTool(ctx, &mcp.CallToolParams{Name: computeToolName, Arguments: map[string]any{
		"action": "quote", "task": spec, "bot_uid": botUID,
	}})
	if err != nil || quoted.IsError {
		t.Fatalf("quote with bot identity: result=%+v err=%v", quoted, err)
	}
	if st.quote.NotifyBotUID != botUID || st.uid != uid {
		t.Fatalf("stored notify target %d for uid %d, want bot %d", st.quote.NotifyBotUID, st.uid, botUID)
	}

	// 别人的 bot：整笔报价都不应该落地。
	other, otherStore := newHandler(newFakeBotIdentity(botUID, uid+1, nil))
	otherServer := httptest.NewServer(mcpAuthStub(uid, other))
	t.Cleanup(otherServer.Close)
	otherSession := newMCPSession(t, otherServer.URL)
	rejected, err := otherSession.CallTool(ctx, &mcp.CallToolParams{Name: computeToolName, Arguments: map[string]any{
		"action": "quote", "task": spec, "bot_uid": botUID,
	}})
	if err != nil || !rejected.IsError || otherStore.quote.ID != "" {
		t.Fatalf("quote must reject a bot owned by someone else: result=%+v err=%v quote=%q",
			rejected, err, otherStore.quote.ID)
	}

	// 未注入 bot 身份（老装配）：带 bot_uid 的调用显式失败，而不是静默降级。
	plain, plainStore := newHandler(nil)
	plainServer := httptest.NewServer(mcpAuthStub(uid, plain))
	t.Cleanup(plainServer.Close)
	plainSession := newMCPSession(t, plainServer.URL)
	unavailable, err := plainSession.CallTool(ctx, &mcp.CallToolParams{Name: computeToolName, Arguments: map[string]any{
		"action": "quote", "task": spec, "bot_uid": botUID,
	}})
	if err != nil || !unavailable.IsError || plainStore.quote.ID != "" {
		t.Fatalf("quote without bot identity source must fail: result=%+v err=%v", unavailable, err)
	}
}

func TestComputeTaskMCPQuoteAndStatus(t *testing.T) {
	const uid = 441
	st := &computeTaskMCPStore{}
	handler := NewServiceAgentsMCPHandler(newFakeServiceAgentStore())
	handler.SetComputeTasks(&ComputeTaskHandler{
		store: st, allowed: map[int64]bool{uid: true},
		maxWallSeconds: 3600,
		catalog: []computeTaskSKU{{
			ID: "c8e.large.2", LogicalCPUs: 2, MemoryMiB: 3584,
			Tariff: computeSlurmRate{CNYMicrosPerNode: 300_000, PeriodS: 3600, IncrementS: 60, ValidUntil: time.Now().Add(time.Hour)},
		}, {
			ID: "expired", LogicalCPUs: 16, MemoryMiB: 32_768,
			Tariff: computeSlurmRate{CNYMicrosPerNode: 300_000, PeriodS: 3600, IncrementS: 60, ValidUntil: time.Now().Add(-time.Hour)},
		}},
	})
	allowed := httptest.NewServer(mcpAuthStub(uid, handler))
	t.Cleanup(allowed.Close)
	other := httptest.NewServer(mcpAuthStub(uid+1, handler))
	t.Cleanup(other.Close)
	session := newMCPSession(t, allowed.URL)
	handler.NotifySubscriptionChanged(uid)
	names := testToolNames(t, session)
	otherNames := testToolNames(t, newMCPSession(t, other.URL))
	if !containsName(names, computeToolName) || containsName(otherNames, computeToolName) {
		t.Fatalf("unexpected unified tool visibility: allowed=%v other=%v", names, otherNames)
	}
	ctx := context.Background()
	directory, err := session.CallTool(ctx, &mcp.CallToolParams{Name: computeToolName, Arguments: map[string]any{"action": "catalog"}})
	if err != nil || directory.IsError {
		t.Fatalf("catalog: result=%+v err=%v", directory, err)
	}
	var catalog struct {
		SKUs []struct {
			ID            string                `json:"id"`
			Rate          store.ComputeTaskRate `json:"rate"`
			ReviewOverdue bool                  `json:"review_overdue"`
		} `json:"skus"`
		MaxNodesPerTask int `json:"max_nodes_per_task"`
		MaxWallSeconds  int `json:"max_wall_seconds"`
	}
	if err := json.Unmarshal([]byte(directory.Content[1].(*mcp.TextContent).Text), &catalog); err != nil {
		t.Fatal(err)
	}
	if len(catalog.SKUs) != 2 || catalog.SKUs[0].ID != "c8e.large.2" || catalog.SKUs[0].ReviewOverdue ||
		catalog.SKUs[1].ID != "expired" || !catalog.SKUs[1].ReviewOverdue ||
		catalog.MaxNodesPerTask != computeTaskMaxNodes || catalog.MaxWallSeconds != 3600 || st.quote.ID != "" {
		t.Fatalf("invalid read-only catalog result: %+v", catalog)
	}
	// A lapsed review date must be visible, but it must never hide the SKU: the last
	// confirmed price still quotes, which is what kept the entry point down before.
	if text := directory.Content[0].(*mcp.TextContent).Text; !strings.Contains(text, "已过复核日期") {
		t.Fatalf("overdue tariff is silent: %s", text)
	}
	// Callers describe the job shape only; the platform derives the billing ceiling and
	// ignores any caller-supplied value.
	spec := store.ComputeTaskSpec{Nodes: 2, LogicalCPUs: 2, MemoryMiB: 1024, WallSeconds: 1800, MaxResourceSecondsPerNode: 60}
	invalidLong := spec
	invalidLong.WallSeconds = 3660
	invalid, err := session.CallTool(ctx, &mcp.CallToolParams{Name: computeToolName, Arguments: map[string]any{"action": "quote", "task": invalidLong}})
	if err != nil || !invalid.IsError || st.quote.ID != "" {
		t.Fatalf("quote above configured limit: result=%+v err=%v", invalid, err)
	}
	quoted, err := session.CallTool(ctx, &mcp.CallToolParams{Name: computeToolName, Arguments: map[string]any{"action": "quote", "task": spec}})
	if err != nil || quoted.IsError {
		t.Fatalf("quote: result=%+v err=%v", quoted, err)
	}
	ceiling, ok := computeTaskBillingCeiling(spec.WallSeconds, spec.Nodes)
	oneNode, okNode := computeTaskCharge(catalog.SKUs[0].Rate, 1, ceiling)
	if !ok || !okNode || ceiling != 1800 || oneNode != 15_000_000 {
		t.Fatalf("derived ceiling %d one-node charge %d (%v/%v)", ceiling, oneNode, ok, okNode)
	}
	if st.uid != uid || st.quote.Spec.WallSeconds != spec.WallSeconds || st.quote.Spec.MaxResourceSecondsPerNode != int(ceiling) ||
		st.quote.MaxUnits != 2*oneNode || st.quote.MaxNodeSeconds != 2*ceiling || !computeTaskIDPattern.MatchString(st.quote.ID) {
		t.Fatalf("stored quote for %d: %+v", st.uid, st.quote)
	}
	// The quote hands the caller a quote id and its ceiling; confirmation happens
	// in the conversation, so no page URL is emitted any more.
	if !strings.Contains(quoted.Content[0].(*mcp.TextContent).Text, "confirm（quote_id + max_units）") {
		t.Fatalf("quote must explain how to confirm: %+v", quoted.Content)
	}
	var quotePayload map[string]any
	if err := json.Unmarshal([]byte(quoted.Content[1].(*mcp.TextContent).Text), &quotePayload); err != nil {
		t.Fatal(err)
	}
	if _, ok := quotePayload["confirm_url"]; ok {
		t.Fatalf("quote must not carry a confirmation link any more: %+v", quotePayload)
	}
	status, err := session.CallTool(ctx, &mcp.CallToolParams{Name: computeToolName, Arguments: map[string]any{"action": "status", "quote_id": st.quote.ID}})
	if err != nil || status.IsError || !strings.Contains(status.Content[0].(*mcp.TextContent).Text, "已报价") {
		t.Fatalf("status: result=%+v err=%v", status, err)
	}
	// Confirming in the conversation reserves the ceiling; the ceiling must be
	// echoed back so a caller cannot confirm a price it never saw.
	wrongCeiling, err := session.CallTool(ctx, &mcp.CallToolParams{Name: computeToolName, Arguments: map[string]any{
		"action": "confirm", "quote_id": st.quote.ID, "max_units": st.quote.MaxUnits + 1,
	}})
	if err != nil || !wrongCeiling.IsError {
		t.Fatalf("confirm with a different ceiling must fail: result=%+v err=%v", wrongCeiling, err)
	}
	confirmed, err := session.CallTool(ctx, &mcp.CallToolParams{Name: computeToolName, Arguments: map[string]any{
		"action": "confirm", "quote_id": st.quote.ID, "max_units": st.quote.MaxUnits,
	}})
	if err != nil || confirmed.IsError {
		t.Fatalf("confirm: result=%+v err=%v", confirmed, err)
	}
	if !strings.Contains(confirmed.Content[0].(*mcp.TextContent).Text, "已确认报价") {
		t.Fatalf("confirm must acknowledge the reservation: %+v", confirmed.Content)
	}
	var queued struct {
		State        string `json:"state"`
		ChargedUnits *int64 `json:"charged_units"`
	}
	if err := json.Unmarshal([]byte(confirmed.Content[1].(*mcp.TextContent).Text), &queued); err != nil {
		t.Fatal(err)
	}
	if queued.State != "queued" || queued.ChargedUnits != nil {
		t.Fatalf("confirmed task must be queued without a charge: %+v", queued)
	}
}
func TestComputeTaskAdmissionPolicyFromEnv(t *testing.T) {
	for _, name := range []string{
		"CATSCOMPANY_COMPUTE_MAX_TOTAL_NODES",
		"CATSCOMPANY_COMPUTE_MAX_CONCURRENT_TASKS",
		"CATSCOMPANY_COMPUTE_MAX_USER_NODES",
		"CATSCOMPANY_COMPUTE_MAX_USER_TASKS",
	} {
		t.Setenv(name, "")
	}
	policy, err := computeTaskAdmissionPolicyFromEnv()
	if err != nil || !policy.Unlimited() {
		t.Fatalf("empty capacity settings must keep unlimited behavior: %#v %v", policy, err)
	}
	t.Setenv("CATSCOMPANY_COMPUTE_MAX_TOTAL_NODES", "8")
	t.Setenv("CATSCOMPANY_COMPUTE_MAX_CONCURRENT_TASKS", "3")
	t.Setenv("CATSCOMPANY_COMPUTE_MAX_USER_NODES", "2")
	t.Setenv("CATSCOMPANY_COMPUTE_MAX_USER_TASKS", "1")
	policy, err = computeTaskAdmissionPolicyFromEnv()
	if err != nil || policy != (store.ComputeTaskAdmissionPolicy{MaxTotalNodes: 8, MaxConcurrentTasks: 3, MaxUserNodes: 2, MaxUserTasks: 1}) {
		t.Fatalf("capacity settings must parse as a shared policy: %#v %v", policy, err)
	}
	for _, tc := range []struct {
		name  string
		value string
	}{
		{"negative", "-1"},
		{"fraction", "1.5"},
		{"text", "many"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("CATSCOMPANY_COMPUTE_MAX_TOTAL_NODES", tc.value)
			if _, err := computeTaskAdmissionPolicyFromEnv(); err == nil {
				t.Fatalf("invalid capacity setting %q must be rejected", tc.value)
			}
		})
	}
}

func TestComputeTaskMaxWallSecondsFromEnv(t *testing.T) {
	for _, tc := range []struct {
		value string
		want  int
		valid bool
	}{
		{"", 0, true}, {"0", 0, true}, {"7200", 7200, true},
		{"300.0", 0, false}, {"-60", 0, false}, {"301", 0, false},
	} {
		t.Setenv("CATSCOMPANY_COMPUTE_MAX_WALL_SECONDS", tc.value)
		got, err := computeTaskMaxWallSecondsFromEnv()
		if (err == nil) != tc.valid || got != tc.want {
			t.Errorf("setting %q: got %d, %v", tc.value, got, err)
		}
	}
	handler := &ComputeTaskHandler{}
	spec := store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 1, MemoryMiB: 256, WallSeconds: 7200}
	if !handler.acceptsAllocation(spec) {
		t.Fatal("unset operational limit rejected a two-hour task")
	}
	if ceiling, ok := computeTaskBillingCeiling(spec.WallSeconds, spec.Nodes); !ok || ceiling != 7200 {
		t.Fatalf("derived ceiling = %d, %v; want 7200", ceiling, ok)
	}
	handler.maxWallSeconds = 3600
	if handler.acceptsAllocation(spec) {
		t.Fatal("accepted a job above the configured operational limit")
	}
}

func TestComputeTaskWorkloadIsOptionalAndValidated(t *testing.T) {
	handler := &ComputeTaskHandler{}
	base := store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 1, MemoryMiB: 256, WallSeconds: 600}
	if !handler.acceptsAllocation(base) {
		t.Fatal("builtin job without workload must stay accepted")
	}
	good := base
	good.Workload = &store.ComputeTaskWorkload{Command: "foamRun -solver incompressibleFluid",
		Image: "docker://openfoam/openfoam12-paraview512:latest"}
	if !handler.acceptsAllocation(good) {
		t.Fatal("valid caller workload was rejected")
	}
	withDir := base
	withDir.Workload = &store.ComputeTaskWorkload{Command: "ls", WorkDir: "/home/galaxy/runs/case1"}
	if !handler.acceptsAllocation(withDir) {
		t.Fatal("absolute work directory was rejected")
	}
	for _, invalid := range []*store.ComputeTaskWorkload{
		{Command: "   "},
		{Command: strings.Repeat("a", 8193)},
		{Command: "true", Image: "docker://bad image"},
		{Command: "true", Image: "relative/path.sif"},
		{Command: "true", WorkDir: "relative/dir"},
	} {
		spec := base
		spec.Workload = invalid
		if handler.acceptsAllocation(spec) {
			t.Fatalf("accepted invalid workload %+v", invalid)
		}
	}
}

func TestComputeTaskAllocationProblemNamesTheField(t *testing.T) {
	handler := &ComputeTaskHandler{}
	base := store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 2, MemoryMiB: 3400, WallSeconds: 600}
	if problem := handler.allocationProblem(base); problem != "" {
		t.Fatalf("valid spec reported a problem: %s", problem)
	}

	cases := []struct {
		name string
		spec store.ComputeTaskSpec
		want []string
	}{
		{
			name: "wall_seconds not a whole minute",
			spec: store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 2, MemoryMiB: 3400, WallSeconds: 90},
			want: []string{"wall_seconds", "90"},
		},
		{
			name: "zero nodes",
			spec: store.ComputeTaskSpec{Nodes: 0, LogicalCPUs: 2, MemoryMiB: 3400, WallSeconds: 600},
			want: []string{"节点数", "0"},
		},
		{
			name: "nodes above the per-task ceiling",
			spec: store.ComputeTaskSpec{Nodes: 99, LogicalCPUs: 2, MemoryMiB: 3400, WallSeconds: 600},
			want: []string{"上限是 8", "99"},
		},
		{
			name: "missing cpu",
			spec: store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 0, MemoryMiB: 3400, WallSeconds: 600},
			want: []string{"logical_cpus", "memory_mib"},
		},
		{
			name: "empty workload command",
			spec: store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 2, MemoryMiB: 3400, WallSeconds: 600,
				Workload: &store.ComputeTaskWorkload{Command: "  "}},
			want: []string{"workload.command"},
		},
	}
	for _, tc := range cases {
		problem := handler.allocationProblem(tc.spec)
		if problem == "" {
			t.Fatalf("%s: no problem reported", tc.name)
		}
		for _, want := range tc.want {
			if !strings.Contains(problem, want) {
				t.Fatalf("%s: %q missing from %q", tc.name, want, problem)
			}
		}
	}

	handler.maxWallSeconds = 600
	problem := handler.allocationProblem(store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 2, MemoryMiB: 3400, WallSeconds: 1200})
	if !strings.Contains(problem, "1200") || !strings.Contains(problem, "600") {
		t.Fatalf("configured wall limit is not explained: %q", problem)
	}
}

type queueAwareComputeTaskStore struct {
	store.ComputeTaskStore
	ahead int
}

func (s queueAwareComputeTaskStore) ComputeTaskQueueAhead(context.Context, int64, string) (int, error) {
	return s.ahead, nil
}

func TestComputeTaskQueuePosition(t *testing.T) {
	const quote = "hpc_0123456789abcdef0123456789abcdef"
	ctx := context.Background()
	queued := &store.ComputeTaskRun{State: store.ComputeTaskQueued}
	position := computeTaskQueuePosition(ctx, queueAwareComputeTaskStore{ahead: 2}, 7, quote, queued)
	if position == nil || *position != 3 {
		t.Fatalf("queued task position: %v", position)
	}
	active := &store.ComputeTaskRun{State: store.ComputeTaskActive}
	if position := computeTaskQueuePosition(ctx, queueAwareComputeTaskStore{ahead: 2}, 7, quote, active); position != nil {
		t.Fatalf("a running task has no queue position: %v", position)
	}
	if position := computeTaskQueuePosition(ctx, &computeSettlementStore{}, 7, quote, queued); position != nil {
		t.Fatalf("stores without queue support must report nothing: %v", position)
	}
}

func TestComputeTaskQueueTimeoutFromEnv(t *testing.T) {
	for _, tc := range []struct {
		value string
		want  time.Duration
		valid bool
	}{
		{"", 30 * time.Minute, true}, {"0", 0, true}, {"60", time.Minute, true},
		{"-1", 0, false}, {"15m", 0, false},
	} {
		t.Setenv("CATSCOMPANY_COMPUTE_QUEUE_TIMEOUT_SECONDS", tc.value)
		got, err := ComputeTaskQueueTimeoutFromEnv()
		if (err == nil) != tc.valid || got != tc.want {
			t.Errorf("setting %q: got %s, %v", tc.value, got, err)
		}
	}
}

func TestComputeTaskAccountAllowlistSupportsWildcard(t *testing.T) {
	dir := t.TempDir()
	writeCatalogFixture(t, dir, "c8e.large.2")
	t.Setenv("CATSCOMPANY_COMPUTE_TASK_CATALOG_FILE", filepath.Join(dir, "compute-task-catalog.json"))
	t.Setenv("CATSCOMPANY_COMPUTE_TASK_WORKER_TOKEN", strings.Repeat("t", 32))

	t.Setenv("CATSCOMPANY_COMPUTE_TASK_ACCOUNTS", "*")
	all, err := NewComputeTaskHandlerFromEnv(&computeTaskMCPStore{})
	if err != nil {
		t.Fatalf("wildcard accounts: %v", err)
	}
	if !all.allows(38) || !all.allows(98765) || all.allows(0) || all.allows(-1) || (*ComputeTaskHandler)(nil).allows(38) {
		t.Fatal("wildcard accounts must allow every authenticated uid only")
	}

	t.Setenv("CATSCOMPANY_COMPUTE_TASK_ACCOUNTS", "38, 42")
	explicit, err := NewComputeTaskHandlerFromEnv(&computeTaskMCPStore{})
	if err != nil {
		t.Fatalf("explicit accounts: %v", err)
	}
	if !explicit.allows(38) || !explicit.allows(42) || explicit.allows(43) || explicit.allows(0) {
		t.Fatal("explicit allowlist must retain its existing behavior")
	}
}

// TestComputeTaskQueueDeadline 保证排队中的任务把「最晚等到什么时候」说清楚，
// 而没在排队、没有确认时间或超时关闭时什么都不承诺。
func TestComputeTaskQueueDeadline(t *testing.T) {
	confirmed := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	queued := &store.ComputeTaskRun{State: store.ComputeTaskQueued, ConfirmedAt: &confirmed}
	deadline := computeTaskQueueDeadline(queued, 30*time.Minute)
	if deadline == nil || !deadline.Equal(confirmed.Add(30*time.Minute)) {
		t.Fatalf("queued task deadline: %v", deadline)
	}
	if deadline := computeTaskQueueDeadline(queued, 0); deadline != nil {
		t.Fatalf("a disabled queue timeout must not promise a deadline: %v", deadline)
	}
	if deadline := computeTaskQueueDeadline(&store.ComputeTaskRun{State: store.ComputeTaskQueued}, time.Minute); deadline != nil {
		t.Fatalf("an unconfirmed run has no queue deadline: %v", deadline)
	}
	if deadline := computeTaskQueueDeadline(&store.ComputeTaskRun{State: store.ComputeTaskActive, ConfirmedAt: &confirmed}, time.Minute); deadline != nil {
		t.Fatalf("a running task has no queue deadline: %v", deadline)
	}
	if deadline := computeTaskQueueDeadline(nil, time.Minute); deadline != nil {
		t.Fatalf("a missing run has no queue deadline: %v", deadline)
	}
}

// TestComputeTaskStatusViewCarriesQueueDeadline 检查 HTTP/MCP 状态响应里真的带上了
// queue_deadline，客户端和 Agent 不必自己猜。
func TestComputeTaskStatusViewCarriesQueueDeadline(t *testing.T) {
	confirmed := time.Now().UTC().Add(-time.Minute)
	handler := &ComputeTaskHandler{store: &computeSettlementStore{}, queueTimeout: 30 * time.Minute}
	const quote = "hpc_0123456789abcdef0123456789abcdef"
	view := handler.statusView(context.Background(), 7, quote, &store.ComputeTaskRun{State: store.ComputeTaskQueued, ConfirmedAt: &confirmed})
	raw, err := json.Marshal(view)
	if err != nil || !strings.Contains(string(raw), `"queue_deadline"`) {
		t.Fatalf("status payload must advertise the queue deadline: %s %v", raw, err)
	}
	active := handler.statusView(context.Background(), 7, quote, &store.ComputeTaskRun{State: store.ComputeTaskActive, ConfirmedAt: &confirmed})
	raw, err = json.Marshal(active)
	if err != nil || strings.Contains(string(raw), `"queue_deadline"`) {
		t.Fatalf("a running task must not advertise a queue deadline: %s %v", raw, err)
	}
}

func TestComputeTaskStatusUsesPublicProgressWithoutMutatingStoredRun(t *testing.T) {
	now, charged, succeeded := time.Now().UTC(), int64(8), true
	run := &store.ComputeTaskRun{
		State: store.ComputeTaskActive, SettledAt: &now, SettledUnits: &charged, SettledSucceeded: &succeeded,
		Progress: store.ComputeTaskProgress{
			Phase: "reconcile", SlurmJobID: "42", SlurmState: "COMPLETED", SlurmExitCode: "0:0",
			Output: "job output", ExpandOperation: "private-operation", MasterOrderID: "private-order",
			QueueID: "private-queue", InstanceIDs: []string{"private-instance"}, VolumeIDs: []string{"private-volume"},
			Problem: "shrink failed with private-request",
		},
	}
	view := (&ComputeTaskHandler{}).statusView(context.Background(), 7, "hpc_public", run)
	if view.State != store.ComputeTaskCompleted || !view.Reclaiming || view.ChargedUnits == nil || *view.ChargedUnits != charged {
		t.Fatalf("settled status = %+v", view)
	}
	if view.Progress.SlurmJobID != "42" || view.Progress.Output != "job output" {
		t.Fatalf("job result = %+v", view.Progress)
	}
	raw, err := json.Marshal(view)
	if err != nil || strings.Contains(string(raw), "private-") || strings.Contains(string(raw), `"master_order_id"`) {
		t.Fatalf("status exposed internal progress: %s, err=%v", raw, err)
	}
	if run.State != store.ComputeTaskActive || run.Progress.MasterOrderID != "private-order" {
		t.Fatalf("status mutated the stored run: %+v", run)
	}
}

func TestComputeTaskSettlementSkipsChargeWhenSlurmNeverStarted(t *testing.T) {
	confirmed := time.Now().UTC().Add(-time.Hour)
	started := confirmed.Add(time.Minute)
	released := started.Add(7 * time.Minute)
	run := &store.ComputeTaskRun{
		ConfirmedAt: &confirmed,
		ComputeTaskQuote: store.ComputeTaskQuote{
			Spec:     store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 16, MemoryMiB: 30000, WallSeconds: 600},
			Rate:     store.ComputeTaskRate{UnitsPerNodePeriod: 247_000_000, PeriodSeconds: 3600, IncrementSeconds: 60},
			MaxUnits: 41_166_667, MaxNodeSeconds: 600,
		},
	}
	progress := store.ComputeTaskProgress{
		Phase: "released", QueueID: "pt-owned", QueueCreateOperation: "job-create", QueueDeleteOperation: "job-delete",
		ExpandOperation: "job-expand", ShrinkOperation: "job-shrink", ProvisionStartedAt: &started, ReleasedAt: &released,
		NodeIDs: []string{"nd-a"}, NodeNames: []string{"wn1"}, InstanceIDs: []string{"ecs-a"}, VolumeIDs: []string{"evs-a"},
		SlurmJobID: "38", SlurmState: "FAILED", SlurmExitCode: "1:0", SlurmNodeList: []string{"wn1"},
		Problem: "Slurm ended in FAILED with exit code 1:0",
	}
	run.Progress = progress
	amount, success, valid := computeTaskSettlement(run, progress, released)
	if !valid || success || amount != 0 {
		t.Fatalf("a job that never started must not be billed: amount=%d success=%v valid=%v", amount, success, valid)
	}

	// The same failure that did reach Slurm is still charged for its lifetime.
	progress.SlurmAllocatedCPUs, progress.SlurmElapsed = 16, 30
	run.Progress = progress
	amount, success, valid = computeTaskSettlement(run, progress, released)
	if !valid || success || amount == 0 {
		t.Fatalf("a started failure still pays for the node time: amount=%d success=%v valid=%v", amount, success, valid)
	}
}
