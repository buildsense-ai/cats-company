package postgres

import (
	"context"
	"errors"
	"maps"
	"regexp"
	"slices"
	"time"
)

const createComputeTransfers = `
CREATE TABLE IF NOT EXISTS compute_transfer_hourly (
    bucket TIMESTAMPTZ NOT NULL,
    event TEXT NOT NULL CHECK (event ~ '^[a-z][a-z0-9_.:-]{0,63}$'),
    attempts BIGINT NOT NULL CHECK (attempts >= 0),
    bytes BIGINT NOT NULL CHECK (bytes >= 0),
    PRIMARY KEY (bucket, event)
);
`

// Keep this a standalone statement (000103): building on a populated rental
// table must not take a write-blocking lock or run inside a transaction.
const createComputeOpsIndex = `
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ecs_rentals_ops_confirmed
    ON ecs_rentals (confirmed_at DESC, id COLLATE "C" DESC) WHERE confirmed_at IS NOT NULL;
`

var computeTransferEvent = regexp.MustCompile(`^[a-z][a-z0-9_.:-]{0,63}$`)

// AddComputeTransfers accepts fixed event codes, never filenames or user labels.
// Sort before locking buckets so overlapping flushes take locks in the same order.
func (a *Adapter) AddComputeTransfers(ctx context.Context, bucket time.Time, counts map[string][2]int64) error {
	if len(counts) == 0 {
		return nil
	}
	if bucket.IsZero() || len(counts) > 20 {
		return errors.New("invalid compute transfer batch")
	}
	events := slices.Sorted(maps.Keys(counts))
	attempts, sizes := make([]int64, len(events)), make([]int64, len(events))
	for i, event := range events {
		c := counts[event]
		if !computeTransferEvent.MatchString(event) || c[0] < 0 || c[1] < 0 {
			return errors.New("invalid compute transfer counts")
		}
		attempts[i], sizes[i] = c[0], c[1]
	}
	_, err := a.db.ExecContext(ctx, `INSERT INTO compute_transfer_hourly AS t (bucket,event,attempts,bytes)
 SELECT $1,event,attempts,bytes FROM unnest($2::text[], $3::bigint[], $4::bigint[]) AS batch(event,attempts,bytes)
 ORDER BY event COLLATE "C"
 ON CONFLICT(bucket,event) DO UPDATE SET attempts=t.attempts+excluded.attempts, bytes=t.bytes+excluded.bytes`, bucket.UTC().Truncate(time.Hour), events, attempts, sizes)
	return err
}
