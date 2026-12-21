package postgres

import (
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestPostgresSharedGuard(t *testing.T) {
	db := commercialPolicyTestDB(t)
	owner := createGLM53MigrationUser(t, db, "shared-guard")
	now := pgMicro(time.Now().UTC())
	plan := seedMachinePlan(t, db, machinePlanFixture{Slug: "guard-machine", Included: true, DurationDays: 30})
	seedMachineInviteCode(t, db, "GUARD-TOKENS", plan, 0)
	seedMachineEntitlement(t, db, owner, plan, "invite", "GUARD-TOKENS", "active", now.Add(-time.Hour), nil)
	if term, err := db.GetSharedCloudWorkerPackageTerm(owner); err != nil || term != nil {
		t.Fatalf("model-only gift inherited machine inclusion: %+v %v", term, err)
	}
	const tenant = "bot-guard"
	_, id := seedSharedLifecycleWorker(t, db, owner, tenant, "legacy", &now, nil, "active", "")
	item := types.CloudWorkerLifecycle{ID: id, OwnerUID: owner, TenantName: tenant, PackageExpiresAt: now}
	check := func(hold bool) {
		t.Helper()
		if err := db.CheckSharedWorkerRenewal(item); (err != nil) != hold {
			t.Fatalf("want hold=%t: %v", hold, err)
		}
	}
	record := func(name, status, message string) {
		t.Helper()
		if err := db.RecordCommercialAutoRenewRun(&types.CommercialAutoRenewRun{
			UID: owner, Action: "worker_renew", Status: status, Message: message,
			OperationID: "renew-worker-" + name, NewExpiry: &now,
		}); err != nil {
			t.Fatal(err)
		}
	}
	check(false)
	record("other", "failed", "")
	check(false)
	record(tenant, "failed", "")
	record(tenant, "applied", "原机器期限无需重复同步")
	record(tenant, "unchanged", "")
	check(true)
	record(tenant, "applied", "synced")
	check(false)
	item.PackageExpiresAt = now.Add(time.Second)
	check(true)
}
