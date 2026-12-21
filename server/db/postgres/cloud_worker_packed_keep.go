package postgres

const migratePackedKeep = `
-- No sync request: a retention change must not resume a suspended worker.
UPDATE cloud_worker_lifecycles l SET retain_data=true, delete_after=NULL
WHERE NOT l.forced_cleanup AND l.state IN ('active','delete_pending','delete_failed')
  AND (NOT l.retain_data OR l.delete_after IS NOT NULL)
  AND EXISTS (SELECT FROM bot_config b WHERE b.user_id=l.worker_uid AND b.cloud_deployment->>'profile'='packed_shared');
`
