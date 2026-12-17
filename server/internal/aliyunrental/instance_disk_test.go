package aliyunrental

import (
	"errors"
	"net/http"
	"testing"

	"github.com/openchat/openchat/server/internal/rental"
)

func TestAliyunInstanceDiskOverride(t *testing.T) {
	cfg := Config{RegionID: "cn-hangzhou", ImageID: "img", SystemDiskGB: 100,
		InstanceTypes: []string{"ecs.old", "ecs.new"}, SystemDiskByInstanceType: map[string]string{"ecs.old": "cloud_ssd"}}
	if _, err := New(cfg, "test", "test"); err != nil {
		t.Fatal(err)
	}
	client := newFakeClient(t, cfg, func(w http.ResponseWriter, r *http.Request, region string) {
		q := r.URL.Query()
		switch q.Get("Action") {
		case "DescribeInstanceTypes":
			writeJSON(w, `{"InstanceTypes":{"InstanceType":[{"InstanceTypeId":"ecs.old","GPUAmount":1},{"InstanceTypeId":"ecs.new","GPUAmount":1},{"InstanceTypeId":"ecs.hidden","GPUAmount":1}]}}`)
			return
		case "DescribeAvailableResource":
			if q.Get("SystemDiskCategory") != "cloud_ssd" {
				t.Error("stock used wrong disk")
			}
		case "DescribePrice", "RunInstances":
			if q.Get("SystemDisk.Category") != "cloud_ssd" || q.Get("SystemDisk.Size") != "100" || q.Get("InstanceType") != "ecs.old" {
				t.Error("wrong disk or flavor in provider request")
			}
			if q.Get("Action") == "DescribePrice" {
				writeJSON(w, `{"PriceInfo":{"Price":{"TradePrice":1.1}}}`)
			} else {
				writeJSON(w, `{"InstanceIdSets":{"InstanceIdSet":["i-new"]}}`)
			}
			return
		}
		if !defaultNetwork(w, r, region) {
			t.Errorf("unexpected action %s", q.Get("Action"))
		}
	})
	cat, err := client.Catalog(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	discovery, err := client.DiscoverCatalog(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []rental.Catalog{cat, discovery.Catalog} {
		if len(c.SystemDisks) != 2 || c.SystemDisks[0].Type != "cloud_essd" || c.SystemDisks[1].Type != "cloud_ssd" || len(c.Flavors) < 2 || c.Flavors[0].DiskType != "cloud_ssd" || c.Flavors[1].DiskType != "cloud_essd" {
			t.Fatal(c)
		}
	}
	if len(cat.Flavors) != 2 || len(discovery.Catalog.Flavors) != 3 || discovery.Catalog.Flavors[2].DiskType != "" {
		t.Fatal("unexpected disk in discovery")
	}
	spec := rental.Spec{FlavorName: "ecs.old"}
	if _, err := client.Stock(t.Context(), spec); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Quote(t.Context(), spec); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Create(t.Context(), spec, "test-rental", "token", "test", ""); err != nil {
		t.Fatal(err)
	}
	m := rental.Machine{ID: "i-new", PublicIPAttached: true, Disks: []rental.Disk{{ID: "d-1", System: true, SizeGB: 100, Type: "cloud_ssd"}}}
	if !client.MatchesDisks(m, spec) {
		t.Fatal("delivery rejected configured SSD")
	}
	m.Disks[0].Type = "cloud_essd"
	if client.MatchesDisks(m, spec) {
		t.Fatal("delivery accepted wrong disk")
	}
	for _, bad := range []rental.Spec{{FlavorName: "ecs.old", SystemDiskType: "cloud_essd"}, {FlavorName: "ecs.new", SystemDiskType: "cloud_ssd"}, {FlavorName: "ecs.hidden", SystemDiskType: "cloud_ssd"}} {
		if _, err := client.Stock(t.Context(), bad); !errors.Is(err, ErrRejected) {
			t.Fatal("stock accepted invalid disk")
		}
		if _, err := client.Quote(t.Context(), bad); !errors.Is(err, ErrRejected) {
			t.Fatal("quote accepted invalid disk")
		}
		if _, err := client.Create(t.Context(), bad, "test-rental", "token", "test", ""); !errors.Is(err, ErrRejected) {
			t.Fatal("create accepted invalid disk")
		}
	}
}

func TestAliyunInvalidInstanceDiskConfig(t *testing.T) {
	for _, m := range []map[string]string{{"ecs.other": "cloud_ssd"}, {"ecs.enabled": ""}, {"ecs.enabled": "unknown"}, {"": "cloud_ssd"}} {
		cfg := Config{RegionID: "cn-hangzhou", ImageID: "img", InstanceTypes: []string{"ecs.enabled"}, SystemDiskByInstanceType: m}
		if _, err := New(cfg, "test", "test"); err == nil {
			t.Fatal("accepted invalid disk override")
		}
	}
}
