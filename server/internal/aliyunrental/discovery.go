package aliyunrental

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
	"golang.org/x/sync/errgroup"
	"golang.org/x/sync/singleflight"
)

// Discovery is a read-only snapshot for display, not an input to rental selection.
type Discovery struct {
	Catalog             rental.Catalog
	ByID                map[string]DiscoveryInfo
	IncompleteRegionIDs []string
}

type DiscoveryInfo struct {
	RegionIDs     []string // Endpoints that returned the type, not stock locations.
	RentalEnabled bool
	MemoryGB      float64 // Preserve fractional MemorySize in the public response.
}

type discoveryCache struct {
	group   singleflight.Group
	expires time.Time
	result  Discovery
	err     error
}

// DiscoverCatalog coalesces scans across filters and pages. All cache access is
// serialized by the same singleflight key. A caller may leave a shared scan early.
func (c *Client) DiscoverCatalog(ctx context.Context) (Discovery, error) {
	cache := &c.discovery
	ch := cache.group.DoChan("catalog", func() (any, error) {
		if c.now().Before(cache.expires) {
			return cache.result, cache.err
		}
		scan, cancel := context.WithTimeout(context.WithoutCancel(ctx), 12*time.Second)
		defer cancel()
		cache.result, cache.err = c.scanCatalog(scan)
		ttl := 10 * time.Minute
		if cache.err != nil || len(cache.result.IncompleteRegionIDs) > 0 {
			ttl = 30 * time.Second
		}
		cache.expires = c.now().Add(ttl)
		return cache.result, cache.err
	})
	select {
	case <-ctx.Done():
		return Discovery{}, ctx.Err()
	case result := <-ch:
		return result.Val.(Discovery), result.Err
	}
}

func (c *Client) scanCatalog(ctx context.Context) (Discovery, error) {
	regions := c.regions()
	type regionResult struct {
		items      []instanceType
		incomplete bool
	}
	results := make([]regionResult, len(regions))
	var group errgroup.Group
	group.SetLimit(3)
	for i, region := range regions {
		group.Go(func() error {
			query, cancel := context.WithTimeout(ctx, 6*time.Second)
			defer cancel()
			found := false
			err := c.visitInstanceTypes(query, region, func(item instanceType) {
				found = true
				if (item.GPUAmount != nil && *item.GPUAmount > 0) || normalizeGPUType(item.GPUSpec) != "" || c.wanted(item.InstanceTypeID) {
					results[i].items = append(results[i].items, item)
				}
			})
			results[i].incomplete = err != nil || !found
			return nil
		})
	}
	_ = group.Wait()

	// Merge in configuration order, independent of response timing.
	out := Discovery{ByID: make(map[string]DiscoveryInfo), IncompleteRegionIDs: []string{}}
	var flavors []rental.Flavor
	for i, result := range results {
		if result.incomplete {
			out.IncompleteRegionIDs = append(out.IncompleteRegionIDs, regions[i])
		}
		for _, item := range result.items {
			id := item.InstanceTypeID
			info, seen := out.ByID[id]
			if !seen {
				flavors = append(flavors, item.flavor())
				info.RentalEnabled = c.wanted(id)
				info.MemoryGB = item.MemorySize
			}
			if !slices.Contains(info.RegionIDs, regions[i]) {
				info.RegionIDs = append(info.RegionIDs, regions[i])
			}
			out.ByID[id] = info
		}
	}
	if len(flavors) == 0 && len(out.IncompleteRegionIDs) == len(regions) {
		return Discovery{}, errors.New("aliyun discovery unavailable")
	}
	out.Catalog = c.catalogOptions(c.preferredRegion(), flavors)
	return out, nil
}
