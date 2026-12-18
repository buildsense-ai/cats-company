package server

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func TestECSStatusOwnerHTTP(t *testing.T) {
	old := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = old }()
	SetJWTSecret("status-owner-temporary-test-key")
	h, s, a := testJobRental(t)
	auth := authStateTestStore{users: map[int64]*types.User{
		38: {ID: 38, AccountType: types.AccountHuman}, 2: {ID: 2, AccountType: types.AccountHuman},
		3: {ID: 3, AccountType: types.AccountBot}, 4: {ID: 4, AccountType: types.AccountHuman, State: 1},
	}}
	handler := OwnerMiddlewareWithDB(auth)(h.HandleECSStatus)
	request := func(uid int64, method, query string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/api/ecs-rentals/status?quote_id="+a.QuoteID+query, nil)
		if uid > 0 {
			tok, err := GenerateToken(uid, "test", "example@example.org")
			if err != nil {
				t.Fatal(err)
			}
			r.Header.Set("Authorization", "Bearer "+tok)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want || want == 200 && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("uid %d got %d want %d, check privacy and cache policy", uid, w.Code, want)
		}
		body := w.Body.String()
		for _, hidden := range []string{"private", "192.168.", "host_key", "create_token", "release_token", "ciphertext", "command", "wake_instruction", "logs", "lease_id", "image_id"} {
			if strings.Contains(strings.ToLower(body), hidden) {
				t.Fatalf("unexpected field or value: %s", hidden)
			}
		}
		return body
	}
	for uid, status := range map[int64]int{0: 401, 2: 404, 3: 403, 4: 403} {
		request(uid, "GET", "", status)
	}
	request(38, "POST", "", 405)
	for _, bad := range []string{"!", "&job_id=../x", "&job_id=a&job_id=a", "&quote_id=x", "&action=exec", strings.Repeat("&job_id=a", 9)} {
		request(38, "GET", bad, 400)
	}
	s.job = store.ECSJob{UID: 38, RentalID: a.QuoteID, ID: "sum", NextAt: time.Now(), LeaseID: "private"}
	d := ecsJobDoc{State: "running", Key: "private", Command: "private", Logs: "private", Problem: "private",
		Args: ecsJobArgs{Note: "private", Files: []string{"private"}}, Artifacts: []jobArtifact{{Path: "private-data"}}}
	s.job.Document, _ = json.Marshal(d)
	body := request(38, "GET", "&job_id=sum&job_id=missing", 200)
	for _, value := range []string{`"state":"active"`, `"state":"ready"`, `"state":"running"`, `"terminal":false`, `"artifact_count":1`} {
		if !strings.Contains(body, value) {
			t.Errorf("missing %s", value)
		}
	}
	s.job.NextAt = time.Time{}
	d.State, d.Problem = "completed", ""
	s.job.Document, _ = json.Marshal(d)
	body = request(38, "GET", "&job_id=sum", 200)
	if !strings.Contains(body, `"state":"failed"`) || !strings.Contains(body, `"files":1`) || s.creates != 0 || len(s.receipts) != 0 {
		t.Fatal("expected read-only partial archive status")
	}
	s.job.Document = []byte("private")
	request(38, "GET", "&job_id=sum", 503)
	s.rental.State, s.rental.ExpiresAt = store.ECSRentalQuoted, time.Now().Add(-time.Second)
	if !strings.Contains(request(38, "GET", "", 200), `"quote_expired":true`) {
		t.Fatal("expected server-clock quote expiry")
	}
}
