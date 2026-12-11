package aliyunrental

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

func newMeteringTestClient(t *testing.T, cfg Config, handler http.HandlerFunc) *Client {
	t.Helper()
	s := httptest.NewServer(handler)
	t.Cleanup(s.Close)
	c := NewWithHTTP(cfg, "ak-test", "sk-test", s.Client(), time.Now)
	c.baseURL = s.URL
	return c
}

func TestAliyunTrafficContiguousMinutes(t *testing.T) {
	start := time.Date(2026, 12, 11, 7, 36, 0, 0, time.UTC)
	for _, mode := range []string{"complete", "gap", "duplicate", "wrong_instance"} {
		t.Run(mode, func(t *testing.T) {
			c := newMeteringTestClient(t, Config{RegionID: "cn-hangzhou", ImageID: "img", EnableTrafficMetering: true}, func(w http.ResponseWriter, r *http.Request) {
				q := r.URL.Query()
				if r.Method != "GET" || r.Host != "cms.cn-hangzhou.aliyuncs.com" || q.Get("Action") != "DescribeMetricList" || q.Get("Version") != cmsVersion || q.Get("MetricName") != "InternetOutRate" || q.Get("Period") != "60" || q.Get("Dimensions") != `[{"instanceId":"i-test"}]` {
					t.Errorf("unexpected monitoring request: %v", q)
				}
				id := "i-test"
				if mode == "wrong_instance" {
					id = "i-other"
				}
				at := start.Add(time.Minute)
				if mode == "duplicate" {
					at = start
				}
				if mode == "gap" {
					at = start.Add(2 * time.Minute)
				}
				raw := fmt.Sprintf(`[{"timestamp":%d,"instanceId":%q,"Average":80},{"timestamp":%d,"instanceId":"i-test","Average":0}]`, start.UnixMilli(), id, at.UnixMilli())
				_ = json.NewEncoder(w).Encode(map[string]any{"Success": true, "Code": "200", "Datapoints": raw})
			})
			usage, err := c.Traffic(t.Context(), rental.Machine{ID: "i-test", PublicIPAttached: true}, start.Add(-time.Second), start.Add(4*time.Minute))
			if mode == "duplicate" || mode == "wrong_instance" {
				if err == nil || !usage.Through.IsZero() {
					t.Fatalf("bad series accepted: %+v %v", usage, err)
				}
				return
			}
			want := start.Add(2 * time.Minute)
			if mode == "gap" {
				want = start.Add(time.Minute)
			}
			if err != nil || usage.Bytes != 600 || !usage.Through.Equal(want) {
				t.Fatalf("usage=%+v err=%v", usage, err)
			}
		})
	}
}

func TestAliyunBillEvidenceMatchesInstanceAndDay(t *testing.T) {
	c := newMeteringTestClient(t, Config{RegionID: "cn-hangzhou", ImageID: "img"}, func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.Method != "GET" || r.Host != "business.aliyuncs.com" || q.Get("Version") != bssVersion || q.Get("BillingCycle") != "2027-01" || q.Get("BillingDate") != "2027-01-01" || q.Get("Granularity") != "DAILY" {
			t.Errorf("unexpected billing query: %v", q)
		}
		writeJSON(w, `{"Success":true,"Code":"Success","Data":{"TotalCount":3,"Items":{"Item":[{"InstanceID":"i-target","BillingDate":"2027-01-01","Currency":"CNY","PretaxAmount":0.12},{"InstanceID":"i-other","BillingDate":"2027-01-01"},{"InstanceID":"i-target","BillingDate":"2026-12-31"}]}}}`)
	})
	rows, err := c.BillEvidence(t.Context(), "i-target", time.Date(2026, 12, 31, 16, 1, 0, 0, time.UTC))
	if err != nil || len(rows) != 1 {
		t.Fatalf("evidence rows=%d err=%v", len(rows), err)
	}
	b, err := c.Bills(t.Context(), rental.Machine{}, time.Time{}, time.Time{}, time.Time{}, time.Time{})
	if err != nil || b.Complete {
		t.Fatal("evidence must not replace quote settlement")
	}
}

func TestAliyunStockUsesReadOnlyPinnedExactSKU(t *testing.T) {
	const sku = "ecs.gn8is.2xlarge"
	c := newFakeClient(t, Config{RegionID: "cn-hangzhou", ZoneID: "zone-a", VSwitchID: "switch-a", ImageID: "img", InstanceTypes: []string{sku}}, func(w http.ResponseWriter, r *http.Request, _ string) {
		q := r.URL.Query()
		if r.Method != "GET" {
			t.Errorf("stock wrote to provider")
		}
		switch q.Get("Action") {
		case "DescribeVSwitches":
			writeJSON(w, `{"VSwitches":{"VSwitch":[{"VSwitchId":"switch-a","ZoneId":"zone-a","VpcId":"vpc-a"}]}}`)
		case "DescribeAvailableResource":
			if q.Get("InstanceType") != sku || q.Get("SystemDiskCategory") != "cloud_essd" || q.Get("NetworkCategory") != "vpc" {
				t.Errorf("unexpected stock query: %v", q)
			}
			status := "WithStock"
			if q.Get("SpotStrategy") == "SpotAsPriceGo" {
				status = "WithoutStock"
			}
			writeJSON(w, fmt.Sprintf(`{"AvailableZones":{"AvailableZone":[{"ZoneId":"zone-a","StatusCategory":"WithStock","AvailableResources":{"AvailableResource":[{"SupportedResources":{"SupportedResource":[{"Value":%q,"StatusCategory":%q}]}}]}}]}}`, sku, status))
		default:
			t.Errorf("unexpected provider call: %v", q)
			w.WriteHeader(500)
		}
	})
	for _, v := range []struct{ mode, want string }{{"on_demand", "in_stock"}, {"spot", "sold_out"}} {
		got, err := c.Stock(t.Context(), rental.Spec{FlavorName: sku, PurchaseMode: v.mode})
		if err != nil || got.Status != v.want || got.Candidates != 1 {
			t.Fatalf("%s: %+v %v", v.mode, got, err)
		}
	}
	if _, err := c.Quote(t.Context(), rental.Spec{FlavorName: "unlisted", ImageID: "img"}); err == nil {
		t.Fatal("unlisted quote allowed")
	}
}
