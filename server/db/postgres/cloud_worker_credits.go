package postgres

import (
	"database/sql"
	"fmt"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// CloudWorkerCreditSummary reports paid one-time cloud-worker credits. A
// consumed credit is intentionally not returned when the worker is deleted.
//
// A queued credit still counts toward the total: the buyer paid for a machine and
// is waiting for capacity, so dropping it from the count would make a purchase
// look like it never happened while the queue hint was showing.
func (a *Adapter) CloudWorkerCreditSummary(uid int64) (total, available int, err error) {
	if uid <= 0 {
		return 0, 0, fmt.Errorf("invalid cloud worker credit owner")
	}
	err = a.db.QueryRow(`
		SELECT COUNT(*) FILTER (WHERE state IN ('available','reserved','consumed','queued')),
		       COUNT(*) FILTER (WHERE state = 'available')
		FROM cloud_worker_credits
		WHERE uid = $1 AND source_ref NOT LIKE 'ops:%' AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`, uid).Scan(&total, &available)
	return
}

// GrantCloudWorkerCredits adds idempotent operator-issued one-time credits.
// sourceRef is the stable operation key; repeating the same request does not
// duplicate credits. A nullable expiry is supported for short-lived internal
// test grants as well as explicitly perpetual operational grants.
func (a *Adapter) GrantCloudWorkerCredits(uid int64, count int, sourceRef string, expiresAt *time.Time) (int, error) {
	return a.GrantCloudWorkerProfileCredits(uid, count, sourceRef, expiresAt, types.CloudWorkerPrivateNAT)
}

func (a *Adapter) GrantCloudWorkerProfileCredits(uid int64, count int, sourceRef string, expiresAt *time.Time, profile string) (int, error) {
	return a.GrantCloudWorkerConfiguredCredits(uid, count, sourceRef, expiresAt, profile, types.CloudWorkerMonthly)
}

func (a *Adapter) GrantCloudWorkerConfiguredCredits(uid int64, count int, sourceRef string, expiresAt *time.Time, profile, billing string) (int, error) {
	return a.GrantCloudWorkerRuntimeCredits(uid, count, sourceRef, expiresAt, profile, billing, "")
}

// GrantCloudWorkerRuntimeCredits keeps the granted tier on the credit itself.
// Empty and standard represent the same effective tier for idempotent replays.
func (a *Adapter) GrantCloudWorkerRuntimeCredits(uid int64, count int, sourceRef string, expiresAt *time.Time, profile, billing, runtimePlan string) (int, error) {
	billing, billingValid := types.NormalizeCloudWorkerBilling(billing)
	if !billingValid || (billing == types.CloudWorkerOnDemand && (expiresAt == nil || !expiresAt.After(time.Now()))) {
		return 0, fmt.Errorf("on-demand trial requires a future expiry")
	}
	profile, valid := types.NormalizeCloudWorkerProfile(profile)
	if !valid {
		return 0, fmt.Errorf("invalid cloud worker deployment profile")
	}
	runtimePlan, valid = types.NormalizeCloudWorkerRuntimePlan(runtimePlan)
	if !valid || (runtimePlan != "" && profile != types.CloudWorkerPackedShared) {
		return 0, fmt.Errorf("invalid cloud worker runtime plan for deployment profile")
	}
	sourceRef = strings.TrimSpace(sourceRef)
	if uid <= 0 || count <= 0 || count > 100 || sourceRef == "" || len(sourceRef) > 96 {
		return 0, fmt.Errorf("invalid cloud worker credit grant")
	}
	tx, err := a.db.Begin()
	if err != nil {
		return 0, fmt.Errorf("begin cloud worker credit grant: %w", err)
	}
	defer tx.Rollback()
	granted := 0
	for i := 1; i <= count; i++ {
		ref := fmt.Sprintf("manual:%s:%d", sourceRef, i)
		result, err := tx.Exec(`
			INSERT INTO cloud_worker_credits(uid, source_ref, expires_at, deployment_profile, billing_mode, runtime_plan)
			VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (source_ref) DO NOTHING`, uid, ref, expiresAt, profile, billing, runtimePlan)
		if err != nil {
			return 0, fmt.Errorf("grant cloud worker credit: %w", err)
		}
		if n, _ := result.RowsAffected(); n == 1 {
			granted++
		} else {
			var previousUID int64
			var previousProfile, previousBilling, previousRuntime string
			if err := tx.QueryRow(`SELECT uid, deployment_profile, billing_mode, runtime_plan FROM cloud_worker_credits WHERE source_ref=$1`, ref).Scan(&previousUID, &previousProfile, &previousBilling, &previousRuntime); err != nil {
				return 0, err
			}
			if previousUID != uid || previousProfile != profile || previousBilling != billing || effectiveCloudWorkerRuntimePlan(previousRuntime) != effectiveCloudWorkerRuntimePlan(runtimePlan) {
				return 0, fmt.Errorf("operation already belongs to a different owner, deployment profile, billing mode or runtime plan")
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit cloud worker credit grant: %w", err)
	}
	return granted, nil
}

func effectiveCloudWorkerRuntimePlan(plan string) string {
	if plan == "" {
		return types.CloudWorkerRuntimeStandard
	}
	return plan
}

// ReserveCloudWorkerCredit atomically claims one available paid credit. A
// stale reservation is released so a crashed provision request is retryable.
func (a *Adapter) ReserveCloudWorkerCredit(uid int64, reservation string) (bool, error) {
	reservation = strings.TrimSpace(reservation)
	if uid <= 0 || reservation == "" {
		return false, fmt.Errorf("invalid cloud worker credit reservation")
	}
	tx, err := a.db.Begin()
	if err != nil {
		return false, fmt.Errorf("begin cloud worker credit reservation: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`
		UPDATE cloud_worker_credits c
		SET state = CASE
			WHEN c.entitlement_id IS NOT NULL
			 AND NOT EXISTS (
				SELECT 1
				FROM commercial_entitlements e
				WHERE e.id = c.entitlement_id AND e.uid = c.uid
				  AND e.state = 'active' AND e.starts_at <= CURRENT_TIMESTAMP
				  AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
			 ) THEN 'revoked'
			WHEN c.source_ref LIKE 'order:%'
			 AND NOT EXISTS (
				SELECT 1
				FROM commercial_entitlements e
				WHERE e.uid = c.uid AND e.source = 'order'
				  AND c.source_ref = 'order:' || e.source_ref
				  AND e.state = 'active' AND e.starts_at <= CURRENT_TIMESTAMP
				  AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
			 ) THEN 'revoked'
			ELSE 'available'
		END,
		reservation_ref = '', reserved_at = NULL
		WHERE c.uid = $1 AND c.state = 'reserved' AND c.source_ref NOT LIKE 'ops:%'
		  AND c.reserved_at < CURRENT_TIMESTAMP - INTERVAL '20 minutes'`, uid); err != nil {
		return false, fmt.Errorf("release stale cloud worker credit reservation: %w", err)
	}
	var id int64
	err = tx.QueryRow(`
		SELECT id FROM cloud_worker_credits
		WHERE uid = $1 AND state = 'available' AND source_ref NOT LIKE 'ops:%'
		  AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
		ORDER BY created_at, id
		FOR UPDATE SKIP LOCKED LIMIT 1`, uid).Scan(&id)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("select cloud worker credit: %w", err)
	}
	if _, err := tx.Exec(`
		UPDATE cloud_worker_credits
		SET state = 'reserved', reservation_ref = $2, reserved_at = CURRENT_TIMESTAMP
		WHERE id = $1`, id, reservation); err != nil {
		return false, fmt.Errorf("mark cloud worker credit reserved: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("commit cloud worker credit reservation: %w", err)
	}
	return true, nil
}

// ReserveCloudWorkerProfileCredit is the legacy string-only wrapper around the
// configured reservation. It cannot surface the reserved credit's paid window;
// the create path uses ReserveCloudWorkerConfiguredCredit when it needs the
// expiry to size the provider purchase.
func (a *Adapter) ReserveCloudWorkerProfileCredit(uid int64, reservation, profile string) (string, bool, error) {
	selection, reserved, err := a.ReserveCloudWorkerConfiguredCredit(uid, reservation, profile, types.CloudWorkerMonthly)
	return selection.Profile, reserved, err
}

func (a *Adapter) ReserveCloudWorkerConfiguredCredit(uid int64, reservation, profile, billing string) (selection types.CloudWorkerCreditSelection, reserved bool, err error) {
	return a.ReserveCloudWorkerRuntimeCredit(uid, reservation, profile, billing, "")
}

// ReserveCloudWorkerRuntimeCredit filters only when a runtime was requested;
// legacy callers still use the existing ordering across all runtime tiers.
func (a *Adapter) ReserveCloudWorkerRuntimeCredit(uid int64, reservation, profile, billing, runtimePlan string) (selection types.CloudWorkerCreditSelection, reserved bool, err error) {
	runtimePlan, validRuntime := types.NormalizeCloudWorkerRuntimePlan(runtimePlan)
	if !validRuntime || (runtimePlan != "" && profile != types.CloudWorkerPackedShared) {
		return selection, false, fmt.Errorf("invalid cloud worker runtime plan for deployment profile")
	}
	if billing != "" {
		if _, ok := types.NormalizeCloudWorkerBilling(billing); !ok {
			return selection, false, fmt.Errorf("invalid billing mode")
		}
	}
	if profile != "" {
		if _, ok := types.NormalizeCloudWorkerProfile(profile); !ok {
			return selection, false, fmt.Errorf("invalid deployment profile")
		}
	}
	reservation = strings.TrimSpace(reservation)
	if uid <= 0 || reservation == "" {
		return selection, false, fmt.Errorf("invalid cloud worker credit reservation")
	}
	tx, err := a.db.Begin()
	if err != nil {
		return selection, false, fmt.Errorf("begin cloud worker credit reservation: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`
		UPDATE cloud_worker_credits c
		SET state = CASE
			WHEN c.entitlement_id IS NOT NULL
			 AND NOT EXISTS (
				SELECT 1
				FROM commercial_entitlements e
				WHERE e.id = c.entitlement_id AND e.uid = c.uid
				  AND e.state = 'active' AND e.starts_at <= CURRENT_TIMESTAMP
				  AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
			 ) THEN 'revoked'
			WHEN c.source_ref LIKE 'order:%'
			 AND NOT EXISTS (
				SELECT 1
				FROM commercial_entitlements e
				WHERE e.uid = c.uid AND e.source = 'order'
				  AND c.source_ref = 'order:' || e.source_ref
				  AND e.state = 'active' AND e.starts_at <= CURRENT_TIMESTAMP
				  AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
			 ) THEN 'revoked'
			ELSE 'available'
		END,
		reservation_ref = '', reserved_at = NULL
		WHERE c.uid = $1 AND c.state = 'reserved' AND c.source_ref NOT LIKE 'ops:%'
		  AND c.reserved_at < CURRENT_TIMESTAMP - INTERVAL '20 minutes'`, uid); err != nil {
		return selection, false, fmt.Errorf("release stale cloud worker credit reservation: %w", err)
	}
	var id int64
	var selectedProfile, selectedBilling, selectedRuntimePlan, selectedExpiryMode string
	var selectedRetention sql.NullInt64
	var selectedRetainData bool
	var selectedExpiresAt sql.NullTime
	// Which credit to spend is a real money decision, so the order is explicit:
	//
	//  1. The credit whose fleet matches the owner's *currently active* plan.
	//     A credit is a purchased entitlement and a buyer can hold two (a legacy
	//     dedicated-ECS package plus a new shared-fleet one). Spending the one
	//     that matches what they are on delivers what they bought now and leaves
	//     the other intact, instead of quietly opening a dedicated ECS for
	//     somebody who just paid ¥99.
	//  2. The shared container fleet next: its capacity is already paid for, so
	//     it is the cheapest way to satisfy an unspecified request. The previous
	//     order put public_ip first, which was right when the only alternative
	//     was a dedicated private_nat instance — but packed_shared is a separate
	//     product line, not a downgrade of public_ip, and ranking them together
	//     meant an old public_ip credit could pre-empt a new shared one and buy
	//     an ECS at roughly six times the cost.
	//  3. public_ip before private_nat: unchanged from the original intent, so an
	//     account holding both dedicated credits still gets the one it paid the
	//     premium for.
	//  4. Monthly before on-demand: on-demand is a temporary rate, and leaving a
	//     monthly credit to expire later only wastes money.
	//  5. Oldest first, so credits do not rot.
	runtimeFilter := ""
	args := []interface{}{uid, profile, billing}
	if runtimePlan != "" {
		runtimeFilter = " AND COALESCE(NULLIF(c.runtime_plan, ''), 'standard') = $4"
		args = append(args, runtimePlan)
	}
	err = tx.QueryRow(`
		SELECT c.id, c.deployment_profile, c.billing_mode, c.expires_at, c.retention_days, c.runtime_plan, COALESCE(NULLIF(c.expiry_mode, ''), 'legacy'), c.retain_data
		FROM cloud_worker_credits c
		WHERE c.uid = $1 AND c.state = 'available' AND c.source_ref NOT LIKE 'ops:%' AND ($2 = '' OR c.deployment_profile = $2) AND ($3 = '' OR c.billing_mode = $3)
		  AND (c.expires_at IS NULL OR c.expires_at > CURRENT_TIMESTAMP)`+runtimeFilter+`
		ORDER BY
		  CASE WHEN EXISTS (
		      SELECT 1
		      FROM commercial_entitlements e
		      JOIN commercial_plans p ON p.id = e.plan_id
		      WHERE e.uid = c.uid AND e.state = 'active'
		        AND e.starts_at <= CURRENT_TIMESTAMP
		        AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
		        AND p.cloud_worker_deployment_profile = c.deployment_profile
		  ) THEN 0 ELSE 1 END,
		  CASE WHEN c.deployment_profile = 'packed_shared' THEN 0 ELSE 1 END,
		  CASE WHEN c.deployment_profile = 'public_ip' THEN 0 ELSE 1 END,
		  CASE WHEN c.billing_mode = 'month' THEN 0 ELSE 1 END,
		  c.created_at, c.id
		FOR UPDATE SKIP LOCKED LIMIT 1`, args...).Scan(&id, &selectedProfile, &selectedBilling, &selectedExpiresAt, &selectedRetention, &selectedRuntimePlan, &selectedExpiryMode, &selectedRetainData)
	if err == sql.ErrNoRows {
		return selection, false, nil
	}
	if err != nil {
		return selection, false, fmt.Errorf("select cloud worker credit: %w", err)
	}
	if _, err := tx.Exec(`
		UPDATE cloud_worker_credits
		SET state = 'reserved', reservation_ref = $2, reserved_at = CURRENT_TIMESTAMP
		WHERE id = $1`, id, reservation); err != nil {
		return selection, false, fmt.Errorf("mark cloud worker credit reserved: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return selection, false, fmt.Errorf("commit cloud worker credit reservation: %w", err)
	}
	selection = types.CloudWorkerCreditSelection{Profile: selectedProfile, BillingMode: selectedBilling, RetentionDays: int(selectedRetention.Int64), RuntimePlan: selectedRuntimePlan, ExpiryMode: types.CloudWorkerExpiryModeOrDefault(selectedExpiryMode), RetainData: selectedRetainData}
	if selectedExpiresAt.Valid {
		value := selectedExpiresAt.Time.UTC()
		selection.ExpiresAt = &value
	}
	return selection, true, nil
}

func (a *Adapter) CommitCloudWorkerCredit(uid int64, reservation string, workerUID int64, tenantName string, graceDays int) error {
	if uid <= 0 || strings.TrimSpace(reservation) == "" || workerUID <= 0 {
		return fmt.Errorf("invalid cloud worker credit commit")
	}
	if strings.TrimSpace(tenantName) == "" || graceDays < 0 || graceDays > 90 {
		return fmt.Errorf("invalid cloud worker lifecycle metadata")
	}
	tx, err := a.db.Begin()
	if err != nil {
		return fmt.Errorf("begin cloud worker credit commit: %w", err)
	}
	defer tx.Rollback()
	// Payment and refund take this lock before their writes to credits and
	// lifecycles. Acquire it first so settlement sees a complete package change.
	if err := lockCommercialOfficialPlanTier(tx, uid); err != nil {
		return err
	}
	var expiresAt sql.NullTime
	var billing, expiryMode, profile, sourceRef string
	var retainData bool
	var entitlementID, creditRetention sql.NullInt64
	if err := tx.QueryRow(`
		UPDATE cloud_worker_credits
		SET state = 'consumed', worker_uid = $3, consumed_at = CURRENT_TIMESTAMP
		WHERE uid = $1 AND reservation_ref = $2 AND state = 'reserved'
		RETURNING expires_at, billing_mode, expiry_mode, deployment_profile, retain_data, source_ref, entitlement_id, retention_days`,
		uid, strings.TrimSpace(reservation), workerUID).Scan(&expiresAt, &billing, &expiryMode, &profile, &retainData, &sourceRef, &entitlementID, &creditRetention); err != nil {
		if err == sql.ErrNoRows {
			return fmt.Errorf("cloud worker credit reservation not found")
		}
		return fmt.Errorf("commit cloud worker credit: %w", err)
	}
	if creditRetention.Int64 > 0 {
		graceDays = int(creditRetention.Int64)
	}
	syncPending := false
	orderCredit := strings.HasPrefix(sourceRef, "order:")
	if profile == types.CloudWorkerPackedShared && expiryMode == types.CloudWorkerExpiryFollowPlan &&
		(entitlementID.Valid || orderCredit || strings.HasPrefix(sourceRef, "user-referral:")) {
		// An order-linked credit was promoted in place from V0. Its reservation
		// may have already sent the old expiry and retention to the provider.
		syncPending = orderCredit && entitlementID.Valid
		term, err := queryCloudWorkerMachineTerm(tx, uid, time.Now().UTC())
		if err != nil {
			return err
		}
		if term != nil {
			syncPending = syncPending || expiresAt.Valid != term.ExpiresAt.Valid ||
				(expiresAt.Valid && !expiresAt.Time.Equal(term.ExpiresAt.Time))
			expiresAt = term.ExpiresAt
			if billing == types.CloudWorkerMonthly && term.RetentionDays > 0 && term.RetentionDays != graceDays {
				graceDays = term.RetentionDays
				syncPending = true
			}
		}
	}
	// Operator-issued credits may intentionally have no expiry (perpetual
	// internal grants). They still become consumed, but must not create a
	// notional immediately-due lifecycle row; package-backed credits always
	// carry an expiry.
	//
	// A shared credit buys compute time, not a deletion deadline.
	retainData = retainData || profile == types.CloudWorkerPackedShared
	if expiresAt.Valid {
		if billing == types.CloudWorkerOnDemand {
			graceDays = 3
		}
		if graceDays <= 0 {
			graceDays = types.CloudWorkerRetentionDays(0, 0)
		}
		var deleteAfter interface{}
		if !retainData {
			deleteAfter = expiresAt.Time.AddDate(0, 0, graceDays)
		}
		if _, err := tx.Exec(`
			INSERT INTO cloud_worker_lifecycles(worker_uid, owner_uid, tenant_name, package_expires_at, delete_after, state, billing_mode, retention_days, expiry_mode, sync_pending, retain_data)
			VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $8, $10, $9)
			ON CONFLICT (worker_uid) DO UPDATE SET owner_uid = EXCLUDED.owner_uid,
			  tenant_name = EXCLUDED.tenant_name, package_expires_at = EXCLUDED.package_expires_at,
			  -- retain_data is a promise that was already made on this machine. A
			  -- later legacy (or operator-issued) credit must not withdraw it, and
			  -- must not schedule the deletion it forbids: the marker is sticky and,
			  -- while it is set, delete_after stays NULL however the window moves.
			  -- A brand-new machine has no row yet, so it simply takes the credit's
			  -- own answer above.
			  retain_data = cloud_worker_lifecycles.retain_data OR EXCLUDED.retain_data,
			  delete_after = CASE WHEN cloud_worker_lifecycles.retain_data OR EXCLUDED.retain_data
			    THEN NULL ELSE EXCLUDED.delete_after END,
			  billing_mode = EXCLUDED.billing_mode,
			  retention_days = EXCLUDED.retention_days, expiry_mode = EXCLUDED.expiry_mode,
			  sync_pending = cloud_worker_lifecycles.sync_pending OR EXCLUDED.sync_pending, state = 'active', archived_at = NULL,
			  delete_started_at = NULL, last_error = '', updated_at = CURRENT_TIMESTAMP`,
			workerUID, uid, strings.TrimSpace(tenantName), expiresAt.Time, deleteAfter, billing, graceDays, types.CloudWorkerExpiryModeOrDefault(expiryMode), retainData, syncPending); err != nil {
			return fmt.Errorf("register cloud worker lifecycle: %w", err)
		}
	} else if profile == types.CloudWorkerPackedShared && types.CloudWorkerExpiryModeOrDefault(expiryMode) != types.CloudWorkerExpiryLegacy {
		// An explicitly open-ended shared term (a permanent grant, or a worker
		// following a perpetual package) is a real lifecycle row with no dates:
		// without it the sweeper cannot tell the worker is platform-managed, and
		// a later re-term or expiry claim would find nothing to act on. Legacy
		// credits without an expiry keep the historical "no lifecycle" behaviour.
		if _, err := tx.Exec(`
			INSERT INTO cloud_worker_lifecycles(worker_uid, owner_uid, tenant_name, package_expires_at, delete_after, state, billing_mode, retention_days, expiry_mode, sync_pending, retain_data)
			VALUES ($1, $2, $3, NULL, NULL, 'active', $4, $5, $6, $8, $7)
			ON CONFLICT (worker_uid) DO UPDATE SET owner_uid = EXCLUDED.owner_uid,
			  tenant_name = EXCLUDED.tenant_name, package_expires_at = NULL, delete_after = NULL,
			  billing_mode = EXCLUDED.billing_mode, retention_days = EXCLUDED.retention_days,
			  expiry_mode = EXCLUDED.expiry_mode,
			  -- Same promise as the bounded branch: once this machine is retained, no
			  -- later credit can withdraw it (the row keeps NULL dates either way, so
			  -- only the marker itself needs the OR).
			  retain_data = cloud_worker_lifecycles.retain_data OR EXCLUDED.retain_data,
			  sync_pending = cloud_worker_lifecycles.sync_pending OR EXCLUDED.sync_pending, state = 'active',
			  archived_at = NULL, delete_started_at = NULL, last_error = '', updated_at = CURRENT_TIMESTAMP`,
			workerUID, uid, strings.TrimSpace(tenantName), billing, graceDays, types.CloudWorkerExpiryModeOrDefault(expiryMode), retainData, syncPending); err != nil {
			return fmt.Errorf("register perpetual cloud worker lifecycle: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit cloud worker lifecycle: %w", err)
	}
	return nil
}

// RegisterCloudWorkerLifecycle persists a cleanup handle independently of a
// paid credit. It is used when a provider instance was created outside the
// bounded-credit flow: a reservation that disappeared concurrently (for
// example after a refund), legacy static-quota creations, or perpetual manual
// grants. The explicit billing mode keeps trial (ondemand) rows out of the
// monthly archive schedule.
func (a *Adapter) RegisterCloudWorkerLifecycle(workerUID, ownerUID int64, tenantName string, packageExpiresAt time.Time, billingMode string, graceDays int) error {
	normalizedBilling, validBilling := types.NormalizeCloudWorkerBilling(billingMode)
	if workerUID <= 0 || ownerUID <= 0 || strings.TrimSpace(tenantName) == "" || packageExpiresAt.IsZero() || !validBilling || graceDays < 0 || graceDays > 90 {
		return fmt.Errorf("invalid cloud worker lifecycle registration")
	}
	deleteAfter := packageExpiresAt.AddDate(0, 0, graceDays)
	_, err := a.db.Exec(`
		INSERT INTO cloud_worker_lifecycles(worker_uid, owner_uid, tenant_name, package_expires_at, delete_after, state, billing_mode, retention_days,retain_data)
        SELECT $1,$2,$3,$4,CASE WHEN packed THEN NULL ELSE $5::timestamptz END,'active',$6,$7,packed
        FROM (SELECT EXISTS(SELECT FROM bot_config WHERE user_id=$1 AND cloud_deployment->>'profile'='packed_shared') AS packed) deployment
		ON CONFLICT (worker_uid) DO NOTHING`,
		workerUID, ownerUID, strings.TrimSpace(tenantName), packageExpiresAt, deleteAfter, normalizedBilling, graceDays)
	if err != nil {
		return fmt.Errorf("register cloud worker lifecycle: %w", err)
	}
	return nil
}

func (a *Adapter) ReleaseCloudWorkerCredit(uid int64, reservation string) error {
	if uid <= 0 || strings.TrimSpace(reservation) == "" {
		return fmt.Errorf("invalid cloud worker credit release")
	}
	_, err := a.db.Exec(`
		UPDATE cloud_worker_credits c
		SET state = CASE
			WHEN c.source_ref LIKE 'order:%'
			 AND NOT EXISTS (
				SELECT 1
				FROM commercial_entitlements e
				WHERE e.uid = c.uid AND e.source = 'order'
				  AND c.source_ref = 'order:' || e.source_ref
				  AND e.state = 'active' AND e.starts_at <= CURRENT_TIMESTAMP
				  AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
			 ) THEN 'revoked'
			ELSE 'available'
		END,
		reservation_ref = '', reserved_at = NULL
		WHERE c.uid = $1 AND c.reservation_ref = $2 AND c.state = 'reserved'`, uid, strings.TrimSpace(reservation))
	if err != nil {
		return fmt.Errorf("release cloud worker credit: %w", err)
	}
	return nil
}

// extendCloudWorkerLifecyclesWithPaidPeriod applies one committed paid period
// (or a perpetual one) to every cloud-worker lifecycle the owner can still
// recover. Payment fulfillment, operator grants and renewal extensions share
// this update so all of them keep the same recovery window (expiry plus the
// row's own retention).
//
// Three term modes decided what this update may touch:
//
//   - Shared workers on a fixed term, or a permanent grant, are excluded. They
//     were sold their own window (or no window at all), so a package that does
//     not buy them must not move it.
//   - Shared legacy/follow_plan rows do move with the package, but they are
//     marked sync_pending: the database now holds a newer term than the
//     provider does, and reporting the worker as already running on the new
//     window would hide that the container still has to be reconciled.
//   - A perpetual package (expiresAt nil) opens follow_plan rows instead of
//     pinning them to the old package's date. Legacy rows are deliberately left
//     alone in that case, which is what they always did: no package date, no
//     update.
//
// A deletion already claimed by the sweeper is an external operation in
// flight. Do not resurrect its row in the database while the cloud destroy
// script is running; a delete_failed row has no active provider operation and
// is safe to restore after a successful renewal.
func extendCloudWorkerLifecyclesWithPaidPeriod(tx *sql.Tx, ownerUID int64, expiresAt *time.Time, retentionDays int, deploymentProfiles ...string) error {
	if tx == nil || ownerUID <= 0 {
		return fmt.Errorf("invalid cloud worker lifecycle extension")
	}
	if retentionDays < 0 || retentionDays > 90 {
		return fmt.Errorf("invalid cloud worker retention window")
	}
	profile := ""
	if len(deploymentProfiles) > 0 {
		var valid bool
		profile, valid = types.NormalizeCloudWorkerProfile(deploymentProfiles[0])
		if !valid {
			return fmt.Errorf("invalid cloud worker deployment profile %q", deploymentProfiles[0])
		}
	}
	if expiresAt == nil {
		// Perpetual package: only the rows that follow the package change, and
		// they become open-ended instead of keeping a date the package no longer
		// has. A NULL deadline is the honest representation; there is no far
		// future placeholder to special-case later.
		if _, err := tx.Exec(`
			UPDATE cloud_worker_lifecycles l
			SET package_expires_at = NULL, delete_after = NULL, sync_pending = TRUE,
			    retention_days = CASE WHEN $2::int > 0 THEN $2::int ELSE l.retention_days END,
			    -- A worker that was already queued for deletion follows the new
			    -- perpetual package instead: keeping it pending or archived would
			    -- show a paid-for machine as scheduled for destruction. The sync
			    -- flag still holds the sweeper off until the provider agrees.
			    state = 'active', archived_at = NULL, delete_started_at = NULL,
			    conversion_pending = FALSE,
			    updated_at = CURRENT_TIMESTAMP
			WHERE l.owner_uid = $1 AND l.expiry_mode = 'follow_plan' AND `+cloudWorkerSharedProfileFilter+` AND NOT l.forced_cleanup
			  AND l.state IN ('active','delete_pending','delete_failed')
			  AND ($3 = '' OR (($3 = 'packed_shared' AND `+cloudWorkerSharedProfileFilter+`) OR ($3 <> 'packed_shared' AND NOT (`+cloudWorkerSharedProfileFilter+`))) )`, ownerUID, retentionDays, profile); err != nil {
			return fmt.Errorf("open cloud worker lifecycles for a perpetual package: %w", err)
		}
		return nil
	}
	// Store a demand, not a fictitious provider expiry. A dedicated worker
	// is extended only after the provider confirms the new paid window.
	if profile != types.CloudWorkerPackedShared {
		if _, err := tx.Exec(`UPDATE cloud_worker_lifecycles l SET ecs_target=GREATEST(ecs_target,$2::timestamptz),updated_at=now()
        WHERE l.owner_uid=$1 AND l.billing_mode='month' AND l.ecs_policy='package' AND NOT l.forced_cleanup
        AND l.state IN ('active','delete_pending','delete_failed') AND l.package_expires_at<$2 AND NOT (`+cloudWorkerSharedProfileFilter+`)`, ownerUID, expiresAt.UTC()); err != nil {
			return fmt.Errorf("record ECS renewal target: %w", err)
		}
	}
	if _, err := tx.Exec(`
		UPDATE cloud_worker_lifecycles l
		SET package_expires_at = GREATEST(l.package_expires_at, $2::timestamptz),
		    conversion_pending = CASE WHEN l.billing_mode='ondemand' THEN true ELSE l.conversion_pending END,
		    retention_days = CASE WHEN $3::int > 0 THEN $3::int ELSE l.retention_days END,
		    -- Renewal keeps the window this row was created with; only rows that
		    -- predate the column fall back to the legacy 15 days. A retained
		    -- credit environment never acquires a cleanup deadline (approved
		    -- credit rules P1-2): delete_after is what the sweeper reads as
		    -- permission to purge its volume, state directory and backups. A
		    -- legacy shared row keeps the schedule it was sold with.
		    delete_after = CASE WHEN l.retain_data THEN NULL
		      ELSE GREATEST(l.package_expires_at, $2::timestamptz)
		        + (CASE WHEN $3::int > 0 THEN $3::int WHEN l.retention_days > 0 THEN l.retention_days ELSE 15 END * INTERVAL '1 day') END,
		    state = 'active', archived_at = NULL, delete_started_at = NULL,
		    last_error = '',
		    sync_pending = CASE WHEN l.expiry_mode IN ('legacy','follow_plan') AND `+cloudWorkerSharedProfileFilter+` THEN TRUE ELSE l.sync_pending END,
		    updated_at = CURRENT_TIMESTAMP
		-- Paid periods only ever extend a worker's window: a refund or a plan
		-- swap must not shorten time that is still paid for. A shared worker on
		-- its own fixed term, or a permanent grant, is not extended at all.
		WHERE l.owner_uid = $1 AND l.state IN ('active','delete_pending','delete_failed')
		  AND NOT l.forced_cleanup AND (l.billing_mode='ondemand' OR `+cloudWorkerSharedProfileFilter+`)
          AND ($4 = '' OR (($4 = 'packed_shared' AND `+cloudWorkerSharedProfileFilter+`) OR ($4 <> 'packed_shared' AND NOT (`+cloudWorkerSharedProfileFilter+`))) )
		  AND NOT (`+cloudWorkerSharedProfileFilter+` AND l.expiry_mode IN ('fixed','permanent'))`, ownerUID, expiresAt.UTC(), retentionDays, profile); err != nil {
		return fmt.Errorf("extend cloud worker lifecycles: %w", err)
	}
	return nil
}

func (a *Adapter) ExtendCloudWorkerLifecycles(uid int64, expiresAt time.Time, graceDays int) error {
	if uid <= 0 || expiresAt.IsZero() || graceDays < 0 || graceDays > 90 {
		return fmt.Errorf("invalid cloud worker lifecycle extension")
	}
	_, err := a.db.Exec(`
		UPDATE cloud_worker_lifecycles
		SET package_expires_at = GREATEST(package_expires_at, $2::timestamptz),
		    retention_days = CASE WHEN $3::int > 0 THEN $3::int ELSE retention_days END,
		    -- A retained credit environment follows the paid window but never
		    -- acquires a cleanup deadline; see CommitCloudWorkerCredit.
		    delete_after = CASE WHEN retain_data THEN NULL
		      ELSE GREATEST(package_expires_at, $2::timestamptz)
		        + (CASE WHEN $3::int > 0 THEN $3::int WHEN retention_days > 0 THEN retention_days ELSE 15 END * INTERVAL '1 day') END,
		    state = 'active', archived_at = NULL, delete_started_at = NULL,
		    last_error = '', updated_at = CURRENT_TIMESTAMP
		-- Never move a deletion already claimed by the sweeper back to active:
		-- the provider-side destroy is running outside this transaction. A
		-- delete_failed row has no active provider operation and is recoverable
		-- after a successful renewal or upgrade.
		WHERE owner_uid = $1 AND state IN ('active','delete_pending','delete_failed')`, uid, expiresAt, graceDays)
	if err != nil {
		return fmt.Errorf("extend cloud worker lifecycles: %w", err)
	}
	return nil
}

// ExtendCloudWorkerLifecycle updates one provider instance after a renewal.
// Per-instance updates keep owners with workers created on different dates
// from accidentally inheriting another worker's provider expiry.
func (a *Adapter) ExtendCloudWorkerLifecycle(id int64, expiresAt time.Time, graceDays int) error {
	if id <= 0 || expiresAt.IsZero() || graceDays < 0 || graceDays > 90 {
		return fmt.Errorf("invalid cloud worker lifecycle extension")
	}
	_, err := a.db.Exec(`
		UPDATE cloud_worker_lifecycles
		SET package_expires_at = GREATEST(package_expires_at, $2::timestamptz),
		    retention_days = CASE WHEN $3::int > 0 THEN $3::int ELSE retention_days END,
		    -- A retained credit environment follows the paid window but is
		    -- never given a cleanup deadline; see CommitCloudWorkerCredit.
		    delete_after = CASE WHEN retain_data THEN NULL
		      ELSE GREATEST(package_expires_at, $2::timestamptz)
		        + (CASE WHEN $3::int > 0 THEN $3::int WHEN retention_days > 0 THEN retention_days ELSE 15 END * INTERVAL '1 day') END,
		    state = 'active', archived_at = NULL, delete_started_at = NULL,
		    last_error = '', updated_at = CURRENT_TIMESTAMP
		-- A per-worker provider sync must never roll a paid window backwards;
		-- callers that cannot confirm the new provider date keep the old row.
		WHERE id = $1 AND state IN ('active','delete_pending','delete_failed')`, id, expiresAt, graceDays)
	if err != nil {
		return fmt.Errorf("extend cloud worker lifecycle: %w", err)
	}
	return nil
}

// ForceCloudWorkerLifecyclePending marks a lifecycle due for cleanup
// immediately, overriding a future paid expiry. The create path uses it when a
// provider instance may exist without a confirmed destroy: the normal pending
// transition refuses rows whose paid window has not elapsed, which would
// otherwise delay cleanup of a failed provision until the credit expires.
func (a *Adapter) ForceCloudWorkerLifecyclePending(id int64, deleteAfter time.Time) error {
	if id <= 0 || deleteAfter.IsZero() {
		return fmt.Errorf("invalid cloud worker lifecycle force-pending")
	}
	_, err := a.db.Exec(`
		UPDATE cloud_worker_lifecycles
		SET state = 'delete_pending', archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP),
		    forced_cleanup=true, delete_after = $2, updated_at = CURRENT_TIMESTAMP
		WHERE id = $1 AND state IN ('active','delete_pending')`, id, deleteAfter)
	if err != nil {
		return fmt.Errorf("force cloud worker lifecycle pending: %w", err)
	}
	return nil
}

func (a *Adapter) ListCloudWorkerLifecycles(uid int64) ([]types.CloudWorkerLifecycle, error) {
	rows, err := a.db.Query(`
		SELECT `+cloudWorkerLifecycleColumns+`
		FROM cloud_worker_lifecycles WHERE owner_uid = $1 AND state <> 'deleted'
		ORDER BY created_at, id`, uid)
	if err != nil {
		return nil, fmt.Errorf("list cloud worker lifecycles: %w", err)
	}
	defer rows.Close()
	var records []types.CloudWorkerLifecycle
	for rows.Next() {
		item, err := scanCloudWorkerLifecycle(rows)
		if err != nil {
			return nil, fmt.Errorf("scan cloud worker lifecycle: %w", err)
		}
		records = append(records, *item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read cloud worker lifecycles: %w", err)
	}
	return records, nil
}

func (a *Adapter) ListCloudWorkerLifecycleDue(now time.Time, limit int) ([]types.CloudWorkerLifecycle, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := a.db.Query(`
		SELECT `+cloudWorkerLifecycleColumns+`
		FROM cloud_worker_lifecycles
		WHERE (state IN ('active','delete_pending','delete_failed') AND conversion_pending AND updated_at <= $1::timestamptz - INTERVAL '1 minute')
		   -- A permanent worker has no expiry at all: NULL never compares as due,
		   -- and the explicit guard documents that this is intended rather than an
		   -- accident of three-valued logic. A worker that still has to be synced
		   -- with the provider is not due either.
		   OR (state = 'active' AND package_expires_at IS NOT NULL AND package_expires_at <= $1 AND NOT sync_pending)
		   OR (state IN ('delete_pending','delete_failed') AND delete_after IS NOT NULL AND delete_after <= $1)
		   OR (state = 'delete_running' AND delete_started_at <= $1::timestamptz - INTERVAL '30 minutes')
		ORDER BY delete_after, id LIMIT $2`, now, limit)
	if err != nil {
		return nil, fmt.Errorf("list due cloud worker lifecycles: %w", err)
	}
	defer rows.Close()
	var records []types.CloudWorkerLifecycle
	for rows.Next() {
		item, err := scanCloudWorkerLifecycle(rows)
		if err != nil {
			return nil, fmt.Errorf("scan due cloud worker lifecycle: %w", err)
		}
		records = append(records, *item)
	}
	return records, rows.Err()
}

// MarkCloudWorkerLifecyclePending archives an expired lifecycle. A zero
// deleteAfter means "this row has no cleanup deadline on purpose": the credit
// environment rule keeps the machine's data until an explicit deletion, so the
// row is archived with delete_after left NULL. ClaimCloudWorkerLifecycleDeletion
// only ever claims a row whose delete_after has passed, so NULL is a durable
// "never schedule this" instead of a notional date the next sweep would act on.
func (a *Adapter) MarkCloudWorkerLifecyclePending(id int64, deleteAfter time.Time) error {
	var deadline interface{}
	if !deleteAfter.IsZero() {
		deadline = deleteAfter.UTC()
	}
	_, err := a.db.Exec(`
		UPDATE cloud_worker_lifecycles
		SET state = 'delete_pending', archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP),
		    delete_after = $2::timestamptz, updated_at = CURRENT_TIMESTAMP
		-- The due list is a snapshot. A payment can renew the package between
		-- ListCloudWorkerLifecycleDue and this update. Re-check the expiry under
		-- the same row update so that stale sweeper work cannot overwrite the
		-- renewed active state and schedule an already-paid worker for deletion.
		WHERE id = $1 AND state = 'active' AND package_expires_at <= CURRENT_TIMESTAMP AND ecs_policy<>'monthly' AND ecs_pending IS NULL AND ecs_target IS NULL AND delete_after IS NOT DISTINCT FROM $2::timestamptz`, id, deadline)
	return err
}

func (a *Adapter) ClaimCloudWorkerLifecycleDeletion(id int64) (bool, error) {
	result, err := a.db.Exec(`
		UPDATE cloud_worker_lifecycles
		SET state = 'delete_running', delete_started_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
		WHERE id = $1 AND NOT conversion_pending AND billing_action=''
		   -- A worker whose database term is newer than the provider's must be
		   -- synced first: destroying it would act on a stale decision.
		   AND NOT sync_pending
		   -- delete_after is the only clock that decides when a worker may be
		   -- destroyed. Also requiring package_expires_at<=now() deadlocked every
		   -- explicit deletion: an ops/admin delete schedules delete_after=now()
		   -- while the paid package still runs to a later date, so the row sat in
		   -- delete_pending (and paged cloud_worker_cleanup_stuck) until the package
		   -- itself expired. The expiry-driven path cannot regress from dropping the
		   -- guard: MarkCloudWorkerLifecyclePending only fires when the package has
		   -- already expired, and a renewal resets the row to 'active'.
		   AND delete_after<=CURRENT_TIMESTAMP
		   AND (state IN ('delete_pending','delete_failed')
		   OR (state = 'delete_running' AND delete_started_at <= CURRENT_TIMESTAMP - INTERVAL '30 minutes'))`, id)
	if err != nil {
		return false, err
	}
	n, _ := result.RowsAffected()
	return n == 1, nil
}

func (a *Adapter) MarkCloudWorkerLifecycleDeleted(id int64, errText string) error {
	state := "deleted"
	if strings.TrimSpace(errText) != "" {
		state = "delete_failed"
	}
	_, err := a.db.Exec(`
		UPDATE cloud_worker_lifecycles
		SET state = $2::text, deleted_at = CASE WHEN $2::text = 'deleted' THEN CURRENT_TIMESTAMP ELSE deleted_at END,
		    last_error = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $1`, id, state, strings.TrimSpace(errText))
	return err
}

// MarkCloudWorkerLifecycleAwaitingRecycle returns a claimed destroy to the
// retryable pending state when the provider itself must finish the job (an
// expired instance past the self-service unsubscribe window: Tianyi recycles
// retained instances automatically). delete_after is pushed to the next sweep
// so the row is not flagged as overdue while waiting, and nothing is deleted
// locally so a late renewal can still rescue the worker.
func (a *Adapter) MarkCloudWorkerLifecycleAwaitingRecycle(id int64, note string) error {
	_, err := a.db.Exec(`
		UPDATE cloud_worker_lifecycles
		SET state = 'delete_pending',
		    delete_after = CURRENT_TIMESTAMP + INTERVAL '1 hour',
		    last_error = $2, updated_at = CURRENT_TIMESTAMP
		WHERE id = $1 AND state = 'delete_running'`, id, strings.TrimSpace(note))
	return err
}

// grantCloudWorkerCredit is called inside the payment fulfillment transaction.
// profile is the fleet the purchased plan targets; it travels with the credit so
// the later provisioning call places the worker on the right backend.
//
// expiryMode travels with the credit for the same reason the slot size does: a
// credit can outlive the plan row it came from, and the create path must know
// whether the machine follows the package, keeps its own window, or has no
// deadline at all. A dedicated-ECS credit can only be fixed or legacy, which is
// enforced here rather than trusted from the caller.
//
// retainData is the other half of that snapshot: it says the buyer paid with
// model credit, so the environment this credit provisions keeps its files and
// history after the paid window ends (approved credit rules 2026-11-09, P1-2).
// The caller resolves it from the order/entitlement/plan snapshot it already
// holds; it is deliberately not derived from expiryMode, because a legacy
// shared package also follows its package and must keep its retention window.
func grantCloudWorkerCredit(tx *sql.Tx, uid int64, sourceRef string, expiresAt time.Time, profile string, retentionDays int, runtimePlan, expiryMode string, retainData bool) error {
	if uid <= 0 || strings.TrimSpace(sourceRef) == "" {
		return fmt.Errorf("invalid cloud worker credit grant")
	}
	profile, valid := types.NormalizeCloudWorkerProfile(profile)
	if !valid {
		return fmt.Errorf("invalid cloud worker deployment profile")
	}
	if retentionDays < 0 || retentionDays > 90 {
		return fmt.Errorf("invalid cloud worker retention window")
	}
	runtimePlan, validPlan := types.NormalizeCloudWorkerRuntimePlan(runtimePlan)
	if !validPlan {
		return fmt.Errorf("invalid cloud worker runtime plan")
	}
	expiryMode, validMode := types.NormalizeCloudWorkerExpiryMode(expiryMode)
	if !validMode || (types.CloudWorkerExpiryModeRequiresShared(expiryMode) && profile != types.CloudWorkerPackedShared) {
		return fmt.Errorf("invalid cloud worker expiry mode for deployment profile")
	}
	_, err := tx.Exec(`
		INSERT INTO cloud_worker_credits(uid, source_ref, expires_at, deployment_profile, retention_days, runtime_plan, expiry_mode, retain_data)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		ON CONFLICT (source_ref) DO NOTHING`, uid, strings.TrimSpace(sourceRef), expiresAt, profile, retentionDays, runtimePlan, types.CloudWorkerExpiryModeOrDefault(expiryMode), retainData)
	if err != nil {
		return fmt.Errorf("grant cloud worker credit: %w", err)
	}
	return nil
}

// hasLegacyUserReferralCloudWorkerCredit reports whether uid still owns the
// retired V0 referral credit that needs to be promoted into a paid order. A V1
// starter reward is already a normal package term, so a paid renewal stacks
// after it and leaves the referral credit in place.
func hasLegacyUserReferralCloudWorkerCredit(tx *sql.Tx, uid int64) (bool, error) {
	ref := fmt.Sprintf("user-referral:%d", uid)
	var legacy bool
	err := tx.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM cloud_worker_credits c
		LEFT JOIN commercial_entitlements e ON e.id = c.entitlement_id
		LEFT JOIN commercial_plans p ON p.id = e.plan_id
		WHERE c.uid = $1 AND c.source_ref = $2
		  AND (c.entitlement_id IS NULL OR p.slug = $3)
	)`, uid, ref, store.UserReferralLegacyPlanSlug).Scan(&legacy)
	if err != nil {
		return false, fmt.Errorf("check legacy user referral cloud worker credit: %w", err)
	}
	return legacy, nil
}

// promoteUserReferralCloudWorker transfers a V0 credential to the paid order.
// Keep the row, reservation, and queue timestamp so in-flight work can finish.
// The source reference also identifies the credit during a refund.
func promoteUserReferralCloudWorker(tx *sql.Tx, uid, entitlementID int64, orderNo string, expiresAt time.Time, retentionDays int, runtimePlan string, retainData bool) error {
	ref := fmt.Sprintf("user-referral:%d", uid)
	if _, err := tx.Exec(`
		UPDATE cloud_worker_credits
		SET entitlement_id = $3, source_ref = $4, expires_at = $5,
		    retention_days = $6, runtime_plan = $7, retain_data = $8
		WHERE uid = $1 AND source_ref = $2 AND deployment_profile = 'packed_shared'
		  AND state IN ('available', 'queued', 'reserved')`,
		uid, ref, entitlementID, "order:"+orderNo, expiresAt, retentionDays, runtimePlan, retainData); err != nil {
		return fmt.Errorf("promote pending referral cloud worker credit: %w", err)
	}
	if !retainData {
		return nil
	}
	if _, err := tx.Exec(`
		UPDATE cloud_worker_lifecycles l
		SET retain_data = TRUE, delete_after = NULL, sync_pending = TRUE, updated_at = CURRENT_TIMESTAMP
		FROM cloud_worker_credits c
		WHERE c.uid = $1 AND c.source_ref = $2 AND c.state = 'consumed'
		  AND l.owner_uid = c.uid AND l.worker_uid = c.worker_uid
		  AND l.state IN ('active', 'delete_pending', 'delete_failed')
		  AND NOT l.retain_data AND `+cloudWorkerSharedProfileFilter, uid, ref); err != nil {
		return fmt.Errorf("retain paid referral cloud worker environment: %w", err)
	}
	return nil
}

// planCloudWorkerRuntimePlan resolves which shared-fleet slot size a plan buys.
//
// An empty value is the honest answer for every package created before this
// column existed and for operator-issued credits: the fleet default is what
// those already deliver, and inventing a tier would silently change the
// resources behind money that was already paid.
func planCloudWorkerRuntimePlan(tx *sql.Tx, planID int64) (string, error) {
	var raw string
	err := tx.QueryRow(`SELECT cloud_worker_runtime_plan FROM commercial_plans WHERE id = $1`, planID).Scan(&raw)
	if err == sql.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("read plan runtime plan: %w", err)
	}
	plan, ok := types.NormalizeCloudWorkerRuntimePlan(raw)
	if !ok {
		return "", nil
	}
	return plan, nil
}

// planIncludesCloudWorker reports whether the purchased package buys a cloud
// worker at all.
//
// This used to be a slug allow-list (catsco-personal/catsco-pro) duplicated in
// the fulfilment transaction and in the payment handler. A new package then
// silently sold tokens with no machine, and the two copies could disagree. The
// answer is now a column, so the plan editor decides it.
func planIncludesCloudWorker(tx *sql.Tx, planID int64) (bool, error) {
	var included bool
	err := tx.QueryRow(`SELECT cloud_worker_included FROM commercial_plans WHERE id = $1`, planID).Scan(&included)
	if err == sql.ErrNoRows {
		// A plan row that vanished inside the transaction must not mint a machine.
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read plan cloud worker inclusion: %w", err)
	}
	return included, nil
}

// planCloudWorkerDeploymentProfile resolves which fleet a plan's provisioning
// credit should buy. Plans that predate the column, or a plan row that vanished
// inside the transaction, fall back to the dedicated default rather than
// silently moving a paying customer onto the shared fleet.
func planCloudWorkerDeploymentProfile(tx *sql.Tx, planID int64) (string, error) {
	var raw string
	err := tx.QueryRow(`SELECT cloud_worker_deployment_profile FROM commercial_plans WHERE id = $1`, planID).Scan(&raw)
	if err == sql.ErrNoRows {
		return types.CloudWorkerPrivateNAT, nil
	}
	if err != nil {
		return "", fmt.Errorf("read plan deployment profile: %w", err)
	}
	profile, ok := types.NormalizeCloudWorkerProfile(raw)
	if !ok {
		return types.CloudWorkerPrivateNAT, nil
	}
	return profile, nil
}

// planCloudWorkerRetentionDays resolves how long the worker bought by this plan
// keeps its data after expiry. An explicit plan value wins; otherwise it is
// derived from the package length (7-day package → 3 days, longer → 7 days).
func planCloudWorkerRetentionDays(tx *sql.Tx, planID int64, durationDays int) (int, error) {
	var configured sql.NullInt64
	err := tx.QueryRow(`SELECT cloud_worker_retention_days FROM commercial_plans WHERE id = $1`, planID).Scan(&configured)
	if err == sql.ErrNoRows {
		return types.CloudWorkerRetentionDays(0, durationDays), nil
	}
	if err != nil {
		return 0, fmt.Errorf("read plan retention window: %w", err)
	}
	return types.CloudWorkerRetentionDays(int(configured.Int64), durationDays), nil
}
