package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type ecsStore interface {
	ECSState(int64) (types.ECSRenewal, error)
	CheckOpenECS(CloudWorkerLifecycle) error
	RecordECSProbeFailure(CloudWorkerLifecycle) error
	SetECSPolicy(CloudWorkerLifecycle, string) error
	ClaimECS(CloudWorkerLifecycle, string, types.ECSProbe) error
	SaveECS(CloudWorkerLifecycle, types.ECSProbe) error
	ListECSChecks() ([]CloudWorkerLifecycle, error)
	ClaimExpirySnapshot(CloudWorkerLifecycle, bool) (bool, error)
}

func (h *CloudWorkerHandler) probeECS(db ecsStore, l CloudWorkerLifecycle) (types.ECSProbe, error) {
	if l.PackageExpiresAt.IsZero() && db.CheckOpenECS(l) != nil {
		return types.ECSProbe{}, fmt.Errorf("无法确认无期限机器的身份或管理状态，请刷新")
	}
	p, err := h.readECS(l)
	if err != nil {
		if recordErr := db.RecordECSProbeFailure(l); recordErr != nil {
			log.Printf("[cloud-worker] ECS probe warning id=%d: %v", l.ID, recordErr)
		}
		return p, err
	}
	if err = db.SaveECS(l, p); err != nil {
		log.Printf("[cloud-worker] ECS save id=%d: %v", l.ID, err)
		if recordErr := db.RecordECSProbeFailure(l); recordErr != nil {
			log.Printf("[cloud-worker] ECS reconcile warning id=%d: %v", l.ID, recordErr)
		}
		return p, fmt.Errorf("机器身份、期限或状态变化，请刷新")
	}
	return p, nil
}

func (h *CloudWorkerHandler) readECS(l CloudWorkerLifecycle) (types.ECSProbe, error) {
	var p types.ECSProbe
	profile, err := h.cloudWorkerProfileForTenant(l.TenantName)
	if err != nil || (profile != types.CloudWorkerPrivateNAT && profile != types.CloudWorkerPublicIP) || l.BillingMode != types.CloudWorkerMonthly || h.renewScript == "" {
		return p, fmt.Errorf("无法确认独享月付机器")
	}
	raw, err := h.runScriptTimeout(time.Minute, h.renewScript, "--name", l.TenantName, "--probe-only")
	lines := strings.Split(strings.TrimSpace(raw), "\n")
	if err != nil || json.Unmarshal([]byte(lines[len(lines)-1]), &p) != nil || p.Auto == nil || p.Expires.IsZero() || strings.TrimSpace(p.Instance) == "" {
		return p, fmt.Errorf("云端期限或自动续费状态未知")
	}
	return p, nil
}

// Every source (including manual renewals) shares the same per-period claim.
// Only a later provider expiry can resolve it, never a successful process exit.
func (h *CloudWorkerHandler) processECS(db ecsStore, l CloudWorkerLifecycle, source string, now time.Time) types.CloudWorkerRenewOutcome {
	out := types.CloudWorkerRenewOutcome{TenantName: l.TenantName, Status: "review"}
	s, err := db.ECSState(l.ID)
	if err != nil || s.Forced {
		out.Message = "无法确认机器状态"
		return out
	}
	if l.PackageExpiresAt.IsZero() && source != "monthly" {
		out.Status = types.CloudWorkerRenewNotCovered
		out.Message = "平台无到期日，仅支持云端核验，禁止续费"
		return out
	}
	if source == "package" && (s.Policy != "package" || s.Target == nil) {
		out.Status = types.CloudWorkerRenewNotCovered
		out.Message = "无该机器的套餐续期目标"
		return out
	}
	p, err := h.probeECS(db, l)
	// A package callback is one-shot. Only repeat the read, before claiming.
	if err != nil && source == "package" {
		time.Sleep(250 * time.Millisecond)
		p, err = h.probeECS(db, l)
	}
	if err != nil {
		out.Message = err.Error()
		return out
	}
	out.ExpiresAt = &p.Expires
	if l.PackageExpiresAt.IsZero() {
		// A package-less machine that the provider already renews and that is not
		// near expiry is the expected steady state for manual/internal machines.
		// Keep the renewal warning in the stored ECS state, but report no
		// background action so the hourly checker does not repeat the same
		// "review" log line forever.
		switch {
		case s.Pending != nil || s.Target != nil:
			out.Message = "平台无到期日，存在未决订单或套餐目标，请复核"
		case *p.Auto && p.Expires.After(now.Add(7*24*time.Hour)):
			out.Status = types.CloudWorkerRenewUnchanged
			out.Message = "仅核验云端，厂商自动续费已开启"
		case *p.Auto || !p.Expires.After(now.Add(7*24*time.Hour)):
			out.Message = "厂商自动续费已开启或云端期限不足，请人工复核"
		default:
			out.Status = types.CloudWorkerRenewUnchanged
			out.Message = "仅核验云端，平台仍无到期日"
		}
		return out
	}
	if *p.Auto || p.Expires.Before(l.PackageExpiresAt) {
		out.Message = "厂商自动续费已开启或期限短于平台，暂停下单"
		return out
	}
	if p.Expires.After(l.PackageExpiresAt) {
		out.Status = types.CloudWorkerRenewUnchanged
		out.Message = "已按云端期限校正，未重复购买"
		return out
	}
	if s.Pending != nil {
		out.Message = "上次续费尚待核验，禁止重复购买"
		return out
	}
	if source == "monthly" && (s.Policy != "monthly" || p.Expires.After(now.Add(7*24*time.Hour)) || !p.Expires.After(now)) || source == "package" && !s.Target.After(p.Expires) {
		out.Status = types.CloudWorkerRenewUnchanged
		out.Message = "未达到续费条件"
		return out
	}
	if err = db.ClaimECS(l, source, p); err != nil {
		out.Message = "续费已占用或状态变化，请核验"
		return out
	}
	runErr := runGuardedECSOrder(func() error {
		_, err := h.runScript(h.renewScript, "--name", l.TenantName, "--cycle-count", "1", "--expected-provider-expiry", p.Expires.UTC().Format(time.RFC3339Nano), "--expected-instance-id", p.Instance)
		return err
	})
	next, err := h.probeECS(db, l)
	if err != nil || next.Instance != p.Instance || !next.Expires.After(p.Expires) || *next.Auto {
		out.Message = "续费结果待核验，禁止重复下单"
		log.Printf("[cloud-worker] ECS review id=%d script_err=%v check=%v", l.ID, runErr, err)
		return out
	}
	out.ExpiresAt = &next.Expires
	out.Status = types.CloudWorkerRenewApplied
	out.Message = "云端已确认续期一个月"
	if source == "package" && s.Target.After(next.Expires) {
		out.Status = "review"
		out.Message = "云端已延长一个月，仍短于套餐目标，请复核"
	}
	return out
}

func (h *CloudWorkerHandler) StartECSChecks(ctx context.Context) {
	db, ok := h.credits.(ecsStore)
	if !ok || h.renewScript == "" {
		return
	}
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			rows, err := db.ListECSChecks()
			if err != nil {
				log.Printf("[cloud-worker] ECS list: %v", err)
			}
			for _, l := range rows {
				if ctx.Err() != nil {
					return
				}
				lock := h.lockOwnerOperation(l.OwnerUID)
				out := h.processECS(db, l, "monthly", time.Now())
				lock.Unlock()
				if out.Status != types.CloudWorkerRenewUnchanged {
					log.Printf("[cloud-worker] ECS check id=%d status=%s %s", l.ID, out.Status, out.Message)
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

func (h *CloudWorkerHandler) handleECSControl(w http.ResponseWriter, l CloudWorkerLifecycle, in sharedCloudWorkerTermInput) {
	fail := func(msg string) { writeJSON(w, http.StatusConflict, map[string]string{"error": msg}) }
	db, ok := h.credits.(ecsStore)
	if !ok || in.WorkerUID <= 0 || in.WorkerUID != l.WorkerUID || l.BillingMode != types.CloudWorkerMonthly {
		fail("机器身份或计费模式不匹配")
		return
	}
	if l.PackageExpiresAt.IsZero() && in.Action != "sync_provider_term" {
		fail("平台无到期日，仅支持云端核验")
		return
	}
	policy := in.RenewalPolicy
	if in.Action == "set_renewal_policy" && policy != "package" && policy != "off" && !(policy == "monthly" && in.ConfirmCharge) {
		fail("策略无效或未确认单机扣费")
		return
	}
	if in.Action == "sync_provider_term" || policy == "monthly" {
		p, err := h.probeECS(db, l)
		if err != nil {
			fail(err.Error())
			return
		}
		if l.PackageExpiresAt.IsZero() {
			s, err := db.ECSState(l.ID)
			if err != nil {
				fail("无法读取核验结果，请刷新")
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"status": "completed", "tenant_name": l.TenantName, "provider_expires_at": p.Expires, "provider_auto_renew": *p.Auto, "provider_checked_at": s.Checked, "renewal_warning": s.Warning})
			return
		}
		if policy == "monthly" && (*p.Auto || !p.Expires.Equal(l.PackageExpiresAt)) {
			fail("云端期限有变或开关冲突，请刷新后复核")
			return
		}
	}
	if in.Action == "set_renewal_policy" {
		if err := db.SetECSPolicy(l, policy); err != nil {
			fail("未更改策略，请核对期限、机器类型及未决订单")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "completed", "tenant_name": l.TenantName})
}

func (h *CloudWorkerHandler) allowECSExpiry(db ecsStore, l CloudWorkerLifecycle, now time.Time) bool {
	if l.PackageExpiresAt.IsZero() {
		return false
	}
	p, err := h.probeECS(db, l)
	if err != nil || *p.Auto || !p.Expires.Equal(l.PackageExpiresAt) || p.Expires.After(now) {
		return false
	}
	s, err := db.ECSState(l.ID)
	return err == nil && s.Policy != "monthly" && s.Pending == nil && s.Target == nil && !s.Forced
}
