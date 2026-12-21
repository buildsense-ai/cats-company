package server

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/url"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/credentials"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/store"
)

const softwareZOSRegion = "cn-huanan-02"

var (
	softwareBucket   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)
	softwareLabel    = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,47}$`)
	softwareFilename = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	errSoftware      = errors.New("compute_software_unavailable")
)

type softwareManifest struct {
	Buckets  map[string]string `json:"buckets"`
	Packages []softwarePackage `json:"packages"`
}

type softwarePackage struct {
	Name     string           `json:"name"`
	Version  string           `json:"version"`
	Platform string           `json:"platform"`
	Key      string           `json:"key"`
	SHA256   string           `json:"sha256"`
	Bytes    int64            `json:"bytes"`
	Mirrors  []softwareMirror `json:"mirrors,omitempty"`
	Runtime  *softwareRuntime `json:"runtime,omitempty"`
}

func (p softwarePackage) id() string { return p.Name + "@" + p.Version + "/" + p.Platform }

// Publish a new catalog with an atomic rename. Never mix records from two revisions.
func (h *ECSRentalHandler) softwareManifest() (*softwareManifest, error) {
	const maxManifest = 128 << 10
	if h.cfg.SoftwareManifest == "" && h.cfg.SoftwareHub.enabled() {
		return &softwareManifest{Packages: []softwarePackage{}}, nil
	}
	f, err := os.Open(h.cfg.SoftwareManifest)
	if err != nil {
		return nil, errSoftware
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxManifest+1))
	if err != nil || len(data) > maxManifest {
		return nil, errSoftware
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	var m softwareManifest
	if d.Decode(&m) != nil || d.Decode(new(any)) != io.EOF || len(m.Buckets) == 0 || len(m.Packages) == 0 || len(m.Packages) > 128 {
		return nil, errSoftware
	}
	for region, bucket := range m.Buckets {
		if (region != "cn-hangzhou" && region != "cn-shanghai" && region != softwareZOSRegion) || !softwareBucket.MatchString(bucket) {
			return nil, errSoftware
		}
	}
	seen := map[string]bool{}
	for _, p := range m.Packages {
		file := path.Base(p.Key)
		if !softwareLabel.MatchString(p.Name) || !softwareLabel.MatchString(p.Version) || (p.Platform != "linux-x64" && p.Platform != "linux-arm64") ||
			!softwareFilename.MatchString(file) || p.Key != path.Join("software", p.Name, p.Version, p.Platform, file) ||
			!jobRemoteDigest.MatchString(p.SHA256) || p.Bytes <= 0 || p.Bytes > 8<<30 || seen[p.id()] || !p.validMirrors() || !p.validRuntime() {
			return nil, errSoftware
		}
		seen[p.id()] = true
	}
	return &m, nil
}

const deviceChoiceHint = "先按工作负载选设备。对 Blender Cycles 光追等支持 GPU 加速的任务，报价前比较可用的单卡 GPU 与 CPU 方案的预计总耗时（准备、计算、回传）和积分，说明选择依据；无法比较时说明实际限制。"
const softwareRegionHint = "软件库地域仅表示内网软件源覆盖，不限制算力选择，不能仅因有内网包就选 CPU。"
const softwareSourceHint = "先清点可复用的环境和授权可迁移包，核对架构、依赖、兼容版本和官方 SHA-256。用户本地有包时比较传输时间，经同意可用任务输入提前上传。未收录软件仅在允许联网时从多个可信国内镜像和官方源实机小段测速，403 或 5–10 秒无有效进展就换源、降并发、按 Range 断点续传。预留计算、回传和退机时间，不能完成就止损，勿自行续租或重开。"
const softwareFetchHint = "software_fetch 默认只用同地域内网。缺包或失败且允许出网、mirror_count>0 时可显式传 software_source=mirrors，由云机测速、换源、续传并校验；timeout_seconds 10–120，不能超过准备预算。"
const softwareRuntimeHint = "内网包有 runtime 时，software_fetch 自动校验依赖、解包并启动自检，共用一次超时。成功后直接用返回的 executable，不要重新解包；其他包仍需自行核验。"

func (h *ECSRentalHandler) softwarePrepHint() string {
	if h.cfg.SoftwareManifest != "" || h.cfg.SoftwareHub.enabled() {
		return deviceChoiceHint + "租前用 action=software_catalog 查可兼容版本和地域。" + h.cfg.SoftwareHub.hint() + softwareRegionHint + softwareFetchHint + softwareRuntimeHint + softwareSourceHint
	}
	return deviceChoiceHint + "租前先确认软件来源。" + softwareSourceHint
}

func softwareSourceError(code string) *mcp.CallToolResult {
	return serviceToolError(code + ": " + softwareSourceHint)
}

func (h *ECSRentalHandler) softwareCatalog() (*mcp.CallToolResult, any, error) {
	m, err := h.softwareManifest()
	if err != nil {
		return softwareSourceError(errSoftware.Error()), nil, nil
	}
	var packages []map[string]any
	for _, p := range m.Packages {
		item := map[string]any{"software_id": p.id(), "name": p.Name, "version": p.Version, "platform": p.Platform, "filename": path.Base(p.Key), "bytes": p.Bytes, "sha256": p.SHA256, "mirror_count": len(p.Mirrors)}
		if p.Runtime != nil {
			item["runtime"] = p.Runtime
		}
		packages = append(packages, item)
	}
	hint := softwareRegionHint + h.cfg.SoftwareHub.hint() + deviceChoiceHint + softwareFetchHint + softwareRuntimeHint + softwareSourceHint
	result := map[string]any{"mode": "ecs", "regions": slices.Sorted(maps.Keys(m.Buckets)), "packages": packages}
	if hub := h.cfg.SoftwareHub; hub.enabled() {
		result["repositories"] = hub.Repositories
	}
	return computeTaskResult(result, hint)
}

func (h *ECSRentalHandler) softwareRegion(m ecsRentalMachine) string {
	switch m.Provider {
	case "aliyun":
		if m.Cloud.Region == "cn-hangzhou" || m.Cloud.Region == "cn-shanghai" {
			return m.Cloud.Region
		}
	case "", "ctyun":
		// A single-pool CTyun rental may not have a per-machine region.
		if h.cfg.Cloud.RegionID == "200000002530" && (m.Cloud.Region == "" || m.Cloud.Region == h.cfg.Cloud.RegionID || m.Cloud.Region == softwareZOSRegion) {
			return softwareZOSRegion
		}
	}
	return ""
}

// Sign only a validated manifest key. Fail closed rather than use a public endpoint.
func softwareGrant(ctx context.Context, region, bucket, key string, ttl time.Duration) (string, error) {
	var raw, host, objectPath string
	switch region {
	case softwareZOSRegion:
		cfg := uploadZOSConfig()
		cfg.Bucket, cfg.Region, cfg.Endpoint = bucket, region, "https://huanan2.zos.ctyun.cn"
		s, err := newZOSUploadStorage(cfg)
		if err != nil {
			return "", errSoftware
		}
		u, err := s.(*zosUploadStorage).ecsSigner(true).PresignedGetObject(ctx, bucket, key, ttl, nil)
		if err != nil {
			return "", errSoftware
		}
		raw, host, objectPath = u.String(), "huanan-2-internal.zos.ctyun.cn", "/"+bucket+"/"+key
	case "cn-hangzhou", "cn-shanghai":
		id, secret := strings.TrimSpace(os.Getenv("ALIYUN_ACCESS_KEY_ID")), strings.TrimSpace(os.Getenv("ALIYUN_ACCESS_KEY_SECRET"))
		if id == "" || secret == "" {
			return "", errSoftware
		}
		cfg := oss.LoadDefaultConfig().WithRegion(region).WithUseInternalEndpoint(true).WithSignatureVersion(oss.SignatureVersionV4).WithCredentialsProvider(credentials.NewStaticCredentialsProvider(id, secret)).WithLogLevel(0)
		grant, err := oss.NewClient(cfg).Presign(ctx, &oss.GetObjectRequest{Bucket: &bucket, Key: &key}, func(o *oss.PresignOptions) { o.Expires = ttl })
		if err != nil {
			return "", errSoftware
		}
		raw, host, objectPath = grant.URL, bucket+".oss-"+region+"-internal.aliyuncs.com", "/"+key
	default:
		return "", errSoftware
	}
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 8192 || u.Scheme != "https" || u.Host != host || u.User != nil || u.Path != objectPath || u.RawQuery == "" {
		return "", errSoftware
	}
	return raw, nil
}

//go:embed ecs_software.py
var softwareScript string

func (h *ECSRentalHandler) fetchSoftware(ctx context.Context, uid int64, r store.ECSRental, doc ecsRentalDocument, a ecsRentalArgs) (*mcp.CallToolResult, any, error) {
	if r.UID != uid || (r.State != store.ECSRentalActive && r.State != store.ECSRentalProvisioning) {
		return serviceToolError("compute_rental_not_ready"), nil, nil
	}
	i, m, host, secret, failure := h.rentalTarget(r, doc, a.MachineIndex, time.Now())
	if failure != "" {
		return serviceToolError(failure), nil, nil
	}
	region := h.softwareRegion(m)
	download, failure := h.softwareDownload(a.SoftwareID, region)
	if failure != "" {
		return softwareSourceError(failure), nil, nil
	}
	p, bucket := download.pkg, download.bucket
	public := a.SoftwareSource == "mirrors"
	if (!public && a.SoftwareSource != "" && a.SoftwareSource != "internal") || (public && a.MachineIndex == nil) ||
		(a.TimeoutSeconds != 0 && (a.TimeoutSeconds < 10 || a.TimeoutSeconds > 120)) {
		return serviceToolError("compute_software_invalid_request"), nil, nil
	}
	if public && (len(p.Mirrors) == 0 || region == "" || !mirrorNetworkAvailable(m)) {
		return serviceToolError("compute_software_mirrors_unavailable: 此包或机器未启用公网镜像，不会自动跨地域拉取。"), nil, nil
	}
	if !public && bucket == "" {
		return softwareSourceError("compute_software_region_unavailable"), nil, nil
	}
	deadline := m.HardDeadline
	if !m.DueAt.IsZero() && m.DueAt.Before(deadline) {
		deadline = m.DueAt
	}
	prepare := !public && p.Runtime != nil
	if public || prepare {
		deadline = deadline.Add(-30 * time.Second)
	}
	if until, ok := ctx.Deadline(); ok && until.Before(deadline) {
		deadline = until
	}
	budget := min(rentalExecMaxTimeout, time.Until(deadline).Truncate(time.Second))
	if a.TimeoutSeconds > 0 {
		budget = min(budget, time.Duration(a.TimeoutSeconds)*time.Second)
	}
	if (public || prepare) && budget < 10*time.Second {
		return serviceToolError("compute_software_budget_exhausted"), nil, nil
	}
	if budget < 5*time.Second {
		return serviceToolError("compute_rental_not_ready"), nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	if prepare {
		return h.prepareRuntime(ctx, p, region, bucket, i, host, secret.Password, m.HostKey, budget)
	}
	var err error
	var input []byte
	script, source := softwareScript, "internal"
	if public {
		// Mutually exclusive inputs: public mirrors never receive a signed grant.
		script, source = mirrorScript+"\n"+softwareScript, "mirrors"
		input, err = json.Marshal(download.urls)
	} else {
		var grant string
		grant, err = softwareGrant(ctx, region, bucket, p.Key, budget-time.Second)
		input = []byte(grant)
	}
	if err != nil {
		return softwareSourceError(errSoftware.Error()), nil, nil
	}
	file := "/root/.cats-software/" + download.digest + "/" + download.filename
	command := fmt.Sprintf("python3 -ISB -c '%s' %s %d %s %s %d %s", strings.ReplaceAll(script, "'", `'\''`), file, p.Bytes, download.digest, p.Platform, int(budget.Seconds())-1, source)
	runner := h.commandRunner
	verified := false
	if runner == nil {
		runner = runRentalSSHCommand
	}
	start := time.Now()
	res, err := runner(ctx, host, secret.Password, m.HostKey, command, rentalCommandOptions{Stdin: input, Timeout: budget, MaxStdout: 64, MaxStderr: 0})
	defer func() {
		download.record(h.cfg.SoftwareHub, r.ID, verified, res.Stdout == "reused\n", time.Since(start))
	}()
	// No remote diagnostics, signed URLs or arbitrary stdout cross the SSH boundary.
	if err == nil && !res.Truncated && public {
		switch res.ExitCode {
		case 20:
			return serviceToolError("compute_software_mirrors_exhausted: 镜像不可用或过慢。先评估替代方案和时间，不盲目重试。"), nil, nil
		case 21:
			return serviceToolError("compute_software_integrity_failed: 整包校验失败，禁止执行。"), nil, nil
		case 22:
			return serviceToolError("compute_software_budget_exhausted: 未确认新增进展，核对剩余租期和准备预算，勿盲目重试。"), nil, nil
		case 23:
			return serviceToolError("compute_software_partial_progress: 本次到时，有新增分段但尚未校验。仅总准备预算允许且预计能完成时在原机续传。"), nil, nil
		}
	}
	if public && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return serviceToolError("compute_software_budget_exhausted"), nil, nil
	}
	result := map[string]any{"mode": "ecs", "machine_index": i, "software_id": a.SoftwareID, "path": file, download.algorithm: download.digest, "bytes": p.Bytes, "reused": res.Stdout == "reused\n", "software_source": source, "elapsed_ms": time.Since(start).Milliseconds()}
	if err != nil || res.Truncated || res.ExitCode != 0 || !p.acceptDownloadResult(res.Stdout, public, result) {
		return serviceToolError("compute_software_fetch_failed: 检查平台、磁盘及剩余租期，中断可用原参数续传。" + softwareSourceHint), nil, nil
	}
	verified = true
	return computeTaskResult(result, "软件包已校验，使用 exec 解包："+file)
}
