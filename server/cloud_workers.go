// Package server - cloud virtual employee control plane.
//
// Cloud workers are virtual employees that run on Tianyi cloud worker images
// (built and managed by the XiaoBa-CLI ops pipeline). This handler exposes the
// web control plane used by the "云托管" entry in the AI-assistant store modal:
//
//   - create quota (CATSCO_WORKER_CREATE_QUOTA, unset = 0 = disabled)
//   - cloud worker roster (name / status / version / image)
//   - update / rollback (keep data, swap Part A artifacts) vs reset (drop data,
//     destroy and recreate from image) — strictly separate, documented actions
//
// Heavy cloud operations (provision / rollback / reset / image list) are
// delegated to executable scripts configured through environment variables so
// credentials stay server-side. Scripts run on the Linux server image (no
// PowerShell), so each one must be an executable file with a proper shebang
// (e.g. #!/usr/bin/env bash). When a script is not configured the matching
// endpoint returns 503, which keeps the control plane safe to ship without the
// worker pipeline wired up.
package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// CloudWorkerHandler exposes the cloud-managed virtual employee control plane.
type CloudWorkerHandler struct {
	db   store.Store
	bots *BotHandler

	// create quota per owner uid, from CATSCO_WORKER_CREATE_QUOTA.
	quota map[int64]int

	// Executable scripts invoked for heavy cloud operations (empty = disabled).
	provisionScript string
	resetScript     string
	renewScript     string
	// changePlanScript pushes a package tier change (light/standard/pro/heavy) to
	// the packed container. Empty = tier changes stay a database-only fact.
	changePlanScript string
	// billingScript is optional: an empty value falls back to the historical
	// location next to renewScript and then to the image's ops directory.
	billingScript      string
	updateScript       string
	rollbackScript     string
	destroyScript      string
	expireScript       string
	imagesScript       string
	releasesScript     string
	statusScript       string
	sshJumpHost        string
	sshJumpAlias       string
	sshJumpPort        string
	sshJumpUser        string
	sshJumpKey         string
	sshHostJumpKey     string
	sshStateRoot       string
	sshHostStateRoot   string
	sshUser            string
	sshPort            string
	packedControlPlane string
	packedSSHKey       string
	credits            CloudWorkerCreditStore
	publicProfileJSON  string

	scriptTimeout time.Duration

	// opLocks serializes cloud operations (create / update / rollback / reset /
	// delete) per owner, not globally.
	//
	// These actions are low-frequency and long-running (a provision takes about
	// 25 seconds), so a single process-wide mutex meant one buyer's provision
	// rejected every other buyer with "another operation is already running".
	// At peak that is not a wait, it is an outage: only one person could buy per
	// half minute, and everyone else got a conflict. What actually needs to be
	// atomic is one owner's quota check plus create, which is what a per-owner
	// lock gives. Two different owners provisioning in parallel is safe: they get
	// different tenants and different containers, and the shared-fleet slot
	// decision is made on the cluster side.
	opLocksMu sync.Mutex
	opLocks   map[int64]*sync.Mutex

	// sweepMu keeps the periodic expiry sweep from overlapping itself. It is not
	// an owner operation gate: the sweep works on existing lifecycles and is
	// protected by database claims, which is what makes it safe next to a
	// concurrent create.
	sweepMu     sync.Mutex
	operationMu sync.Mutex
	operations  map[string]cloudWorkerOperation

	// orphanRetryBlocked backs off accounts whose paid credit could not be
	// turned into a worker (see retryOrphanedCloudWorkerCredits). Sweeps run
	// every minute, so without this a permanently broken account would spend a
	// create attempt — and log a failure — on every tick. Process-local on
	// purpose: a restart retries once, which is what we want after a deploy.
	orphanMu           sync.Mutex
	orphanRetryBlocked map[int64]time.Time

	// packedDriftMu guards packedMissingStreak / packedDriftSnapshot: how many
	// consecutive *distinct* status snapshots reported a shared-fleet container
	// as absent. Snapshot identity matters — the admin roster is polled far more
	// often than the cluster status script refreshes, so counting requests
	// would turn three polls into "three observations".
	packedDriftMu       sync.Mutex
	packedMissingStreak map[string]int
	packedDriftSnapshot time.Time

	// orphanSweepInactiveOnce reports, once, why the orphan-credit backstop is
	// not running. Two things disable it and neither is visible from the
	// outside: the credit store not implementing the query (a wiring change, or
	// a deployment whose adapter predates it) and an unconfigured provision
	// script. Both used to be a bare `return`.
	orphanSweepInactiveOnce sync.Once

	// sweepInactiveOnce / queueSweepInactiveOnce do the same for the two other
	// background loops: the expiry sweep (needs a destroy script and a lifecycle
	// store) and the capacity-queue retry (needs a provision script and a queue
	// store). All three used to fail closed and silent.
	sweepInactiveOnce      sync.Once
	queueSweepInactiveOnce sync.Once

	// idleSweeps counts consecutive expiry sweeps that found nothing due, so the
	// loop can emit a low-frequency heartbeat. Guarded by sweepMu:
	// sweepExpiredWorkersLocked only ever runs with the gate held.
	//
	// Why this exists: a healthy sweeper with nothing due used to return before
	// its only log line, so production showed zero `[cloud-worker]` output for
	// hours. "Idle" and "wedged" then look identical from the outside — which is
	// exactly the ambiguity that cost a full investigation round on 2026-11-03,
	// where an empty sweep was mistaken for a broken one. One line every ten
	// minutes (144/day) makes an absence of output meaningful again.
	idleSweeps int

	// orphanSweepActive records that the backstop actually reached the store at
	// least once, so /health-style checks can tell "running" from "silently off".
	orphanSweepActive atomic.Bool

	// Cloud provider reads take seconds and must never sit on the HTTP request
	// path. Requests read the latest completed snapshot while one background
	// refresh (at most) updates it. Failed refreshes retain the last good value.
	cacheMu sync.Mutex

	statusSnapshot       map[string]cloudInstanceInfo
	statusUpdatedAt      time.Time
	statusLastAttempt    time.Time
	statusLoaded         bool
	statusRefreshing     bool
	statusRefreshPending bool

	imageSnapshot       []cloudImageSummary
	imageUpdatedAt      time.Time
	imageLastAttempt    time.Time
	imagesLoaded        bool
	imagesRefreshing    bool
	imageRefreshPending bool
	regionalImageCaches map[string]*cloudRegionalImageCache

	releaseSnapshot       []cloudReleaseSummary
	releaseUpdatedAt      time.Time
	releaseLastAttempt    time.Time
	releasesLoaded        bool
	releasesRefreshing    bool
	releaseRefreshPending bool
}

const (
	cloudWorkerStatusSnapshotTTL  = 10 * time.Second
	cloudWorkerStatusRetryDelay   = 15 * time.Second
	cloudWorkerStatusMaxTrustAge  = 2 * time.Minute
	cloudWorkerImageSnapshotTTL   = time.Minute
	cloudWorkerImageRetryDelay    = 15 * time.Second
	cloudWorkerImageMaxTrustAge   = 10 * time.Minute
	cloudWorkerReleaseSnapshotTTL = time.Minute
	cloudWorkerReleaseRetryDelay  = 15 * time.Second
	cloudWorkerReleaseMaxTrustAge = 10 * time.Minute
	// Provider status checks may need one or more paginated ctyun calls plus a
	// bounded SSH version probe. Keep this longer than the script's per-call
	// timeout so a valid provider response is not discarded by the control plane.
	cloudWorkerStatusProbeTimeout  = 2 * time.Minute
	cloudWorkerImageProbeTimeout   = 30 * time.Second
	cloudWorkerReleaseProbeTimeout = 30 * time.Second
)

// workerUsernameRe constrains cloud worker usernames so the derived tenant
// name stays safe to embed in URL paths and script argv.
// 上界与 maxUsernameLen 对齐：租户名 "bot-"+username 还要拼成 packed-<tenant>[-sb]。
var workerUsernameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,48}$`)
var workerTenantSeparatorRe = regexp.MustCompile(`-+`)

func cloudWorkerTenantName(username string) string {
	name := workerTenantSeparatorRe.ReplaceAllString("bot-"+strings.TrimSpace(username), "-")
	return strings.Trim(name, "-.")
}

// packedTenantNameMaxLen 是共享容器集群对租户名的硬上限。
//
// 容器名是 packed-<tenant>，故障切换还会建 packed-<tenant>-sb。incus 对实例名的
// 限制是 1-63 字符（2026-11-05 在 prod-1 用 `incus init --empty` 逐档实测：63 建得出，
// 64 直接报 "Invalid instance name: Name must be 1-63 characters long"）。
// "packed-" 占 7 个、"-sb" 占 3 个，所以租户名最多 53 —— 也就是 username 最多 49。
//
// 超了不是"名字不好看"：主容器可能根本建不出来，或者建出来了但永远没有 standby。
// 独享 ECS 用不到容器名，不受这条限制。
const packedTenantNameMaxLen = len("bot-") + maxUsernameLen

func validatePackedTenantName(profile string, tenantName string) error {
	if profile != types.CloudWorkerPackedShared {
		return nil
	}
	if len(tenantName) <= packedTenantNameMaxLen {
		return nil
	}
	// 用户注册后**改不了 username**，所以不能建议"请缩短后重试"——那是个死胡同。
	// 这条只可能命中历史遗留数据（新注册已经在入口挡掉了），走人工处理。
	return fmt.Errorf("用户名过长（%d 字符，共享集群上限 %d）：用户名注册后不可修改，请联系管理员处理该账号，或改用独享 ECS 方案",
		len(tenantName)-len("bot-"), packedTenantNameMaxLen-len("bot-"))
}

// CloudWorkerConfig configures the cloud worker control plane.
type CloudWorkerConfig struct {
	PublicProfileJSON string // CATSCO_WORKER_PUBLIC_PROFILE_JSON; non-secret resource configuration only
	CreateQuota       string // CATSCO_WORKER_CREATE_QUOTA "<uid>=<n>;<uid>=<n>" — unset means 0 (disabled)
	ProvisionScript   string // CATSCO_WORKER_PROVISION_SCRIPT
	ResetScript       string // CATSCO_WORKER_RESET_SCRIPT
	RenewScript       string // CATSCO_WORKER_RENEW_SCRIPT
	// ChangePlanScript is CATSCO_WORKER_CHANGE_PLAN_SCRIPT. Optional: when set, an
	// upgrade that changes the package's shared-fleet tier is pushed to the
	// container (memory/swap/disk limits) instead of only extending the paid
	// window. Empty disables the tier sync entirely.
	ChangePlanScript string // CATSCO_WORKER_CHANGE_PLAN_SCRIPT
	// BillingScript is CATSCO_WORKER_BILLING_SCRIPT. Optional: the trial
	// conversion/suspend script normally sits in the image's ops directory, and
	// leaving this empty keeps that default without hard-coding it in callers.
	BillingScript  string // CATSCO_WORKER_BILLING_SCRIPT
	UpdateScript   string // CATSCO_WORKER_UPDATE_SCRIPT
	RollbackScript string // CATSCO_WORKER_ROLLBACK_SCRIPT
	DestroyScript  string // CATSCO_WORKER_DESTROY_SCRIPT
	ExpireScript   string // CATSCO_WORKER_EXPIRE_SCRIPT (optional; stops a packed worker at package expiry)
	ImagesScript   string // CATSCO_WORKER_IMAGES_SCRIPT
	ReleasesScript string // CATSCO_WORKER_RELEASES_SCRIPT
	StatusScript   string // CATSCO_WORKER_STATUS_SCRIPT (batch instance status TSV; empty = status is "unavailable")
	SSHJumpHost    string
	SSHJumpAlias   string
	SSHJumpPort    string
	SSHJumpUser    string
	SSHJumpKey     string
	// SSHHostJumpKey and SSHHostStateRoot are paths as seen from the
	// cats-ctyun host, where copied admin commands are executed. They must
	// never contain key material itself.
	SSHHostJumpKey   string
	SSHStateRoot     string
	SSHHostStateRoot string
	SSHUser          string
	SSHPort          string
	// PackedControlPlane is the shared-cluster control-plane host that
	// operators SSH into to reach tenant containers (incus). Empty disables
	// the generated packed SSH command. It is a topology hint, not a secret.
	PackedControlPlane string
	// PackedSSHKey is the key path operators must pass to ssh -i when entering
	// the control plane. It is a path hint for the generated command, never
	// key material. Empty falls back to ~/.ssh/agents.key.
	PackedSSHKey string
}

// CloudWorkerCreditStore is optional for compatibility with focused test
// stores. Production adapters persist one-time paid cloud-worker credits.
type CloudWorkerCreditStore interface {
	CloudWorkerCreditSummary(uid int64) (total, available int, err error)
	ReserveCloudWorkerCredit(uid int64, reservation string) (bool, error)
	CommitCloudWorkerCredit(uid int64, reservation string, workerUID int64, tenantName string, graceDays int) error
	ReleaseCloudWorkerCredit(uid int64, reservation string) error
	ExtendCloudWorkerLifecycles(uid int64, expiresAt time.Time, graceDays int) error
	ListCloudWorkerLifecycleDue(now time.Time, limit int) ([]CloudWorkerLifecycle, error)
	MarkCloudWorkerLifecyclePending(id int64, deleteAfter time.Time) error
	ClaimCloudWorkerLifecycleDeletion(id int64) (bool, error)
	MarkCloudWorkerLifecycleDeleted(id int64, errText string) error
}

// cloudWorkerQueueStore parks a paid credit that could not be provisioned
// because the package tier's shared fleet had no free slot, and reports the
// queue so the console can show a wait instead of an error.
//
// Kept separate from CloudWorkerCreditStore so focused test stores keep
// compiling; a store that cannot queue simply falls back to releasing the
// credit, which the buyer can spend again after capacity returns.
type cloudWorkerQueueStore interface {
	QueueCloudWorkerCredit(uid int64, reservation string) (bool, error)
	CloudWorkerQueuePosition(uid int64) (int, error)
	ListQueuedCloudWorkerCredits(minAge time.Duration, limit int) ([]types.CloudWorkerQueuedCredit, error)
	ClaimQueuedCloudWorkerCredit(uid int64) (bool, error)
}

// A typed retry releases one queued credit, keeping other tiers parked until
// their own retry. The legacy queue interface remains unchanged.
type cloudWorkerRuntimeQueueStore interface {
	ClaimQueuedCloudWorkerRuntimeCredit(uid int64, runtimePlan string) (bool, error)
}

// cloudWorkerQueueRetrySeconds is how long a queued buyer is told to wait
// before the console re-checks. It matches the capacity sweep interval: a slot
// that frees up is picked up within about a minute, so a shorter hint would
// only produce pointless polling.
const cloudWorkerQueueRetrySeconds = 60

// cloudWorkerQueueMinAge keeps the sweep from retrying the same credit inside
// back-to-back sweeps. A tier that just filled up needs a release (a destroy or
// an expiry) before it has room again, and that takes far longer than one tick.
const cloudWorkerQueueMinAge = 45 * time.Second

// cloudWorkerCapacityFull reports whether a failed provision was caused by an
// exhausted tier pool rather than by a broken machine.
//
// The packed adapter exits with 75 for this case so the distinction survives
// the shell boundary; the message check keeps older adapters (which die with a
// generic code) from being reported to buyers as an infrastructure failure.
func cloudWorkerCapacityFull(err error, output string) bool {
	if err == nil {
		return false
	}
	var exitErr interface{ ExitCode() int }
	if errors.As(err, &exitErr) && exitErr.ExitCode() == 75 {
		return true
	}
	return strings.Contains(output, "is full on every member") || strings.Contains(output, "cluster placement failed")
}

// cloudWorkerQueuePosition reports this owner's place in the capacity queue,
// or -1 when nothing is queued. It is best-effort: a store without queue
// support simply reports "not queued".
func (h *CloudWorkerHandler) cloudWorkerQueuePosition(uid int64) int {
	queuer, ok := h.credits.(cloudWorkerQueueStore)
	if !ok || uid <= 0 {
		return -1
	}
	position, err := queuer.CloudWorkerQueuePosition(uid)
	if err != nil {
		log.Printf("[cloud-worker] queue position uid=%d failed: %v", uid, err)
		return -1
	}
	return position
}

// CloudWorkerLifecycleExtender is the per-instance form used when the
// provider returns an authoritative expiry for a renewal. Keeping this
// optional preserves compatibility with focused/test stores that only expose
// the older owner-wide extension method.
type CloudWorkerLifecycleExtender interface {
	ExtendCloudWorkerLifecycle(id int64, expiresAt time.Time, graceDays int) error
}

// CloudWorkerCreditAdminStore is the narrow operator-only surface for
// granting additional one-time cloud-worker credits. Paid plans create
// credits during payment fulfillment; manual credits must go through this
// admin path rather than the static rollout quota.
type CloudWorkerCreditAdminStore interface {
	GrantCloudWorkerCredits(uid int64, count int, sourceRef string, expiresAt *time.Time) (int, error)
}

// CloudWorkerLifecycleRegistrar lets the create path persist a cleanup row of
// its own: an immediately due one when a provider instance was created but its
// paid credit was revoked concurrently (for example by a refund), or a
// package-following one for creations that carry no bounded credit at all
// (legacy static quota, perpetual manual grants). It is intentionally
// separate from CloudWorkerCreditStore so focused test stores remain small.
type CloudWorkerLifecycleRegistrar interface {
	RegisterCloudWorkerLifecycle(workerUID, ownerUID int64, tenantName string, packageExpiresAt time.Time, billingMode string, graceDays int) error
}

// CloudWorkerLifecycleForcer marks a lifecycle due for cleanup immediately.
// The pending-cleanup path needs it because the normal pending transition
// refuses rows whose (future) paid window has not elapsed, and a bounded
// credit commit always registers such a row first.
type CloudWorkerLifecycleForcer interface {
	ForceCloudWorkerLifecyclePending(id int64, deleteAfter time.Time) error
}

type CloudWorkerLifecycle = types.CloudWorkerLifecycle

// Tianyi ECS monthly instances enter a provider-side frozen retention period
// of 15 days after package expiry. Keep our lifecycle deadline aligned with
// that documented window so we never promise a shorter recovery period.
const cloudWorkerExpiryGraceDays = 15

// CloudWorkerConfigFromEnv reads configuration from the environment.
func CloudWorkerConfigFromEnv() CloudWorkerConfig {
	return CloudWorkerConfig{
		PublicProfileJSON:  os.Getenv("CATSCO_WORKER_PUBLIC_PROFILE_JSON"),
		CreateQuota:        strings.TrimSpace(os.Getenv("CATSCO_WORKER_CREATE_QUOTA")),
		ProvisionScript:    strings.TrimSpace(os.Getenv("CATSCO_WORKER_PROVISION_SCRIPT")),
		ResetScript:        strings.TrimSpace(os.Getenv("CATSCO_WORKER_RESET_SCRIPT")),
		RenewScript:        strings.TrimSpace(os.Getenv("CATSCO_WORKER_RENEW_SCRIPT")),
		ChangePlanScript:   strings.TrimSpace(os.Getenv("CATSCO_WORKER_CHANGE_PLAN_SCRIPT")),
		BillingScript:      strings.TrimSpace(os.Getenv("CATSCO_WORKER_BILLING_SCRIPT")),
		UpdateScript:       strings.TrimSpace(os.Getenv("CATSCO_WORKER_UPDATE_SCRIPT")),
		RollbackScript:     strings.TrimSpace(os.Getenv("CATSCO_WORKER_ROLLBACK_SCRIPT")),
		DestroyScript:      strings.TrimSpace(os.Getenv("CATSCO_WORKER_DESTROY_SCRIPT")),
		ExpireScript:       strings.TrimSpace(os.Getenv("CATSCO_WORKER_EXPIRE_SCRIPT")),
		ImagesScript:       strings.TrimSpace(os.Getenv("CATSCO_WORKER_IMAGES_SCRIPT")),
		ReleasesScript:     strings.TrimSpace(os.Getenv("CATSCO_WORKER_RELEASES_SCRIPT")),
		StatusScript:       strings.TrimSpace(os.Getenv("CATSCO_WORKER_STATUS_SCRIPT")),
		SSHJumpHost:        strings.TrimSpace(os.Getenv("CTYUN_JUMP_IP")),
		PackedControlPlane: strings.TrimSpace(os.Getenv("PACKED_CONTROL_PLANE")),
		PackedSSHKey:       strings.TrimSpace(os.Getenv("PACKED_SSH_KEY")),
		SSHJumpAlias:       strings.TrimSpace(os.Getenv("CTYUN_JUMP_ALIAS")),
		SSHJumpPort:        strings.TrimSpace(os.Getenv("CTYUN_JUMP_PORT")),
		SSHJumpUser:        strings.TrimSpace(os.Getenv("CTYUN_JUMP_USER")),
		SSHJumpKey:         strings.TrimSpace(os.Getenv("CTYUN_JUMP_KEY")),
		SSHHostJumpKey:     strings.TrimSpace(os.Getenv("CTYUN_WORKER_SSH_JUMP_KEY")),
		SSHStateRoot:       strings.TrimSpace(os.Getenv("CTYUN_WORKER_STATE_ROOT")),
		SSHHostStateRoot:   strings.TrimSpace(os.Getenv("CTYUN_WORKER_SSH_STATE_ROOT")),
		SSHUser:            strings.TrimSpace(os.Getenv("CTYUN_WORKER_SSH_USER")),
		SSHPort:            strings.TrimSpace(os.Getenv("CTYUN_WORKER_SSH_PORT")),
	}
}

// NewCloudWorkerHandler creates a CloudWorkerHandler.
func NewCloudWorkerHandler(db store.Store, bots *BotHandler, cfg CloudWorkerConfig) *CloudWorkerHandler {
	handler := &CloudWorkerHandler{
		publicProfileJSON:  cfg.PublicProfileJSON,
		db:                 db,
		bots:               bots,
		quota:              parseWorkerCreateQuota(cfg.CreateQuota),
		provisionScript:    cfg.ProvisionScript,
		resetScript:        cfg.ResetScript,
		renewScript:        cfg.RenewScript,
		changePlanScript:   cfg.ChangePlanScript,
		billingScript:      cfg.BillingScript,
		updateScript:       cfg.UpdateScript,
		rollbackScript:     cfg.RollbackScript,
		destroyScript:      cfg.DestroyScript,
		expireScript:       cfg.ExpireScript,
		imagesScript:       cfg.ImagesScript,
		releasesScript:     cfg.ReleasesScript,
		statusScript:       cfg.StatusScript,
		sshJumpHost:        cfg.SSHJumpHost,
		sshJumpAlias:       cfg.SSHJumpAlias,
		sshJumpPort:        cfg.SSHJumpPort,
		sshJumpUser:        cfg.SSHJumpUser,
		sshJumpKey:         cfg.SSHJumpKey,
		sshHostJumpKey:     cfg.SSHHostJumpKey,
		sshStateRoot:       cfg.SSHStateRoot,
		sshHostStateRoot:   cfg.SSHHostStateRoot,
		packedControlPlane: cfg.PackedControlPlane,
		packedSSHKey:       cfg.PackedSSHKey,
		sshUser:            cfg.SSHUser,
		sshPort:            cfg.SSHPort,
		credits:            nil,
		scriptTimeout:      10 * time.Minute,
		operations:         make(map[string]cloudWorkerOperation),
	}
	if credits, ok := db.(CloudWorkerCreditStore); ok {
		handler.credits = credits
	}

	// Warm snapshots as soon as the service starts. This is deliberately
	// asynchronous: startup and the first user request remain independent from
	// Tianyi API latency or availability.
	handler.requestCloudStatusRefresh(true)
	handler.requestCloudImageRefresh(true)
	handler.requestCloudReleaseRefresh(true)
	return handler
}

func newCloudWorkerOperationID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func (h *CloudWorkerHandler) rememberCloudWorkerOperation(op cloudWorkerOperation) {
	now := time.Now()
	h.operationMu.Lock()
	if h.operations == nil {
		h.operations = make(map[string]cloudWorkerOperation)
	}
	for id, existing := range h.operations {
		if !existing.FinishedAt.IsZero() && now.Sub(existing.FinishedAt) > cloudWorkerOperationRetention {
			delete(h.operations, id)
		}
	}
	h.operations[op.ID] = op
	h.operationMu.Unlock()
}

func (h *CloudWorkerHandler) finishCloudWorkerOperation(id, state, errorCode string) {
	h.operationMu.Lock()
	defer h.operationMu.Unlock()
	op, ok := h.operations[id]
	if !ok {
		return
	}
	op.State = state
	op.ErrorCode = errorCode
	op.FinishedAt = time.Now()
	h.operations[id] = op
}

func (h *CloudWorkerHandler) cloudWorkerOperation(id string) (cloudWorkerOperation, bool) {
	h.operationMu.Lock()
	defer h.operationMu.Unlock()
	op, ok := h.operations[id]
	if !ok || (!op.FinishedAt.IsZero() && time.Since(op.FinishedAt) > cloudWorkerOperationRetention) {
		if ok {
			delete(h.operations, id)
		}
		return cloudWorkerOperation{}, false
	}
	return op, true
}

// ownerOperationLock returns the mutex guarding one owner's cloud operations.
//
// Entries are never deleted: an owner only gets one when they have a cloud
// worker, so the map is bounded by the number of buyers rather than by traffic.
func (h *CloudWorkerHandler) ownerOperationLock(uid int64) *sync.Mutex {
	h.opLocksMu.Lock()
	defer h.opLocksMu.Unlock()
	if h.opLocks == nil {
		h.opLocks = make(map[int64]*sync.Mutex)
	}
	lock, ok := h.opLocks[uid]
	if !ok {
		lock = &sync.Mutex{}
		h.opLocks[uid] = lock
	}
	return lock
}

// lockOwnerOperation blocks until this owner's cloud operation gate is free.
// The returned mutex must be unlocked by the caller.
func (h *CloudWorkerHandler) lockOwnerOperation(uid int64) *sync.Mutex {
	lock := h.ownerOperationLock(uid)
	lock.Lock()
	return lock
}

// tryBeginOperation takes this owner's cloud operation gate without waiting.
// It returns the locked mutex on success; the caller must unlock it.
func (h *CloudWorkerHandler) tryBeginOperation(w http.ResponseWriter, uid int64) (*sync.Mutex, bool) {
	lock := h.ownerOperationLock(uid)
	if lock.TryLock() {
		return lock, true
	}
	w.Header().Set("Retry-After", "15")
	writeJSON(w, http.StatusConflict, map[string]string{
		"error": "another cloud worker operation is already running for this account",
		"code":  "cloud_worker_operation_busy",
	})
	return nil, false
}

// parseWorkerCreateQuota parses "CATSCO_WORKER_CREATE_QUOTA" of the form
// "<uid>=<n>;<uid>=<n>". Unknown or malformed entries are ignored; an unset or
// empty variable yields an empty map (everyone has quota 0 = cannot create).
func parseWorkerCreateQuota(raw string) map[int64]int {
	quota := map[int64]int{}
	for _, item := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == ';' || r == ',' || r == '\n' || r == '\t'
	}) {
		parts := strings.SplitN(strings.TrimSpace(item), "=", 2)
		if len(parts) != 2 {
			continue
		}
		uid, uidErr := strconv.ParseInt(strings.TrimSpace(parts[0]), 10, 64)
		n, nErr := strconv.Atoi(strings.TrimSpace(parts[1]))
		if uidErr == nil && nErr == nil && uid > 0 && n >= 0 {
			quota[uid] = n
		}
	}
	return quota
}

// cloudWorkerSummary is a roster item for a cloud-managed virtual employee.
//
// There is deliberately no `status` key. It used to be a constant "unknown",
// which is worse than absent: every consumer's `worker.status || fallback` was
// dead code, and a client could not tell "we never checked" from "we checked
// and cannot tell". The authoritative fields are RuntimeStatus (did the
// worker's own runtime connect?) and, on create, deployment_status
// (provisioned/running).
type cloudWorkerSummary struct {
	UID           int64  `json:"uid"`
	Username      string `json:"username"`
	DisplayName   string `json:"display_name"`
	TenantName    string `json:"tenant_name"`
	RuntimeStatus string `json:"runtime_status"`
	Version       string `json:"version,omitempty"`
	ImageID       string `json:"image_id,omitempty"`
	CreatedTime   string `json:"created_time,omitempty"`

	// Cloud-side facts resolved via the status script (empty = unknown).
	CloudStatus  string `json:"cloud_status,omitempty"`
	CloudVersion string `json:"cloud_version,omitempty"`
	CloudImageID string `json:"cloud_image_id,omitempty"`
	// AppVersion is always present: an empty value means the runtime version
	// has not been observed and must not fall back to the bot definition.
	AppVersion      string `json:"app_version"`
	LatestRelease   string `json:"latest_release,omitempty"`
	UpdateAvailable bool   `json:"update_available,omitempty"`
	// Backend is "packed" for the shared-container fleet and empty for a
	// dedicated ECS instance, so clients can label the two distinctly.
	Backend           string `json:"backend,omitempty"`
	DeploymentProfile string `json:"deployment_profile,omitempty"`
	RetainData        bool   `json:"retain_data,omitempty"`
	BillingAction     string `json:"-"`
	OperationID       string `json:"operation_id,omitempty"`
	OperationAction   string `json:"operation_action,omitempty"`
	OperationStatus   string `json:"operation_status,omitempty"`
	TrialNotice       string `json:"trial_notice,omitempty"`
	// 到期与保留期（来自 cloud_worker_lifecycles）。
	//
	// 共享集群的租户没有公网 IP、也没有 SSH —— 面板上真正要回答的问题是
	// "这台员工还能用多久"和"停服后数据保留几天"。这两个值平台本来就算好了，
	// 之前只拿来生成 TrialNotice，没往下传给前端。
	PackageExpiresAt string `json:"package_expires_at,omitempty"`
	DeleteAfter      string `json:"delete_after,omitempty"`
	RetentionDays    int    `json:"retention_days,omitempty"`
	LifecycleState   string `json:"lifecycle_state,omitempty"`
	BillingMode      string `json:"billing_mode,omitempty"`
	ExpiryMode       string `json:"expiry_mode,omitempty"`
	CatsAutoRenew    *bool  `json:"cats_auto_renew,omitempty"`
	RuntimePlan      string `json:"runtime_plan,omitempty"`
}

// cloudWorkerOperation is a short-lived, in-memory record for a long-running
// worker action. The provider operation itself is authoritative; this record
// only lets a client distinguish "accepted and still running" from a failed
// HTTP request. Records are intentionally scoped to the authenticated owner.
type cloudWorkerOperation struct {
	ID         string
	OwnerUID   int64
	TenantName string
	Action     string
	Version    string
	State      string
	ErrorCode  string
	StartedAt  time.Time
	FinishedAt time.Time
}

const cloudWorkerOperationRetention = 30 * time.Minute

// cloudWorkersOfOwner returns the cloud-managed workers owned by uid
// (bots with a non-empty tenant_name).
func (h *CloudWorkerHandler) cloudWorkersOfOwner(uid int64) ([]cloudWorkerSummary, error) {
	lifecycleByTenant := map[string]types.CloudWorkerLifecycle{}
	if store, ok := h.credits.(interface {
		ListCloudWorkerLifecycles(int64) ([]types.CloudWorkerLifecycle, error)
	}); ok {
		rows, err := store.ListCloudWorkerLifecycles(uid)
		if err != nil {
			return nil, fmt.Errorf("list worker lifecycles: %w", err)
		}
		for _, row := range rows {
			lifecycleByTenant[row.TenantName] = row
		}
	}
	bots, err := h.db.ListBotsByOwner(uid)
	if err != nil {
		return nil, err
	}
	workers := []cloudWorkerSummary{}
	for _, b := range bots {
		tenantName, _ := b["tenant_name"].(string)
		if tenantName == "" {
			continue
		}
		if lifecycle, ok := lifecycleByTenant[tenantName]; ok && lifecycle.State == "deleted" {
			continue
		}
		profile, err := h.cloudWorkerProfileForTenant(tenantName)
		if err != nil {
			return nil, err
		}
		w := cloudWorkerSummary{
			TenantName:        tenantName,
			DeploymentProfile: profile,
		}
		if id, ok := b["id"].(int64); ok {
			w.UID = id
		}
		if s, ok := b["username"].(string); ok {
			w.Username = s
		}
		if s, ok := b["display_name"].(string); ok {
			w.DisplayName = s
		}
		if s, ok := b["created_at"].(string); ok {
			// The panel uses the account creation time to tell a brand-new
			// provisioning worker from an established one that dropped offline.
			w.CreatedTime = s
		}
		w.RuntimeStatus = h.cloudWorkerRuntimeStatus(uid, w.UID)
		if lifecycle, ok := lifecycleByTenant[tenantName]; ok {
			w.TrialNotice = trialNotice(lifecycle, time.Now().UTC())
			// 到期/保留期是用户侧最常问的两个数，直接把事实传下去，
			// 不在前端重算（重算必然与生命周期状态脱节）。
			if !lifecycle.PackageExpiresAt.IsZero() {
				w.PackageExpiresAt = lifecycle.PackageExpiresAt.UTC().Format(time.RFC3339)
			}
			if !lifecycle.DeleteAfter.IsZero() {
				w.DeleteAfter = lifecycle.DeleteAfter.UTC().Format(time.RFC3339)
			}
			w.RetentionDays = lifecycle.RetentionDays
			w.LifecycleState = lifecycle.State
			w.ExpiryMode = lifecycle.ExpiryMode
			w.BillingMode = lifecycle.BillingMode
			w.RetainData = lifecycle.RetainData
			w.BillingAction = lifecycle.BillingAction
		}
		workers = append(workers, w)
	}
	sort.Slice(workers, func(i, j int) bool { return workers[i].Username < workers[j].Username })
	return workers, nil
}

// quotaInfo computes the current quota state for uid.
func (h *CloudWorkerHandler) quotaInfo(uid int64, used int) (total, remaining int) {
	total = h.quota[uid]
	remaining = total - used
	if remaining < 0 {
		remaining = 0
	}
	return total, remaining
}

func (h *CloudWorkerHandler) creditInfo(uid int64) (total, available int) {
	if h.credits == nil {
		return 0, 0
	}
	total, available, err := h.credits.CloudWorkerCreditSummary(uid)
	if err != nil {
		log.Printf("[cloud-worker] credit summary for uid %d failed: %v", uid, err)
		return 0, 0
	}
	return total, available
}

// quotaSummary combines the legacy static rollout quota with durable
// one-time credits. The displayed "used" value must include consumed or
// reserved credits as well as currently registered workers; using only
// len(workers) makes a consumed entitlement look unused after its worker
// record is removed or a failed provision is reconciled.
func (h *CloudWorkerHandler) quotaSummary(uid int64, workerCount int) (total, used, remaining int) {
	staticTotal, staticRemaining := h.quotaInfo(uid, workerCount)
	creditTotal, creditAvailable := h.creditInfo(uid)
	total = staticTotal + creditTotal
	remaining = staticRemaining + creditAvailable
	used = total - remaining
	if used < 0 {
		used = 0
	}
	return total, used, remaining
}

// HandleList handles GET /api/cloud-workers — cloud worker roster + quota.
func (h *CloudWorkerHandler) HandleList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	uid := UIDFromContext(r.Context())
	if uid == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	workers, err := h.cloudWorkersOfOwner(uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list cloud workers"})
		return
	}

	// Fill cloud-side facts from the latest completed provider snapshot. A
	// stale/missing snapshot refreshes in the background; this request never
	// waits for Tianyi CLI or provider latency.
	for i := range workers {
		workers[i].CloudStatus = "unavailable"
	}
	h.operationMu.Lock()
	for i := range workers {
		for _, op := range h.operations {
			if op.OwnerUID == uid && op.TenantName == workers[i].TenantName && op.State == "running" {
				workers[i].OperationID = op.ID
				workers[i].OperationAction = op.Action
				workers[i].OperationStatus = op.State
				break
			}
		}
	}
	h.operationMu.Unlock()
	infos, statusLoaded, statusRefreshing, statusUpdatedAt := h.cloudStatusSnapshot()
	if statusLoaded {
		for i := range workers {
			workers[i].CloudStatus = "missing"
			info, ok := infos[workers[i].TenantName]
			if !ok {
				continue
			}
			if info.Status == "" {
				workers[i].CloudStatus = "unknown"
			} else {
				workers[i].CloudStatus = info.Status
			}
			workers[i].CloudImageID = info.ImageID
			workers[i].CloudVersion = info.Version
			workers[i].AppVersion = info.AppVersion
			workers[i].Backend = info.Backend
			if workers[i].DeploymentProfile == types.CloudWorkerPackedShared {
				workers[i].RuntimePlan = info.RuntimePlan
			}
		}
	}
	// The release catalog is independently cached and never blocks this request.
	// Annotate each worker only when both its runtime version and the catalog are
	// known; unknown data must not produce a false update prompt.
	if h.releasesScript != "" {
		releases, releasesLoaded, _, _ := h.cloudReleaseSnapshot()
		if releasesLoaded && len(releases) > 0 {
			latest := releases[0].Version
			for i := range workers {
				workers[i].LatestRelease = latest
				current := strings.TrimPrefix(strings.TrimSpace(workers[i].AppVersion), "v")
				workers[i].UpdateAvailable = current != "" && current != latest
			}
		}
	}

	if reader, ok := h.db.(interface {
		GetCommercialAutoRenewConfig(int64) (*types.CommercialAutoRenewConfig, error)
	}); ok {
		var enabled *bool
		for i := range workers {
			if workers[i].ExpiryMode != types.CloudWorkerExpiryFollowPlan {
				continue
			}
			if enabled == nil {
				config, err := reader.GetCommercialAutoRenewConfig(uid)
				if err != nil {
					break // Omit the field when the opt-in could not be read.
				}
				value := config != nil && config.Enabled && !envBoolValue("CATS_COMMERCIAL_AUTO_RENEW_DISABLED")
				enabled = &value
			}
			workers[i].CatsAutoRenew = enabled
		}
	}

	total, used, remaining := h.quotaSummary(uid, len(workers))
	response := map[string]interface{}{
		"workers":           workers,
		"status_refreshing": statusRefreshing,
		"quota": map[string]interface{}{
			"enabled":   total > 0,
			"total":     total,
			"used":      used,
			"remaining": remaining,
		},
	}
	// A paid credit waiting for a slot is invisible in "workers" (no machine
	// exists yet), so the console needs its own signal. Without it the buyer
	// sees an enabled quota with no worker and clicks create again, which only
	// adds a second queue entry. -1 means nothing is queued; 0 means this buyer
	// is first in line, which still has to be reported.
	if position := h.cloudWorkerQueuePosition(uid); position >= 0 {
		response["queue"] = map[string]interface{}{
			"queued":              true,
			"position":            position,
			"retry_after_seconds": cloudWorkerQueueRetrySeconds,
		}
	}
	if statusLoaded {
		response["status_cached_at"] = statusUpdatedAt.UTC().Format(time.RFC3339Nano)
	}
	writeJSON(w, http.StatusOK, response)
}

// cloudInstanceInfo is one worker instance's cloud-side fact set.
type cloudInstanceInfo struct {
	Status     string
	ImageID    string
	Version    string
	AppVersion string
	PrivateIP  string
	PublicIP   string
	// Backend distinguishes the shared-container fleet ("packed") from a
	// dedicated ECS instance (empty). It comes from the status script's
	// optional eighth column, so older scripts keep working unchanged.
	Backend     string
	RuntimePlan string
}

// parseCloudWorkerStatusTSV parses status-worker.sh output lines of the form
// "instanceName<TAB>instanceStatus<TAB>imageID<TAB>imageVersion<TAB>appVersion"
// keyed by tenant name (instanceName minus the "worker-" prefix). The fifth
// column is optional so rolling deployments can consume the old four-column
// status script output. Malformed lines are ignored.
func parseCloudWorkerStatusTSV(out string) map[string]cloudInstanceInfo {
	infos := map[string]cloudInstanceInfo{}
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		parts := strings.Split(line, "\t")
		if len(parts) < 2 {
			continue
		}
		name := strings.TrimSpace(parts[0])
		if !strings.HasPrefix(name, "worker-") {
			continue
		}
		info := cloudInstanceInfo{Status: strings.ToLower(strings.TrimSpace(parts[1]))}
		if len(parts) >= 4 {
			info.ImageID = strings.TrimSpace(parts[2])
			info.Version = strings.TrimSpace(parts[3])
		}
		if len(parts) >= 5 {
			info.AppVersion = strings.TrimSpace(parts[4])
		}
		if len(parts) >= 6 {
			info.PrivateIP = strings.TrimSpace(parts[5])
		}
		if len(parts) >= 7 {
			info.PublicIP = strings.TrimSpace(parts[6])
		}
		if len(parts) >= 8 {
			info.Backend = strings.ToLower(strings.TrimSpace(parts[7]))
		}
		if len(parts) >= 9 && info.Backend == "packed" {
			if plan := strings.TrimSpace(parts[8]); types.MachinePlanRank(plan) > 0 {
				info.RuntimePlan = plan
			}
		}
		infos[strings.TrimPrefix(name, "worker-")] = info
	}
	return infos
}

// cloudStatusSnapshot returns immediately with the last completed provider
// read and starts a stale refresh in the background. The bools report whether
// a usable snapshot exists and whether a newer one is currently being fetched.
func (h *CloudWorkerHandler) cloudStatusSnapshot() (map[string]cloudInstanceInfo, bool, bool, time.Time) {
	h.requestCloudStatusRefresh(false)

	h.cacheMu.Lock()
	defer h.cacheMu.Unlock()
	infos := make(map[string]cloudInstanceInfo, len(h.statusSnapshot))
	for name, info := range h.statusSnapshot {
		infos[name] = info
	}
	trusted := h.statusLoaded && time.Since(h.statusUpdatedAt) <= cloudWorkerStatusMaxTrustAge
	return infos, trusted, h.statusRefreshing, h.statusUpdatedAt
}

func (h *CloudWorkerHandler) requestCloudStatusRefresh(force bool) {
	if h.statusScript == "" {
		return
	}

	now := time.Now()
	h.cacheMu.Lock()
	due := !h.statusLoaded || now.Sub(h.statusUpdatedAt) >= cloudWorkerStatusSnapshotTTL
	retryAllowed := h.statusLastAttempt.IsZero() || now.Sub(h.statusLastAttempt) >= cloudWorkerStatusRetryDelay
	if (!due && !force) || (!retryAllowed && !force) {
		h.cacheMu.Unlock()
		return
	}
	if h.statusRefreshing {
		if force {
			h.statusRefreshPending = true
		}
		h.cacheMu.Unlock()
		return
	}
	h.statusRefreshing = true
	h.statusLastAttempt = now
	h.cacheMu.Unlock()

	go h.refreshCloudStatusSnapshot()
}

func (h *CloudWorkerHandler) refreshCloudStatusSnapshot() {
	infos, err := h.collectDeploymentStatus()

	h.cacheMu.Lock()
	if err == nil {
		h.statusSnapshot = infos
		h.statusUpdatedAt = time.Now()
		h.statusLoaded = true
	}
	pending := h.statusRefreshPending
	h.statusRefreshPending = false
	h.statusRefreshing = false
	h.cacheMu.Unlock()

	if err != nil {
		log.Printf("[cloud-worker] status snapshot refresh failed: %v", err)
	}
	if pending {
		h.requestCloudStatusRefresh(true)
	}
}

func (h *CloudWorkerHandler) cloudImageSnapshot() ([]cloudImageSummary, bool, bool, time.Time) {
	h.requestCloudImageRefresh(false)

	h.cacheMu.Lock()
	defer h.cacheMu.Unlock()
	images := append([]cloudImageSummary(nil), h.imageSnapshot...)
	trusted := h.imagesLoaded && time.Since(h.imageUpdatedAt) <= cloudWorkerImageMaxTrustAge
	return images, trusted, h.imagesRefreshing, h.imageUpdatedAt
}

func (h *CloudWorkerHandler) requestCloudImageRefresh(force bool) {
	if h.imagesScript == "" {
		return
	}

	now := time.Now()
	h.cacheMu.Lock()
	due := !h.imagesLoaded || now.Sub(h.imageUpdatedAt) >= cloudWorkerImageSnapshotTTL
	retryAllowed := h.imageLastAttempt.IsZero() || now.Sub(h.imageLastAttempt) >= cloudWorkerImageRetryDelay
	if (!due && !force) || (!retryAllowed && !force) {
		h.cacheMu.Unlock()
		return
	}
	if h.imagesRefreshing {
		if force {
			h.imageRefreshPending = true
		}
		h.cacheMu.Unlock()
		return
	}
	h.imagesRefreshing = true
	h.imageLastAttempt = now
	h.cacheMu.Unlock()

	go h.refreshCloudImageSnapshot()
}

func (h *CloudWorkerHandler) refreshCloudImageSnapshot() {
	out, err := h.runScriptTimeout(cloudWorkerImageProbeTimeout, h.imagesScript)

	h.cacheMu.Lock()
	if err == nil {
		h.imageSnapshot = parseImageLines(out)
		h.imageUpdatedAt = time.Now()
		h.imagesLoaded = true
	}
	pending := h.imageRefreshPending
	h.imageRefreshPending = false
	h.imagesRefreshing = false
	h.cacheMu.Unlock()

	if err != nil {
		log.Printf("[cloud-worker] image snapshot refresh failed: %v", err)
	}
	if pending {
		h.requestCloudImageRefresh(true)
	}
}

func (h *CloudWorkerHandler) cloudReleaseSnapshot() ([]cloudReleaseSummary, bool, bool, time.Time) {
	h.requestCloudReleaseRefresh(false)

	h.cacheMu.Lock()
	defer h.cacheMu.Unlock()
	releases := append([]cloudReleaseSummary(nil), h.releaseSnapshot...)
	trusted := h.releasesLoaded && time.Since(h.releaseUpdatedAt) <= cloudWorkerReleaseMaxTrustAge
	return releases, trusted, h.releasesRefreshing, h.releaseUpdatedAt
}

func (h *CloudWorkerHandler) requestCloudReleaseRefresh(force bool) {
	if h.releasesScript == "" {
		return
	}

	now := time.Now()
	h.cacheMu.Lock()
	due := !h.releasesLoaded || now.Sub(h.releaseUpdatedAt) >= cloudWorkerReleaseSnapshotTTL
	retryAllowed := h.releaseLastAttempt.IsZero() || now.Sub(h.releaseLastAttempt) >= cloudWorkerReleaseRetryDelay
	if (!due && !force) || (!retryAllowed && !force) {
		h.cacheMu.Unlock()
		return
	}
	if h.releasesRefreshing {
		if force {
			h.releaseRefreshPending = true
		}
		h.cacheMu.Unlock()
		return
	}
	h.releasesRefreshing = true
	h.releaseLastAttempt = now
	h.cacheMu.Unlock()

	go h.refreshCloudReleaseSnapshot()
}

func (h *CloudWorkerHandler) refreshCloudReleaseSnapshot() {
	out, err := h.runScriptTimeout(cloudWorkerReleaseProbeTimeout, h.releasesScript)

	h.cacheMu.Lock()
	if err == nil {
		h.releaseSnapshot = parseReleaseLines(out)
		h.releaseUpdatedAt = time.Now()
		h.releasesLoaded = true
	}
	pending := h.releaseRefreshPending
	h.releaseRefreshPending = false
	h.releasesRefreshing = false
	h.cacheMu.Unlock()

	if err != nil {
		log.Printf("[cloud-worker] release snapshot refresh failed: %v", err)
	}
	if pending {
		h.requestCloudReleaseRefresh(true)
	}
}

// HandleMeta handles GET /api/cloud-workers/meta — quota, application releases
// and base images. Application update/rollback targets must not be inferred
// from the independently managed image catalog.
func (h *CloudWorkerHandler) HandleMeta(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	uid := UIDFromContext(r.Context())
	if uid == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	workers, err := h.cloudWorkersOfOwner(uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list cloud workers"})
		return
	}
	total, used, remaining := h.quotaSummary(uid, len(workers))

	meta := map[string]interface{}{
		"quota": map[string]interface{}{
			"enabled":   total > 0,
			"total":     total,
			"used":      used,
			"remaining": remaining,
		},
		"actions": map[string]bool{
			"create":   h.provisionScript != "",
			"renew":    h.renewScript != "",
			"update":   h.updateScript != "",
			"rollback": h.rollbackScript != "",
			"reset":    h.resetScript != "",
		},
	}
	// Image listing follows the same stale-while-revalidate contract as worker
	// status. The HTTP request never waits for the provider CLI.
	if h.imagesScript != "" {
		images, imagesLoaded, imagesRefreshing, imagesUpdatedAt := h.cloudImageSnapshot()
		meta["images_refreshing"] = imagesRefreshing
		if imagesLoaded {
			meta["images"] = images
			meta["images_cached_at"] = imagesUpdatedAt.UTC().Format(time.RFC3339Nano)
		}
	}
	if h.imagesScript != "" {
		byWorker := map[string][]cloudImageSummary{}
		for _, worker := range workers {
			byWorker[worker.TenantName] = []cloudImageSummary{}
			deployment, err := h.deploymentForTenant(worker.TenantName)
			if err != nil {
				continue
			}
			images, loaded, refreshing := h.regionalCloudImageSnapshot(deployment)
			if loaded && images != nil {
				byWorker[worker.TenantName] = images
			}
			if refreshing {
				meta["images_refreshing"] = true
			}
		}
		meta["images_by_worker"] = byWorker
	}
	if h.releasesScript != "" {
		releases, releasesLoaded, releasesRefreshing, releasesUpdatedAt := h.cloudReleaseSnapshot()
		meta["releases_refreshing"] = releasesRefreshing
		if releasesLoaded {
			meta["releases"] = releases
			if len(releases) > 0 {
				meta["latest_release"] = releases[0].Version
			}
			meta["releases_cached_at"] = releasesUpdatedAt.UTC().Format(time.RFC3339Nano)
		}
	}
	writeJSON(w, http.StatusOK, meta)
}

// discardResponseWriter absorbs the response of an internal handler call that
// has no live HTTP connection (post-purchase auto provisioning). It keeps the
// status line and a bounded body so the caller can log a classified result.
type discardResponseWriter struct {
	header http.Header
	status int
	body   strings.Builder
}

func (w *discardResponseWriter) Header() http.Header {
	if w.header == nil {
		w.header = http.Header{}
	}
	return w.header
}

func (w *discardResponseWriter) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}

func (w *discardResponseWriter) Write(p []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	if w.body.Len() < maxWorkerOutputLog {
		w.body.Write(p)
	}
	return len(p), nil
}

// AutoProvisionForOwner provisions the paid instances owed to a buyer who has
// just purchased a plan or redeemed an invite. It is wired to the commercial
// payment fulfillment hook via
// CommercialPaymentHandlerOptions.EnsureCloudWorker and to invite redemption,
// and always runs off the payment path. The heavy lifting is delegated to
// HandleCreate so the automatic and manual flows share validation, credit
// reservation, rollback and the auto-friend handshake.
func (h *CloudWorkerHandler) AutoProvisionForOwner(uid int64) {
	defer func() {
		if r := recover(); r != nil {
			// Runs on the payment path's background goroutine: a panic here must
			// never take the process down with it.
			log.Printf("[cloud-worker] CRITICAL auto provisioning panicked uid=%d: %v", uid, r)
		}
	}()
	if h == nil || uid <= 0 {
		return
	}
	if h.provisionScript == "" {
		log.Printf("[cloud-worker] auto provisioning skipped uid=%d: provision script not configured", uid)
		return
	}
	// One worker per unspent credit: an invite code (or an operator grant) may
	// carry several credits, which is how a single account ends up owning
	// several bots. A renewal does not mint a credit (see
	// cloudWorkerSurvivesRenewal), so a monthly renewal cannot turn into a
	// second machine.
	//
	// The budget is snapshotted once: every successful create consumes exactly
	// one credit (or one static slot), so decrementing locally is what keeps the
	// loop from re-reading a roster that may lag behind the create.
	budget, err := h.autoProvisionBudget(uid)
	if err != nil {
		log.Printf("[cloud-worker] auto provisioning check uid=%d failed: %v", uid, err)
		return
	}
	if budget > autoProvisionMaxPerRun {
		// Bound a single run: a mis-issued batch must never spawn an unbounded
		// fleet unattended. The rest stays spendable for the next call.
		log.Printf("[cloud-worker] auto provisioning uid=%d has %d credits, capping this run at %d", uid, budget, autoProvisionMaxPerRun)
		budget = autoProvisionMaxPerRun
	}
	for created := 0; created < budget; created++ {
		status, body := h.provisionAutoWorker(uid)
		switch {
		case status >= 200 && status < 300:
			continue
		case status == http.StatusForbidden:
			// The credit was spent or expired between the budget check and the
			// create, so there is nothing left to spend this run.
			return
		case status == http.StatusConflict:
			log.Printf("[cloud-worker] auto provisioning busy uid=%d, leaving the remaining credits for the next run", uid)
			return
		default:
			log.Printf("[cloud-worker] CRITICAL auto provisioning failed uid=%d status=%d body=%s", uid, status, truncateWorkerOutput(body))
			return
		}
	}
}

// autoProvisionBudget reports how many workers this hook may create right now.
//
// Credits are the only instruction to create: one unspent credit buys exactly
// one worker, so a redemption carrying three credits provisions three bots.
//
// The static rollout quota (CATSCO_WORKER_CREATE_QUOTA) is an upper bound, not
// an instruction. Treating it as a budget would drain the whole allowance on the
// first purchase — an operator account with `=10` would get nine extra machines
// the moment it redeemed a single-credit invite. It therefore only applies the
// legacy "first worker" behaviour: with no credits and no worker yet, provision
// one.
func (h *CloudWorkerHandler) autoProvisionBudget(uid int64) (int, error) {
	workers, err := h.cloudWorkersOfOwner(uid)
	if err != nil {
		return 0, err
	}
	if _, available := h.creditInfo(uid); available > 0 {
		return available, nil
	}
	if len(workers) == 0 && h.quota[uid] > 0 {
		return 1, nil
	}
	return 0, nil
}

// provisionAutoWorker runs one auto-provisioned create, retrying only while a
// different operation holds the owner's lock.
func (h *CloudWorkerHandler) provisionAutoWorker(uid int64) (int, string) {
	return h.provisionAutoWorkerWithRuntime(uid, "")
}

func (h *CloudWorkerHandler) provisionAutoWorkerWithRuntime(uid int64, runtimePlan string) (int, string) {
	username, err := autoCloudWorkerUsername(uid)
	if err != nil {
		return http.StatusInternalServerError, err.Error()
	}
	payload, err := json.Marshal(BotRegisterRequest{
		Username:    username,
		DisplayName: autoCloudWorkerDisplayName(h.db, uid),
		Role:        "general",
	})
	if err != nil {
		return http.StatusInternalServerError, err.Error()
	}
	for attempt := 1; attempt <= autoProvisionMaxAttempts; attempt++ {
		// The request body is consumed by HandleCreate; rebuild it per attempt.
		req, err := http.NewRequest(http.MethodPost, "/api/cloud-workers", strings.NewReader(string(payload)))
		if err != nil {
			return http.StatusInternalServerError, err.Error()
		}
		req = req.WithContext(context.WithValue(context.Background(), uidKey, uid))
		if runtimePlan != "" {
			ctx := context.WithValue(req.Context(), cloudWorkerProfileContextKey{}, types.CloudWorkerPackedShared)
			ctx = context.WithValue(ctx, cloudWorkerBillingContextKey{}, types.CloudWorkerMonthly)
			ctx = context.WithValue(ctx, cloudWorkerRuntimeContextKey{}, runtimePlan)
			req = req.WithContext(ctx)
		}
		recorder := &discardResponseWriter{}
		h.HandleCreate(recorder, req)
		if recorder.status >= 200 && recorder.status < 300 {
			log.Printf("[cloud-worker] auto provisioning started uid=%d username=%s", uid, username)
			return recorder.status, ""
		}
		if recorder.status == http.StatusConflict && attempt < autoProvisionMaxAttempts {
			// An in-flight cloud operation (a manual create/update/reset or a
			// parallel payment path) holds the owner's operation lock. Retry
			// after a short backoff instead of leaving a paid account without
			// its worker; the conflict returns before any credit is reserved,
			// so a retry cannot double-provision.
			log.Printf("[cloud-worker] auto provisioning busy uid=%d, retrying in %s", uid, autoProvisionRetryDelay(attempt))
			time.Sleep(autoProvisionRetryDelay(attempt))
			continue
		}
		return recorder.status, recorder.body.String()
	}
	return http.StatusConflict, "auto provisioning retries exhausted"
}

// autoProvisionMaxAttempts bounds the 409 retries of one auto-provisioned create.
const autoProvisionMaxAttempts = 3

// autoProvisionMaxPerRun bounds how many workers one EnsureCloudWorker call may
// create. Credits stay spendable, so a larger batch is picked up on the next call.
const autoProvisionMaxPerRun = 5

// autoProvisionRetryDelay is a variable so tests can compress the backoff.
var autoProvisionRetryDelay = func(attempt int) time.Duration {
	if attempt <= 1 {
		return 3 * time.Second
	}
	return 10 * time.Second
}

// autoCloudWorkerUsername derives a unique, script-safe username for the
// auto-provisioned worker. workerUsernameRe keeps it compatible with the
// tenant naming and provider script argv rules.
func autoCloudWorkerUsername(uid int64) (string, error) {
	var suffix [4]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return "", fmt.Errorf("generate worker username: %w", err)
	}
	username := fmt.Sprintf("bot-%d-%s", uid, hex.EncodeToString(suffix[:]))
	if !workerUsernameRe.MatchString(username) {
		return "", fmt.Errorf("generated worker username is invalid")
	}
	return username, nil
}

// autoCloudWorkerDisplayName picks the default display name for the worker
// created right after a purchase: "<owner>的云员工".
func autoCloudWorkerDisplayName(db store.Store, uid int64) string {
	name := "云员工"
	if db != nil {
		if user, err := db.GetUser(uid); err == nil && user != nil {
			if display := strings.TrimSpace(user.DisplayName); display != "" {
				name = display + "的云员工"
			}
		}
	}
	if runes := []rune(name); len(runes) > 40 {
		name = string(runes[:40])
	}
	return name
}

// RenewForOwner extends or resumes all provider instances attached to an
// owner's paid cloud-worker lifecycles. It is called only after a commercial
// payment has committed; the provider script is idempotent for active workers
// and resubscribes provider-expired/freezing instances. Permanently
// unsubscribed instances are not recoverable in the current worker region.
// The returned report carries one outcome per instance so the internal
// auto-renew console can log what happened next to the package extension.
func (h *CloudWorkerHandler) RenewForOwner(uid int64) *types.CloudWorkerRenewReport {
	if h == nil || uid <= 0 || h.renewScript == "" || h.credits == nil {
		return nil
	}
	opLock := h.lockOwnerOperation(uid)
	defer opLock.Unlock()
	lifecycleStore, ok := h.credits.(interface {
		ListCloudWorkerLifecycles(int64) ([]CloudWorkerLifecycle, error)
	})
	if !ok {
		log.Printf("[cloud-worker] renewal store unavailable uid=%d", uid)
		return nil
	}
	lifecycles, err := lifecycleStore.ListCloudWorkerLifecycles(uid)
	if err != nil {
		log.Printf("[cloud-worker] list renewal lifecycles uid=%d failed: %v", uid, err)
		return nil
	}
	report := &types.CloudWorkerRenewReport{}
	for _, lifecycle := range lifecycles {
		if lifecycle.State == "delete_running" || lifecycle.State == "deleted" || strings.TrimSpace(lifecycle.TenantName) == "" {
			continue
		}
		if lifecycle.ExpiryMode == "fixed" || lifecycle.ExpiryMode == "permanent" {
			continue
		}
		report.Outcomes = append(report.Outcomes, h.renewOneCloudWorker(uid, lifecycle))
	}
	h.requestCloudStatusRefresh(true)
	return report
}

// ApplyPlanToOwner pushes a package tier change to every packed worker the owner
// still runs.
//
// Background: an upgrade used to be a database-only fact. Fulfilment extended
// the entitlement, the quota grants and the paid window, then called the renew
// script — which only resumes a suspended container and rewrites its expiry.
// The container kept the memory, CPU and disk of the tier it was created with,
// so a customer who paid for a bigger package never received the resources.
// runtimePlan was read once at provision time and never again.
//
// The adapter (CATSCO_WORKER_CHANGE_PLAN_SCRIPT) is idempotent: a tenant already
// on the tier answers "noop" without being touched, which is why this is safe to
// run after every fulfilment, including first purchases.
//
// Failures are logged and never propagated: the payment is already settled, and
// a failed tier push must not look like a failed order.
func (h *CloudWorkerHandler) ApplyPlanToOwner(uid int64, tier string) {
	tier = strings.TrimSpace(tier)
	if h == nil || uid <= 0 || h.changePlanScript == "" || tier == "" {
		return
	}
	lifecycleStore, ok := h.credits.(interface {
		ListCloudWorkerLifecycles(int64) ([]CloudWorkerLifecycle, error)
	})
	if !ok {
		log.Printf("[cloud-worker] plan sync: lifecycle store unavailable uid=%d tier=%s", uid, tier)
		return
	}
	lifecycles, err := lifecycleStore.ListCloudWorkerLifecycles(uid)
	if err != nil {
		log.Printf("[cloud-worker] plan sync list uid=%d tier=%s failed: %v", uid, tier, err)
		return
	}
	for _, lifecycle := range lifecycles {
		if lifecycle.State == "delete_running" || lifecycle.State == "deleted" ||
			strings.TrimSpace(lifecycle.TenantName) == "" {
			continue
		}
		// A bought upgrade owns a bigger tier for its window: a package renewal
		// (or a downgrade of the plan row) must not pull the container back down
		// while the buyer still holds that window.
		effectiveTier := h.effectiveMachinePlan(lifecycle.TenantName, tier)
		out, runErr := h.runScript(h.changePlanScript, "--name", lifecycle.TenantName, "--plan", effectiveTier)
		if runErr != nil {
			log.Printf("[cloud-worker] plan sync tenant=%s uid=%d tier=%s failed: %v",
				lifecycle.TenantName, uid, effectiveTier, runErr)
			continue
		}
		log.Printf("[cloud-worker] plan sync tenant=%s uid=%d tier=%s result=%s",
			lifecycle.TenantName, uid, effectiveTier, strings.TrimSpace(string(out)))
	}
}

// cloudWorkerRenewArgs builds the provider renewal invocation for one lifecycle.
//
// One renewal event buys exactly one more paid month, so the increment is pinned
// rather than inherited from a deployment snapshot that may record a multi-month
// creation purchase.
//
// The expiry is forwarded because a packed container has no cloud subscription:
// the deployment adapter cannot derive a new expiry from a subscription cycle and
// used to fall back to a hard-coded +30 days, silently handing a 7-day package
// three extra weeks. The account's paid window is the authoritative value.
//
// It is only forwarded when it actually extends the row — a stale entitlement
// must never pull an already-paid window backwards. When the store cannot report
// a package expiry (manual perpetual grants) the adapter keeps its own fallback.
func (h *CloudWorkerHandler) cloudWorkerRenewArgs(uid int64, lifecycle CloudWorkerLifecycle) []string {
	args := []string{"--name", lifecycle.TenantName, "--cycle-count", "1"}
	if paidUntil := h.cloudWorkerPaidUntil(uid, nil); !paidUntil.IsZero() && lifecycle.PackageExpiresAt.Before(paidUntil) {
		args = append(args, "--expires-at", paidUntil.UTC().Format(time.RFC3339))
	}
	return args
}

// renewOneCloudWorker runs the provider renewal for a single lifecycle and
// reports the outcome; it never creates a replacement instance.
func (h *CloudWorkerHandler) renewOneCloudWorker(uid int64, lifecycle CloudWorkerLifecycle) types.CloudWorkerRenewOutcome {
	item := types.CloudWorkerRenewOutcome{TenantName: lifecycle.TenantName}
	if _, ok := h.credits.(sharedCloudWorkerTermStore); ok && h.tenantRunsOnPackedShared(lifecycle.TenantName) {
		if !lifecycle.SyncPending {
			return h.unchangedSharedRenewal(uid, lifecycle)
		}
		return h.syncSharedCloudWorkerTerm(lifecycle.ID)
	}
	if db, ok := h.credits.(ecsStore); ok && lifecycle.BillingMode == types.CloudWorkerMonthly {
		return h.processECS(db, lifecycle, "package", time.Now())
	}
	if handled, trialErr := h.renewTrial(lifecycle); handled {
		item.Status = types.CloudWorkerRenewApplied
		item.Message = "试用已转为付费"
		if trialErr != nil {
			item.Status = types.CloudWorkerRenewFailed
			item.Message = trialErr.Error()
		}
		return item
	}
	// One renewal event buys exactly one more paid month. A tenant's
	// deployment snapshot can record a multi-month creation purchase, so
	// pin the monthly step explicitly instead of inheriting that count.
	out, err := h.runScript(h.renewScript, h.cloudWorkerRenewArgs(uid, lifecycle)...)
	if err != nil {
		item.Status = types.CloudWorkerRenewFailed
		item.Message = err.Error()
		if errors.Is(err, context.DeadlineExceeded) {
			// The provider operation may already have been applied before the
			// script timeout; keep the lifecycle date instead of recording a
			// failure that prompts a second charge.
			item.Message = "续订脚本超时，可能已生效，请核对 provider 到期时间：" + err.Error()
			log.Printf("[cloud-worker] renewal/resubscribe tenant=%s uid=%d hit the script timeout; the renewal may already be applied, lifecycle date left unchanged: %v", lifecycle.TenantName, uid, err)
		} else {
			log.Printf("[cloud-worker] renewal/resubscribe tenant=%s uid=%d failed: %v", lifecycle.TenantName, uid, err)
		}
		return item
	}
	result, parseErr := parseCloudWorkerRenewalResult(out)
	if result.AutoRenewDisabled != nil && !*result.AutoRenewDisabled {
		log.Printf("[cloud-worker] CRITICAL renewal/resubscribe tenant=%s uid=%d completed but provider automatic renewal is not confirmed disabled", lifecycle.TenantName, uid)
	}
	item.Status = types.CloudWorkerRenewApplied
	if parseErr != nil {
		// The provider operation already succeeded. Do not turn a missing
		// informational field into a second charge or a false failure, but
		// leave an auditable warning so operators can reconcile the date.
		item.Message = "已续订，但未返回新的到期时间：" + parseErr.Error()
		log.Printf("[cloud-worker] renewal/resubscribe tenant=%s uid=%d succeeded but returned no valid expires_at: %v; lifecycle date unchanged", lifecycle.TenantName, uid, parseErr)
		return item
	}
	expiresAt := result.ExpiresAt
	graceDays := cloudWorkerExpiryGraceDays
	if lifecycle.RetentionDays > 0 {
		// Keep the window the purchased package scheduled; a renewal must not
		// silently stretch a 7-day package's retention to the legacy 15 days.
		graceDays = lifecycle.RetentionDays
	}
	var extendErr error
	if extender, ok := h.credits.(CloudWorkerLifecycleExtender); ok {
		extendErr = extender.ExtendCloudWorkerLifecycle(lifecycle.ID, expiresAt, graceDays)
	} else {
		extendErr = h.credits.ExtendCloudWorkerLifecycles(uid, expiresAt, graceDays)
	}
	if extendErr != nil {
		item.Message = "已续订；平台记录同步失败：" + extendErr.Error()
		log.Printf("[cloud-worker] renewal/resubscribe tenant=%s uid=%d provider expiry=%s but lifecycle sync failed: %v", lifecycle.TenantName, uid, expiresAt.UTC().Format(time.RFC3339), extendErr)
	}
	expiry := expiresAt
	item.ExpiresAt = &expiry
	log.Printf("[cloud-worker] renewal/resubscribe tenant=%s uid=%d completed", lifecycle.TenantName, uid)
	return item
}

// PlatformLifecycleCount returns how many non-deleted platform-managed
// (bound) cloud workers belong to the owner. The internal auto-renew console
// uses it to warn that a package renewal also renews these instances.
func (h *CloudWorkerHandler) PlatformLifecycleCount(uid int64) int {
	if h == nil || uid <= 0 || h.credits == nil {
		return 0
	}
	lifecycleStore, ok := h.credits.(interface {
		ListCloudWorkerLifecycles(int64) ([]CloudWorkerLifecycle, error)
	})
	if !ok {
		return 0
	}
	lifecycles, err := lifecycleStore.ListCloudWorkerLifecycles(uid)
	if err != nil {
		return 0
	}
	// Match the renewal loop's eligibility so the console warning counts
	// exactly the instances that a renewal would resubscribe.
	count := 0
	for _, lifecycle := range lifecycles {
		if lifecycle.State == "delete_running" || lifecycle.State == "deleted" || strings.TrimSpace(lifecycle.TenantName) == "" {
			continue
		}
		if lifecycle.ExpiryMode == "fixed" || lifecycle.ExpiryMode == "permanent" {
			continue
		}
		count++
	}
	return count
}

// cloudWorkerPaidUntil resolves the paid window a new worker should match:
// the reserved credit's own expiry when it has one, otherwise the owner's
// current package expiry (static-quota creations and perpetual manual grants
// carry no bounded credit). Zero means no paid window is known.
func (h *CloudWorkerHandler) cloudWorkerPaidUntil(ownerUID int64, creditExpiresAt *time.Time) time.Time {
	if creditExpiresAt != nil && !creditExpiresAt.IsZero() {
		return creditExpiresAt.UTC()
	}
	if value, err := cloudWorkerProvisionExpiry(h.db, ownerUID, ""); err == nil && value != nil {
		return value.UTC()
	}
	return time.Time{}
}

// cloudWorkerProvisionExpiryArgs turns the paid window into the deployment
// script argument that records it on the cluster. Shared-fleet tenants
// otherwise look "never expiring" cluster-side until their first renewal, so
// nothing reaps them when the platform scheduler stops (the cluster's
// packed-retention.sh is that fallback). Dedicated ECS workers are reaped by
// the provider subscription and carry no package expiry.
func cloudWorkerProvisionExpiryArgs(profile string, paidUntil time.Time) []string {
	if profile != types.CloudWorkerPackedShared || paidUntil.IsZero() {
		return nil
	}
	return []string{"--expires-at", paidUntil.UTC().Format(time.RFC3339)}
}

// cloudWorkerExpireArgs builds the deployment hook invocation for one expired
// lifecycle.
//
// A retained credit environment (RetainData, approved credit rules 2026-11-09
// P1-2) keeps its environment, files and history: the paid window may still
// pause the machine, but the hook must not be handed a data-deletion deadline.
// `--retain` says exactly that ("suspend, keep everything, no due date");
// without it the hook applies its own default grace and the cluster's fallback
// reaper (packed-retention.sh / packed-reap.sh) purges a volume, a state
// directory and backups the product promised to keep.
//
// The flag is the stored purchase fact, not the term mode: a legacy shared plan
// also follows its package and must keep the retention window it was sold with.
// A row with no delete_after at all is treated as retained too — it has no due
// date to hand over, and inventing one here is exactly what would delete the
// data.
func cloudWorkerExpireArgs(item CloudWorkerLifecycle) []string {
	args := []string{"--name", item.TenantName}
	if item.RetainData || item.DeleteAfter.IsZero() {
		return append(args, "--retain")
	}
	if item.RetentionDays > 0 {
		args = append(args, "--grace-days", strconv.Itoa(item.RetentionDays))
	}
	return args
}

// cloudWorkerProvisionCycles converts a paid window into whole prepaid months
// (Tianyi prepaid instances are billed in monthly cycles). One hour of slack
// keeps a window a few seconds short of a whole month from buying an extra
// cycle; the result is capped at the provider script's 1-60 month contract.
func cloudWorkerProvisionCycles(now, paidUntil time.Time) int {
	if paidUntil.IsZero() || !paidUntil.After(now) {
		return 1
	}
	months := int(math.Ceil((paidUntil.Sub(now) - time.Hour).Hours() / (24 * 30)))
	if months < 1 {
		months = 1
	}
	if months > 60 {
		months = 60
	}
	return months
}

// registerFallbackCloudWorkerLifecycle persists a cleanup handle for creations
// that hold no bounded credit. The worker follows the owner's active package
// expiry; when the owner has no package at all, a bounded 30-day default keeps
// the instance visible to the retention sweep instead of orphaning it, and the
// event is logged for operators. Best-effort: the creation already succeeded.
func (h *CloudWorkerHandler) registerFallbackCloudWorkerLifecycle(ownerUID, workerUID int64, tenantName, billingMode string) {
	registrar, ok := h.credits.(CloudWorkerLifecycleRegistrar)
	if !ok {
		log.Printf("[cloud-worker] lifecycle registrar unavailable; worker=%d owner=%d registered without lifecycle", workerUID, ownerUID)
		return
	}
	expiresAt := time.Time{}
	if value, err := cloudWorkerProvisionExpiry(h.db, ownerUID, ""); err == nil && value != nil {
		expiresAt = value.UTC()
	} else {
		expiresAt = time.Now().UTC().AddDate(0, 0, 30)
		log.Printf("[cloud-worker] owner uid=%d has no active package; registering worker=%d tenant=%s with a 30-day default lifetime", ownerUID, workerUID, tenantName)
	}
	graceDays := cloudWorkerExpiryGraceDays
	if billingMode == types.CloudWorkerOnDemand {
		graceDays = 3
	}
	if err := registrar.RegisterCloudWorkerLifecycle(workerUID, ownerUID, tenantName, expiresAt, billingMode, graceDays); err != nil {
		log.Printf("[cloud-worker] fallback lifecycle registration worker=%d tenant=%s failed: %v", workerUID, tenantName, err)
	}
}

type cloudWorkerRenewalResult struct {
	ExpiresAt         time.Time
	AutoRenewDisabled *bool
}

// parseCloudWorkerRenewalResult extracts the provider's final monthly expiry
// and auto-renew reconciliation result from renew-worker.sh. Scripts normally
// emit one JSON line, but scanning from the end tolerates diagnostics before it.
func parseCloudWorkerRenewalResult(output string) (cloudWorkerRenewalResult, error) {
	var lastErr error
	lines := strings.Split(output, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		var result struct {
			ExpiresAt         string `json:"expires_at"`
			AutoRenewDisabled *bool  `json:"auto_renew_disabled"`
		}
		if err := json.Unmarshal([]byte(line), &result); err != nil {
			lastErr = err
			continue
		}
		// Keep the provider's auto-renew reconciliation signal even when the
		// expiry itself is missing or malformed: callers must still be able to
		// report an unconfirmed automatic-renewal disable.
		parsed := cloudWorkerRenewalResult{AutoRenewDisabled: result.AutoRenewDisabled}
		if strings.TrimSpace(result.ExpiresAt) == "" {
			return parsed, fmt.Errorf("provider response omitted expires_at")
		}
		expiresAt, err := time.Parse(time.RFC3339, strings.TrimSpace(result.ExpiresAt))
		if err != nil {
			return parsed, fmt.Errorf("provider expires_at is not RFC3339: %w", err)
		}
		if !expiresAt.After(time.Now().UTC()) {
			return parsed, fmt.Errorf("provider expires_at %s is not in the future", expiresAt.UTC().Format(time.RFC3339))
		}
		parsed.ExpiresAt = expiresAt.UTC()
		return parsed, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("provider response was empty")
	}
	return cloudWorkerRenewalResult{}, fmt.Errorf("provider response did not contain renewal JSON: %w", lastErr)
}

func parseCloudWorkerRenewalExpiry(output string) (time.Time, error) {
	result, err := parseCloudWorkerRenewalResult(output)
	return result.ExpiresAt, err
}

// HandleCreate handles POST /api/cloud-workers — create a cloud worker within
// the caller's quota, provision the cloud instance, then persist the bot.
func (h *CloudWorkerHandler) HandleCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	uid := UIDFromContext(r.Context())
	if uid == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	// All paid-instance operations of one account are serialized so the quota
	// check and the bot creation stay atomic and no single user can pile up
	// concurrent script processes. The gate is per owner: a global one meant one
	// buyer's 25-second provision rejected everybody else at peak.
	opLock, ok := h.tryBeginOperation(w, uid)
	if !ok {
		return
	}
	defer opLock.Unlock()
	if gate, ok := h.credits.(commercialWorkerOwnerGate); ok {
		release, acquired, err := gate.AcquireCommercialWorkerOwnerGate(uid)
		if err != nil || !acquired {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "owner operation is busy", "code": "cloud_worker_operation_busy"})
			return
		}
		defer release()
	}
	operation, _ := r.Context().Value(commercialWorkerActionContextKey{}).(*types.CommercialAction)
	if operation != nil && h.prepareCommercialActionWorker(w, uid, operation) {
		return
	}

	// Parse and validate the request before reserving a paid credit. Invalid
	// requests must never make a user's entitlement appear consumed/reserved.
	if r.Body == nil {
		r.Body = http.NoBody
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8*1024)
	var req BotRegisterRequest
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	var extra interface{}
	if err := decoder.Decode(&extra); err != io.EOF {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	// Constrain the username so the derived tenant name stays safe in URL
	// paths and script argv (no '/', '..', whitespace, or shell metachars).
	if !workerUsernameRe.MatchString(req.Username) {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "invalid username: only [a-z0-9_-] allowed, 2-64 chars",
			"code":  "cloud_worker_invalid_username",
		})
		return
	}

	requestedProfile, _ := r.Context().Value(cloudWorkerProfileContextKey{}).(string)
	requestedBilling, _ := r.Context().Value(cloudWorkerBillingContextKey{}).(string)
	requestedRuntime, _ := r.Context().Value(cloudWorkerRuntimeContextKey{}).(string)
	runtimeCredits, supportsRuntime := h.credits.(cloudWorkerRuntimeCredits)
	if requestedRuntime != "" {
		if _, err := cloudWorkerRuntimeForProfile(requestedProfile, requestedRuntime); err != nil || (!supportsRuntime && operation == nil) {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "runtime configuration unavailable", "code": "cloud_worker_create_failed"})
			return
		}
	}
	staticTotal := h.quota[uid]
	_, creditAvailable := h.creditInfo(uid)
	if operation == nil && staticTotal <= 0 && creditAvailable <= 0 {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"error": "cloud worker creation is not enabled for this account",
			"code":  "cloud_worker_not_enabled",
		})
		return
	}

	workers, err := h.cloudWorkersOfOwner(uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list cloud workers", "code": "cloud_worker_create_failed"})
		return
	}
	staticRemaining := staticTotal - len(workers)
	if staticRemaining < 0 {
		staticRemaining = 0
	}
	reservation := fmt.Sprintf("create-%d-%d", uid, time.Now().UnixNano())
	reservedCredit := false
	var creditExpiresAt *time.Time
	expiryMode := ""
	// retainData is the credit environment fact (approved credit rules
	// 2026-11-09, P1-2), snapshotted on the credit that funds this creation. It
	// travels to the cluster so its own fallback reaper never invents a deletion
	// deadline for an environment the product promised to keep. A legacy plan
	// also uses follow_plan, so the term mode cannot stand in for it.
	retainData := false
	// retentionDays comes from the purchased plan's credit (7-day package → 3
	// days, longer → 7 days); 0 keeps the fleet-wide default.
	retentionDays := 0
	// runtimePlan is the shared-fleet slot size bought by the package. Empty
	// keeps the fleet default, which is what operator-issued and pre-existing
	// credits carry.
	runtimePlan := ""
	profile := types.CloudWorkerPrivateNAT
	billing := types.CloudWorkerMonthly
	if operation != nil {
		store, ok := h.credits.(commercialWorkerActionStore)
		if !ok {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "operation credits unavailable"})
			return
		}
		source := types.CommercialActionSource(uid, operation.Operation.OperationID)
		reservation = source
		selected, reserved, err := store.ReserveCommercialOperationCredit(uid, source, reservation, operation.Preview)
		if err != nil || !reserved {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "operation credit unavailable", "code": "cloud_worker_operation_credit_unavailable"})
			return
		}
		reservedCredit = true
		profile, billing, runtimePlan = selected.Profile, selected.BillingMode, selected.RuntimePlan
		creditExpiresAt, retentionDays = selected.ExpiresAt, selected.RetentionDays
		expiryMode = selected.ExpiryMode
		retainData = selected.RetainData
	} else if configured, ok := h.credits.(cloudWorkerBillingCredits); ok || requestedRuntime != "" {
		var selected types.CloudWorkerCreditSelection
		var reserved bool
		var reserveErr error
		if requestedRuntime != "" {
			selected, reserved, reserveErr = runtimeCredits.ReserveCloudWorkerRuntimeCredit(uid, reservation, requestedProfile, requestedBilling, requestedRuntime)
		} else {
			selected, reserved, reserveErr = configured.ReserveCloudWorkerConfiguredCredit(uid, reservation, requestedProfile, requestedBilling)
		}
		if reserveErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to reserve cloud worker credit", "code": "cloud_worker_create_failed"})
			return
		}
		if reserved && requestedRuntime != "" && (selected.Profile != requestedProfile || selected.BillingMode != requestedBilling ||
			(selected.RuntimePlan != requestedRuntime && !(requestedRuntime == types.CloudWorkerRuntimeStandard && selected.RuntimePlan == ""))) {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "reserved credit does not match requested runtime", "code": "cloud_worker_create_failed"})
			return
		}
		reservedCredit = reserved
		if reserved {
			profile, billing = selected.Profile, selected.BillingMode
			creditExpiresAt = selected.ExpiresAt
			retentionDays = selected.RetentionDays
			runtimePlan = selected.RuntimePlan
			expiryMode = selected.ExpiryMode
			retainData = selected.RetainData
		}
	} else if profiled, ok := h.credits.(cloudWorkerProfileCredits); ok {
		selected, reserved, reserveErr := profiled.ReserveCloudWorkerProfileCredit(uid, reservation, requestedProfile)
		if reserveErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to reserve cloud worker credit", "code": "cloud_worker_create_failed"})
			return
		}
		reservedCredit = reserved
		if reserved {
			profile = selected
		}
	} else if staticRemaining == 0 && h.credits != nil {
		var reserveErr error
		reservedCredit, reserveErr = h.credits.ReserveCloudWorkerCredit(uid, reservation)
		if reserveErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to reserve cloud worker credit", "code": "cloud_worker_create_failed"})
			return
		}
	}
	if !reservedCredit && (operation != nil || requestedRuntime != "" || staticRemaining == 0 || requestedProfile == types.CloudWorkerPublicIP || requestedBilling == types.CloudWorkerOnDemand) {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"error": "cloud worker creation quota exhausted",
			"code":  "cloud_worker_quota_exhausted",
		})
		return
	}
	deployment, deploymentErr := h.deploymentForProfile(profile)
	if deploymentErr == nil && deployment.Profile != types.CloudWorkerPackedShared {
		// Machine-level billing belongs to the dedicated ECS fleet: that script
		// buys a subscription and pre-pays whole monthly cycles. A packed worker
		// runs in an already-owned container, so emitting these variables would
		// only invite someone to read them as a real billing decision.
		deployment.Env["CTYUN_WORKER_BILLING_MODE"] = billing
		if billing == types.CloudWorkerMonthly {
			// Tianyi prepaid instances are sold in whole monthly cycles. Prepay
			// one cycle for every month the paid window covers so a 90-day grant
			// opens a 3-month subscription instead of a single month that
			// silently freezes on day 30. Later renewal events top the
			// subscription up one month at a time.
			paidUntil := h.cloudWorkerPaidUntil(uid, creditExpiresAt)
			deployment.Env["CTYUN_WORKER_CYCLE_COUNT"] = strconv.Itoa(cloudWorkerProvisionCycles(time.Now().UTC(), paidUntil))
		}
	}
	if deploymentErr != nil {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "assigned deployment is not available; contact support", "code": "cloud_worker_profile_unavailable"})
		return
	}

	result, status, err := h.bots.createBotAccount(uid, req)
	if err != nil {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		writeJSON(w, status, map[string]string{"error": err.Error(), "code": "cloud_worker_create_failed"})
		return
	}

	tenantName := cloudWorkerTenantName(result.Username)

	// 共享集群的租户名有硬上限（见 packedTenantNameMaxLen）。这里挡在"创建云资源"之前：
	// 再往下就是写 tenant_name、跑 provision 脚本，等容器建不出来再回滚，
	// 留给人看的只是一条 incus 报错。
	if nameErr := validatePackedTenantName(deployment.Profile, tenantName); nameErr != nil {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		log.Printf("[cloud-worker] tenant name rejected for uid %d: %v", uid, nameErr)
		if rollbackErr := h.db.DeleteBot(result.UID); rollbackErr != nil {
			log.Printf("[cloud-worker] rollback delete for uid %d failed: %v", result.UID, rollbackErr)
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": nameErr.Error(),
			"code":  "cloud_worker_tenant_name_too_long",
		})
		return
	}

	// 在创建任何云资源之前持久化 tenant 标识。这样无论 provision 后续怎么失败，
	// Keep the tenant handle on the bot record so the managed worker remains
	// visible and operator cleanup can reconcile the database with the provider.
	// 若这里写入失败，云资源尚未创建，直接回滚删 bot 是安全的（不会产生孤儿实例）。
	if err := h.db.SetTenantName(result.UID, tenantName); err != nil {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		log.Printf("[cloud-worker] failed to persist tenant_name for uid %d before provision: %v", result.UID, err)
		if rollbackErr := h.db.DeleteBot(result.UID); rollbackErr != nil {
			log.Printf("[cloud-worker] rollback delete for uid %d failed: %v", result.UID, rollbackErr)
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to finalize cloud worker", "code": "cloud_worker_create_failed"})
		return
	}

	if deploymentStore, ok := h.db.(cloudWorkerDeploymentStore); ok {
		deploymentErr = deploymentStore.SetCloudWorkerDeployment(result.UID, deployment)
	} else if profile == types.CloudWorkerPublicIP {
		deploymentErr = fmt.Errorf("deployment store unavailable")
	}
	if deploymentErr != nil {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		_ = h.db.DeleteBot(result.UID)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to persist cloud worker deployment", "code": "cloud_worker_create_failed"})
		return
	}

	// Platform-managed runtime identity: mint the official body now so the
	// WebSocket handler can enforce it from the worker's very first connect.
	officialBodyID := newCloudWorkerOfficialBodyID()
	if bodyErr := h.db.SetCloudWorkerOfficialBodyID(result.UID, officialBodyID); bodyErr != nil {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		_ = h.db.DeleteBot(result.UID)
		log.Printf("[cloud-worker] failed to persist official body for %s: %v", tenantName, bodyErr)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to prepare cloud worker identity", "code": "cloud_worker_create_failed"})
		return
	}

	// Provision the cloud instance (Tianyi worker image). Without a configured
	// script this control plane cannot provision, so roll back the bot account
	// (no cloud resource was created yet, so deleting the record is safe).
	if h.provisionScript == "" {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		log.Printf("[cloud-worker] provision script not configured; rolling back bot %d", result.UID)
		if rollbackErr := h.db.DeleteBot(result.UID); rollbackErr != nil {
			log.Printf("[cloud-worker] rollback delete for uid %d failed: %v", result.UID, rollbackErr)
		}
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "cloud worker provisioning is not configured",
			"code":  "cloud_worker_provisioning_unconfigured",
		})
		return
	}
	// Worker 是长期运行的无头进程，不能继承创建请求的短期会话 JWT。
	// 根据已经通过鉴权的 owner UID 重新签发 persistent owner token；这样
	// Web 登录的 7 天会话过期不会让已创建的 worker 失去 BotDefinition 能力。
	// B4-1 供给契约：provision-worker.sh 需要 --credential-file，并写入
	// localConfig 的 bot/user 身份。
	creator, creatorErr := h.db.GetUser(uid)
	if creatorErr != nil || creator == nil {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		_ = h.db.DeleteBot(result.UID)
		log.Printf("[cloud-worker] failed to load owner identity for %s: %v", tenantName, creatorErr)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to prepare cloud worker identity", "code": "cloud_worker_create_failed"})
		return
	}
	workerToken, tokenErr := GeneratePersistentUserToken(uid, creator.Username, creator.Email)
	if tokenErr != nil {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		_ = h.db.DeleteBot(result.UID)
		log.Printf("[cloud-worker] failed to sign owner token for %s: %v", tenantName, tokenErr)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to prepare cloud worker identity", "code": "cloud_worker_create_failed"})
		return
	}
	credentialFile, cleanupCredentialFile, credentialErr := writeWorkerCredentialFile(workerToken, result.APIKey)
	if credentialErr != nil {
		if reservedCredit {
			_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
		}
		_ = h.db.DeleteBot(result.UID)
		log.Printf("[cloud-worker] failed to create credential file for %s: %v", tenantName, credentialErr)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to prepare cloud worker credentials", "code": "cloud_worker_create_failed"})
		return
	}
	defer cleanupCredentialFile()
	provisionArgs := []string{
		"--name", tenantName,
		"--body-id", officialBodyID,
		"--credential-file", credentialFile,
		"--bot-uid", strconv.FormatInt(result.UID, 10),
		"--user-uid", strconv.FormatInt(uid, 10),
		"--user-name", creator.Username,
		"--user-display", creator.DisplayName,
	}
	// Only the shared container fleet has runtime tiers. A dedicated ECS
	// instance's size comes from the provider flavor, so passing a packed tier
	// there would be meaningless at best.
	if deployment.Profile == types.CloudWorkerPackedShared && runtimePlan != "" {
		provisionArgs = append(provisionArgs, "--plan", runtimePlan)
	}
	if deployment.Profile == types.CloudWorkerPackedShared {
		paidUntil := h.cloudWorkerPaidUntil(uid, creditExpiresAt)
		if expiryMode == "fixed" || expiryMode == "permanent" || expiryMode == "follow_plan" {
			paidUntil = time.Time{}
			if creditExpiresAt != nil {
				paidUntil = creditExpiresAt.UTC()
			}
		}
		if paidUntil.IsZero() && (expiryMode == "permanent" || expiryMode == "follow_plan") {
			provisionArgs = append(provisionArgs, "--expires-at", "none")
		} else {
			provisionArgs = append(provisionArgs, cloudWorkerProvisionExpiryArgs(deployment.Profile, paidUntil)...)
		}
		if retainData {
			// A credit environment keeps its environment, files and history
			// after the paid window ends: it is paused, never purged. The
			// cluster needs to know that at provision time, not only when the
			// sweeper pauses it — its own fallback reaper reads the tenant's
			// retain marker and would otherwise invent a deletion deadline the
			// product never promised. A legacy shared plan also follows its
			// package, which is why this hangs off the credit's own flag and
			// not off the term mode.
			provisionArgs = append(provisionArgs, "--retain")
		} else {
			graceDays := retentionDays
			if graceDays <= 0 {
				graceDays = 7
			}
			provisionArgs = append(provisionArgs, "--grace-days", strconv.Itoa(graceDays))
		}
	}
	provOut, err := h.runScript(h.provisionScript, provisionArgs...)
	if err != nil {
		// 脚本的具体失败原因（如云资源配额不足）只写入服务器日志，不回显给前端。
		log.Printf("[cloud-worker] provision %s failed: %v; output=%s", tenantName, err, truncateWorkerOutput(provOut))
		// A full tier pool is not a failure: the buyer paid for a slot that is
		// momentarily taken. Placement happens before any container exists, so
		// there is nothing to clean up — park the credit and let the capacity
		// sweep retry it. Treating this like any other provision error would
		// either destroy a paid order or leave the buyer with an error page on
		// the busiest day of the month.
		if cloudWorkerCapacityFull(err, provOut) {
			queued := false
			if reservedCredit {
				if queuer, ok := h.credits.(cloudWorkerQueueStore); ok {
					if ok, queueErr := queuer.QueueCloudWorkerCredit(uid, reservation); queueErr != nil {
						log.Printf("[cloud-worker] queue credit uid=%d failed: %v", uid, queueErr)
					} else {
						queued = ok
					}
				}
				if !queued {
					// Keep the credit spendable rather than silently losing it; the
					// buyer can retry manually and the sweep re-evaluates capacity.
					_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
				}
			}
			if rollbackErr := h.db.DeleteBot(result.UID); rollbackErr != nil {
				log.Printf("[cloud-worker] rollback delete for queued uid %d failed: %v", result.UID, rollbackErr)
			}
			position := h.cloudWorkerQueuePosition(uid)
			log.Printf("[cloud-worker] tier capacity full uid=%d tier=%s queued=%v position=%d", uid, runtimePlan, queued, position)
			writeJSON(w, http.StatusAccepted, map[string]interface{}{
				"error":               "this package's shared fleet is full right now; your machine is queued and starts automatically",
				"code":                "cloud_worker_capacity_queued",
				"queued":              queued,
				"queue_position":      position,
				"tier":                runtimePlan,
				"retry_after_seconds": cloudWorkerQueueRetrySeconds,
			})
			return
		}
		// The provision script may have created the cloud instance before
		// failing on a later step. Try to destroy any partially created
		// instance so we do not leave a still-billed orphan behind (the
		// destroy script must be idempotent and tolerate a missing instance).
		destroyOK := true
		if h.destroyScript == "" {
			destroyOK = false
			log.Printf("[cloud-worker] no destroy script configured; cannot clean up partially provisioned %s", tenantName)
		} else if _, destroyErr := h.runScript(h.destroyScript, "--name", tenantName); destroyErr != nil {
			destroyOK = false
			log.Printf("[cloud-worker] destroy %s after provision failure also failed: %v", tenantName, destroyErr)
		}
		if destroyOK {
			if reservedCredit {
				_ = h.credits.ReleaseCloudWorkerCredit(uid, reservation)
			}
			if rollbackErr := h.db.DeleteBot(result.UID); rollbackErr != nil {
				log.Printf("[cloud-worker] rollback delete for uid %d failed: %v", result.UID, rollbackErr)
			}
			writeJSON(w, http.StatusBadGateway, map[string]string{
				"error": "failed to provision cloud worker",
				"code":  "cloud_worker_provision_failed",
			})
			return
		}
		// Destroy could not be confirmed: the instance may still exist and
		// keep billing. The bot record already carries tenant_name (persisted
		// before provision), so the roster still shows this worker and the
		// owner can retry delete (which attempts the destroy again). Consume the
		// reservation and register an immediately-due lifecycle when possible so
		// the hourly sweeper also retries cleanup; do not return the paid credit
		// while an instance might still be billed.
		if reservedCredit {
			if commitErr := h.credits.CommitCloudWorkerCredit(uid, reservation, result.UID, tenantName, 0); commitErr != nil {
				log.Printf("[cloud-worker] failed to bind reserved credit to pending cleanup uid=%d worker=%d: %v", uid, result.UID, commitErr)
			}
		}
		// Every pending-cleanup instance needs a durable sweeper handle: a
		// perpetual-credit commit leaves no lifecycle row and a static-quota
		// creation never had one. ON CONFLICT DO NOTHING keeps the row a bounded
		// commit already inserted.
		if registrar, ok := h.credits.(CloudWorkerLifecycleRegistrar); ok {
			if registerErr := registrar.RegisterCloudWorkerLifecycle(result.UID, uid, tenantName, time.Now().UTC(), billing, 0); registerErr != nil {
				log.Printf("[cloud-worker] failed to register pending-cleanup lifecycle uid=%d worker=%d: %v", uid, result.UID, registerErr)
			}
		}
		if lifecycleStore, ok := h.credits.(interface {
			ListCloudWorkerLifecycles(int64) ([]CloudWorkerLifecycle, error)
			MarkCloudWorkerLifecyclePending(int64, time.Time) error
		}); ok {
			if lifecycles, listErr := lifecycleStore.ListCloudWorkerLifecycles(uid); listErr != nil {
				log.Printf("[cloud-worker] failed to list pending cleanup lifecycle uid=%d worker=%d: %v", uid, result.UID, listErr)
			} else {
				for _, lifecycle := range lifecycles {
					if lifecycle.WorkerUID == result.UID && lifecycle.TenantName == tenantName && lifecycle.State == "active" {
						// The commit above may have registered a row whose paid window
						// ends in the future; force it due so the sweeper retries the
						// unconfirmed destroy instead of waiting for the credit to
						// expire.
						markErr := error(nil)
						if forcer, ok := h.credits.(CloudWorkerLifecycleForcer); ok {
							markErr = forcer.ForceCloudWorkerLifecyclePending(lifecycle.ID, time.Now().UTC())
						} else {
							markErr = lifecycleStore.MarkCloudWorkerLifecyclePending(lifecycle.ID, time.Now().UTC())
						}
						if markErr != nil {
							log.Printf("[cloud-worker] failed to mark pending cleanup tenant=%s: %v", tenantName, markErr)
						}
						break
					}
				}
			}
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{
			"error": "failed to provision cloud worker; the instance may still exist and the record was kept for support cleanup",
			"code":  "cloud_worker_provision_failed_pending_cleanup",
		})
		return
	}
	if reservedCredit {
		// Use the purchased package's retention window; only credits that predate
		// the column fall back to the fleet default.
		graceDays := retentionDays
		if graceDays <= 0 {
			graceDays = cloudWorkerExpiryGraceDays
		}
		if err := h.credits.CommitCloudWorkerCredit(uid, reservation, result.UID, tenantName, graceDays); err != nil {
			log.Printf("[cloud-worker] commit credit for uid %d failed: %v", uid, err)
			// A refund can revoke a reserved credit while the provider operation is
			// still running. In that specific case the instance must not survive a
			// successful refund; destroy it and remove the bot record. Other commit
			// errors are ambiguous (the transaction may have committed), so retain
			// the bot and register an immediately-due lifecycle for reconciliation.
			if strings.Contains(err.Error(), "reservation not found") && h.destroyScript != "" {
				if _, destroyErr := h.runScript(h.destroyScript, "--name", tenantName); destroyErr == nil {
					if deleteErr := h.db.DeleteBot(result.UID); deleteErr != nil {
						log.Printf("[cloud-worker] delete bot %d after revoked-credit cleanup failed: %v", result.UID, deleteErr)
						writeJSON(w, http.StatusBadGateway, map[string]string{
							"error": "cloud worker was cleaned up but its account record needs reconciliation",
							"code":  "cloud_worker_reconciliation_required",
						})
						return
					}
					writeJSON(w, http.StatusBadGateway, map[string]string{
						"error": "cloud worker entitlement changed while provisioning; worker was cleaned up",
						"code":  "cloud_worker_entitlement_changed",
					})
					return
				}
			}
			if registrar, ok := h.credits.(CloudWorkerLifecycleRegistrar); ok {
				if registerErr := registrar.RegisterCloudWorkerLifecycle(result.UID, uid, tenantName, time.Now().UTC(), billing, 0); registerErr != nil {
					log.Printf("[cloud-worker] failed to register commit-recovery lifecycle uid=%d worker=%d: %v", uid, result.UID, registerErr)
				}
			}
			writeJSON(w, http.StatusBadGateway, map[string]string{
				"error": "cloud worker entitlement could not be finalized; cleanup is pending",
				"code":  "cloud_worker_provision_failed_pending_cleanup",
			})
			return
		}
	}

	// Static-quota creations and perpetual manual grants carry no bounded
	// credit, so they would otherwise leave no lifecycle record and escape the
	// hourly retention sweep entirely. Give them the same durable handle as
	// paid creations: follow the owner's active package when one exists.
	if !reservedCredit || (creditExpiresAt == nil && expiryMode != "permanent" && expiryMode != "follow_plan") {
		h.registerFallbackCloudWorkerLifecycle(uid, result.UID, tenantName, billing)
	}

	friendAutoAdded := false
	if _, err := h.db.CreateFriendRequest(uid, result.UID, ""); err != nil {
		log.Printf("[cloud-worker] failed to create auto-friend request for uid %d: %v", result.UID, err)
	} else if err := h.db.AcceptFriendRequest(uid, result.UID); err != nil {
		log.Printf("[cloud-worker] failed to auto-accept friend request for uid %d: %v", result.UID, err)
	} else {
		friendAutoAdded = true
	}

	// A completed provider script only proves that the VM/service was started.
	// Keep the created account and credit while its runtime connects; never
	// claim running from systemd alone or encourage another paid create.
	runtimeStatus := h.cloudWorkerRuntimeStatus(uid, result.UID)
	deploymentStatus := "provisioned"
	if runtimeStatus == "connected" {
		deploymentStatus = "running"
	}
	h.requestCloudStatusRefresh(true)
	if operation != nil {
		store := h.credits.(commercialWorkerActionStore)
		if err := store.CompleteCommercialOperationWorker(uid, types.CommercialActionSource(uid, operation.Operation.OperationID), result.UID); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "worker completion requires reconciliation", "code": "cloud_worker_reconciliation_required"})
			return
		}
	}
	writeJSON(w, http.StatusCreated, map[string]interface{}{
		"uid":               result.UID,
		"username":          result.Username,
		"tenant_name":       tenantName,
		"deployment_status": deploymentStatus,
		"runtime_status":    runtimeStatus,
		"friend_auto_added": friendAutoAdded,
	})
}

// SweepExpiredWorkers archives expired monthly workers without touching the
// provider instance, allowing Tianyi to move it into expired/freezing. Only
// after the grace period does it permanently destroy the instance before
// deleting the bot record.
// It is deliberately best-effort and idempotent; a failed destroy remains
// visible as delete_failed for operator retry and never silently disappears.
//
// Workers that were already past recovery when a payment arrived are rebuilt
// afterwards: a renewal cannot revive a destroy that is already running, so
// the credit granted by that payment is spent on a replacement instance.
func (h *CloudWorkerHandler) SweepExpiredWorkers(now time.Time) {
	if !h.sweepMu.TryLock() {
		return
	}
	h.retrySharedCloudWorkerTerms()
	rebuildOwners := h.sweepExpiredWorkersLocked(now)
	h.sweepMu.Unlock()
	// Rebuilding provisions a new worker through HandleCreate, which takes the
	// same gate: it must run after the sweep has released it.
	for _, uid := range rebuildOwners {
		h.restoreCloudWorkerAfterDeletion(uid)
	}
	h.retryQueuedCloudWorkers()
	h.retryOrphanedCloudWorkerCredits()
	// 点数升配的收尾：脚本超时/进程中断留下的 reconciling 操作在这里被重新
	// 核对（change-plan 适配器幂等，重复执行同一档只会回答 noop）。
	h.ReconcileMachineUpgrades()
}

// cloudWorkerOrphanCreditMinAge is how long a paid credit may sit untouched
// before the sweep picks it up. The payment path provisions in seconds, so a
// credit this old means the goroutine never ran (process restart, panic, or a
// redeploy in the window between commit and create).
const cloudWorkerOrphanCreditMinAge = 10 * time.Minute

// cloudWorkerIdleSweepLogEvery is how many consecutively empty expiry sweeps
// pass between idle heartbeat lines. The sweep ticks once a minute, so ten
// means one line every ten minutes: enough that a silent log is evidence of a
// wedged loop, sparse enough to stay out of the way of real events.
const cloudWorkerIdleSweepLogEvery = 10

// cloudWorkerOrphanRetryBackoff keeps a permanently broken account from
// spending a create attempt every sweep tick. It is process-local on purpose:
// a restart simply retries once, which is the desired behaviour.
const cloudWorkerOrphanRetryBackoff = 15 * time.Minute

// retryOrphanedCloudWorkerCredits is the backstop for "payment committed, then
// the provisioning goroutine died".
//
// Credits are minted inside the fulfilment transaction and provisioning runs on
// a bare `go` call, so nothing re-drives it if the process goes away in that
// window. Without this sweep the buyer's package was fully paid and fully
// entitled but no machine ever appeared, and the only symptom was a support
// ticket.
//
// Only paid sources are considered (see ListOrphanedCloudWorkerCredits) and the
// owner's operation lock is still honoured by HandleCreate, so a concurrent
// manual create just makes this a no-op.
func (h *CloudWorkerHandler) retryOrphanedCloudWorkerCredits() {
	store, ok := h.credits.(interface {
		ListOrphanedCloudWorkerCredits(time.Duration, int) ([]int64, error)
	})
	if !ok || h.provisionScript == "" {
		// Say why, exactly once per reason. A silent type-assertion failure is
		// the failure mode this whole backstop exists to remove: the sweep would
		// be dead and every signal we have would still look healthy.
		h.logOrphanSweepInactive(!ok, h.provisionScript == "")
		return
	}
	h.orphanSweepActive.Store(true)
	uids, err := store.ListOrphanedCloudWorkerCredits(cloudWorkerOrphanCreditMinAge, 5)
	if err != nil {
		log.Printf("[cloud-worker] orphaned credit sweep failed: %v", err)
		return
	}
	now := time.Now()
	for _, uid := range uids {
		h.orphanMu.Lock()
		until, blocked := h.orphanRetryBlocked[uid]
		h.orphanMu.Unlock()
		if blocked && now.Before(until) {
			continue
		}
		log.Printf("[cloud-worker] recovering paid worker with an unspent credit uid=%d (the payment hook never completed)", uid)
		before, beforeErr := h.cloudWorkersOfOwner(uid)
		h.AutoProvisionForOwner(uid)
		after, afterErr := h.cloudWorkersOfOwner(uid)
		if beforeErr != nil || afterErr != nil {
			// The roster read failed, so we cannot tell whether anything
			// happened. Do not back off on a guess; the next sweep retries.
			continue
		}
		h.orphanMu.Lock()
		if h.orphanRetryBlocked == nil {
			h.orphanRetryBlocked = map[int64]time.Time{}
		}
		if len(after) <= len(before) {
			// No worker appeared, so this attempt achieved nothing. Back off
			// instead of retrying on every tick; the log above already makes the
			// account visible to an operator.
			h.orphanRetryBlocked[uid] = now.Add(cloudWorkerOrphanRetryBackoff)
			h.orphanMu.Unlock()
			log.Printf("[cloud-worker] orphaned credit recovery made no progress uid=%d workers=%d", uid, len(after))
		} else {
			delete(h.orphanRetryBlocked, uid)
			h.orphanMu.Unlock()
			log.Printf("[cloud-worker] orphaned credit recovered uid=%d workers=%d", uid, len(after))
		}
	}
}

// logOrphanSweepInactive explains, once, why the orphan-credit backstop cannot
// run. Kept separate from the caller so the reason list stays in one place.
func (h *CloudWorkerHandler) logOrphanSweepInactive(storeUnsupported, noProvisionScript bool) {
	h.orphanSweepInactiveOnce.Do(func() {
		switch {
		case noProvisionScript:
			log.Printf("[cloud-worker] orphaned credit backstop is OFF: CATSCO_WORKER_PROVISION_SCRIPT is not configured, so a credit whose payment hook died can never be recovered automatically")
		case storeUnsupported:
			log.Printf("[cloud-worker] orphaned credit backstop is OFF: the credit store does not implement ListOrphanedCloudWorkerCredits (adapter older than the sweep?)")
		}
	})
}

// retryQueuedCloudWorkers retries buyers whose paid credit was parked because
// their package tier had no free slot.
//
// Runs after the sweep released the operation gate, because retrying goes
// through HandleCreate, which takes the same gate. Each credit is flipped back
// to 'available' first so the normal reserve/create path applies unchanged; if
// the pool is still full the create parks it again, which is why the claim is
// safe to repeat every sweep.
func (h *CloudWorkerHandler) retryQueuedCloudWorkers() {
	queuer, ok := h.credits.(cloudWorkerQueueStore)
	if !ok || h.provisionScript == "" {
		h.logQueueSweepInactive(!ok, h.provisionScript == "")
		return
	}
	queued, err := queuer.ListQueuedCloudWorkerCredits(cloudWorkerQueueMinAge, 10)
	if err != nil {
		log.Printf("[cloud-worker] queued credit sweep failed: %v", err)
		return
	}
	_, supportsRuntime := h.credits.(cloudWorkerRuntimeCredits)
	runtimeQueuer, supportsRuntimeQueue := h.credits.(cloudWorkerRuntimeQueueStore)
	for _, item := range queued {
		runtimePlan := item.Tier
		if runtimePlan == "" && supportsRuntime && supportsRuntimeQueue {
			// A legacy empty runtime is standard. Filter the retry without
			// changing the credit's stored runtime or its script arguments.
			runtimePlan = types.CloudWorkerRuntimeStandard
		}
		var claimed bool
		var claimErr error
		if runtimePlan != "" {
			if !supportsRuntime {
				log.Printf("[cloud-worker] queued runtime credit uid=%d cannot be retried without runtime store support", item.UID)
				continue
			}
			if !supportsRuntimeQueue {
				log.Printf("[cloud-worker] queued runtime credit uid=%d cannot be claimed by tier", item.UID)
				continue
			}
			claimed, claimErr = runtimeQueuer.ClaimQueuedCloudWorkerRuntimeCredit(item.UID, runtimePlan)
		} else {
			claimed, claimErr = queuer.ClaimQueuedCloudWorkerCredit(item.UID)
		}
		if claimErr != nil {
			log.Printf("[cloud-worker] queued credit claim uid=%d failed: %v", item.UID, claimErr)
			continue
		}
		if !claimed {
			continue
		}
		log.Printf("[cloud-worker] retrying queued worker uid=%d tier=%s queued_at=%s", item.UID, item.Tier, item.QueuedAt.UTC().Format(time.RFC3339))
		if runtimePlan != "" {
			// Retry the queued tier even if an older credit for another tier is
			// available. The reservation remains the source of the script's plan.
			status, body := h.provisionAutoWorkerWithRuntime(item.UID, runtimePlan)
			if status < 200 || status >= 300 {
				log.Printf("[cloud-worker] queued runtime retry uid=%d failed status=%d body=%s", item.UID, status, truncateWorkerOutput(body))
			}
		} else {
			h.AutoProvisionForOwner(item.UID)
		}
	}
}

// logQueueSweepInactive explains, once, why the capacity-queue retry cannot run.
func (h *CloudWorkerHandler) logQueueSweepInactive(storeUnsupported, noProvisionScript bool) {
	h.queueSweepInactiveOnce.Do(func() {
		switch {
		case noProvisionScript:
			log.Printf("[cloud-worker] capacity-queue retry is OFF: CATSCO_WORKER_PROVISION_SCRIPT is not configured, so a buyer queued at peak would stay queued forever")
		case storeUnsupported:
			log.Printf("[cloud-worker] capacity-queue retry is OFF: the credit store does not implement ListQueuedCloudWorkerCredits")
		}
	})
}

// sweepExpiredWorkersLocked performs the lifecycle transitions documented on
// SweepExpiredWorkers and returns the owners that need a replacement worker.
// The caller owns the sweep gate.
func (h *CloudWorkerHandler) sweepExpiredWorkersLocked(now time.Time) []int64 {
	started := time.Now()
	store, ok := h.credits.(interface {
		ListCloudWorkerLifecycleDue(time.Time, int) ([]CloudWorkerLifecycle, error)
		MarkCloudWorkerLifecyclePending(int64, time.Time) error
		ClaimCloudWorkerLifecycleDeletion(int64) (bool, error)
		MarkCloudWorkerLifecycleAwaitingRecycle(int64, string) error
		MarkCloudWorkerLifecycleDeleted(int64, string) error
	})
	if !ok || h.destroyScript == "" {
		// Two silent reasons, and both disable the whole expiry chain:
		// no lifecycle store (wiring drift / older adapter) or no destroy script.
		// A silent return here means expired packages are never archived and never
		// destroyed — the customer keeps a free machine, and nothing in the logs
		// says why. This is exactly the "config looks right, behaviour is wrong"
		// shape that a bare `return` hides, so say it once.
		h.sweepInactiveOnce.Do(func() {
			switch {
			case h.destroyScript == "":
				log.Printf("[cloud-worker] lifecycle sweep is OFF: CATSCO_WORKER_DESTROY_SCRIPT is not configured, so expired packages are never archived or destroyed")
			case !ok:
				log.Printf("[cloud-worker] lifecycle sweep is OFF: the credit store does not implement the lifecycle surface (ListCloudWorkerLifecycleDue and friends)")
			}
		})
		return nil
	}
	items, err := store.ListCloudWorkerLifecycleDue(now, 100)
	if err != nil {
		log.Printf("[cloud-worker] lifecycle sweep list failed: %v", err)
		h.idleSweeps = 0
		return nil
	}
	if len(items) == 0 {
		// An empty sweep is the normal steady state, but it must not be
		// indistinguishable from a sweep that never ran. Heartbeat on the first
		// empty tick after startup/activity (so a restart proves liveness) and
		// then every cloudWorkerIdleSweepLogEvery ticks.
		h.idleSweeps++
		if (h.idleSweeps-1)%cloudWorkerIdleSweepLogEvery == 0 {
			log.Printf("[cloud-worker] lifecycle sweep idle: nothing due (consecutive_empty=%d, duration=%s)",
				h.idleSweeps, time.Since(started).Round(time.Millisecond))
		}
		return nil
	}
	h.idleSweeps = 0
	markedPending, claimedCount, deleted, failed, awaitingRecycle := 0, 0, 0, 0, 0
	var rebuildOwners []int64
	queuedRebuild := map[int64]bool{}
	for _, item := range items {
		db, guarded := h.credits.(ecsStore)
		profile, profileErr := h.cloudWorkerProfileForTenant(item.TenantName)
		if profileErr != nil {
			failed++
			continue
		}
		packed := profile == types.CloudWorkerPackedShared
		forced, ecs := false, false
		if guarded {
			snapshot, readErr := db.ECSState(item.ID)
			if readErr != nil {
				failed++
				continue
			}
			forced = snapshot.Forced
			ecs = !forced && item.BillingMode == types.CloudWorkerMonthly && !packed
			if ecs && !h.allowECSExpiry(db, item, now) {
				log.Printf("[cloud-worker] held ECS expiry id=%d pending provider verification", item.ID)
				continue
			}
		}
		if !forced && h.holdSharedWorkerExpiry(item, now) {
			continue
		}
		// The on-demand branch exists to drive ECS subscription billing:
		// convert a trial into a paid month, or suspend it at trial expiry.
		// A packed worker has no subscription, and billing-worker.sh lives only
		// on the ECS script path — routing it here fails every sweep and
		// `continue`s past the normal expire/archive step, so the worker would
		// never expire at all. Treat shared containers as plain package
		// lifecycles and keep billing_mode collapsed to month at the boundaries.
		if item.BillingMode == types.CloudWorkerOnDemand && (item.ConversionPending || item.State == "active") &&
			!packed {
			action := "suspend"
			if item.ConversionPending {
				action = "convert"
			}
			if err := h.runBillingAction(item, action, true); err != nil {
				failed++
				log.Printf("[cloud-worker] trial %s tenant=%s failed: %v", action, item.TenantName, err)
			}
			continue
		}
		if item.State == "active" {
			// Optional deployment hook: stop the worker while keeping its data
			// for the grace window. If it fails, leave the row active so the
			// next sweep retries instead of silently skipping the pause.
			if h.expireScript != "" {
				// Hand the plan's own retention window to the deployment hook.
				// The cluster keeps its own suspended.json deadline and a fallback
				// reaper reads it; if it disagrees with delete_after the reaper
				// either destroys while the platform still expects data to exist
				// or leaves the instance around long after the platform removed it.
				//
				// A retained credit environment keeps everything: the paid
				// window may still pause the machine, but nothing may hand the
				// cluster a data-deletion deadline for it. `--retain` is the
				// explicit "suspend, keep everything, no due date" instruction;
				// without it the hook invents its own default grace and the
				// cluster's fallback reaper purges an environment the product
				// promised to keep. The flag comes from the row's stored
				// retain_data, not from its term mode.
				expireArgs := cloudWorkerExpireArgs(item)
				if packed {
					termStore, ok := h.credits.(sharedCloudWorkerTermStore)
					if !ok {
						failed++
						continue
					}
					claimed, claimErr := termStore.ClaimSharedCloudWorkerExpiry(item.ID, now)
					if claimErr != nil || !claimed {
						continue
					}
					expireArgs = append(expireArgs, "--expected-expires-at", item.PackageExpiresAt.UTC().Format(time.RFC3339Nano))
					out, runErr := h.runScript(h.expireScript, expireArgs...)
					errorText := ""
					if runErr != nil {
						errorText = truncateWorkerOutput(destroyErrorDetail(runErr, out))
					} else if cloudWorkerHookSkipped(out) {
						errorText = "集群期限或运行状态已变化，跳过旧到期操作，等待重新核对"
					}
					if completeErr := termStore.CompleteSharedCloudWorkerExpiry(item.ID, item.PackageExpiresAt, errorText); completeErr != nil || errorText != "" {
						failed++
					} else {
						markedPending++
					}
					continue
				}
				out, err := h.runScript(h.expireScript, expireArgs...)
				if err != nil {
					failed++
					log.Printf("[cloud-worker] lifecycle expire-suspend %s failed: %s", item.TenantName, truncateWorkerOutput(destroyErrorDetail(err, out)))
					continue
				}
			}
			if err := store.MarkCloudWorkerLifecyclePending(item.ID, item.DeleteAfter); err != nil {
				log.Printf("[cloud-worker] lifecycle %s archive failed: %v", item.TenantName, err)
				failed++
			} else {
				markedPending++
			}
			continue
		}
		// A row with no delete_after was never scheduled for cleanup: a credit
		// environment keeps its data until an explicit user/admin deletion,
		// which stamps delete_after itself. ClaimCloudWorkerLifecycleDeletion
		// already refuses a NULL deadline; this guard states the intent in the
		// sweep as well, so a later query change cannot start purging retained
		// environments.
		if item.DeleteAfter.IsZero() {
			continue
		}
		var claimOK bool
		if guarded {
			claimOK, err = db.ClaimExpirySnapshot(item, forced)
		} else {
			claimOK, err = store.ClaimCloudWorkerLifecycleDeletion(item.ID)
		}
		if err != nil || !claimOK {
			if err != nil {
				failed++
			}
			continue
		}
		claimedCount++
		destroyArgs := []string{"--name", item.TenantName}
		if ecs {
			destroyArgs = append(destroyArgs, "--guard-paid-through")
		}
		if !forced && (ecs || packed) {
			destroyArgs = append(destroyArgs, "--expected-expires-at", item.PackageExpiresAt.UTC().Format(time.RFC3339Nano), "--expected-delete-after", item.DeleteAfter.UTC().Format(time.RFC3339Nano))
		}
		out, err := h.runScript(h.destroyScript, destroyArgs...)
		if err == nil && cloudWorkerHookSkipped(out) {
			_ = store.MarkCloudWorkerLifecycleDeleted(item.ID, "集群期限已变化，未删除机器；请核对期限后重试")
			awaitingRecycle++
			continue
		}
		if err != nil {
			if destroyAwaitingProviderRecycle(err, out) {
				// An expired instance is past the self-service unsubscribe window:
				// the provider recycles retained instances automatically, so a retry
				// cannot change anything yet. Keep the destroy in the retryable
				// pending state instead of parking it in delete_failed for an
				// operator retry that cannot succeed; nothing local is deleted, so a
				// late renewal can still rescue the worker.
				log.Printf("[cloud-worker] lifecycle destroy %s awaiting provider recycle: %s", item.TenantName, truncateWorkerOutput(out))
				if markErr := store.MarkCloudWorkerLifecycleAwaitingRecycle(item.ID, truncateWorkerOutput(out)); markErr != nil {
					log.Printf("[cloud-worker] lifecycle awaiting-recycle mark %s failed: %v", item.TenantName, markErr)
					failed++
				} else {
					awaitingRecycle++
				}
				continue
			}
			detail := truncateWorkerOutput(destroyErrorDetail(err, out))
			log.Printf("[cloud-worker] lifecycle destroy %s failed: %s", item.TenantName, detail)
			_ = store.MarkCloudWorkerLifecycleDeleted(item.ID, detail)
			failed++
			continue
		}
		if err := h.db.DeleteBot(item.WorkerUID); err != nil {
			log.Printf("[cloud-worker] lifecycle delete bot %d failed: %v", item.WorkerUID, err)
			_ = store.MarkCloudWorkerLifecycleDeleted(item.ID, err.Error())
			failed++
			continue
		}
		if err := store.MarkCloudWorkerLifecycleDeleted(item.ID, ""); err != nil {
			log.Printf("[cloud-worker] lifecycle mark deleted %s failed: %v", item.TenantName, err)
			failed++
			continue
		}
		deleted++
		if !queuedRebuild[item.OwnerUID] {
			queuedRebuild[item.OwnerUID] = true
			rebuildOwners = append(rebuildOwners, item.OwnerUID)
		}
	}
	log.Printf("[cloud-worker] lifecycle sweep scanned=%d pending=%d claimed=%d deleted=%d failed=%d awaiting_recycle=%d duration=%s", len(items), markedPending, claimedCount, deleted, failed, awaitingRecycle, time.Since(started).Round(time.Millisecond))
	return rebuildOwners
}

// restoreCloudWorkerAfterDeletion provisions a replacement instance for an
// owner whose worker was permanently deleted while a payment was granting a
// fresh provisioning credit (the destroy had already been claimed, so the
// renewal could not rescue the instance). Without the rebuild the buyer keeps
// paying for a machine that no longer exists.
//
// An available credit is the only ticket accepted here: the shared rollout
// quota is a one-time grant and must never silently mint a new free instance
// on every expiry. Runs outside the sweep gate because HandleCreate acquires the
// owner's operation lock.
func (h *CloudWorkerHandler) restoreCloudWorkerAfterDeletion(uid int64) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("[cloud-worker] CRITICAL rebuild after deletion panicked uid=%d: %v", uid, r)
		}
	}()
	if h == nil || uid <= 0 {
		return
	}
	_, available := h.creditInfo(uid)
	if available <= 0 {
		return
	}
	lifecycleStore, ok := h.credits.(interface {
		ListCloudWorkerLifecycles(int64) ([]CloudWorkerLifecycle, error)
	})
	if !ok {
		log.Printf("[cloud-worker] rebuild check uid=%d skipped: lifecycle store unavailable", uid)
		return
	}
	lifecycles, err := lifecycleStore.ListCloudWorkerLifecycles(uid)
	if err != nil {
		log.Printf("[cloud-worker] rebuild check uid=%d failed: %v", uid, err)
		return
	}
	if len(lifecycles) > 0 {
		// Another instance (or a deletion still in flight) is attached to this
		// owner; the credit stays available for whenever it is needed.
		return
	}
	log.Printf("[cloud-worker] rebuilding paid worker after deletion uid=%d available_credits=%d", uid, available)
	h.AutoProvisionForOwner(uid)
}

// HandleRollback handles POST /api/cloud-workers/{name}/rollback — swap Part A
// artifacts to the chosen version while KEEPING worker data.
func (h *CloudWorkerHandler) HandleRollback(w http.ResponseWriter, r *http.Request) {
	h.handleWorkerAction(w, r, h.rollbackScript, "rollback", true, false, false)
}

// HandleUpdate handles POST /api/cloud-workers/{name}/update — install the
// selected Part A release while KEEPING worker data.
func (h *CloudWorkerHandler) HandleUpdate(w http.ResponseWriter, r *http.Request) {
	h.handleWorkerAction(w, r, h.updateScript, "update", true, true, false)
}

// HandleReset handles POST /api/cloud-workers/{name}/reset — rebuilds the
// existing worker instance in place from the selected image, DROPPING all
// worker data while preserving the Tianyi subscription, network and expiry.
// An optional "version" selector is forwarded to reset-worker.sh which maps it
// to the matching image id (falling back to the latest image when omitted).
func (h *CloudWorkerHandler) HandleReset(w http.ResponseWriter, r *http.Request) {
	h.handleWorkerAction(w, r, h.resetScript, "reset", true, false, true)
}

// handleWorkerAction guards a per-worker destructive action with ownership
// checks and delegates to the configured script. acceptVersion controls
// whether a "version" selector is forwarded to the script; requireVersion
// makes it mandatory for actions such as update, where omission previously
// fell back to the unrelated latest-image catalog.
// refreshIdentity is used only by reset so a recreated instance receives the
// current bot credentials instead of trusting a legacy on-disk snapshot.
func (h *CloudWorkerHandler) handleWorkerAction(w http.ResponseWriter, r *http.Request, script, action string, acceptVersion, requireVersion, refreshIdentity bool) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	uid := UIDFromContext(r.Context())
	if uid == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	name := r.PathValue("name")
	if name == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "missing worker name"})
		return
	}

	// Ownership check: the worker must be one of the caller's cloud workers.
	workers, err := h.cloudWorkersOfOwner(uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list cloud workers"})
		return
	}
	var worker *cloudWorkerSummary
	for i := range workers {
		if workers[i].TenantName == name {
			worker = &workers[i]
			break
		}
	}
	if worker == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "cloud worker not found"})
		return
	}

	if script == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "cloud worker " + action + " is not configured",
			"code":  "cloud_worker_" + action + "_unconfigured",
		})
		return
	}

	// Version selectors are sourced from different catalogs in the UI:
	// application releases for update/rollback, base images for reset.
	var body struct {
		Version string `json:"version,omitempty"`
	}
	if r.Body != nil {
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024))
		if err := decoder.Decode(&body); err != nil && err != io.EOF {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "invalid request body",
				"code":  "cloud_worker_invalid_request",
			})
			return
		}
		var extra interface{}
		if err := decoder.Decode(&extra); err != io.EOF {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "invalid request body",
				"code":  "cloud_worker_invalid_request",
			})
			return
		}
	}
	body.Version = strings.TrimSpace(body.Version)
	if requireVersion && body.Version == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "cloud worker " + action + " requires an explicit application version",
			"code":  "cloud_worker_" + action + "_version_required",
		})
		return
	}
	// B4-1 脚本契约：--name <tenant> [--version <v>]（脚本按名字区分动作，无 -Action）
	args := []string{"--name", name}
	if body.Version != "" {
		if !acceptVersion {
			// reset-worker.sh only takes --image-id; passing --version would
			// fail at argument parsing. Reject explicitly instead.
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "cloud worker " + action + " does not accept a version selector (it always uses the latest image)"})
			return
		}
		args = append(args, "--version", body.Version)
	}
	var cleanupCredentialFile func()
	if refreshIdentity {
		// Keep the endpoint's authenticated-request contract, but never reuse
		// this session token as the worker credential below.
		if extractToken(r) == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "missing login token for cloud worker reset"})
			return
		}
		apiKey, keyErr := h.db.GetBotAPIKey(worker.UID)
		if keyErr != nil || strings.TrimSpace(apiKey) == "" {
			log.Printf("[cloud-worker] reset %s cannot load bot credential: %v", name, keyErr)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load cloud worker identity"})
			return
		}
		owner, ownerErr := h.db.GetUser(uid)
		if ownerErr != nil || owner == nil {
			log.Printf("[cloud-worker] reset %s cannot load owner identity: %v", name, ownerErr)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load cloud worker owner"})
			return
		}
		workerToken, tokenErr := GeneratePersistentUserToken(uid, owner.Username, owner.Email)
		if tokenErr != nil {
			log.Printf("[cloud-worker] reset %s cannot sign owner token: %v", name, tokenErr)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to prepare cloud worker identity"})
			return
		}
		credentialFile, cleanup, credentialErr := writeWorkerCredentialFile(workerToken, apiKey)
		if credentialErr != nil {
			log.Printf("[cloud-worker] reset %s cannot create credential file: %v", name, credentialErr)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to prepare cloud worker identity"})
			return
		}
		cleanupCredentialFile = cleanup
		args = append(args,
			"--credential-file", credentialFile,
			"--bot-uid", strconv.FormatInt(worker.UID, 10),
			"--user-uid", strconv.FormatInt(uid, 10),
			"--user-name", owner.Username,
			"--user-display", owner.DisplayName,
		)
		// Prefer the platform-minted official body so a reset always restores
		// the enforced identity even when the durable binding drifted.
		resetBodyID := ""
		if officialBody, bodyErr := h.db.GetCloudWorkerOfficialBodyID(worker.UID); bodyErr == nil {
			resetBodyID = strings.TrimSpace(officialBody)
		}
		if resetBodyID == "" {
			if boundBody, bodyErr := h.db.GetBotBodyID(worker.UID); bodyErr == nil {
				resetBodyID = strings.TrimSpace(boundBody)
			}
		}
		if resetBodyID != "" {
			args = append(args, "--body-id", resetBodyID)
		}
	}

	opLock, ok := h.tryBeginOperation(w, uid)
	if !ok {
		if cleanupCredentialFile != nil {
			cleanupCredentialFile()
		}
		return
	}
	// Keep the original synchronous contract for an already-open browser tab
	// during a rolling deployment. New clients explicitly opt into the 202 +
	// polling contract; the repaired Nginx route gives legacy requests enough
	// time to finish instead of failing at the generic 60-second timeout.
	if r.URL.Query().Get("async") != "1" {
		defer opLock.Unlock()
		if cleanupCredentialFile != nil {
			defer cleanupCredentialFile()
		}
		out, err := h.runScript(script, args...)
		if err != nil {
			log.Printf("[cloud-worker] %s %s failed: %v; output=%s", action, name, err, truncateWorkerOutput(out))
			writeJSON(w, http.StatusBadGateway, map[string]string{
				"error": "cloud worker " + action + " failed",
				"code":  "cloud_worker_" + action + "_failed",
			})
			return
		}
		h.requestCloudStatusRefresh(true)
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "action": action})
		return
	}
	operationID, idErr := newCloudWorkerOperationID()
	if idErr != nil {
		opLock.Unlock()
		if cleanupCredentialFile != nil {
			cleanupCredentialFile()
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to create cloud worker operation"})
		return
	}
	op := cloudWorkerOperation{
		ID: operationID, OwnerUID: uid, TenantName: name, Action: action,
		Version: body.Version, State: "running", StartedAt: time.Now(),
	}
	h.rememberCloudWorkerOperation(op)

	// Cloud provider updates routinely exceed the 60-second timeout of a
	// browser, edge proxy, or corporate gateway. Accept the operation first,
	// then release the global lock only after the script has finished. This
	// prevents duplicate paid operations while making the HTTP request short.
	go func() {
		// The reset script reads this short-lived credential file. It must stay
		// present until the background process has exited; deferring cleanup in
		// the request handler would delete it as soon as the 202 response is
		// written.
		if cleanupCredentialFile != nil {
			defer cleanupCredentialFile()
		}
		out, err := h.runScript(script, args...)
		if err != nil {
			log.Printf("[cloud-worker] %s %s failed: %v; output=%s", action, name, err, truncateWorkerOutput(out))
			errorCode := "cloud_worker_" + action + "_failed"
			if errors.Is(err, context.DeadlineExceeded) {
				errorCode = "cloud_worker_" + action + "_timeout"
			}
			h.finishCloudWorkerOperation(operationID, "failed", errorCode)
		} else {
			h.requestCloudStatusRefresh(true)
			h.finishCloudWorkerOperation(operationID, "succeeded", "")
		}
		// Publish the terminal state before releasing the gate. This
		// avoids a small race where a subsequent action is accepted while the
		// previous operation is still reported as running by the roster.
		opLock.Unlock()
	}()
	writeJSON(w, http.StatusAccepted, map[string]string{
		"status": "pending", "action": action, "operation_id": operationID,
	})
}

// HandleOperation returns the state of a previously accepted worker action.
// The operation ID is required so an old browser cannot observe another
// operation for the same tenant; ownership is checked before the record.
func (h *CloudWorkerHandler) HandleOperation(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	uid := UIDFromContext(r.Context())
	if uid == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	name := r.PathValue("name")
	operationID := strings.TrimSpace(r.URL.Query().Get("id"))
	if name == "" || operationID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "worker name and operation id are required"})
		return
	}
	if len(operationID) > 128 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "operation id is too long"})
		return
	}
	op, ok := h.cloudWorkerOperation(operationID)
	if !ok || op.OwnerUID != uid || op.TenantName != name {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "cloud worker operation not found"})
		return
	}
	response := map[string]interface{}{
		"operation_id": op.ID,
		"action":       op.Action,
		"status":       op.State,
		"started_at":   op.StartedAt.UTC().Format(time.RFC3339Nano),
	}
	if !op.FinishedAt.IsZero() {
		response["finished_at"] = op.FinishedAt.UTC().Format(time.RFC3339Nano)
	}
	if op.ErrorCode != "" {
		response["code"] = op.ErrorCode
	}
	writeJSON(w, http.StatusOK, response)
}

// HandleDelete rejects user-initiated cloud-worker destruction. Managed
// workers follow the paid lifecycle: manual package renewal restores eligible
// expired workers, and the internal lifecycle sweeper performs final cleanup
// after the retention window. Operators use the private ops script directly.
func (h *CloudWorkerHandler) HandleDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	if UIDFromContext(r.Context()) == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	writeJSON(w, http.StatusForbidden, map[string]string{
		"error": "cloud workers cannot be deleted by users; renew the package during the retention period or allow the lifecycle to expire",
		"code":  "cloud_worker_delete_not_allowed",
	})
}

// HandleSub routes /api/cloud-workers/ subtree by path segment.
func (h *CloudWorkerHandler) HandleSub(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/api/cloud-workers/")
	switch {
	case rest == "upgrade":
		// 点数升配：GET 报价/操作状态，POST 执行。独立于 create/update 这类
		// 脚本动作，因为它要的是「先报价、再付点数、只改档位」。
		h.HandleMachineUpgrade(w, r)
	case rest == "meta":
		h.HandleMeta(w, r)
	case strings.HasSuffix(rest, "/rollback"):
		r.SetPathValue("name", strings.TrimSuffix(rest, "/rollback"))
		h.HandleRollback(w, r)
	case strings.HasSuffix(rest, "/update"):
		r.SetPathValue("name", strings.TrimSuffix(rest, "/update"))
		h.HandleUpdate(w, r)
	case strings.HasSuffix(rest, "/reset"):
		r.SetPathValue("name", strings.TrimSuffix(rest, "/reset"))
		h.HandleReset(w, r)
	case strings.HasSuffix(rest, "/operation"):
		r.SetPathValue("name", strings.TrimSuffix(rest, "/operation"))
		h.HandleOperation(w, r)
	case rest != "" && !strings.Contains(rest, "/"):
		// User deletion is policy-blocked; other methods remain unsupported.
		r.SetPathValue("name", rest)
		h.HandleDelete(w, r)
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}
}

// runScript executes the worker operation script with the default timeout. The
// script must be an executable file with a proper shebang (e.g.
// #!/usr/bin/env bash) because the production server runs on a minimal Linux
// image without PowerShell. Execution is decoupled from the request context so
// a client disconnect or proxy timeout cannot kill an in-flight provision or
// reset (which would orphan cloud instances). Arguments are passed through the
// exec argv — no shell interpolation, no injection surface.
func (h *CloudWorkerHandler) runScript(script string, args ...string) (string, error) {
	return h.runScriptTimeout(h.scriptTimeout, script, args...)
}

// runScriptTimeout runs a script with an explicit timeout against a fresh
// background context, so callers can bound short probes (image listing) and
// long operations (provision/reset) independently.
func (h *CloudWorkerHandler) runScriptTimeout(timeout time.Duration, script string, args ...string) (string, error) {
	tenant := ""
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "--name" {
			tenant = args[i+1]
			break
		}
	}
	deployment, err := h.deploymentForTenant(tenant)
	if err != nil {
		return "", fmt.Errorf("resolve deployment for tenant %q: %w", tenant, err)
	}
	out, err := h.runDeploymentScript(timeout, deployment, script, args...)
	if err != nil {
		// These failures are debugged from the server log alone, and a script that
		// dies before writing anything used to leave nothing but "exit status 1".
		return out, fmt.Errorf("%w (tenant=%q script=%s)", err, tenant, filepath.Base(script))
	}
	return out, nil
}

func (h *CloudWorkerHandler) runDeploymentScript(timeout time.Duration, deployment types.CloudWorkerDeployment, script string, args ...string) (string, error) {
	if script == "" {
		return "", fmt.Errorf("cloud worker script not configured")
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, script, args...)
	env, envErr := deploymentEnvironment(cmd.Environ(), deployment)
	if envErr != nil {
		return "", envErr
	}
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	if err != nil {
		if ctx.Err() != nil {
			return string(out), fmt.Errorf("script timed out after %s: %w", timeout, ctx.Err())
		}
		return string(out), scriptFailureError(string(out), err)
	}
	return string(out), nil
}

// scriptFailureError turns a bare "exit status 1" into something an operator can
// act on. A worker script that dies before printing anything (missing dependency,
// unreachable jump host, bad argument) used to log nothing but the exit code, so
// the same failure had to be rediscovered by hand every time.
func scriptFailureError(out string, err error) error {
	if strings.TrimSpace(out) == "" {
		return fmt.Errorf("script wrote no output: %w", err)
	}
	return fmt.Errorf("script failed: %w", err)
}

// truncateWorkerOutput bounds script output before it is written to the server
// log, so a verbose/rogue script cannot flood the log (and to keep any
// incidental secrets out of unbounded log lines).
const maxWorkerOutputLog = 4000

func truncateWorkerOutput(out string) string {
	out = strings.TrimSpace(out)
	if len(out) > maxWorkerOutputLog {
		out = out[:maxWorkerOutputLog] + "...(truncated)"
	}
	return out
}

// destroyAwaitingProviderRecycleExitCode is emitted by destroy-worker.sh when
// an expired instance is past the self-service unsubscribe window. The provider
// deletes retained instances automatically, so the sweep keeps the lifecycle
// retryable instead of parking it in delete_failed for a manual retry that
// cannot succeed before the provider acts.
const destroyAwaitingProviderRecycleExitCode = 3

// destroyAwaitingProviderRecycle reports whether a failed destroy actually
// parked on provider-side recycling. The script must both exit with the
// dedicated code and print the machine-readable status, so an unrelated script
// failure can never be misread as a pending recycle.
func destroyAwaitingProviderRecycle(err error, out string) bool {
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != destroyAwaitingProviderRecycleExitCode {
		return false
	}
	return strings.Contains(out, `"status":"awaiting-provider-recycle"`)
}

// destroyErrorDetail keeps the script output with the error so operators see
// the provider's actual refusal; the bare "exit status 1" hid why a destroy
// failed (for example the unsubscribe refusal on an expired instance).
func destroyErrorDetail(err error, out string) string {
	detail := strings.TrimSpace(err.Error())
	if trimmed := strings.TrimSpace(out); trimmed != "" {
		detail = strings.TrimSpace(detail + ": " + trimmed)
	}
	return detail
}

// writeWorkerCredentialFile keeps worker credentials out of process argv, where
// they would otherwise be visible to /proc and process supervisors. The caller
// owns the returned cleanup function.
func writeWorkerCredentialFile(loginToken, apiKey string) (string, func(), error) {
	file, err := os.CreateTemp("", "catsco-worker-credentials-*")
	if err != nil {
		return "", func() {}, err
	}
	path := file.Name()
	cleanup := func() { _ = os.Remove(path) }
	if err := file.Chmod(0o600); err != nil {
		_ = file.Close()
		cleanup()
		return "", func() {}, err
	}
	if _, err := io.WriteString(file, loginToken+"\n"+apiKey+"\n"); err != nil {
		_ = file.Close()
		cleanup()
		return "", func() {}, err
	}
	if err := file.Close(); err != nil {
		cleanup()
		return "", func() {}, err
	}
	return path, cleanup, nil
}

// cloudImageSummary is one image row from the CATSCO_WORKER_IMAGES_SCRIPT
// output. Contract: the script MUST be the bash list-worker-images.sh (or any
// executable emitting the same TSV) — one image per line,
// `imageID<TAB>name<TAB>version<TAB>commit<TAB>createdTime<TAB>status`.
// PowerShell .ps1 scripts are NOT runnable on the Linux server image.
type cloudImageSummary struct {
	ImageID     string `json:"image_id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	Commit      string `json:"commit"`
	CreatedTime string `json:"created_time,omitempty"`
	Status      string `json:"status,omitempty"`
}

// parseImageLines parses the line-based image listing into structured rows.
// Comment lines ("#") and column headers are skipped.
func parseImageLines(out string) []cloudImageSummary {
	images := []cloudImageSummary{}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, "\t")
		if len(fields) == 0 || strings.TrimSpace(fields[0]) == "" {
			continue
		}
		first := strings.TrimSpace(fields[0])
		switch first {
		case "imageID", "name", "version", "commit":
			continue
		}
		img := cloudImageSummary{ImageID: first}
		if len(fields) > 1 {
			img.Name = strings.TrimSpace(fields[1])
		}
		if len(fields) > 2 {
			img.Version = strings.TrimSpace(fields[2])
		}
		if len(fields) > 3 {
			img.Commit = strings.TrimSpace(fields[3])
		}
		if len(fields) > 4 {
			img.CreatedTime = strings.TrimSpace(fields[4])
		}
		if len(fields) > 5 {
			img.Status = strings.TrimSpace(fields[5])
		}
		images = append(images, img)
	}
	sort.SliceStable(images, func(i, j int) bool {
		left, _ := strconv.ParseInt(images[i].CreatedTime, 10, 64)
		right, _ := strconv.ParseInt(images[j].CreatedTime, 10, 64)
		return left > right
	})
	return images
}

// cloudReleaseSummary is one published application release from the private
// TOS catalog. It is intentionally separate from cloudImageSummary: a release
// can be installed on an older base image without a same-version image.
type cloudReleaseSummary struct {
	Version     string `json:"version"`
	PublishedAt string `json:"published_at,omitempty"`
}

var cloudReleaseVersionRe = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$`)

// parseReleaseLines parses `version<TAB>publishedUnixTime` rows emitted by
// list-worker-releases.sh, newest first. Duplicate and malformed versions are
// ignored so provider metadata cannot create ambiguous UI choices.
func parseReleaseLines(out string) []cloudReleaseSummary {
	type releaseWithTime struct {
		release cloudReleaseSummary
		unix    int64
	}
	parsed := []releaseWithTime{}
	seen := map[string]struct{}{}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, "\t")
		version := strings.TrimPrefix(strings.TrimSpace(fields[0]), "v")
		if !cloudReleaseVersionRe.MatchString(version) {
			continue
		}
		if _, exists := seen[version]; exists {
			continue
		}
		seen[version] = struct{}{}
		var publishedUnix int64
		if len(fields) > 1 {
			publishedUnix, _ = strconv.ParseInt(strings.TrimSpace(fields[1]), 10, 64)
		}
		release := cloudReleaseSummary{Version: version}
		if publishedUnix > 0 {
			release.PublishedAt = time.Unix(publishedUnix, 0).UTC().Format(time.RFC3339)
		}
		parsed = append(parsed, releaseWithTime{release: release, unix: publishedUnix})
	}
	sort.SliceStable(parsed, func(i, j int) bool { return parsed[i].unix > parsed[j].unix })
	releases := make([]cloudReleaseSummary, len(parsed))
	for i := range parsed {
		releases[i] = parsed[i].release
	}
	return releases
}
