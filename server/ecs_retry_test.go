package server

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/store"
)

func TestECSReceiptWaitsForOriginatingBot(t *testing.T) {
	const owner, bot, other = 1, 2, 3
	h, clients := newFriendEventTestHub(owner, bot, other)
	delete(h.clients, bot)
	idx := 0
	r := rentalReceipt(store.ECSRental{ID: "ecs_" + strings.Repeat("a", 32), UID: owner, NotifyBotUID: bot}, "job_completed", &idx, time.Now(), "ok")
	var m MsgComputeTaskReceipt
	if err := json.Unmarshal(r.Payload, &m); err != nil {
		t.Fatal(err)
	}
	m.JobID = "task"
	r.Payload, _ = json.Marshal(m)
	s := newFakeComputeTaskReceiptStore(r)
	d := NewComputeTaskReceiptDeliverer(ecsReceiptStore{ecsDeliveryFixture{fakeComputeTaskReceiptStore: s}}, h)
	sweep := func(want int) {
		t.Helper()
		if n, err := d.SweepOnce(t.Context()); err != nil || n != want {
			t.Fatalf("delivered=%d want=%d err=%v", n, want, err)
		}
	}
	sweep(0)
	if s.delivered[r.ReceiptID] || s.attempts[r.ReceiptID] != 1 || len(clients[owner].send) != 0 {
		t.Fatal("web connection consumed the bot's receipt")
	}
	h.clients[bot] = map[*Client]struct{}{clients[bot]: {}}
	sweep(1)
	sweep(0)
	if !s.delivered[r.ReceiptID] || len(clients[bot].send) != 1 || len(clients[other].send) != 0 || len(clients[owner].send) != 0 {
		t.Fatal("receipt was not routed exactly once to the original bot")
	}
	var msg ServerMessage
	if json.Unmarshal(<-clients[bot].send, &msg) != nil || msg.ComputeTaskReceipt == nil || msg.ComputeTaskReceipt.ReceiptID != r.ReceiptID || msg.ComputeTaskReceipt.JobID != "task" {
		t.Fatal("wrong receipt on reconnect")
	}
}

type retryTermStore struct {
	*testJobStore
	calls int
}

func (s *retryTermStore) AdjustECSRental(_ context.Context, uid int64, id string, index, delta int, units int64, now time.Time, revision int64) (*store.ECSRental, error) {
	var doc ecsRentalDocument
	if err := json.Unmarshal(s.rental.Document, &doc); err != nil {
		return nil, err
	}
	m := &doc.Machines[index]
	if m.TermRevision != revision {
		return nil, store.ErrComputeTaskConflict
	}
	m.TermRevision++
	m.DueAt = m.DueAt.Add(time.Duration(delta) * time.Second)
	m.HardDeadline = m.HardDeadline.Add(time.Duration(delta) * time.Second)
	m.Spec.DurationSeconds += delta
	s.rental.MaxUnits += units
	s.rental.Document, _ = json.Marshal(doc)
	s.calls++
	return &s.rental, nil
}

func TestECSRentalTermRetryAfterLostResponse(t *testing.T) {
	h, s, _ := testJobRental(t)
	q, doc := ecsAdjustTestRental(time.Now())
	q.State = store.ECSRentalActive
	q.NotifyBotUID = 57
	q.Document, _ = json.Marshal(doc)
	s.rental = q
	db := &retryTermStore{testJobStore: s}
	h.store = db
	h.cfg.MaxDurationSeconds = 86400
	i := 0
	a := ecsRentalArgs{Action: "extend", QuoteID: q.ID, MachineIndex: &i, AdditionalSeconds: 600}
	call := func(args ecsRentalArgs, conflict bool) map[string]any {
		t.Helper()
		res, v, err := h.call(t.Context(), q.UID, 57, args)
		if err != nil || res == nil || res.IsError != conflict {
			t.Fatalf("%s revision=%d conflict=%t: %v %+v", args.Action, args.TermRevision, conflict, err, res)
		}
		if conflict {
			if !strings.HasPrefix(res.Content[0].(*mcp.TextContent).Text, "compute_term_changed:") {
				t.Fatal("missing conflict guidance")
			}
			return nil
		}
		return v.(map[string]any)
	}
	status := func(want int64) {
		t.Helper()
		v := call(ecsRentalArgs{Action: "status", QuoteID: q.ID}, false)
		if got := v["machines"].([]map[string]any)[0]["term_revision"]; got != want {
			t.Fatalf("revision=%v want %d", got, want)
		}
	}
	status(0)
	call(a, false)
	call(a, true)
	status(1)
	if db.calls != 1 || s.rental.MaxUnits != q.MaxUnits+6_000_000 {
		t.Fatal("retry reserved additional credits")
	}
	a.TermRevision = 1
	call(a, false)
	status(2)
	a.Action = "shorten"
	a.TermRevision = 2
	a.RemainingSeconds = 120
	call(a, false)
	call(a, true)
	status(3)
	if db.calls != 3 || s.rental.MaxUnits != q.MaxUnits+12_000_000 {
		t.Fatal("wrong adjustment count or hold")
	}
}
