-- Export charge history and reconcile pending orders before an intentional rollback.
DO $$ BEGIN IF EXISTS (SELECT FROM cloud_worker_lifecycles WHERE ecs_pending IS NOT NULL OR ecs_policy <> 'package') THEN RAISE EXCEPTION 'resolve ECS orders and policies before rollback'; END IF; END $$;
DROP TABLE IF EXISTS cloud_worker_ecs_events;
ALTER TABLE cloud_worker_lifecycles DROP COLUMN ecs_policy, DROP COLUMN ecs_target, DROP COLUMN ecs_pending, DROP COLUMN ecs_instance, DROP COLUMN provider_expires_at, DROP COLUMN provider_checked_at, DROP COLUMN provider_auto_renew, DROP COLUMN renewal_warning, DROP COLUMN forced_cleanup;
