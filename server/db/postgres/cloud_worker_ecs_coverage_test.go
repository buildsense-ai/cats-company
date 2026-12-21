package postgres

import (
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func seedECSPlan(t *testing.T, db *Adapter, owner int64, expiry time.Time) int64 {
	t.Helper()
	plan := seedGLM53MigrationPlan(t, db, "ecs-legacy", "Legacy ECS", `{}`)
	if _, err := db.db.Exec(`UPDATE commercial_plans SET cloud_worker_included=true,cloud_worker_deployment_profile='private_nat' WHERE id=$1`, plan); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`INSERT INTO commercial_entitlements(uid,plan_id,source,source_ref,state,starts_at,expires_at) VALUES ($1,$2,'operator','ecs-coverage','active',now()-interval '1 day',$3)`, owner, plan, expiry); err != nil {
		t.Fatal(err)
	}
	return plan
}

func TestECSCoverage(t *testing.T) {
	db := commercialPolicyTestDB(t)
	owner := createGLM53MigrationUser(t, db, "coverage-owner")
	expiry := pgMicro(time.Now().Add(10 * 24 * time.Hour))
	worker, id := seedSharedLifecycleWorker(t, db, owner, "coverage-ecs", "legacy", &expiry, nil, "active", "")
	if err := db.SetCloudWorkerDeployment(worker, types.CloudWorkerDeployment{Profile: types.CloudWorkerPublicIP}); err != nil {
		t.Fatal(err)
	}
	shared, _ := seedSharedLifecycleWorker(t, db, owner, "coverage-container", "follow_plan", &expiry, nil, "active", "")
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.db.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want string) {
		t.Helper()
		rows, err := db.ListCloudWorkerAdminRecords()
		if err != nil {
			t.Fatal(err)
		}
		found := 0
		for _, r := range rows {
			if r.WorkerUID == shared {
				found++
				if r.ECSCoverageWarning != "" {
					t.Fatal("shared worker has ECS warning")
				}
			}
			if r.WorkerUID == worker {
				found++
				if (want == "" && r.ECSCoverageWarning != "") || !strings.Contains(r.ECSCoverageWarning, want) {
					t.Fatalf("warning %q, want %q", r.ECSCoverageWarning, want)
				}
			}
		}
		if found != 2 {
			t.Fatalf("roster rows %d", found)
		}
	}
	check("")
	exec(`INSERT INTO commercial_auto_renew_configs(uid,enabled) VALUES($1,true)`, owner)
	check("没有可续")
	plan := seedECSPlan(t, db, owner, expiry)
	check("") // A NAT plan can renew a legacy public-IP worker.
	exec(`UPDATE commercial_entitlements SET expires_at=now()+interval '30 days' WHERE plan_id=$1`, plan)
	check("窗口")
	exec(`UPDATE commercial_plans SET cloud_worker_included=false WHERE id=$1`, plan)
	check("没有可续")
	exec(`UPDATE commercial_entitlements SET expires_at=NULL WHERE plan_id=$1`, plan)
	check("没有可续") // A permanent model plan does not buy a machine.
	packed := createUserReferralWorkerPaidPlan(t, db)
	exec(`INSERT INTO commercial_entitlements(uid,plan_id,source,source_ref,state,starts_at,expires_at) VALUES($1,$2,'operator','packed','active',now(),$3)`, owner, packed, expiry)
	check("共享容器套餐")
	exec(`UPDATE commercial_auto_renew_configs SET enabled=false WHERE uid=$1`, owner)
	check("共享容器套餐")
	exec(`UPDATE commercial_entitlements SET source='invite', expires_at=NULL WHERE plan_id=$1`, packed)
	check("") // model-only invite
	exec(`INSERT INTO cloud_worker_credits(uid,worker_uid,source_ref,entitlement_id,state,deployment_profile,expires_at) SELECT uid,$2,'mixed-credit',id,'consumed','private_nat',$3 FROM commercial_entitlements WHERE plan_id=$1`, packed, worker, expiry)
	check("共享容器套餐")
	exec(`UPDATE cloud_worker_lifecycles SET provider_auto_renew=true WHERE id=$1`, id)
	check("")
	exec(`UPDATE cloud_worker_lifecycles SET provider_auto_renew=false,ecs_policy='monthly' WHERE id=$1`, id)
	check("")
	exec(`UPDATE commercial_auto_renew_configs SET enabled=true WHERE uid=$1`, owner)
	exec(`UPDATE cloud_worker_lifecycles SET ecs_policy='off' WHERE id=$1`, id)
	check("关闭平台续费")
	exec(`UPDATE cloud_worker_lifecycles SET ecs_policy='package',forced_cleanup=true WHERE id=$1`, id)
	check("")
}
