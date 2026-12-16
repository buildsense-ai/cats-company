package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

type computeReportTestStore struct {
	*commercialOpsTestStore
	reads atomic.Int32
}

func (s *computeReportTestStore) ComputeOpsSnapshot(ctx context.Context, start, end, now time.Time) (*store.ComputeSnapshot, error) {
	s.reads.Add(1)
	out := &store.ComputeSnapshot{Overview: store.ComputeOverview{Start: start, End: end, AsOf: now}}
	for i := 0; i < 27; i++ {
		out.Rows = append(out.Rows, store.ComputeOrder{ComputeRental: store.ComputeRental{RentalID: fmt.Sprintf("order_%02d", 27-i), ConfirmedAt: start}})
		out.Orders = append(out.Orders, i)
	}
	out.Alerts = []int{2}
	out.Live = []int{0, 3}
	return out, nil
}
func (s *computeReportTestStore) ComputeOpsDetail(ctx context.Context, start, end, now time.Time, id string) (*store.ComputeDetail, error) {
	switch id {
	case "missing":
		return nil, nil
	case "broken":
		return nil, errors.New("private error")
	}
	return &store.ComputeDetail{ComputeRental: store.ComputeRental{RentalID: id}}, nil
}

func TestComputeOpsAccessAuditAndCache(t *testing.T) {
	db := &computeReportTestStore{commercialOpsTestStore: newCommercialOpsTestStore()}
	admin := NewAccountAdminHandler(accountTestUserLookup{}, nil, nil, db)
	v := commercialOpsTestVerifier{service: AccountService{Slug: "panel", Scopes: []string{commercialOpsReadScope}}}
	h := NewCommercialOpsHandler(admin, v, db)
	call := func(method, query string, local, external, token bool, want int) string {
		t.Helper()
		req := commercialOpsRequest(method, "/compute-ops?"+query, "")
		if external {
			req.Header.Set("X-Forwarded-For", "203.0.113.7")
		}
		if !token {
			req.Header.Del("Authorization")
		}
		rec := httptest.NewRecorder()
		if local {
			h.HandleLocalComputeOps(rec, req)
		} else {
			h.HandleComputeOps(rec, req)
		}
		if rec.Code != want || strings.Contains(rec.Body.String(), "private") {
			t.Fatalf("%s: %d %s", query, rec.Code, rec.Body)
		}
		if want == 200 && rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("cacheable response")
		}
		return rec.Body.String()
	}
	call("GET", "", false, true, true, 403)
	call("GET", "", true, true, false, 403)
	call("GET", "", false, false, false, 401)
	h.services = commercialOpsTestVerifier{service: AccountService{Slug: "unscoped"}}
	call("GET", "", false, false, true, 403)
	if db.reads.Load() != 0 || len(db.events) != 0 {
		t.Fatal("unauthorized read")
	}
	h.services = v
	call("POST", "", false, false, true, 405)
	call("GET", "view=detail&rental_id=bad%2Fsecret", true, false, false, 400)
	if db.events[1].TargetRef != "" {
		t.Fatal("unvalidated target recorded")
	}
	call("GET", "", false, false, true, 200)
	if e := db.events[2]; e.Action != "compute_ops.read" || e.Service != "panel" || e.TargetRef != "overview:today" || e.StatusCode != 200 {
		t.Fatalf("audit %+v", e)
	}
	var page computePage
	if err := json.Unmarshal([]byte(call("GET", "view=live", true, false, false, 200)), &page); err != nil || len(page.Items) != 2 || page.Items[1].RentalID != "order_24" {
		t.Fatalf("live: %+v %v", page, err)
	}
	if e := db.events[3]; e.Service != "local-account-admin" || e.TargetRef != "live:today" {
		t.Fatal(e)
	}
	if err := json.Unmarshal([]byte(call("GET", "view=alerts", false, false, true, 200)), &page); err != nil || len(page.Items) != 1 || page.Items[0].RentalID != "order_25" {
		t.Fatal(page, err)
	}
	if db.reads.Load() != 1 {
		t.Fatal("list and overview did not share snapshot")
	}
	call("GET", "view=detail&rental_id=missing", false, false, true, 404)
	call("GET", "view=detail&rental_id=broken", false, false, true, 503)
	call("GET", "view=detail&rental_id=order_25", false, false, true, 200)
	if db.events[len(db.events)-1].TargetRef != "detail:today:order_25" {
		t.Fatal("missing detail audit")
	}
}

func TestComputeOpsDatesAndCursor(t *testing.T) {
	now := time.Date(2025, 12, 31, 16, 0, 0, 0, time.UTC)
	for period, start := range map[string]string{"today": "2026-01-01", "yesterday": "2025-12-31", "7d": "2025-12-26", "30d": "2025-12-03"} {
		q, ok := parseComputeQuery("period="+period, now)
		if !ok || q.start.Format(time.DateOnly) != start || q.start.Hour() != 0 || q.end.Hour() != 0 || q.view != "overview" {
			t.Fatal(q)
		}
	}
	for _, raw := range []string{"view=detail", "view=admin", "period=31d", "view=orders&cursor=abc", "view=orders&view=live", "rental_id=bad", "view=detail&rental_id=ok&cursor=abc", "limit=5000", "period=%ZZ"} {
		if _, ok := parseComputeQuery(raw, now); ok {
			t.Fatalf("accepted %q", raw)
		}
	}
	q, _ := parseComputeQuery("view=orders", now)
	db := &computeReportTestStore{}
	s, _ := db.ComputeOpsSnapshot(t.Context(), q.start, q.end, now)
	p := q.page(s)
	if len(p.Items) != 25 || p.Next == "" {
		t.Fatal(p)
	}
	for _, raw := range []string{"view=live&cursor=", "view=orders&period=7d&cursor="} {
		if _, ok := parseComputeQuery(raw+p.Next, now); ok {
			t.Fatal("accepted cross-view cursor")
		}
	}
	next, ok := parseComputeQuery("view=orders&cursor="+p.Next, now)
	if !ok {
		t.Fatal("cursor did not round trip")
	}
	s.Orders = s.Orders[1:]
	p = next.page(s)
	if len(p.Items) != 2 || p.Next != "" || p.Items[0].RentalID != "order_02" || p.Items[1].RentalID != "order_01" {
		t.Fatal(p)
	}
}

func TestComputeOpsConcurrency(t *testing.T) {
	var c computeOpsCache
	q, _ := parseComputeQuery("", time.Now())
	db := &computeReportTestStore{}
	done := make(chan error, 20)
	for range 20 {
		go func() { _, err := c.load(t.Context(), db, q); done <- err }()
	}
	for range 20 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if db.reads.Load() != 1 {
		t.Fatal(db.reads.Load())
	}
	c.mu.Lock()
	c.readers = 2
	c.mu.Unlock()
	q.id = "other"
	if _, err := c.load(t.Context(), db, q); !errors.Is(err, errComputeBusy) {
		t.Fatal(err)
	}
}
