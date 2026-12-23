package server

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/store"
)

const (
	computeToolName       = "catsco_compute"
	computeTaskQuoteTool  = "catsco_compute_task_quote"
	computeTaskStatusTool = "catsco_compute_task_status"
	computeTaskQuoteTTL   = 5 * time.Minute
	// computeTaskMaxNodes is the hard ceiling per task. Capacity policy
	// (CATSCOMPANY_COMPUTE_MAX_USER_NODES / MAX_TOTAL_NODES) can only lower it:
	// the provider bills per node and one task that asks for more nodes than the
	// cluster has ever expanded needs a longer provisioning window, so the guard
	// lives in code while the fleet-level caps stay in the deployment env.
	computeTaskMaxNodes = 8
	// Bound the Slurm time conversion, including the two-minute deadline offset.
	computeTaskMaxSlurmWallSeconds = 1<<31 - 1 - 120
	computeTaskRoute               = "/api/compute/tasks/"
	computeTaskWorkerRoute         = "/api/compute/worker"
)

var computeTaskIDPattern = regexp.MustCompile(`^hpc_[0-9a-f]{32}$`)
var computeTaskSKUPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$`)
var computeTaskImagePattern = regexp.MustCompile(`^(docker://[A-Za-z0-9][A-Za-z0-9._/:@+-]{2,255}|/[A-Za-z0-9._/-]{2,255}\.sif)$`)

// computeTaskStagedImagePattern matches the references an operator publishes in
// compute-images.json: the shape a docker:// reference has once the scheme is
// stripped (docker://python:3.11-slim is published as python:3.11-slim).
var computeTaskStagedImagePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]{0,180}(:[A-Za-z0-9._-]{1,64})?$`)
var computeTaskWorkDirPattern = regexp.MustCompile(`^/[A-Za-z0-9._/-]{1,255}$`)

// computeTaskSKU pins the Slurm-usable capacity and customer tariff of an
// operator-verified on-demand node shape in the managed HPC pool.
type computeTaskSKU struct {
	ID          string           `json:"id"`
	LogicalCPUs int              `json:"logical_cpus"`
	MemoryMiB   int              `json:"memory_mib"`
	Tariff      computeSlurmRate `json:"tariff"`
}

// computeTaskReceiptKicker 在 worker finish 成功后唤醒一轮回执投递
// （*ComputeTaskReceiptDeliverer 实现；未注入时靠周期扫描兜底）。
type computeTaskReceiptKicker interface {
	Kick()
}

// computeTaskPublished is the operator-editable half of the handler: the tariff
// catalog plus the staged images and data it advertises. Reloading swaps this
// whole snapshot at once, so a quote never sees a half-applied catalog.
type computeTaskPublished struct {
	skus   []computeTaskSKU
	images []string
	data   []computeTaskDataFile
}

type ComputeTaskHandler struct {
	store          store.ComputeTaskStore
	catalog        []computeTaskSKU
	workerToken    string
	allowed        map[int64]bool
	allAccounts    bool
	capacityPolicy store.ComputeTaskAdmissionPolicy
	maxWallSeconds int
	catalogPath    string
	// published holds the reloaded catalog snapshot. It stays nil until the
	// watcher reloads once, so the fields above remain the source of truth for
	// tests that build a handler directly.
	published atomic.Pointer[computeTaskPublished]
	// data 是运维放在集群共享盘上的数据集（catalog 同目录的 compute-data.json）。
	// 节点没有外网，任务只能读这些文件，不能现场下载。
	data         []computeTaskDataFile
	queueTimeout time.Duration
	// images 是运维在集群共享盘上预置好的镜像引用（与 catalog 同目录的
	// compute-images.json）。计算节点没有外网，只有这里的引用能真正跑起来。
	images []string
	// receiptKicker 可选：装配处注入与投递器同一个实例，finish 成功即时投递。
	receiptKicker computeTaskReceiptKicker
	// botOwner 可选：判断 bot_uid 是否属于调用方账号。未注入时带 bot_uid 的调用
	// 被拒绝（宁可报错，也不要把回执投给一个不属于这份报价的 bot）。
	botOwner computeTaskBotOwner
}

// computeTaskBotOwner 报告某个 bot 的归属账号（*ServiceAgentBotIdentity 实现）。
type computeTaskBotOwner interface {
	GetBotOwner(botUID int64) (int64, error)
}

// SetBotOwner 注入 bot 归属来源：报价时据此校验 bot_uid，并把它记成回执目标。
func (h *ComputeTaskHandler) SetBotOwner(owner computeTaskBotOwner) {
	if h == nil {
		return
	}
	h.botOwner = owner
}

// resolveNotifyBot 校验 bot_uid 并返回回执目标。bot_uid=0 表示账号级调用（不注入
// bot 身份的旧客户端），沿用「只投 caller」的旧行为；非 0 时必须是调用方自己名下的
// bot，否则拒绝——回执不能落到别人的会话里。
func (h *ComputeTaskHandler) resolveNotifyBot(callerUID, botUID int64) (int64, error) {
	if botUID <= 0 {
		return 0, nil
	}
	if h == nil || h.botOwner == nil {
		return 0, errors.New("bot_identity_unavailable")
	}
	owner, err := h.botOwner.GetBotOwner(botUID)
	if err != nil {
		return 0, err
	}
	if owner != callerUID {
		return 0, errors.New("bot_not_owned_by_caller")
	}
	return botUID, nil
}
func publicComputeNotifyBotError(err error) string {
	if err == nil {
		return "compute_task_unavailable"
	}
	switch err.Error() {
	case "bot_identity_unavailable", "bot_not_owned_by_caller":
		return err.Error()
	default:
		return "compute_task_unavailable"
	}
}

// currentCatalog returns one consistent snapshot of the published files.
func (h *ComputeTaskHandler) currentCatalog() ([]computeTaskSKU, []string, []computeTaskDataFile) {
	if h == nil {
		return nil, nil, nil
	}
	if snapshot := h.published.Load(); snapshot != nil {
		return snapshot.skus, snapshot.images, snapshot.data
	}
	return h.catalog, h.images, h.data
}

// SetReceiptKicker 注入回执投递器的 Kick（不注入 = 只靠投递器周期扫描）。
// 传入 nil 指针也安全（deliverer 的 Kick 对 nil 接收者无操作）。
func (h *ComputeTaskHandler) SetReceiptKicker(kicker computeTaskReceiptKicker) {
	if h == nil {
		return
	}
	h.receiptKicker = kicker
}

func computeTaskAdmissionPolicyFromEnv() (store.ComputeTaskAdmissionPolicy, error) {
	var policy store.ComputeTaskAdmissionPolicy
	values := []struct {
		name  string
		value *int
	}{
		{"CATSCOMPANY_COMPUTE_MAX_TOTAL_NODES", &policy.MaxTotalNodes},
		{"CATSCOMPANY_COMPUTE_MAX_CONCURRENT_TASKS", &policy.MaxConcurrentTasks},
		{"CATSCOMPANY_COMPUTE_MAX_USER_NODES", &policy.MaxUserNodes},
		{"CATSCOMPANY_COMPUTE_MAX_USER_TASKS", &policy.MaxUserTasks},
	}
	for _, item := range values {
		raw := strings.TrimSpace(os.Getenv(item.name))
		if raw == "" {
			continue
		}
		value, err := strconv.ParseInt(raw, 10, 32)
		if err != nil || value < 0 {
			return store.ComputeTaskAdmissionPolicy{}, fmt.Errorf("%s must be a non-negative integer", item.name)
		}
		*item.value = int(value)
	}
	return policy, nil
}

func computeTaskMaxWallSecondsFromEnv() (int, error) {
	const key = "CATSCOMPANY_COMPUTE_MAX_WALL_SECONDS"
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return 0, nil
	}
	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds < 0 || seconds%60 != 0 || int64(seconds) > computeTaskMaxSlurmWallSeconds {
		return 0, fmt.Errorf("%s must be zero or a supported whole number of minutes expressed in seconds", key)
	}
	return seconds, nil
}

// ComputeTaskQueueTimeoutFromEnv reads how long a confirmed task may wait in the
// queue before the platform cancels it and returns the reservation.
func ComputeTaskQueueTimeoutFromEnv() (time.Duration, error) {
	const key = "CATSCOMPANY_COMPUTE_QUEUE_TIMEOUT_SECONDS"
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return 30 * time.Minute, nil
	}
	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds < 0 {
		return 0, fmt.Errorf("%s must be a non-negative number of seconds", key)
	}
	return time.Duration(seconds) * time.Second, nil
}

// allows reports whether uid can use the Cats Slurm compute path.
func (h *ComputeTaskHandler) allows(uid int64) bool {
	if h == nil || uid <= 0 {
		return false
	}
	return h.allAccounts || h.allowed[uid]
}

func NewComputeTaskHandlerFromEnv(st store.ComputeTaskStore) (*ComputeTaskHandler, error) {
	file := strings.TrimSpace(os.Getenv("CATSCOMPANY_COMPUTE_TASK_CATALOG_FILE"))
	token := strings.TrimSpace(os.Getenv("CATSCOMPANY_COMPUTE_TASK_WORKER_TOKEN"))
	accounts := strings.TrimSpace(os.Getenv("CATSCOMPANY_COMPUTE_TASK_ACCOUNTS"))
	if file == "" && token == "" && accounts == "" {
		return nil, nil
	}
	if st == nil || len(token) < 32 || accounts == "" || file == "" {
		return nil, errors.New("compute task store, catalog, worker token and account allowlist are required")
	}
	allowed := make(map[int64]bool)
	allAccounts := accounts == "*"
	if !allAccounts {
		for _, account := range strings.Split(accounts, ",") {
			uid, err := strconv.ParseInt(strings.TrimSpace(account), 10, 64)
			if err != nil || uid <= 0 {
				return nil, errors.New("invalid compute task account allowlist")
			}
			allowed[uid] = true
		}
	}
	capacityPolicy, err := computeTaskAdmissionPolicyFromEnv()
	if err != nil {
		return nil, err
	}
	maxWallSeconds, err := computeTaskMaxWallSecondsFromEnv()
	if err != nil {
		return nil, err
	}
	queueTimeout, err := ComputeTaskQueueTimeoutFromEnv()
	if err != nil {
		return nil, err
	}
	catalog, images, data, err := loadComputeTaskPublished(file)
	if err != nil {
		return nil, err
	}
	return &ComputeTaskHandler{
		store: st, catalog: catalog, workerToken: token, allowed: allowed, allAccounts: allAccounts, images: images, data: data,
		catalogPath: file,

		capacityPolicy: capacityPolicy,
		maxWallSeconds: maxWallSeconds,
		queueTimeout:   queueTimeout,
	}, nil
}

// loadComputeTaskPublished reads and validates the three operator files that make
// up one published snapshot. Startup and the hot reload share it, so a catalog
// that boots is exactly a catalog that can be swapped in later.
func loadComputeTaskPublished(file string) ([]computeTaskSKU, []string, []computeTaskDataFile, error) {
	f, err := os.Open(file)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("open compute task catalog: %w", err)
	}
	defer f.Close()
	var catalog []computeTaskSKU
	if err := decodeComputeTaskJSON(f, 64<<10, &catalog); err != nil {
		return nil, nil, nil, fmt.Errorf("decode compute task catalog: %w", err)
	}
	if len(catalog) == 0 || len(catalog) > 32 {
		return nil, nil, nil, errors.New("invalid compute task catalog size")
	}
	seen := map[string]bool{}
	now := time.Now().UTC()
	var overdue []string
	for _, sku := range catalog {
		if !computeTaskSKUPattern.MatchString(sku.ID) || seen[sku.ID] || sku.LogicalCPUs < 1 || sku.MemoryMiB < 1 {
			return nil, nil, nil, errors.New("invalid compute task SKU capacity or ID")
		}
		seen[sku.ID] = true
		if computeTariffReviewOverdue(sku.Tariff.ValidUntil, now) {
			overdue = append(overdue, sku.ID)
		}
	}
	// A lapsed review date is an operator reminder, never an outage: quoting keeps
	// using the last confirmed price and the catalog marks those SKUs overdue.
	// Refusing to quote is what took the whole entry point down for eighty minutes.
	if len(overdue) > 0 {
		log.Printf("compute task catalog: %d SKU(s) past their review date (%s); quotes keep the last confirmed price, re-confirm the tariffs",
			len(overdue), strings.Join(overdue, ", "))
	}
	images, err := loadComputeImages(filepath.Join(filepath.Dir(file), "compute-images.json"))
	if err != nil {
		return nil, nil, nil, err
	}
	data, err := loadComputeData(filepath.Join(filepath.Dir(file), "compute-data.json"))
	if err != nil {
		return nil, nil, nil, err
	}
	return catalog, images, data, nil
}

// ReloadCatalog swaps in the current files. A broken edit must never take quoting
// down: any read or validation error keeps the previous snapshot live and reports
// the reason, so the operator can fix the file and let the watcher pick it up.
func (h *ComputeTaskHandler) ReloadCatalog() error {
	if h == nil || h.catalogPath == "" {
		return errors.New("compute task catalog path is not configured")
	}
	catalog, images, data, err := loadComputeTaskPublished(h.catalogPath)
	if err != nil {
		log.Printf("compute task catalog reload failed, keeping the previous snapshot: %v", err)
		return err
	}
	h.published.Store(&computeTaskPublished{skus: catalog, images: images, data: data})
	log.Printf("compute task catalog reloaded: %d SKU(s), %d image(s), %d data file(s)",
		len(catalog), len(images), len(data))
	return nil
}

// WatchCatalog polls the catalog files and reloads them when they change, so a
// tariff review or an image list update takes effect without restarting the
// server (a restart drops in-flight worker writes into the retry backoff).
func (h *ComputeTaskHandler) WatchCatalog(interval time.Duration) {
	if h == nil || h.catalogPath == "" {
		return
	}
	if interval <= 0 {
		interval = 30 * time.Second
	}
	type fingerprint struct {
		mod  time.Time
		size int64
	}
	current := func() fingerprint {
		info, err := os.Stat(h.catalogPath)
		if err != nil {
			return fingerprint{}
		}
		return fingerprint{mod: info.ModTime(), size: info.Size()}
	}
	last := current()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for range ticker.C {
		next := current()
		if next == last {
			continue
		}
		// Record the attempt even when it fails: a broken file should be reported
		// once, not on every tick, until the operator touches it again.
		last = next
		if err := h.ReloadCatalog(); err == nil {
			continue
		}
	}
}

// loadComputeImages reads the references an operator staged on the cluster's
// shared disk. The file is advisory - the worker refuses an unstaged image on
// its own - but it lets a first-time caller see what it may ask for instead of
// learning it from a rejected task.
func loadComputeImages(file string) ([]string, error) {
	f, err := os.Open(file)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open compute task images: %w", err)
	}
	defer f.Close()
	var body struct {
		Images []string `json:"images"`
	}
	if err := decodeComputeTaskJSON(f, 16<<10, &body); err != nil {
		return nil, fmt.Errorf("decode compute task images: %w", err)
	}
	if len(body.Images) > 64 {
		return nil, errors.New("invalid compute task image list size")
	}
	seen := map[string]bool{}
	for _, image := range body.Images {
		if !computeTaskStagedImagePattern.MatchString(image) || seen[image] {
			return nil, errors.New("invalid compute task image reference")
		}
		seen[image] = true
	}
	return body.Images, nil
}

// computeTaskDataFile is one dataset an operator placed on the cluster's shared
// disk. The compute nodes cannot download anything, so this list is the only
// honest answer to "what can my job read?".
type computeTaskDataFile struct {
	Path  string `json:"path"`
	Bytes int64  `json:"bytes,omitempty"`
	Note  string `json:"note,omitempty"`
}

// loadComputeData reads the dataset list that sits next to the SKU catalog. It
// is advisory in the same way as the image list: the worker still fails the job
// if the file is missing.
func loadComputeData(file string) ([]computeTaskDataFile, error) {
	f, err := os.Open(file)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open compute task data: %w", err)
	}
	defer f.Close()
	var body struct {
		Files []computeTaskDataFile `json:"files"`
	}
	if err := decodeComputeTaskJSON(f, 32<<10, &body); err != nil {
		return nil, fmt.Errorf("decode compute task data: %w", err)
	}
	if len(body.Files) > 64 {
		return nil, errors.New("invalid compute task data list size")
	}
	seen := map[string]bool{}
	for _, entry := range body.Files {
		if !computeTaskWorkDirPattern.MatchString(entry.Path) || seen[entry.Path] ||
			entry.Bytes < 0 || len(entry.Note) > 120 {
			return nil, errors.New("invalid compute task data entry")
		}
		seen[entry.Path] = true
	}
	return body.Files, nil
}
func (h *ComputeTaskHandler) RegisterRoutes(mux *http.ServeMux, authenticate func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc(computeTaskRoute, authenticate(h.serveAccount))
	mux.HandleFunc(computeTaskWorkerRoute, h.serveWorker)
}

func newComputeTaskID() (string, error) {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", err
	}
	return "hpc_" + hex.EncodeToString(random[:]), nil
}

func decodeComputeTaskJSON(r io.Reader, limit int64, result any) error {
	bounded := &io.LimitedReader{R: r, N: limit + 1}
	decoder := json.NewDecoder(bounded)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(result); err != nil {
		return err
	}
	if err := decoder.Decode(new(any)); err != io.EOF || bounded.N == 0 {
		return errors.New("expected one bounded JSON value")
	}
	return nil
}

func (h *ComputeTaskHandler) maxNodesPerTask() int {
	limit := computeTaskMaxNodes
	for _, capacity := range []int{h.capacityPolicy.MaxTotalNodes, h.capacityPolicy.MaxUserNodes} {
		if capacity > 0 {
			limit = min(limit, capacity)
		}
	}
	return limit
}

// computeTaskBillingCeiling is the per-node billable ceiling: exactly the job wall time the
// caller asked for. Provisioning, Slurm hand-off and release are operator cost and never
// extend what a user can be charged.
func computeTaskBillingCeiling(wallSeconds, nodes int) (int64, bool) {
	if nodes < 1 || wallSeconds < 60 || wallSeconds%60 != 0 || int64(wallSeconds) > computeTaskMaxSlurmWallSeconds {
		return 0, false
	}
	if int64(wallSeconds) > maxComputeJSONInteger/int64(nodes) {
		return 0, false
	}
	return int64(wallSeconds), true
}

// validComputeTaskWorkload keeps the workload contract narrow: a shell command, an optional
// container image and an optional absolute work directory. Everything else stays local.
func validComputeTaskWorkload(w *store.ComputeTaskWorkload) bool {
	if w == nil {
		return true
	}
	command := strings.TrimSpace(w.Command)
	if command == "" || len(command) > 8192 {
		return false
	}
	if w.Image != "" && !computeTaskImagePattern.MatchString(w.Image) {
		return false
	}
	return w.WorkDir == "" || computeTaskWorkDirPattern.MatchString(w.WorkDir)
}

// allocationProblem explains why a spec cannot be quoted, in the words the caller
// needs in order to fix it. An empty string means the spec is acceptable.
//
// This used to be a bare bool and the tool answered with the code
// "invalid_compute_task" and nothing else: the model had the user's request, got a
// code back, and could only guess which of nodes / CPUs / memory / wall_seconds was
// out of range. The code prefix stays the same, so clients that split on "code: "
// keep working.
func (h *ComputeTaskHandler) allocationProblem(spec store.ComputeTaskSpec) string {
	if _, ok := computeTaskBillingCeiling(spec.WallSeconds, spec.Nodes); !ok {
		return fmt.Sprintf(
			"wall_seconds 必须是 60 的整数倍且不小于 60（收到 %d），节点数至少 1（收到 %d）",
			spec.WallSeconds, spec.Nodes,
		)
	}
	if !validComputeTaskWorkload(spec.Workload) {
		return "workload.command 不能为空且不超过 8192 字节；image 必须是 catalog.images 里的引用（如 docker://python:3.11-slim）或共享盘上预置的 .sif 绝对路径；workdir 必须是绝对路径"
	}
	if max := h.maxNodesPerTask(); spec.Nodes > max {
		return fmt.Sprintf(
			"单任务节点数上限是 %d（收到 %d），可用 catalog 查 max_nodes_per_task",
			max, spec.Nodes,
		)
	}
	if spec.LogicalCPUs <= 0 || spec.MemoryMiB <= 0 {
		return fmt.Sprintf("每节点 logical_cpus 和 memory_mib 都必须大于 0（收到 %d / %d）", spec.LogicalCPUs, spec.MemoryMiB)
	}
	if h.maxWallSeconds != 0 && spec.WallSeconds > h.maxWallSeconds {
		return fmt.Sprintf("作业时限上限是 %d 秒（收到 %d 秒）", h.maxWallSeconds, spec.WallSeconds)
	}
	return ""
}

func (h *ComputeTaskHandler) acceptsAllocation(spec store.ComputeTaskSpec) bool {
	return h.allocationProblem(spec) == ""
}

func computeTaskCharge(rate store.ComputeTaskRate, nodes int, seconds int64) (int64, bool) {
	if nodes < 1 || seconds < 0 || rate.UnitsPerNodePeriod < 1 || rate.PeriodSeconds < 1 || rate.IncrementSeconds < 1 {
		return 0, false
	}
	if seconds == 0 {
		return 0, true
	}
	billed := big.NewInt(1 + (seconds-1)/rate.IncrementSeconds)
	billed.Mul(billed, big.NewInt(rate.IncrementSeconds))
	billed.Mul(billed, big.NewInt(int64(nodes)))
	billed.Mul(billed, big.NewInt(rate.UnitsPerNodePeriod))
	billed.Add(billed, big.NewInt(rate.PeriodSeconds-1))
	billed.Quo(billed, big.NewInt(rate.PeriodSeconds))
	if !billed.IsInt64() || billed.Int64() > maxComputeJSONInteger {
		return 0, false
	}
	return billed.Int64(), true
}

func (sku computeTaskSKU) rate(now time.Time) (store.ComputeTaskRate, bool) {
	price := estimateSlurmCredits(computePreviewTask{}, &sku.Tariff, now)
	if price.Rate == nil {
		return store.ComputeTaskRate{}, false
	}
	return store.ComputeTaskRate{UnitsPerNodePeriod: price.Rate.UnitsPerNodePeriod, PeriodSeconds: price.Rate.PeriodS, IncrementSeconds: price.Rate.IncrementS}, true
}

func chooseComputeTaskQuote(spec store.ComputeTaskSpec, catalog []computeTaskSKU, now time.Time) (store.ComputeTaskQuote, bool) {
	var best store.ComputeTaskQuote
	ceiling, ok := computeTaskBillingCeiling(spec.WallSeconds, spec.Nodes)
	if !ok {
		return best, false
	}
	spec.MaxResourceSecondsPerNode = int(ceiling)
	for _, sku := range catalog {
		if sku.LogicalCPUs < spec.LogicalCPUs || sku.MemoryMiB < spec.MemoryMiB {
			continue
		}
		rate, available := sku.rate(now)
		if !available {
			continue
		}
		amount, ok := computeTaskCharge(rate, spec.Nodes, ceiling)
		if !ok || amount == 0 || best.MaxUnits > 0 && (amount > best.MaxUnits || amount == best.MaxUnits && sku.ID >= best.SKU) {
			continue
		}
		best = store.ComputeTaskQuote{
			Spec: spec, SKU: sku.ID, SKUCPUs: sku.LogicalCPUs, SKUMemoryMiB: sku.MemoryMiB, Rate: rate,
			MaxUnits: amount, MaxNodeSeconds: int64(spec.Nodes) * ceiling,
			ExpiresAt: now.Add(computeTaskQuoteTTL),
		}
		// Quote lifetime is the platform's own handle TTL, not the tariff review
		// date. Truncating it to ValidUntil made every quote born expired, so a
		// lapsed review date turned into "compute_quote_expired" at confirm time.
	}
	return best, best.MaxUnits > 0
}

func computeTaskResult(result any, text string) (*mcp.CallToolResult, any, error) {
	data, err := json.Marshal(result)
	if err != nil {
		return nil, nil, err
	}
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: text}, &mcp.TextContent{Text: string(data)}}}, result, nil
}
func computeTaskInputSchema(maxWallSeconds int) map[string]any {
	wallSeconds := map[string]any{"type": "integer", "minimum": 60, "multipleOf": 60, "description": "quote 的 Slurm 作业最长运行秒数，按实际任务填写整分钟"}
	if maxWallSeconds > 0 {
		wallSeconds["maximum"] = maxWallSeconds
	}
	taskProperties := map[string]any{
		"topology":             map[string]any{"type": "string", "enum": []string{"independent_shards", "distributed"}, "description": "preview 时使用。independent_shards 表示独立分片，distributed 表示分布式节点"},
		"shards":               map[string]any{"type": "integer", "minimum": 1, "description": "preview 的独立分片数，topology=independent_shards 时填写"},
		"nodes":                map[string]any{"type": "integer", "minimum": 1, "description": "quote 的节点数，或 preview 分布式任务的节点数。报价节点上限可通过 catalog 查询"},
		"logical_cpus":         map[string]any{"type": "integer", "minimum": 1, "description": "每分片或每节点最低逻辑 CPU 数"},
		"memory_mib":           map[string]any{"type": "integer", "minimum": 1, "description": "每分片或每节点最低内存 MiB"},
		"gpu_count":            map[string]any{"type": "integer", "minimum": 0, "description": "preview 的每分片或每节点最低 GPU 数，没有 GPU 需求填 0"},
		"memory_mib_per_gpu":   map[string]any{"type": "integer", "minimum": 0, "description": "preview 的每块 GPU 最低显存 MiB"},
		"wall_seconds":         wallSeconds,
		"estimated_billable_s": map[string]any{"type": "integer", "minimum": 0, "description": "preview 的预览假设时长，独立任务按每分片填写，分布式任务按每节点填写。没有依据时省略"},
		"workload": map[string]any{"type": "object", "additionalProperties": false, "description": "可选；在租用节点上执行的作业。缺省时执行内置 CPU 验收作业",
			"properties": map[string]any{
				"command": map[string]any{"type": "string", "minLength": 1, "maxLength": 8192, "description": "在分配节点上执行的 Shell 命令"},
				"image":   map[string]any{"type": "string", "description": "可选容器镜像：catalog.images 里列出的预置引用（例如 docker://python:3.11-slim），或共享盘上已预置的 .sif 绝对路径。节点没有外网，未预置的镜像会被拒绝"},
				"workdir": map[string]any{"type": "string", "description": "可选绝对工作目录，默认使用任务专属目录"},
			},
			"required": []string{"command"}},
	}
	runtimeProperties := map[string]any{
		"scope":                map[string]any{"type": "string", "enum": []string{"agent_runtime"}, "description": "必须为 agent_runtime"},
		"platform":             map[string]any{"type": "string", "description": "本机平台名称"},
		"sampledAt":            map[string]any{"type": "string", "format": "date-time", "description": "资源采样时间"},
		"cpuLogicalCount":      map[string]any{"type": "integer", "description": "本机逻辑 CPU 数"},
		"totalMemoryBytes":     map[string]any{"type": "integer", "description": "本机总内存字节数"},
		"availableMemoryBytes": map[string]any{"type": "integer", "description": "本机当前可用内存字节数"},
		"nvidiaGpus":           map[string]any{"type": "array", "description": "本机 NVIDIA GPU 采样", "items": map[string]any{"type": "object"}},
	}
	return map[string]any{
		"type":        "object",
		"description": "Cats 统一算力入口。catalog 查询报价规格和限制，preview 比较资源，quote 创建需本人确认的报价，status 查询任务。",
		"properties": map[string]any{
			"action":        map[string]any{"type": "string", "enum": []string{"catalog", "preview", "quote", "status", "confirm"}, "description": "catalog=报价规格和限制，preview=资源比较，quote=正式报价，status=查询已创建任务，confirm=按报价确认并预占（仅当用户在本轮对话里明确同意）"},
			"mode":          map[string]any{"type": "string", "enum": []string{"slurm"}, "description": "提交 Slurm 作业。缺省时使用 Slurm。"},
			"task":          map[string]any{"type": "object", "description": "preview 或 quote 的任务参数。字段含义和必填条件由 action 决定", "properties": taskProperties},
			"agent_runtime": map[string]any{"type": "object", "description": "可选的 local_compute_resources 采样结果，仅 preview 使用", "properties": runtimeProperties},
			"quote_id":      map[string]any{"type": "string", "description": "status / confirm 使用的报价编号，形如 hpc_ 加 32 位小写十六进制字符"},
			"max_units":     map[string]any{"type": "integer", "minimum": 1, "description": "confirm 时回传 quote 结果里的 max_units，用来证明调用方确实看过这笔上限"},
			"bot_uid":       map[string]any{"type": "integer", "minimum": 1, "description": "引用本对话的 bot 身份（客户端自动带）；平台据此把任务结束回执投给这个 bot，让它自己把结果说给用户，缺省则只投给调用账号"},
		},
		"required":             []string{"action"},
		"additionalProperties": false,
		"oneOf": []any{
			map[string]any{"properties": map[string]any{"action": map[string]any{"const": "catalog"}}},
			map[string]any{"properties": map[string]any{"action": map[string]any{"const": "preview"}}, "required": []string{"action", "task"}},
			map[string]any{"properties": map[string]any{"action": map[string]any{"const": "quote"}}, "required": []string{"action", "task"}},
			map[string]any{"properties": map[string]any{"action": map[string]any{"const": "status"}}, "required": []string{"action", "quote_id"}},
			map[string]any{"properties": map[string]any{"action": map[string]any{"const": "confirm"}}, "required": []string{"action", "quote_id", "max_units"}},
		},
	}
}

func (h *ComputeTaskHandler) taskCatalog(now time.Time) (*mcp.CallToolResult, any, error) {
	if h == nil || h.store == nil {
		return serviceToolError("compute_task_unavailable"), nil, nil
	}
	type pricedSKU struct {
		ID          string                `json:"id"`
		LogicalCPUs int                   `json:"logical_cpus_per_node"`
		MemoryMiB   int                   `json:"memory_mib_per_node"`
		Rate        store.ComputeTaskRate `json:"rate"`
		// ValidUntil is the operator's review date, not an expiry: a lapsed date
		// only raises ReviewOverdue, it never stops quoting.
		ValidUntil    time.Time `json:"valid_until"`
		ReviewOverdue bool      `json:"review_overdue,omitempty"`
	}
	skus, images, data := h.currentCatalog()
	result := struct {
		SKUs            []pricedSKU           `json:"skus"`
		MaxNodesPerTask int                   `json:"max_nodes_per_task"`
		MaxWallSeconds  int                   `json:"max_wall_seconds,omitempty"`
		UnitsPerCredit  int64                 `json:"units_per_credit"`
		Images          []string              `json:"images,omitempty"`
		Data            []computeTaskDataFile `json:"data,omitempty"`
	}{
		SKUs: make([]pricedSKU, 0, len(skus)), MaxNodesPerTask: h.maxNodesPerTask(),
		MaxWallSeconds: h.maxWallSeconds, UnitsPerCredit: store.ModelCreditUnitsPerCredit, Images: images,
		Data: data,
	}
	for _, sku := range skus {
		if rate, ok := sku.rate(now); ok {
			result.SKUs = append(result.SKUs, pricedSKU{
				ID: sku.ID, LogicalCPUs: sku.LogicalCPUs, MemoryMiB: sku.MemoryMiB,
				Rate: rate, ValidUntil: sku.Tariff.ValidUntil, ReviewOverdue: computeTariffReviewOverdue(sku.Tariff.ValidUntil, now),
			})
		}
	}
	text := "Cats 按同规格整节点计费。下列为当前有效报价规格，实时库存需在执行时确认；images 是计算节点上已经预置、可以直接运行的镜像引用，data 是共享盘上已经放好的数据集，作业只能读这些文件（节点没有外网）。"
	overdue := 0
	for _, sku := range result.SKUs {
		if sku.ReviewOverdue {
			overdue++
		}
	}
	if overdue > 0 {
		text += fmt.Sprintf("有 %d 个规格的价格已过复核日期，报价仍按上次核定的价格给出，请运维尽快复核。", overdue)
	}
	return computeTaskResult(result, text)
}

func (h *ComputeTaskHandler) createQuote(ctx context.Context, uid, notifyBotUID int64, spec store.ComputeTaskSpec) (*mcp.CallToolResult, any, error) {
	if h == nil || h.store == nil {
		return serviceToolError("compute_task_unavailable"), nil, nil
	}
	if problem := h.allocationProblem(spec); problem != "" {
		return serviceToolError("invalid_compute_task: " + problem), nil, nil
	}
	skus, _, _ := h.currentCatalog()
	quote, ok := chooseComputeTaskQuote(spec, skus, time.Now().UTC())
	if !ok {
		return serviceToolError("no_priced_compute_shape"), nil, nil
	}
	id, err := newComputeTaskID()
	if err != nil {
		return serviceToolError("compute_quote_unavailable"), nil, nil
	}
	quote.ID = id
	quote.NotifyBotUID = notifyBotUID
	if err := h.store.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
		return serviceToolError("compute_quote_unavailable"), nil, nil
	}
	now := time.Now().UTC()
	overdue := h.tariffReviewOverdue(quote.SKU, now)
	text := fmt.Sprintf("%s，最多 %s 积分。用户确认后调用 confirm（quote_id + max_units）即可开始。", quote.SKU, computeCreditText(quote.MaxUnits))
	if overdue {
		text += "该规格的价格已过复核日期，报价仍按上次核定的价格给出。"
	}
	return computeTaskResult(struct {
		store.ComputeTaskQuote
		UnitsPerCredit int64 `json:"units_per_credit"`
		ReviewOverdue  bool  `json:"review_overdue,omitempty"`
	}{quote, store.ModelCreditUnitsPerCredit, overdue}, text)
}

// tariffReviewOverdue reports a lapsed review date for one SKU. Callers use it to
// warn, never to refuse: the platform still charges the last confirmed price, and
// the ceiling the user sees is exactly what gets reserved.
func (h *ComputeTaskHandler) tariffReviewOverdue(skuID string, now time.Time) bool {
	if h == nil {
		return false
	}
	skus, _, _ := h.currentCatalog()
	for _, sku := range skus {
		if sku.ID == skuID {
			return computeTariffReviewOverdue(sku.Tariff.ValidUntil, now)
		}
	}
	return false
}

// confirmQuote lets the caller confirm a quote inside the conversation instead of
// opening the confirmation page: the whole quoted ceiling is reserved and the
// task joins the worker queue. max_units must echo the quote's own ceiling, so a
// caller can only confirm a price it has actually seen.
//
// Consent belongs to the person in the conversation: the tool description tells
// the model to confirm only after that person explicitly agrees, and the
// reservation always comes out of their own credit account.
func (h *ComputeTaskHandler) confirmQuote(ctx context.Context, uid int64, quoteID string, maxUnits int64) (*mcp.CallToolResult, any, error) {
	if h == nil || h.store == nil {
		return serviceToolError("compute_task_unavailable"), nil, nil
	}
	quoteID = strings.TrimSpace(quoteID)
	if !computeTaskIDPattern.MatchString(quoteID) || maxUnits <= 0 {
		return serviceToolError("compute_task_not_found"), nil, nil
	}
	run, err := h.store.ConfirmComputeTask(ctx, uid, quoteID, maxUnits, time.Now().UTC())
	switch {
	case errors.Is(err, store.ErrComputeTaskNotFound) || err == nil && run == nil:
		return serviceToolError("compute_task_not_found"), nil, nil
	case errors.Is(err, store.ErrComputeQuoteExpired):
		return serviceToolError("compute_quote_expired"), nil, nil
	case errors.Is(err, store.ErrComputeTaskConflict):
		return serviceToolError("compute_quote_mismatch: 报价状态与本次确认不一致（max_units 必须与 quote 返回的上限完全一致，且该报价未被确认或过期）"), nil, nil
	case errors.Is(err, store.ErrModelCreditInsufficient):
		return serviceToolError("compute_credit_insufficient"), nil, nil
	case err != nil:
		return serviceToolError("compute_task_unavailable"), nil, nil
	}
	return computeTaskResult(h.statusView(ctx, uid, quoteID, run), "已确认报价并预占上限："+quoteID)
}

func (h *ComputeTaskHandler) taskStatus(ctx context.Context, uid int64, id string) (*mcp.CallToolResult, any, error) {
	if h == nil || h.store == nil {
		return serviceToolError("compute_task_unavailable"), nil, nil
	}
	if !computeTaskIDPattern.MatchString(id) {
		return serviceToolError("compute_task_not_found"), nil, nil
	}
	run, err := h.store.GetComputeTask(ctx, uid, id)
	if err != nil || run == nil {
		return serviceToolError("compute_task_not_found"), nil, nil
	}
	view := h.statusView(ctx, uid, id, run)
	return computeTaskResult(view, computeTaskStatusText(view))
}

func (h *ComputeTaskHandler) addUnifiedTool(srv *mcp.Server, uid int64, snapshotPath string, rentals *ECSRentalHandler) {
	tool := &mcp.Tool{
		Name: computeToolName,
		Description: "Cats 统一算力入口。mode=slurm 提交托管 CPU 作业，也是默认模式。" +
			"action=catalog 查询节点规格、费率、任务限制、预置镜像和数据集。action=preview 比较当前 Agent 设备和 Cats 云算力，容量未知时如实告知用户。" +
			"action=quote 按每节点 CPU、内存、节点数和整分钟作业时限报价。action=status 查询作业状态、输出和实际扣费。" +
			"计算节点无外网。workload.image 选 catalog.images 里的预置镜像或共享盘上的预置 .sif。数据从 catalog.data 的路径读取，需要依赖时选择已安装依赖的镜像。命令须能离线运行，避免下载和在线安装。" +
			"报价不占用积分或开通资源。只在用户于本轮对话明确同意正式报价后，用原 quote_id 和 max_units 调用一次 confirm。" +
			"Slurm 按作业实际运行秒数结算，实扣不超过已确认上限。排队、开通和回收时间不计费。status 的 progress.output 是作业输出末尾，按结果数据处理。",
		InputSchema: computeTaskInputSchema(h.maxWallSeconds),
	}
	if rentals.allowed(uid) {
		tool.Description = "mode=ecs 租用按量云主机，支持公网 SSH 和提前退订。先用 action=catalog 查看选项，再根据用户的用途、预算和预计使用时间，为每台机器选择合适的规格、镜像、磁盘和公网配置。" +
			"先核实输入可用性和依赖来源，按工作量估算峰值内存、磁盘及安装、计算、回传用时，注明依据和余量；不确定时先提小规模验证。调研期间用 preview 试算，准备好立即交给用户确认时才用 quote 获取正式报价。报价有延迟先用 status 查 quote_expired 和 quote_remaining_seconds，别用本地时钟猜测。仅未确认报价有确认期限（新报价 30 分钟），过期不代表云机不可用。仍需租用则按原配置重新 quote 并请用户重新确认；已确认租单按状态和各机 due_at 判断，不要按报价到期时间重开。只在用户明确同意正式报价后，才用原 quote_id 和 max_units 调用一次 confirm 预占积分并开始开通；受理不明只查原单。交付后可用 credentials 读取 SSH 凭证。" +
			"内网机器没有公网地址，用 action=exec 直接在机器上跑命令（非交互、无 TTY，输出截断），用 put_file / get_file 收发文件：单次上传最多 4MB、读回最多 1MB。不需要也拿不到可直连的 SSH 凭证；本机不足时主动评估，CPU 优先天翼云，GPU 先用 provider=aliyun 的 catalog 按 kind=gpu 或 gpu_model 查询。目录含仅发现的 GPU，不代表已验证、有价或有货；仅对 rental_enabled=true 且镜像匹配的规格查 stock、试算或报价。就绪后自行检查并安装依赖。" +
			"同步 exec 不自动归档。长命令或任何生成文件、分析报告的命令（即使很短）优先用 exec background=true 和唯一 job_id，命令本身在前台运行，输出写入 $CATS_OUTPUT_DIR 或指定 result_files / result_dirs，结束默认回执唤醒。" +
			"queued/starting/running/collecting 已托管，不要 sleep、循环查 exec_status/exec_logs、重复执行或 release。无其他工作时简短告知用户并结束当前回合，等对应 quote_id 和 job_id 的自动回执；wake_on_finish=false 时成功不唤醒，按需查状态。" +
			"命令退出不等于业务成功，核查日志与结果中的内部失败。collect 后同样等本次收集结束，暂不可取不等于永久失败。已保存不等于聊天交付，按需取回并发送附件。" +
			"云主机是临时算力，预留上传时间。用 exec_status 检查终态，用 list_artifacts 确认所需文件已归档后再 release，回收后可用 list_artifacts / get_artifact 取已保存结果。其他磁盘数据随实例销毁。回执不是新增付费授权。" +
			"按预计使用秒数计时，任务做完或不再需要就立刻用 release 退订，用多少算多少，闲置会继续计时扣费。需要长任务时可以给每台机器设 remind_before_expiry_seconds，平台会在到期前主动提醒；不设则在到期时提醒一次。" +
			"到时未完成的任务会被回收。extend 延长会按同一费率追加预占，shorten 缩短租期。两者须带本次授权依据的 status 中对应机器的 term_revision，响应不明先查原单，不得自动换版本重试。不再使用时确认结果已保存后 release。\n" + tool.Description
		addECSRentalInputSchema(tool.InputSchema.(map[string]any), rentals.cfg)
		prep := "mode=ecs：" + rentals.softwarePrepHint()
		if rentals.cfg.SoftwareManifest != "" || rentals.cfg.SoftwareHub.enabled() {
			prep += "机器 ready 后用 software_fetch 传 quote_id、machine_index、software_id；有 executable 时用 exec 直接调用此已自检入口，无此字段才从 path 解包并核验运行环境。"
		}
		tool.Description = prep + tool.Description
	}
	srv.AddTool(tool, func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		var args struct {
			Action       string          `json:"action"`
			Task         json.RawMessage `json:"task"`
			AgentRuntime json.RawMessage `json:"agent_runtime"`
			QuoteID      string          `json:"quote_id"`
			MaxUnits     int64           `json:"max_units"`
			Mode         string          `json:"mode"`
		}
		if len(req.Params.Arguments) == 0 || json.Unmarshal(req.Params.Arguments, &args) != nil {
			return serviceToolError("invalid_compute_arguments"), nil
		}
		if args.Mode == "ecs" {
			if !rentals.allowed(uid) {
				return serviceToolError("compute_rental_unavailable"), nil
			}
			var ecsArgs ecsRentalArgs
			if args.Action == "software_resolve" && !validResolveFields(req.Params.Arguments) {
				return serviceToolError("compute_software_resolve_invalid"), nil
			}
			if args.Action == "software_fetch" && !validSoftwareFetchArgs(req.Params.Arguments) {
				return serviceToolError("compute_software_invalid_request"), nil
			}
			if json.Unmarshal(req.Params.Arguments, &ecsArgs) != nil {
				return serviceToolError("invalid_compute_arguments"), nil
			}
			var botUID int64
			if ecsArgs.Action == "quote" {
				var err error
				botUID, err = h.resolveNotifyBot(uid, ecsArgs.BotUID)
				if err != nil {
					return serviceToolError(publicComputeNotifyBotError(err)), nil
				}
			}
			result, structured, err := rentals.call(ctx, uid, botUID, ecsArgs)
			if err == nil && result != nil && structured != nil {
				result.StructuredContent = structured
			}
			return result, err
		}
		if args.Mode != "" && args.Mode != "slurm" {
			return serviceToolError("invalid_compute_arguments"), nil
		}
		var result *mcp.CallToolResult
		var structured any
		var err error
		switch strings.TrimSpace(args.Action) {
		case "catalog":
			result, structured, err = h.taskCatalog(time.Now().UTC())
		case "preview":
			var previewArgs computePreviewArgs
			if decodeErr := json.Unmarshal(req.Params.Arguments, &previewArgs); decodeErr != nil {
				return serviceToolError("invalid_compute_requirements"), nil
			}
			skus, _, _ := h.currentCatalog()
			result, structured, err = runComputePreview(snapshotPath, previewArgs, skus, h.maxNodesPerTask(), time.Now().UTC())
		case "quote":
			var request struct {
				Task   store.ComputeTaskSpec `json:"task"`
				BotUID int64                 `json:"bot_uid"`
			}
			if decodeErr := json.Unmarshal(req.Params.Arguments, &request); decodeErr != nil {
				return serviceToolError("invalid_compute_task"), nil
			}
			notifyBotUID, resolveErr := h.resolveNotifyBot(uid, request.BotUID)
			if resolveErr != nil {
				return serviceToolError(publicComputeNotifyBotError(resolveErr)), nil
			}
			result, structured, err = h.createQuote(ctx, uid, notifyBotUID, request.Task)
		case "status":
			result, structured, err = h.taskStatus(ctx, uid, strings.TrimSpace(args.QuoteID))
		case "confirm":
			result, structured, err = h.confirmQuote(ctx, uid, args.QuoteID, args.MaxUnits)
		default:
			return serviceToolError("compute_action_required"), nil
		}
		if err == nil && result != nil && structured != nil {
			result.StructuredContent = structured
		}
		return result, err
	})
}

func (h *ComputeTaskHandler) addTools(srv *mcp.Server, uid int64) {
	mcp.AddTool(srv, &mcp.Tool{
		Name:        computeTaskQuoteTool,
		Description: "为 Cats 托管 Slurm CPU 作业报价。按实际任务填写整分钟作业时限、节点数、每节点 CPU 和内存；平台据此推导每节点计费上限并在确认时预留额度。当前可报价规格和限制可通过 catsco_compute 的 catalog 查询。",
	}, func(ctx context.Context, _ *mcp.CallToolRequest, spec store.ComputeTaskSpec) (*mcp.CallToolResult, any, error) {
		return h.createQuote(ctx, uid, 0, spec)
	})
	mcp.AddTool(srv, &mcp.Tool{
		Name: computeTaskStatusTool, Description: "用 quote_id 查本账号的 Cats 算力任务、云操作号、Slurm 作业号、回收与实际扣费。",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, args struct {
		ID string `json:"quote_id"`
	}) (*mcp.CallToolResult, any, error) {
		if !computeTaskIDPattern.MatchString(args.ID) {
			return serviceToolError("compute_task_not_found"), nil, nil
		}
		run, err := h.store.GetComputeTask(ctx, uid, args.ID)
		if err != nil || run == nil {
			return serviceToolError("compute_task_not_found"), nil, nil
		}
		view := h.statusView(ctx, uid, args.ID, run)
		return computeTaskResult(view, computeTaskStatusText(view))
	})
}

func computeTaskHTTPError(w http.ResponseWriter, status int, code string) {
	writeServiceJSON(w, status, map[string]string{"error": code})
}

func (h *ComputeTaskHandler) serveAccount(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	id := strings.TrimPrefix(r.URL.Path, computeTaskRoute)
	w.Header().Set("Cache-Control", "no-store")
	if !h.allows(uid) || !computeTaskIDPattern.MatchString(id) {
		computeTaskHTTPError(w, http.StatusNotFound, "compute_task_not_found")
		return
	}
	var run *store.ComputeTaskRun
	var err error
	switch r.Method {
	case http.MethodGet:
		run, err = h.store.GetComputeTask(r.Context(), uid, id)
	default:
		w.Header().Set("Allow", "GET")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	switch {
	case errors.Is(err, store.ErrComputeTaskNotFound) || err == nil && run == nil:
		computeTaskHTTPError(w, http.StatusNotFound, "compute_task_not_found")
	case errors.Is(err, store.ErrComputeQuoteExpired):
		computeTaskHTTPError(w, http.StatusConflict, "compute_quote_expired")
	case errors.Is(err, store.ErrComputeTaskConflict):
		computeTaskHTTPError(w, http.StatusConflict, "compute_quote_mismatch")
	case errors.Is(err, store.ErrModelCreditInsufficient):
		computeTaskHTTPError(w, http.StatusPaymentRequired, "compute_credit_insufficient")
	case err != nil:
		computeTaskHTTPError(w, http.StatusServiceUnavailable, "compute_task_unavailable")
	default:
		writeServiceJSON(w, http.StatusOK, h.statusView(r.Context(), uid, id, run))
	}
}

// computeTaskStatusView is the caller-facing snapshot: the stored run plus the
// derived facts only the server knows. queue_deadline is when the platform stops
// waiting for capacity and returns the whole reservation, so a long wait is never
// silent.
type computeTaskStatusView struct {
	*store.ComputeTaskRun
	UnitsPerCredit int64      `json:"units_per_credit"`
	QueuePosition  *int       `json:"queue_position,omitempty"`
	QueueDeadline  *time.Time `json:"queue_deadline,omitempty"`
	// Reclaiming is true between the job's end and the provider finishing its
	// teardown: the result is already settled, the nodes are still going away.
	Reclaiming bool `json:"reclaiming,omitempty"`
	// QueueETA is a lower bound on how long the caller still waits before its job
	// starts: each task ahead needs its own provisioning round.
	QueueETA *int `json:"queue_eta_seconds,omitempty"`
	// ProvisionETA answers "how much longer" while the nodes are still being
	// built: the platform is spending the caller's patience, not their credits,
	// and silence here is what makes a five-minute wait feel broken.
	ProvisionETA *int `json:"provision_eta_seconds,omitempty"`
}

// computeTaskStatusText is the sentence the caller reads first: a state enum
// ("active") tells a person nothing about whether to wait or to act.
func computeTaskStatusText(view computeTaskStatusView) string {
	labels := map[string]string{
		"quoted": "已报价，尚未确认", "queued": "排队中", "active": "进行中",
		"completed": "已完成", "failed": "失败", "rejected": "已拒绝",
	}
	label := labels[view.State]
	if label == "" {
		label = view.State
	}
	text := "Cats 算力任务：" + label
	if view.Reclaiming {
		text += "，结果已出、节点回收中"
	}
	if view.ComputeTaskRun == nil {
		return text
	}
	progress := view.Progress
	if view.State == "active" && progress.Phase != "" {
		text += "（阶段 " + progress.Phase + "）"
	}
	if view.ProvisionETA != nil {
		text += fmt.Sprintf("，预计还需约 %d 分钟", (*view.ProvisionETA+59)/60)
	}
	if view.State == "queued" && view.QueuePosition != nil {
		text += fmt.Sprintf("，排第 %d 位", *view.QueuePosition)
		if view.QueueETA != nil {
			text += fmt.Sprintf("，预计至少 %d 分钟", (*view.QueueETA+59)/60)
		}
	}
	if view.ChargedUnits != nil {
		text += "，扣 " + computeCreditDisplay(*view.ChargedUnits) + " 积分"
	}
	// A completed task can still carry a teardown note (the shrink waits for the
	// provider to finish another job). That is not a reason the caller should
	// read: the job succeeded and the charge is already settled. Only a failed
	// task explains itself.
	if view.State == store.ComputeTaskFailed {
		if problem := strings.TrimSpace(progress.Problem); problem != "" && !strings.HasPrefix(problem, "EOP request ID") {
			text += "，原因：" + problem
		}
	}
	return text
}

func (h *ComputeTaskHandler) statusView(ctx context.Context, uid int64, id string, run *store.ComputeTaskRun) computeTaskStatusView {
	view := computeTaskStatusView{
		UnitsPerCredit: store.ModelCreditUnitsPerCredit,
		QueuePosition:  computeTaskQueuePosition(ctx, h.store, uid, id, run),
		QueueDeadline:  computeTaskQueueDeadline(run, h.QueueTimeout()),
	}
	if run != nil {
		publicRun := *run
		publicRun.Progress = run.Progress.PublicView()
		run = &publicRun
		view.ComputeTaskRun = run
	}
	view.QueueETA = computeTaskQueueETA(view.QueuePosition)
	if run != nil && run.State == store.ComputeTaskActive && run.Progress.SlurmJobID == "" && run.SettledAt == nil {
		view.ProvisionETA = computeTaskProvisionETA(run, time.Now().UTC())
	}
	// The job is over and the charge is settled; only the provider's teardown is
	// still running. Report the terminal result instead of making the caller wait
	// minutes for the nodes to disappear.
	if run != nil && run.State == store.ComputeTaskActive && run.SettledAt != nil {
		run.State = store.ComputeTaskFailed
		if run.SettledSucceeded != nil && *run.SettledSucceeded {
			run.State = store.ComputeTaskCompleted
		}
		run.ChargedUnits = run.SettledUnits
		view.Reclaiming = true
	}
	return view
}

// computeCreditDisplay is the charge shown in a status sentence: two decimals,
// the same rounding the webapp uses for balances, with a floor of 0.01 so a real
// charge never reads as zero. The estimate text keeps ledger precision instead.
func computeCreditDisplay(units int64) string {
	if units <= 0 {
		return "0"
	}
	hundredths := (units*100 + commercialTopupUnitsPerFen/2) / commercialTopupUnitsPerFen
	if hundredths == 0 {
		hundredths = 1
	}
	if hundredths%100 == 0 {
		return fmt.Sprint(hundredths / 100)
	}
	return strings.TrimRight(fmt.Sprintf("%d.%02d", hundredths/100, hundredths%100), "0")
}

// computeTaskProvisioningSeconds is one provisioning round from confirm to the
// job starting, measured on 2026-12-02: 81s queue, 223s for the provider to
// build the nodes, 69s for them to register with Slurm.
const computeTaskProvisioningSeconds = 390

// computeTaskProvisionETA answers "how much longer" while the platform is still
// building capacity. It is a straight-line remainder of the measured round, with
// a one-minute floor so the answer never reads as "0 minutes" while the user is
// still waiting.
func computeTaskProvisionETA(run *store.ComputeTaskRun, now time.Time) *int {
	if run == nil || run.ConfirmedAt == nil {
		return nil
	}
	remaining := computeTaskProvisioningSeconds - int(now.Sub(*run.ConfirmedAt).Seconds())
	if remaining < 60 {
		remaining = 60
	}
	return &remaining
}

// computeTaskQueuePosition reports the 1-based FIFO position while a task waits
// for capacity. Stores that do not track the queue return nil and the page keeps
// saying the wait is unknown.
func computeTaskQueuePosition(ctx context.Context, st store.ComputeTaskStore, uid int64, id string, run *store.ComputeTaskRun) *int {
	queue, ok := st.(store.ComputeTaskQueueStore)
	if !ok || run == nil || run.State != store.ComputeTaskQueued {
		return nil
	}
	ahead, err := queue.ComputeTaskQueueAhead(ctx, uid, id)
	if err != nil {
		return nil
	}
	position := ahead + 1
	return &position
}

// computeTaskQueueETA turns the FIFO position into a lower bound on the wait
// before the job starts. The platform opens one task at a time (the provider
// serializes queue mutations) and one round takes about six and a half minutes
// end to end — measured on 2026-12-02: 81s queue, 223s for the provider to build
// the nodes, 69s for them to register with Slurm, then the job. The jobs ahead
// may run longer, so this is a floor, not a promise.
func computeTaskQueueETA(position *int) *int {
	if position == nil || *position <= 0 {
		return nil
	}
	eta := *position * computeTaskProvisioningSeconds
	return &eta
}

// computeTaskQueueDeadline is when the platform stops waiting for capacity and
// returns the reservation. The caller sees it so a long wait is never silent.
func computeTaskQueueDeadline(run *store.ComputeTaskRun, timeout time.Duration) *time.Time {
	if run == nil || run.State != store.ComputeTaskQueued || timeout <= 0 || run.ConfirmedAt == nil {
		return nil
	}
	deadline := run.ConfirmedAt.Add(timeout)
	return &deadline
}

// QueueTimeout reports how long a confirmed task may wait for capacity.
func (h *ComputeTaskHandler) QueueTimeout() time.Duration {
	if h == nil {
		return 0
	}
	return h.queueTimeout
}

// RunComputeTaskQueueReaper cancels queued tasks past their deadline so a caller
// never keeps a reservation without ever getting capacity.
func RunComputeTaskQueueReaper(expiry store.ComputeTaskQueueExpiryStore, timeout time.Duration) {
	if expiry == nil || timeout <= 0 {
		return
	}
	// Sweep once at start so a restart never leaves a task past its deadline
	// holding credits until the first tick.
	expireQueuedComputeTasks(expiry, timeout)
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		expireQueuedComputeTasks(expiry, timeout)
	}
}

func expireQueuedComputeTasks(expiry store.ComputeTaskQueueExpiryStore, timeout time.Duration) {
	expired, err := expiry.ExpireQueuedComputeTasks(context.Background(), time.Now().UTC().Add(-timeout), 50)
	if err != nil {
		log.Printf("compute task queue reaper: %v", err)
		return
	}
	if expired > 0 {
		log.Printf("compute task queue reaper: cancelled %d task(s) past the %s queue deadline", expired, timeout)
	}
}

// RunComputeTaskStallWatch finds active tasks nobody is advancing. A live worker
// renews its lease and writes progress on every poll (four seconds), so a task
// whose lease lapsed and whose progress went quiet is orphaned. Tasks without
// any external intent may be requeued. Lease takeover resumes the other tasks.
func RunComputeTaskStallWatch(watch store.ComputeTaskStallStore, window, interval time.Duration) {
	if watch == nil || window <= 0 {
		return
	}
	if interval <= 0 {
		interval = time.Minute
	}
	alerted := map[string]time.Time{}
	sweepStalledComputeTasks(watch, window, alerted)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for range ticker.C {
		sweepStalledComputeTasks(watch, window, alerted)
	}
}

func sweepStalledComputeTasks(watch store.ComputeTaskStallStore, window time.Duration, alerted map[string]time.Time) {
	cutoff := time.Now().UTC().Add(-window)
	stalls, err := watch.ListStalledComputeTasks(context.Background(), cutoff, 50)
	if err != nil {
		log.Printf("compute task stall watch: %v", err)
		return
	}
	seen := make(map[string]bool, len(stalls))
	requeued, reported := 0, 0
	for _, stall := range stalls {
		seen[stall.ID] = true
		if stall.HasNodes {
			// It already owns provider resources. Requeueing would let the queue
			// deadline cancel the task and refund it while the nodes keep billing,
			// so only report; the worker's lease takeover reclaims them.
			reported++
			if last, ok := alerted[stall.ID]; ok && time.Since(last) < time.Hour {
				continue
			}
			alerted[stall.ID] = time.Now()
			log.Printf("compute task stall watch: %s has no worker progress for %s (phase %s, nodes=true); left for the worker to reclaim",
				stall.ID, window, stall.Phase)
			continue
		}
		done, err := watch.RequeueStalledComputeTask(context.Background(), stall.ID, cutoff, time.Now().UTC())
		if err != nil {
			log.Printf("compute task stall watch: requeue %s: %v", stall.ID, err)
			continue
		}
		if done {
			requeued++
			log.Printf("compute task stall watch: requeued %s (phase %s) after %s without progress",
				stall.ID, stall.Phase, window)
			continue
		}
		// The database refused it (a phase that reached Slurm, or a resource that
		// appeared between the listing and the update). Report it once an hour.
		reported++
		if last, ok := alerted[stall.ID]; ok && time.Since(last) < time.Hour {
			continue
		}
		alerted[stall.ID] = time.Now()
		log.Printf("compute task stall watch: %s has no worker progress for %s (phase %s, nodes=%v); left for the worker to reclaim",
			stall.ID, window, stall.Phase, stall.HasNodes)
	}
	for id := range alerted {
		if !seen[id] {
			delete(alerted, id)
		}
	}
	if len(stalls) > 0 {
		log.Printf("compute task stall watch: %d stalled task(s), %d requeued, %d reported", len(stalls), requeued, reported)
	}
}

func (h *ComputeTaskHandler) serveWorker(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	token, bearer := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if r.Method != http.MethodPost || !bearer || subtle.ConstantTimeCompare([]byte(token), []byte(h.workerToken)) != 1 {
		computeTaskHTTPError(w, http.StatusUnauthorized, "compute_worker_unauthorized")
		return
	}
	var in struct {
		Action   string                    `json:"action"`
		ID       string                    `json:"quote_id,omitempty"`
		Lease    string                    `json:"lease,omitempty"`
		Progress store.ComputeTaskProgress `json:"progress,omitempty"`
	}
	if err := decodeComputeTaskJSON(r.Body, 16<<10, &in); err != nil {
		// A truncated body from a container swap looks exactly like a real
		// refusal; the decode error is the only thing that tells them apart, so
		// keep it in the log instead of answering a bare 400.
		log.Printf("compute task worker request rejected: %v", err)
		computeTaskHTTPError(w, http.StatusBadRequest, "invalid_compute_worker_request")
		return
	}
	ctx := r.Context()
	now := time.Now().UTC()
	if in.Action == "claim" {
		h.claim(ctx, w, now)
		return
	}
	if !computeTaskIDPattern.MatchString(in.ID) || !computeTaskIDPattern.MatchString(in.Lease) {
		computeTaskHTTPError(w, http.StatusBadRequest, "invalid_compute_worker_identity")
		return
	}
	var err error
	switch in.Action {
	case "save":
		err = h.store.SaveComputeTaskProgress(ctx, in.ID, in.Lease, in.Progress)
	case "settle":
		var run *store.ComputeTaskRun
		run, err = h.store.GetComputeTaskForWorker(ctx, in.ID)
		if err == nil {
			amount, success, valid := computeTaskEarlySettlement(run, in.Progress, now)
			if !valid {
				computeTaskHTTPError(w, http.StatusUnprocessableEntity, "compute_settle_unverified")
				return
			}
			settler, ok := h.store.(store.ComputeTaskSettleStore)
			if !ok {
				computeTaskHTTPError(w, http.StatusServiceUnavailable, "compute_settle_unsupported")
				return
			}
			err = settler.SettleComputeTask(ctx, in.ID, in.Lease, in.Progress, amount, success, now)
		}
	case "finish":
		var run *store.ComputeTaskRun
		run, err = h.store.GetComputeTaskForWorker(ctx, in.ID)
		if err == nil {
			var (
				amount         int64
				success, valid bool
			)
			if run.SettledUnits != nil {
				// Settled when the job ended; the terminal transition must not
				// price the teardown time again.
				amount = *run.SettledUnits
				success = run.SettledSucceeded != nil && *run.SettledSucceeded
				valid = true
			} else {
				amount, success, valid = computeTaskSettlement(run, in.Progress, now)
			}
			if !valid {
				computeTaskHTTPError(w, http.StatusUnprocessableEntity, "compute_release_unverified")
				return
			}
			err = h.store.FinishComputeTask(ctx, in.ID, in.Lease, in.Progress, amount, success, now)
		}
	default:
		computeTaskHTTPError(w, http.StatusBadRequest, "unknown_compute_worker_action")
		return
	}
	if err != nil {
		computeTaskHTTPError(w, http.StatusConflict, "compute_task_update_conflict")
		return
	}
	// finish 已经提交（回执与结算同事务入箱）：立刻唤醒投递器，别让调用方等到下一个
	// 周期扫描；Kick 丢了也有 5 秒兜底，不影响正确性。
	if (in.Action == "finish" || in.Action == "settle") && h.receiptKicker != nil {
		h.receiptKicker.Kick()
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *ComputeTaskHandler) claim(ctx context.Context, w http.ResponseWriter, now time.Time) {
	lease, err := newComputeTaskID()
	if err != nil {
		computeTaskHTTPError(w, http.StatusServiceUnavailable, "compute_claim_unavailable")
		return
	}
	var run *store.ComputeTaskRun
	if admissionStore, ok := h.store.(store.ComputeTaskAdmissionStore); ok {
		run, err = admissionStore.ClaimComputeTaskWithPolicy(ctx, lease, now, now.Add(store.ComputeTaskLeaseTTL), h.capacityPolicy)
	} else {
		run, err = h.store.ClaimComputeTask(ctx, lease, now, now.Add(store.ComputeTaskLeaseTTL))
	}
	if err != nil {
		computeTaskHTTPError(w, http.StatusServiceUnavailable, "compute_claim_unavailable")
		return
	}
	if run == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeServiceJSON(w, http.StatusOK, struct {
		*store.ComputeTaskRun
		Lease string `json:"lease"`
	}{run, run.Lease})
}

func computeTaskSettlement(run *store.ComputeTaskRun, progress store.ComputeTaskProgress, now time.Time) (amount int64, success, valid bool) {
	if run == nil || run.ConfirmedAt == nil || !reflect.DeepEqual(run.Progress, progress) ||
		progress.ReleasedAt == nil || progress.ReleasedAt.Before(*run.ConfirmedAt) || progress.ReleasedAt.After(now.Add(5*time.Second)) {
		return 0, false, false
	}
	if progress.QueueID != "" && progress.QueueDeleteOperation == "" {
		return 0, false, false
	}
	nodes := len(progress.NodeIDs)
	if nodes == 0 {
		return 0, false, progress.Phase == "rejected" && progress.Problem != "" && progress.SlurmJobID == "" &&
			progress.ExpandOperation == "" && progress.ProvisionStartedAt == nil && len(progress.InstanceIDs) == 0 && len(progress.VolumeIDs) == 0
	}
	if progress.Phase != "released" || progress.QueueID == "" || progress.ProvisionStartedAt == nil ||
		progress.ProvisionStartedAt.Before(*run.ConfirmedAt) || !progress.ReleasedAt.After(*progress.ProvisionStartedAt) || progress.ExpandOperation == "" {
		return 0, false, false
	}
	if nodes > run.Spec.Nodes || len(progress.NodeNames) != nodes || len(progress.InstanceIDs) != nodes || len(progress.VolumeIDs) < nodes || progress.ShrinkOperation == "" {
		return 0, false, false
	}
	return computeTaskSlurmCharge(run, progress, nodes)
}

// computeTaskFailureRecorded decides whether an unsuccessful job carries enough
// evidence to be settled. A scheduler verdict of "this job failed" (state plus
// exit code) is the evidence; the free-text note is there for humans. Requiring
// the note turned a plain "FAILED" into an unprocessable settle that no worker
// retry could clear, which stranded the task (and the still-running nodes) in
// reconcile. A job the scheduler calls COMPLETED is not evidence of a failure:
// when its numbers do not add up the payload is still refused, so a mismatch
// cannot be laundered into a cheap "failed" settlement.
func computeTaskFailureRecorded(progress store.ComputeTaskProgress) bool {
	if progress.SlurmState != "" && progress.SlurmState != "COMPLETED" && progress.SlurmExitCode != "" {
		return true
	}
	return progress.Problem != ""
}

// computeTaskEarlySettlement prices a task as soon as its Slurm job ends, so the
// caller can be settled and receipted without waiting for the provider to finish
// reclaiming the nodes (which takes minutes).
func computeTaskEarlySettlement(run *store.ComputeTaskRun, progress store.ComputeTaskProgress, now time.Time) (amount int64, success, valid bool) {
	if run == nil || run.ConfirmedAt == nil || !reflect.DeepEqual(run.Progress, progress) {
		return 0, false, false
	}
	if progress.Phase != "slurm_done" || progress.SlurmState == "NOT_SUBMITTED" || progress.ProvisionStartedAt == nil ||
		progress.ProvisionStartedAt.Before(*run.ConfirmedAt) || progress.ProvisionStartedAt.After(now) ||
		progress.QueueID == "" || progress.ExpandOperation == "" {
		return 0, false, false
	}
	nodes := len(progress.NodeIDs)
	if nodes == 0 || nodes > run.Spec.Nodes || len(progress.NodeNames) != nodes ||
		len(progress.InstanceIDs) != nodes || len(progress.VolumeIDs) < nodes {
		return 0, false, false
	}
	if progress.SlurmDoneAt != nil && (progress.SlurmDoneAt.Before(progress.ProvisionStartedAt.Truncate(time.Second)) ||
		progress.SlurmDoneAt.After(now.Add(5*time.Second))) {
		return 0, false, false
	}
	return computeTaskSlurmCharge(run, progress, nodes)
}

func computeTaskSlurmCharge(run *store.ComputeTaskRun, progress store.ComputeTaskProgress, nodes int) (amount int64, success, valid bool) {
	if progress.SlurmState == "NOT_SUBMITTED" {
		return 0, false, progress.SlurmJobID == "" && progress.SlurmExitCode == "" &&
			progress.SlurmElapsed == 0 && progress.SlurmAllocatedCPUs == 0 && len(progress.SlurmNodeList) == 0 &&
			progress.SubmitIntentAt != nil && !progress.SubmitIntentAt.Before(*progress.ProvisionStartedAt) &&
			progress.SlurmDoneAt != nil && !progress.SlurmDoneAt.Before(progress.SubmitIntentAt.Add(10*time.Minute)) &&
			(progress.ReleasedAt == nil || !progress.SlurmDoneAt.After(*progress.ReleasedAt))
	}
	if progress.SlurmJobID == "" || progress.SlurmElapsed < 0 || progress.SlurmAllocatedCPUs < 0 {
		return 0, false, false
	}
	success = progress.SlurmState == "COMPLETED" && progress.SlurmExitCode == "0:0" &&
		nodes == run.Spec.Nodes && slices.Equal(sortedComputeNodes(progress.SlurmNodeList), sortedComputeNodes(progress.NodeNames)) &&
		progress.SlurmAllocatedCPUs >= nodes*run.Spec.LogicalCPUs && progress.SlurmElapsed <= int64(run.Spec.WallSeconds)
	if !success && !computeTaskFailureRecorded(progress) {
		return 0, false, false
	}
	if !success && progress.SlurmAllocatedCPUs == 0 && progress.SlurmElapsed == 0 {
		return 0, false, true
	}
	// Worker progress historically omits zero elapsed seconds when stored. The
	// accounting memory field distinguishes a recorded zero for an allocated job
	// from a checkpoint that lacks accounting evidence.
	if progress.SlurmElapsed == 0 && progress.SlurmRequestedMem == "" {
		return 0, false, false
	}
	// Use the scheduler's run time. Polling and teardown can both be delayed.
	seconds := max(int64(1), progress.SlurmElapsed)
	if seconds > run.MaxNodeSeconds/int64(nodes) {
		return run.MaxUnits, success, true
	}
	amount, valid = computeTaskCharge(run.Rate, nodes, seconds)
	return min(amount, run.MaxUnits), success, valid
}

func sortedComputeNodes(names []string) []string {
	result := slices.Clone(names)
	slices.Sort(result)
	return result
}
