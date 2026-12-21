package postgres

import (
	"context"
	"database/sql"
	"errors"

	"github.com/openchat/openchat/server/store/types"
)

const migrateCloudWorkerReminders = `
CREATE TABLE IF NOT EXISTS cloud_worker_reminders (
    worker_uid BIGINT NOT NULL,
    stage TEXT NOT NULL,
    deadline TIMESTAMPTZ NOT NULL,
    owner_uid BIGINT NOT NULL,
    attempt BIGINT NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','accepted','disabled','unsubscribed','failed','stale')),
    retry_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + interval '2 minutes'),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (worker_uid, stage, deadline)
);
`

// Select only the current window: never replay older warnings after downtime.
// A provider recycle retry also sets delete_after (now+1h), but has already
// started deletion. It must not produce a new warning every hour.
const dueCloudWorkerReminders = `
 SELECT l.worker_uid,l.owner_uid,
 CASE WHEN l.state='active' THEN
   CASE WHEN package_expires_at <= now()+interval '24 hours' THEN 'expires_1d'
        WHEN package_expires_at <= now()+interval '72 hours' THEN 'expires_3d'
        ELSE 'expires_7d' END
 WHEN l.ecs_policy<>'monthly' AND l.renewal_warning='' AND b.cloud_deployment->>'profile' IS DISTINCT FROM 'packed_shared' AND NOT retain_data AND delete_after IS NOT NULL AND delete_after <= now()+interval '24 hours' THEN 'delete_24h'
 ELSE 'paused' END AS stage,
 package_expires_at,delete_after
 FROM cloud_worker_lifecycles l
 JOIN bot_config b ON b.user_id=l.worker_uid AND b.owner_id=l.owner_uid
 WHERE l.owner_uid>0 AND NOT conversion_pending AND NOT sync_pending AND billing_action=''
   AND NOT l.forced_cleanup AND l.ecs_pending IS NULL AND l.ecs_target IS NULL
   AND (b.cloud_deployment->>'profile'='packed_shared' OR l.billing_mode='ondemand'
        OR (l.provider_checked_at>now()-interval '2 hours' AND l.provider_expires_at=l.package_expires_at))
   AND expiry_mode <> 'permanent' AND package_expires_at IS NOT NULL
   AND ((l.state='active' AND package_expires_at>now() AND package_expires_at<=now()+interval '168 hours')
     OR (l.state='delete_pending' AND package_expires_at<=now() AND delete_started_at IS NULL
         AND (delete_after IS NULL OR delete_after>now())))`

const currentCloudWorkerReminders = `WITH due AS (` + dueCloudWorkerReminders + `), candidates AS (
 SELECT worker_uid,owner_uid,stage,
 CASE WHEN stage='delete_24h' THEN delete_after ELSE package_expires_at END AS deadline FROM due
)`

// The conflict predicate is the cross-process claim; the earlier join only
// reduces contention. No transaction or lifecycle lock spans a network call.
func (a *Adapter) ClaimCloudWorkerReminder(ctx context.Context) (*types.CloudWorkerReminder, error) {
	var r types.CloudWorkerReminder
	err := a.db.QueryRowContext(ctx, currentCloudWorkerReminders+`
 INSERT INTO cloud_worker_reminders AS m(worker_uid,owner_uid,stage,deadline)
 SELECT c.worker_uid,c.owner_uid,c.stage,c.deadline FROM candidates c
 LEFT JOIN cloud_worker_reminders old USING(worker_uid,stage,deadline)
 WHERE old.worker_uid IS NULL OR (old.status<>'accepted' AND old.retry_at<=now())
 ORDER BY old.retry_at NULLS FIRST,c.deadline,c.worker_uid LIMIT 1
 ON CONFLICT(worker_uid,stage,deadline) DO UPDATE SET
 owner_uid=excluded.owner_uid,attempt=m.attempt+1,status='sending',retry_at=excluded.retry_at,updated_at=now()
 WHERE m.status<>'accepted' AND m.retry_at<=now()
 RETURNING worker_uid,owner_uid,stage,deadline,attempt`).Scan(&r.WorkerUID, &r.OwnerUID, &r.Stage, &r.Deadline, &r.Attempt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (a *Adapter) CloudWorkerReminderCurrent(ctx context.Context, r types.CloudWorkerReminder) (bool, error) {
	var ok bool
	err := a.db.QueryRowContext(ctx, currentCloudWorkerReminders+`
 SELECT EXISTS(SELECT 1 FROM candidates c JOIN cloud_worker_reminders m USING(worker_uid,owner_uid,stage,deadline)
 WHERE c.worker_uid=$1 AND c.owner_uid=$2 AND c.stage=$3 AND c.deadline=$4
 AND m.attempt=$5 AND m.status='sending' AND m.retry_at>now())`, r.WorkerUID, r.OwnerUID, r.Stage, r.Deadline, r.Attempt).Scan(&ok)
	return ok, err
}

func (a *Adapter) FinishCloudWorkerReminder(ctx context.Context, r types.CloudWorkerReminder, status string) error {
	_, err := a.db.ExecContext(ctx, `UPDATE cloud_worker_reminders SET status=$6,updated_at=now(),
 retry_at=now()+CASE WHEN $6 IN ('disabled','unsubscribed') THEN interval '6 hours' ELSE interval '15 minutes' END
 WHERE worker_uid=$1 AND owner_uid=$2 AND stage=$3 AND deadline=$4 AND attempt=$5 AND status='sending'`, r.WorkerUID, r.OwnerUID, r.Stage, r.Deadline, r.Attempt, status)
	return err
}
