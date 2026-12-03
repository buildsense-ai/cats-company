package postgres

import (
	"fmt"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

// QueueCloudWorkerCredit parks a reservation that could not be provisioned
// because the package tier has no free slot. It must be called with the
// reservation still held, so the credit cannot be spent by a concurrent create
// in between.
func (a *Adapter) QueueCloudWorkerCredit(uid int64, reservation string) (bool, error) {
	if uid <= 0 || reservation == "" {
		return false, fmt.Errorf("invalid cloud worker queue request")
	}
	tx, err := a.db.Begin()
	if err != nil {
		return false, fmt.Errorf("begin cloud worker queue: %w", err)
	}
	defer tx.Rollback()
	if err := lockCommercialOfficialPlanTier(tx, uid); err != nil {
		return false, err
	}
	result, err := tx.Exec(`
		UPDATE cloud_worker_credits c
		SET state = 'queued', reservation_ref = '', reserved_at = NULL,
		    queued_at = CURRENT_TIMESTAMP
		WHERE c.uid = $1 AND c.reservation_ref = $2 AND c.state = 'reserved'
		  AND (c.expires_at IS NULL OR c.expires_at > CURRENT_TIMESTAMP)
		  AND (c.entitlement_id IS NULL OR EXISTS (
			SELECT 1 FROM commercial_entitlements e
			WHERE e.id = c.entitlement_id AND e.uid = c.uid AND e.state = 'active'
		  ))
		  AND (c.entitlement_id IS NOT NULL OR c.source_ref NOT LIKE 'order:%' OR EXISTS (
			SELECT 1 FROM commercial_entitlements e
			WHERE e.uid = c.uid AND e.source = 'order' AND c.source_ref = 'order:' || e.source_ref
			  AND e.state = 'active'
		  ))`, uid, reservation)
	if err != nil {
		return false, fmt.Errorf("queue cloud worker credit: %w", err)
	}
	n, _ := result.RowsAffected()
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("commit cloud worker queue: %w", err)
	}
	return n == 1, nil
}

// CloudWorkerQueuePosition reports how many older queued credits are ahead of
// this owner, so the console can say "前面还有 N 位" instead of a vague wait.
//
// It returns -1 when the owner has nothing queued. Using 0 for "not queued"
// would hide the only queued buyer in the fleet: they are first in line, so the
// count ahead of them is legitimately 0.
func (a *Adapter) CloudWorkerQueuePosition(uid int64) (int, error) {
	if uid <= 0 {
		return -1, fmt.Errorf("invalid cloud worker queue owner")
	}
	var position int
	err := a.db.QueryRow(`
		WITH eligible AS (
			SELECT uid, queued_at FROM cloud_worker_credits
			WHERE state = 'queued' AND source_ref NOT LIKE 'ops:%'
			  AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
		), target AS (SELECT MIN(queued_at) AS queued_at FROM eligible WHERE uid = $1)
		SELECT CASE WHEN target.queued_at IS NULL THEN -1
			ELSE (SELECT COUNT(*) FROM eligible WHERE queued_at < target.queued_at) END
		FROM target`, uid).Scan(&position)
	if err != nil {
		return -1, fmt.Errorf("cloud worker queue position: %w", err)
	}
	return position, nil
}

// ListOrphanedCloudWorkerCredits returns owners who still hold an unspent
// credit from a purchase or redemption that nobody has tried to spend for a while.
//
// A purchase or redemption grants a credit in a transaction and schedules
// provisioning after commit. If the process exits in between, this scan
// retries the create from the durable credit. Operator-issued credits remain
// available for the owner to spend manually.
//
// The scan includes:
//   - only 'available', so a create that is still running ('reserved') or one
//     that parked on a full pool ('queued', handled by retryQueuedCloudWorkerCredits)
//     is never double-spent
//   - only credits older than minAge, so the normal payment-path goroutine is
//     never raced
func (a *Adapter) ListOrphanedCloudWorkerCredits(minAge time.Duration, limit int) ([]int64, error) {
	if limit <= 0 {
		limit = 10
	}
	if minAge < 0 {
		minAge = 0
	}
	rows, err := a.db.Query(`
		SELECT uid FROM cloud_worker_credits
		WHERE state = 'available'
		  AND (source_ref LIKE 'order:%' OR source_ref LIKE 'invite:%' OR source_ref LIKE 'user-referral:%')
		  AND created_at <= CURRENT_TIMESTAMP - $1::interval
		  AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
		GROUP BY uid
		ORDER BY MIN(created_at)
		LIMIT $2`, fmt.Sprintf("%d seconds", int(minAge.Seconds())), limit)
	if err != nil {
		return nil, fmt.Errorf("list orphaned cloud worker credits: %w", err)
	}
	defer rows.Close()
	var uids []int64
	for rows.Next() {
		var uid int64
		if err := rows.Scan(&uid); err != nil {
			return nil, fmt.Errorf("scan orphaned cloud worker credit: %w", err)
		}
		uids = append(uids, uid)
	}
	return uids, rows.Err()
}

// ListQueuedCloudWorkerCredits returns queued credits old enough to retry.
// The minimum age keeps a retry loop from spinning against the same full pool
// within one sweep interval, and lets a burst of purchases queue up in order.
func (a *Adapter) ListQueuedCloudWorkerCredits(minAge time.Duration, limit int) ([]types.CloudWorkerQueuedCredit, error) {
	if limit <= 0 {
		limit = 20
	}
	if minAge < 0 {
		minAge = 0
	}
	rows, err := a.db.Query(`
		SELECT uid, runtime_plan, queued_at
		FROM cloud_worker_credits
		WHERE state = 'queued' AND source_ref NOT LIKE 'ops:%' AND queued_at <= CURRENT_TIMESTAMP - $1::interval
		  AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
		ORDER BY queued_at
		LIMIT $2`, fmt.Sprintf("%d seconds", int(minAge.Seconds())), limit)
	if err != nil {
		return nil, fmt.Errorf("list queued cloud worker credits: %w", err)
	}
	defer rows.Close()
	var queued []types.CloudWorkerQueuedCredit
	for rows.Next() {
		var item types.CloudWorkerQueuedCredit
		if err := rows.Scan(&item.UID, &item.Tier, &item.QueuedAt); err != nil {
			return nil, fmt.Errorf("scan queued cloud worker credit: %w", err)
		}
		queued = append(queued, item)
	}
	return queued, rows.Err()
}

// ClaimQueuedCloudWorkerCredit turns one queued credit back into a spendable
// one so the normal create path can reserve it. It is intentionally narrow: a
// concurrent manual create, a refund, or an expiry can change the row first, in
// which case the claim reports false and the caller simply skips this round.
func (a *Adapter) ClaimQueuedCloudWorkerCredit(uid int64) (bool, error) {
	if uid <= 0 {
		return false, fmt.Errorf("invalid cloud worker queue claim")
	}
	result, err := a.db.Exec(`
		UPDATE cloud_worker_credits
		SET state = 'available', queued_at = NULL
		WHERE uid = $1 AND state = 'queued' AND source_ref NOT LIKE 'ops:%'
		  AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`, uid)
	if err != nil {
		return false, fmt.Errorf("claim queued cloud worker credit: %w", err)
	}
	n, _ := result.RowsAffected()
	return n > 0, nil
}

// ClaimQueuedCloudWorkerRuntimeCredit releases one credit of the queued tier.
// Releasing every tier for the owner would strand the remaining manual grants
// after a filtered retry, or release a tier that has just queued again.
func (a *Adapter) ClaimQueuedCloudWorkerRuntimeCredit(uid int64, runtimePlan string) (bool, error) {
	runtimePlan, valid := types.NormalizeCloudWorkerRuntimePlan(runtimePlan)
	if uid <= 0 || !valid || runtimePlan == "" {
		return false, fmt.Errorf("invalid cloud worker runtime queue claim")
	}
	result, err := a.db.Exec(`
		UPDATE cloud_worker_credits
		SET state = 'available', queued_at = NULL
		WHERE id = (
			SELECT id FROM cloud_worker_credits
			WHERE uid = $1 AND state = 'queued' AND source_ref NOT LIKE 'ops:%'
			  AND deployment_profile = 'packed_shared' AND billing_mode = 'month'
			  AND COALESCE(NULLIF(runtime_plan, ''), 'standard') = $2
			  AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
			ORDER BY queued_at, id
			FOR UPDATE SKIP LOCKED LIMIT 1
		)`, uid, runtimePlan)
	if err != nil {
		return false, fmt.Errorf("claim queued cloud worker runtime credit: %w", err)
	}
	n, _ := result.RowsAffected()
	return n == 1, nil
}
