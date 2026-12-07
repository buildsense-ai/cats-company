package postgres

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
)

const (
	betaOpsWindowDays     = 31
	betaOpsWriteBatch     = 500
	betaOpsRefreshBatch   = 20000
	betaOpsFactBatch      = 500
	betaOpsMaxPageSize    = 200
	betaOpsRefreshTimeout = 15 * time.Second
)

var betaOpsBeijing = time.FixedZone("Beijing", 8*60*60)

func betaOpsDay(at time.Time) time.Time {
	year, month, day := at.In(betaOpsBeijing).Date()
	return time.Date(year, month, day, 0, 0, 0, 0, betaOpsBeijing)
}

type betaOpsEventRow struct {
	Kind       string    `json:"kind"`
	Key        string    `json:"event_key"`
	UID        int64     `json:"uid"`
	OccurredAt time.Time `json:"occurred_at"`
	Surface    string    `json:"surface"`
}

// RecordBetaOpsEvents writes retry-safe batches outside the request transactions.
func (a *Adapter) RecordBetaOpsEvents(ctx context.Context, events []store.BetaOpsEvent) error {
	for i, event := range events {
		validSurface := event.Surface == "apps" || event.Surface == "skills" || event.Surface == "artifact"
		validKind := (event.Kind == "view" || event.Kind == "click") && validSurface ||
			(event.Kind == "chat" || event.Kind == "artifact_publish") && event.Surface == ""
		if !validKind || event.UID <= 0 || event.OccurredAt.IsZero() || strings.TrimSpace(event.Key) == "" {
			return fmt.Errorf("invalid beta ops event at index %d", i)
		}
	}
	for start := 0; start < len(events); start += betaOpsWriteBatch {
		batch := events[start:min(start+betaOpsWriteBatch, len(events))]
		rows := make([]betaOpsEventRow, len(batch))
		for i, event := range batch {
			digest := sha256.Sum256([]byte(event.Key))
			rows[i] = betaOpsEventRow{event.Kind, hex.EncodeToString(digest[:]), event.UID, event.OccurredAt.UTC(), event.Surface}
		}
		payload, err := json.Marshal(rows)
		if err != nil {
			return fmt.Errorf("encode beta ops events: %w", err)
		}
		if _, err := a.db.ExecContext(ctx, `
			INSERT INTO beta_ops_events (kind, event_key, uid, occurred_at, surface)
			SELECT e.kind, decode(e.event_key, 'hex'), e.uid, e.occurred_at, e.surface
			FROM jsonb_to_recordset($1::jsonb) AS e(kind text, event_key text, uid bigint, occurred_at timestamptz, surface text)
			JOIN users u ON u.id = e.uid AND u.account_type = 'human'
			ORDER BY e.kind, e.uid, e.surface, e.event_key
			ON CONFLICT (kind, uid, surface, event_key) DO NOTHING`, payload); err != nil {
			return fmt.Errorf("record beta ops events: %w", err)
		}
	}
	return nil
}

// RefreshBetaOps folds at most one batch of pending events into daily activity,
// then publishes a transactionally consistent snapshot for every report section.
func (a *Adapter) RefreshBetaOps(ctx context.Context, start time.Time, days int) error {
	if start.IsZero() || days < 1 || days > betaOpsWindowDays {
		return fmt.Errorf("invalid beta ops refresh window")
	}
	ctx, cancel := context.WithTimeout(ctx, betaOpsRefreshTimeout)
	defer cancel()
	start = betaOpsDay(start)
	startDay := start.Format(time.DateOnly)
	endDay := start.AddDate(0, 0, days-1).Format(time.DateOnly)

	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin beta ops refresh: %w", err)
	}
	defer tx.Rollback()
	var locked bool
	if err := tx.QueryRowContext(ctx, `SELECT pg_try_advisory_xact_lock(hashtextextended(current_schema() || ':cats-beta-ops', 0))`).Scan(&locked); err != nil {
		return fmt.Errorf("lock beta ops refresh: %w", err)
	}
	if !locked {
		return nil
	}
	// Once the last day has had a day to settle, poll native data less often.
	// Pending events still bypass this interval, including late retries.
	var recent bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM beta_ops_snapshots WHERE start_day = $1::text::date AND end_day = $2::text::date
		AND updated_at > statement_timestamp() - CASE
			WHEN (statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date > end_day + 1
			THEN INTERVAL '6 hours' ELSE INTERVAL '15 seconds' END
		AND NOT EXISTS (
			SELECT 1 FROM beta_ops_recoveries r WHERE r.event_at >= (start_day::timestamp AT TIME ZONE 'Asia/Shanghai')
			AND r.event_at < ((end_day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai') AND r.captured_at > updated_at
		)
		AND NOT EXISTS (
			SELECT 1 FROM cloud_worker_lifecycles l WHERE l.state = 'deleted'
			AND l.deleted_at >= (start_day::timestamp AT TIME ZONE 'Asia/Shanghai')
			AND l.deleted_at < LEAST(((end_day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai'), statement_timestamp())
			AND NOT EXISTS (SELECT 1 FROM beta_ops_recoveries r WHERE r.lifecycle_id = l.id)
		)
	) AND NOT EXISTS (SELECT 1 FROM beta_ops_events WHERE NOT applied)`, startDay, endDay).Scan(&recent); err != nil {
		return fmt.Errorf("check beta ops snapshot freshness: %w", err)
	}
	if recent {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `SET LOCAL TIME ZONE 'UTC'`); err != nil {
		return fmt.Errorf("set beta ops snapshot timezone: %w", err)
	}
	if _, err := tx.ExecContext(ctx, applyBetaOpsEvents, betaOpsRefreshBatch); err != nil {
		return fmt.Errorf("aggregate beta ops events: %w", err)
	}
	if _, err := tx.ExecContext(ctx, upsertBetaOpsSnapshot, startDay, endDay); err != nil {
		return fmt.Errorf("update beta ops snapshot: %w", err)
	}
	if _, err := tx.ExecContext(ctx, recordBetaOpsObservationSlot, startDay); err != nil {
		return fmt.Errorf("record beta ops observation: %w", err)
	}
	if _, err := tx.ExecContext(ctx, backfillBetaOpsRecoveries, startDay, endDay, betaOpsFactBatch); err != nil {
		return fmt.Errorf("backfill beta ops recoveries: %w", err)
	}
	if _, err := tx.ExecContext(ctx, captureBetaOpsTrialMachineAllocations, startDay, endDay); err != nil {
		return fmt.Errorf("capture beta ops trial machine allocation: %w", err)
	}
	if _, err := tx.ExecContext(ctx, buildBetaOpsSnapshot, startDay, endDay, betaOpsFactBatch); err != nil {
		return fmt.Errorf("build beta ops snapshot: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit beta ops refresh: %w", err)
	}
	return nil
}

type betaOpsReport struct {
	Version         int               `json:"version"`
	SupportsFilters bool              `json:"supports_filters"`
	Section         string            `json:"section"`
	StartDay        string            `json:"start_day"`
	EndDay          string            `json:"end_day"`
	UpdatedAt       *time.Time        `json:"updated_at"`
	Coverage        map[string]string `json:"coverage"`
	Rows            []json.RawMessage `json:"rows"`
	NextOffset      *int              `json:"next_offset,omitempty"`
}

// ReadBetaOps pages over the last committed snapshot using its indexed section and filter keys.
func (a *Adapter) ReadBetaOps(ctx context.Context, start time.Time, section string, offset, limit int, filters store.BetaOpsReportFilters) (json.RawMessage, error) {
	switch section {
	case "overview", "invites", "orders", "redemptions", "users", "recovery":
	default:
		return nil, fmt.Errorf("invalid beta ops section")
	}
	if start.IsZero() || offset < 0 || limit < 1 || limit > betaOpsMaxPageSize || offset > int(^uint(0)>>1)-limit {
		return nil, fmt.Errorf("invalid beta ops pagination or start")
	}
	filter := filters.Key
	if filter != "" {
		switch section {
		case "users", "recovery":
			uid, err := strconv.ParseInt(filter, 10, 64)
			if err != nil || uid < 1 {
				return nil, fmt.Errorf("invalid beta ops UID filter")
			}
			filter = strconv.FormatInt(uid, 10)
		case "redemptions":
			if len(filter) != 32 || strings.Trim(filter, "0123456789abcdef") != "" {
				return nil, fmt.Errorf("invalid beta ops code filter")
			}
		default:
			return nil, fmt.Errorf("invalid beta ops filter for section")
		}
	}
	start = betaOpsDay(start)
	report := betaOpsReport{
		Version: 1, SupportsFilters: true, Section: section, StartDay: start.Format(time.DateOnly),
		EndDay: start.AddDate(0, 0, betaOpsWindowDays-1).Format(time.DateOnly),
		Coverage: map[string]string{
			"invites": "pending", "chat": "pending", "pages": "pending", "payments": "pending",
			"artifacts": "pending", "recovery": "pending", "machine_cost": "unavailable", "churn": "pending",
			"trial_machine_allocation": "pending",
		},
		Rows: []json.RawMessage{},
	}
	predicate := `$3::text = ''`
	if filter != "" {
		predicate = `r.filter_key = $3`
	}
	query := `SELECT to_char(s.end_day, 'YYYY-MM-DD'), s.updated_at, s.coverage,
		COALESCE((SELECT jsonb_agg(page.data ORDER BY page.sort_key) FROM (
			SELECT r.data, r.sort_key FROM beta_ops_rows r
			WHERE r.start_day = s.start_day AND r.section = $2 AND ` + predicate + `
			AND ($6::text = '' OR r.data->>'channel' = $6)
			AND ($7::text = '' OR r.data->>'kind' = $7)
			AND ($8::text = '' OR COALESCE(NULLIF(r.data->>'event_kind', ''), CASE WHEN r.data->>'recovered_at' IS NOT NULL THEN 'recovery' END) = $8)
			AND ($9::text = '' OR r.data->>'day' >= $9)
			AND ($10::text = '' OR r.data->>'day' <= $10)
			ORDER BY r.sort_key LIMIT $4 OFFSET $5
		) page), '[]'::jsonb)
		FROM beta_ops_snapshots s WHERE s.start_day = $1::text::date`
	var updated time.Time
	var coverage, rows []byte
	err := a.db.QueryRowContext(ctx, query, report.StartDay, section, filter, limit+1, offset,
		filters.Channel, filters.Kind, filters.Event, filters.FromDay, filters.ToDay).Scan(&report.EndDay, &updated, &coverage, &rows)
	if err == sql.ErrNoRows {
		return json.Marshal(report)
	}
	if err != nil {
		return nil, fmt.Errorf("read beta ops snapshot: %w", err)
	}
	updated = updated.UTC()
	report.UpdatedAt = &updated
	if err := json.Unmarshal(coverage, &report.Coverage); err != nil {
		return nil, fmt.Errorf("decode beta ops coverage: %w", err)
	}
	if err := json.Unmarshal(rows, &report.Rows); err != nil {
		return nil, fmt.Errorf("decode beta ops rows: %w", err)
	}
	if len(report.Rows) > limit {
		report.Rows = report.Rows[:limit]
		next := offset + limit
		report.NextOffset = &next
	}
	return json.Marshal(report)
}
