package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
)

const createComputeLedgerIndex = `
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_compute_ops_rental_ledger
    ON model_credit_ledger_events (split_part(request_id, ':', 2), uid)
    WHERE request_id LIKE 'ecs-rental:%';
`

// Project only operational fields. Aggregate each child independently: a
// receipt must never multiply jobs, credits, or files. The worker writes
// lower-case machine keys, but ecsJobDoc uses Go's exported field names.
const computeOpsSQL = `
SELECT r.id, r.uid, r.created_at, r.confirmed_at, r.state, r.machine_count,
 r.max_units, r.charged_units, l.reserved, l.charged, l.released, l.expired,
 p.pending, p.stale,
 (SELECT coalesce(jsonb_agg(jsonb_build_object(
   'state',m->>'state','ready',m->>'ready_at','due',m->>'due_at',
   'hard',m->>'hard_deadline','released',m->>'released_at',
   'delivered',m->>'delivered'='true','review',m->>'review_reason'='create_outcome_unconfirmed',
   'billed',m->>'billed'='true','source',m->>'bill_source','units',m->>'charged_units','max',m->>'max_units',
   'flavor',CASE WHEN m#>>'{spec,flavor}' ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$' THEN m#>>'{spec,flavor}' END)
   ORDER BY i), '[]')
  FROM generate_series(0,r.machine_count-1) i
  CROSS JOIN LATERAL (SELECT r.document->'machines'->i AS m) machine
  WHERE jsonb_typeof(m)='object'),
 (SELECT coalesce(jsonb_agg(jsonb_build_object(
   'state',j.document->>'State','problem',j.document->>'Problem',
   'exit',j.document->>'Exit','terminal',j.next_at IS NULL,
   'files',CASE WHEN jsonb_typeof(j.document->'Artifacts')='array'
                THEN jsonb_array_length(j.document->'Artifacts') ELSE 0 END)
   ORDER BY j.machine_index,j.job_id), '[]') FROM ecs_jobs j WHERE j.rental_id=r.id)
FROM ecs_rentals r
CROSS JOIN LATERAL (
 SELECT coalesce(sum(units) FILTER (WHERE event_type='reserve'),0),
        coalesce(sum(units) FILTER (WHERE event_type='settle'),0),
        coalesce(sum(units) FILTER (WHERE event_type='release'),0),
        coalesce(sum(units) FILTER (WHERE event_type='expire'),0)
 FROM model_credit_ledger_events
 WHERE uid=r.uid AND request_id LIKE 'ecs-rental:%' AND split_part(request_id, ':', 2)=r.id
 AND (request_id='ecs-rental:'||r.id OR request_id ~ '^ecs-rental:[A-Za-z0-9_-]+:extend:[0-9]+:[0-9]+$')
) l(reserved,charged,released,expired)
CROSS JOIN LATERAL (
 SELECT count(*),count(*) FILTER (WHERE o.created_at <= $3::timestamptz-interval '15 minutes')
 FROM ecs_rental_receipts o CROSS JOIN (SELECT $3::timestamptz AS as_of) sweep ` + ecsReceiptValidity + `
 WHERE o.rental_id=r.id AND o.delivered_at IS NULL AND o.suppressed_at IS NULL AND NOT validity.expired
) p(pending,stale)
WHERE r.confirmed_at <= $3 AND ((r.confirmed_at >= $1 AND r.confirmed_at < $2) OR r.next_at IS NOT NULL) `

// Bound expensive document projections separately from the exact SQL totals.
// Outstanding rentals get their own budget regardless of confirmation date.
const computeSnapshotLimit = 10000
const computeCandidates = `WITH candidates AS MATERIALIZED (
 (SELECT * FROM ecs_rentals WHERE confirmed_at >= $1 AND confirmed_at < $2 AND confirmed_at <= $3 AND next_at IS NULL
  ORDER BY confirmed_at DESC, id COLLATE "C" DESC LIMIT $4)
 UNION ALL
 (SELECT * FROM ecs_rentals WHERE next_at IS NOT NULL AND confirmed_at <= $3
  ORDER BY confirmed_at DESC, id COLLATE "C" DESC LIMIT $4)
) `

const computeSummarySQL = `SELECT ((confirmed_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS day,
 count(*),count(DISTINCT uid),coalesce(sum(machine_count),0),coalesce(sum(charged_units),0),count(*) FILTER (WHERE state='failed')
 FROM ecs_rentals WHERE confirmed_at >= $1 AND confirmed_at < $2 AND confirmed_at <= $3
 GROUP BY GROUPING SETS ((day),())`

func (a *Adapter) computeRead(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := a.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `SET LOCAL statement_timeout = '5s'`); err != nil {
		return err
	}
	if err = fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

func (a *Adapter) ComputeOpsSnapshot(ctx context.Context, start, end, now time.Time) (*store.ComputeSnapshot, error) {
	if !start.Before(end) || end.Sub(start) > 30*24*time.Hour {
		return nil, errors.New("invalid compute window")
	}
	s := &store.ComputeSnapshot{}
	o := &s.Overview
	o.Start, o.End, o.AsOf = start, end, now
	o.Coverage.Cohort = "ecs_rentals.confirmed_at"
	o.Transfers = []store.ComputeTransfer{}
	for d := start; d.Before(end); d = d.AddDate(0, 0, 1) {
		o.Daily = append(o.Daily, store.ComputeDay{Day: d.Format(time.DateOnly)})
	}
	err := a.computeRead(ctx, func(tx *sql.Tx) error {
		totals, err := tx.QueryContext(ctx, computeSummarySQL, start, end, now)
		if err != nil {
			return err
		}
		defer totals.Close()
		for totals.Next() {
			var day sql.NullString
			var t store.ComputeTotals
			var users, failed int
			if err = totals.Scan(&day, &t.Orders, &users, &t.Machines, &t.ChargedUnits, &failed); err != nil {
				return err
			}
			if !day.Valid {
				o.Summary.ComputeTotals = t
				o.Summary.Users = users
				o.Summary.FailedOrders = failed
				o.Coverage.TotalOrders = t.Orders
				continue
			}
			for i := range o.Daily {
				if o.Daily[i].Day == day.String {
					o.Daily[i].ComputeTotals = t
					break
				}
			}
		}
		if err = totals.Err(); err != nil {
			return err
		}
		if err = tx.QueryRowContext(ctx, `SELECT count(*) FROM ecs_rentals WHERE next_at IS NOT NULL AND confirmed_at <= $1`, now).Scan(&o.Coverage.LiveOrders); err != nil {
			return err
		}
		query := computeCandidates + strings.Replace(computeOpsSQL, "FROM ecs_rentals r", "FROM candidates r", 1) + `ORDER BY r.confirmed_at DESC,r.id COLLATE "C" DESC`
		rows, err := tx.QueryContext(ctx, query, start, end, now, computeSnapshotLimit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			f, err := scanComputeRental(rows, now)
			if err != nil {
				return err
			}
			f.appendTo(s)
		}
		if err = rows.Err(); err != nil {
			return err
		}
		o.Coverage.SampledOrders = len(s.Orders)
		o.Coverage.LivePartial = len(s.Live) < o.Coverage.LiveOrders
		o.Coverage.Partial = o.Coverage.LivePartial || len(s.Orders) < o.Coverage.TotalOrders
		if err = tx.QueryRowContext(ctx, `SELECT min(bucket) FROM compute_transfer_hourly WHERE bucket <= $1`, now).Scan(&o.Coverage.FirstTransferBucket); err != nil {
			return err
		}
		transfers, err := tx.QueryContext(ctx, `SELECT event,sum(attempts),sum(bytes) FROM compute_transfer_hourly WHERE bucket >= $1 AND bucket < $2 AND bucket <= $3 GROUP BY event ORDER BY event`, start, end, now)
		if err != nil {
			return err
		}
		defer transfers.Close()
		for transfers.Next() {
			var v store.ComputeTransfer
			if err = transfers.Scan(&v.Event, &v.Count, &v.Bytes); err != nil {
				return err
			}
			o.Transfers = append(o.Transfers, v)
		}
		return transfers.Err()
	})
	if err != nil {
		return nil, err
	}
	return s, nil
}

func (a *Adapter) ComputeOpsDetail(ctx context.Context, start, end, now time.Time, id string) (*store.ComputeDetail, error) {
	var detail *store.ComputeDetail
	err := a.computeRead(ctx, func(tx *sql.Tx) error {
		f, err := scanComputeRental(tx.QueryRowContext(ctx, computeOpsSQL+`AND r.id=$4`, start, end, now, id), now)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		detail = &store.ComputeDetail{ComputeRental: f.order.ComputeRental, Machines: f.machines, Jobs: f.jobs, Timeline: []store.ComputeStatus{{At: f.order.CreatedAt, Status: "quoted"}, {At: f.order.ConfirmedAt, Status: "confirmed"}}}
		rows, err := tx.QueryContext(ctx, `SELECT created_at,status FROM ecs_rental_receipts WHERE rental_id=$1
 AND status IN ('ready','expiring_soon','expiring','settled','failed','job_completed','job_failed','job_reminder')
 ORDER BY created_at DESC,receipt_id DESC LIMIT 100`, id)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var v store.ComputeStatus
			if err = rows.Scan(&v.At, &v.Status); err != nil {
				return err
			}
			detail.Timeline = append(detail.Timeline, v)
		}
		if err = rows.Err(); err != nil {
			return err
		}
		for i, j := 2, len(detail.Timeline)-1; i < j; i, j = i+1, j-1 {
			detail.Timeline[i], detail.Timeline[j] = detail.Timeline[j], detail.Timeline[i]
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return detail, nil
}

type computeFacts struct {
	uid                           int64
	order                         store.ComputeOrder
	machines                      []store.ComputeMachine
	jobs                          []store.ComputeJob
	pending, overdue, quoteBilled int
	missingLedger                 bool
}

func (f *computeFacts) appendTo(s *store.ComputeSnapshot) {
	r := f.order
	i := len(s.Rows)
	s.Rows = append(s.Rows, r)
	o := &s.Overview
	summary := &o.Summary
	if !terminalRental(r.State) {
		s.Live = append(s.Live, i)
		summary.Active += r.Active
		summary.Overdue += f.overdue
	}
	if r.Problem != "" {
		s.Alerts = append(s.Alerts, i)
		summary.Alerts++
	}
	if r.ConfirmedAt.Before(o.Start) || !r.ConfirmedAt.Before(o.End) {
		return
	}
	s.Orders = append(s.Orders, i)
	day := int(r.ConfirmedAt.Sub(o.Start) / (24 * time.Hour))
	for _, t := range []*store.ComputeTotals{&summary.ComputeTotals, &o.Daily[day].ComputeTotals} {
		t.Ready += r.Ready
		t.Jobs += r.Jobs
		t.Completed += r.Completed
	}
	summary.Failed += r.Failed
	summary.ArchivedFiles += r.ArchivedFiles
	summary.ExpiredUnits += r.ExpiredUnits
	summary.ReleasedUnits += r.ReleasedUnits
	summary.Undelivered += f.pending
	summary.QuoteBilled += f.quoteBilled
	if f.missingLedger {
		o.Coverage.MissingLedger++
	}
	if len(f.machines) != r.Machines {
		o.Coverage.MissingMachineData++
	}
}

func terminalRental(state string) bool {
	return state == store.ECSRentalSettled || state == store.ECSRentalFailed
}

func scanComputeRental(row interface{ Scan(...any) error }, now time.Time) (computeFacts, error) {
	var f computeFacts
	r := &f.order
	var reserved, charged int64
	var stale int
	var machines, jobs []byte
	err := row.Scan(&r.RentalID, &f.uid, &r.CreatedAt, &r.ConfirmedAt, &r.State, &r.Machines, &r.MaxUnits, &r.ChargedUnits, &reserved, &charged, &r.ReleasedUnits, &r.ExpiredUnits, &f.pending, &stale, &machines, &jobs)
	if err != nil {
		return f, err
	}
	var ms []machineFacts
	var js []jobFacts
	if err = json.Unmarshal(machines, &ms); err != nil {
		return f, err
	}
	if err = json.Unmarshal(jobs, &js); err != nil {
		return f, err
	}
	f.machines = make([]store.ComputeMachine, 0, len(ms))
	f.jobs = make([]store.ComputeJob, 0, len(js))
	var problems []string
	if r.State == store.ECSRentalFailed {
		problems = append(problems, "租单失败")
	}
	f.missingLedger = reserved == 0
	closed := charged + r.ReleasedUnits + r.ExpiredUnits
	if reserved > 0 && (charged != r.ChargedUnits || closed > reserved || terminalRental(r.State) && closed != reserved) {
		problems = append(problems, "账本金额不一致")
	}
	var machineTotal int64
	complete := len(ms) == r.Machines
	for i, v := range ms {
		m := v.project(i, now)
		if v.Delivered || m.ReadyAt != nil || m.State == "ready" {
			r.Ready++
		}
		if m.State == "ready" && m.ReleasedAt == nil {
			r.Active++
		}
		if m.State == "ready" && m.DueAt != nil && (r.DueAt == nil || m.DueAt.Before(*r.DueAt)) {
			r.DueAt = m.DueAt
		}
		if m.Problem == "超期未释放" {
			f.overdue++
		}
		if m.BillSource == "quote" {
			f.quoteBilled++
		}
		if m.Problem != "" {
			problems = append(problems, m.Problem)
		}
		machineTotal += m.ChargedUnits
		complete = complete && m.State == "done" && v.Billed
		if !terminalRental(r.State) {
			m.ChargedUnits = 0
		}
		f.machines = append(f.machines, m)
	}
	if complete && terminalRental(r.State) && machineTotal != r.ChargedUnits {
		problems = append(problems, "机器与租单实扣不一致")
	}
	for _, v := range js {
		j := v.project()
		r.Jobs++
		r.ArchivedFiles += j.ArchivedFiles
		if v.Terminal {
			switch j.State {
			case "completed":
				r.Completed++
			case "failed", "timeout":
				r.Failed++
				if j.Problem == "artifacts_incomplete" || j.Problem == "artifacts_limit" {
					problems = append(problems, "收集失败")
				} else {
					problems = append(problems, "作业失败")
				}
			}
		}
		f.jobs = append(f.jobs, j)
	}
	if stale > 0 {
		problems = append(problems, "回执未送达")
	}
	seen := map[string]bool{}
	for _, p := range problems {
		if !seen[p] {
			if r.Problem != "" {
				r.Problem += "；"
			}
			r.Problem += p
			seen[p] = true
		}
	}
	return f, nil
}

func checkpointTime(raw string) *time.Time {
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil || t.IsZero() {
		return nil
	}
	return &t
}

type machineFacts struct {
	State, Flavor, Ready, Due, Hard, Released, Source, Units, Max string
	Delivered, Review, Billed                                     bool
}

func (v machineFacts) project(index int, now time.Time) store.ComputeMachine {
	m := store.ComputeMachine{Index: index, State: "unknown", Flavor: v.Flavor, ReadyAt: checkpointTime(v.Ready), DueAt: checkpointTime(v.Due), HardDeadline: checkpointTime(v.Hard), ReleasedAt: checkpointTime(v.Released)}
	switch v.State {
	case "planned", "prepared", "creating", "provisioning", "verified", "recovering", "ready", "releasing", "awaiting_bill", "done":
		m.State = v.State
	}
	if v.Source == "cloud" || v.Source == "quote" {
		m.BillSource = v.Source
	}
	var maxUnits int64
	_ = json.Unmarshal([]byte(v.Max), &maxUnits)
	_ = json.Unmarshal([]byte(v.Units), &m.ChargedUnits)
	switch {
	case (m.State == "ready" || m.State == "releasing") && m.ReleasedAt == nil && m.HardDeadline != nil && now.After(*m.HardDeadline):
		m.Problem = "超期未释放"
	case m.State == "awaiting_bill" && m.ReleasedAt != nil && now.Sub(*m.ReleasedAt) >= time.Hour:
		m.Problem = "待结算超过一小时"
	case m.ChargedUnits < 0 || maxUnits > 0 && m.ChargedUnits > maxUnits:
		m.Problem = "机器账单异常"
	case v.Review:
		m.Problem = "开通结果待复核"
	}
	return m
}

type jobFacts struct {
	State, Problem, Exit string
	Files                int
	Terminal             bool
}

func (v jobFacts) project() store.ComputeJob {
	j := store.ComputeJob{State: "unknown", ArchivedFiles: v.Files}
	switch v.State {
	case "queued", "starting", "running", "collecting", "completed", "failed", "timeout":
		j.State = v.State
	}
	switch v.Problem {
	case "resource_unavailable", "remote_unavailable", "artifacts_incomplete", "artifacts_limit", "insufficient_time", "command_unavailable", "process_lost", "launch_unconfirmed":
		j.Problem = v.Problem
	}
	if v.Exit != "" {
		var code int
		if json.Unmarshal([]byte(strings.TrimSpace(v.Exit)), &code) == nil {
			j.ExitCode = &code
		}
	}
	return j
}
