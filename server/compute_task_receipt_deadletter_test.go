package server

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

// receiptBotOwners reports bot ownership; an error entry simulates a lookup
// failure and a missing entry simulates a deleted bot.
type receiptBotOwners struct {
	owners map[int64]int64
	errs   map[int64]error
}

func (f receiptBotOwners) GetBotOwner(botUID int64) (int64, error) {
	if err := f.errs[botUID]; err != nil {
		return 0, err
	}
	owner, ok := f.owners[botUID]
	if !ok {
		return 0, fmt.Errorf("get bot owner: %w", sql.ErrNoRows)
	}
	return owner, nil
}

// plainECSRentalStore implements the ECS receipt reads without a suppression
// column, mirroring a store that predates receipt retirement.
type plainECSRentalStore struct {
	store.ECSRentalStore
	records *fakeComputeTaskReceiptStore
}

func (p plainECSRentalStore) ListUndeliveredECSRentalReceipts(ctx context.Context, limit int) ([]store.ComputeTaskReceipt, error) {
	return p.records.ListUndeliveredComputeTaskReceipts(ctx, limit)
}

func (p plainECSRentalStore) TouchECSRentalReceiptDelivery(ctx context.Context, id string) error {
	return p.records.TouchComputeTaskReceiptDelivery(ctx, id)
}

func (p plainECSRentalStore) MarkECSRentalReceiptDelivered(ctx context.Context, id string) error {
	return p.records.MarkComputeTaskReceiptDelivered(ctx, id)
}

func ecsReceiptForBot(t *testing.T, slug string, caller, bot int64) (store.ComputeTaskReceipt, *fakeComputeTaskReceiptStore, *fakeComputeTaskReceiptPusher) {
	t.Helper()
	idx := 0
	receipt := rentalReceipt(store.ECSRental{ID: "ecs_" + strings.Repeat(slug, 32), UID: caller, NotifyBotUID: bot},
		"job_completed", &idx, time.Now(), "ok")
	st := newFakeComputeTaskReceiptStore(receipt)
	pusher := &fakeComputeTaskReceiptPusher{online: 1, offlineUIDs: map[int64]bool{bot: true}}
	return receipt, st, pusher
}

// 原机器人被删除后这条回执永远不会被投递：标记抑制并退出退避队列，但不标送达。
func TestComputeTaskReceiptStopsRetryingWhenBotIsGone(t *testing.T) {
	const caller, bot = 91, 92
	receipt, st, pusher := ecsReceiptForBot(t, "c", caller, bot)
	deliverer := NewComputeTaskReceiptDeliverer(ecsReceiptStore{ecsDeliveryFixture{fakeComputeTaskReceiptStore: st}}, pusher)
	deliverer.SetBotOwner(receiptBotOwners{})
	if n, err := deliverer.SweepOnce(t.Context()); err != nil || n != 0 {
		t.Fatalf("sweep delivered=%d err=%v", n, err)
	}
	if !st.suppressed[receipt.ReceiptID] || st.delivered[receipt.ReceiptID] || st.attempts[receipt.ReceiptID] != 0 {
		t.Fatalf("gone bot handled as delivered=%v attempts=%d", st.delivered[receipt.ReceiptID], st.attempts[receipt.ReceiptID])
	}
	if pending, err := st.ListUndeliveredComputeTaskReceipts(t.Context(), 10); err != nil || len(pending) != 0 {
		t.Fatalf("suppressed receipt must leave the retry queue: %+v err=%v", pending, err)
	}
}

// 机器人改属他人时继续投递会泄露到别人的会话：按不可达处理。
func TestComputeTaskReceiptStopsRetryingWhenBotReassigned(t *testing.T) {
	const caller, bot = 93, 94
	receipt, st, pusher := ecsReceiptForBot(t, "d", caller, bot)
	deliverer := NewComputeTaskReceiptDeliverer(ecsReceiptStore{ecsDeliveryFixture{fakeComputeTaskReceiptStore: st}}, pusher)
	deliverer.SetBotOwner(receiptBotOwners{owners: map[int64]int64{bot: caller + 1}})
	if n, err := deliverer.SweepOnce(t.Context()); err != nil || n != 0 {
		t.Fatalf("sweep delivered=%d err=%v", n, err)
	}
	if !st.suppressed[receipt.ReceiptID] || len(pusher.pushed) != 1 {
		t.Fatalf("reassigned bot suppressed=%v pushes=%d", st.suppressed[receipt.ReceiptID], len(pusher.pushed))
	}
}

// 归属查询失败只是临时错误：保留回执继续退避，不能误判成机器人已消失。
func TestComputeTaskReceiptKeepsRetryingWhenBotLookupFails(t *testing.T) {
	const caller, bot = 95, 96
	receipt, st, pusher := ecsReceiptForBot(t, "e", caller, bot)
	deliverer := NewComputeTaskReceiptDeliverer(ecsReceiptStore{ecsDeliveryFixture{fakeComputeTaskReceiptStore: st}}, pusher)
	deliverer.SetBotOwner(receiptBotOwners{errs: map[int64]error{bot: fmt.Errorf("lookup: %w", context.DeadlineExceeded)}})
	for range 2 {
		if n, err := deliverer.SweepOnce(t.Context()); err != nil || n != 0 {
			t.Fatalf("sweep delivered=%d err=%v", n, err)
		}
	}
	if st.suppressed[receipt.ReceiptID] || st.attempts[receipt.ReceiptID] != 2 {
		t.Fatalf("transient lookup suppressed=%v attempts=%d", st.suppressed[receipt.ReceiptID], st.attempts[receipt.ReceiptID])
	}
	pusher.offlineUIDs = nil
	if n, err := deliverer.SweepOnce(t.Context()); err != nil || n != 1 || !st.delivered[receipt.ReceiptID] {
		t.Fatalf("reconnect delivered=%d err=%v", n, err)
	}
}

// 存储不支持抑制时不能反复报错卡住队列：退回普通退避重试。
func TestComputeTaskReceiptRetriesWhenStoreCannotSuppress(t *testing.T) {
	const caller, bot = 99, 100
	idx := 0
	receipt := rentalReceipt(store.ECSRental{ID: "ecs_" + strings.Repeat("g", 32), UID: caller, NotifyBotUID: bot},
		"job_completed", &idx, time.Now(), "ok")
	st := newFakeComputeTaskReceiptStore(receipt)
	plain := plainECSRentalStore{records: st}
	pusher := &fakeComputeTaskReceiptPusher{online: 1, offlineUIDs: map[int64]bool{bot: true}}
	deliverer := NewComputeTaskReceiptDeliverer(ecsReceiptStore{plain}, pusher)
	deliverer.SetBotOwner(receiptBotOwners{})
	if n, err := deliverer.SweepOnce(t.Context()); err != nil || n != 0 {
		t.Fatalf("sweep delivered=%d err=%v", n, err)
	}
	if st.attempts[receipt.ReceiptID] != 1 || st.delivered[receipt.ReceiptID] {
		t.Fatalf("attempts=%d delivered=%v, want a normal retry", st.attempts[receipt.ReceiptID], st.delivered[receipt.ReceiptID])
	}
}

// 归属正常且机器人离线时仍必须重试，等重连后补投。
func TestComputeTaskReceiptKeepsRetryingWhileBotOwnerMatches(t *testing.T) {
	const caller, bot = 97, 98
	receipt, st, pusher := ecsReceiptForBot(t, "f", caller, bot)
	deliverer := NewComputeTaskReceiptDeliverer(ecsReceiptStore{ecsDeliveryFixture{fakeComputeTaskReceiptStore: st}}, pusher)
	deliverer.SetBotOwner(receiptBotOwners{owners: map[int64]int64{bot: caller}})
	if n, err := deliverer.SweepOnce(t.Context()); err != nil || n != 0 {
		t.Fatalf("sweep delivered=%d err=%v", n, err)
	}
	if st.suppressed[receipt.ReceiptID] || st.attempts[receipt.ReceiptID] != 1 {
		t.Fatalf("offline owner suppressed=%v attempts=%d", st.suppressed[receipt.ReceiptID], st.attempts[receipt.ReceiptID])
	}
	pusher.offlineUIDs = nil
	if n, err := deliverer.SweepOnce(t.Context()); err != nil || n != 1 || !st.delivered[receipt.ReceiptID] {
		t.Fatalf("reconnect delivered=%d err=%v", n, err)
	}
}
