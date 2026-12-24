package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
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
func (f *annualFake) ClaimAnnual(_ context.Context, id int64, _ int, previous, l int64, content string) (bool, error) {
	f.Lock()
	defer f.Unlock()
	if f.lease != previous || f.rows[id] != content {
		return false, nil
	}
	f.rows[id] = ""
	f.lease = l
	return true, nil
}
func (f *annualFake) FinishAnnual(_ context.Context, id int64, _ int, lease int64, s string) error {
	f.Lock()
	defer f.Unlock()
	if lease != f.lease {
		return sql.ErrNoRows
	}
	f.rows[id] = s
	f.lease = 0
	return nil
}
func TestAnnualGeneration(t *testing.T) {
	var calls atomic.Int32
	started := make(chan struct{}, 1)
	resume := make(chan struct{})
	var release sync.Once
	unblock := func() { release.Do(func() { close(resume) }) }
	remote := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			started <- struct{}{}
		}
		select {
		case <-resume:
		case <-r.Context().Done():
			return
		case <-time.After(4 * time.Second):
			t.Error("HTTP handler waited for the model")
			return
		}
		if r.Header.Get("x-api-key") != "owner-key" || r.URL.Path != "/v1/messages" {
			t.Error("incorrect owner model request")
		}
		var sent struct {
			System string `json:"system"`
		}
		if json.NewDecoder(r.Body).Decode(&sent) != nil || !strings.Contains(sent.System, "2024年快要结束了") || strings.Contains(sent.System, "2026年") {
			t.Error("wrong annual prompt")
		}
		json.NewEncoder(w).Encode(map[string]any{"stop_reason": "end_turn", "content": []any{map[string]string{"type": "text", "text": `watch`}}})
	}))
	defer remote.Close()
	defer unblock()
	h := annualHandler{list: func(_ context.Context, owner int64, _ bool) ([]*types.ConversationSummary, error) {
		if owner != 7 {
			t.Error("incorrect owner")
		}
		return []*types.ConversationSummary{{ID: "abc", IsBot: true, Name: "server title", TaskStatus: &types.ConversationTaskStatus{State: "completed", Summary: "server summary", UpdatedAt: time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)}}}, nil
	}, store: &annualFake{rows: map[int64]string{}}, resolve: func(_ context.Context, owner, bot int64) (*annualWriter, error) {
		if owner != 7 || bot != 43 {
			return nil, nil
		}
		return &annualWriter{info: annualModelInfo{Name: "demo", Kind: "catalog", Revision: 2}, write: func(c context.Context, m []annualMoment) (annualText, error) {
			if len(m) != 1 || m[0].Title != "server title" || m[0].Summary != "server summary" || m[0].Date != "2024-01-01 08:00" {
				t.Error("incorrect input")
			}
			return requestAnnual(c, remote.Client(), remote.URL, "anthropic", "demo", "owner-key", m)
		}}, nil
	}}
	do := func(id int64, method, body string, year string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/annual-report?uid=43&year="+year, strings.NewReader(body))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, id))
		rec := httptest.NewRecorder()
		ctx, cancel := context.WithCancel(req.Context())
		h.serve(rec, req.WithContext(ctx))
		cancel() // browser closed as soon as the server answered
		return rec
	}
	payload := `{"confirmed":true,"model":{"kind":"catalog","name":"demo","revision":2},"timeZone":"Asia/Shanghai","topics":["abc","foreign"]}`
	if do(0, "GET", "", "2024").Code != 401 || do(8, "POST", payload, "2024").Code != 403 || do(7, "POST", strings.Replace(payload, "true", "false", 1), "2024").Code != 409 || do(7, "POST", strings.Replace(payload, "demo", "other", 1), "2024").Code != 409 || do(7, "POST", strings.Replace(payload, "topics", "moments", 1), "2024").Code != 400 || do(7, "POST", strings.Replace(payload, "Asia/Shanghai", "invalid", 1), "2024").Code != 400 {
		t.Fatal("request validation")
	}
	// A bad key must not make the next read appear to be a running generation.
	resolve := h.resolve
	h.resolve = func(ctx context.Context, owner, bot int64) (*annualWriter, error) {
		writer, err := resolve(ctx, owner, bot)
		writer.write = func(context.Context, []annualMoment) (annualText, error) { return annualText{}, errAnnualAccess }
		return writer, err
	}
	waitFor := func(want string) string {
		t.Helper()
		for end := time.Now().Add(3 * time.Second); time.Now().Before(end); {
			res := do(7, "GET", "", "2024")
			if res.Code == 200 && strings.Contains(res.Body.String(), want) {
				return res.Body.String()
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("did not reach %s", want)
		return ""
	}
	if do(7, "POST", payload, "2024").Code != 202 {
		t.Fatal("job not accepted")
	}
	var failed annualFailure
	if json.Unmarshal([]byte(waitFor(`"failure":"access"`)), &failed) != nil || failed.Attempt <= 0 {
		t.Fatal("missing persistent failure")
	}
	h.resolve = resolve
	if do(7, "POST", payload, "2024").Code != 409 {
		t.Fatal("stale consent re-used")
	}
	payload = strings.Replace(payload, "{", fmt.Sprintf(`{"retryOf":%d,`, failed.Attempt), 1)
	var wg sync.WaitGroup
	var accepted atomic.Int32
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r := do(7, "POST", payload, "2024")
			if r.Code == 202 {
				accepted.Add(1)
			}
			if r.Code != 202 && r.Code != 200 && r.Code != 409 {
				t.Errorf("unexpected status %v", r.Code)
			}
		}()
	}
	wg.Wait()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("model not started")
	}
	if accepted.Load() != 1 || !strings.Contains(do(7, "GET", "", "2024").Body.String(), `"pending":true`) {
		t.Fatal("job was not claimed exactly once or not visible on reopen")
	}
	unblock()
	waitFor("watch")
	h.resolve = nil
	if calls.Load() != 1 || !strings.Contains(do(7, "POST", payload, "2024").Body.String(), "watch") || strings.Contains(do(8, "GET", "", "2024").Body.String(), "watch") {
		t.Fatal("isolation or duplicate charge")
	}
	if (annualText{}).valid() {
		t.Fatal("invalid model response accepted")
	}
}
