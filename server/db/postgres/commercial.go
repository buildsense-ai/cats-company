package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func encodeModelBudgets(value map[string]float64) ([]byte, error) {
	if value == nil {
		value = map[string]float64{}
	}
	return json.Marshal(value)
}

func decodeModelBudgets(raw []byte) map[string]float64 {
	if len(raw) == 0 {
		return map[string]float64{}
	}
	var out map[string]float64
	if err := json.Unmarshal(raw, &out); err != nil || out == nil {
		return map[string]float64{}
	}
	return out
}

func nullableTime(value sql.NullTime) *time.Time {
	if !value.Valid {
		return nil
	}
	v := value.Time
	return &v
}

func scanCommercialPlan(scanner interface {
	Scan(dest ...interface{}) error
}) (*types.CommercialPlan, error) {
	var plan types.CommercialPlan
	var budgets []byte
	if err := scanner.Scan(
		&plan.ID,
		&plan.Slug,
		&plan.Name,
		&plan.Description,
		&plan.PriceFen,
		&plan.Currency,
		&plan.SaleState,
		&plan.PurchaseLimit,
		&plan.MonthlyBudget,
		&plan.RealCostCNY,
		&budgets,
		&plan.InternalQuotaTokens,
		&plan.DurationDays,
		&plan.State,
		&plan.SortOrder,
		&plan.AutoUpdateModels,
		&plan.CreatedAt,
		&plan.UpdatedAt,
		&plan.CloudWorkerBillingMode,
		&plan.CloudWorkerDeploymentProfile,
		&plan.CloudWorkerRetentionDays,
		&plan.CloudWorkerIncluded,
		&plan.PlanTier,
		&plan.CloudWorkerRuntimePlan,
		&plan.ModelCreditUnits,
	); err != nil {
		return nil, err
	}
	plan.ModelBudgets = decodeModelBudgets(budgets)
	return &plan, nil
}

func normalizeCommercialTokenQuotaDuration(value string, durationDays int) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		if durationDays > 0 && durationDays <= 7 {
			return "1w", nil
		}
		return "1M", nil
	}
	if value != "1w" && value != "1M" {
		return "", fmt.Errorf("token quota duration must be 1w or 1M")
	}
	return value, nil
}

func (a *Adapter) upsertCommercialPlanTokenQuota(planID, quota int64, duration string) error {
	if planID <= 0 || quota < 0 {
		return fmt.Errorf("invalid token quota")
	}
	_, err := a.db.Exec(`
		INSERT INTO commercial_plan_token_quotas(plan_id, token_quota, reset_duration)
		VALUES ($1, $2, $3)
		ON CONFLICT(plan_id) DO UPDATE SET
			token_quota = EXCLUDED.token_quota,
			reset_duration = EXCLUDED.reset_duration,
			updated_at = CURRENT_TIMESTAMP`, planID, quota, duration)
	if err != nil {
		return fmt.Errorf("save plan token quota: %w", err)
	}
	return nil
}

func (a *Adapter) attachCommercialPlanTokenQuotas(plans []*types.CommercialPlan) error {
	if len(plans) == 0 {
		return nil
	}
	rows, err := a.db.Query(`SELECT plan_id, token_quota, reset_duration FROM commercial_plan_token_quotas`)
	if err != nil {
		return fmt.Errorf("list plan token quotas: %w", err)
	}
	defer rows.Close()
	type quota struct {
		tokens   int64
		duration string
	}
	byPlan := map[int64]quota{}
	for rows.Next() {
		var planID int64
		var q quota
		if err := rows.Scan(&planID, &q.tokens, &q.duration); err != nil {
			return fmt.Errorf("scan plan token quota: %w", err)
		}
		byPlan[planID] = q
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, plan := range plans {
		if plan == nil {
			continue
		}
		if q, ok := byPlan[plan.ID]; ok {
			plan.TokenQuota = q.tokens
			plan.TokenQuotaDuration = q.duration
		}
	}
	return nil
}

func (a *Adapter) ListCommercialPlans(includeDisabled bool) ([]*types.CommercialPlan, error) {
	where := "WHERE archived_at IS NULL"
	if !includeDisabled {
		where += " AND state = 0"
	}
	rows, err := a.db.Query(`
		SELECT id, slug, name, description, price_fen, currency, sale_state, purchase_limit,
		       monthly_budget_cny, real_cost_cny, model_budgets, internal_quota_tokens, duration_days, state, sort_order, auto_update_models, created_at, updated_at, cloud_worker_billing_mode, cloud_worker_deployment_profile, cloud_worker_retention_days, cloud_worker_included, plan_tier, cloud_worker_runtime_plan, model_credit_units
		FROM commercial_plans
		` + where + `
		ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		return nil, fmt.Errorf("list commercial plans: %w", err)
	}
	defer rows.Close()
	var plans []*types.CommercialPlan
	for rows.Next() {
		plan, err := scanCommercialPlan(rows)
		if err != nil {
			return nil, fmt.Errorf("scan commercial plan: %w", err)
		}
		plans = append(plans, plan)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := a.attachCommercialPlanTokenQuotas(plans); err != nil {
		return nil, err
	}
	return plans, nil
}

func (a *Adapter) CreateCommercialPlan(plan *types.CommercialPlan) (int64, error) {
	if plan == nil {
		return 0, fmt.Errorf("commercial plan is nil")
	}
	if plan.InternalQuotaTokens < 0 {
		return 0, fmt.Errorf("commercial plan internal quota must be non-negative")
	}
	if plan.TokenQuota < 0 {
		return 0, fmt.Errorf("commercial plan token quota must be non-negative")
	}
	if plan.RealCostCNY < 0 {
		return 0, fmt.Errorf("commercial plan real cost must be non-negative")
	}
	// A negative allowance would let a plan sell negative credit; the column is
	// guarded in SQL too, but rejecting it here keeps the error readable.
	if plan.ModelCreditUnits < 0 {
		return 0, fmt.Errorf("commercial plan model credit units must be non-negative")
	}
	billing, valid := types.NormalizeCloudWorkerBilling(plan.CloudWorkerBillingMode)
	if !valid {
		return 0, fmt.Errorf("invalid cloud worker billing mode")
	}
	deploymentProfile, validProfile := types.NormalizeCloudWorkerProfile(plan.CloudWorkerDeploymentProfile)
	if !validProfile {
		return 0, fmt.Errorf("invalid cloud worker deployment profile")
	}
	// A shared container has no cloud subscription, so the billing dimension
	// collapses to month before the trial-only rule is applied. Otherwise a
	// packed plan saved as ondemand would later send its workers into the ECS
	// billing path, where the script does not exist.
	billing = types.CloudWorkerBillingForProfile(deploymentProfile, billing)
	if billing == types.CloudWorkerOnDemand && normalizeCommercialSaleState(plan.SaleState) != "hidden" {
		return 0, fmt.Errorf("trial billing is only allowed for hidden internal plans")
	}
	if plan.CloudWorkerRetentionDays < 0 || plan.CloudWorkerRetentionDays > 90 {
		return 0, fmt.Errorf("invalid cloud worker retention window")
	}
	if plan.PlanTier < 0 {
		return 0, fmt.Errorf("commercial plan tier must be non-negative")
	}
	runtimePlan, validRuntimePlan := types.NormalizeCloudWorkerRuntimePlan(plan.CloudWorkerRuntimePlan)
	if !validRuntimePlan {
		return 0, fmt.Errorf("invalid cloud worker runtime plan")
	}
	budgets, err := encodeModelBudgets(plan.ModelBudgets)
	if err != nil {
		return 0, fmt.Errorf("encode model budgets: %w", err)
	}
	durationDays := plan.DurationDays
	if durationDays == 0 {
		durationDays = 30
	}
	// A credit package is a monthly subscription: its allowance is granted per
	// natural-month period and fulfilment bills exactly one month, so any other
	// duration would put a package on sale whose term the buyer never receives.
	// Refuse it here — this is the upsert the plan-management screen uses — rather
	// than silently rewriting the term at fulfilment. Perpetual (-1) stays legal
	// because it is never sold: CreateCommercialOrder refuses duration <= 0 and
	// operators only hand it out through invites/assignments. Legacy CNY/token
	// packages, trials and invites keep their free-form durations.
	if plan.ModelCreditUnits > 0 && durationDays > 0 && durationDays != commercialCreditSubscriptionDurationDays {
		return 0, fmt.Errorf("credit plans must be sold as %d-day monthly subscriptions", commercialCreditSubscriptionDurationDays)
	}
	tokenQuotaDuration, err := normalizeCommercialTokenQuotaDuration(plan.TokenQuotaDuration, durationDays)
	if err != nil {
		return 0, err
	}
	if durationDays < -1 || (durationDays == -1 && (plan.PriceFen != 0 || normalizeCommercialSaleState(plan.SaleState) != "hidden")) {
		return 0, fmt.Errorf("permanent plans must be hidden and free to assign")
	}
	sortOrder := plan.SortOrder
	if sortOrder == 0 {
		sortOrder = 100
	}
	var id int64
	err = a.db.QueryRow(`
		INSERT INTO commercial_plans(
			slug, name, description, price_fen, currency, sale_state, purchase_limit,
			monthly_budget_cny, real_cost_cny, model_budgets, internal_quota_tokens, duration_days, state, sort_order, cloud_worker_billing_mode, cloud_worker_deployment_profile, cloud_worker_retention_days, auto_update_models, cloud_worker_included, plan_tier, cloud_worker_runtime_plan, model_credit_units
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
		ON CONFLICT(slug) DO UPDATE SET
			name = EXCLUDED.name,
			description = EXCLUDED.description,
			price_fen = EXCLUDED.price_fen,
			currency = EXCLUDED.currency,
			sale_state = EXCLUDED.sale_state,
			purchase_limit = EXCLUDED.purchase_limit,
			monthly_budget_cny = EXCLUDED.monthly_budget_cny,
			real_cost_cny = EXCLUDED.real_cost_cny,
			model_budgets = EXCLUDED.model_budgets,
			internal_quota_tokens = EXCLUDED.internal_quota_tokens,
			duration_days = EXCLUDED.duration_days,
			state = EXCLUDED.state,
			sort_order = EXCLUDED.sort_order,
			cloud_worker_billing_mode = EXCLUDED.cloud_worker_billing_mode,
			cloud_worker_deployment_profile = EXCLUDED.cloud_worker_deployment_profile,
			cloud_worker_retention_days = EXCLUDED.cloud_worker_retention_days,
			auto_update_models = EXCLUDED.auto_update_models,
			cloud_worker_included = EXCLUDED.cloud_worker_included,
			plan_tier = EXCLUDED.plan_tier,
			cloud_worker_runtime_plan = EXCLUDED.cloud_worker_runtime_plan,
			model_credit_units = EXCLUDED.model_credit_units
		WHERE commercial_plans.archived_at IS NULL
		RETURNING id`,
		strings.TrimSpace(plan.Slug),
		strings.TrimSpace(plan.Name),
		strings.TrimSpace(plan.Description),
		plan.PriceFen,
		normalizeCommercialCurrency(plan.Currency),
		normalizeCommercialSaleState(plan.SaleState),
		maxInt(plan.PurchaseLimit, 0),
		plan.MonthlyBudget,
		plan.RealCostCNY,
		string(budgets),
		plan.InternalQuotaTokens,
		durationDays,
		plan.State,
		sortOrder,
		billing,
		deploymentProfile,
		plan.CloudWorkerRetentionDays,
		plan.AutoUpdateModels,
		plan.CloudWorkerIncluded,
		maxInt(plan.PlanTier, 0),
		runtimePlan,
		plan.ModelCreditUnits,
	).Scan(&id)
	if err != nil {
		return 0, fmt.Errorf("create commercial plan: %w", err)
	}
	if err := a.upsertCommercialPlanTokenQuota(id, plan.TokenQuota, tokenQuotaDuration); err != nil {
		return 0, err
	}
	return id, nil
}

func normalizeCommercialCurrency(value string) string {
	value = strings.ToUpper(strings.TrimSpace(value))
	if value == "" {
		return "CNY"
	}
	return value
}

func normalizeCommercialSaleState(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "test", "public":
		return strings.ToLower(strings.TrimSpace(value))
	default:
		return "hidden"
	}
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func scanCommercialInvite(scanner interface {
	Scan(dest ...interface{}) error
}) (*types.CommercialInviteCode, error) {
	var invite types.CommercialInviteCode
	var expiresAt sql.NullTime
	var redeemerUIDsRaw []byte
	if err := scanner.Scan(
		&invite.ID,
		&invite.Code,
		&invite.PlanID,
		&invite.PlanSlug,
		&invite.PlanName,
		&invite.MaxRedemptions,
		&invite.RedeemedCount,
		&invite.CloudWorkerCredits,
		&invite.CloudWorkerProfile,
		&invite.CloudWorkerBillingMode,
		&invite.State,
		&expiresAt,
		&invite.Note,
		&invite.CreatedByUID,
		&invite.CreatedAt,
		&invite.UpdatedAt,
		&invite.ModelCreditUnits,
		&redeemerUIDsRaw,
	); err != nil {
		return nil, err
	}
	invite.ExpiresAt = nullableTime(expiresAt)
	if len(redeemerUIDsRaw) > 0 {
		if err := json.Unmarshal(redeemerUIDsRaw, &invite.RedeemerUIDs); err != nil {
			return nil, fmt.Errorf("decode commercial invite redeemers: %w", err)
		}
	}
	return &invite, nil
}

func (a *Adapter) ListCommercialInviteCodes(limit int) ([]*types.CommercialInviteCode, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := a.db.Query(`
		SELECT c.id, c.code, c.plan_id, p.slug, p.name, c.max_redemptions, c.redeemed_count, c.cloud_worker_credits, c.cloud_worker_profile, c.cloud_worker_billing_mode, c.state,
		       c.expires_at, c.note, COALESCE(c.created_by_uid, 0), c.created_at, c.updated_at, c.model_credit_units,
		       COALESCE((SELECT jsonb_agg(redeemer ORDER BY redeemer)
		                 FROM (SELECT DISTINCT e.uid AS redeemer
		                       FROM commercial_entitlements e
		                       WHERE e.source = 'invite' AND lower(e.source_ref) = lower(c.code)) redeemers), '[]'::jsonb)
		FROM commercial_invite_codes c
		JOIN commercial_plans p ON p.id = c.plan_id
		ORDER BY c.id DESC
		LIMIT $1`, limit)
	if err != nil {
		return nil, fmt.Errorf("list commercial invite codes: %w", err)
	}
	defer rows.Close()
	var invites []*types.CommercialInviteCode
	for rows.Next() {
		invite, err := scanCommercialInvite(rows)
		if err != nil {
			return nil, fmt.Errorf("scan commercial invite code: %w", err)
		}
		invites = append(invites, invite)
	}
	return invites, rows.Err()
}

func (a *Adapter) UpdateCommercialInvitePlan(code string, planID int64) (bool, error) {
	result, err := a.db.Exec(`UPDATE commercial_invite_codes SET plan_id=$2, updated_at=NOW() WHERE code=$1`, strings.ToUpper(strings.TrimSpace(code)), planID)
	if err != nil {
		return false, fmt.Errorf("update commercial invite plan: %w", err)
	}
	rows, err := result.RowsAffected()
	return rows > 0, err
}

func (a *Adapter) CreateCommercialInviteCode(invite *types.CommercialInviteCode) (int64, error) {
	if invite == nil {
		return 0, fmt.Errorf("commercial invite code is nil")
	}
	// An invite that never chose a credit count follows the plan: a package that
	// buys a machine hands out one credit per redemption, a token-only package
	// hands out none.
	//
	// Without this, the zero value of the struct was read as a deliberate "no
	// machine": minting a code for catsco-standard without repeating the count
	// produced a fully paid package whose redemption never provisioned anything,
	// and nothing failed — the buyer just silently had no worker. That is worse
	// than the opposite mistake, because the pool is the thing the package sells.
	if invite.CloudWorkerCreditsInherit {
		var included bool
		if err := a.db.QueryRow(`SELECT cloud_worker_included FROM commercial_plans WHERE id=$1`, invite.PlanID).Scan(&included); err != nil {
			return 0, err
		}
		if included {
			invite.CloudWorkerCredits = 1
		} else {
			invite.CloudWorkerCredits = 0
		}
	}
	credits := invite.CloudWorkerCredits
	if credits < 0 || credits > 100 {
		return 0, fmt.Errorf("commercial invite cloud worker credits must be between 0 and 100")
	}
	profile, valid := types.NormalizeCloudWorkerProfile(invite.CloudWorkerProfile)
	if !valid {
		return 0, fmt.Errorf("invalid cloud worker profile")
	}
	if strings.TrimSpace(invite.CloudWorkerProfile) == "" {
		// An invite without an explicit profile inherits the plan's, so a code
		// minted for a shared-fleet plan hands out shared-fleet credits.
		if err := a.db.QueryRow(`SELECT cloud_worker_deployment_profile FROM commercial_plans WHERE id=$1`, invite.PlanID).Scan(&profile); err != nil {
			return 0, err
		}
	}
	// Re-validate after inheritance: the inherited value must not reach the
	// invite row unnormalized.
	if profile, valid = types.NormalizeCloudWorkerProfile(profile); !valid {
		return 0, fmt.Errorf("invalid cloud worker profile")
	}
	billing := invite.CloudWorkerBillingMode
	if billing == "" {
		if err := a.db.QueryRow(`SELECT cloud_worker_billing_mode FROM commercial_plans WHERE id=$1`, invite.PlanID).Scan(&billing); err != nil {
			return 0, err
		}
	}
	billing, valid = types.NormalizeCloudWorkerBilling(billing)
	if !valid {
		return 0, fmt.Errorf("invalid cloud worker billing mode")
	}
	// Shared containers have no cloud subscription: the plan decides the
	// package window, so the machine billing mode collapses to month.
	billing = types.CloudWorkerBillingForProfile(profile, billing)
	// An invite's gift credit is its own amount, never the bound plan's monthly
	// allowance: a V3 invite hands out 20 credit, not 22,500. A credit package's
	// invite defaults to that 20-credit gift; a legacy package's invite keeps 0 and
	// stays on the CNY/token path, so existing invites and their redeemers are
	// never migrated into the credit ledger.
	creditUnits := invite.ModelCreditUnits
	if invite.ModelCreditUnitsInherit {
		var planCreditUnits int64
		if err := a.db.QueryRow(`SELECT model_credit_units FROM commercial_plans WHERE id=$1`, invite.PlanID).Scan(&planCreditUnits); err != nil {
			return 0, err
		}
		if planCreditUnits > 0 {
			creditUnits = types.CommercialInviteDefaultCreditUnits
		} else {
			creditUnits = 0
		}
	}
	if creditUnits < 0 {
		return 0, fmt.Errorf("commercial invite model credit units must be non-negative")
	}
	maxRedemptions := invite.MaxRedemptions
	if maxRedemptions <= 0 {
		maxRedemptions = 1
	}
	var id int64
	err := a.db.QueryRow(`
		INSERT INTO commercial_invite_codes(code, plan_id, max_redemptions, cloud_worker_credits, state, expires_at, note, created_by_uid, cloud_worker_profile, cloud_worker_billing_mode, model_credit_units)
		VALUES ($1, $2, $3, $4, $5, $6, $7, NULLIF($8, 0), $9, $10, $11)
		ON CONFLICT(code) DO UPDATE SET
			plan_id = EXCLUDED.plan_id,
			max_redemptions = EXCLUDED.max_redemptions,
			cloud_worker_credits = EXCLUDED.cloud_worker_credits,
			cloud_worker_profile = EXCLUDED.cloud_worker_profile,
			cloud_worker_billing_mode = EXCLUDED.cloud_worker_billing_mode,
			model_credit_units = EXCLUDED.model_credit_units,
			state = EXCLUDED.state,
			expires_at = EXCLUDED.expires_at,
			note = EXCLUDED.note,
			created_by_uid = EXCLUDED.created_by_uid
		WHERE NOT $12
		RETURNING id`,
		strings.ToUpper(strings.TrimSpace(invite.Code)),
		invite.PlanID,
		maxRedemptions,
		credits,
		invite.State,
		invite.ExpiresAt,
		strings.TrimSpace(invite.Note),
		invite.CreatedByUID,
		profile,
		billing,
		creditUnits,
		invite.CreateOnly,
	).Scan(&id)
	if err != nil {
		return 0, fmt.Errorf("create commercial invite code: %w", err)
	}
	return id, nil
}

func (a *Adapter) GrantCommercialQuota(grant *types.CommercialQuotaGrant) (*types.CommercialQuotaGrant, error) {
	if grant == nil {
		return nil, fmt.Errorf("commercial quota grant is nil")
	}
	model := strings.TrimSpace(grant.Model)
	if restricted := types.RestrictedLegacyModel(model); restricted != "" {
		return nil, fmt.Errorf("%s quota must come from an eligible legacy package", restricted)
	}
	if model == "" {
		model = "*"
	}
	grantType := strings.TrimSpace(grant.GrantType)
	if grantType == "" {
		grantType = "manual"
	}
	resetDuration := strings.TrimSpace(grant.ResetDuration)
	if resetDuration == "" {
		resetDuration = "1M"
	}
	effectiveAt := grant.EffectiveAt
	if effectiveAt.IsZero() {
		effectiveAt = time.Now().UTC()
	}
	var out types.CommercialQuotaGrant
	var expiresAt sql.NullTime
	err := a.db.QueryRow(`
		WITH created AS (
			INSERT INTO commercial_quota_grants(uid, plan_id, invite_code_id, grant_type, model, amount_cny, reset_duration, effective_at, expires_at, note, operator_uid)
			VALUES ($1, NULLIF($2, 0), NULLIF($3, 0), $4, $5, $6, $7, $8, $9, $10, NULLIF($11, 0))
			RETURNING id, uid, COALESCE(plan_id, 0), COALESCE(invite_code_id, 0), grant_type, model, amount_cny, reset_duration, effective_at, expires_at, note, COALESCE(operator_uid, 0), created_at
		), ledger AS (
			INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
			SELECT uid, model, amount_cny, 'grant', grant_type, id, note FROM created
		)
		SELECT * FROM created`,
		grant.UID,
		grant.PlanID,
		grant.InviteCodeID,
		grantType,
		model,
		grant.AmountCNY,
		resetDuration,
		effectiveAt,
		grant.ExpiresAt,
		strings.TrimSpace(grant.Note),
		grant.OperatorUID,
	).Scan(
		&out.ID,
		&out.UID,
		&out.PlanID,
		&out.InviteCodeID,
		&out.GrantType,
		&out.Model,
		&out.AmountCNY,
		&out.ResetDuration,
		&out.EffectiveAt,
		&expiresAt,
		&out.Note,
		&out.OperatorUID,
		&out.CreatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("grant commercial quota: %w", err)
	}
	out.ExpiresAt = nullableTime(expiresAt)
	return &out, nil
}

func (a *Adapter) RedeemCommercialInvite(uid int64, code string) (*types.CommercialSummary, error) {
	return a.redeemCommercialInvite(uid, code, time.Now)
}

func (a *Adapter) redeemCommercialInvite(uid int64, code string, clock func() time.Time) (*types.CommercialSummary, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if uid <= 0 || code == "" {
		return nil, fmt.Errorf("invalid invite redemption")
	}
	tx, err := a.db.Begin()
	if err != nil {
		return nil, fmt.Errorf("begin invite redemption: %w", err)
	}
	defer tx.Rollback()

	var inviteID, planID, inviteCreditUnits, planCreditUnits int64
	var maxRedemptions, redeemedCount, cloudWorkerCredits, inviteState, planState, durationDays int
	var activeLegacyPlan bool
	var expiresAt sql.NullTime
	var planSlug, planName, planSaleState, cloudWorkerProfile, cloudWorkerBilling, cloudWorkerRuntimePlan string
	var monthlyBudget float64
	var budgetsRaw []byte
	err = tx.QueryRow(`
		SELECT c.id, c.plan_id, c.max_redemptions, c.redeemed_count, c.cloud_worker_credits, c.cloud_worker_profile, c.cloud_worker_billing_mode, c.state, c.expires_at, c.model_credit_units,
		       p.slug, p.name, p.sale_state, p.monthly_budget_cny, p.model_budgets, p.duration_days, p.state, p.cloud_worker_runtime_plan,
		       p.model_credit_units, p.state = 0 AND p.archived_at IS NULL AND p.model_credit_units = 0
		FROM commercial_invite_codes c
		JOIN commercial_plans p ON p.id = c.plan_id
		WHERE lower(c.code) = lower($1)
		FOR UPDATE OF c`, code).Scan(
		&inviteID,
		&planID,
		&maxRedemptions,
		&redeemedCount,
		&cloudWorkerCredits,
		&cloudWorkerProfile,
		&cloudWorkerBilling,
		&inviteState,
		&expiresAt,
		&inviteCreditUnits,
		&planSlug,
		&planName,
		&planSaleState,
		&monthlyBudget,
		&budgetsRaw,
		&durationDays,
		&planState,
		&cloudWorkerRuntimePlan,
		&planCreditUnits,
		&activeLegacyPlan,
	)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("invite code not found")
	}
	if err != nil {
		return nil, fmt.Errorf("load invite code: %w", err)
	}
	if inviteState != 0 || planState != 0 {
		return nil, fmt.Errorf("invite code is disabled")
	}
	if expiresAt.Valid && clock().After(expiresAt.Time) {
		return nil, fmt.Errorf("invite code has expired")
	}
	if redeemedCount >= maxRedemptions {
		return nil, fmt.Errorf("invite code has no remaining redemptions")
	}
	// 一次兑换如果落在「真在卖」的套餐上（public、有限期、卖模型点数），就把这个套餐
	// 期限内的内置点数一起交付。面额在兑换这一刻快照到权益行上 —— 与订单路径快照
	// plan_model_credit_units 同理：事后改套餐不能改写这位兑换者已经拿到的东西。
	//
	// 快照单独存一列，绝不并进邀请的一次性 gift：gift 是运营额外给的（可以是 0），
	// 快照是套餐期限本来就含的，两者不能互相顶掉，gift=0 也照样交付期限点数。
	//
	// 范围刻意收窄：hidden/test 套餐、永久套餐（duration_days==-1）、不卖点数的套餐
	// 一律保持原路径 —— 没有快照、没有月额度 —— 历史邀请码和它们的兑换者因此不会被
	// 迁进 credit 账本。套餐本身必须可售（state==0，前面已校验）。
	finiteCreditPackage := planSaleState == "public" && durationDays > 0 && planCreditUnits > 0
	// Retention follows the invite's plan length (7d → 3 days, longer → 7).
	retentionDays := types.CloudWorkerRetentionDays(0, durationDays)
	// The slot size is a plan attribute and has to travel with the credit for the
	// same reason the order path copies it: the credit can outlive the plan row it
	// came from. This path used to insert the credit by hand without the column,
	// so every invite-funded shared worker fell back to the fleet default slot no
	// matter which package the invite was cut from — a ¥159 package delivered the
	// same container as a ¥59 one.
	cloudWorkerRuntimePlan, runtimePlanValid := types.NormalizeCloudWorkerRuntimePlan(cloudWorkerRuntimePlan)
	if !runtimePlanValid {
		return nil, fmt.Errorf("invalid invite cloud worker runtime plan")
	}
	var duplicate int
	if err := tx.QueryRow(`
		SELECT COUNT(*)
		FROM commercial_entitlements
		WHERE uid = $1 AND source = 'invite' AND source_ref = $2`, uid, code).Scan(&duplicate); err != nil {
		return nil, fmt.Errorf("check invite redemption: %w", err)
	}
	if duplicate > 0 {
		return nil, fmt.Errorf("invite code already redeemed")
	}

	if err := validateNoOpenCommercialOfficialOrder(tx, uid, clock().UTC()); err != nil {
		return nil, err
	}
	// The open-order check holds the account's tier lock. Take the redemption
	// time after acquiring it so a concurrent paid activation is visible.
	startsAt := clock().UTC().Truncate(time.Microsecond)
	// A credit invite keeps its own gift and worker alongside a paid package,
	// but must not leave a monthly grant to be claimed after that package ends.
	// 老式（CNY/token）邀请保持原有语义不变：它没有自己的 credit 面额，兑换就是换套餐，
	// 仍然走档位激活并撤销之前的套餐。历史上发出去的邀请码和它们的兑换者因此完全按
	// 老路径结算，不会被这次改动迁移成 credit 权限。
	shouldActivate := true
	if inviteCreditUnits > 0 || finiteCreditPackage {
		paidActive, paidErr := activePaidCommercialEntitlement(tx, uid, startsAt)
		if paidErr != nil {
			return nil, paidErr
		}
		shouldActivate = !paidActive
	}
	var inviteMonthlyUnits sql.NullInt64
	if shouldActivate && finiteCreditPackage {
		inviteMonthlyUnits = sql.NullInt64{Int64: planCreditUnits, Valid: true}
	}
	if shouldActivate {
		if err := activateCommercialOfficialPlan(tx, uid, planSlug, startsAt); err != nil {
			return nil, err
		}
	}
	// A gift-only credit invite is a permission without a fixed term ("体验不设固定
	// 天数"): its allowance is the gift itself, not a timed package, so the
	// entitlement carries no expiry. Cloud worker credits keep the plan's derived
	// window, so a redemption still cannot hand out a machine that never expires.
	//
	// A public credit invite delivers one natural month from redemption. Its
	// point allowance and any included worker entitlement share that deadline.
	workerExpires := (*time.Time)(nil)
	if finiteCreditPackage {
		expiry := store.ModelCreditMonthlyBoundary(startsAt, 1)
		workerExpires = &expiry
	} else if durationDays != -1 {
		expiry := startsAt.AddDate(0, 0, durationDays)
		workerExpires = &expiry
	}
	entitlementExpires := workerExpires
	if inviteCreditUnits > 0 && !finiteCreditPackage {
		entitlementExpires = nil
	}
	// The snapshot rides on the entitlement row, not on the invite code: editing
	// the package afterwards must not rewrite what this redeemer was given. NULL
	// means "no snapshot", which stays the answer for every existing entitlement.
	var entitlementID int64
	if err := tx.QueryRow(`
		INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, state, starts_at, expires_at, invite_monthly_units)
		VALUES ($1, $2, 'invite', $3, 'active', $4, $5, $6)
		RETURNING id`, uid, planID, code, startsAt, entitlementExpires, inviteMonthlyUnits).Scan(&entitlementID); err != nil {
		return nil, fmt.Errorf("create commercial entitlement: %w", err)
	}
	modelBudgets := a.restrictedLegacyGrantBudgets(decodeModelBudgets(budgetsRaw), planSlug, activeLegacyPlan && inviteCreditUnits == 0)
	if monthlyBudget > 0 {
		modelBudgets["*"] = monthlyBudget
	}
	for model, amount := range modelBudgets {
		model = strings.TrimSpace(model)
		if model == "" || amount <= 0 {
			continue
		}
		var grantID int64
		if err := tx.QueryRow(`
			INSERT INTO commercial_quota_grants(uid, plan_id, invite_code_id, grant_type, model, amount_cny, reset_duration, effective_at, expires_at, source_ref, note)
			VALUES ($1, $2, $3, 'invite', $4, $5, '1M', $6, $7, $8, $9)
			RETURNING id`, uid, planID, inviteID, model, amount, startsAt, workerExpires, code, "invite "+code).Scan(&grantID); err != nil {
			return nil, fmt.Errorf("create invite quota grant: %w", err)
		}
		if _, err := tx.Exec(`
			INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
			VALUES ($1, $2, $3, 'grant', 'invite', $4, $5)`, uid, model, amount, grantID, planName); err != nil {
			return nil, fmt.Errorf("create invite quota ledger: %w", err)
		}
	}
	// A shared worker funded by an invite follows the invite's package, which can
	// be perpetual (duration -1): the credit carries that term so the create path
	// registers a lifecycle row with no deadline instead of inventing one.
	inviteExpiryMode := ""
	if cloudWorkerProfile == types.CloudWorkerPackedShared {
		inviteExpiryMode = types.CloudWorkerExpiryFollowPlan
	}
	// A credit invite provisions a credit environment: the worker it opens keeps
	// its files and history after the invite's window ends. That is true when the
	// invite hands out a gift and equally for a finite credit package with a
	// zero gift, even if a paid plan already owns the monthly allowance. A legacy
	// CNY/token invite carries neither and keeps the historical cleanup schedule.
	inviteRetainData := inviteCreditUnits > 0 || finiteCreditPackage
	for ordinal := 1; ordinal <= cloudWorkerCredits; ordinal++ {
		if _, err := tx.Exec(`
			INSERT INTO cloud_worker_credits(uid, entitlement_id, source_ref, expires_at, deployment_profile, billing_mode, retention_days, runtime_plan, expiry_mode, retain_data)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			ON CONFLICT (source_ref) DO NOTHING`, uid, entitlementID, fmt.Sprintf("invite:%d:%d", entitlementID, ordinal), workerExpires, cloudWorkerProfile, cloudWorkerBilling, retentionDays, cloudWorkerRuntimePlan, types.CloudWorkerExpiryModeOrDefault(inviteExpiryMode), inviteRetainData); err != nil {
			return nil, fmt.Errorf("create invite cloud worker credit: %w", err)
		}
	}
	// A redemption reopens or extends the paid window; keep existing cloud
	// workers on the same retention schedule instead of letting them expire
	// against the replaced package. GREATEST keeps a longer paid window, and a
	// perpetual invite opens the workers that follow the package instead of
	// leaving them on the previous package's date.
	// Keep the issued credit, but an old invite's dedicated profile must
	// not turn a shared package into an order for an existing ECS.
	extendWorkers := cloudWorkerCredits > 0
	if extendWorkers && cloudWorkerProfile != types.CloudWorkerPackedShared {
		planProfile, err := planCloudWorkerDeploymentProfile(tx, planID)
		if err != nil {
			return nil, err
		}
		extendWorkers = planProfile != types.CloudWorkerPackedShared
	}
	if extendWorkers {
		if err := extendCloudWorkerLifecyclesWithPaidPeriod(tx, uid, workerExpires, retentionDays, cloudWorkerProfile); err != nil {
			return nil, err
		}
	}
	// The tier activation above revoked whatever package this invite supersedes,
	// and the extension above only ever grows a window: on its own it keeps a
	// follow_plan worker on the revoked period, or hands it the term of a
	// token-only invite that buys no machine at all. Settle on what the
	// redemption actually left the account holding - the invite's own window, a
	// perpetual one, or nothing (the worker then expires now, keeps its retention
	// window and is synced before it is collected). Fixed terms and permanent
	// grants are left alone: they were sold independently of any package.
	if err := grantCommercialInviteModelCredit(context.Background(), tx, uid, code, inviteCreditUnits, startsAt); err != nil {
		return nil, fmt.Errorf("grant invite model credit: %w", err)
	}
	// The gift above and the snapshot on the entitlement are two different
	// buckets: the snapshot is what the package's term includes, the gift is the
	// operator's one-time extra, so paying out one never depends on the other.
	// Once both are written, book the term's first monthly issuance with the same
	// reconciler the order path uses and in this same transaction: a redemption
	// must not wait for the sweeper to show the allowance it was just given.
	// Gated on the snapshot, so legacy/unqualified redemptions never reach the
	// monthly ledger at all.
	if inviteMonthlyUnits.Valid {
		if _, _, err := reconcileModelCreditMonthlyPeriod(context.Background(), tx, uid, startsAt); err != nil {
			return nil, fmt.Errorf("reconcile invite model credit period: %w", err)
		}
	}
	if err := settleSharedCloudWorkerFollowPlanTerms(tx, uid, startsAt); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`UPDATE commercial_invite_codes SET redeemed_count = redeemed_count + 1 WHERE id = $1`, inviteID); err != nil {
		return nil, fmt.Errorf("update invite redemption count: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit invite redemption: %w", err)
	}
	return a.GetCommercialSummary(uid)
}

// activePaidCommercialEntitlement 报告用户当前是否持有付费/运营发放的生效套餐。
// 邀请码只在这个值为 false 时才会激活自己的档位：它不能撤销已付的 V2/V3。
func activePaidCommercialEntitlement(tx *sql.Tx, uid int64, now time.Time) (bool, error) {
	var active bool
	if err := tx.QueryRow(`
		SELECT EXISTS(
			SELECT 1 FROM commercial_entitlements
			WHERE uid = $1 AND state = 'active'
			  AND source IN ('order','admin','internal')
			  AND starts_at <= $2
			  AND (expires_at IS NULL OR expires_at > $2)
		)`, uid, now.UTC()).Scan(&active); err != nil {
		return false, fmt.Errorf("check active paid commercial entitlement: %w", err)
	}
	return active, nil
}

const commercialEntitlementColumns = `e.id, e.uid, e.plan_id, p.slug AS plan_slug, p.name AS plan_name,
	e.source, e.source_ref, e.state, e.starts_at, e.expires_at, e.created_at, e.updated_at,
	r.term_ends_at AS invite_monthly_expires_at`

const commercialEntitlementFrom = `commercial_entitlements e
	JOIN commercial_plans p ON p.id = e.plan_id
	LEFT JOIN commercial_invite_monthly_repairs r ON r.entitlement_id = e.id AND e.source = 'invite' AND e.expires_at IS NULL`

const commercialEntitlementSelect = "SELECT " + commercialEntitlementColumns + " FROM " + commercialEntitlementFrom

func scanCommercialEntitlement(rows *sql.Rows) (*types.CommercialEntitlement, error) {
	var item types.CommercialEntitlement
	var expiresAt, inviteMonthlyExpiresAt sql.NullTime
	if err := rows.Scan(
		&item.ID,
		&item.UID,
		&item.PlanID,
		&item.PlanSlug,
		&item.PlanName,
		&item.Source,
		&item.SourceRef,
		&item.State,
		&item.StartsAt,
		&expiresAt,
		&item.CreatedAt,
		&item.UpdatedAt,
		&inviteMonthlyExpiresAt,
	); err != nil {
		return nil, err
	}
	item.ExpiresAt = nullableTime(expiresAt)
	item.InviteMonthlyExpiresAt = nullableTime(inviteMonthlyExpiresAt)
	return &item, nil
}

func scanCommercialQuotaGrant(rows *sql.Rows) (*types.CommercialQuotaGrant, error) {
	var item types.CommercialQuotaGrant
	var expiresAt sql.NullTime
	if err := rows.Scan(
		&item.ID,
		&item.UID,
		&item.PlanID,
		&item.InviteCodeID,
		&item.GrantType,
		&item.SourceRef,
		&item.Model,
		&item.AmountCNY,
		&item.ResetDuration,
		&item.EffectiveAt,
		&expiresAt,
		&item.RevokedAt,
		&item.Note,
		&item.OperatorUID,
		&item.CreatedAt,
	); err != nil {
		return nil, err
	}
	item.ExpiresAt = nullableTime(expiresAt)
	return &item, nil
}

func scanCommercialLedgerEntry(rows *sql.Rows) (*types.CommercialLedgerEntry, error) {
	var item types.CommercialLedgerEntry
	if err := rows.Scan(
		&item.ID,
		&item.UID,
		&item.Model,
		&item.AmountCNY,
		&item.EntryType,
		&item.SourceType,
		&item.SourceID,
		&item.Note,
		&item.CreatedAt,
	); err != nil {
		return nil, err
	}
	return &item, nil
}

func (a *Adapter) GetCommercialSummary(uid int64) (*types.CommercialSummary, error) {
	plans, err := a.ListCommercialPlans(false)
	if err != nil {
		return nil, err
	}
	summary := &types.CommercialSummary{
		UID:           uid,
		Plans:         plans,
		TotalsByModel: map[string]float64{},
	}
	// The machine package is a different question from "which package governs
	// models": an invite can hand out a machine on a token-only plan, and a token
	// package can outrank the machine package. Callers get the answer that
	// actually decides whether a worker has a term.
	summary.CloudWorkerPackageTerm, err = a.GetSharedCloudWorkerPackageTerm(uid)
	if err != nil {
		return nil, err
	}
	entitlementRows, err := a.db.Query(commercialEntitlementSelect+`
		WHERE e.uid = $1 AND e.state = 'active' AND e.starts_at <= CURRENT_TIMESTAMP
		  AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
		ORDER BY e.expires_at NULLS LAST, e.id DESC`, uid)
	if err != nil {
		return nil, fmt.Errorf("list commercial entitlements: %w", err)
	}
	for entitlementRows.Next() {
		item, err := scanCommercialEntitlement(entitlementRows)
		if err != nil {
			entitlementRows.Close()
			return nil, fmt.Errorf("scan commercial entitlement: %w", err)
		}
		summary.Entitlements = append(summary.Entitlements, item)
	}
	if err := entitlementRows.Close(); err != nil {
		return nil, err
	}

	grantRows, err := a.db.Query(`
		SELECT g.id, g.uid, COALESCE(g.plan_id, 0), COALESCE(g.invite_code_id, 0), g.grant_type, g.source_ref, g.model, g.amount_cny,
		       g.reset_duration, g.effective_at, g.expires_at, g.revoked_at, g.note, COALESCE(g.operator_uid, 0), g.created_at
		FROM commercial_quota_grants g
		WHERE g.uid = $1
		  AND g.effective_at <= CURRENT_TIMESTAMP
		  AND g.revoked_at IS NULL
		  AND (g.expires_at IS NULL OR g.expires_at > CURRENT_TIMESTAMP)
		  -- Package grants cannot outlive their own entitlement. Match source/ref,
		  -- not just plan: another purchase of the same plan must not revive them.
		  AND (g.grant_type NOT IN ('order','invite','operator_plan','trial','free','legacy') OR EXISTS (
		      SELECT 1 FROM commercial_entitlements e
		      WHERE e.uid = g.uid AND e.plan_id = g.plan_id
		        AND e.source = CASE WHEN g.grant_type = 'operator_plan' THEN 'operator' ELSE g.grant_type END
		        AND (e.source_ref = g.source_ref OR (
		            -- Historical baseline supplements used a separate grant ref.
		            -- Only their original baseline lifetime can authorize them;
		            -- an explicitly revoked original reference always wins.
		            NOT EXISTS (SELECT 1 FROM commercial_entitlements original
		                WHERE original.uid = g.uid AND original.plan_id = g.plan_id
		                  AND original.source = e.source AND original.source_ref = g.source_ref)
		            AND ((g.grant_type = 'free' AND g.source_ref = 'catsco-free-v2'
		                  AND e.source_ref = 'catsco-free-v1' AND g.effective_at >= e.starts_at
		                  AND g.expires_at IS NOT DISTINCT FROM e.expires_at
		                  AND EXISTS (SELECT 1 FROM commercial_plans p WHERE p.id = g.plan_id AND p.slug = 'catsco-free'))
		              OR (g.grant_type = 'legacy' AND e.source_ref = 'relay-quota-migration-v1'
		                  AND g.effective_at = e.starts_at
		                  AND g.expires_at IS NOT DISTINCT FROM e.expires_at
		                  AND EXISTS (SELECT 1 FROM commercial_plans p WHERE p.id = g.plan_id AND p.slug = 'catsco-legacy-custom')))
		        ))
		        AND e.state = 'active' AND e.starts_at <= CURRENT_TIMESTAMP
		        AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
		  ))
		ORDER BY g.created_at DESC`, uid)
	if err != nil {
		return nil, fmt.Errorf("list commercial quota grants: %w", err)
	}
	for grantRows.Next() {
		item, err := scanCommercialQuotaGrant(grantRows)
		if err != nil {
			grantRows.Close()
			return nil, fmt.Errorf("scan commercial quota grant: %w", err)
		}
		summary.Grants = append(summary.Grants, item)
		signedAmount := commercialQuotaGrantSignedAmount(item)
		summary.TotalsByModel[item.Model] += signedAmount
		summary.TotalCNY += signedAmount
	}
	if err := grantRows.Close(); err != nil {
		return nil, err
	}

	var tokenQuota int64
	var tokenQuotaDuration string
	err = a.db.QueryRow(`
		SELECT q.token_quota, q.reset_duration
		FROM commercial_entitlements e
		JOIN commercial_plan_token_quotas q ON q.plan_id = e.plan_id
		WHERE e.uid = $1 AND e.state = 'active'
		  AND e.starts_at <= CURRENT_TIMESTAMP
		  AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
		  AND q.token_quota > 0
		ORDER BY q.token_quota DESC, e.expires_at DESC NULLS LAST, e.id DESC
		LIMIT 1`, uid).Scan(&tokenQuota, &tokenQuotaDuration)
	if err != nil && err != sql.ErrNoRows {
		return nil, fmt.Errorf("load commercial token quota: %w", err)
	}
	summary.TokenQuota = tokenQuota
	summary.TokenQuotaDuration = tokenQuotaDuration

	ledgerRows, err := a.db.Query(`
		SELECT id, uid, model, amount_cny, entry_type, source_type, COALESCE(source_id, 0), note, created_at
		FROM commercial_quota_ledger
		WHERE uid = $1
		ORDER BY created_at DESC, id DESC
		LIMIT 20`, uid)
	if err != nil {
		return nil, fmt.Errorf("list commercial quota ledger: %w", err)
	}
	for ledgerRows.Next() {
		item, err := scanCommercialLedgerEntry(ledgerRows)
		if err != nil {
			ledgerRows.Close()
			return nil, fmt.Errorf("scan commercial quota ledger: %w", err)
		}
		summary.Ledger = append(summary.Ledger, item)
	}
	if err := ledgerRows.Close(); err != nil {
		return nil, err
	}
	return summary, nil
}
