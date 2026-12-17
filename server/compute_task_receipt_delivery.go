package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"sync"
	"time"

	"github.com/openchat/openchat/server/store"
)

// Cats 算力任务完成回执的投递器。
//
// 与 service_run_receipts 是两条独立链路：算力任务是 /api/compute/tasks/... 这个
// 独立工具，不走 service_runs，所以回执自己入箱（FinishComputeTask 同一事务）：
//   - 至少一次投递：≥1 个在线连接接收才标 delivered；否则留存（attempts 计数），
//     下轮 / 调用方重连后补投；
//   - 幂等去重：receipt_id 由 quote_id 确定性派生（ctr_<quote 去 hpc_ 前缀>），
//     重投同 id 同内容，接收方据 id 去重；
//   - 离线待取：周期扫描兜底，拉取（catsco_compute_task_status）永远是真相通道。
//
// worker finish 成功后立即 Kick 一轮（ComputeTaskHandler 注入同一个 kicker），
// 周期扫描只是兜底：Kick 丢了、进程重启、离线补投都靠它。
const (
	computeTaskReceiptSweepInterval = 5 * time.Second
	computeTaskReceiptSweepBatch    = 50
	computeTaskReceiptSweepTimeout  = 10 * time.Second
)

// computeTaskReceiptPusher 把回执推给 uid 的在线连接，返回接收连接数（*Hub 实现）。
type computeTaskReceiptPusher interface {
	PushComputeTaskReceipt(uid int64, receipt *MsgComputeTaskReceipt) int
}

// BotOwnerResolver reports which account owns a bot. A nil resolver keeps the
// historical behaviour where an undeliverable receipt retries indefinitely.
type BotOwnerResolver interface {
	GetBotOwner(botUID int64) (int64, error)
}

// ecsReceiptSuppressor retires a receipt that can never be delivered. Only the
// ECS table has a suppression column; other stores keep retrying.
type ecsReceiptSuppressor interface {
	SuppressECSRentalReceipt(ctx context.Context, receiptID string) error
}

// errReceiptSuppressionUnsupported lets a wrapper store report that it cannot
// retire receipts; delivery then falls back to the normal retry queue.
var errReceiptSuppressionUnsupported = errors.New("receipt store cannot suppress receipts")

type ComputeTaskReceiptDeliverer struct {
	store    store.ComputeTaskReceiptStore
	pusher   computeTaskReceiptPusher
	interval time.Duration
	kickCh   chan struct{}
	stopOnce sync.Once
	stopCh   chan struct{}
	botOwner BotOwnerResolver
}

func NewComputeTaskReceiptDeliverer(st store.ComputeTaskReceiptStore, pusher computeTaskReceiptPusher) *ComputeTaskReceiptDeliverer {
	return &ComputeTaskReceiptDeliverer{
		store:  st,
		pusher: pusher,
		kickCh: make(chan struct{}, 1),
		stopCh: make(chan struct{}),
	}
}

// SetBotOwner 注入 bot 归属来源。注入后，原机器人被删除或改属他人时回执不再
// 无限重试；未注入时保持原有重试行为。
func (d *ComputeTaskReceiptDeliverer) SetBotOwner(owner BotOwnerResolver) {
	if d == nil {
		return
	}
	d.botOwner = owner
}

// Kick 唤醒一轮即时投递（非阻塞；worker finish 成功后调用，未注入时靠周期扫描兜底）。
// nil 接收者安全：装配处可以用可选 kicker 直接注入，不必判空。
func (d *ComputeTaskReceiptDeliverer) Kick() {
	if d == nil {
		return
	}
	select {
	case d.kickCh <- struct{}{}:
	default:
	}
}

// Start 周期投递循环（阻塞；挂 goroutine，与 service receipt 投递器同模式）。
func (d *ComputeTaskReceiptDeliverer) Start(interval time.Duration) {
	if d == nil {
		return
	}
	if interval <= 0 {
		interval = computeTaskReceiptSweepInterval
	}
	if d.store == nil {
		return
	}
	d.interval = interval
	d.sweep()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-d.stopCh:
			return
		case <-d.kickCh:
			d.sweep()
		case <-ticker.C:
			d.sweep()
		}
	}
}

func (d *ComputeTaskReceiptDeliverer) Stop() {
	if d == nil {
		return
	}
	d.stopOnce.Do(func() { close(d.stopCh) })
}

func (d *ComputeTaskReceiptDeliverer) sweep() {
	ctx, cancel := context.WithTimeout(context.Background(), computeTaskReceiptSweepTimeout)
	defer cancel()
	if _, err := d.SweepOnce(ctx); err != nil {
		log.Printf("compute task receipt delivery: %v", err)
	}
}

// SweepOnce 投递一轮待投递回执（测试直接调用）。返回本轮送达数。
func (d *ComputeTaskReceiptDeliverer) SweepOnce(ctx context.Context) (int, error) {
	if d == nil || d.store == nil {
		return 0, nil
	}
	receipts, err := d.store.ListUndeliveredComputeTaskReceipts(ctx, computeTaskReceiptSweepBatch)
	if err != nil {
		return 0, err
	}
	delivered := 0
	_, ecs := d.store.(ecsReceiptStore)
	for _, receipt := range receipts {
		var msg MsgComputeTaskReceipt
		if err := json.Unmarshal(receipt.Payload, &msg); err != nil || msg.ReceiptID == "" || (ecs && msg.ReceiptID != receipt.ReceiptID) {
			log.Printf("compute task receipt %s payload invalid: %v", receipt.ReceiptID, err)
			// ECS can back off malformed legacy payloads without claiming delivery.
			handle := d.store.MarkComputeTaskReceiptDelivered
			if ecs {
				handle = d.store.TouchComputeTaskReceiptDelivery
			}
			if err := handle(ctx, receipt.ReceiptID); err != nil {
				return delivered, err
			}
			continue
		}
		if msg.Kind != "ecs" && len(msg.Progress) != 0 {
			// Receipts saved before public projection can still be pending delivery.
			var progress store.ComputeTaskProgress
			if err := json.Unmarshal(msg.Progress, &progress); err != nil {
				msg.Progress = nil
			} else {
				msg.Progress, _ = json.Marshal(progress.PublicView())
			}
		}
		if d.pusher != nil && d.deliver(receipt, &msg) {
			if err := d.store.MarkComputeTaskReceiptDelivered(ctx, receipt.ReceiptID); err != nil {
				return delivered, err
			}
			delivered++
			continue
		}
		// 原机器人被删除或改属他人后，这条回执永远不会被投递：标记抑制，
		// 不再消耗退避队列，也不假标已送达。
		if suppressed, err := d.suppressUnreachableReceipt(ctx, receipt); err != nil {
			return delivered, err
		} else if suppressed {
			log.Printf("compute task receipt %s suppressed: bot %d is gone or no longer owned by the caller",
				receipt.ReceiptID, receipt.NotifyBotUID)
			continue
		}
		// 无在线连接：留存待补投（attempts 累计，可观测）。
		if err := d.store.TouchComputeTaskReceiptDelivery(ctx, receipt.ReceiptID); err != nil {
			return delivered, err
		}
	}
	return delivered, nil
}

// deliver reports queue acceptance, not client acknowledgement. Only the
// originating bot can resume an ECS conversation. Legacy ECS rentals without
// a bot use the account; non-ECS receipts retain their caller fallback.
func (d *ComputeTaskReceiptDeliverer) deliver(receipt store.ComputeTaskReceipt, msg *MsgComputeTaskReceipt) bool {
	if _, ecs := d.store.(ecsReceiptStore); ecs && receipt.NotifyBotUID > 0 {
		return d.pusher.PushComputeTaskReceipt(receipt.NotifyBotUID, msg) > 0
	}
	for _, uid := range []int64{receipt.NotifyBotUID, receipt.CallerUID} {
		if uid <= 0 {
			continue
		}
		if d.pusher.PushComputeTaskReceipt(uid, msg) > 0 {
			return true
		}
	}
	return false
}

// PushComputeTaskReceipt 把回执推给调用方账号的在线连接（走本地 hub 路由）。
func (h *Hub) PushComputeTaskReceipt(uid int64, receipt *MsgComputeTaskReceipt) int {
	if h == nil || receipt == nil || uid <= 0 {
		return 0
	}
	return h.sendToUserExceptConfirmed(uid, &ServerMessage{ComputeTaskReceipt: receipt}, nil)
}

// suppressUnreachableReceipt retires a receipt whose bot can never receive it:
// the row is gone, its owner is unset, or it now belongs to another account.
// Transient lookup failures keep the receipt in the retry queue, and a store
// that cannot suppress receipts keeps the historical retry behaviour.
func (d *ComputeTaskReceiptDeliverer) suppressUnreachableReceipt(ctx context.Context, receipt store.ComputeTaskReceipt) (bool, error) {
	if !d.botReceiptUnreachable(ctx, receipt) {
		return false, nil
	}
	suppress, ok := d.store.(ecsReceiptSuppressor)
	if !ok {
		return false, nil
	}
	err := suppress.SuppressECSRentalReceipt(ctx, receipt.ReceiptID)
	if errors.Is(err, errReceiptSuppressionUnsupported) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// botReceiptUnreachable reports whether the receipt's bot can never receive it.
// Transient lookup failures return false so the retry queue keeps the receipt.
func (d *ComputeTaskReceiptDeliverer) botReceiptUnreachable(ctx context.Context, receipt store.ComputeTaskReceipt) bool {
	if d.botOwner == nil || d.pusher == nil || receipt.NotifyBotUID <= 0 {
		return false
	}
	if _, ecs := d.store.(ecsReceiptStore); !ecs {
		return false
	}
	owner, err := d.botOwner.GetBotOwner(receipt.NotifyBotUID)
	if errors.Is(err, sql.ErrNoRows) {
		return true
	}
	if err != nil || owner <= 0 {
		return err == nil
	}
	return owner != receipt.CallerUID
}
