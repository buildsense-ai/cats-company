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
	Name     string `json:"name"`
	Version  string `json:"version"`
	Platform string `json:"platform"`
	Key      string `json:"key"`
	SHA256   string `json:"sha256"`
	Bytes    int64  `json:"bytes"`
}

func (p softwarePackage) id() string { return p.Name + "@" + p.Version + "/" + p.Platform }

// Publish a new catalog with an atomic rename. Never mix records from two revisions.
func (h *ECSRentalHandler) softwareManifest() (*softwareManifest, error) {
	const maxManifest = 128 << 10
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
			!jobRemoteDigest.MatchString(p.SHA256) || p.Bytes <= 0 || p.Bytes > 8<<30 || seen[p.id()] {
			return nil, errSoftware
		}
		seen[p.id()] = true
	}
	return &m, nil
}

const deviceChoiceHint = "先按工作负载选设备。对 Blender Cycles 光追等支持 GPU 加速的任务，报价前比较可用的单卡 GPU 与 CPU 方案的预计总耗时（准备、计算、回传）和积分，说明选择依据；无法比较时说明实际限制。"
const softwareRegionHint = "软件库地域仅表示内网软件源覆盖，不限制算力选择，不能仅因有内网包就选 CPU。"
const softwareSourceHint = "缺包时（包括 GPU 所在地域无包），能联网就优先试可信国内镜像（如 Blender 可试南京大学镜像），先小段测速，403 换源，超时优先断点续传。用户本地已有匹配的安装包时，比较上传和拉取总耗时，经同意可用任务输入提前上传（如已启用）。使用前核对版本、架构和官方 SHA-256。"

func (h *ECSRentalHandler) softwarePrepHint() string {
	if h.cfg.SoftwareManifest != "" {
		return deviceChoiceHint + "租前用 action=software_catalog 查版本和地域。" + softwareRegionHint + softwareSourceHint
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
		packages = append(packages, map[string]any{"software_id": p.id(), "name": p.Name, "version": p.Version, "platform": p.Platform, "filename": path.Base(p.Key), "bytes": p.Bytes, "sha256": p.SHA256})
	}
	hint := softwareRegionHint + deviceChoiceHint + "有匹配的同地域包时，机器 ready 后用 software_fetch 从内网拉取校验，再用 exec 解包。" + softwareSourceHint
	return computeTaskResult(map[string]any{"mode": "ecs", "regions": slices.Sorted(maps.Keys(m.Buckets)), "packages": packages}, hint)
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
	manifest, err := h.softwareManifest()
	if err != nil {
		return softwareSourceError(errSoftware.Error()), nil, nil
	}
	n := slices.IndexFunc(manifest.Packages, func(p softwarePackage) bool { return p.id() == a.SoftwareID })
	if n < 0 {
		return softwareSourceError("compute_software_not_found"), nil, nil
	}
	p := manifest.Packages[n]
	region := h.softwareRegion(m)
	bucket := manifest.Buckets[region]
	if bucket == "" {
		return softwareSourceError("compute_software_region_unavailable"), nil, nil
	}
	deadline := m.HardDeadline
	if !m.DueAt.IsZero() && m.DueAt.Before(deadline) {
		deadline = m.DueAt
	}
	budget := min(rentalExecMaxTimeout, time.Until(deadline).Truncate(time.Second))
	if budget < 5*time.Second {
		return serviceToolError("compute_rental_not_ready"), nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	grant, err := softwareGrant(ctx, region, bucket, p.Key, budget-time.Second)
	if err != nil {
		return softwareSourceError(errSoftware.Error()), nil, nil
	}
	// Nothing from the remote process, including diagnostics, is copied back.
	file := "/root/.cats-software/" + p.SHA256 + "/" + path.Base(p.Key)
	command := fmt.Sprintf("python3 -ISB -c '%s' %s %d %s %s %d", strings.ReplaceAll(softwareScript, "'", `'\''`), file, p.Bytes, p.SHA256, p.Platform, int(budget.Seconds())-1)
	runner := h.commandRunner
	if runner == nil {
		runner = runRentalSSHCommand
	}
	res, err := runner(ctx, host, secret.Password, m.HostKey, command, rentalCommandOptions{Stdin: []byte(grant), Timeout: budget, MaxStdout: 32, MaxStderr: 0})
	if err != nil || res.Truncated || res.ExitCode != 0 || (res.Stdout != "downloaded\n" && res.Stdout != "reused\n") {
		return serviceToolError("compute_software_fetch_failed: 检查平台、磁盘及剩余租期，中断可用原参数续传。" + softwareSourceHint), nil, nil
	}
	return computeTaskResult(map[string]any{"mode": "ecs", "machine_index": i, "software_id": p.id(), "path": file, "sha256": p.SHA256, "bytes": p.Bytes, "reused": res.Stdout == "reused\n"}, "软件包已校验，使用 exec 解包："+file)
}
