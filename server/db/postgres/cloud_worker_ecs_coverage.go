package postgres

// Match the paid segment chosen by commercialAdjustmentExtend, including
// prepaid future segments. The runner waits for ALL segments to have started.
// The plan (not the profile recorded on an old invite credit) controls what
// renewing that plan will buy. This projection never authorizes a purchase.
const ecsRenewalPlanSQL = `
 SELECT p.cloud_worker_included AS included, p.cloud_worker_deployment_profile AS profile,
        p.duration_days, e.expires_at, max(e.starts_at) OVER () AS last_start
 FROM commercial_entitlements e JOIN commercial_plans p ON p.id=e.plan_id
 WHERE e.uid=l.owner_uid AND e.state='active' AND e.expires_at>now() AND p.price_fen>0
 ORDER BY e.expires_at DESC, e.starts_at DESC, e.id DESC LIMIT 1`

const ecsCoverageWarningSQL = `CASE
 WHEN l.state='active' AND l.billing_mode='month' AND NOT l.forced_cleanup
  AND b.owner_id=l.owner_uid AND b.tenant_name=l.tenant_name
  AND COALESCE(NULLIF(b.cloud_deployment->>'profile',''),'private_nat') IN ('private_nat','public_ip')
  AND NOT EXISTS (SELECT FROM cloud_worker_bindings x WHERE x.worker_uid=l.worker_uid
                  AND (x.management_mode='manual_import' OR x.lifecycle_mode='external'))
  AND NOT COALESCE(l.provider_auto_renew,false) AND l.ecs_policy<>'monthly'
 THEN CASE
  WHEN l.ecs_policy='off' AND ar.enabled THEN '账号已开自动续费，但本机已关闭平台续费'
  WHEN l.ecs_policy<>'package' THEN ''
  WHEN (rp.included AND rp.profile='packed_shared') OR (rp.expires_at IS NULL AND EXISTS (
    SELECT FROM commercial_entitlements e JOIN commercial_plans p ON p.id=e.plan_id
    WHERE e.uid=l.owner_uid AND e.state='active' AND e.starts_at<=now()
      AND (e.expires_at IS NULL OR e.expires_at>now()) AND p.cloud_worker_included
      AND p.cloud_worker_deployment_profile='packed_shared' AND e.source NOT IN ('free','legacy')
      AND (e.source<>'invite' OR EXISTS (SELECT FROM cloud_worker_credits c WHERE c.uid=e.uid
        AND c.entitlement_id=e.id AND c.worker_uid=l.worker_uid AND (c.expires_at IS NULL OR c.expires_at>now())))
  )) THEN '共享容器套餐不续原独享 ECS，请单独核对机器期限'
  WHEN NOT COALESCE(ar.enabled,false) THEN ''
  WHEN l.package_expires_at IS NULL THEN '平台期限为空，套餐不会自动续此 ECS，请核对云端期限'
  WHEN rp.expires_at IS NULL OR rp.duration_days<=0 OR NOT rp.included
    OR rp.profile NOT IN ('private_nat','public_ip') THEN '账号已开自动续费，但没有可续此 ECS 的有效套餐'
  WHEN LEAST(l.provider_expires_at,l.package_expires_at)<=GREATEST(rp.last_start,rp.expires_at-interval '7 days')
    THEN '机器到期不晚于套餐自动续费窗口，请提前核对'
  ELSE '' END
 ELSE '' END`
