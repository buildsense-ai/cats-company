package server

import (
	"fmt"
	"log"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

// A legacy shared instance may coexist with a dedicated machine package.
// Its later coverage is evidence to investigate, not authority to move the
// instance to a new product, extend its term or report a provider sync.
func (h *CloudWorkerHandler) unchangedSharedRenewal(uid int64, item CloudWorkerLifecycle) types.CloudWorkerRenewOutcome {
	out := types.CloudWorkerRenewOutcome{TenantName: item.TenantName, ExpiresAt: sharedCloudWorkerDeadline(item)}
	finish := func(status, message string) types.CloudWorkerRenewOutcome {
		out.Status, out.Message = status, message
		if status == types.CloudWorkerRenewFailed {
			log.Printf("[cloud-worker] shared renewal failed uid=%d tenant=%s: %s", uid, item.TenantName, message)
		}
		return out
	}
	if uid <= 0 || uid != item.OwnerUID || item.SyncPending {
		return finish(types.CloudWorkerRenewFailed, "机器归属或同步状态异常，请核对")
	}
	switch types.CloudWorkerExpiryModeOrDefault(item.ExpiryMode) {
	case types.CloudWorkerExpiryFixed, types.CloudWorkerExpiryPermanent:
		return finish(types.CloudWorkerRenewNotCovered, "独立机器期限不随套餐续期")
	case types.CloudWorkerExpiryLegacy, types.CloudWorkerExpiryFollowPlan:
	default:
		return finish(types.CloudWorkerRenewFailed, "未知机器期限模式，请核对")
	}
	reader, ok := h.db.(interface {
		GetSharedCloudWorkerPackageTerm(int64) (*types.CloudWorkerPackageTerm, error)
	})
	if !ok {
		return finish(types.CloudWorkerRenewFailed, "机器权益查询不可用")
	}
	term, err := reader.GetSharedCloudWorkerPackageTerm(uid)
	if err != nil {
		return finish(types.CloudWorkerRenewFailed, "机器权益查询失败，请核对")
	}
	if term == nil {
		return finish(types.CloudWorkerRenewNotCovered, "当前没有有效机器权益，机器未续期")
	}
	if out.ExpiresAt != nil && (term.ExpiresAt == nil || term.ExpiresAt.After(*out.ExpiresAt)) {
		end := "长期"
		if term.ExpiresAt != nil {
			end = term.ExpiresAt.UTC().Format(time.RFC3339)
		}
		return finish(types.CloudWorkerRenewFailed, fmt.Sprintf("机器权益至 %s，原机器仍于 %s 到期，未续期，请核对套餐与部署类型", end, out.ExpiresAt.Format(time.RFC3339)))
	}
	return finish(types.CloudWorkerRenewUnchanged, "机器期限未变化，未执行续期")
}

// Called before either automatic claim, not from explicit deletion handlers.
func (h *CloudWorkerHandler) holdSharedWorkerExpiry(item CloudWorkerLifecycle, now time.Time) bool {
	profile, err := h.cloudWorkerProfileForTenant(item.TenantName)
	hold := func(reason string) bool {
		log.Printf("[cloud-worker] shared expiry held uid=%d tenant=%s lifecycle=%d mode=%s expiry=%s: %s", item.OwnerUID, item.TenantName, item.ID, item.ExpiryMode, item.PackageExpiresAt, reason)
		return true
	}
	if err != nil {
		return hold(err.Error())
	}
	if profile != types.CloudWorkerPackedShared {
		return false
	}
	// Retained and open-ended rows never get automatic cleanup dates. A
	// deadline before paid expiry likewise only comes from forced cleanup.
	if item.State != "active" && !item.DeleteAfter.IsZero() && (item.RetainData || item.PackageExpiresAt.IsZero() || item.DeleteAfter.Before(item.PackageExpiresAt)) {
		return false
	}
	if item.SyncPending || item.PackageExpiresAt.IsZero() || item.PackageExpiresAt.After(now) || item.ExpiryMode == types.CloudWorkerExpiryPermanent {
		return hold("machine is not due or sync is pending")
	}
	if item.ExpiryMode == types.CloudWorkerExpiryFixed {
		return false
	}
	out := h.unchangedSharedRenewal(item.OwnerUID, item)
	if out.Status == types.CloudWorkerRenewFailed {
		return hold(out.Message)
	}
	audit, ok := h.db.(interface {
		CheckSharedWorkerRenewal(types.CloudWorkerLifecycle) error
	})
	if !ok {
		return hold("renewal history unavailable")
	}
	if err := audit.CheckSharedWorkerRenewal(item); err != nil {
		return hold(err.Error())
	}
	return false
}
