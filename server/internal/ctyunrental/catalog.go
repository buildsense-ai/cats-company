package ctyunrental

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

type Image struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Type      int    `json:"type"`
	MinDiskGB int    `json:"min_disk_gb,omitempty"`
	// CPUType is the architecture the image boots. Empty means x86, which is
	// what every image configured so far runs.
	CPUType string `json:"cpu_type,omitempty"`
}

type DiskLimit struct {
	Type  string `json:"type"`
	MinGB int    `json:"min_gb"`
	MaxGB int    `json:"max_gb"`
}

type Flavor struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	VCPU     int    `json:"vcpu"`
	RAMGB    int    `json:"ram_gb"`
	GPUCount int    `json:"gpu_count,omitempty"`
	GPUType  string `json:"gpu_type,omitempty"`
	// CPUInfo is the provider's architecture label (x86, Hygon, ARM, ...).
	// Exposing it lets a caller pick a flavor the configured image can boot.
	CPUInfo      string `json:"cpu_info,omitempty"`
	Series       string `json:"series,omitempty"`
	MaxDataDisks int    `json:"max_data_disks"`
}

type Catalog struct {
	RegionID     string      `json:"region_id"`
	AZName       string      `json:"az_name"`
	Flavors      []Flavor    `json:"flavors"`
	Images       []Image     `json:"images"`
	SystemDisks  []DiskLimit `json:"system_disks"`
	DataDisks    []DiskLimit `json:"data_disks,omitempty"`
	MaxDataDisks int         `json:"max_data_disks"`
	RefreshedAt  time.Time   `json:"refreshed_at"`
}

type Spec struct {
	FlavorName     string     `json:"flavor"`
	ImageID        string     `json:"image_id"`
	SystemDiskType string     `json:"disk_type"`
	SystemDiskGB   int        `json:"disk_gib"`
	DataDisks      []DiskSpec `json:"data_disks,omitempty"`
	BandwidthMbps  int        `json:"bandwidth_mbps"`
}

type DiskSpec struct {
	Type   string `json:"type"`
	SizeGB int    `json:"gib"`
}

type Price struct {
	HourlyUnits       int64 `json:"hourly_units"`
	TrafficUnitsPerGB int64 `json:"traffic_units_per_gb"`
}

type cachedPrice struct {
	value   Price
	expires time.Time
}

type catalogSnapshot struct {
	Scope       string    `json:"scope"`
	RefreshedAt time.Time `json:"refreshed_at"`
	Catalog     Catalog   `json:"catalog"`
}

func configureCatalog(cfg *Config) error {
	if len(cfg.Images) == 0 || len(cfg.SystemDisks) == 0 || cfg.MaxDataDisks < 0 || cfg.MaxDataDisks > 8 || (cfg.MaxDataDisks > 0 && len(cfg.DataDisks) == 0) {
		return errors.New("ctyun rental requires configured images and system disk limits")
	}
	cfg.Images = slices.Clone(cfg.Images)
	cfg.SystemDisks = slices.Clone(cfg.SystemDisks)
	cfg.DataDisks = slices.Clone(cfg.DataDisks)
	cfg.SecurityGroupIDs = slices.Clone(cfg.SecurityGroupIDs)
	seen := make(map[string]bool)
	for i := range cfg.Images {
		image := &cfg.Images[i]
		if image.ID == "" || image.Name == "" || image.Type < 0 || image.MinDiskGB < 0 || image.MinDiskGB > 2048 || seen[image.ID] {
			return errors.New("ctyun rental has an invalid configured image")
		}
		seen[image.ID] = true
	}
	if !validLimits(cfg.SystemDisks, 40, 2048) || !validLimits(cfg.DataDisks, 10, 65536) {
		return errors.New("ctyun rental has invalid configured disk limits")
	}
	return nil
}

func validLimits(limits []DiskLimit, minGB, maxGB int) bool {
	seen := make(map[string]bool)
	for _, disk := range limits {
		if disk.Type == "" || disk.MinGB < minGB || disk.MaxGB > maxGB || disk.MinGB > disk.MaxGB || seen[disk.Type] {
			return false
		}
		seen[disk.Type] = true
	}
	return true
}

func catalogScope(cfg Config) string {
	cfg.CatalogSnapshotPath = ""
	sum := sha256.Sum256([]byte("v2:" + jsonArg(cfg)))
	return hex.EncodeToString(sum[:])
}

func (c *Client) loadCatalog() {
	data, err := os.ReadFile(c.cfg.CatalogSnapshotPath)
	if err != nil {
		return
	}
	var snapshot catalogSnapshot
	if json.Unmarshal(data, &snapshot) == nil && snapshot.Scope == catalogScope(c.cfg) &&
		!snapshot.RefreshedAt.After(time.Now()) && len(snapshot.Catalog.Flavors) > 0 &&
		snapshot.Catalog.RegionID == c.cfg.RegionID && snapshot.Catalog.AZName == c.cfg.AZName {
		c.catalog = snapshot
	}
}

func (c *Client) saveCatalog(snapshot catalogSnapshot) error {
	path := c.cfg.CatalogSnapshotPath
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return errors.New("ctyun rental catalog snapshot directory unavailable")
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".ctyun-rental-*")
	if err != nil {
		return errors.New("ctyun rental could not create a catalog snapshot")
	}
	defer os.Remove(f.Name())
	writeErr := json.NewEncoder(f).Encode(snapshot)
	if writeErr == nil {
		writeErr = f.Sync()
	}
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil || os.Rename(f.Name(), path) != nil {
		return errors.New("ctyun rental could not save the catalog snapshot")
	}
	return nil
}

func (c *Client) Catalog(ctx context.Context) (Catalog, error) {
	request := c.requests.DoChan("catalog", func() (any, error) {
		c.mu.Lock()
		cached := c.catalog
		c.mu.Unlock()
		if time.Since(cached.RefreshedAt) < catalogTTL {
			return cached.Catalog, nil
		}
		return c.refreshCatalog(context.WithoutCancel(ctx))
	})
	select {
	case <-ctx.Done():
		return Catalog{}, ctx.Err()
	case result := <-request:
		if result.Err != nil {
			return Catalog{}, result.Err
		}
		catalog := result.Val.(Catalog)
		catalog.Flavors = c.allowedFlavors(catalog.Flavors)
		catalog.Images = slices.Clone(catalog.Images)
		catalog.SystemDisks = slices.Clone(catalog.SystemDisks)
		catalog.DataDisks = slices.Clone(catalog.DataDisks)
		return catalog, nil
	}
}

func (c *Client) refreshCatalog(ctx context.Context) (Catalog, error) {
	var result struct {
		Flavors []struct {
			ID        string   `json:"flavorID"`
			Name      string   `json:"flavorName"`
			Available bool     `json:"available"`
			Zones     []string `json:"azList"`
			VCPU      int      `json:"flavorCPU"`
			RAMGB     int      `json:"flavorRAM"`
			GPUCount  int      `json:"gpuCount"`
			GPUType   string   `json:"gpuType"`
			DiskCount int      `json:"diskCount"`
			CPUInfo   string   `json:"cpuInfo"`
			Series    string   `json:"flavorSeriesName"`
		} `json:"flavorList"`
	}
	if err := c.call(ctx, "ecs", "ListEcsFlavor", &result, "--regionID", c.cfg.RegionID, "--azName", c.cfg.AZName); err != nil {
		return Catalog{}, err
	}
	images, err := c.refreshImages(ctx)
	if err != nil {
		return Catalog{}, err
	}
	catalog := Catalog{RegionID: c.cfg.RegionID, AZName: c.cfg.AZName, Images: images,
		SystemDisks: c.cfg.SystemDisks, DataDisks: c.cfg.DataDisks, MaxDataDisks: c.cfg.MaxDataDisks}
	for _, f := range result.Flavors {
		if !f.Available || !slices.Contains(f.Zones, c.cfg.AZName) || f.ID == "" || f.Name == "" || f.VCPU < 1 || f.RAMGB < 1 {
			continue
		}
		catalog.Flavors = append(catalog.Flavors, Flavor{ID: f.ID, Name: f.Name, VCPU: f.VCPU, RAMGB: f.RAMGB,
			CPUInfo: f.CPUInfo, Series: f.Series,
			GPUCount: f.GPUCount, GPUType: f.GPUType, MaxDataDisks: max(0, min(f.DiskCount, c.cfg.MaxDataDisks))})
	}
	if len(catalog.Flavors) == 0 {
		return Catalog{}, errors.New("ctyun rental has no available Foshan 7 stock")
	}
	sort.Slice(catalog.Flavors, func(i, j int) bool { return catalog.Flavors[i].Name < catalog.Flavors[j].Name })
	catalog.RefreshedAt = time.Now().UTC()
	snapshot := catalogSnapshot{Scope: catalogScope(c.cfg), RefreshedAt: catalog.RefreshedAt, Catalog: catalog}
	if err := c.saveCatalog(snapshot); err != nil {
		return Catalog{}, err
	}
	c.mu.Lock()
	c.catalog = snapshot
	c.mu.Unlock()
	return catalog, nil
}

func (c *Client) refreshImages(ctx context.Context) ([]Image, error) {
	approved := make(map[string]Image, len(c.cfg.Images))
	var images []Image
	for _, image := range c.cfg.Images {
		if image.Type == 1 {
			approved[image.ID] = image
		} else {
			images = append(images, image)
		}
	}
	const pageSize = 200
	seen := 0
	for page := 1; page <= maxListPages && len(approved) > 0; page++ {
		var result struct {
			Images []struct {
				ID         string `json:"imageID"`
				Name       string `json:"imageName"`
				Status     string `json:"imageStatus"`
				OS         string `json:"osType"`
				Visibility int    `json:"imageVisibilityCode"`
				DiskGB     int    `json:"diskSize"`
			} `json:"images"`
			TotalCount *int `json:"totalCount"`
		}
		err := c.call(ctx, "ims", "ListImage", &result, "--regionID", c.cfg.RegionID, "--imageVisibilityCode", "1", "--osTypeCode", "1",
			"--pageNo", strconv.Itoa(page), "--pageSize", strconv.Itoa(pageSize))
		if err != nil {
			return nil, err
		}
		seen += len(result.Images)
		if result.TotalCount == nil || seen > *result.TotalCount || (len(result.Images) == 0 && seen < *result.TotalCount) {
			return nil, errors.New("ctyun ListImage: incomplete pagination")
		}
		for _, listed := range result.Images {
			image, ok := approved[listed.ID]
			if !ok || listed.Status != "active" || listed.OS != "linux" || listed.Visibility != 1 || listed.DiskGB < 0 || listed.DiskGB > 2048 {
				continue
			}
			image.Name = firstNonempty(listed.Name, image.Name)
			image.MinDiskGB = max(image.MinDiskGB, listed.DiskGB)
			images = append(images, image)
			delete(approved, image.ID)
		}
		if seen == *result.TotalCount {
			break
		}
		if page == maxListPages && len(approved) > 0 {
			return nil, errors.New("ctyun ListImage: pagination exceeded limit")
		}
	}
	if len(images) == 0 {
		return nil, errors.New("ctyun rental has no configured Linux image available")
	}
	sort.Slice(images, func(i, j int) bool { return images[i].ID < images[j].ID })
	return images, nil
}

func (c *Client) validateSpec(ctx context.Context, spec Spec) (Flavor, Image, error) {
	var flavor Flavor
	var image Image
	if spec.BandwidthMbps < 1 || spec.BandwidthMbps > 300 || !diskWithin(c.cfg.SystemDisks, spec.SystemDiskType, spec.SystemDiskGB) || len(spec.DataDisks) > c.cfg.MaxDataDisks {
		return flavor, image, errors.New("ctyun rental disk or bandwidth outside allowed limits")
	}
	for _, disk := range spec.DataDisks {
		if !diskWithin(c.cfg.DataDisks, disk.Type, disk.SizeGB) {
			return flavor, image, errors.New("ctyun rental data disk outside allowed limits")
		}
	}
	catalog, err := c.Catalog(ctx)
	if err != nil {
		return flavor, image, err
	}
	for _, candidate := range catalog.Images {
		if candidate.ID == spec.ImageID {
			image = candidate
			break
		}
	}
	if image.ID == "" || spec.SystemDiskGB < image.MinDiskGB {
		return flavor, image, errors.New("ctyun rental image or system disk outside allowed limits")
	}
	for _, f := range catalog.Flavors {
		if f.Name == spec.FlavorName && len(spec.DataDisks) <= f.MaxDataDisks {
			if !cpuArchMatches(f.CPUInfo, image.CPUType) {
				return f, image, fmt.Errorf("%w: flavor=%s cpu=%s image_cpu=%s",
					ErrArchitectureMismatch, f.Name, firstNonempty(f.CPUInfo, "x86"), firstNonempty(image.CPUType, "x86"))
			}
			return f, image, nil
		}
	}
	return flavor, image, errors.New("ctyun rental flavor is unavailable for the requested disks")
}

// ErrArchitectureMismatch reports a flavor whose CPU architecture the selected
// image cannot boot. The provider only rejects this at create time, which used
// to burn the whole delivery window.
var ErrArchitectureMismatch = errors.New("ctyun rental flavor architecture does not match the image")

// cpuArch folds the provider's labels into x86, arm or hygon. An empty label
// means x86: that is what the configured images run today.
func cpuArch(label string) string {
	normalized := strings.ToLower(strings.TrimSpace(label))
	switch {
	case normalized == "":
		return "x86"
	case strings.Contains(normalized, "hygon"), strings.Contains(normalized, "海光"):
		return "hygon"
	case strings.Contains(normalized, "arm"), strings.Contains(normalized, "aarch64"),
		strings.Contains(normalized, "鲲鹏"), strings.Contains(normalized, "kunpeng"):
		return "arm"
	case strings.Contains(normalized, "x86"), strings.Contains(normalized, "intel"),
		strings.Contains(normalized, "amd"), strings.Contains(normalized, "amd64"):
		return "x86"
	default:
		return normalized
	}
}

func cpuArchMatches(flavorCPU, imageCPU string) bool {
	return cpuArch(flavorCPU) == cpuArch(imageCPU)
}

func diskWithin(limits []DiskLimit, diskType string, size int) bool {
	for _, limit := range limits {
		if diskType == limit.Type && size >= limit.MinGB && size <= limit.MaxGB {
			return true
		}
	}
	return false
}

func (c *Client) Quote(ctx context.Context, spec Spec) (Price, error) {
	if _, _, err := c.validateSpec(ctx, spec); err != nil {
		return Price{}, err
	}
	spec.DataDisks = slices.Clone(spec.DataDisks)
	key := jsonArg(spec)
	request := c.requests.DoChan("price:"+key, func() (any, error) {
		c.mu.Lock()
		cached := c.prices[key]
		c.mu.Unlock()
		if time.Now().Before(cached.expires) {
			return cached.value, nil
		}
		price, err := c.fetchQuote(context.WithoutCancel(ctx), spec)
		if err != nil {
			return Price{}, err
		}
		now := time.Now()
		c.mu.Lock()
		for k, v := range c.prices {
			if !now.Before(v.expires) {
				delete(c.prices, k)
			}
		}
		if len(c.prices) < 1024 {
			c.prices[key] = cachedPrice{price, now.Add(priceTTL)}
		}
		c.mu.Unlock()
		return price, nil
	})
	select {
	case <-ctx.Done():
		return Price{}, ctx.Err()
	case result := <-request:
		if result.Err != nil {
			return Price{}, result.Err
		}
		return result.Val.(Price), nil
	}
}

type orderPrice struct {
	Total     json.RawMessage `json:"totalPrice"`
	Succeeded *bool           `json:"isSucceed"`
	SubOrders []struct {
		Items []struct {
			ResourceType string          `json:"resourceType"`
			Total        json.RawMessage `json:"totalPrice"`
		} `json:"orderItemPrices"`
	} `json:"subOrderPrices"`
}

type cloudDisk struct {
	Type   string `json:"diskType"`
	SizeGB int    `json:"diskSize"`
}

func diskArgs(disks []DiskSpec) []cloudDisk {
	out := make([]cloudDisk, len(disks))
	for i, disk := range disks {
		out[i] = cloudDisk{disk.Type, disk.SizeGB}
	}
	return out
}

func (c *Client) fetchQuote(ctx context.Context, spec Spec) (Price, error) {
	var compute, eip orderPrice
	args := []string{"--regionID", c.cfg.RegionID, "--resourceType", "VM", "--onDemand", "true", "--count", "1",
		"--flavorName", spec.FlavorName, "--imageUUID", spec.ImageID, "--sysDiskSize", strconv.Itoa(spec.SystemDiskGB), "--sysDiskType", spec.SystemDiskType}
	if len(spec.DataDisks) > 0 {
		args = append(args, "--disks", jsonArg(diskArgs(spec.DataDisks)))
	}
	if err := c.call(ctx, "common", "QueryOrderNewPrice", &compute, args...); err != nil {
		return Price{}, err
	}
	hourly, ok := quoteUnits(compute.Total)
	if !ok || (compute.Succeeded != nil && !*compute.Succeeded) {
		return Price{}, errors.New("ctyun rental invalid ECS hourly quote")
	}
	if len(spec.DataDisks) > 0 {
		var diskItems int
		for _, sub := range compute.SubOrders {
			for _, item := range sub.Items {
				if item.ResourceType == "EBS" {
					diskItems++
				}
			}
		}
		if diskItems < 1+len(spec.DataDisks) {
			return Price{}, errors.New("ctyun rental quote does not account for all requested disks")
		}
	}
	token, err := randomToken()
	if err != nil {
		return Price{}, err
	}
	if err := c.call(ctx, "eip", "QueryEipCreatePrice", &eip, "--regionID", c.cfg.RegionID, "--cycleType", "on_demand",
		"--demandBillingType", "upflowc", "--bandwidth", strconv.Itoa(spec.BandwidthMbps), "--name", "cats-rental-quote", "--clientToken", token); err != nil {
		return Price{}, err
	}
	var traffic int64
	for _, sub := range eip.SubOrders {
		for _, item := range sub.Items {
			if item.ResourceType != "NETWORK" {
				continue
			}
			units, valid := quoteUnits(item.Total)
			if !valid || traffic != 0 {
				return Price{}, errors.New("ctyun rental ambiguous EIP traffic quote")
			}
			traffic = units
		}
	}
	if traffic == 0 {
		return Price{}, errors.New("ctyun rental missing EIP traffic price")
	}
	return Price{HourlyUnits: hourly, TrafficUnitsPerGB: traffic}, nil
}

// allowedFlavors applies the configured family filters. A family is the part of
// the flavor name before the first dot, for example hs3vne in hs3vne.small.1.
// Families whose CPU architecture has no matching image must be denied, because
// the provider rejects the create instead of falling back.
func (c *Client) allowedFlavors(flavors []Flavor) []Flavor {
	if len(c.cfg.FlavorFamilyAllowlist) == 0 && len(c.cfg.FlavorFamilyDenylist) == 0 {
		return slices.Clone(flavors)
	}
	allowed := make([]Flavor, 0, len(flavors))
	for _, flavor := range flavors {
		family, _, _ := strings.Cut(flavor.Name, ".")
		if len(c.cfg.FlavorFamilyAllowlist) != 0 && !flavorFamilyListed(c.cfg.FlavorFamilyAllowlist, family) {
			continue
		}
		if flavorFamilyListed(c.cfg.FlavorFamilyDenylist, family) {
			continue
		}
		allowed = append(allowed, flavor)
	}
	return allowed
}

func flavorFamilyListed(families []string, family string) bool {
	for _, candidate := range families {
		if strings.EqualFold(candidate, family) {
			return true
		}
	}
	return false
}
