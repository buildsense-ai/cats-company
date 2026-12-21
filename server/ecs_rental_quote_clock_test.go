package server

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
	"github.com/openchat/openchat/server/store"
)

type expiredQuoteStore struct{ store.ECSRentalStore }

func (expiredQuoteStore) ConfirmECSRental(context.Context, int64, string, int64, time.Time) (*store.ECSRental, error) {
	return nil, store.ErrComputeQuoteExpired
}
func (expiredQuoteStore) GetECSRental(context.Context, int64, string) (*store.ECSRental, error) {
	return nil, nil
}

func TestECSQuoteConfirmationWindow(t *testing.T) {
	h := ECSRentalHandler{store: expiredQuoteStore{}, cloud: ecsNATQuoteCloud{price: rental.Price{HourlyUnits: 35_200_000, SharedNAT: true}}, cfg: ecsRentalConfig{AllAccounts: true, MaxMachines: 1, MaxDurationSeconds: 3600, GraceSeconds: 30}}
	q := ecsRentalRequest{Machines: []ecsRentalMachineSpec{{Spec: rental.Spec{BandwidthMbps: 10}, DurationSeconds: 1200, EgressBudgetGB: 1}}}
	r, doc, err := h.quote(t.Context(), 7, 0, q, time.Now())
	if err != nil || r.ExpiresAt.Sub(r.CreatedAt) != 30*time.Minute || r.MaxUnits != 17_893_334 {
		t.Fatalf("confirmation window or reserve: %v %d %v", r.ExpiresAt.Sub(r.CreatedAt), r.MaxUnits, err)
	}
	if view := rentalView(r, doc, r.CreatedAt.Add(5*time.Minute)); view["quote_expired"] != false || view["quote_remaining_seconds"] != int64(1500) {
		t.Fatal(view)
	}
	for action, expected := range map[string][]string{"confirm": {"compute_quote_expired:", "未预占积分", "不代表云机不可用", "action=quote", "重新确认"}, "status": {"compute_task_not_found:", "可能已清理", "受理不明", "勿重复下单"}} {
		msg, _, err := h.call(t.Context(), 7, 0, ecsRentalArgs{Action: action, QuoteID: r.ID, MaxUnits: r.MaxUnits})
		if err != nil || msg == nil || !msg.IsError {
			t.Fatalf("%s: %v %v", action, msg, err)
		}
		data, _ := json.Marshal(msg.Content)
		for _, want := range expected {
			if !strings.Contains(string(data), want) {
				t.Fatalf("%s missing %q: %s", action, want, data)
			}
		}
	}
}

func TestECSRentalQuoteClock(t *testing.T) {
	deadline := time.Date(2026, 12, 14, 11, 18, 37, 722265000, time.FixedZone("UTC+8", 8*3600))
	r := store.ECSRental{ID: "ecs_0123456789abcdef0123456789abcdef", State: store.ECSRentalQuoted, MaxUnits: 804750000, ExpiresAt: deadline}
	doc := ecsRentalDocument{Machines: []ecsRentalMachine{reserveTestMachine(370000000, 0, 7200, 1, r.MaxUnits)}}
	for _, tc := range []struct {
		left    time.Duration
		seconds int64
		expired bool
	}{
		{54 * time.Second, 54, false},
		{time.Microsecond, 1, false},
		{0, 0, true},
		{-time.Second, 0, true},
	} {
		now := deadline.Add(-tc.left)
		msg, obj, err := ecsQuoteResult(r, doc, now)
		if err != nil || msg == nil || msg.IsError {
			t.Fatalf("quote result: %v %v", msg, err)
		}
		view := obj.(map[string]any)
		if view["server_time"] != now.UTC() || view["quote_expires_at"] != deadline.UTC() || view["quote_expired"] != tc.expired || view["quote_remaining_seconds"] != tc.seconds || view["max_units"] != r.MaxUnits {
			t.Errorf("%s remaining: %#v", tc.left, view)
		}
		if (view["next_action"] == "quote") != tc.expired {
			t.Errorf("unexpected recovery: %#v", view)
		}
		data, err := json.Marshal(msg.Content)
		if err != nil || strings.Contains(string(data), "报价已过期") != tc.expired || strings.Contains(string(data), "报价尚有效") == tc.expired {
			t.Errorf("inconsistent text: %s, err=%v", data, err)
		}
	}
	for _, state := range []string{"preview", store.ECSRentalProvisioning, store.ECSRentalActive, store.ECSRentalSettled, store.ECSRentalFailed} {
		other := r
		if state == "preview" {
			other.ID = ""
		} else {
			other.State = state
		}
		view := rentalView(other, doc, deadline.Add(time.Hour))
		for _, key := range []string{"quote_expired", "quote_remaining_seconds", "server_time", "next_action"} {
			if _, exists := view[key]; exists {
				t.Errorf("%s must not show %s", state, key)
			}
		}
	}
}
