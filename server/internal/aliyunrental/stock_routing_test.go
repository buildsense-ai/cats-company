package aliyunrental

import (
	"errors"
	"net/http"
	"slices"
	"testing"

	"github.com/openchat/openchat/server/internal/rental"
)

func TestAliyunOrdersByExactSKUStock(t *testing.T) {
	const sku = "ecs.gn8is.2xlarge"
	const region = "cn-hangzhou"
	client := newFakeClient(t, Config{RegionID: region, VSwitchID: "pinned", ImageID: "img"}, func(w http.ResponseWriter, r *http.Request, _ string) {
		q := r.URL.Query()
		if q.Get("Action") != "DescribeAvailableResource" || q.Get("InstanceType") != sku || q.Get("SpotStrategy") != "SpotAsPriceGo" || q.Get("SystemDiskCategory") != "cloud_essd" || q.Get("NetworkCategory") != "vpc" {
			t.Errorf("stock request does not match provisioning: %v", q)
		}
		writeJSON(w, `{"AvailableZones":{"AvailableZone":[
		  {"ZoneId":"zone-a","StatusCategory":"WithStock","AvailableResources":{"AvailableResource":[{"SupportedResources":{"SupportedResource":[{"Value":"ecs.gn8is.2xlarge","Status":"SoldOut","StatusCategory":"WithoutStock"},{"Value":"ecs.unrelated","StatusCategory":"WithStock"}]}}]}},
		  {"ZoneId":"zone-b","StatusCategory":"WithStock"},
		  {"ZoneId":"zone-c","StatusCategory":"WithStock","AvailableResources":{"AvailableResource":[{"SupportedResources":{"SupportedResource":[{"Value":"ecs.gn8is.2xlarge","Status":"Available","StatusCategory":"WithStock"}]}}]}}
		]}}`)
	})
	network := map[string]string{"zone-a": "pinned", "zone-b": "unknown", "zone-c": "stocked"}
	if got := client.zoneOrder(t.Context(), region, sku, "cloud_essd", "SpotAsPriceGo", network); !slices.Equal(got, []string{"zone-c", "zone-b", "zone-a"}) {
		t.Fatalf("stock ranking = %v", got)
	}
}

func TestAliyunPreservesNoStockWhenFallbackHasNoNetwork(t *testing.T) {
	client := newFakeClient(t, Config{RegionID: "cn-hangzhou", Regions: []string{"cn-hangzhou", "cn-shanghai"}, ImageID: "img"}, func(w http.ResponseWriter, r *http.Request, region string) {
		if region == "cn-shanghai" {
			if r.URL.Query().Get("Action") != "DescribeVSwitches" {
				t.Error("fallback without a switch must not try creation")
			}
			writeJSON(w, `{"TotalCount":0,"VSwitches":{"VSwitch":[]}}`)
			return
		}
		if defaultNetwork(w, r, region) {
			return
		}
		if r.URL.Query().Get("Action") != "RunInstances" {
			t.Error("unexpected primary API action")
		}
		w.WriteHeader(http.StatusForbidden)
		writeJSON(w, `{"Code":"OperationDenied.NoStock"}`)
	})
	_, err := client.Create(t.Context(), rental.Spec{FlavorName: "ecs.gn8is.2xlarge"}, "rental-test", "token", "", "")
	if !errors.Is(err, ErrRejected) || !errors.Is(err, errNoSwitch) || ErrorCode(err) != "OperationDenied.NoStock" {
		t.Fatalf("lost definitive create rejection in fallback: %v", err)
	}
}

func TestAliyunSameVPCFallbackRequiresOptIn(t *testing.T) {
	for _, tc := range []struct {
		name     string
		fallback bool
		zone     string
		want     int
	}{{"disabled", false, "", 1}, {"enabled", true, "", 2}, {"explicit zone", true, "zone-a", 1}} {
		t.Run(tc.name, func(t *testing.T) {
			client := newFakeClient(t, Config{RegionID: "cn-hangzhou", VSwitchID: "pinned", ImageID: "img", ZoneID: tc.zone, AllowSameVPCFallback: tc.fallback}, func(w http.ResponseWriter, r *http.Request, _ string) {
				q := r.URL.Query()
				if q.Get("Action") != "DescribeVSwitches" {
					t.Error("unexpected discovery action")
				}
				switch {
				case q.Get("VSwitchId") == "pinned":
					writeJSON(w, `{"TotalCount":1,"VSwitches":{"VSwitch":[{"VSwitchId":"pinned","ZoneId":"zone-a","VpcId":"vpc-approved"}]}}`)
				case q.Get("VpcId") == "vpc-approved" && tc.want == 2:
					writeJSON(w, `{"TotalCount":3,"VSwitches":{"VSwitch":[{"VSwitchId":"peer","ZoneId":"zone-b","VpcId":"vpc-approved"},{"VSwitchId":"foreign","ZoneId":"zone-c","VpcId":"vpc-other"},{"VSwitchId":"same-zone","ZoneId":"zone-a","VpcId":"vpc-approved"}]}}`)
				default:
					t.Error("discovery queried an unapproved scope")
					writeJSON(w, `{}`)
				}
			})
			switches, vpc, err := client.discoverSwitches(t.Context(), "cn-hangzhou")
			if err != nil || len(switches) != tc.want || vpc != "vpc-approved" || switches["zone-a"] != "pinned" || (tc.want == 2 && switches["zone-b"] != "peer") {
				t.Fatalf("unexpected eligible network: %v %q %v", switches, vpc, err)
			}
		})
	}
}
