package server

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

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
		for _, key := range []string{"quote_expired", "quote_remaining_seconds", "server_time"} {
			if _, exists := view[key]; exists {
				t.Errorf("%s must not show %s", state, key)
			}
		}
	}
}
