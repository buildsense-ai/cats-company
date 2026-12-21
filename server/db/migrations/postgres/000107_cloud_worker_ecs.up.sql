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
