package server

import (
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

// legacyModelSummaryReader supplies only currently effective, unrevoked grants
// and token entitlements. Never infer legacy access from credit identity or from
// the mere presence of an active (possibly credit-only) package.
type legacyModelSummaryReader interface {
	GetCommercialSummary(int64) (*types.CommercialSummary, error)
}

func legacyQuotaModelAllowed(summary *types.CommercialSummary, modelID string) bool {
	if model := types.RestrictedLegacyModel(modelID); model != "" {
		return restrictedLegacyQuota(summary, model, time.Now()) > 0
	}
	if summary == nil || isRetiredCatalogModel(modelID) {
		return false
	}
	target := normalizeRelayModelName(resolveLegacyCatalogModelID(modelID))
	if target == "" {
		return false
	}
	// Free signup baselines do not turn a credit account into a legacy account.
	// Keep purchased, migrated and independently granted legacy quotas intact.
	totals := summary.TotalsByModel
	if len(summary.Grants) > 0 {
		totals = make(map[string]float64)
		for _, grant := range summary.Grants {
			if grant != nil && grant.GrantType != "free" {
				amount := grant.AmountCNY
				if grant.GrantType == "adjustment_debit" {
					amount = -amount
				}
				totals[grant.Model] += amount
			}
		}
	}
	hasQuota := false
	for _, amount := range totals {
		hasQuota = hasQuota || amount > 0
	}
	if target == normalizeRelayModelName(deepSeekPublicModelID) && (hasQuota || summary.TokenQuota > 0) {
		return true
	}
	for candidate, amount := range totals {
		if amount <= 0 || isRetiredCatalogModel(candidate) {
			continue
		}
		if candidate == "*" || normalizeRelayModelName(resolveLegacyCatalogModelID(candidate)) == target {
			return true
		}
	}
	return false
}

// legacyModelsForSummary is shared by the peer protocol, owner catalog and
// selection validation. Enumerate the website catalog so aliases and retired
// models follow exactly the same public model names. Always return [] not null.
func legacyModelsForSummary(summary *types.CommercialSummary) []string {
	models := make([]string, 0)
	for _, item := range botModelCatalog {
		if legacyQuotaModelAllowed(summary, item.ID) {
			models = append(models, item.ID)
		}
	}
	return models
}

func readLegacyModelSummary(source interface{}, uid int64) (*types.CommercialSummary, error) {
	if reader, ok := source.(legacyModelSummaryReader); ok && reader != nil {
		return reader.GetCommercialSummary(uid)
	}
	return nil, nil
}

// restrictedLegacyQuota verifies a live package and its explicit model grant.
func restrictedLegacyQuota(summary *types.CommercialSummary, model string, now time.Time) float64 {
	model = types.RestrictedLegacyModel(model)
	if model == "" || summary == nil {
		return 0
	}
	if model == types.MiniMaxM4 {
		uid, err := strconv.ParseInt(strings.TrimSpace(os.Getenv("CATSCO_MINIMAX_M4_PILOT_UID")), 10, 64)
		if err != nil || uid <= 0 || summary.UID != uid || !relayAdminConfigFromEnv().allows(uid) {
			return 0
		}
		// The pilot uses the qualifying package's existing shared quota.
		model = "MiniMax-M3"
	}
	if summary.TotalsByModel[model] <= 0 {
		return 0
	}
	plans := make(map[int64]string)
	for _, plan := range summary.Plans {
		if plan != nil && plan.State == 0 && plan.ModelCreditUnits == 0 && types.GPT62SolLegacyPlan(plan.Slug) && plan.ModelBudgets[model] > 0 {
			plans[plan.ID] = plan.Slug
		}
	}
	var amount float64
	for _, grant := range summary.Grants {
		if grant == nil || grant.Model != model || grant.AmountCNY <= 0 || grant.RevokedAt != nil ||
			grant.EffectiveAt.After(now) || grant.ExpiresAt != nil && !grant.ExpiresAt.After(now) || plans[grant.PlanID] == "" {
			continue
		}
		source := grant.GrantType
		switch source {
		case "order", "invite":
		case "operator_plan":
			source = "operator"
		default:
			continue
		}
		for _, ent := range summary.Entitlements {
			if ent != nil && ent.PlanID == grant.PlanID && ent.PlanSlug == plans[grant.PlanID] && ent.Source == source &&
				ent.SourceRef == grant.SourceRef && ent.State == "active" && !ent.StartsAt.After(now) &&
				(ent.ExpiresAt == nil || ent.ExpiresAt.After(now)) {
				amount += grant.AmountCNY
				break
			}
		}
	}
	return min(amount, summary.TotalsByModel[model])
}
