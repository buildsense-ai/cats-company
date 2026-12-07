package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestPostgresGPT62ReconcileRestoresPreviouslyGrantedFutureTerm(t *testing.T) {
	db := commercialPolicyTestDB(t)
	planID := seedGLM53MigrationPlan(t, db, "catsco-pro", "Pro", `{"gpt-6.1-sol":6,"gpt-6.2-sol":6}`)
	uid := createGLM53MigrationUser(t, db, "gpt62-future-term")
	start := time.Now().UTC().Truncate(time.Second).Add(24 * time.Hour)
	end := start.Add(30 * 24 * time.Hour)
	for _, ref := range []string{"restore", "never-granted", "revoked-entitlement"} {
		if _, err := db.db.Exec(`INSERT INTO commercial_entitlements(uid,plan_id,source,source_ref,state,starts_at,expires_at)
			VALUES($1,$2,'operator',$3,'active',$4,$5)`, uid, planID, ref, start, end); err != nil {
			t.Fatal(err)
		}
		if _, err := db.db.Exec(`INSERT INTO commercial_quota_grants(uid,plan_id,grant_type,model,amount_cny,effective_at,expires_at,source_ref)
			VALUES($1,$2,'operator_plan','gpt-6.1-sol',CASE WHEN $3::text='never-granted' THEN 12 ELSE 6 END,$4,$5,$3)`, uid, planID, ref, start, end); err != nil {
			t.Fatal(err)
		}
		if ref != "never-granted" {
			if _, err := db.db.Exec(`INSERT INTO commercial_quota_grants(uid,plan_id,grant_type,model,amount_cny,effective_at,expires_at,source_ref)
				VALUES($1,$2,'operator_plan','gpt-6.2-sol',6,$4,$5,$3)`, uid, planID, ref, start, end); err != nil {
				t.Fatal(err)
			}
		}
	}

	ctx := context.Background()
	public := []string{"gpt-6.1-sol"}
	if err := db.ReconcileCommercialPlanModelsWithInternal(ctx, public, nil, true); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`UPDATE commercial_entitlements SET state='revoked' WHERE uid=$1 AND source_ref='revoked-entitlement'`, uid); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := db.ReconcileCommercialPlanModelsWithInternal(ctx, public, []string{types.GPT62Sol}, true); err != nil {
			t.Fatal(err)
		}
	}

	var restored, otherGPT, matchedTerm, ledgerGrants int
	var total float64
	if err := db.db.QueryRow(`SELECT count(*) FILTER (WHERE source_ref='restore' AND model='gpt-6.2-sol'),
		count(*) FILTER (WHERE source_ref<>'restore' AND model='gpt-6.2-sol'),
		count(*) FILTER (WHERE source_ref='restore' AND effective_at=$2 AND expires_at=$3),
		sum(amount_cny) FILTER (WHERE source_ref='restore')
		FROM commercial_quota_grants WHERE uid=$1 AND revoked_at IS NULL`, uid, start, end).Scan(&restored, &otherGPT, &matchedTerm, &total); err != nil {
		t.Fatal(err)
	}
	if err := db.db.QueryRow(`SELECT count(*) FROM commercial_quota_ledger
		WHERE uid=$1 AND model='gpt-6.2-sol' AND source_type='plan_model_reconcile' AND entry_type='grant'`, uid).Scan(&ledgerGrants); err != nil {
		t.Fatal(err)
	}
	if restored != 1 || otherGPT != 0 || matchedTerm != 2 || total != 12 || ledgerGrants != 1 {
		t.Fatalf("restored=%d other=%d matchedTerm=%d total=%v ledgerGrants=%d", restored, otherGPT, matchedTerm, total, ledgerGrants)
	}
	summary, err := db.GetCommercialSummary(uid)
	if err != nil {
		t.Fatal(err)
	}
	if summary.TotalsByModel[types.GPT62Sol] != 0 {
		t.Fatal("future grant became effective early")
	}
}
