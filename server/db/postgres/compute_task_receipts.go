package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"

	"github.com/openchat/openchat/server/store"
)

// Cats 算力任务的回执收件箱（迁移 000085 + 000109）。
//
// 一个任务可以有两阶段回执：settle 写 event=settled（作业结果/扣费先到），
// finish/expire 写 event=final（节点真正 released/rejected 后）。receipt_id 由
// quote_id + event 确定性派生，重放不会产生重复；真实终态/结算与回执同事务写入。
//
// 回执在 FinishComputeTask 的事务内写入：和结算、终态同一个提交，所以不存在
// 「扣了钱却没有回执」的中间态。旧客户端忽略 event 时只消费第一条 settled，
// finish 的 final 回执会作为新 receipt_id 被新客户端接管。

var _ store.ComputeTaskReceiptStore = (*Adapter)(nil)

// insertComputeTaskReceiptTx 写一条终态回执；event 必须是 settled 或 final。
func insertComputeTaskReceiptTx(ctx context.Context, tx *sql.Tx, quoteID string, uid int64, event, state string, chargedUnits int64, progress store.ComputeTaskProgress, now time.Time) error {
	if event != store.ComputeTaskReceiptEventSettled && event != store.ComputeTaskReceiptEventFinal {
		return fmt.Errorf("insert compute task receipt: invalid event %q", event)
	}
	receiptID := store.ComputeTaskReceiptIDForQuoteEvent(quoteID, event)
	payload := store.BuildComputeTaskReceiptPayload(receiptID, quoteID, event, state, state, chargedUnits, progress, now)
	// notify_bot_uid 从任务行取：报价时定下、确认时复制过来。缺行时退回 0
	// （账号级调用），投递器就只推 caller_uid，与旧行为一致。
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO compute_task_receipts (receipt_id, quote_id, event, caller_uid, notify_bot_uid, status, payload_json, created_at)
		VALUES ($1::varchar, $2::varchar, $3::varchar, $4::bigint,
		        COALESCE((SELECT notify_bot_uid FROM compute_tasks WHERE quote_id = $2::varchar), 0),
		        $5::varchar, $6::jsonb, $7::timestamptz)
		ON CONFLICT DO NOTHING`,
		receiptID, quoteID, event, uid, state, string(payload), now); err != nil {
		return fmt.Errorf("insert compute task receipt: %w", err)
	}
	return nil
}

func (a *Adapter) ListUndeliveredComputeTaskReceipts(ctx context.Context, limit int) ([]store.ComputeTaskReceipt, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := a.db.QueryContext(ctx, `
		SELECT receipt_id, quote_id, caller_uid, notify_bot_uid, status, payload_json, delivery_attempts, created_at
		FROM compute_task_receipts
		WHERE delivered_at IS NULL
		ORDER BY created_at, receipt_id
		LIMIT $1`, limit)
	if err != nil {
		return nil, fmt.Errorf("list undelivered compute task receipts: %w", err)
	}
	defer rows.Close()
	var out []store.ComputeTaskReceipt
	for rows.Next() {
		var (
			receipt store.ComputeTaskReceipt
			payload []byte
		)
		if err := rows.Scan(&receipt.ReceiptID, &receipt.QuoteID, &receipt.CallerUID,
			&receipt.NotifyBotUID, &receipt.Status, &payload, &receipt.DeliveryAttempts, &receipt.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan compute task receipt: %w", err)
		}
		receipt.Payload = append(json.RawMessage(nil), payload...)
		out = append(out, receipt)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate compute task receipts: %w", err)
	}
	return out, nil
}

func (a *Adapter) MarkComputeTaskReceiptDelivered(ctx context.Context, receiptID string) error {
	_, err := a.db.ExecContext(ctx, `
		UPDATE compute_task_receipts SET delivered_at = clock_timestamp()
		WHERE receipt_id = $1 AND delivered_at IS NULL`, receiptID)
	if err != nil {
		return fmt.Errorf("mark compute task receipt delivered: %w", err)
	}
	return nil
}

func (a *Adapter) TouchComputeTaskReceiptDelivery(ctx context.Context, receiptID string) error {
	_, err := a.db.ExecContext(ctx, `
		UPDATE compute_task_receipts SET delivery_attempts = delivery_attempts + 1
		WHERE receipt_id = $1 AND delivered_at IS NULL`, receiptID)
	if err != nil {
		return fmt.Errorf("touch compute task receipt delivery: %w", err)
	}
	return nil
}
