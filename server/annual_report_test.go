package server

import (
	"context"
	"encoding/json"
	"github.com/openchat/openchat/server/store/types"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type annualFake struct {
	sync.Mutex
	rows  map[int64]string
	lease int64
}

func (f *annualFake) ReadAnnual(_ context.Context, id int64, _ int) (string, int64, error) {
	f.Lock()
	defer f.Unlock()
	return f.rows[id], f.lease, nil
}
func (f *annualFake) ClaimAnnual(_ context.Context, id int64, _ int, n, l int64) (bool, error) {
	f.Lock()
	defer f.Unlock()
	if f.lease > n || f.rows[id] != "" {
		return false, nil
	}
	f.lease = l
	return true, nil
}
func (f *annualFake) FinishAnnual(_ context.Context, id int64, _ int, _ int64, s string) error {
	f.Lock()
	defer f.Unlock()
	f.rows[id] = s
	f.lease = 0
	return nil
}
func TestAnnualGeneration(t *testing.T) {
	var calls atomic.Int32
	remote := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("x-api-key") != "sponsor" {
			t.Error("wrong billing key")
		}
		var sent struct {
			System string `json:"system"`
		}
		if json.NewDecoder(r.Body).Decode(&sent) != nil || !strings.Contains(sent.System, "2024年快要结束了") || strings.Contains(sent.System, "2026年") {
			t.Error("wrong annual prompt")
		}
		json.NewEncoder(w).Encode(map[string]any{"content": []any{map[string]string{"type": "text", "text": `watch`}}})
	}))
	defer remote.Close()
	h := annualHandler{list: func(_ context.Context, owner int64, _ bool) ([]*types.ConversationSummary, error) {
		if owner != 7 {
			t.Error("incorrect owner")
		}
		return []*types.ConversationSummary{{ID: "abc", IsBot: true, Name: "server title", TaskStatus: &types.ConversationTaskStatus{State: "completed", Summary: "server summary", UpdatedAt: time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)}}}, nil
	}, store: &annualFake{rows: map[int64]string{}}, year: 2024, generate: func(c context.Context, m []annualMoment) (annualText, error) {
		if len(m) != 1 || m[0].Title != "server title" || m[0].Summary != "server summary" || m[0].Date != "2024-01-01 08:00" {
			t.Error("incorrect input")
		}
		return modelAnnual(c, remote.Client(), remote.URL, "sponsor", m)
	}}
	do := func(id int64, method, body string, year string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/annual-report?year="+year, strings.NewReader(body))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, id))
		rec := httptest.NewRecorder()
		h.serve(rec, req)
		return rec
	}
	payload := `{"timeZone":"Asia/Shanghai","topics":["abc","foreign"]}`
	if do(0, "GET", "", "2024").Code != 401 || do(7, "POST", payload, "2023").Code != 403 || do(7, "POST", strings.Replace(payload, "topics", "moments", 1), "2024").Code != 400 || do(7, "POST", strings.Replace(payload, "Asia/Shanghai", "invalid", 1), "2024").Code != 400 {
		t.Fatal("request validation")
	}
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := do(7, "POST", payload, "2024")
			if r.Code != 200 && r.Code != 409 {
				t.Errorf("unexpected status %v", r.Code)
			}
		}()
	}
	wg.Wait()
	h.year = 0
	if calls.Load() != 1 || !strings.Contains(do(7, "GET", "", "2024").Body.String(), "watch") || strings.Contains(do(8, "GET", "", "2024").Body.String(), "watch") {
		t.Fatal("isolation or duplicate charge")
	}
	if (annualText{}).valid() {
		t.Fatal("invalid model response accepted")
	}
}
