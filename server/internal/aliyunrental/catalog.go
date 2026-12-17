package aliyunrental

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/openchat/openchat/server/internal/rental"
)

// instanceType is one entry of DescribeInstanceTypes.
type instanceType struct {
	InstanceTypeID   string  `json:"InstanceTypeId"`
	CPUCoreCount     int     `json:"CpuCoreCount"`
	MemorySize       float64 `json:"MemorySize"`
	GPUAmount        *int    `json:"GPUAmount"`
	GPUMemorySize    float64 `json:"GPUMemorySize"`
	GPUSpec          string  `json:"GPUSpec"`
	InstanceTypeFam  string  `json:"InstanceTypeFamily"`
	LocalStorageGB   int     `json:"LocalStorageCapacity"`
	CpuArchitecture  string  `json:"CpuArchitecture"`
	PhysicalProcType string  `json:"PhysicalProcessorModel"`
}

type instanceTypesPage struct {
	InstanceTypes struct {
		InstanceType []instanceType `json:"InstanceType"`
	} `json:"InstanceTypes"`
	NextToken string `json:"NextToken"`
}

func (item instanceType) flavor() rental.Flavor {
	count := 0
	if item.GPUAmount != nil {
		count = *item.GPUAmount
	}
	return rental.Flavor{
		ID: item.InstanceTypeID, Name: item.InstanceTypeID,
		VCPU: item.CPUCoreCount, RAMGB: int(item.MemorySize + 0.5),
		GPUCount: count, GPUType: normalizeGPUType(item.GPUSpec), GPUMemoryGiB: item.GPUMemorySize,
		CPUInfo: item.CpuArchitecture, Series: item.InstanceTypeFam,
	}
}

// QuoteHardware looks up only the quoted types in the pricing region. The
// DescribeInstanceTypes filter accepts at most ten IDs per request.
func (c *Client) QuoteHardware(ctx context.Context, names []string) map[string]rental.Hardware {
	out := make(map[string]rental.Hardware)
	for batch := range slices.Chunk(names, 10) {
		params := make(map[string]string)
		for i, name := range batch {
			params["InstanceTypes."+strconv.Itoa(i+1)] = name
		}
		var body instanceTypesPage
		if err := c.callIn(ctx, c.preferredRegion(), "DescribeInstanceTypes", params, &body); err != nil {
			break
		}
		for _, item := range body.InstanceTypes.InstanceType {
			if slices.Contains(batch, item.InstanceTypeID) {
				out[item.InstanceTypeID] = rental.Hardware{
					VCPU: item.CPUCoreCount, MemoryGiB: item.MemorySize, GPUCount: item.GPUAmount,
					GPUType: normalizeGPUType(item.GPUSpec), GPUMemoryGiB: item.GPUMemorySize,
				}
			}
		}
	}
	return out
}

// Visit complete pages as they arrive. Only public discovery may use partial results.
func (c *Client) visitInstanceTypes(ctx context.Context, region string, visit func(instanceType)) error {
	seen := make(map[string]bool)
	params := map[string]string{"MaxResults": "1000"}
	for page := 0; page < 8; page++ {
		var body instanceTypesPage
		if err := c.callIn(ctx, region, "DescribeInstanceTypes", params, &body); err != nil {
			return err
		}
		for _, item := range body.InstanceTypes.InstanceType {
			if strings.TrimSpace(item.InstanceTypeID) != "" {
				visit(item)
			}
		}
		if body.NextToken == "" {
			return nil
		}
		if seen[body.NextToken] {
			break
		}
		seen[body.NextToken] = true
		params["NextToken"] = body.NextToken
	}
	return errors.New("aliyun rental catalog pagination incomplete")
}

// Catalog is the preferred-region rental selection, never the public discovery list.
func (c *Client) Catalog(ctx context.Context) (rental.Catalog, error) {
	region := c.preferredRegion()
	var flavors []rental.Flavor
	err := c.visitInstanceTypes(ctx, region, func(item instanceType) {
		if c.wanted(item.InstanceTypeID) {
			flavors = append(flavors, item.flavor())
		}
	})
	if err != nil {
		return rental.Catalog{}, err
	}
	if len(flavors) == 0 {
		return rental.Catalog{}, errors.New("aliyun rental catalog is empty")
	}
	return c.catalogOptions(region, flavors), nil
}

func (c *Client) catalogOptions(region string, flavors []rental.Flavor) rental.Catalog {
	_, category := c.systemDisk(rental.Spec{})
	disks := []rental.DiskLimit{{Type: category, MinGB: c.defaultDiskGB(), MaxGB: 500}}
	if len(c.cfg.SystemDiskByInstanceType) > 0 {
		for i, f := range flavors {
			if !c.wanted(f.ID) {
				continue
			}
			_, disk := c.systemDisk(rental.Spec{FlavorName: f.ID})
			flavors[i].DiskType = disk
			if !slices.ContainsFunc(disks, func(d rental.DiskLimit) bool { return d.Type == disk }) {
				disks = append(disks, rental.DiskLimit{Type: disk, MinGB: c.defaultDiskGB(), MaxGB: 500})
			}
		}
	}
	return rental.Catalog{
		RegionID: region,
		AZName:   c.cfg.ZoneID,
		Flavors:  flavors,
		Images: []rental.Image{{
			ID: c.cfg.ImageID, Name: "configured image", Type: 1, MinDiskGB: c.defaultDiskGB(), CPUType: "x86",
		}},
		SystemDisks: disks,
		RefreshedAt: c.now().UTC(),
	}
}

// wanted applies the optional instance type filter.
func (c *Client) wanted(instanceTypeID string) bool {
	if len(c.cfg.InstanceTypes) == 0 {
		return true
	}
	for _, allowed := range c.cfg.InstanceTypes {
		if allowed == instanceTypeID {
			return true
		}
	}
	return false
}

type priceResponse struct {
	PriceInfo struct {
		Price struct {
			Currency    string  `json:"Currency"`
			TradePrice  float64 `json:"TradePrice"`
			DetailInfos struct {
				DetailInfo []struct {
					Price float64 `json:"Price"`
				} `json:"DetailInfo"`
			} `json:"DetailInfos"`
		} `json:"Price"`
	} `json:"PriceInfo"`
}

// purchaseStrategy converts the public purchasing mode into Aliyun's strategy.
// Leaving the strategy unset preserves the existing on-demand request.
func purchaseStrategy(mode string) (string, error) {
	switch mode {
	case "", rental.PurchaseOnDemand:
		return "", nil
	case rental.PurchaseSpot:
		return "SpotAsPriceGo", nil
	default:
		return "", fmt.Errorf("%w: unsupported purchase mode", ErrRejected)
	}
}

// Quote asks the provider what one hour of this spec costs.
//
// Alibaba Cloud prices the instance, the system disk and the public bandwidth
// separately, so the total is the sum of the detail lines.
func (c *Client) validateRentalSpec(spec rental.Spec) error {
	size, disk := c.systemDisk(spec)
	_, supportedDisk := c.systemDisk(rental.Spec{FlavorName: spec.FlavorName})
	if strings.TrimSpace(spec.FlavorName) == "" || !c.wanted(spec.FlavorName) || (spec.ImageID != "" && spec.ImageID != c.cfg.ImageID) || disk != supportedDisk || size < c.defaultDiskGB() || size > 500 || len(spec.DataDisks) != 0 {
		return fmt.Errorf("%w: instance, image or disk is not in the rental catalog", ErrRejected)
	}
	return nil
}

func (c *Client) Quote(ctx context.Context, spec rental.Spec) (rental.Price, error) {
	if err := c.validateRentalSpec(spec); err != nil {
		return rental.Price{}, err
	}
	region := c.preferredRegion()
	diskSize, diskType := c.systemDisk(spec)
	bandwidth := spec.BandwidthMbps
	if bandwidth <= 0 {
		bandwidth = c.cfg.InternetMaxBandwidthOut
	}
	if bandwidth <= 0 {
		bandwidth = 100
	}
	params := map[string]string{
		"RegionId":                region,
		"ResourceType":            "instance",
		"InstanceType":            spec.FlavorName,
		"PriceUnit":               "Hour",
		"Amount":                  "1",
		"InstanceNetworkType":     "vpc",
		"InternetChargeType":      "PayByTraffic",
		"InternetMaxBandwidthOut": strconv.Itoa(bandwidth),
		"SystemDisk.Category":     diskType,
		"SystemDisk.Size":         strconv.Itoa(diskSize),
	}
	strategy, err := purchaseStrategy(spec.PurchaseMode)
	if err != nil {
		return rental.Price{}, err
	}
	if strategy != "" {
		params["SpotStrategy"] = strategy
	}
	var body priceResponse
	if err := c.callIn(ctx, region, "DescribePrice", params, &body); err != nil {
		return rental.Price{}, err
	}
	total := body.PriceInfo.Price.TradePrice
	if total <= 0 {
		for _, detail := range body.PriceInfo.Price.DetailInfos.DetailInfo {
			total += detail.Price
		}
	}
	if total <= 0 {
		return rental.Price{}, fmt.Errorf("aliyun rental quote for %s is unavailable", spec.FlavorName)
	}
	// Traffic is charged per GB by the API, not folded into the hourly total.
	// The platform bills egress separately only when a public IP exists; a
	// placeholder keeps the max-units calculation conservative.
	return rental.Price{
		HourlyUnits:       priceUnits(total),
		TrafficUnitsPerGB: priceUnits(0.8),
	}, nil
}

// normalizeGPUType trims the vendor prefix so catalogs read consistently.
func normalizeGPUType(value string) string {
	return strings.TrimSpace(value)
}
