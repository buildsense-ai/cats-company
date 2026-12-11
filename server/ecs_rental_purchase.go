package server

import (
	"errors"
	"strings"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

func normalizeECSPurchaseMode(provider, mode string) (string, error) {
	switch strings.TrimSpace(mode) {
	case "", rental.PurchaseOnDemand:
		return rental.PurchaseOnDemand, nil
	case rental.PurchaseSpot:
		if strings.TrimSpace(provider) != "aliyun" {
			return "", errors.New("抢占式实例目前仅支持 provider=aliyun")
		}
		return rental.PurchaseSpot, nil
	default:
		return "", errors.New("purchase_mode 只支持 on_demand 或 spot")
	}
}

func ecsPurchaseOptions(provider string) []map[string]any {
	options := []map[string]any{{
		"id": rental.PurchaseOnDemand, "label": "按量付费", "default": true,
		"interruptible": false, "guidance": "没有抢占回收，适合交互测试、需要稳定运行或不易重跑的任务。",
	}}
	if provider == "aliyun" {
		options = append(options, map[string]any{
			"id": rental.PurchaseSpot, "label": "抢占式实例", "interruptible": true,
			"guidance": "可能更便宜，但价格和库存会变化，云厂商可能提前回收。只用于可重跑、能保存检查点的任务；缺货不会自动切换按量。",
		})
	}
	return options
}

const ecsWaitForReady = "开通中：最长交付窗口为确认后 10 分钟，不是开机耗时承诺。建议每 10 秒查询 status，机器到 ready 再 SSH 或 exec，租期从 ready 开始。除非用户取消，不要因暂未就绪而释放或重新下单。"

func ecsRentalStartupWindow(confirmed, now time.Time) map[string]any {
	window := map[string]any{
		"max_wait_seconds":   int(ecsProvisionTTL / time.Second),
		"poll_after_seconds": int(ecsPollInterval / time.Second),
		"wait_for_state":     "ready",
		"guidance":           ecsWaitForReady,
	}
	if !confirmed.IsZero() {
		deadline := confirmed.Add(ecsProvisionTTL)
		remaining := max(0, deadline.Sub(now))
		window["deadline_at"] = deadline
		window["remaining_seconds"] = int((remaining + time.Second - 1) / time.Second)
	}
	return window
}
