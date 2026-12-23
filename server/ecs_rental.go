package server

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"math/big"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/internal/aliyunrental"
	"github.com/openchat/openchat/server/internal/ctyunrental"
	"github.com/openchat/openchat/server/internal/rental"
	"github.com/openchat/openchat/server/store"
	"golang.org/x/crypto/ssh"
)

var ecsRentalID = regexp.MustCompile(`^ecs_[a-f0-9]{32}$`)

const (
	// The confirmation window does not reserve inventory or extend a lease.
	ecsQuoteTTL         = 30 * time.Minute
	ecsQuoteExpiredHint = "报价已过期，未下单、未预占积分，不代表云机不可用。若仍需租用，按原配置重新核对可用性并用 action=quote 生成新报价，展示新上限和到期时间，须由用户重新确认。不要用旧 quote_id 重试 confirm。"
	ecsQuoteMissingHint = "未找到该报价或租单，请核对账号和编号。未确认的过期报价可能已清理，不代表云机不可用。仅在确定未下单且仍需租用时重新报价并请用户确认；受理不明时只核对原单，勿重复下单。"
	// Slow first boots (image pull, cloud-init) need more than four minutes, and
	// a delivery that succeeds late still starts the paid window on delivery.
	ecsProvisionTTL = 10 * time.Minute
	ecsPollInterval = 10 * time.Second
)

type ecsCloud interface {
	Catalog(context.Context) (ctyunrental.Catalog, error)
	Quote(context.Context, ctyunrental.Spec) (ctyunrental.Price, error)
	Create(context.Context, ctyunrental.Spec, string, string, string, string) (ctyunrental.Order, error)
	Find(context.Context, string) (ctyunrental.Machine, error)
	Release(context.Context, ctyunrental.Machine, string) error
	Gone(context.Context, *ctyunrental.Machine) (bool, error)
	Bills(_ context.Context, _ ctyunrental.Machine, from, ready, to, now time.Time) (ctyunrental.Bill, error)
	Traffic(context.Context, ctyunrental.Machine, time.Time, time.Time) (ctyunrental.TrafficUsage, error)
}

// A provider can recover attachment identities even after its instance list loses the host.
type ecsAttachmentRecovery interface {
	RefreshAttachments(context.Context, ctyunrental.Machine) (ctyunrental.Machine, error)
}

type ecsRentalConfig struct {
	Cloud            ctyunrental.Config `json:"cloud"`
	SoftwareManifest string             `json:"software_manifest,omitempty"`
	SoftwareHub      *softwareHubConfig `json:"software_hub,omitempty"`
	// Providers registers additional compute backends by name. "ctyun" always
	// resolves to Cloud, so an existing single-provider file keeps working and
	// every rental written before the provider field stays on ctyun.
	Providers          map[string]json.RawMessage `json:"providers,omitempty"`
	Accounts           []int64                    `json:"accounts"`
	AllAccounts        bool                       `json:"all_accounts,omitempty"`
	MaxMachines        int                        `json:"max_machines"`
	MaxDurationSeconds int                        `json:"max_duration_seconds"`
	GraceSeconds       int                        `json:"grace_seconds"`
}

type ECSRentalHandler struct {
	store store.ECSRentalStore
	// cloud is the default backend: catalog and quote always use it, and so does
	// every machine whose provider field is empty.
	cloud    ecsCloud
	clouds   map[string]ecsCloud
	codec    *botModelSecretCodec
	cfg      ecsRentalConfig
	sshReady func(context.Context, string, string, string) error
	// commandRunner runs agent commands on a delivered rental. It stays nil in
	// production and falls back to the bastion-aware SSH runner.
	commandRunner rentalCommandRunner
	jobStorage    UploadStorage
	links         *chatLinks
	metrics       *transferMetrics
	jobStream     jobFileStream
}

// cloudFor resolves the backend that serves a machine's provider. An empty name
// means the configured default, which is what every rental written before the
// provider field uses.
func (h *ECSRentalHandler) cloudFor(provider string) ecsCloud {
	if provider == "" {
		return h.cloud
	}
	if backend, ok := h.clouds[provider]; ok {
		return backend
	}
	log.Printf("ECS rental unknown provider %q, using the default backend", provider)
	return h.cloud
}

// backendFor resolves a provider named by a caller. Unlike cloudFor it never
// falls back to the default backend: a request that asks for another cloud
// must either reach that cloud or fail, never silently land on ctyun.
func (h *ECSRentalHandler) backendFor(provider string) (ecsCloud, error) {
	name := strings.TrimSpace(provider)
	if name == "" {
		return h.cloud, nil
	}
	if backend, ok := h.clouds[name]; ok {
		return backend, nil
	}
	return nil, fmt.Errorf("未知的 provider %q", name)
}

func NewECSRentalHandlerFromEnv(st store.ECSRentalStore) (*ECSRentalHandler, error) {
	path := strings.TrimSpace(os.Getenv("CATSCOMPANY_ECS_RENTAL_CONFIG_FILE"))
	if path == "" {
		return nil, nil
	}
	if st == nil {
		return nil, errors.New("ECS rental requires a PostgreSQL rental store")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var cfg ecsRentalConfig
	d := json.NewDecoder(io.LimitReader(f, 64<<10))
	d.DisallowUnknownFields()
	if err := d.Decode(&cfg); err != nil {
		return nil, fmt.Errorf("decode ECS rental config: %w", err)
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return nil, errors.New("trailing ECS rental configuration data")
	}
	if cfg.SoftwareHub != nil && !cfg.SoftwareHub.enabled() {
		return nil, errors.New("invalid ECS software hub configuration")
	}
	if cfg.MaxMachines < 1 || cfg.MaxMachines > 32 || cfg.MaxDurationSeconds < 60 || cfg.MaxDurationSeconds > 86400 || cfg.GraceSeconds < 0 || cfg.GraceSeconds > 1800 {
		return nil, errors.New("invalid ECS rental machine, duration or grace limit")
	}
	for _, uid := range cfg.Accounts {
		if uid <= 0 {
			return nil, errors.New("invalid ECS rental account")
		}
	}
	if (cfg.AllAccounts || len(cfg.Accounts) > 0) && (strings.TrimSpace(os.Getenv("CTYUN_AK")) == "" || strings.TrimSpace(os.Getenv("CTYUN_SK")) == "") {
		return nil, errors.New("ECS rental creation requires CTYUN_AK and CTYUN_SK")
	}
	if cfg.Cloud.CLIPath == "" {
		if cli, err := exec.LookPath("ctyun-rental-cli"); err == nil {
			cfg.Cloud.CLIPath = cli
		}
	}
	client, err := ctyunrental.New(cfg.Cloud)
	if err != nil {
		return nil, err
	}
	codec, err := newBotModelSecretCodecFromEnv()
	if err != nil {
		return nil, err
	}
	backends := map[string]ecsCloud{"ctyun": client}
	for name, raw := range cfg.Providers {
		switch name {
		case "ctyun":
			// The default backend is always registered, so this entry only
			// documents intent.
		case "aliyun":
			var aliyunCfg aliyunrental.Config
			if len(raw) != 0 {
				if err := json.Unmarshal(raw, &aliyunCfg); err != nil {
					return nil, fmt.Errorf("ECS rental provider %q: %w", name, err)
				}
			}
			ak := strings.TrimSpace(os.Getenv("ALIYUN_ACCESS_KEY_ID"))
			sk := strings.TrimSpace(os.Getenv("ALIYUN_ACCESS_KEY_SECRET"))
			if ak == "" || sk == "" {
				return nil, errors.New("ECS rental provider \"aliyun\" requires ALIYUN_ACCESS_KEY_ID and ALIYUN_ACCESS_KEY_SECRET")
			}
			backend, err := aliyunrental.New(aliyunCfg, ak, sk)
			if err != nil {
				return nil, fmt.Errorf("ECS rental provider %q: %w", name, err)
			}
			backends[name] = backend
		default:
			// A configuration that names an unimplemented backend must fail at
			// startup instead of routing to nothing.
			return nil, fmt.Errorf("ECS rental provider %q is not supported", name)
		}
	}
	return &ECSRentalHandler{store: st, cloud: client, clouds: backends, codec: codec, cfg: cfg, sshReady: probeRentalSSH}, nil
}

func (h *ECSRentalHandler) allowed(uid int64) bool {
	return h != nil && uid > 0 && (h.cfg.AllAccounts || slices.Contains(h.cfg.Accounts, uid))
}

type ecsRentalRequest struct {
	Machines     []ecsRentalMachineSpec `json:"machines"`
	AllowPartial bool                   `json:"allow_partial,omitempty"`
}

type ecsRentalMachineSpec struct {
	ctyunrental.Spec
	// Provider selects the backend for this machine. Empty means the default
	// backend, which keeps every existing caller on ctyun.
	Provider        string `json:"provider,omitempty"`
	DurationSeconds int    `json:"duration_seconds"`
	EgressBudgetGB  int64  `json:"egress_budget_gb"`
	// RemindBeforeSeconds asks the platform to wake the renter this many
	// seconds before the approved term ends, so a long task can save its
	// results or renew instead of being cut off silently.
	RemindBeforeSeconds int `json:"remind_before_expiry_seconds,omitempty"`
}

type ecsRentalMachine struct {
	Spec     ecsRentalMachineSpec `json:"spec"`
	Hardware *rental.Hardware     `json:"hardware,omitempty"`
	Price    ctyunrental.Price    `json:"price"`
	MaxUnits int64                `json:"max_units"`
	Name     string               `json:"name"`
	// Provider selects the compute backend. Empty means the configured default,
	// which keeps every rental written before this field on the ctyun client.
	Provider         string              `json:"provider,omitempty"`
	CreateToken      string              `json:"create_token"`
	ReleaseToken     string              `json:"release_token"`
	Ciphertext       string              `json:"ciphertext,omitempty"`
	State            string              `json:"state"`
	Order            ctyunrental.Order   `json:"order"`
	Cloud            ctyunrental.Machine `json:"cloud"`
	HostKey          string              `json:"host_key,omitempty"`
	NextCheck        time.Time           `json:"next_check"`
	StartedAt        time.Time           `json:"started_at"`
	ReadyAt          time.Time           `json:"ready_at"`
	DueAt            time.Time           `json:"due_at"`
	TermRevision     int64               `json:"term_revision,omitempty"`
	HardDeadline     time.Time           `json:"hard_deadline"`
	ReleasedAt       time.Time           `json:"released_at"`
	CreateUncertain  bool                `json:"create_uncertain,omitempty"`
	CleanupNext      bool                `json:"cleanup_next,omitempty"`
	LastTrafficBytes int64               `json:"last_traffic_bytes,omitempty"`
	TrafficThrough   time.Time           `json:"traffic_through,omitzero"`
	TrafficVerified  bool                `json:"traffic_verified,omitempty"`
	Reminded         bool                `json:"reminded,omitempty"`
	EarlyReminded    bool                `json:"early_reminded,omitempty"`
	RemindAt         time.Time           `json:"remind_at,omitzero"`
	Delivered        bool                `json:"delivered,omitempty"`
	Billed           bool                `json:"billed,omitempty"`
	ChargedUnits     int64               `json:"charged_units,omitempty"`
	Problem          string              `json:"problem,omitempty"`
	ProblemCode      string              `json:"problem_code,omitempty"`
	ReviewSince      time.Time           `json:"review_since,omitzero"`
	ReviewReason     string              `json:"review_reason,omitempty"`

	TrafficIncomplete  bool  `json:"traffic_incomplete,omitempty"`
	TrafficBudgetBytes int64 `json:"traffic_budget_bytes,omitempty"`
	trafficEnabled     *bool

	ReleaseTrafficChecked bool `json:"release_traffic_checked,omitempty"`
	// BillSource is "cloud" when ChargedUnits came from the provider bill, and
	// "quote" when that bill was not published yet and the quote was used.
	BillSource string `json:"bill_source,omitempty"`
}

type ecsRentalDocument struct {
	AllowPartial bool               `json:"allow_partial"`
	GraceSeconds int                `json:"grace_seconds"`
	Abort        bool               `json:"abort,omitempty"`
	Machines     []ecsRentalMachine `json:"machines"`
}

type ecsRentalArgs struct {
	ecsJobArgs
	SoftwareID     string `json:"software_id,omitempty"`
	SoftwareSource string `json:"software_source,omitempty"`
	softwareResolveArgs
	Provider          string          `json:"provider,omitempty"`
	Action            string          `json:"action"`
	Rental            json.RawMessage `json:"rental"`
	QuoteID           string          `json:"quote_id"`
	MaxUnits          int64           `json:"max_units"`
	MachineIndex      *int            `json:"machine_index"`
	BotUID            int64           `json:"bot_uid"`
	Command           string          `json:"command"`
	TimeoutSeconds    int             `json:"timeout_seconds"`
	StdinBase64       string          `json:"stdin_base64"`
	Path              string          `json:"path"`
	ContentBase64     string          `json:"content_base64"`
	MaxBytes          int             `json:"max_bytes"`
	TermRevision      int64           `json:"term_revision"`
	AdditionalSeconds int             `json:"additional_seconds"`
	RemainingSeconds  int             `json:"remaining_seconds"`
	CatalogQuery      ecsCatalogQuery `json:"catalog_query"`
	StockQuery        ecsStockQuery   `json:"stock_query"`
}

func publicECSRentalQuoteError(err error) string {
	if err == nil {
		return "compute_rental_unavailable"
	}
	message := err.Error()
	if message == "compute_rental_unavailable" || strings.HasPrefix(message, "invalid_compute_rental: ") {
		return message
	}
	return "compute_rental_unavailable"
}

func (h *ECSRentalHandler) call(ctx context.Context, uid, botUID int64, args ecsRentalArgs) (*mcp.CallToolResult, any, error) {
	if !h.allowed(uid) {
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	args.QuoteID = strings.TrimSpace(args.QuoteID)
	now := time.Now().UTC()
	switch args.Action {
	case "software_resolve":
		return h.resolveSoftware(ctx, uid, args.softwareResolveArgs)
	case "software_catalog":
		return h.softwareCatalog()
	case "catalog":
		return h.publicECSCatalog(ctx, args, now)
	case "stock":
		return h.publicECSStock(ctx, args)
	case "preview", "quote":
		var request ecsRentalRequest
		decoder := json.NewDecoder(strings.NewReader(string(args.Rental)))
		decoder.DisallowUnknownFields()
		if len(args.Rental) > 32<<10 || decoder.Decode(&request) != nil || decoder.Decode(new(any)) != io.EOF {
			return serviceToolError("invalid_compute_rental: rental.machines 必须是租机配置列表"), nil, nil
		}
		for i := range request.Machines {
			if strings.TrimSpace(request.Machines[i].Provider) == "" {
				request.Machines[i].Provider = strings.TrimSpace(args.Provider)
			}
		}
		rental, doc, err := h.quote(ctx, uid, botUID, request, now)
		if err != nil {
			return serviceToolError(publicECSRentalQuoteError(err)), nil, nil
		}
		if args.Action == "preview" {
			rental.ID = ""
			return computeTaskResult(rentalView(rental, doc, now), "云主机预占试算，不扣费、不锁库存。"+h.softwarePrepHint()+"核实输入和依赖可用性，按工作量估算峰值内存、磁盘和传输、安装、计算、回传所需时间，留出余量。缺依据先做小规模验证。准备好交给用户确认时再 quote。"+trafficNotice(doc, now))
		}
		if err := h.store.CreateECSRentalQuote(ctx, rental); err != nil {
			return serviceToolError("compute_rental_unavailable"), nil, nil
		}
		return ecsQuoteResult(rental, doc, time.Now().UTC())
	}
	if !ecsRentalID.MatchString(args.QuoteID) {
		return serviceToolError("compute_task_not_found"), nil, nil
	}
	var rental *store.ECSRental
	var err error
	switch args.Action {
	case "confirm":
		rental, err = h.store.ConfirmECSRental(ctx, uid, args.QuoteID, args.MaxUnits, now)
	case "release":
		rental, err = h.store.RequestECSRentalRelease(ctx, uid, args.QuoteID, args.MachineIndex, now)
	case "exec_status", "exec_logs", "collect", "list_artifacts", "get_artifact":
		rental, err = h.store.GetECSRental(ctx, uid, args.QuoteID)
	case "status", "bill_evidence", "credentials", "exec", "put_file", "get_file", "extend", "shorten", "software_fetch":
		rental, err = h.store.GetECSRental(ctx, uid, args.QuoteID)
	default:
		return serviceToolError("compute_action_required"), nil, nil
	}
	switch {
	case errors.Is(err, store.ErrComputeTaskNotFound), err == nil && rental == nil:
		if args.Action == "status" || args.Action == "confirm" {
			return serviceToolError("compute_task_not_found: " + ecsQuoteMissingHint), nil, nil
		}
		return serviceToolError("compute_task_not_found"), nil, nil
	case errors.Is(err, store.ErrComputeQuoteExpired):
		return serviceToolError("compute_quote_expired: " + ecsQuoteExpiredHint), nil, nil
	case errors.Is(err, store.ErrModelCreditInsufficient):
		return serviceToolError("compute_credit_insufficient"), nil, nil
	case errors.Is(err, store.ErrECSJobReleaseBlocked):
		return serviceToolError(ecsJobReleaseBlockedMessage(err)), nil, nil
	case errors.Is(err, store.ErrComputeTaskConflict):
		if args.Action == "release" {
			return serviceToolError("invalid_compute_rental: release 需要已确认租约，machine_index 必须在机器列表范围内"), nil, nil
		}
		return serviceToolError("compute_quote_mismatch"), nil, nil
	case err != nil:
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	var doc ecsRentalDocument
	if json.Unmarshal(rental.Document, &doc) != nil {
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	h.refreshTrafficConfig(doc)
	if args.Action == "bill_evidence" {
		return h.publicECSBillEvidence(ctx, *rental, doc, args.MachineIndex)
	}
	if args.Action == "extend" || args.Action == "shorten" {
		return h.adjustTerm(ctx, *rental, doc, args, now)
	}
	switch args.Action {
	case "exec_status", "exec_logs", "collect", "list_artifacts", "get_artifact":
		return h.callJob(ctx, *rental, doc, args, now)
	case "software_fetch":
		return h.fetchSoftware(ctx, uid, *rental, doc, args)
	case "exec":
		// Normalize before callJob computes its digest so a retry with an
		// explicit background=true still refers to the same command.
		if len(args.Files)+len(args.Dirs) > 0 {
			args.Background = true
		}
		if args.Background || args.JobID != "" {
			return h.callJob(ctx, *rental, doc, args, now)
		}
		return h.execCommand(ctx, *rental, doc, args, now)
	}
	if args.Action == "put_file" {
		return h.putFileCommand(ctx, *rental, doc, args, now)
	}
	if args.Action == "get_file" {
		return h.getFileCommand(ctx, *rental, doc, args, now)
	}
	if args.Action == "credentials" {
		return h.credentials(*rental, doc, args.MachineIndex, now)
	}
	if rental.State == store.ECSRentalQuoted {
		return ecsQuoteResult(*rental, doc, time.Now().UTC())
	}
	message := "云主机租用状态：" + rental.State
	if rental.State == store.ECSRentalProvisioning {
		message += "。" + ecsWaitForReady
	}
	return computeTaskResult(rentalView(*rental, doc, now), message+trafficNotice(doc, now))
}

func ecsQuoteResult(r store.ECSRental, doc ecsRentalDocument, now time.Time) (*mcp.CallToolResult, any, error) {
	view := rentalView(r, doc, now)
	if view["quote_expired"] == true {
		view["next_action"] = "quote"
		return computeTaskResult(view, ecsQuoteExpiredHint)
	}
	return computeTaskResult(view, fmt.Sprintf("云主机 %d 台，最高预占 %s 积分（含开通窗口、租期、宽限和流量预算，不等于实扣）。按服务器时间报价尚有效，剩余约 %d 秒。报价不锁库存，到期时间仅限确认报价，不是机器租期。立即展示配置、购买模式、估算依据和到期时间；有延迟先查 status，以 quote_expired 为准。只在用户明确同意该报价后确认一次，资源回收后结算。", len(doc.Machines), computeCreditText(r.MaxUnits), view["quote_remaining_seconds"])+trafficNotice(doc, now))
}

func ecsRandomHex(size int) (string, error) {
	b := make([]byte, size)
	_, err := rand.Read(b)
	return hex.EncodeToString(b), err
}

func (h *ECSRentalHandler) quote(ctx context.Context, uid, botUID int64, request ecsRentalRequest, now time.Time) (store.ECSRental, ecsRentalDocument, error) {
	started := time.Now()
	doc := ecsRentalDocument{AllowPartial: request.AllowPartial, GraceSeconds: h.cfg.GraceSeconds}
	var rental store.ECSRental
	if len(request.Machines) < 1 || len(request.Machines) > h.cfg.MaxMachines {
		return rental, doc, fmt.Errorf("invalid_compute_rental: 请输入 1 至 %d 台机器", h.cfg.MaxMachines)
	}
	for i := range request.Machines {
		spec := &request.Machines[i]
		mode, err := normalizeECSPurchaseMode(spec.Provider, spec.PurchaseMode)
		if err != nil {
			return rental, doc, fmt.Errorf("invalid_compute_rental: machines[%d] %w", i, err)
		}
		spec.PurchaseMode = mode
		if spec.DurationSeconds < 60 || spec.DurationSeconds > h.cfg.MaxDurationSeconds || spec.EgressBudgetGB < 1 || spec.EgressBudgetGB > 10000 || spec.BandwidthMbps < 1 || spec.BandwidthMbps > 300 {
			return rental, doc, fmt.Errorf("invalid_compute_rental: machines[%d] 的时长、流量预算或带宽超出范围", i)
		}
		if spec.RemindBeforeSeconds < 0 || spec.RemindBeforeSeconds > spec.DurationSeconds-60 {
			return rental, doc, fmt.Errorf("invalid_compute_rental: machines[%d] 的提前提醒秒数必须在 0 到时长减 60 秒之间", i)
		}
	}
	id, err := ecsRandomHex(16)
	if err != nil {
		return rental, doc, errors.New("compute_rental_unavailable")
	}
	rental = store.ECSRental{ID: "ecs_" + id, UID: uid, NotifyBotUID: botUID, MachineCount: len(request.Machines), State: store.ECSRentalQuoted}
	for i, spec := range request.Machines {
		backend, err := h.backendFor(spec.Provider)
		if err != nil {
			return rental, doc, fmt.Errorf("invalid_compute_rental: machines[%d] %w", i, err)
		}
		price, err := backend.Quote(ctx, spec.Spec)
		if err != nil {
			if errors.Is(err, ctyunrental.ErrArchitectureMismatch) {
				return rental, doc, fmt.Errorf("invalid_compute_rental: machines[%d] 的规格 CPU 架构与当前镜像不匹配（镜像只支持 x86），请选 cpu_info 为 x86 的规格", i)
			}
			return rental, doc, fmt.Errorf("invalid_compute_rental: machines[%d] 规格或价格当前不可用", i)
		}
		// Include the full approved term, grace and setup window in the maximum.
		seconds := int64(spec.DurationSeconds + h.cfg.GraceSeconds + int(ecsProvisionTTL/time.Second))
		if price.HourlyUnits <= 0 || !validECSEgressPrice(price) || price.HourlyUnits > (math.MaxInt64-3599)/seconds || price.TrafficUnitsPerGB > math.MaxInt64/spec.EgressBudgetGB {
			return rental, doc, errors.New("compute_rental_unavailable")
		}
		compute := (price.HourlyUnits*seconds + 3599) / 3600
		traffic := price.TrafficUnitsPerGB * spec.EgressBudgetGB
		if math.MaxInt64-compute < traffic || math.MaxInt64-rental.MaxUnits < compute+traffic || rental.MaxUnits+compute+traffic > maxComputeJSONInteger {
			return rental, doc, errors.New("invalid_compute_rental: 报价超出可支持的积分范围")
		}
		name := fmt.Sprintf("cats-rent-%s-%02d", id, i+1)
		createToken, err := ecsRandomHex(16)
		if err != nil {
			return rental, doc, errors.New("compute_rental_unavailable")
		}
		releaseToken, err := ecsRandomHex(16)
		if err != nil {
			return rental, doc, errors.New("compute_rental_unavailable")
		}
		provider := strings.TrimSpace(spec.Provider)
		doc.Machines = append(doc.Machines, ecsRentalMachine{Spec: spec, Price: price, MaxUnits: compute + traffic, Name: name, Provider: provider, CreateToken: createToken, ReleaseToken: releaseToken, State: "planned"})
		rental.MaxUnits += compute + traffic
	}
	h.snapshotHardware(ctx, doc.Machines)
	h.refreshTrafficConfig(doc)
	rental.CreatedAt = now.Add(time.Since(started))
	rental.ExpiresAt = rental.CreatedAt.Add(ecsQuoteTTL)
	rental.Document, err = json.Marshal(doc)
	return rental, doc, err
}

// Hardware is optional display metadata, never a pricing input. Resolve each
// provider's exact names once, and keep the snapshot for subsequent status calls.
func (h *ECSRentalHandler) snapshotHardware(ctx context.Context, machines []ecsRentalMachine) {
	type source interface {
		QuoteHardware(context.Context, []string) map[string]rental.Hardware
	}
	groups := make(map[string][]string)
	for _, m := range machines {
		name := m.Spec.FlavorName
		if name != "" && !slices.Contains(groups[m.Provider], name) {
			groups[m.Provider] = append(groups[m.Provider], name)
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	for provider, names := range groups {
		backend, err := h.backendFor(provider)
		src, ok := backend.(source)
		if err != nil || !ok {
			continue
		}
		byName := src.QuoteHardware(ctx, names)
		for i, m := range machines {
			if hw, found := byName[m.Spec.FlavorName]; m.Provider == provider && found {
				machines[i].Hardware = &hw
			}
		}
	}
}

func rentalView(r store.ECSRental, doc ecsRentalDocument, now time.Time) map[string]any {
	machines := make([]map[string]any, 0, len(doc.Machines))
	terminal := r.State == store.ECSRentalSettled || r.State == store.ECSRentalFailed
	estimates, estimatedUnits := 0, int64(0)
	var reserve ecsRentalReserveBreakdown
	completeBreakdown := r.State == store.ECSRentalQuoted && len(doc.Machines) > 0
	for i, m := range doc.Machines {
		v := map[string]any{"index": i, "spec": m.Spec, "state": m.State, "max_units": m.MaxUnits, "hourly_units": m.Price.HourlyUnits, "traffic_units_per_gb": m.Price.TrafficUnitsPerGB}
		if m.Delivered {
			v["term_revision"] = m.TermRevision
		}
		if m.Hardware != nil {
			v["hardware"] = m.Hardware
		}
		if m.Price.SharedNAT {
			v["egress_billing"] = "shared_nat"
		}
		if m.BillSource != "" {
			v["bill_source"] = m.BillSource
		}
		if r.State == store.ECSRentalQuoted {
			if parts, ok := ecsQuotedReserveBreakdown(m, doc.GraceSeconds); ok {
				v["reserve_breakdown"] = parts
				reserve.RentalUnits += parts.RentalUnits
				reserve.StartupUnits += parts.StartupUnits
				reserve.GraceUnits += parts.GraceUnits
				reserve.EgressUnits += parts.EgressUnits
			} else {
				completeBreakdown = false
			}
		}
		if !m.ReadyAt.IsZero() {
			v["ready_at"], v["due_at"], v["hard_deadline"] = m.ReadyAt, m.DueAt, m.HardDeadline
			if !r.ConfirmedAt.IsZero() {
				v["startup_elapsed_seconds"] = int(max(0, m.ReadyAt.Sub(r.ConfirmedAt)) / time.Second)
			}
		}
		if !m.RemindAt.IsZero() {
			v["remind_at"] = m.RemindAt
		}
		if r.ReleaseMask&(1<<i) != 0 {
			v["release_requested"] = true
		}
		if status, notice := m.trafficStatus(now); status != "" {
			v["egress_metering"], v["egress_notice"] = status, notice
			v["egress_budget_enforced"] = status == "monitoring"
			if m.TrafficBudgetBytes > m.billableTrafficBytes() {
				v["egress_budget_observed_bytes"] = m.TrafficBudgetBytes
			}
		}
		trafficObserved := m.verifiedTraffic()
		if trafficObserved {
			v["observed_egress_bytes"] = m.LastTrafficBytes
			v["egress_observed_through"] = m.TrafficThrough
		}
		if !terminal {
			if compute, egress, total, ok := m.quotedUsage(now); ok {
				v["estimated_compute_units"] = compute
				if trafficObserved {
					v["estimated_egress_units"], v["estimated_units"] = egress, total
					estimatedUnits += total
					estimates++
				}
			}
		}
		if m.Problem != "" {
			v["problem"] = m.Problem
		}
		if m.ProblemCode != "" {
			v["problem_code"] = m.ProblemCode
		}
		if !m.ReviewSince.IsZero() {
			v["review_since"], v["review_reason"] = m.ReviewSince, m.ReviewReason
		}
		if m.Billed {
			v["charged_units"] = m.ChargedUnits
		}
		machines = append(machines, v)
	}
	out := map[string]any{"mode": "ecs", "state": r.State, "max_units": r.MaxUnits, "units_per_credit": store.ModelCreditUnitsPerCredit, "machines": machines, "allow_partial": doc.AllowPartial, "grace_seconds": doc.GraceSeconds}
	if completeBreakdown && reserve.total() == r.MaxUnits {
		out["reserve_breakdown"] = reserve
	}
	if r.State == store.ECSRentalQuoted || r.State == store.ECSRentalProvisioning {
		out["startup"] = ecsRentalStartupWindow(r.ConfirmedAt, now)
	}
	if r.ID != "" {
		out["quote_id"], out["quote_expires_at"] = r.ID, r.ExpiresAt
		if r.State == store.ECSRentalQuoted {
			// Use the same precision and exclusive deadline as ConfirmECSRental.
			at := now.UTC().Truncate(time.Microsecond)
			expires := r.ExpiresAt.UTC().Truncate(time.Microsecond)
			left := max(time.Duration(0), expires.Sub(at))
			out["server_time"] = at
			out["quote_expires_at"] = expires
			out["quote_expired"] = !at.Before(expires)
			out["quote_remaining_seconds"] = int64(math.Ceil(left.Seconds()))
		}
	}
	if terminal {
		out["charged_units"], out["released_units"] = r.ChargedUnits, r.MaxUnits-r.ChargedUnits
	} else if estimates > 0 && estimates == len(machines) {
		out["estimated_units"] = estimatedUnits
	}
	return out
}

type ecsRentalReserveBreakdown struct {
	RentalUnits  int64 `json:"rental_units"`
	StartupUnits int64 `json:"startup_units"`
	GraceUnits   int64 `json:"grace_units"`
	EgressUnits  int64 `json:"egress_units"`
}

func (b ecsRentalReserveBreakdown) total() int64 {
	return b.RentalUnits + b.StartupUnits + b.GraceUnits + b.EgressUnits
}

func ecsQuotedReserveBreakdown(m ecsRentalMachine, graceSeconds int) (ecsRentalReserveBreakdown, bool) {
	term, startup, grace := int64(m.Spec.DurationSeconds), int64(ecsProvisionTTL/time.Second), int64(graceSeconds)
	if term <= 0 || grace < 0 || term > math.MaxInt64-startup-grace || m.Spec.EgressBudgetGB <= 0 || m.Price.HourlyUnits <= 0 || !validECSEgressPrice(m.Price) {
		return ecsRentalReserveBreakdown{}, false
	}
	// Take differences of cumulative ceilings so partitioning never adds units
	// to the single rounded compute amount in the original quote.
	rent := estimatedRentalUnits(term, m.Price.HourlyUnits, 3600)
	withStartup := estimatedRentalUnits(term+startup, m.Price.HourlyUnits, 3600)
	compute := estimatedRentalUnits(term+startup+grace, m.Price.HourlyUnits, 3600)
	parts := ecsRentalReserveBreakdown{
		RentalUnits: rent, StartupUnits: withStartup - rent, GraceUnits: compute - withStartup,
		EgressUnits: estimatedRentalUnits(m.Spec.EgressBudgetGB, m.Price.TrafficUnitsPerGB, 1),
	}
	// A historical quote may have used different pricing rules. Do not present
	// derived amounts that cannot reconcile to its original approved maximum.
	return parts, m.MaxUnits <= maxComputeJSONInteger && parts.total() == m.MaxUnits
}

func estimatedRentalUnits(quantity, rate, divisor int64) int64 {
	var units big.Int
	units.Mul(big.NewInt(quantity), big.NewInt(rate))
	units.Add(&units, big.NewInt(divisor-1))
	units.Quo(&units, big.NewInt(divisor))
	if !units.IsInt64() {
		return maxComputeJSONInteger
	}
	return min(units.Int64(), maxComputeJSONInteger)
}

func (h *ECSRentalHandler) credentials(r store.ECSRental, doc ecsRentalDocument, index *int, now time.Time) (*mcp.CallToolResult, any, error) {
	if index != nil && (*index < 0 || *index >= len(doc.Machines)) {
		return serviceToolError("invalid_compute_rental: machine_index 超出范围"), nil, nil
	}
	machines := make([]map[string]any, 0, len(doc.Machines))
	for i, m := range doc.Machines {
		if index != nil && *index != i || !m.Delivered || m.State != "ready" || !now.Before(m.HardDeadline) || (r.ReleaseMask&(1<<i)) != 0 {
			continue
		}
		secret, err := h.machineSecret(r.UID, m)
		if err != nil {
			return serviceToolError("compute_rental_credentials_unavailable"), nil, nil
		}
		if m.Cloud.Internal {
			// The renter cannot reach a private-only machine. Hand back a usable
			// route instead of a password that has no network path.
			machines = append(machines, map[string]any{"index": i, "internal": true, "access": "exec", "hard_deadline": m.HardDeadline})
			continue
		}
		machines = append(machines, map[string]any{"index": i, "ip": m.Cloud.IP, "port": 22, "username": "root", "password": secret.Password, "ssh_host_key": m.HostKey, "hard_deadline": m.HardDeadline})
	}
	if len(machines) == 0 {
		return serviceToolError("compute_rental_not_ready"), nil, nil
	}
	return computeTaskResult(map[string]any{"mode": "ecs", "machines": machines}, "以下连接凭证仅用于已确认的临时租机。请勿在公共消息、日志或结果中转发密码。标记 internal 的机器没有公网地址，请改用 action=exec 在这些机器上执行命令。")
}

type ecsMachineSecret struct {
	Name           string
	Password       string
	HostPrivateKey string
}

func ecsRentalPassword() (string, error) {
	for {
		random, err := ecsRandomHex(11)
		if err != nil {
			return "", err
		}
		password := "R7!q" + random
		if !hasRentalPasswordRun(password) {
			return password, nil
		}
	}
}

func hasRentalPasswordRun(password string) bool {
	password = strings.ToLower(password)
	for i := 2; i < len(password); i++ {
		first := int(password[i-1]) - int(password[i-2])
		second := int(password[i]) - int(password[i-1])
		if first == second && first >= -1 && first <= 1 {
			return true
		}
	}
	return false
}

func (h *ECSRentalHandler) prepareMachine(uid int64, machine *ecsRentalMachine) error {
	password, err := ecsRentalPassword()
	if err != nil {
		return err
	}
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	key, err := ssh.NewPublicKey(public)
	if err != nil {
		return err
	}
	privateBlock, err := ssh.MarshalPrivateKey(private, machine.Name)
	if err != nil {
		return err
	}
	plain, err := json.Marshal(ecsMachineSecret{Name: machine.Name, Password: password, HostPrivateKey: string(pem.EncodeToMemory(privateBlock))})
	if err != nil {
		return err
	}
	machine.Ciphertext, err = h.codec.encrypt(uid, plain)
	machine.HostKey = ssh.FingerprintSHA256(key)
	return err
}

func (h *ECSRentalHandler) machineSecret(uid int64, machine ecsRentalMachine) (ecsMachineSecret, error) {
	var secret ecsMachineSecret
	plain, err := h.codec.decrypt(uid, machine.Ciphertext)
	if err != nil {
		return secret, err
	}
	if json.Unmarshal(plain, &secret) != nil || secret.Name != machine.Name || secret.Password == "" || secret.HostPrivateKey == "" {
		return ecsMachineSecret{}, errors.New("ECS credential does not match machine")
	}
	return secret, nil
}

func addECSRentalInputSchema(schema map[string]any, cfg ecsRentalConfig) {
	properties := schema["properties"].(map[string]any)
	properties["mode"] = map[string]any{"type": "string", "enum": []string{"slurm", "ecs"}, "description": "slurm 提交 Slurm 作业，ecs 租用按量云主机。缺省时使用 Slurm。"}
	properties["action"] = map[string]any{"type": "string", "enum": []string{"catalog", "stock", "preview", "quote", "confirm", "status", "bill_evidence", "release", "credentials", "exec", "put_file", "get_file", "extend", "shorten"}, "description": "目录、库存提示、试算、正式报价、确认、租机管理和只读账单对账。"}
	properties["quote_id"] = map[string]any{"type": "string", "description": "正式报价编号。Slurm 使用 hpc_ 前缀，按量云主机使用 ecs_ 前缀。"}
	properties["machine_index"] = map[string]any{"type": "integer", "minimum": 0, "maximum": cfg.MaxMachines - 1, "description": "按量云主机 release、credentials、exec、put_file 或 get_file 可选，机器下标从 0 开始。省略时作用于整单；有多台时必须指定。"}
	properties["command"] = map[string]any{"type": "string", "maxLength": 8192, "description": "exec 使用。在机器上执行的非交互 shell 命令，无 TTY、最多 8192 字节。同步执行仅返回截断的 stdout/stderr（16KB/8KB），不归档文件。"}
	properties["stdin_base64"] = map[string]any{"type": "string", "description": "exec 可选。作为标准输入喂给命令的内容（base64），最多 4MB，用于 cat > 文件、解包等。"}
	properties["timeout_seconds"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 120, "description": "exec、put_file、get_file 使用。最长执行秒数，缺省 30，上限 120。"}
	properties["path"] = map[string]any{"type": "string", "description": "put_file 或 get_file 使用。机器上的绝对路径，只允许字母、数字和 / . _ - + @ ~，不含 .. 和 //。"}
	properties["content_base64"] = map[string]any{"type": "string", "description": "put_file 使用。文件内容的 base64，单次最多 4MB；更大的文件分块写入或在机器上下载。"}
	properties["max_bytes"] = map[string]any{"type": "integer", "minimum": 1, "maximum": 1048576, "description": "get_file 使用。最多读回多少字节，缺省 262144，上限 1MB。"}
	properties["term_revision"] = map[string]any{"type": "integer", "minimum": 0, "maximum": maxComputeJSONInteger, "description": "extend 和 shorten 使用。传本次授权所依据的 status 对应机器的 term_revision（首次为 0）。重试必须复用原版本，响应不明先查 status；勿自动换用新版本再次调期。"}
	properties["additional_seconds"] = map[string]any{"type": "integer", "minimum": 60, "maximum": cfg.MaxDurationSeconds, "description": "extend 使用。往后延长多少秒，按同一小时费率追加预占。"}
	properties["remaining_seconds"] = map[string]any{"type": "integer", "minimum": 60, "description": "shorten 使用。缩短后还剩多少秒；必须小于当前剩余时间，未用的预占结算时退回。要直接结束用 release。"}
	addJobSchema(properties)
	if cfg.SoftwareManifest != "" || cfg.SoftwareHub.enabled() {
		action := properties["action"].(map[string]any)
		action["enum"] = append(action["enum"].([]string), "software_catalog", "software_fetch")
		properties["software_id"] = map[string]any{"type": "string", "maxLength": 160, "description": "software_fetch 必填，复制 software_catalog 的完整 software_id；同时传 quote_id，多台须指定 machine_index。"}
		properties["software_source"] = map[string]any{"type": "string", "enum": []string{"internal", "mirrors"}, "description": "仅 software_fetch：默认 internal 限同地域内网；仅在允许联网且该包 mirror_count>0 时显式传 mirrors 使用受信公网镜像，须传 machine_index。不接受 URL。可选 timeout_seconds 10–120，缺省 120。"}
		if cfg.SoftwareHub.enabled() {
			cfg.SoftwareHub.addSchema(properties)
		}
	}
	diskProperties := map[string]any{
		"type": map[string]any{"type": "string", "description": "目录中的盘型"},
		"gib":  map[string]any{"type": "integer", "minimum": 1},
	}
	properties["provider"] = map[string]any{"type": "string", "description": "ECS 的目录厂商（例如 aliyun 或 ctyun），也作为 preview/quote 未指定逐台 provider 时的默认厂商。"}
	addECSCatalogSchema(properties)
	machineProperties := map[string]any{
		"provider":                     map[string]any{"type": "string", "description": "该机器使用的目录厂商；优先于顶层 provider。"},
		"purchase_mode":                map[string]any{"type": "string", "enum": []string{"on_demand", "spot"}, "description": "默认 on_demand（按量），适合需要稳定运行的任务。spot（仅阿里云）可能更便宜，但随时可能被抢占回收，只适合可中断重跑的任务，不自动切回按量。"},
		"flavor":                       map[string]any{"type": "string", "description": "目录中的实例规格"},
		"image_id":                     map[string]any{"type": "string", "description": "目录中的镜像 ID"},
		"disk_type":                    map[string]any{"type": "string", "description": "目录中的系统盘类型。规格给出 disk_type 时必须使用该值，否则从 system_disks 选择。"},
		"disk_gib":                     map[string]any{"type": "integer", "minimum": 1, "description": "系统盘容量 GiB"},
		"data_disks":                   map[string]any{"type": "array", "description": "可选数据盘清单，盘型和容量范围见 catalog。", "items": map[string]any{"type": "object", "additionalProperties": false, "properties": diskProperties, "required": []string{"type", "gib"}}},
		"bandwidth_mbps":               map[string]any{"type": "integer", "minimum": 1, "maximum": 300, "description": "公网峰值 Mbps。按出向流量计费，峰值限制传输速率。"},
		"duration_seconds":             map[string]any{"type": "integer", "minimum": 60, "maximum": cfg.MaxDurationSeconds, "description": "从该机器 ready 开始的预计使用秒数。按量实例通常保留至到期；抢占式实例可能更早被云厂商回收，这个值不是可用时长保证。"},
		"remind_before_expiry_seconds": map[string]any{"type": "integer", "minimum": 0, "maximum": cfg.MaxDurationSeconds - 60, "description": "可选。到期前多少秒主动提醒一次（经通知机器人唤起你），用于在长任务被回收前保存结果或安排续期。缺省 0 表示只在到期时提醒。"},
		"egress_budget_gb":             map[string]any{"type": "integer", "minimum": 1, "maximum": 10000, "description": "出向流量预算 GB。阿里云按预算预占，计量未启用或缺样时无法可靠地自动回收，须向用户说明 egress_notice。采样有延迟，预算不是硬限额。"},
	}
	required := []string{"flavor", "image_id", "disk_type", "disk_gib", "bandwidth_mbps", "duration_seconds", "egress_budget_gb"}
	machine := map[string]any{"type": "object", "additionalProperties": false, "properties": machineProperties, "required": required}
	properties["rental"] = map[string]any{
		"type": "object", "description": "按量云主机 preview 或 quote 使用。先查询 catalog，再按用途、预算和预计使用时间逐台选择规格、镜像、磁盘、公网峰值和出向流量预算。", "additionalProperties": false,
		"required": []string{"machines"}, "properties": map[string]any{
			"machines":      map[string]any{"type": "array", "minItems": 1, "maxItems": cfg.MaxMachines, "items": machine},
			"allow_partial": map[string]any{"type": "boolean", "description": "允许只交付已就绪的机器；缺省时要求全单就绪。"},
		},
	}
	branches := schema["oneOf"].([]any)
	for _, branch := range branches {
		branch.(map[string]any)["properties"].(map[string]any)["mode"] = map[string]any{"const": "slurm"}
	}
	for _, action := range properties["action"].(map[string]any)["enum"].([]string) {
		required := []string{"mode", "action"}
		switch action {
		case "stock":
			required = append(required, "provider", "stock_query")
		case "preview", "quote":
			required = append(required, "rental")
		case "confirm":
			required = append(required, "quote_id", "max_units")
		case "status", "release", "credentials", "bill_evidence":
			required = append(required, "quote_id")
		case "software_resolve":
			required = append(required, "software_repo", "software_name", "software_version", "software_platform")
		case "software_fetch":
			required = append(required, "quote_id", "software_id")
		case "exec":
			required = append(required, "quote_id", "command")
		case "exec_status", "exec_logs", "collect", "list_artifacts":
			required = append(required, "quote_id", "job_id")
		case "get_artifact":
			required = append(required, "quote_id", "job_id", "artifact_id")
		case "put_file":
			required = append(required, "quote_id", "path", "content_base64")
		case "get_file":
			required = append(required, "quote_id", "path")
		case "extend":
			required = append(required, "quote_id", "machine_index", "additional_seconds", "term_revision")
		case "shorten":
			required = append(required, "quote_id", "machine_index", "remaining_seconds", "term_revision")
		}
		branches = append(branches, map[string]any{"properties": map[string]any{"mode": map[string]any{"const": "ecs"}, "action": map[string]any{"const": action}}, "required": required})
	}
	schema["oneOf"] = branches
}

// adjustTerm extends or shortens one delivered machine's approved term.
// Extending reserves the extra credits up front; shortening only moves the
// deadlines, and the unused hold comes back when the rental settles.
func (h *ECSRentalHandler) adjustTerm(ctx context.Context, r store.ECSRental, doc ecsRentalDocument, args ecsRentalArgs, now time.Time) (*mcp.CallToolResult, any, error) {
	if args.MachineIndex == nil {
		return serviceToolError("invalid_compute_rental: 需要用 machine_index 指定要调整的机器"), nil, nil
	}
	index := *args.MachineIndex
	if index < 0 || index >= len(doc.Machines) {
		return serviceToolError("invalid_compute_rental: machine_index 超出范围"), nil, nil
	}
	m := doc.Machines[index]
	if !m.Delivered || m.State != "ready" || r.ReleaseMask&(1<<index) != 0 {
		return serviceToolError("compute_rental_not_ready"), nil, nil
	}
	// Older callers omit the revision, which only authorizes the initial
	// revision. Never refresh it from a later read on a retried request.
	if args.TermRevision != m.TermRevision || args.TermRevision < 0 {
		return serviceToolError("compute_term_changed: 租期版本已变化，本次未调期。请先查 status 核对到期时间和预占，勿自动更换版本重试。"), nil, nil
	}
	remaining := int64(m.DueAt.Sub(now) / time.Second)
	delta := 0
	switch args.Action {
	case "extend":
		delta = args.AdditionalSeconds
		if delta < 60 || delta > h.cfg.MaxDurationSeconds {
			return serviceToolError("invalid_compute_rental: additional_seconds 必须在 60 到时长上限之间"), nil, nil
		}
		if m.Spec.DurationSeconds+delta > h.cfg.MaxDurationSeconds {
			return serviceToolError("invalid_compute_rental: 延长后超过单台时长上限"), nil, nil
		}
	case "shorten":
		if args.RemainingSeconds < 60 {
			return serviceToolError("invalid_compute_rental: remaining_seconds 至少 60 秒"), nil, nil
		}
		if int64(args.RemainingSeconds) >= remaining {
			return serviceToolError("invalid_compute_rental: remaining_seconds 必须小于当前剩余时间，要延长请用 extend"), nil, nil
		}
		delta = args.RemainingSeconds - int(remaining)
	}
	var units int64
	if delta > 0 {
		if m.Price.HourlyUnits <= 0 {
			return serviceToolError("compute_rental_unavailable"), nil, nil
		}
		units = estimatedRentalUnits(int64(delta), m.Price.HourlyUnits, 3600)
		if units <= 0 {
			units = 1
		}
	}
	adjusted, err := h.store.AdjustECSRental(ctx, r.UID, r.ID, index, delta, units, now, args.TermRevision)
	switch {
	case errors.Is(err, store.ErrComputeTaskConflict):
		return serviceToolError("compute_rental_busy: 租期可能已变化或后台正在处理，请先查 status 核对；重试必须复用原 term_revision"), nil, nil
	case errors.Is(err, store.ErrModelCreditInsufficient):
		return serviceToolError("compute_credit_insufficient"), nil, nil
	case err != nil:
		// The store wraps database and credit errors; keep the detail in the
		// operator log and hand the agent a stable code it can act on.
		log.Printf("ECS rental adjust failed: quote_id=%s machine_index=%d action=%s delta_seconds=%d delta_units=%d err=%s",
			r.ID, index, args.Action, delta, units, rentalAdjustErrorText(err))
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	var updated ecsRentalDocument
	if json.Unmarshal(adjusted.Document, &updated) != nil {
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	h.refreshTrafficConfig(updated)
	view := rentalView(*adjusted, updated, now)
	if delta > 0 {
		return computeTaskResult(view, fmt.Sprintf("第 %d 台云主机延长 %d 秒，追加预占 %s 积分，新到期时间 %s。", index+1, delta, computeCreditText(units), updated.Machines[index].DueAt.Format(time.RFC3339)))
	}
	return computeTaskResult(view, fmt.Sprintf("第 %d 台云主机缩短到剩余 %d 秒，新到期时间 %s；未使用的预占会在结算时退回。", index+1, args.RemainingSeconds, updated.Machines[index].DueAt.Format(time.RFC3339)))
}

// rentalAdjustErrorText keeps the operator log useful without leaking a DSN or
// another credential that a driver error may embed, and bounds the line length.
func rentalAdjustErrorText(err error) string {
	text := err.Error()
	if start := strings.Index(text, "://"); start >= 0 {
		if offset := strings.Index(text[start+3:], "@"); offset > 0 {
			text = text[:start+3] + "***@" + text[start+3+offset+1:]
		}
	}
	if len(text) > 300 {
		text = text[:300] + "..."
	}
	return text
}
