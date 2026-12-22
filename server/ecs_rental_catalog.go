package server

import (
	"context"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/internal/aliyunrental"
	"github.com/openchat/openchat/server/internal/rental"
)

type ecsCatalogQuery struct {
	Architecture        string `json:"architecture"`
	Kind                string `json:"kind"`
	GPUModel            string `json:"gpu_model"`
	ImageID             string `json:"image_id"`
	IncludeIncompatible bool   `json:"include_incompatible"`
	Offset              int    `json:"offset"`
	Limit               int    `json:"limit"`
}

type ecsStockQuery struct {
	Flavor       string `json:"flavor"`
	PurchaseMode string `json:"purchase_mode"`
	DiskType     string `json:"disk_type"`
}

type ecsStockBackend interface {
	Stock(context.Context, rental.Spec) (rental.Stock, error)
}

type ecsDiscoveryBackend interface {
	DiscoverCatalog(context.Context) (aliyunrental.Discovery, error)
}

type ecsCatalogFlavor struct {
	rental.Flavor
	RAMGB              float64  `json:"ram_gb"`
	RegionIDs          []string `json:"region_ids,omitempty"`
	RentalEnabled      *bool    `json:"rental_enabled,omitempty"`
	Architecture       string   `json:"architecture"`
	CompatibleImageIDs []string `json:"compatible_image_ids"`
	Issue              string   `json:"issue,omitempty"`
}

func catalogFlavors(c rental.Catalog, provider string, q ecsCatalogQuery, discovery map[string]aliyunrental.DiscoveryInfo) ([]ecsCatalogFlavor, map[string]int) {
	rows := make([]ecsCatalogFlavor, 0, len(c.Flavors))
	counts := map[string]int{"total": 0, "cpu": 0, "gpu": 0, "compatible": 0}
	seen := make(map[string]bool, len(c.Flavors))
	for _, f := range c.Flavors {
		id := f.ID
		if id == "" {
			id = f.Name
		}
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		counts["total"]++
		kind := "cpu"
		if f.GPUCount > 0 || f.GPUType != "" {
			kind = "gpu"
		}
		counts[kind]++
		item := ecsCatalogFlavor{Flavor: f, RAMGB: float64(f.RAMGB), Architecture: rental.CPUArchitecture(f.CPUInfo), CompatibleImageIDs: []string{}}
		if discovery != nil {
			info := discovery[id]
			item.RegionIDs, item.RentalEnabled, item.RAMGB = info.RegionIDs, &info.RentalEnabled, info.MemoryGB
			if strings.TrimSpace(f.CPUInfo) == "" {
				item.Architecture = "unknown"
			}
			if !info.RentalEnabled {
				item.Issue = "rental_not_enabled"
			}
		}
		for _, image := range c.Images {
			if item.Issue != "" || rental.CPUArchitecture(image.CPUType) != item.Architecture {
				continue
			}
			for _, disk := range c.SystemDisks {
				if (f.DiskType == "" || disk.Type == f.DiskType) && disk.MaxGB >= image.MinDiskGB {
					item.CompatibleImageIDs = append(item.CompatibleImageIDs, image.ID)
					break
				}
			}
		}
		if provider == "ctyun" && kind == "gpu" {
			// The configured generic Linux image is not validated for GPU workloads.
			item.Issue = "gpu_driver_unverified"
		} else if item.Issue == "" && len(item.CompatibleImageIDs) == 0 {
			item.Issue = "no_compatible_image"
		}
		if item.Issue == "" {
			counts["compatible"]++
		}
		showGPU := discovery != nil && kind == "gpu"
		if !q.IncludeIncompatible && !showGPU && item.Issue != "" ||
			q.Kind != "" && q.Kind != kind || q.Architecture != "" && q.Architecture != item.Architecture ||
			q.GPUModel != "" && !strings.Contains(strings.ToLower(f.GPUType), strings.ToLower(q.GPUModel)) {
			continue
		}
		if q.ImageID != "" {
			matched := false
			for _, id := range item.CompatibleImageIDs {
				matched = matched || id == q.ImageID
			}
			if !matched {
				continue
			}
		}
		rows = append(rows, item)
	}
	sort.Slice(rows, func(i, j int) bool {
		if discovery != nil && *rows[i].RentalEnabled != *rows[j].RentalEnabled {
			return *rows[i].RentalEnabled
		}
		if rows[i].Name == rows[j].Name {
			return rows[i].ID < rows[j].ID
		}
		return rows[i].Name < rows[j].Name
	})
	return rows, counts
}

func (h *ECSRentalHandler) publicECSCatalog(ctx context.Context, args ecsRentalArgs, now time.Time) (*mcp.CallToolResult, any, error) {
	q := args.CatalogQuery
	if q.Offset < 0 || q.Limit < 0 || q.Limit > 50 || (q.Kind != "" && q.Kind != "cpu" && q.Kind != "gpu") || (q.Architecture != "" && q.Architecture != "x86" && q.Architecture != "arm" && q.Architecture != "hygon") || len(q.GPUModel) > 80 || len(q.ImageID) > 128 {
		return serviceToolError("invalid_compute_rental: catalog_query 过滤条件或分页超出范围"), nil, nil
	}
	provider := strings.TrimSpace(args.Provider)
	backend, err := h.backendFor(provider)
	if provider == "" {
		provider = "ctyun"
	}
	if err != nil {
		return serviceToolError(err.Error()), nil, nil
	}
	var c rental.Catalog
	var discovery aliyunrental.Discovery
	if source, ok := backend.(ecsDiscoveryBackend); ok && provider == "aliyun" {
		discovery, err = source.DiscoverCatalog(ctx)
		c = discovery.Catalog
	} else {
		c, err = backend.Catalog(ctx)
	}
	if err != nil {
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	rows, counts := catalogFlavors(c, provider, q, discovery.ByID)
	if q.Limit == 0 {
		q.Limit = 20
	}
	start := min(q.Offset, len(rows))
	end := min(start+q.Limit, len(rows))
	options := map[string]any{
		"provider": provider, "flavors": rows[start:end], "images": c.Images, "system_disks": c.SystemDisks,
		"max_data_disks": c.MaxDataDisks, "refreshed_at": c.RefreshedAt, "purchase_modes": ecsPurchaseOptions(provider),
		"flavor_counts": counts, "matched_flavors": len(rows), "offset": q.Offset, "limit": q.Limit,
		"live_stock_included": false,
	}
	if discovery.ByID != nil {
		options["discovery_partial"] = len(discovery.IncompleteRegionIDs) > 0
		options["incomplete_region_ids"] = discovery.IncompleteRegionIDs
	}
	if end < len(rows) {
		options["next_offset"] = end
	}
	if len(c.DataDisks) != 0 {
		options["data_disks"] = c.DataDisks
	}
	return computeTaskResult(map[string]any{"mode": "ecs", "catalog": options, "max_machines": h.cfg.MaxMachines, "min_duration_seconds": 60, "max_duration_seconds": h.cfg.MaxDurationSeconds, "grace_seconds": h.cfg.GraceSeconds, "startup": ecsRentalStartupWindow(time.Time{}, now)}, "总量看 flavor_counts，筛选结果看 matched_flavors，按 next_offset 翻页。region_ids 只表示发现来源，不代表有货、已验证或能成交；discovery_partial=true 表示扫描不完整。仅对 rental_enabled=true 且镜像匹配的规格用 stock 查库存提示、preview 试算。"+h.softwarePrepHint())
}

func (h *ECSRentalHandler) publicECSStock(ctx context.Context, args ecsRentalArgs) (*mcp.CallToolResult, any, error) {
	provider := strings.TrimSpace(args.Provider)
	q := args.StockQuery
	q.Flavor = strings.TrimSpace(q.Flavor)
	if provider != "aliyun" || q.Flavor == "" || len(q.Flavor) > 80 || len(q.DiskType) > 40 {
		return serviceToolError("invalid_compute_rental: stock 需要 provider=aliyun 和 stock_query.flavor"), nil, nil
	}
	mode, err := normalizeECSPurchaseMode(provider, q.PurchaseMode)
	if err != nil {
		return serviceToolError("invalid_compute_rental: " + err.Error()), nil, nil
	}
	backend, err := h.backendFor(provider)
	if err != nil {
		return serviceToolError(err.Error()), nil, nil
	}
	stock, ok := backend.(ecsStockBackend)
	if !ok {
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	result, err := stock.Stock(ctx, rental.Spec{FlavorName: q.Flavor, PurchaseMode: mode, SystemDiskType: q.DiskType})
	if errors.Is(err, aliyunrental.ErrStockQueryLimited) {
		return computeTaskResult(map[string]any{"mode": "ecs", "provider": provider, "flavor": q.Flavor, "purchase_mode": mode, "stock": rental.Stock{Status: "unknown", CheckedAt: time.Now().UTC()}, "guaranteed": false, "rate_limited": true}, "库存刷新较频繁，本次暂未刷新；请稍后重试，不代表缺货。")
	}
	if err != nil {
		return serviceToolError("invalid_compute_rental: 该规格或系统盘暂不支持租用，请更换配置"), nil, nil
	}
	return computeTaskResult(map[string]any{"mode": "ecs", "provider": provider, "flavor": q.Flavor, "purchase_mode": mode, "stock": result, "guaranteed": false}, "库存是配置网络下的只读提示，同一规格最多约 20 秒缓存，不锁库存，也不保证成交。抢占缺货不会切换到按量。")
}

func validECSEgressPrice(p rental.Price) bool {
	if p.SharedNAT {
		return p.TrafficUnitsPerGB == 0
	}
	return p.TrafficUnitsPerGB > 0
}

func addECSCatalogSchema(properties map[string]any) {
	properties["catalog_query"] = map[string]any{
		"type": "object", "additionalProperties": false, "description": "catalog 筛选与分页，每页默认 20 条。阿里云默认也展示动态发现的 GPU；rental_enabled=false 仅供查看，禁止查库存、报价或下单。目录不含库存、价格或验收结论。",
		"properties": map[string]any{
			"architecture":         map[string]any{"type": "string", "enum": []string{"x86", "arm", "hygon"}},
			"kind":                 map[string]any{"type": "string", "enum": []string{"cpu", "gpu"}},
			"gpu_model":            map[string]any{"type": "string", "maxLength": 80, "description": "按厂商 gpu_type 做不区分大小写的子串匹配，例如 A100。"},
			"image_id":             map[string]any{"type": "string", "maxLength": 128},
			"include_incompatible": map[string]any{"type": "boolean"},
			"offset":               map[string]any{"type": "integer", "minimum": 0},
			"limit":                map[string]any{"type": "integer", "minimum": 1, "maximum": 50},
		},
	}
	properties["stock_query"] = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"flavor"}, "description": "stock 使用。只读查询阿里云精确规格、购买模式和系统盘的库存提示。",
		"properties": map[string]any{
			"flavor":        map[string]any{"type": "string", "minLength": 1, "maxLength": 80},
			"purchase_mode": map[string]any{"type": "string", "enum": []string{"on_demand", "spot"}},
			"disk_type":     map[string]any{"type": "string", "maxLength": 40},
		},
	}
}
