package postgres

import (
	"fmt"
	"github.com/openchat/openchat/server/store/types"
)

func (a *Adapter) ECSState(id int64) (s types.ECSRenewal, err error) {
	err = a.db.QueryRow(`SELECT ecs_policy,provider_expires_at,provider_checked_at,provider_auto_renew,renewal_warning,ecs_target,ecs_pending,ecs_instance,forced_cleanup FROM cloud_worker_lifecycles WHERE id=$1`, id).Scan(&s.Policy, &s.Expires, &s.Checked, &s.Auto, &s.Warning, &s.Target, &s.Pending, &s.Instance, &s.Forced)
	return
}

// All mutations check identity, deployment and the expiry observed before I/O.
const ecsIdentity = ` l.id=$1 AND l.worker_uid=$2 AND l.owner_uid=$3 AND l.tenant_name=$4 `
const ecsManaged = ` l.billing_mode='month' AND NOT l.forced_cleanup AND NOT l.sync_pending AND NOT l.conversion_pending AND l.billing_action=''
 AND l.state IN ('active','delete_pending','delete_failed')
 AND EXISTS (SELECT FROM bot_config b WHERE b.user_id=l.worker_uid AND b.tenant_name=l.tenant_name AND COALESCE(NULLIF(b.cloud_deployment->>'profile',''),'private_nat') IN ('private_nat','public_ip'))
 AND NOT EXISTS (SELECT FROM cloud_worker_bindings b WHERE b.worker_uid=l.worker_uid AND (b.management_mode='manual_import' OR b.lifecycle_mode='external'))`

// Orders, policy changes and term reconciliation still require a dated snapshot.
const ecsEligible = ecsIdentity + ` AND l.package_expires_at=$5 AND ` + ecsManaged
const ecsOpen = ecsManaged + ` AND l.package_expires_at IS NULL AND l.delete_after IS NULL AND l.state='active'
 AND EXISTS (SELECT FROM bot_config b WHERE b.user_id=l.worker_uid AND b.owner_id=l.owner_uid)
 AND NOT EXISTS (SELECT FROM cloud_worker_bindings b WHERE (b.tenant_name=l.tenant_name OR b.instance_id=NULLIF(l.ecs_instance,''))
 AND (b.management_mode='manual_import' OR b.lifecycle_mode='external'))`

// Reject stale/manual imports before invoking the script, and again on write.
func (a *Adapter) CheckOpenECS(l types.CloudWorkerLifecycle) error {
	var id int64
	return a.db.QueryRow(`SELECT id FROM cloud_worker_lifecycles l WHERE `+ecsIdentity+` AND `+ecsOpen, l.ID, l.WorkerUID, l.OwnerUID, l.TenantName).Scan(&id)
}

func (a *Adapter) ecsChange(l types.CloudWorkerLifecycle, q string, extra ...any) error {
	args := []any{l.ID, l.WorkerUID, l.OwnerUID, l.TenantName}
	if !l.PackageExpiresAt.IsZero() {
		args = append(args, l.PackageExpiresAt)
	}
	r, err := a.db.Exec(q, append(args, extra...)...)
	if err != nil {
		return err
	}
	n, err := r.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return fmt.Errorf("ECS lifecycle changed or unavailable")
	}
	return nil
}

// Keep the last confirmed timestamp and outstanding order warning intact.
func (a *Adapter) RecordECSProbeFailure(l types.CloudWorkerLifecycle) error {
	if l.PackageExpiresAt.IsZero() {
		return a.ecsChange(l, `UPDATE cloud_worker_lifecycles l SET renewal_warning=concat_ws('；',
 CASE WHEN ecs_pending IS NOT NULL THEN '续费结果待核验，禁止重复下单' END,
 CASE WHEN ecs_target IS NOT NULL THEN '套餐目标待复核' END,'云端核验失败，请核对实例及期限') WHERE `+ecsIdentity+` AND `+ecsOpen)
	}
	return a.ecsChange(l, `UPDATE cloud_worker_lifecycles l SET renewal_warning=CASE WHEN ecs_pending IS NOT NULL THEN '续费结果待核验，禁止重复下单' ELSE '云端核验失败，暂停自动回收，请核对实例及期限' END WHERE `+ecsEligible)
}

func (a *Adapter) SetECSPolicy(l types.CloudWorkerLifecycle, policy string) error {
	if l.PackageExpiresAt.IsZero() {
		return fmt.Errorf("cannot change ECS policy without a platform expiry")
	}
	return a.ecsChange(l, `WITH changed AS (UPDATE cloud_worker_lifecycles l SET ecs_policy=$6,ecs_target=CASE WHEN ecs_policy=$6 THEN ecs_target END,updated_at=now() WHERE `+ecsEligible+` AND ($6<>'monthly' OR (ecs_pending IS NULL AND provider_auto_renew=false AND provider_checked_at>now()-interval '2 minutes' AND provider_expires_at=$5 AND $5>now())) RETURNING id)
 INSERT INTO cloud_worker_ecs_events(lifecycle_id,owner_uid,action,previous_expiry) SELECT id,$3,'policy:'||$6,$5 FROM changed`, policy)
}
func (a *Adapter) ClaimECS(l types.CloudWorkerLifecycle, source string, p types.ECSProbe) error {
	if l.PackageExpiresAt.IsZero() {
		return fmt.Errorf("cannot claim ECS without a platform expiry")
	}
	return a.ecsChange(l, `WITH claimed AS (UPDATE cloud_worker_lifecycles l SET ecs_pending=$5,renewal_warning='续费结果待核验，禁止重复下单',updated_at=now()
 WHERE `+ecsEligible+` AND ecs_pending IS NULL AND provider_expires_at=$5 AND ecs_instance=$7 AND NOT provider_auto_renew AND provider_checked_at>now()-interval '2 minutes'
 AND ($6='manual' OR ($6=ecs_policy AND (($6='monthly' AND $5>now() AND $5<=now()+interval '7 days') OR ($6='package' AND ecs_target>$5 AND ecs_target>now()
 -- A later shared-plan callback must not spend a stale or revoked ECS target.
 AND EXISTS (SELECT FROM commercial_entitlements ce JOIN commercial_plans cp ON cp.id=ce.plan_id
             WHERE ce.uid=l.owner_uid AND ce.state='active' AND cp.cloud_worker_deployment_profile IN ('private_nat','public_ip')
             AND ((ce.source NOT IN ('invite','free','legacy') AND ce.expires_at=l.ecs_target AND cp.cloud_worker_included)
               OR (ce.source='invite' AND EXISTS (SELECT FROM cloud_worker_credits cc
                   WHERE cc.entitlement_id=ce.id AND cc.uid=ce.uid AND cc.expires_at=l.ecs_target
                   AND cc.deployment_profile IN ('private_nat','public_ip') AND cc.state IN ('available','reserved','consumed')))))
 AND NOT EXISTS (SELECT FROM cloud_worker_ecs_events e WHERE e.lifecycle_id=l.id AND e.action='charge:package' AND e.new_expiry=l.ecs_target))))) RETURNING id,ecs_target)
 INSERT INTO cloud_worker_ecs_events(lifecycle_id,owner_uid,action,previous_expiry,new_expiry) SELECT id,$3,'charge:'||$6,$5,CASE WHEN $6='package' THEN ecs_target END FROM claimed`, source, p.Instance)
}
func (a *Adapter) SaveECS(l types.CloudWorkerLifecycle, p types.ECSProbe) error {
	if l.PackageExpiresAt.IsZero() {
		// Provider observations are not a platform term or an order receipt.
		return a.ecsChange(l, `WITH saved AS (UPDATE cloud_worker_lifecycles l SET
 provider_expires_at=$5,provider_checked_at=now(),provider_auto_renew=$6,ecs_instance=$7,
 renewal_warning=concat_ws('；',
 CASE WHEN ecs_pending IS NOT NULL THEN '续费结果待核验，禁止重复下单' END,
 CASE WHEN ecs_target IS NOT NULL THEN '套餐目标待复核' END,
 CASE WHEN $6 THEN '厂商已开启自动续费' END,
 CASE WHEN $5::timestamptz<=now() THEN '云端已到期，请人工复核'
      WHEN $5::timestamptz<=now()+interval '7 days' THEN '云端即将到期，请人工复核' END)
 WHERE `+ecsIdentity+` AND `+ecsOpen+` AND (ecs_instance='' OR ecs_instance=$7) AND (provider_expires_at IS NULL OR provider_expires_at<=$5)
 AND NOT EXISTS (SELECT FROM cloud_worker_bindings b WHERE b.instance_id=$7 AND (b.management_mode='manual_import' OR b.lifecycle_mode='external')) RETURNING id)
 INSERT INTO cloud_worker_ecs_events(lifecycle_id,owner_uid,action,new_expiry) SELECT id,$3,'checked',$5 FROM saved`, p.Expires, *p.Auto, p.Instance)
	}
	// Never release the charge fence on a timeout or an unchanged provider clock.
	return a.ecsChange(l, `WITH saved AS (UPDATE cloud_worker_lifecycles l SET provider_expires_at=$6,provider_checked_at=now(),provider_auto_renew=$7,ecs_instance=$8,
 renewal_warning=CASE WHEN ecs_pending>=$6 THEN '续费结果待核验，禁止重复下单' WHEN $7 THEN '厂商已开启自动续费，平台暂停下单' WHEN $6<$5 THEN '云端期限短于平台，请复核' WHEN ecs_policy='monthly' AND $6<=now() THEN '单机月续已到期，暂停回收，请核对订单' WHEN ecs_target>$6 THEN '套餐目标尚未覆盖，请复核' ELSE '' END,
 ecs_pending=CASE WHEN ecs_pending>=$6 THEN ecs_pending END,
 ecs_target=CASE WHEN ecs_target>$6 THEN ecs_target END,
 package_expires_at=GREATEST($5,$6::timestamptz),
 delete_after=CASE WHEN $6<=$5 THEN delete_after WHEN retain_data THEN NULL ELSE $6::timestamptz + (CASE WHEN retention_days>0 THEN retention_days ELSE 15 END * interval '1 day') END,
 state=CASE WHEN $6>$5 AND $6>now() THEN 'active' ELSE state END,
 archived_at=CASE WHEN $6>$5 AND $6>now() THEN NULL ELSE archived_at END,
 delete_started_at=CASE WHEN $6>$5 THEN NULL ELSE delete_started_at END,
 last_error=CASE WHEN $6>$5 THEN '' ELSE last_error END, updated_at=CASE WHEN $6>$5 THEN now() ELSE updated_at END
 WHERE `+ecsEligible+` AND (ecs_instance='' OR ecs_instance=$8) AND (provider_expires_at IS NULL OR provider_expires_at<=$6) RETURNING id)
 INSERT INTO cloud_worker_ecs_events(lifecycle_id,owner_uid,action,previous_expiry,new_expiry) SELECT id,$3,CASE WHEN $6>$5 THEN 'reconciled' ELSE 'checked' END,$5,$6 FROM saved`, p.Expires, *p.Auto, p.Instance)
}
func (a *Adapter) ListECSChecks() ([]types.CloudWorkerLifecycle, error) {
	rows, err := a.db.Query(`SELECT ` + cloudWorkerLifecycleColumns + ` FROM cloud_worker_lifecycles l WHERE
 (billing_mode='month' AND NOT forced_cleanup AND state IN ('active','delete_pending','delete_failed') AND NOT (` + cloudWorkerSharedProfileFilter + `) AND package_expires_at IS NOT NULL)
 OR (` + ecsOpen + `) ORDER BY provider_checked_at NULLS FIRST`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []types.CloudWorkerLifecycle
	for rows.Next() {
		l, err := scanCloudWorkerLifecycle(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *l)
	}
	return out, rows.Err()
}

func (a *Adapter) ClaimExpirySnapshot(l types.CloudWorkerLifecycle, forced bool) (bool, error) {
	r, err := a.db.Exec(`UPDATE cloud_worker_lifecycles SET state='delete_running',delete_started_at=now(),updated_at=now() WHERE id=$1 AND worker_uid=$2 AND owner_uid=$3 AND tenant_name=$4 AND state=$5 AND delete_after=$6 AND delete_after<=now() AND forced_cleanup=$7 AND NOT conversion_pending AND NOT sync_pending AND billing_action='' AND ecs_pending IS NULL
 AND (forced_cleanup OR (ecs_policy<>'monthly' AND NOT EXISTS (SELECT FROM bot_config b WHERE b.user_id=cloud_worker_lifecycles.worker_uid AND b.cloud_deployment->>'profile'='packed_shared') AND NOT retain_data AND package_expires_at=$8 AND package_expires_at<=now() AND ecs_target IS NULL)) AND (state IN ('delete_pending','delete_failed') OR (state='delete_running' AND delete_started_at<=now()-interval '30 minutes'))`, l.ID, l.WorkerUID, l.OwnerUID, l.TenantName, l.State, l.DeleteAfter, forced, l.PackageExpiresAt)
	if err != nil {
		return false, err
	}
	n, err := r.RowsAffected()
	return n == 1, err
}

const migrateCloudWorkerECS = `
ALTER TABLE cloud_worker_lifecycles
 ADD COLUMN IF NOT EXISTS ecs_policy text NOT NULL DEFAULT 'package' CHECK (ecs_policy IN ('package','monthly','off')),
 ADD COLUMN IF NOT EXISTS ecs_target timestamptz,
 ADD COLUMN IF NOT EXISTS ecs_pending timestamptz,
 ADD COLUMN IF NOT EXISTS ecs_instance text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS provider_expires_at timestamptz,
 ADD COLUMN IF NOT EXISTS provider_checked_at timestamptz,
 ADD COLUMN IF NOT EXISTS provider_auto_renew boolean,
 ADD COLUMN IF NOT EXISTS renewal_warning text NOT NULL DEFAULT '',
 ADD COLUMN IF NOT EXISTS forced_cleanup boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS cloud_worker_ecs_events (
 id bigserial PRIMARY KEY, lifecycle_id bigint NOT NULL, owner_uid bigint NOT NULL,
 action text NOT NULL, previous_expiry timestamptz, new_expiry timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cloud_worker_ecs_charge_once ON cloud_worker_ecs_events(lifecycle_id, previous_expiry) WHERE action LIKE 'charge:%';
`
