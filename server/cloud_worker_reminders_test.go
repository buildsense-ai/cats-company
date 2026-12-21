package server

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/openchat/openchat/server/store/types"
)

type reminderTestStore struct {
	r       types.CloudWorkerReminder
	current bool
	status  string
}

func (s *reminderTestStore) ClaimCloudWorkerReminder(context.Context) (*types.CloudWorkerReminder, error) {
	return &s.r, nil
}
func (s *reminderTestStore) CloudWorkerReminderCurrent(_ context.Context, r types.CloudWorkerReminder) (bool, error) {
	return s.current && r == s.r, nil
}
func (s *reminderTestStore) FinishCloudWorkerReminder(_ context.Context, r types.CloudWorkerReminder, status string) error {
	s.status = status
	return nil
}

func TestCloudWorkerReminderDelivery(t *testing.T) {
	s := &reminderTestStore{r: types.CloudWorkerReminder{WorkerUID: 12345678, OwnerUID: 87654321, Stage: "delete_24h", Deadline: time.Now()}}
	subs := &memoryPushSubscriptionStore{}
	push := enabledPushService(subs)
	calls := 0
	push.send = func(_ context.Context, body []byte, sub *webpush.Subscription, _ *webpush.Options) (*http.Response, error) {
		calls++
		if sub.Endpoint != "https://example.com/ok" || strings.Contains(string(body), "12345678") || strings.Contains(string(body), "87654321") {
			t.Fatal("unexpected recipient or exposed ID")
		}
		return &http.Response{StatusCode: http.StatusCreated}, nil
	}
	run := func(p *PushNotificationService, want string) {
		t.Helper()
		s.status = ""
		more, err := processCloudWorkerReminder(context.Background(), s, p)
		if err != nil || !more || s.status != want {
			t.Fatalf("status=%q want=%q more=%v err=%v", s.status, want, more, err)
		}
	}
	run(nil, "disabled")
	run(push, "unsubscribed")
	subs.listErr = errors.New("sensitive endpoint")
	run(push, "failed")
	subs.listErr = nil
	subs.subscriptions = []*types.PushSubscription{{UID: 42, Endpoint: "https://example.com/wrong"}, {UID: s.r.OwnerUID, Endpoint: "https://example.com/ok"}}
	run(push, "stale")
	if calls != 0 {
		t.Fatal("stale push sent")
	}
	s.current = true
	run(push, "accepted")
	if calls != 1 {
		t.Fatalf("got %d sends", calls)
	}
}

func TestCloudWorkerReminderNotice(t *testing.T) {
	tags := map[string]bool{}
	r := types.CloudWorkerReminder{WorkerUID: 99, Deadline: time.Now()}
	for _, stage := range []string{"expires_7d", "expires_3d", "expires_1d", "paused", "delete_24h"} {
		r.Stage = stage
		n := cloudWorkerReminderNotice(r)
		if n.Body == "" || strings.Contains(n.Body, "删除") != (stage == "delete_24h") || tags[n.Tag] {
			t.Fatalf("bad %s notice: %+v", stage, n)
		}
		tags[n.Tag] = true
		r.Attempt++
		if cloudWorkerReminderNotice(r).Tag != n.Tag {
			t.Fatal("retry changed tag")
		}
	}
	r.Deadline = r.Deadline.Add(time.Hour)
	if tags[cloudWorkerReminderNotice(r).Tag] {
		t.Fatal("renewal reused tag")
	}
}
