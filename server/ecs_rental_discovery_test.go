package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/aliyunrental"
	"github.com/openchat/openchat/server/internal/rental"
)

func TestECSAliyunDiscoveryAndRentalBoundary(t *testing.T) {
	cfg := aliyunrental.Config{RegionID: "cn-a", Regions: []string{"cn-a", "cn-b", "cn-a", "cn-c"}, ImageID: "image", InstanceTypes: []string{"ecs.l20"}}
	var scans, prices atomic.Int32
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		q := r.URL.Query()
		var body string
		switch q.Get("Action") {
		case "DescribeInstanceTypes":
			scans.Add(1)
			switch r.Host + "/" + q.Get("NextToken") {
			case "ecs.cn-a.aliyuncs.com/":
				body = `{"NextToken":"page+2","InstanceTypes":{"InstanceType":[{"InstanceTypeId":"ecs.cpu"},{"InstanceTypeId":"ecs.l20","GPUSpec":"NVIDIA L20","GPUAmount":1,"CpuArchitecture":"x86_64"}]}}`
			case "ecs.cn-a.aliyuncs.com/page+2":
				body = `{"InstanceTypes":{"InstanceType":[{"InstanceTypeId":"ecs.a100","GPUSpec":"NVIDIA A100","GPUAmount":2,"CpuCoreCount":16,"MemorySize":128.5,"CpuArchitecture":"x86_64"}]}}`
			case "ecs.cn-b.aliyuncs.com/":
				body = `{"InstanceTypes":{"InstanceType":[{"InstanceTypeId":"ecs.a100","GPUAmount":2},{"InstanceTypeId":"ecs.a100","GPUAmount":2},{"InstanceTypeId":"ecs.other","GPUAmount":1,"CpuArchitecture":"aarch64"}]}}`
			case "ecs.cn-c.aliyuncs.com/":
				return nil, errors.New("endpoint unavailable")
			default:
				t.Errorf("unexpected endpoint or token %v", r.URL)
			}
		case "DescribePrice":
			prices.Add(1)
			if q.Get("InstanceType") != "ecs.l20" {
				t.Errorf("unexpected price request %v", q)
			}
			body = `{"PriceInfo":{"Price":{"TradePrice":1.5}}}`
		default:
			t.Errorf("unexpected provider action %v", q)
			return nil, errors.New("unexpected request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	client := aliyunrental.NewWithHTTP(cfg, "test", "test", &http.Client{Transport: transport}, time.Now)
	h := ECSRentalHandler{clouds: map[string]ecsCloud{"aliyun": client}, cfg: ecsRentalConfig{AllAccounts: true, MaxMachines: 1, MaxDurationSeconds: 3600}}
	get := func(q ecsCatalogQuery) map[string]any {
		t.Helper()
		res, raw, err := h.call(t.Context(), 7, 0, ecsRentalArgs{Provider: "aliyun", Action: "catalog", CatalogQuery: q})
		if err != nil || res == nil || res.IsError {
			t.Fatalf("catalog failed: %v %v", res, err)
		}
		return raw.(map[string]any)["catalog"].(map[string]any)
	}
	all := get(ecsCatalogQuery{})
	rows := all["flavors"].([]ecsCatalogFlavor)
	if len(rows) != 3 || rows[0].ID != "ecs.l20" || !*rows[0].RentalEnabled || rows[0].Issue != "" || rows[1].ID != "ecs.a100" || *rows[1].RentalEnabled || rows[1].Issue != "rental_not_enabled" || len(rows[1].CompatibleImageIDs) != 0 {
		t.Fatal(rows)
	}
	if all["flavor_counts"].(map[string]int)["compatible"] != 1 || all["live_stock_included"] != false || all["discovery_partial"] != true || !slices.Equal(all["incomplete_region_ids"].([]string), []string{"cn-c"}) {
		t.Fatal(all)
	}
	encoded, err := json.Marshal(rows[1])
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{`"region_ids":["cn-a","cn-b"]`, `"rental_enabled":false`, `"gpu_type":"NVIDIA A100"`, `"gpu_count":2`, `"ram_gb":128.5`, `"vcpu":16`} {
		if !strings.Contains(string(encoded), field) {
			t.Errorf("missing %s in %s", field, encoded)
		}
	}
	first := get(ecsCatalogQuery{Kind: "gpu", Limit: 1})
	second := get(ecsCatalogQuery{Kind: "gpu", Offset: 1, Limit: 2})
	if first["matched_flavors"] != 3 || first["next_offset"] != 1 || second["next_offset"] != nil || second["flavors"].([]ecsCatalogFlavor)[0].ID != "ecs.a100" {
		t.Fatal(first, second)
	}
	for query, want := range map[ecsCatalogQuery]int{
		{GPUModel: "a100"}:                   1,
		{Kind: "gpu", Architecture: "arm"}:   1,
		{Kind: "cpu"}:                        0,
		{ImageID: "image"}:                   1,
		{ImageID: "image", GPUModel: "A100"}: 0,
	} {
		if got := get(query)["matched_flavors"]; got != want {
			t.Errorf("%+v matched %v, want %d", query, got, want)
		}
	}
	if scans.Load() != 4 || prices.Load() != 0 {
		t.Fatalf("discovery calls: scans=%d prices=%d", scans.Load(), prices.Load())
	}
	internal, err := client.Catalog(t.Context())
	if err != nil || len(internal.Flavors) != 1 || internal.Flavors[0].ID != "ecs.l20" {
		t.Fatalf("internal catalog: %+v %v", internal, err)
	}
	for _, tc := range []struct{ action, sku string }{{"stock", "ecs.a100"}, {"preview", "ecs.a100"}, {"quote", "ecs.a100"}, {"preview", "ecs.l20"}} {
		request := fmt.Sprintf(`{"machines":[{"flavor":%q,"duration_seconds":300,"bandwidth_mbps":10,"egress_budget_gb":1}]}`, tc.sku)
		res, _, err := h.call(t.Context(), 7, 0, ecsRentalArgs{Provider: "aliyun", Action: tc.action, Rental: json.RawMessage(request), StockQuery: ecsStockQuery{Flavor: tc.sku}})
		if err != nil || res == nil || res.IsError != (tc.sku == "ecs.a100") {
			t.Fatalf("%+v: %v %v", tc, res, err)
		}
	}
	if _, err := client.Create(t.Context(), rental.Spec{FlavorName: "ecs.a100"}, "test", "token", "", ""); !errors.Is(err, aliyunrental.ErrRejected) || prices.Load() != 1 {
		t.Fatalf("create err=%v prices=%d", err, prices.Load())
	}
}
