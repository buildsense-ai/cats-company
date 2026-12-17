package postgres

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestPostgresComputeOpsMigrations(t *testing.T) {
	for name, ddl := range map[string]string{"000102_compute_transfer_hourly": createComputeTransfers, "000103_compute_ops_confirmed": createComputeOpsIndex, "000104_compute_ops_ledger": createComputeLedgerIndex} {
		b, err := os.ReadFile("../migrations/postgres/" + name + ".up.sql")
		if err != nil || strings.Join(strings.Fields(string(b)), " ") != strings.Join(strings.Fields(ddl), " ") {
			t.Fatalf("%s: runtime migration mismatch: %v", name, err)
		}
	}
}

func TestPostgresComputeOps(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	var search, version string
	if err := db.db.QueryRow(`SHOW search_path`).Scan(&search); err != nil || !strings.Contains(search, "cats_compute_task_") {
		t.Fatalf("unexpected schema %q: %v", search, err)
	}
	if err := db.db.QueryRow(`SHOW server_version`).Scan(&version); err != nil {
		t.Fatal(err)
	}
	t.Logf("PostgreSQL %s, search_path=%s", version, search)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.db.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	uid := createCreditTopupTestUser(t, db, "ops-buyer")
	other := createCreditTopupTestUser(t, db, "ops-other")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 2, "topup:ops")
	grantComputeTaskCredits(t, db, other, store.ModelCreditBucketPaid, 2, "topup:ops-other")
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.FixedZone("UTC+8", 28800))
	end := start.AddDate(0, 0, 1)
	now := end.Add(time.Hour)
	insert := func(id, state string, at any, doc string, charged int) {
		exec(`INSERT INTO ecs_rentals(id,uid,notify_bot_uid,max_units,charged_units,machine_count,created_at,expires_at,confirmed_at,state,document,next_at)
 VALUES($1,$2,0,100,$3,1,$4::timestamptz-interval '1 hour',$4,$5,$6,$7,CASE WHEN $6 IN ('active','awaiting_bill') THEN $4::timestamptz END)`, id, uid, charged, start, at, state, doc)
	}
	insert("quote", "quoted", nil, `{}`, 0)
	insert("before", "failed", start.Add(-time.Microsecond), `{}`, 0)
	insert("after", "settled", end, `{}`, 0)
	insert("old", "active", start.Add(-time.Hour), `{"machines":[{"state":"ready","delivered":true,"hard_deadline":"2026-01-01T15:59:00Z","released_at":"0001-01-01T00:00:00Z"}]}`, 0)
	insert("r_1", "settled", start, `{"machines":[{"state":"done","spec":{"flavor":"ecs.g7.large"},"ciphertext":"SECRET","problem":"SECRET","delivered":true,"billed":true,"bill_source":"quote","charged_units":40}]}`, 40)
	insert("grace", "active", end.Add(-time.Microsecond), `{"machines":[{"state":"ready","due_at":"2026-01-01T16:59:00Z","hard_deadline":"2026-01-01T17:01:00Z"}]}`, 0)
	insert("bill", "awaiting_bill", start, `{"machines":[{"state":"awaiting_bill","released_at":"2026-01-01T16:00:00Z"}]}`, 0)
	for _, name := range []string{"000104_compute_ops_ledger", "000103_compute_ops_confirmed", "000102_compute_transfer_hourly"} {
		for _, direction := range []string{"down", "up", "up"} {
			b, err := os.ReadFile("../migrations/postgres/" + name + "." + direction + ".sql")
			if err != nil {
				t.Fatal(err)
			}
			exec(string(b))
		}
	}
	exec(`INSERT INTO ecs_jobs(rental_id,job_id,machine_index,document) VALUES
 ('r_1','SECRET1',0,'{"State":"completed","Command":"SECRET","Logs":"SECRET","Artifacts":[{"path":"SECRET"}],"Exit":0}'),
 ('r_1','SECRET2',0,'{"State":"failed","Problem":"artifacts_incomplete","Exit":2}'),
 ('r_1','SECRET3',0,'{"State":"SECRET","Problem":"SECRET"}'),
 ('after','outside',0,'{"State":"failed"}')`)
	exec(`INSERT INTO ecs_rental_receipts(receipt_id,rental_id,status,payload_json,created_at,delivered_at) VALUES
 ('SECRET1','r_1','job_failed','{"message":"SECRET"}',$1,NULL),('SECRET2','r_1','SECRET','{}',$1,$1),('SECRET3','grace','ready','{}',$2,NULL)`, start, now)
	exec(`INSERT INTO model_credit_ledger_events(event_key,uid,bucket,event_type,units,request_id,monthly_balance,gift_balance,paid_balance,debt_balance) VALUES
 ('reserve:a',$1,'paid','reserve',100,'ecs-rental:r_1',0,0,0,0),('settle:a',$1,'paid','settle',40,'ecs-rental:r_1',0,0,0,0),
 ('release:a',$1,'paid','release',60,'ecs-rental:r_1',0,0,0,0),('release:b',$2,'paid','release',300,'ecs-rental:r_1',0,0,0,0),
 ('release:c',$1,'paid','release',300,'ecs-rental:rx1',0,0,0,0)`, uid, other)
	for range 2 {
		if err := db.AddComputeTransfers(ctx, start.Add(time.Minute), map[string][2]int64{"direct_completed": {2, 30}, "download_granted": {1, 0}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.AddComputeTransfers(ctx, start, map[string][2]int64{"invalid'": {1, 1}, "direct_completed": {1, 1}}); err == nil {
		t.Fatal("invalid batch accepted")
	}
	if err := db.AddComputeTransfers(ctx, end, map[string][2]int64{"direct_completed": {10, 90}}); err != nil {
		t.Fatal(err)
	}
	snapshot := func() *store.ComputeSnapshot {
		t.Helper()
		before := time.Now()
		s, err := db.ComputeOpsSnapshot(ctx, start, end, now)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("snapshot: %d orders, %d sampled, elapsed %s", s.Overview.Summary.Orders, len(s.Orders), time.Since(before))
		return s
	}
	s := snapshot()
	o := s.Overview
	v := o.Summary
	if v.Orders != 3 || v.Users != 1 || v.Machines != 3 || v.ChargedUnits != 40 || v.ReleasedUnits != 60 || v.Active != 2 || v.Ready != 2 || v.Overdue != 1 || v.Alerts != 3 || v.Jobs != 3 || v.Failed != 1 || v.Completed != 1 || v.ArchivedFiles != 1 || v.QuoteBilled != 1 || len(s.Live) != 3 || o.Daily[0].Orders != 3 || o.Coverage.Partial {
		t.Fatalf("bad snapshot: %+v %+v", o, s.Rows)
	}
	if len(o.Transfers) != 2 || o.Transfers[0].Count != 4 || o.Transfers[0].Bytes != 60 || o.Transfers[1].Count != 2 {
		t.Fatalf("transfers %+v", o.Transfers)
	}
	for _, id := range []string{"before", "after", "quote", "nonexistent"} {
		if d, err := db.ComputeOpsDetail(ctx, start, end, now, id); d != nil || err != nil {
			t.Fatalf("leaked %s: %+v %v", id, d, err)
		}
	}
	d, err := db.ComputeOpsDetail(ctx, start, end, now, "r_1")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(d)
	if strings.Contains(string(raw), "SECRET") || len(d.Timeline) != 3 || len(d.Jobs) != 3 || d.Jobs[0].ExitCode == nil || *d.Jobs[0].ExitCode != 0 || d.Machines[0].Flavor != "ecs.g7.large" || d.Problem != "收集失败；回执未送达" {
		t.Fatalf("unsafe or wrong detail: %s", raw)
	}
	if d, err = db.ComputeOpsDetail(ctx, start, end, now, "old"); err != nil || d == nil || d.Problem != "超期未释放" {
		t.Fatalf("old live detail %+v: %v", d, err)
	}
	exec(`UPDATE model_credit_ledger_events SET units=39 WHERE event_key='settle:a'`)
	if d, err = db.ComputeOpsDetail(ctx, start, end, now, "r_1"); err != nil || d == nil || !strings.Contains(d.Problem, "账本金额不一致") {
		t.Fatalf("mismatch %+v: %v", d, err)
	}
	bulk := func(lo, hi int) {
		exec(`INSERT INTO ecs_rentals(id,uid,notify_bot_uid,max_units,charged_units,machine_count,created_at,expires_at,confirmed_at,state,document)
 SELECT 'bulk_'||i,$1,0,10,1,1,$2,$2,$2,'settled','{"machines":[{"state":"done","delivered":true,"charged_units":1}]}' FROM generate_series($3::int,$4::int) i`, other, start, lo, hi)
	}
	bulk(1, 1500)
	if s = snapshot(); s.Overview.Summary.Users != 2 || len(s.Orders) != 1503 {
		t.Fatal(s.Overview)
	}
	bulk(1501, 50000)
	s = snapshot()
	if !s.Overview.Coverage.Partial || s.Overview.Coverage.LivePartial || s.Overview.Summary.Orders != 50003 || s.Overview.Summary.ChargedUnits != 50040 || s.Overview.Summary.Overdue != 1 || len(s.Orders) != computeSnapshotLimit+2 {
		t.Fatal(s.Overview)
	}
}
