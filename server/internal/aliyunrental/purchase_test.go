package aliyunrental

import (
	"errors"
	"net/http"
	"testing"

	"github.com/openchat/openchat/server/internal/rental"
)

func TestAliyunPurchaseModeKeptFromQuoteToCreate(t *testing.T) {
	for _, tc := range []struct{ mode, want string }{
		{"", ""}, {rental.PurchaseOnDemand, ""}, {rental.PurchaseSpot, "SpotAsPriceGo"},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			client := newFakeClient(t, Config{RegionID: "cn-hangzhou", Regions: []string{"cn-hangzhou", "cn-beijing"}, ImageID: "img"}, func(w http.ResponseWriter, req *http.Request, region string) {
				q := req.URL.Query()
				switch q.Get("Action") {
				case "DescribePrice", "DescribeAvailableResource", "RunInstances":
					if q.Get("SpotStrategy") != tc.want {
						t.Errorf("%s %s strategy = %q, want %q", region, q.Get("Action"), q.Get("SpotStrategy"), tc.want)
					}
				}
				if defaultNetwork(w, req, region) {
					return
				}
				switch q.Get("Action") {
				case "DescribePrice":
					writeJSON(w, `{"PriceInfo":{"Price":{"TradePrice":1.1}}}`)
				case "RunInstances":
					if q.Get("InstanceChargeType") != "PostPaid" {
						t.Error("instance must remain PostPaid")
					}
					if tc.mode == rental.PurchaseSpot {
						w.WriteHeader(http.StatusForbidden)
						writeJSON(w, `{"Code":"OperationDenied.NoStock"}`)
						return
					}
					writeJSON(w, `{"InstanceIdSets":{"InstanceIdSet":["i-new"]}}`)
				default:
					t.Errorf("unexpected action %q", q.Get("Action"))
				}
			})
			spec := rental.Spec{FlavorName: "ecs.gn8is.2xlarge", PurchaseMode: tc.mode}
			if _, err := client.Quote(t.Context(), spec); err != nil {
				t.Fatal(err)
			}
			order, err := client.Create(t.Context(), spec, "test-rental", "token", "test", "")
			if tc.mode == rental.PurchaseSpot {
				if !errors.Is(err, ErrRejected) || ErrorCode(err) != "OperationDenied.NoStock" || order.ID != "" {
					t.Fatalf("sold-out spot must end without on-demand creation: order=%+v err=%v", order, err)
				}
			} else if err != nil || order.ID != "i-new" {
				t.Fatalf("on-demand behavior changed: order=%+v err=%v", order, err)
			}
		})
	}
}
