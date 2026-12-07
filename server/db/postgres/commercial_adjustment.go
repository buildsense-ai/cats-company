package postgres

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const (
	commercialAdjustmentCredit = "increase"
	commercialAdjustmentDebit  = "decrease"
	commercialAdjustmentPlan   = "change_plan"
	commercialAdjustmentExtend = "extend"
)

func (a *Adapter) RecordCommercialCycleReset(uid int64, operationID, note string, effectiveAt time.Time) (bool, time.Time, error) {
	operationID = strings.TrimSpace(operationID)
	if uid <= 0 || operationID == "" || len(operationID) > 128 {
		return false, time.Time{}, commercialAdjustmentError("invalid_request", "invalid commercial cycle reset")
	}
	if effectiveAt.IsZero() {
		effectiveAt = time.Now().UTC()
	} else {
		effectiveAt = effectiveAt.UTC()
	}
	tx, err := a.db.Begin()
	if err != nil {
		return false, time.Time{}, fmt.Errorf("begin commercial cycle reset: %w", err)
	}
	defer tx.Rollback()
	var lockedUID int64
	if err := tx.QueryRow(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, uid).Scan(&lockedUID); err == sql.ErrNoRows {
		return false, time.Time{}, commercialAdjustmentError("not_found", "commercial user not found")
	} else if err != nil {
		return false, time.Time{}, fmt.Errorf("lock commercial cycle reset user: %w", err)
	}
	marker := operationID + " | "
	var recordedAt time.Time
	err = tx.QueryRow(`
		SELECT created_at FROM commercial_quota_ledger
		WHERE uid = $1 AND source_type = 'operator_reset'
		  AND split_part(note, ' | ', 1) = $2
		ORDER BY id DESC LIMIT 1`, uid, operationID).Scan(&recordedAt)
	if err == nil {
		if err := tx.Commit(); err != nil {
			return false, time.Time{}, fmt.Errorf("commit repeated commercial cycle reset: %w", err)
		}
		return false, recordedAt.UTC(), nil
	}
	if err != sql.ErrNoRows {
		return false, time.Time{}, fmt.Errorf("check repeated commercial cycle reset: %w", err)
	}
	if err := tx.QueryRow(`
		INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, note, created_at)
		VALUES ($1, '*', 0, 'reset', 'operator_reset', $2, $3)
		RETURNING created_at`, uid, marker+strings.TrimSpace(note), effectiveAt).Scan(&recordedAt); err != nil {
		return false, time.Time{}, fmt.Errorf("record commercial cycle reset: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return false, time.Time{}, fmt.Errorf("commit commercial cycle reset: %w", err)
	}
	return true, recordedAt.UTC(), nil
}

func (a *Adapter) ApplyCommercialAccountAdjustment(adjustment *types.CommercialAccountAdjustment) (*types.CommercialAccountAdjustmentResult, error) {
	tx, err := a.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	result, err := a.applyCommercialAccountAdjustmentTx(tx, adjustment)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return result, nil
}

// applyCommercialAccountAdjustmentTx leaves commit ownership to its caller so
// the actions journal and package mutation share the same atomic boundary.
func (a *Adapter) applyCommercialAccountAdjustmentTx(tx *sql.Tx, adjustment *types.CommercialAccountAdjustment) (*types.CommercialAccountAdjustmentResult, error) {
	if adjustment == nil || adjustment.UID <= 0 {
		return nil, commercialAdjustmentError("invalid_request", "invalid commercial adjustment")
	}
	action := strings.ToLower(strings.TrimSpace(adjustment.Action))
	operationID := strings.TrimSpace(adjustment.OperationID)
	if operationID == "" || len(operationID) > 128 {
		return nil, commercialAdjustmentError("invalid_request", "operation_id is required")
	}
	now := adjustment.EffectiveAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}

	var lockedUID int64
	if err := tx.QueryRow(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, adjustment.UID).Scan(&lockedUID); err == sql.ErrNoRows {
		return nil, commercialAdjustmentError("not_found", "commercial user not found")
	} else if err != nil {
		return nil, fmt.Errorf("lock commercial user: %w", err)
	}

	previousTotal, err := commercialActiveQuotaTotal(tx, adjustment.UID, now)
	if err != nil {
		return nil, err
	}
	result := &types.CommercialAccountAdjustmentResult{
		Action:           action,
		OperationID:      operationID,
		PreviousTotalCNY: previousTotal,
		NextTotalCNY:     previousTotal,
	}

	switch action {
	case commercialAdjustmentCredit, commercialAdjustmentDebit:
		if adjustment.AmountCNY <= 0 || math.IsNaN(adjustment.AmountCNY) || math.IsInf(adjustment.AmountCNY, 0) {
			return nil, commercialAdjustmentError("invalid_request", "adjustment amount must be positive")
		}
		grantType := "adjustment_credit"
		signedAmount := adjustment.AmountCNY
		entryType := "credit"
		if action == commercialAdjustmentDebit {
			grantType = "adjustment_debit"
			signedAmount = -adjustment.AmountCNY
			entryType = "debit"
		}
		if previousTotal+signedAmount < -0.0000005 {
			return nil, commercialAdjustmentError("insufficient_quota", "shared quota cannot be reduced below zero")
		}

		var existingID int64
		err = tx.QueryRow(`
			SELECT id FROM commercial_quota_grants
			WHERE uid = $1 AND grant_type = $2 AND source_ref = $3
			ORDER BY id DESC LIMIT 1`, adjustment.UID, grantType, operationID).Scan(&existingID)
		if err != nil && err != sql.ErrNoRows {
			return nil, fmt.Errorf("check repeated commercial adjustment: %w", err)
		}
		if existingID != 0 {
			result.NextTotalCNY = previousTotal
			return result, nil
		}
		if adjustment.ExpectedTotalCNY != nil && !commercialAmountEqual(previousTotal, *adjustment.ExpectedTotalCNY) {
			return nil, commercialAdjustmentError("stale_total", "shared quota changed after preview; refresh and try again")
		}

		expiresAt, err := commercialPrimaryPackageExpiry(tx, adjustment.UID, now)
		if err != nil {
			return nil, err
		}
		var grantID int64
		if err := tx.QueryRow(`
			INSERT INTO commercial_quota_grants(
				uid, grant_type, model, amount_cny, reset_duration, effective_at,
				expires_at, source_ref, note
			) VALUES ($1, $2, '*', $3, '1M', $4, $5, $6, $7)
			RETURNING id`, adjustment.UID, grantType, adjustment.AmountCNY, now, expiresAt, operationID, strings.TrimSpace(adjustment.Note)).Scan(&grantID); err != nil {
			return nil, fmt.Errorf("create commercial shared quota adjustment: %w", err)
		}
		if _, err := tx.Exec(`
			INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
			VALUES ($1, '*', $2, $3, 'operator_adjustment', $4, $5)`,
			adjustment.UID, signedAmount, entryType, grantID, strings.TrimSpace(adjustment.Note)); err != nil {
			return nil, fmt.Errorf("record commercial shared quota adjustment: %w", err)
		}
		result.Applied = true
		result.NextTotalCNY = math.Max(0, previousTotal+signedAmount)
		result.ExpiresAt = expiresAt

	case commercialAdjustmentPlan:
		if adjustment.PlanID <= 0 {
			return nil, commercialAdjustmentError("invalid_request", "plan_id is required")
		}
		var repeatedStartsAt time.Time
		var repeatedExpiresAt sql.NullTime
		err := tx.QueryRow(`
			SELECT starts_at, expires_at FROM commercial_entitlements
			WHERE uid = $1 AND (source = 'operator' OR ($3 AND source = 'admin')) AND source_ref = $2
			ORDER BY id DESC LIMIT 1`, adjustment.UID, operationID, adjustment.OperationsIntent).Scan(&repeatedStartsAt, &repeatedExpiresAt)
		if err != nil && err != sql.ErrNoRows {
			return nil, fmt.Errorf("check repeated commercial plan change: %w", err)
		}
		if err == nil {
			repeatedStartsAt = repeatedStartsAt.UTC()
			result.CycleStartedAt = &repeatedStartsAt
			result.ExpiresAt = nullableTime(repeatedExpiresAt)
			return result, nil
		}
		if adjustment.ExpectedTotalCNY != nil && !commercialAmountEqual(previousTotal, *adjustment.ExpectedTotalCNY) {
			return nil, commercialAdjustmentError("stale_total", "shared quota changed after preview; refresh and try again")
		}

		plan, err := scanCommercialPlan(tx.QueryRow(`
			SELECT `+commercialPlanColumns+` FROM commercial_plans
			WHERE id = $1 AND state = 0 FOR SHARE`, adjustment.PlanID))
		if err == sql.ErrNoRows {
			return nil, commercialAdjustmentError("invalid_plan", "selected commercial plan is unavailable")
		}
		if err != nil {
			return nil, fmt.Errorf("load selected commercial plan: %w", err)
		}
		if !commercialPlanHasQuota(plan) && !(adjustment.OperationsIntent && plan.ModelCreditUnits > 0) {
			return nil, commercialAdjustmentError("invalid_plan", "selected commercial plan has no quota")
		}
		var samePlan bool
		if err := tx.QueryRow(`
			SELECT COALESCE((
				SELECT plan_id = $2 FROM commercial_entitlements
				WHERE uid = $1 AND state = 'active'
				  AND starts_at <= $3 AND (expires_at IS NULL OR expires_at > $3)
				ORDER BY CASE WHEN source IN ('free', 'legacy') THEN 1 ELSE 0 END,
				         expires_at DESC NULLS LAST, starts_at DESC, id DESC
				LIMIT 1
			), FALSE)`, adjustment.UID, adjustment.PlanID, now).Scan(&samePlan); err != nil {
			return nil, fmt.Errorf("check active commercial plan: %w", err)
		}
		if samePlan {
			return nil, commercialAdjustmentError("same_plan", "selected commercial plan is already active")
		}

		if err := revokeCommercialPackageState(tx, adjustment.UID, operationID, strings.TrimSpace(adjustment.Note), now); err != nil {
			return nil, err
		}
		expiresAt := commercialOperatorPlanExpiry(plan, now)
		source := "operator"
		var periodAnchor any
		if adjustment.OperationsIntent && plan.ModelCreditUnits > 0 {
			source, periodAnchor = "admin", now
			expiresAt = commercialActionPlanExpiry(plan, now)
		}
		if _, err := tx.Exec(`
			UPDATE commercial_quota_grants
			SET expires_at = $3
			WHERE uid = $1 AND plan_id IS NULL
			  AND grant_type IN ('adjustment_credit', 'adjustment_debit')
			  AND revoked_at IS NULL AND effective_at <= $2
			  AND (expires_at IS NULL OR expires_at > $2)`, adjustment.UID, now, expiresAt); err != nil {
			return nil, fmt.Errorf("align shared adjustments with replacement plan: %w", err)
		}
		if _, err := tx.Exec(`
			INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, state, starts_at, expires_at, period_anchor_at)
			VALUES ($1, $2, $6, $3, 'active', $4, $5, $7)`,
			adjustment.UID, plan.ID, operationID, now, expiresAt, source, periodAnchor); err != nil {
			return nil, fmt.Errorf("create operator commercial entitlement: %w", err)
		}
		if err := a.createOperatorPlanGrants(tx, adjustment.UID, plan, operationID, strings.TrimSpace(adjustment.Note), now, expiresAt); err != nil {
			return nil, err
		}
		if source == "admin" {
			if _, _, err := reconcileModelCreditMonthlyPeriod(context.Background(), tx, adjustment.UID, now); err != nil {
				return nil, err
			}
		}
		// A plan change reopens or replaces the paid window; keep cloud-worker
		// lifecycles on the same paid period so workers are not destroyed while
		// the replacement package is active (and resume from grace on a reopen).
		// GREATEST semantics never shorten a longer remaining window, a shared
		// fixed term is left alone, and a perpetual package opens follow_plan
		// workers instead of pinning them to a date.
		includesWorker, err := planIncludesCloudWorker(tx, plan.ID)
		if err != nil {
			return nil, err
		}
		if includesWorker {
			profile, err := planCloudWorkerDeploymentProfile(tx, plan.ID)
			if err != nil {
				return nil, err
			}
			if err := extendCloudWorkerLifecyclesWithPaidPeriod(tx, adjustment.UID, expiresAt, plan.CloudWorkerRetentionDays, profile); err != nil {
				return nil, err
			}
		}
		// The window that was just revoked must not survive the change: settle
		// follow_plan workers on the replacement package (and expire them when the
		// replacement grants no machine at all). EXTEND alone would keep the old
		// package's later date, which is exactly the taint a plan change removes.
		if err := settleSharedCloudWorkerFollowPlanTerms(tx, adjustment.UID, now); err != nil {
			return nil, err
		}
		nextTotal, err := commercialActiveQuotaTotal(tx, adjustment.UID, now)
		if err != nil {
			return nil, err
		}
		result.Applied = true
		result.NextTotalCNY = nextTotal
		result.CycleStartedAt = &now
		result.ExpiresAt = expiresAt

	case commercialAdjustmentExtend:
		// Renewal extension appends one more paid period after the current
		// expiry. The new entitlement and its operator plan grants start exactly
		// at the old expiry so paid time never gaps, and usage is only reset
		// when the operator explicitly pairs the extension with a cycle reset.
		// Cloud-worker lifecycles move with the paid period so workers on the
		// package keep their retention window.
		var repeatedStartsAt time.Time
		var repeatedExpiresAt sql.NullTime
		err := tx.QueryRow(`
			SELECT starts_at, expires_at FROM commercial_entitlements
			WHERE uid = $1 AND (source = 'operator' OR ($3 AND source = 'admin')) AND source_ref = $2
			ORDER BY id DESC LIMIT 1`, adjustment.UID, operationID, adjustment.OperationsIntent).Scan(&repeatedStartsAt, &repeatedExpiresAt)
		if err != nil && err != sql.ErrNoRows {
			return nil, fmt.Errorf("check repeated commercial extension: %w", err)
		}
		if err == nil {
			result.ExpiresAt = nullableTime(repeatedExpiresAt)
			if adjustment.ResetCycle {
				// Replay the Relay cycle reset on retries: the first attempt may
				// have committed the ledger but failed the Relay sync, and an
				// operator retry of the same operation must be able to self-heal.
				var repeatedResetAt time.Time
				if err := tx.QueryRow(`
					SELECT created_at FROM commercial_quota_ledger
					WHERE uid = $1 AND source_type = 'operator_reset'
					  AND split_part(note, ' | ', 1) = $2
					ORDER BY id DESC LIMIT 1`, adjustment.UID, operationID).Scan(&repeatedResetAt); err == nil {
					repeatedResetAt = repeatedResetAt.UTC()
					result.CycleStartedAt = &repeatedResetAt
				} else if err != sql.ErrNoRows {
					return nil, fmt.Errorf("check repeated renewal cycle reset: %w", err)
				}
			}
			return result, nil
		}

		// Chain the extension on the latest paid-period end, not the currently
		// effective row: an extension segment starts at the previous expiry, so
		// consecutive extensions must follow the newest segment.
		//
		// Eligibility is price, not slug. The slug list named the two official
		// packages, so the preview (which already reads the plan) and this apply
		// step disagreed for every package launched afterwards: the operator saw
		// "extendable" and the commit failed with unsupported_plan.
		var currentPlanID int64
		var currentExpires time.Time
		query := `SELECT e.plan_id, e.expires_at FROM commercial_entitlements e
			JOIN commercial_plans p ON p.id = e.plan_id
			WHERE e.uid = $1 AND e.state = 'active' AND p.price_fen > 0
			AND e.expires_at IS NOT NULL AND e.expires_at > $2
			ORDER BY e.expires_at DESC, e.starts_at DESC, e.id DESC LIMIT 1`
		args := []interface{}{adjustment.UID, now}
		if adjustment.OperationsIntent {
			query = `SELECT plan_id, expires_at FROM commercial_entitlements
			WHERE uid=$1 AND state='active' AND plan_id=$3
			AND expires_at IS NOT NULL AND expires_at>$2
			ORDER BY expires_at DESC, starts_at DESC, id DESC LIMIT 1`
			args = append(args, adjustment.PlanID)
		}
		err = tx.QueryRow(query, args...).Scan(&currentPlanID, &currentExpires)
		if err == sql.ErrNoRows {
			// Distinguish an expired paid package from an account that never
			// had one so the operator knows if a plan change can reopen it.
			var hadPaid bool
			if err := tx.QueryRow(`
				SELECT EXISTS(
					SELECT 1 FROM commercial_entitlements e
					JOIN commercial_plans p ON p.id = e.plan_id
					WHERE e.uid = $1 AND e.state = 'active' AND p.price_fen > 0)`,
				adjustment.UID).Scan(&hadPaid); err != nil {
				return nil, fmt.Errorf("check expired commercial package: %w", err)
			}
			if hadPaid {
				return nil, commercialAdjustmentError("no_active_plan", "the current package has expired; use a plan change to reopen it")
			}
			return nil, commercialAdjustmentError("unsupported_plan", "the current package is not a paid package and cannot be extended")
		}
		if err != nil {
			return nil, fmt.Errorf("load extendable commercial package: %w", err)
		}
		plan, err := scanCommercialPlan(tx.QueryRow(`SELECT `+commercialPlanColumns+` FROM commercial_plans WHERE id = $1`, currentPlanID))
		if err != nil {
			return nil, fmt.Errorf("load extendable commercial plan: %w", err)
		}
		days := plan.DurationDays
		if adjustment.OperationsIntent && adjustment.DurationDays > 0 {
			days = adjustment.DurationDays
		}
		if days <= 0 && !(adjustment.OperationsIntent && plan.ModelCreditUnits > 0) {
			return nil, commercialAdjustmentError("unsupported_plan", "an explicit duration is required for this finite entitlement")
		}
		currentExpiry := currentExpires.UTC()
		if adjustment.ExpectedExpiresAt != nil && !adjustment.ExpectedExpiresAt.UTC().Equal(currentExpiry) {
			return nil, commercialAdjustmentError("stale_expiry", "package expiry changed after preview; refresh and try again")
		}
		newExpiry := currentExpiry.AddDate(0, 0, days)
		source := "operator"
		var periodAnchor any
		if adjustment.OperationsIntent && plan.ModelCreditUnits > 0 {
			if adjustment.DurationDays != 0 && adjustment.DurationDays != plan.DurationDays {
				return nil, commercialAdjustmentError("invalid_request", "credit renewals require a natural month")
			}
			anchor, ok, err := activeCommercialCreditPackageAnchor(tx, adjustment.UID, plan.ID, now)
			if err != nil {
				return nil, err
			}
			if !ok {
				return nil, commercialAdjustmentError("invalid_request", "credit subscription anchor is missing")
			}
			newExpiry, ok = store.ModelCreditMonthlyNextBoundary(anchor, currentExpiry)
			if !ok {
				return nil, commercialAdjustmentError("invalid_request", "credit subscription anchor is invalid")
			}
			source, periodAnchor = "admin", anchor
		}
		if _, err := tx.Exec(`
			INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, state, starts_at, expires_at, period_anchor_at)
			VALUES ($1, $2, $6, $3, 'active', $4, $5, $7)`,
			adjustment.UID, currentPlanID, operationID, currentExpiry, newExpiry, source, periodAnchor); err != nil {
			return nil, fmt.Errorf("create renewal extension entitlement: %w", err)
		}
		if err := a.createOperatorPlanGrants(tx, adjustment.UID, plan, operationID, strings.TrimSpace(adjustment.Note), currentExpiry, &newExpiry); err != nil {
			return nil, err
		}
		if source == "admin" {
			if _, _, err := reconcileModelCreditMonthlyPeriod(context.Background(), tx, adjustment.UID, now); err != nil {
				return nil, err
			}
		}
		includesWorker, err := planIncludesCloudWorker(tx, plan.ID)
		if err != nil {
			return nil, err
		}
		if includesWorker {
			profile, err := planCloudWorkerDeploymentProfile(tx, plan.ID)
			if err != nil {
				return nil, err
			}
			if err := extendCloudWorkerLifecyclesWithPaidPeriod(tx, adjustment.UID, &newExpiry, plan.CloudWorkerRetentionDays, profile); err != nil {
				return nil, err
			}
		}
		// A renewal only ever adds time, so this is normally a no-op for a
		// follow_plan worker - but it also corrects a row whose date outlived a
		// window that has since gone away.
		if err := settleSharedCloudWorkerFollowPlanTerms(tx, adjustment.UID, now); err != nil {
			return nil, err
		}
		if adjustment.ResetCycle {
			// The combined action records the same operator_reset marker the
			// standalone cycle reset uses, keeping retries idempotent and letting
			// Relay reset its usage window in the same pass.
			marker := operationID + " | "
			var resetAt time.Time
			if err := tx.QueryRow(`
				INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, note, created_at)
				VALUES ($1, '*', 0, 'reset', 'operator_reset', $2, $3)
				RETURNING created_at`, adjustment.UID, marker+strings.TrimSpace(adjustment.Note), now).Scan(&resetAt); err != nil {
				return nil, fmt.Errorf("record renewal extension cycle reset: %w", err)
			}
			resetAt = resetAt.UTC()
			result.CycleStartedAt = &resetAt
		}
		result.Applied = true
		result.NextTotalCNY = previousTotal + commercialOperatorPlanQuota(plan)
		result.ExpiresAt = &newExpiry

	default:
		return nil, commercialAdjustmentError("invalid_request", "unsupported commercial adjustment action")
	}

	return result, nil
}

func commercialAdjustmentError(code, message string) error {
	return &types.CommercialAdjustmentError{Code: code, Message: message}
}

func commercialAmountEqual(left, right float64) bool {
	return math.Abs(left-right) <= 0.0000005
}

func commercialQuotaGrantSignedAmount(grant *types.CommercialQuotaGrant) float64 {
	if grant == nil {
		return 0
	}
	if strings.EqualFold(strings.TrimSpace(grant.GrantType), "adjustment_debit") {
		return -grant.AmountCNY
	}
	return grant.AmountCNY
}

func commercialActiveQuotaTotal(tx *sql.Tx, uid int64, now time.Time) (float64, error) {
	var total float64
	if err := tx.QueryRow(`
		SELECT COALESCE(SUM(
			CASE WHEN grant_type = 'adjustment_debit' THEN -amount_cny ELSE amount_cny END
		), 0)
		FROM commercial_quota_grants
		WHERE uid = $1 AND effective_at <= $2 AND revoked_at IS NULL
		  AND (expires_at IS NULL OR expires_at > $2)`, uid, now).Scan(&total); err != nil {
		return 0, fmt.Errorf("load active commercial quota total: %w", err)
	}
	return total, nil
}

// commercialOperatorPlanQuota mirrors the shared quota total of one plan
// period as granted by createOperatorPlanGrants (monthly budget plus positive
// per-model budgets).
func commercialOperatorPlanQuota(plan *types.CommercialPlan) float64 {
	if plan == nil {
		return 0
	}
	total := plan.MonthlyBudget
	for _, amount := range plan.ModelBudgets {
		if amount > 0 {
			total += amount
		}
	}
	return total
}

func commercialPrimaryPackageExpiry(tx *sql.Tx, uid int64, now time.Time) (*time.Time, error) {
	var expiresAt sql.NullTime
	err := tx.QueryRow(`
		SELECT e.expires_at
		FROM commercial_entitlements e
		WHERE e.uid = $1 AND e.state = 'active' AND e.starts_at <= $2
		  AND (e.expires_at IS NULL OR e.expires_at > $2)
		ORDER BY CASE WHEN e.source IN ('free', 'legacy') THEN 1 ELSE 0 END,
		         e.expires_at DESC NULLS LAST, e.starts_at DESC, e.id DESC
		LIMIT 1`, uid, now).Scan(&expiresAt)
	if err == sql.ErrNoRows {
		return nil, commercialAdjustmentError("no_package", "an active package is required")
	}
	if err != nil {
		return nil, fmt.Errorf("load active commercial package expiry: %w", err)
	}
	return nullableTime(expiresAt), nil
}

func commercialOperatorPlanExpiry(plan *types.CommercialPlan, now time.Time) *time.Time {
	if plan == nil || plan.DurationDays == -1 || plan.Slug == "catsco-free" || plan.Slug == "catsco-legacy-custom" {
		return nil
	}
	days := plan.DurationDays
	if days <= 0 {
		days = 30
	}
	expiresAt := now.AddDate(0, 0, days)
	return &expiresAt
}

func revokeCommercialPackageState(tx *sql.Tx, uid int64, operationID, note string, now time.Time) error {
	rows, err := tx.Query(`
		SELECT g.id, g.model, g.amount_cny
		FROM commercial_quota_grants g
		JOIN commercial_plans p ON p.id = g.plan_id
		WHERE g.uid = $1 AND g.revoked_at IS NULL AND p.slug <> $3
		  AND g.effective_at <= $2 AND (g.expires_at IS NULL OR g.expires_at > $2)
		FOR UPDATE OF g`, uid, now, commercialLegacyPlanSlug)
	if err != nil {
		return fmt.Errorf("lock replaced commercial package grants: %w", err)
	}
	type grantRow struct {
		id     int64
		model  string
		amount float64
	}
	var grants []grantRow
	for rows.Next() {
		var item grantRow
		if err := rows.Scan(&item.id, &item.model, &item.amount); err != nil {
			rows.Close()
			return fmt.Errorf("scan replaced commercial package grant: %w", err)
		}
		grants = append(grants, item)
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close replaced commercial package grants: %w", err)
	}
	for _, grant := range grants {
		if _, err := tx.Exec(`
			INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
			VALUES ($1, $2, $3, 'revoke', 'operator_plan_change', $4, $5)`,
			uid, grant.model, -grant.amount, grant.id, strings.TrimSpace(note+" ["+operationID+"]")); err != nil {
			return fmt.Errorf("record replaced commercial package grant: %w", err)
		}
	}
	if _, err := tx.Exec(`
		UPDATE commercial_quota_grants g
		SET revoked_at = $2, expires_at = LEAST(COALESCE(expires_at, $2), $2)
		FROM commercial_plans p
		WHERE g.plan_id = p.id AND g.uid = $1 AND p.slug <> $3 AND g.revoked_at IS NULL`, uid, now, commercialLegacyPlanSlug); err != nil {
		return fmt.Errorf("revoke replaced commercial package grants: %w", err)
	}
	if _, err := tx.Exec(`
		UPDATE commercial_entitlements e
		SET state = 'revoked'
		FROM commercial_plans p
		WHERE e.plan_id = p.id AND e.uid = $1 AND e.state = 'active' AND p.slug <> $2`, uid, commercialLegacyPlanSlug); err != nil {
		return fmt.Errorf("revoke replaced commercial entitlements: %w", err)
	}
	return nil
}

func (a *Adapter) createOperatorPlanGrants(tx *sql.Tx, uid int64, plan *types.CommercialPlan, operationID, note string, startsAt time.Time, expiresAt *time.Time) error {
	budgets := make(map[string]float64, len(plan.ModelBudgets)+1)
	for model, amount := range a.restrictedLegacyGrantBudgets(plan.ModelBudgets, plan.Slug, plan.State == 0 && plan.ModelCreditUnits == 0) {
		if model = strings.TrimSpace(model); model != "" && amount > 0 {
			budgets[model] = amount
		}
	}
	if plan.MonthlyBudget > 0 {
		budgets["*"] = plan.MonthlyBudget
	}
	models := make([]string, 0, len(budgets))
	for model := range budgets {
		models = append(models, model)
	}
	sort.Strings(models)
	for _, model := range models {
		amount := budgets[model]
		var grantID int64
		if err := tx.QueryRow(`
			INSERT INTO commercial_quota_grants(
				uid, plan_id, grant_type, model, amount_cny, reset_duration,
				effective_at, expires_at, source_ref, note
			) VALUES ($1, $2, 'operator_plan', $3, $4, '1M', $5, $6, $7, $8)
			RETURNING id`, uid, plan.ID, model, amount, startsAt, expiresAt, operationID, note).Scan(&grantID); err != nil {
			return fmt.Errorf("create operator plan quota grant: %w", err)
		}
		if _, err := tx.Exec(`
			INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
			VALUES ($1, $2, $3, 'grant', 'operator_plan', $4, $5)`, uid, model, amount, grantID, note); err != nil {
			return fmt.Errorf("record operator plan quota grant: %w", err)
		}
	}
	return nil
}
