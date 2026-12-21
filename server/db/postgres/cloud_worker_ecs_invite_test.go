package postgres

import (
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestECSInviteTarget(t *testing.T) {
	db := commercialPolicyTestDB(t)
	for _, profile := range []string{types.CloudWorkerPackedShared, types.CloudWorkerPrivateNAT} {
		t.Run(profile, func(t *testing.T) {
			owner := createGLM53MigrationUser(t, db, "owner-"+profile)
			expiry := pgMicro(time.Now().Add(24 * time.Hour))
			name := "ecs-" + profile
			worker, id := seedSharedLifecycleWorker(t, db, owner, name, "legacy", &expiry, nil, "active", "")
			if err := db.SetCloudWorkerDeployment(worker, types.CloudWorkerDeployment{Profile: types.CloudWorkerPublicIP}); err != nil {
				t.Fatal(err)
			}
			plan := seedCreditInvitePlan(t, db, "invite-"+profile, 30, 3, 1)
			if _, err := db.db.Exec(`UPDATE commercial_plans SET cloud_worker_included=true,cloud_worker_deployment_profile=$2 WHERE id=$1`, plan, profile); err != nil {
				t.Fatal(err)
			}
			code := "invite-" + profile
			if _, err := db.CreateCommercialInviteCode(&types.CommercialInviteCode{Code: code, PlanID: plan, MaxRedemptions: 1, CloudWorkerCredits: 1, CloudWorkerProfile: types.CloudWorkerPrivateNAT, ModelCreditUnits: creditInviteGiftUnits}); err != nil {
				t.Fatal(err)
			}
			if _, err := db.RedeemCommercialInvite(owner, code); err != nil {
				t.Fatal(err)
			}
			var end time.Time
			if err := db.db.QueryRow(`SELECT expires_at FROM cloud_worker_credits WHERE uid=$1 AND deployment_profile='private_nat'`, owner).Scan(&end); err != nil {
				t.Fatal(err)
			}
			state, err := db.ECSState(id)
			if err != nil {
				t.Fatal(err)
			}
			if profile == types.CloudWorkerPackedShared {
				if state.Target != nil {
					t.Fatal("shared plan wrote ECS target")
				}
				return
			}
			if state.Target == nil || !state.Target.Equal(end) {
				t.Fatalf("lost dedicated invite target: %+v", state)
			}
			l, err := db.GetCloudWorkerBillingLifecycle(name)
			if err != nil {
				t.Fatal(err)
			}
			p := types.ECSProbe{Instance: "i-invite", Expires: expiry, Auto: new(bool)}
			if err = db.SaveECS(*l, p); err != nil {
				t.Fatal(err)
			}
			if err = db.ClaimECS(*l, "package", p); err != nil {
				t.Fatal(err)
			}
		})
	}
}
