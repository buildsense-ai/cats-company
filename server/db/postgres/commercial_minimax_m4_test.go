package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestPostgresMiniMaxM4LegacyPlanReconcile(t *testing.T) {
	db := commercialPolicyTestDB(t)
	now := time.Now().UTC().Truncate(time.Second)
	type packageTerm struct {
		uid, plan int64
		ref string
		start, end time.Time
		allowed bool
	}
	var terms []packageTerm
	for _, slug := range []string{"catsco-personal", "catsco-pro", "catsco-internal-all-models-50k", "catsco-pro-v2"} {
		plan := seedGLM53MigrationPlan(t, db, slug, slug, `{"MiniMax-M3":12000}`)
		uid := createGLM53MigrationUser(t, db, slug)
		for _, future := range []bool{false, true} {
			ref, start := "current", now.Add(-time.Hour)
			if future {
				ref, start = "scheduled", now.Add(time.Hour)
			}
			end := start.Add(2 * time.Hour)
			if _, err := db.db.Exec(`INSERT INTO commercial_entitlements(uid,plan_id,source,source_ref,state,starts_at,expires_at)
				VALUES($1,$2,'operator',$3,'active',$4,$5)`, uid, plan, ref, start, end); err != nil {
				t.Fatal(err)
			}
			if _, err := db.db.Exec(`INSERT INTO commercial_quota_grants(uid,plan_id,grant_type,model,amount_cny,effective_at,expires_at,source_ref)
				VALUES($1,$2,'operator_plan','MiniMax-M3',12000,$4,$5,$3)`, uid, plan, ref, start, end); err != nil {
				t.Fatal(err)
			}
			terms = append(terms, packageTerm{uid, plan, ref, start, end, slug != "catsco-pro-v2"})
		}
	}
	ctx := context.Background()
	for range 2 {
		if err := db.ReconcileCommercialPlanModelsWithInternal(ctx, []string{"MiniMax-M3"}, []string{types.MiniMaxM4, types.GPT62Sol}, true); err != nil {
			t.Fatal(err)
		}
	}
	for _, term := range terms {
		var amount float64
		var m4, gpt, wrongTerm int
		if err := db.db.QueryRow(`SELECT SUM(amount_cny), count(*) FILTER (WHERE model=$4), count(*) FILTER (WHERE model=$5),
			count(*) FILTER (WHERE effective_at<>$6 OR expires_at IS DISTINCT FROM $7)
			FROM commercial_quota_grants WHERE uid=$1 AND plan_id=$2 AND source_ref=$3 AND revoked_at IS NULL`,
			term.uid, term.plan, term.ref, types.MiniMaxM4, types.GPT62Sol, term.start, term.end).Scan(&amount, &m4, &gpt, &wrongTerm); err != nil {
			t.Fatal(err)
		}
		if amount != 12000 || wrongTerm != 0 || (m4 == 1) != term.allowed || m4 > 1 || (term.ref == "scheduled" && gpt != 0) {
			t.Fatalf("term=%+v amount=%v m4=%d gpt=%d wrongTerm=%d", term, amount, m4, gpt, wrongTerm)
		}
	}
	if err := db.ReconcileCommercialPlanModelsWithInternal(ctx, []string{"MiniMax-M3", types.MiniMaxM4}, nil, true); err != nil {
		t.Fatal(err)
	}
	var exposed int
	if err := db.db.QueryRow(`SELECT count(*) FROM commercial_quota_grants WHERE model=$1 AND revoked_at IS NULL`, types.MiniMaxM4).Scan(&exposed); err != nil || exposed != 0 {
		t.Fatalf("public misclassification left %d grants: %v", exposed, err)
	}
}
