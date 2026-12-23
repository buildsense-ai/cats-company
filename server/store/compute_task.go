package store

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

type ComputeTaskAdmissionPolicy struct {
	MaxTotalNodes      int
	MaxConcurrentTasks int
	MaxUserNodes       int
	MaxUserTasks       int
}

func (p ComputeTaskAdmissionPolicy) Unlimited() bool {
	return p.MaxTotalNodes == 0 && p.MaxConcurrentTasks == 0 && p.MaxUserNodes == 0 && p.MaxUserTasks == 0
}

// ComputeTaskAdmissionStore is optional so existing lifecycle fakes can keep
// using ClaimComputeTask while PostgreSQL enforces shared capacity limits.
type ComputeTaskAdmissionStore interface {
	ClaimComputeTaskWithPolicy(context.Context, string, time.Time, time.Time, ComputeTaskAdmissionPolicy) (*ComputeTaskRun, error)
}

// ComputeTaskQueueStore is optional: it reports the FIFO position of a queued
// task so the confirm page can show how many tasks are ahead of the user.
type ComputeTaskQueueStore interface {
	ComputeTaskQueueAhead(ctx context.Context, uid int64, id string) (int, error)
}

// ComputeTaskQueueExpiryStore is optional: it cancels tasks that never left the
// queue and returns their reservation in full.
type ComputeTaskQueueExpiryStore interface {
	ExpireQueuedComputeTasks(ctx context.Context, cutoff time.Time, limit int) (int, error)
}

// ComputeTaskStall is one active task whose worker stopped reporting progress.
// It is evidence for the stall watch, not a task state: nothing here changes the
// caller-visible lifecycle unless the watch can safely requeue the task.
type ComputeTaskStall struct {
	ID       string
	UID      int64
	Phase    string
	HasNodes bool
}

// ComputeTaskStallStore is optional: it finds active tasks whose lease expired
// without any progress update, and requeues the ones that never reached Slurm.
// A running job is never requeued: its confirmed_at is already older than the
// queue deadline, so a requeue would cancel a job that is still doing work.
type ComputeTaskStallStore interface {
	ListStalledComputeTasks(ctx context.Context, cutoff time.Time, limit int) ([]ComputeTaskStall, error)
	RequeueStalledComputeTask(ctx context.Context, id string, cutoff, now time.Time) (bool, error)
}

var (
	ErrComputeTaskNotFound = errors.New("compute task not found")
	ErrComputeTaskConflict = errors.New("compute task state changed")
	ErrComputeQuoteExpired = errors.New("compute quote expired")
)

const (
	ComputeTaskQuoted    = "quoted"
	ComputeTaskQueued    = "queued"
	ComputeTaskActive    = "active"
	ComputeTaskCompleted = "completed"
	ComputeTaskFailed    = "failed"
	ComputeTaskLeaseTTL  = 45 * time.Second
)

// ComputeTaskWorkload is what the caller runs inside the leased nodes. The platform
// provisions capacity and scheduling only; software and data stay the caller's concern.
type ComputeTaskWorkload struct {
	Command string `json:"command" jsonschema:"在分配节点上执行的 Shell 命令，必填"`
	Image   string `json:"image,omitempty" jsonschema:"可选容器镜像，绝对 .sif 路径或 docker:// 引用；留空则在节点上直接执行命令"`
	WorkDir string `json:"workdir,omitempty" jsonschema:"可选工作目录，必须为绝对路径；默认使用任务专属目录"`
}

// ComputeTaskSpec contains the minimum per-node allocation and the workload to run.
type ComputeTaskSpec struct {
	Nodes                     int                  `json:"nodes" jsonschema:"quote 时的节点数，实际上限见 catalog 的 max_nodes_per_task"`
	LogicalCPUs               int                  `json:"logical_cpus" jsonschema:"每节点最低逻辑 CPU 数，必须为正数"`
	MemoryMiB                 int                  `json:"memory_mib" jsonschema:"每节点最低内存 MiB，必须为正数"`
	WallSeconds               int                  `json:"wall_seconds" jsonschema:"按实际任务填写的 Slurm 作业最长运行秒数，必须为正数且是整分钟"`
	MaxResourceSecondsPerNode int                  `json:"max_resource_seconds_per_node" jsonschema:"平台按 wall_seconds 自动推导的每节点计费秒数上限，按作业实际运行秒数结算"`
	Workload                  *ComputeTaskWorkload `json:"workload,omitempty" jsonschema:"可选；缺省时执行内置 CPU 验收作业"`
}

type ComputeTaskRate struct {
	UnitsPerNodePeriod int64 `json:"units_per_node_period"`
	PeriodSeconds      int64 `json:"period_seconds"`
	IncrementSeconds   int64 `json:"increment_seconds"`
}

// ComputeTaskQuote pins the operator-managed SKU and tariff for admission and settlement.
type ComputeTaskQuote struct {
	ID             string          `json:"quote_id"`
	Spec           ComputeTaskSpec `json:"task"`
	SKU            string          `json:"sku"`
	SKUCPUs        int             `json:"sku_logical_cpus"`
	SKUMemoryMiB   int             `json:"sku_memory_mib"`
	Rate           ComputeTaskRate `json:"rate"`
	MaxUnits       int64           `json:"max_units"`
	MaxNodeSeconds int64           `json:"max_node_seconds"`
	ExpiresAt      time.Time       `json:"expires_at"`
	// NotifyBotUID is the bot that asked for this quote. The receipt goes there
	// first: the caller account is the person, but the bot is the process that
	// has to carry on the conversation.
	NotifyBotUID int64 `json:"-"`
}

// ComputeTaskProgress is written only by the platform worker.
type ComputeTaskProgress struct {
	Phase                string   `json:"phase,omitempty"`
	QueueName            string   `json:"queue_name,omitempty"`
	QueueID              string   `json:"queue_id,omitempty"`
	QueueCreateOperation string   `json:"queue_create_operation,omitempty"`
	QueueDeleteOperation string   `json:"queue_delete_operation,omitempty"`
	MasterOrderID        string   `json:"master_order_id,omitempty"`
	InstanceIDs          []string `json:"instance_ids,omitempty"`
	// ExpandSentAt lets the worker adopt nodes when a provider expand job stays pending.
	ExpandSentAt      *time.Time `json:"expand_sent_at,omitempty"`
	SubmitIntentAt    *time.Time `json:"submit_intent_at,omitempty"`
	QueueDeleteSentAt *time.Time `json:"queue_delete_sent_at,omitempty"`
	// LeaseAcquiredAt is when the task first held the cluster mutation lease. The
	// recovery grace starts here, so waiting for the lease never counts as a
	// stalled provider operation.
	LeaseAcquiredAt *time.Time `json:"lease_acquired_at,omitempty"`
	// ClusterBusySince is when the worker first saw the provider busy with
	// another task. The worker keeps waiting under its lease and needs this to
	// survive a restart; without the field the whole save is rejected as an
	// unknown field and the wait degrades into a failed expansion.
	ClusterBusySince   *time.Time `json:"cluster_busy_since,omitempty"`
	VolumeIDs          []string   `json:"volume_ids,omitempty"`
	SlurmExitCode      string     `json:"slurm_exit_code,omitempty"`
	SlurmNodeList      []string   `json:"slurm_node_list,omitempty"`
	ExpandOperation    string     `json:"expand_operation,omitempty"`
	NodeIDs            []string   `json:"node_ids,omitempty"`
	NodeNames          []string   `json:"node_names,omitempty"`
	ProvisionStartedAt *time.Time `json:"provision_started_at,omitempty"`
	SlurmJobID         string     `json:"slurm_job_id,omitempty"`
	SlurmState         string     `json:"slurm_state,omitempty"`
	SlurmElapsed       int64      `json:"slurm_elapsed_seconds,omitempty"`
	SlurmAllocatedCPUs int        `json:"slurm_allocated_cpus,omitempty"`
	SlurmRequestedMem  string     `json:"slurm_requested_memory,omitempty"`
	ShrinkOperation    string     `json:"shrink_operation,omitempty"`
	ReleasedAt         *time.Time `json:"released_at,omitempty"`
	// SlurmDoneAt carries the scheduler end time when available.
	SlurmDoneAt *time.Time `json:"slurm_done_at,omitempty"`
	// PhaseSince is when the task entered its current phase. The worker uses it
	// as a watchdog: a phase that overruns its budget escalates instead of
	// retrying forever in silence.
	PhaseSince *time.Time `json:"phase_since,omitempty"`
	// SettledAt is set by the worker once the platform settled the job, so a
	// replayed worker does not settle twice before the teardown finishes.
	SettledAt *time.Time `json:"settled_at,omitempty"`
	// RetryPhase names the phase a reconcile should resume. The worker used to
	// recover it by splitting the problem note on ":", which only works for the
	// "{phase}: {error}" shape; a prose note turned into a label no step answers
	// to, so the task could never be retried (nor release its nodes) again.
	RetryPhase string `json:"retry_phase,omitempty"`
	Problem    string `json:"problem,omitempty"`
	// Output is the tail of what the job printed (stdout+stderr merged). The
	// caller cannot reach the compute node, so this is the only way to read a
	// result or a traceback from the conversation.
	Output string `json:"output,omitempty"`
}

// Free-form progress fields end up verbatim in a model context: the completion
// receipt carries `progress` into the prompt, and every status read returns it.
// An unbounded blob is therefore a silent cost and latency bug — one worker
// sending a megabyte turns every later read into a megabyte of context. The
// worker already sends only the tail of the job log (~4 KiB); these limits are
// the floor it cannot cross from the platform side.
const (
	ComputeTaskOutputLimit  = 8 << 10
	ComputeTaskProblemLimit = 1 << 10
)

// Normalized returns a copy whose free-form fields respect the limits above and
// never end in the middle of a multi-byte rune.
//
// Output keeps its tail: it is the end of the job log, which is the part that
// explains a failure. Problem keeps its head: it is written as
// "{phase}: {error}", so the phase label has to survive.
func (p ComputeTaskProgress) Normalized() ComputeTaskProgress {
	p.Output = truncateKeepingTail(p.Output, ComputeTaskOutputLimit)
	p.Problem = truncateKeepingHead(p.Problem, ComputeTaskProblemLimit)
	return p
}

// PublicView selects caller-facing job progress for status and delivery.
func (p ComputeTaskProgress) PublicView() ComputeTaskProgress {
	problem := p.publicProblem()
	return ComputeTaskProgress{
		Phase: p.Phase, SlurmJobID: p.SlurmJobID, SlurmState: p.SlurmState,
		SlurmExitCode: p.SlurmExitCode, SlurmElapsed: p.SlurmElapsed,
		SlurmAllocatedCPUs: p.SlurmAllocatedCPUs, SlurmRequestedMem: p.SlurmRequestedMem,
		SlurmDoneAt: p.SlurmDoneAt, ReleasedAt: p.ReleasedAt, SettledAt: p.SettledAt,
		Problem: problem, Output: p.Output,
	}
}

var publicSlurmExitProblem = regexp.MustCompile(`^Slurm ended in [A-Z_]+ with exit code [0-9]+:[0-9]+$`)

func (p ComputeTaskProgress) publicProblem() string {
	if p.Phase == "reconcile" {
		return "正在核对作业或资源回收状态。"
	}
	switch p.Problem {
	case "":
		return ""
	case "queue timeout: capacity did not free before the queue deadline":
		return "排队超时，未能在截止前分配节点。"
	case "Slurm found no submitted job after the recovery window":
		return "已核实作业未提交。"
	case "Slurm elapsed time exceeded the quoted wall limit":
		return "作业运行时间超过报价时限。"
	case "provider explicitly rejected queue creation", "expansion was unconfirmed and the task queue stayed empty", "capacity expansion did not provision a node":
		return "未能为作业分配所需的节点。"
	case "排队超时，未能在截止前分配节点。", "已核实作业未提交。", "作业运行时间超过报价时限。",
		"未能为作业分配所需的节点。", "正在等待可用的集群资源。", "作业或资源操作遇到问题，请查看作业状态和输出。":
		return p.Problem
	}
	if publicSlurmExitProblem.MatchString(p.Problem) {
		return p.Problem
	}
	if strings.HasPrefix(p.Problem, "waiting for the cluster to finish another job:") {
		return "正在等待可用的集群资源。"
	}
	return "作业或资源操作遇到问题，请查看作业状态和输出。"
}

func truncateKeepingTail(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	start := len(s) - limit
	for start < len(s) && !utf8.RuneStart(s[start]) {
		start++
	}
	return "…" + s[start:]
}

func truncateKeepingHead(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	end := limit
	for end > 0 && !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end] + "…"
}

type ComputeTaskRun struct {
	ComputeTaskQuote
	UID          int64               `json:"-"`
	State        string              `json:"state"`
	Progress     ComputeTaskProgress `json:"progress"`
	ConfirmedAt  *time.Time          `json:"confirmed_at,omitempty"`
	ChargedUnits *int64              `json:"charged_units,omitempty"`
	Lease        string              `json:"-"`
	// SettledAt marks the task as settled while the worker still tears its nodes
	// down: reads report the terminal result from here on, and the final
	// transition only records it.
	SettledAt        *time.Time `json:"settled_at,omitempty"`
	SettledUnits     *int64     `json:"-"`
	SettledSucceeded *bool      `json:"-"`
}

// ComputeTaskSettleStore is optional: it settles and receipts a task as soon as
// its Slurm job ends instead of waiting for the provider to finish reclaiming the
// nodes, which takes minutes the caller should not wait for.
type ComputeTaskSettleStore interface {
	SettleComputeTask(ctx context.Context, id, lease string, progress ComputeTaskProgress, units int64, succeeded bool, now time.Time) error
}

// ComputeTaskStore reserves and settles funds in the same transaction as each
// corresponding state change. The lease fences updates from replaced workers.
type ComputeTaskStore interface {
	CreateComputeTaskQuote(context.Context, int64, ComputeTaskQuote) error
	GetComputeTask(context.Context, int64, string) (*ComputeTaskRun, error)
	ConfirmComputeTask(context.Context, int64, string, int64, time.Time) (*ComputeTaskRun, error)
	GetComputeTaskForWorker(context.Context, string) (*ComputeTaskRun, error)
	ClaimComputeTask(context.Context, string, time.Time, time.Time) (*ComputeTaskRun, error)
	SaveComputeTaskProgress(context.Context, string, string, ComputeTaskProgress) error
	FinishComputeTask(context.Context, string, string, ComputeTaskProgress, int64, bool, time.Time) error
}

// ComputeTaskReceiptContract 是算力任务回执 payload 的契约版本（= WS 消息体）。
const ComputeTaskReceiptContract = "catsco.compute-task-receipt.v1"

// 回执事件：settle 先发作业结果/扣费（节点还在后台回收），finish 在
// released/rejected 后再发最终回收结果。旧客户端忽略 event 字段时只消费
// 第一条，保持原来的单回执行为。
const (
	ComputeTaskReceiptEventSettled = "settled"
	ComputeTaskReceiptEventFinal   = "final"
)

// ComputeTaskReceipt 是算力任务终态回执的收件箱条目：与 finish 的状态变更同一事务
// 写入，投递器按 caller_uid 推给调用方在线连接（至少一次 + 离线留存 + receipt_id 幂等）。
// 它与 service_run_receipts 是两条独立链路：算力任务不走 service_runs。
type ComputeTaskReceipt struct {
	ReceiptID string
	QuoteID   string
	CallerUID int64
	// NotifyBotUID is delivered before CallerUID: the bot is the process that
	// reports the result in the conversation, the account is only the person.
	NotifyBotUID     int64
	Status           string
	Payload          json.RawMessage
	DeliveryAttempts int
	CreatedAt        time.Time
}

// ComputeTaskReceiptPayload 是回执载荷（字段即 WS 消息载荷）。
// status 是回执状态（= 终态），state 是落盘那一刻任务行的 state；两者同值但分开上报，
// 让客户端不必猜「回执状态」和「任务状态」是不是一个概念。
type ComputeTaskReceiptPayload struct {
	ContractVersion string              `json:"contract_version"`
	ReceiptID       string              `json:"receipt_id"`
	QuoteID         string              `json:"quote_id"`
	Event           string              `json:"event"`
	Status          string              `json:"status"`
	State           string              `json:"state"`
	ChargedUnits    int64               `json:"charged_units"`
	Progress        ComputeTaskProgress `json:"progress"`
	CreatedAt       string              `json:"created_at"`
}

// BuildComputeTaskReceiptPayload 组装回执 JSON；生成失败时退回最小可解析对象，
// 绝不因为编码问题让结算事务失败。
func BuildComputeTaskReceiptPayload(receiptID, quoteID, event, status, state string, chargedUnits int64, progress ComputeTaskProgress, createdAt time.Time) json.RawMessage {
	payload := ComputeTaskReceiptPayload{
		ContractVersion: ComputeTaskReceiptContract,
		ReceiptID:       receiptID,
		QuoteID:         quoteID,
		Event:           event,
		Status:          status,
		State:           state,
		ChargedUnits:    chargedUnits,
		Progress:        progress.PublicView(),
		CreatedAt:       createdAt.UTC().Format(time.RFC3339),
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return json.RawMessage(`{"contract_version":"` + ComputeTaskReceiptContract + `","receipt_id":"` + receiptID + `","event":"` + event + `"}`)
	}
	return encoded
}

// ComputeTaskReceiptIDForQuote 由 quote_id 确定性派生旧版/结算回执 id（幂等去重载体：
// "hpc_xxx" → "ctr_xxx"）。
func ComputeTaskReceiptIDForQuote(quoteID string) string {
	suffix := strings.TrimPrefix(quoteID, "hpc_")
	if suffix == "" {
		suffix = quoteID
	}
	return "ctr_" + suffix
}

// ComputeTaskReceiptIDForQuoteEvent 按事件派生确定性回执 ID：settled 沿用旧
// ctr_<quote>，final 使用 ctr_<quote>_final，两者互不冲突且重放稳定。
func ComputeTaskReceiptIDForQuoteEvent(quoteID, event string) string {
	base := ComputeTaskReceiptIDForQuote(quoteID)
	if event == ComputeTaskReceiptEventFinal {
		return base + "_final"
	}
	return base
}

// ComputeTaskReceiptTerminal 报告 state 是否是会写回执的终态。
func ComputeTaskReceiptTerminal(state string) bool {
	return state == ComputeTaskCompleted || state == ComputeTaskFailed
}

// ComputeTaskReceiptStore 是算力任务回执收件箱的读写能力。它独立于 ComputeTaskStore：
// 老替身（只实现生命周期）不会因为多一个收件箱而编译失败，投递器用 type assertion 注入。
type ComputeTaskReceiptStore interface {
	// ListUndeliveredComputeTaskReceipts 按创建序返回待投递回执（投递器扫描用）。
	ListUndeliveredComputeTaskReceipts(ctx context.Context, limit int) ([]ComputeTaskReceipt, error)
	// MarkComputeTaskReceiptDelivered 标记回执已送达（≥1 在线连接接收）；已送达则无操作。
	MarkComputeTaskReceiptDelivered(ctx context.Context, receiptID string) error
	// TouchComputeTaskReceiptDelivery 记录一次投递尝试（离线未送达时累计，可观测）。
	TouchComputeTaskReceiptDelivery(ctx context.Context, receiptID string) error
}
