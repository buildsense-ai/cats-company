package server

import (
	"context"
	"encoding/json"
	"log"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/internal/softwarecache"
	"github.com/openchat/openchat/server/internal/softwarehub"
)

type softwareHubConfig struct {
	StateDir      string            `json:"state_dir"`
	Repositories  []string          `json:"repositories"`
	PublishedFile string            `json:"published_file,omitempty"`
	Buckets       map[string]string `json:"buckets,omitempty"`
	resolve       func(context.Context, softwarehub.Query) ([]softwarehub.Asset, error)
}

func (c *softwareHubConfig) enabled() bool {
	if c == nil || !filepath.IsAbs(c.StateDir) || len(c.Repositories) == 0 {
		return false
	}
	for _, repo := range c.Repositories {
		if !slices.Contains(softwarehub.Repositories(), repo) {
			return false
		}
	}
	if len(c.Buckets) > 0 && !filepath.IsAbs(c.PublishedFile) {
		return false
	}
	for region, bucket := range c.Buckets {
		if !softwarecache.ValidBucket(region, bucket) {
			return false
		}
	}
	return true
}

func (c *softwareHubConfig) hint() string {
	if !c.enabled() {
		return ""
	}
	return "静态目录未命中时，公开软件可在授权范围内用 software_resolve 查 repositories 中的仓库；不传私有依赖。按版本、平台、ABI 和文件名选取返回的 software_id；以该文件的 regions 判断内网覆盖。仅锁定一个文件，不自动安装或解析依赖树。"
}

type softwareResolveArgs struct {
	Repo     string `json:"software_repo,omitempty"`
	Name     string `json:"software_name,omitempty"`
	Version  string `json:"software_version,omitempty"`
	Platform string `json:"software_platform,omitempty"`
	Filename string `json:"software_filename,omitempty"`
}

func (c *softwareHubConfig) addSchema(p map[string]any) {
	action := p["action"].(map[string]any)
	action["enum"] = append(action["enum"].([]string), "software_resolve")
	p["software_repo"] = map[string]any{"type": "string", "enum": c.Repositories, "description": "software_resolve：平台查询公开仓库元数据，不传 URL、私有包或凭据。"}
	p["software_name"] = map[string]any{"type": "string", "maxLength": 200, "description": "公开包名（如 numpy、blender、node），不得填路径或安装命令。"}
	p["software_version"] = map[string]any{"type": "string", "maxLength": 100, "description": "优先明确版本，部分仓库支持 latest；复用锁定后的精确版本。"}
	p["software_platform"] = map[string]any{"type": "string", "enum": []string{"linux-x64", "linux-arm64"}}
	p["software_filename"] = map[string]any{"type": "string", "maxLength": 200, "description": "可选，精确选择兼容 ABI 的文件名，不能传路径。"}
}
func validResolveFields(raw []byte) bool {
	var fields map[string]json.RawMessage
	if len(raw) > 2048 || json.Unmarshal(raw, &fields) != nil {
		return false
	}
	for k, v := range fields {
		if len(v) < 3 || v[0] != '"' {
			return false
		}
		switch k {
		case "mode", "action", "software_repo", "software_name", "software_version", "software_platform", "software_filename":
		default:
			return false
		}
	}
	return true
}

// Bound outbound metadata lookups globally and per account. Never turn a
// directory lookup into a package download or send the caller's credentials.
var softwareQueries = struct {
	sync.Mutex
	active map[int64]bool
}{active: make(map[int64]bool)}

func acquireQuery(uid int64) bool {
	softwareQueries.Lock()
	defer softwareQueries.Unlock()
	if len(softwareQueries.active) >= 8 || softwareQueries.active[uid] {
		return false
	}
	softwareQueries.active[uid] = true
	return true
}
func releaseQuery(uid int64) {
	softwareQueries.Lock()
	delete(softwareQueries.active, uid)
	softwareQueries.Unlock()
}

func (c *softwareHubConfig) published() softwarecache.Catalog {
	if len(c.Buckets) == 0 {
		return nil
	}
	// A missing or damaged inventory must not grant access to any object.
	inventory, _ := softwarecache.ReadCatalog(c.PublishedFile)
	return inventory
}

func (h *ECSRentalHandler) resolveSoftware(ctx context.Context, uid int64, args softwareResolveArgs) (*mcp.CallToolResult, any, error) {
	c := h.cfg.SoftwareHub
	q := softwarehub.Query{Repo: args.Repo, Name: args.Name, Version: args.Version, Platform: args.Platform, Filename: args.Filename}
	if !c.enabled() || !slices.Contains(c.Repositories, q.Repo) || !softwarehub.ValidQuery(q) {
		return serviceToolError("compute_software_resolve_invalid"), nil, nil
	}
	if !acquireQuery(uid) {
		return serviceToolError("compute_software_resolve_busy"), nil, nil
	}
	defer releaseQuery(uid)
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	resolve := c.resolve
	if resolve == nil {
		resolve = softwarehub.Resolve
	}
	inventory := c.published()
	assets, err := resolve(ctx, q)
	fallback := softwarehub.Unavailable(err)
	if err != nil && !fallback {
		return serviceToolError("compute_software_resolve_unavailable"), nil, nil
	}
	if fallback {
		// Only an exact, previously verified publication may satisfy an offline
		// lookup. Never interpret a historical cached version as the latest one.
		assets = nil
		seen := map[string]bool{}
		for _, e := range inventory {
			a := e.Asset
			if q.Version != "latest" && a.Repo == q.Repo && a.Name == q.Name && a.Version == q.Version && a.Platform == q.Platform && (q.Filename == "" || q.Filename == a.Filename) && len(inventory.Regions(a, c.Buckets)) != 0 {
				// Two different hashes under one filename require fresh official metadata.
				if seen[a.Filename] {
					return serviceToolError("compute_software_resolve_unavailable"), nil, nil
				}
				seen[a.Filename] = true
				assets = append(assets, a)
			}
		}
	}
	slices.SortFunc(assets, func(a, b softwarehub.Asset) int { return strings.Compare(a.Filename, b.Filename) })
	if len(assets) == 0 || len(assets) > 64 || ctx.Err() != nil && !fallback {
		return serviceToolError("compute_software_resolve_unavailable"), nil, nil
	}
	now := time.Now()
	packages := make([]map[string]any, 0, len(assets))
	for _, a := range assets {
		if a.Repo != q.Repo || a.Platform != q.Platform || !softwarehub.ValidAsset(a) || softwarecache.Save(c.StateDir, a, now) != nil {
			return serviceToolError("compute_software_resolve_unavailable"), nil, nil
		}
		algorithm, digest := assetDigest(a)
		packages = append(packages, map[string]any{"software_id": softwarecache.ID(a), "name": a.Name, "version": a.Version, "platform": a.Platform, "filename": a.Filename, "bytes": a.Bytes, algorithm: digest, "regions": inventory.Regions(a, c.Buckets), "mirror_count": len(a.URLs)})
	}
	return computeTaskResult(map[string]any{"mode": "ecs", "repository": q.Repo, "packages": packages, "from_inventory": fallback, "lock_expires_at": now.Add(softwarecache.LockTTL).UTC()}, c.hint()+softwareFetchHint)
}

func assetDigest(a softwarehub.Asset) (string, string) {
	if a.SHA512 != "" {
		return "sha512", a.SHA512
	}
	return "sha256", a.SHA256
}

type softwareDownload struct {
	pkg                                 softwarePackage
	bucket, filename, algorithm, digest string
	urls                                []string
	dynamic                             *softwarehub.Asset
}

func (h *ECSRentalHandler) softwareDownload(id, region string) (softwareDownload, string) {
	var d softwareDownload
	if c := h.cfg.SoftwareHub; c.enabled() && softwarecache.IsID(id) {
		a, err := softwarecache.Lookup(c.StateDir, id, time.Now())
		if err != nil || !slices.Contains(c.Repositories, a.Repo) {
			return d, "compute_software_lock_expired"
		}
		d.dynamic = &a
		d.urls = a.URLs
		d.filename = a.Filename
		d.algorithm, d.digest = assetDigest(a)
		d.pkg = softwarePackage{Platform: a.Platform, Key: softwarecache.Object(a), Bytes: a.Bytes}
		for _, u := range a.URLs {
			d.pkg.Mirrors = append(d.pkg.Mirrors, softwareMirror{Site: softwarehub.Site(u)})
		}
		if slices.Contains(c.published().Regions(a, c.Buckets), region) {
			d.bucket = c.Buckets[region]
		}
		return d, ""
	}
	manifest, err := h.softwareManifest()
	if err != nil {
		return d, errSoftware.Error()
	}
	for _, p := range manifest.Packages {
		if p.id() == id {
			return softwareDownload{pkg: p, bucket: manifest.Buckets[region], filename: path.Base(p.Key), algorithm: "sha256", digest: p.SHA256, urls: p.mirrorURLs()}, ""
		}
	}
	return d, "compute_software_not_found"
}
func (d softwareDownload) record(c *softwareHubConfig, rental string, verified, reused bool, elapsed time.Duration) {
	if d.dynamic != nil && softwarecache.Observe(c.StateDir, *d.dynamic, rental, verified, reused, elapsed, time.Now()) != nil {
		log.Print("ECS software demand recording failed")
	}
}
