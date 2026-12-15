package aliyunrental

import (
	"fmt"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

func TestAliyunDiscoveryPartialRetryAndCache(t *testing.T) {
	var calls atomic.Int32
	c, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch calls.Add(1) {
		case 1:
			w.WriteHeader(http.StatusTooManyRequests)
		case 2, 3:
			fmt.Fprint(w, `{"NextToken":"loop","InstanceTypes":{"InstanceType":[{"InstanceTypeId":"ecs.a","GPUSpec":"A100"}]}}`)
		default:
			fmt.Fprint(w, `{"InstanceTypes":{"InstanceType":[{"InstanceTypeId":"ecs.b","GPUAmount":1}]}}`)
		}
	})
	c.cfg.InstanceTypes = []string{"ecs.l20"}
	now := c.now()
	c.now = func() time.Time { return now }
	for range 2 {
		if _, err := c.DiscoverCatalog(t.Context()); err == nil || calls.Load() != 1 {
			t.Fatalf("expected cached failure, calls=%d err=%v", calls.Load(), err)
		}
	}
	now = now.Add(time.Minute)
	for range 2 {
		partial, err := c.DiscoverCatalog(t.Context())
		if err != nil || calls.Load() != 3 || !slices.Equal(partial.IncompleteRegionIDs, []string{c.cfg.RegionID}) || len(partial.Catalog.Flavors) != 1 || partial.Catalog.Flavors[0].ID != "ecs.a" || partial.ByID["ecs.a"].RentalEnabled {
			t.Fatalf("partial=%+v err=%v calls=%d", partial, err, calls.Load())
		}
	}
	for _, minutes := range []int{1, 5} {
		now = now.Add(time.Duration(minutes) * time.Minute)
		full, err := c.DiscoverCatalog(t.Context())
		if err != nil || calls.Load() != 4 || len(full.IncompleteRegionIDs) != 0 || len(full.Catalog.Flavors) != 1 || full.Catalog.Flavors[0].ID != "ecs.b" {
			t.Fatalf("full=%+v err=%v calls=%d", full, err, calls.Load())
		}
	}
}
