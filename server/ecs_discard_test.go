package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

type discardTestStore struct {
	*testJobStore
	plan     store.ECSDiscardSnapshot
	accepted bool
}

func (s *discardTestStore) PreviewECSDiscard(_ context.Context, uid int64, id string, index int) (store.ECSDiscardSnapshot, error) {
	if uid != s.plan.UID || id != s.plan.RentalID {
		return store.ECSDiscardSnapshot{}, store.ErrComputeTaskNotFound
	}
	if index != s.plan.MachineIndex || s.accepted {
		return store.ECSDiscardSnapshot{}, store.ErrComputeTaskConflict
	}
	return s.plan, nil
}
func (s *discardTestStore) ConfirmECSDiscard(_ context.Context, plan store.ECSDiscardSnapshot) error {
	if s.accepted || plan != s.plan {
		return store.ErrComputeTaskConflict
	}
	s.accepted = true
	return nil
}
func TestECSDiscardOwnerHTTP(t *testing.T) {
	old := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = old }()
	SetJWTSecret("discard-owner-temporary-test-key")
	const id = "ecs_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const origin = "https://app.example.org"
	const preview = `{"action":"preview","machine_index":0,"quote_id":"` + id + `"}`
	h, jobs, _ := testJobRental(t)
	s := &discardTestStore{testJobStore: jobs, plan: store.ECSDiscardSnapshot{UID: 1, RentalID: id, MachineIndex: 0, PendingJobs: 2, Digest: "private-digest", ExpiresAt: time.Now().UTC().Add(time.Minute)}}
	h.store = s
	auth := authStateTestStore{users: map[int64]*types.User{1: {ID: 1, AccountType: types.AccountHuman}, 2: {ID: 2, AccountType: types.AccountHuman}, 3: {ID: 3, AccountType: types.AccountBot}, 4: {ID: 4, AccountType: types.AccountHuman, State: 1}}}
	handler := OwnerMiddlewareWithDB(auth)(h.HandleDiscardRelease)
	request := func(uid int64, source, body string, want int) string {
		t.Helper()
		r := httptest.NewRequest("POST", origin+"/api/ecs-rentals/discard-release", strings.NewReader(body))
		r.Header.Set("Origin", source)
		r.Header.Set("Content-Type", "application/json")
		if uid > 0 {
			tok, err := GenerateToken(uid, "test", "example@example.org")
			if err != nil {
				t.Fatal(err)
			}
			r.Header.Set("Authorization", "Bearer "+tok)
		} else if uid < 0 {
			r.Header.Set("Authorization", "Bearer invalid")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want || strings.Contains(w.Body.String(), s.plan.Digest) || want == 200 && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("uid %d got %d want %d, check privacy and cache policy", uid, w.Code, want)
		}
		return w.Body.String()
	}
	for uid, status := range map[int64]int{-1: 401, 0: 401, 2: 404, 3: 403, 4: 403} {
		request(uid, origin, preview, status)
	}
	request(1, "", preview, 403)
	request(1, "https://other.example.org", preview, 403)
	for _, body := range []string{preview + "{}", strings.Replace(preview, `"machine_index":0,`, "", 1), strings.Replace(preview, "0", "32", 1), strings.Replace(preview, "preview", "confirm", 1), strings.Replace(preview, "}", `,"force":true}`, 1), preview + strings.Repeat(" ", 4096)} {
		request(1, origin, body, 400)
	}
	challenge := func() string {
		t.Helper()
		var out struct {
			Confirmation string
			Jobs         int `json:"pending_jobs"`
		}
		if json.Unmarshal([]byte(request(1, origin, preview, 200)), &out) != nil || out.Jobs != 2 || !strings.HasPrefix(out.Confirmation, "v1:") {
			t.Fatal("bad preview")
		}
		return fmt.Sprintf(`{"action":"confirm","quote_id":%q,"machine_index":0,"confirmation":%q,"discard_unarchived":true}`, id, out.Confirmation)
	}
	until := s.plan.ExpiresAt
	s.plan.ExpiresAt = time.Now().UTC().Add(-time.Minute)
	request(1, origin, challenge(), 409)
	s.plan.ExpiresAt = until
	confirm := challenge()
	request(2, origin, confirm, 409)
	request(3, origin, confirm, 403)
	request(1, origin, strings.Replace(confirm, "true", "false", 1), 400)
	for _, pair := range [][2]string{{"v1:", "v1:abc"}, {"aaaa", "bbbb"}, {`"machine_index":0`, `"machine_index":1`}} {
		request(1, origin, strings.Replace(confirm, pair[0], pair[1], 1), 409)
	}
	if s.accepted {
		t.Fatal("premature release")
	}
	if !strings.Contains(request(1, origin, confirm, 200), `"release_requested":true`) || !s.accepted {
		t.Fatal("missing request")
	}
	request(1, origin, confirm, 409)
}

func TestECSDiscardStatus(t *testing.T) {
	h, s, a := testJobRental(t)
	a.Action = "exec_status"
	s.job = store.ECSJob{ID: a.JobID, UID: s.rental.UID, RentalID: a.QuoteID, Document: json.RawMessage(`{"State":"failed","Exit":0,"Args":{"result_files":["/a"]},"DiscardedAt":"2026-12-01T00:00:00Z"}`)}
	res, data, err := h.call(t.Context(), s.rental.UID, 57, a)
	if err != nil || res.IsError {
		t.Fatalf("status: %v", err)
	}
	view := data.(map[string]any)
	if view["discard_confirmed"] != true || view["pending_results"] == nil {
		t.Fatal("missing discarded status")
	}
	a.Action = "collect"
	a.Files = []string{"/a"}
	if res, _, err := h.call(t.Context(), s.rental.UID, 57, a); err != nil || !res.IsError {
		t.Fatal("collect after release")
	}
}
