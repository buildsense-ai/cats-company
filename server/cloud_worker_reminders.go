package server

import (
	"context"
	"crypto/sha256"
	"fmt"
	"log"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type cloudWorkerReminderStore interface {
	ClaimCloudWorkerReminder(context.Context) (*types.CloudWorkerReminder, error)
	CloudWorkerReminderCurrent(context.Context, types.CloudWorkerReminder) (bool, error)
	FinishCloudWorkerReminder(context.Context, types.CloudWorkerReminder, string) error
}

// StartCloudWorkerReminders runs independently of billing and cleanup. There is
// no private system inbox: only the attempt ledger is durable, not a chat item.
func StartCloudWorkerReminders(ctx context.Context, db any, push *PushNotificationService) {
	store, ok := db.(cloudWorkerReminderStore)
	if !ok {
		log.Print("[cloud-worker] reminders unavailable: no reminder store")
		return
	}
	go func() {
		log.Print("[cloud-worker] reminders: Web Push only; acceptance does not confirm receipt; see cloud_worker_reminders")
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for ctx.Err() == nil {
			for i := 0; i < 100 && ctx.Err() == nil; i++ {
				more, err := processCloudWorkerReminder(ctx, store, push)
				if err != nil {
					if ctx.Err() == nil {
						log.Print("[cloud-worker] reminder store error; will retry")
					}
					break
				}
				if !more {
					break
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}

func processCloudWorkerReminder(ctx context.Context, store cloudWorkerReminderStore, push *PushNotificationService) (bool, error) {
	// Total budget (including waiting for the claim) is shorter than its lease.
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	r, err := store.ClaimCloudWorkerReminder(ctx)
	if err != nil || r == nil {
		return false, err
	}
	sendCtx, stop := context.WithTimeout(ctx, 40*time.Second)
	status := deliverCloudWorkerReminder(sendCtx, store, push, *r)
	stop()
	return true, store.FinishCloudWorkerReminder(ctx, *r, status)
}

func deliverCloudWorkerReminder(ctx context.Context, store cloudWorkerReminderStore, push *PushNotificationService, r types.CloudWorkerReminder) string {
	if !push.Enabled() {
		return "disabled"
	}
	notice := cloudWorkerReminderNotice(r)
	if notice.Body == "" {
		return "failed"
	}
	status := "unsubscribed"
	// Recheck ownership, retention and the current window after subscription
	// lookup, before each device. Never persist provider errors or endpoints.
	result, err := push.sendToUserFiltered(ctx, r.OwnerUID, notice, nil, func(sub *types.PushSubscription) bool {
		if sub.UID != r.OwnerUID || status != "unsubscribed" {
			return false
		}
		current, err := store.CloudWorkerReminderCurrent(ctx, r)
		if err != nil {
			status = "failed"
			return false
		}
		if !current {
			status = "stale"
			return false
		}
		return true
	})
	// One provider acceptance satisfies the user-level reminder. Retrying a
	// partial success would repeatedly notify healthy devices.
	if result.Accepted > 0 {
		return "accepted"
	}
	if err != nil {
		return "failed"
	}
	return status
}

func cloudWorkerReminderNotice(r types.CloudWorkerReminder) PushNotification {
	// A crash between provider acceptance and DB acknowledgement can replay a
	// push. Keep its browser replacement tag stable without exposing machine IDs.
	key := sha256.Sum256([]byte(fmt.Sprintf("%d:%s:%d", r.WorkerUID, r.Stage, r.Deadline.UnixMicro())))
	n := PushNotification{Title: "云员工提醒", URL: "/", Tag: fmt.Sprintf("cw-%x", key[:16])}
	switch r.Stage {
	case "expires_7d":
		n.Body = "云员工将在 7 天内到期，请前往云员工页面查看续费选项。"
	case "expires_3d":
		n.Body = "云员工将在 3 天内到期，请前往云员工页面查看续费选项。"
	case "expires_1d":
		n.Body = "云员工将在 24 小时内到期，请及时查看续费选项。"
	case "paused":
		n.Body = "云员工已到期暂停，请前往云员工页面查看恢复方式。"
	case "delete_24h":
		n.Body = "云员工已暂停，按当前计划将在 24 小时内删除数据，请立即查看并处理。"
	}
	return n
}
