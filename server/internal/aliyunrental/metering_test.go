package aliyunrental

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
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

func writeTrafficDefinition(w http.ResponseWriter, unit string) {
	writeJSON(w, fmt.Sprintf(`{"Success":true,"Code":200,"Resources":{"Resource":[{"Namespace":"acs_ecs_dashboard","MetricName":"InternetOutRate","Dimensions":"userId,instanceId","Statistics":"Average,Maximum","Periods":"60,300","Unit":%q}]}}`, unit))
}

func TestAliyunTrafficContiguousMinutes(t *testing.T) {
	start := time.Date(2026, 12, 11, 7, 36, 0, 0, time.UTC)
	for _, mode := range []string{"complete", "gap", "duplicate", "wrong_instance"} {
		t.Run(mode, func(t *testing.T) {
			c := newMeteringTestClient(t, Config{RegionID: "cn-hangzhou", ImageID: "img", EnableTrafficMetering: true}, func(w http.ResponseWriter, r *http.Request) {
				q := r.URL.Query()
				if q.Get("Action") == "DescribeMetricMetaList" {
					writeTrafficDefinition(w, "bit/s")
					return
				}
				if r.Method != "GET" || r.Host != "metrics.cn-hangzhou.aliyuncs.com" || q.Get("Action") != "DescribeMetricList" || q.Get("Version") != cmsVersion || q.Get("MetricName") != "InternetOutRate" || q.Get("Period") != "60" || q.Get("Dimensions") != `[{"instanceId":"i-test"}]` {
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
				raw := fmt.Sprintf(`[{"timestamp":%d,"instanceId":%q,"Average":80},{"timestamp":%d,"instanceId":"i-test","Average":160}]`, start.UnixMilli(), id, at.UnixMilli())
				_ = json.NewEncoder(w).Encode(map[string]any{"Success": true, "Code": "200", "Period": "60", "Datapoints": raw})
			})
			until := start.Add(3 * time.Minute)
			if mode == "gap" {
				until = until.Add(time.Minute)
			}
			usage, err := c.Traffic(t.Context(), rental.Machine{ID: "i-test", PublicIPAttached: true}, start.Add(-time.Second), until)
			if mode == "duplicate" || mode == "wrong_instance" {
				if err == nil || !usage.Through.IsZero() {
					t.Fatalf("bad series accepted: %+v %v", usage, err)
				}
				return
			}
			want, bytes := start.Add(2*time.Minute), int64(1800)
			if mode == "gap" {
				want, bytes = start.Add(time.Minute), 600
			}
			if err != nil || usage.Bytes != bytes || usage.BudgetBytes != 1800 || usage.Incomplete != (mode == "gap") || !usage.Through.Equal(want) {
				t.Fatalf("usage=%+v err=%v", usage, err)
			}
		})
	}
}

func TestAliyunTrafficPreflightReadOnlyWhileDisabled(t *testing.T) {
	start := time.Date(2026, 12, 11, 7, 36, 0, 0, time.UTC)
	m := rental.Machine{ID: "i-test", Region: "cn-shanghai", PublicIPAttached: true}
	for _, mode := range []string{"published_zero", "gap", "denied", "wrong_unit", "wrong_period", "bad_token", "overflow"} {
		t.Run(mode, func(t *testing.T) {
			var calls atomic.Int32
			c := newMeteringTestClient(t, Config{RegionID: "cn-hangzhou", ImageID: "img"}, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				q := r.URL.Query()
				if r.Method != http.MethodGet || r.Host != "metrics.cn-shanghai.aliyuncs.com" || q.Get("Version") != cmsVersion || q.Get("Namespace") != "acs_ecs_dashboard" || q.Get("MetricName") != "InternetOutRate" {
					t.Errorf("unexpected preflight %s %s %v", r.Method, r.Host, q)
				}
				switch q.Get("Action") {
				case "DescribeMetricMetaList":
					unit := "bps"
					if mode == "wrong_unit" {
						unit = "B/s"
					}
					writeTrafficDefinition(w, unit)
				case "DescribeMetricList":
					if mode == "denied" {
						w.WriteHeader(http.StatusForbidden)
						return
					}
					at, token, period, rate := start, "next", 60, 0.0
					if q.Get("NextToken") == "next" {
						at = start.Add(time.Minute)
						if mode != "bad_token" {
							token = ""
						}
					}
					if mode == "wrong_period" {
						period = 300
					}
					if mode == "overflow" {
						rate = 1e30
					}
					points := fmt.Sprintf(`[{"timestamp":%d,"instanceId":"i-test","Average":%g}]`, at.UnixMilli(), rate)
					if mode == "gap" && at.Equal(start) {
						points = "[]"
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"Success": true, "Code": "200", "Period": period, "Datapoints": points, "NextToken": token})
				default:
					t.Errorf("unapproved preflight action: %s", q.Get("Action"))
				}
			})
			end := start.Add(3 * time.Minute)
			if err := c.PreflightTraffic(t.Context(), m, start, end); (err == nil) != (mode == "published_zero") {
				t.Fatalf("preflight error = %v", err)
			}
			previous := calls.Load()
			usage, err := c.Traffic(t.Context(), m, start, end)
			if err != nil || usage != (rental.TrafficUsage{}) || c.TrafficMeteringEnabled() || previous == 0 || previous != calls.Load() {
				t.Fatalf("preflight affected disabled traffic: %+v, calls=%d -> %d, %v", usage, previous, calls.Load(), err)
			}
		})
	}
}

func TestAliyunTrafficLateKbpsSamplesOnlyProtectBudget(t *testing.T) {
	start := time.Date(2026, 12, 11, 7, 36, 0, 0, time.UTC)
	c := newMeteringTestClient(t, Config{RegionID: "cn-hangzhou", EnableTrafficMetering: true}, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("Action") == "DescribeMetricMetaList" {
			writeTrafficDefinition(w, "Kbps")
			return
		}
		raw := fmt.Sprintf(`[{"timestamp":%d,"instanceId":"i-test","Average":160000}]`, start.Add(time.Minute).UnixMilli())
		_ = json.NewEncoder(w).Encode(map[string]any{"Success": true, "Code": 200, "Period": 60, "Datapoints": raw})
	})
	usage, err := c.Traffic(t.Context(), rental.Machine{ID: "i-test", PublicIPAttached: true}, start, start.Add(3*time.Minute))
	if err != nil || !usage.Incomplete || usage.BudgetBytes != 1_200_000_000 || usage.Bytes != 0 || !usage.Through.IsZero() {
		t.Fatalf("unexpected usage: %+v %v", usage, err)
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
