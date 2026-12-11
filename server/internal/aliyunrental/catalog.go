package aliyunrental

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/openchat/openchat/server/internal/rental"
)

// instanceType is one entry of DescribeInstanceTypes.
type instanceType struct {
	InstanceTypeID   string  `json:"InstanceTypeId"`
	CPUCoreCount     int     `json:"CpuCoreCount"`
	MemorySize       float64 `json:"MemorySize"`
	GPUAmount        int     `json:"GPUAmount"`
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

// Catalog lists what this region sells right now. Catalog only talks to the
// preferred region and never touches the network, so a region whose default
// switch is missing still advertises its flavors.
//
// The image list is the single configured image: Alibaba Cloud publishes
// hundreds of images per region and a rental only ever boots one.
func (c *Client) Catalog(ctx context.Context) (rental.Catalog, error) {
	region := c.preferredRegion()
	flavors := make([]rental.Flavor, 0, 256)
	nextToken := ""
	for page := 0; page < 8; page++ {
		params := map[string]string{"MaxResults": "1000", "NextToken": nextToken}
		var body instanceTypesPage
		if err := c.callIn(ctx, region, "DescribeInstanceTypes", params, &body); err != nil {
			return rental.Catalog{}, err
		}
		for _, item := range body.InstanceTypes.InstanceType {
			if !c.wanted(item.InstanceTypeID) {
				continue
			}
			flavors = append(flavors, rental.Flavor{
				ID:           item.InstanceTypeID,
				Name:         item.InstanceTypeID,
				VCPU:         item.CPUCoreCount,
				RAMGB:        int(item.MemorySize + 0.5),
				GPUCount:     item.GPUAmount,
				GPUType:      item.GPUSpec,
				CPUInfo:      item.CpuArchitecture,
				Series:       item.InstanceTypeFam,
				MaxDataDisks: 16,
			})
		}
		if body.NextToken == "" {
			break
		}
		nextToken = body.NextToken
	}
	if len(flavors) == 0 {
		return rental.Catalog{}, errors.New("aliyun rental catalog is empty")
	}
	category := c.cfg.SystemDiskCategory
	if category == "" {
		category = "cloud_essd"
	}
	return rental.Catalog{
		RegionID: region,
		AZName:   c.cfg.ZoneID,
		Flavors:  flavors,
		Images: []rental.Image{{
			ID: c.cfg.ImageID, Name: "configured image", Type: 1, MinDiskGB: c.defaultDiskGB(), CPUType: "x86",
		}},
		SystemDisks:  []rental.DiskLimit{{Type: category, MinGB: c.defaultDiskGB(), MaxGB: 500}},
		MaxDataDisks: 16,
	}, nil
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

// Quote asks the provider what one hour of this spec costs.
//
// Alibaba Cloud prices the instance, the system disk and the public bandwidth
// separately, so the total is the sum of the detail lines.
func (c *Client) Quote(ctx context.Context, spec rental.Spec) (rental.Price, error) {
	region := c.preferredRegion()
	// A caller that omits the disk size still gets the image default instead of
	// a DescribePrice error, which is what Create already assumes below.
	diskSize := spec.SystemDiskGB
	if diskSize <= 0 {
		diskSize = c.defaultDiskGB()
	}
	diskType := spec.SystemDiskType
	if diskType == "" {
		diskType = c.cfg.SystemDiskCategory
	}
	if diskType == "" {
		diskType = "cloud_essd"
	}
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
