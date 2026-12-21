package postgres

import (
	"fmt"

	"github.com/openchat/openchat/server/store/types"
)

// Scope worker failures to this instance, not a sibling or a previous use
// of its name. No-op reports (including the old applied message) cannot
// resolve a failure. Account extension errors only concern the same window.
const sharedWorkerRenewalCheck = `
	SELECT COALESCE((
		SELECT r.status <> 'applied' OR r.new_expiry > l.package_expires_at
		FROM commercial_auto_renew_runs r
		WHERE r.uid = l.owner_uid AND r.created_at >= l.created_at
		  AND r.action = 'worker_renew'
		  AND right(r.operation_id, length(l.tenant_name)+8) = '-worker-' || l.tenant_name
		  AND r.status NOT IN ('unchanged','not_covered')
		  AND NOT (r.status = 'applied' AND r.message = '原机器期限无需重复同步')
		ORDER BY r.id DESC LIMIT 1
	), FALSE) OR COALESCE((
		SELECT r.status <> 'applied'
		FROM commercial_auto_renew_runs r
		WHERE r.uid = l.owner_uid AND r.created_at >= l.created_at
		  AND r.action = 'extend' AND r.previous_expiry = l.package_expires_at
		ORDER BY r.id DESC LIMIT 1
	), FALSE)
	FROM cloud_worker_lifecycles l
	WHERE l.id = $1 AND l.owner_uid = $2 AND l.tenant_name = $3
	  AND l.package_expires_at = $4 AND NOT l.sync_pending
	  AND ` + cloudWorkerSharedProfileFilter

func (a *Adapter) CheckSharedWorkerRenewal(item types.CloudWorkerLifecycle) error {
	var unresolved bool
	if err := a.db.QueryRow(sharedWorkerRenewalCheck, item.ID, item.OwnerUID, item.TenantName, item.PackageExpiresAt).Scan(&unresolved); err != nil {
		return fmt.Errorf("verify shared worker renewal history: %w", err)
	}
	if unresolved {
		return fmt.Errorf("unresolved renewal in commercial_auto_renew_runs")
	}
	return nil
}
