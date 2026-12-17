package postgres

import (
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

const ecsRetryMigration = "000105_ecs_receipt_retry"

func TestPostgresECSRentalReceiptSchemaParity(t *testing.T) {
	for name, ddl := range map[string]string{"000090_ecs_rental": createECSRentalBase, ecsRetryMigration: migrateECSReceiptRetry} {
		b, err := os.ReadFile("../migrations/postgres/" + name + ".up.sql")
		if err != nil || !slices.Equal(strings.Fields(string(b)), strings.Fields(ddl)) {
			t.Fatalf("runtime DDL differs from %s: %v", name, err)
		}
	}
}

func receiptFixture(t *testing.T) (*Adapter, func(string, ...any)) {
	t.Helper()
	db := newComputeTaskTestAdapter(t)
	var search string
	if err := db.db.QueryRow(`SHOW search_path`).Scan(&search); err != nil || !strings.Contains(search, "cats_compute_task_") {
		t.Fatalf("unexpected search path %q: %v", search, err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.db.ExecContext(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	uid := createCreditTopupTestUser(t, db, "ecs-offline")
	online := createCreditTopupTestUser(t, db, "ecs-online")
	exec(`INSERT INTO ecs_rentals(id,uid,notify_bot_uid,max_units,machine_count,created_at,expires_at,confirmed_at,state,document,next_at)
	 VALUES ('offline',$1,0,1,6,now()-interval '1 day',now(),now()-interval '20 hours','provisioning','{}',now()),
	 ('online',$2,0,1,1,now()-interval '1 day',now(),now()-interval '20 hours','settled','{}',NULL)`, uid, online)
	return db, exec
}

func TestPostgresECSRentalReceiptFairRetryAndMigration(t *testing.T) {
	db, exec := receiptFixture(t)
	ctx := t.Context()
	execRetireV4MigrationFile(t, db, ecsRetryMigration+".down.sql")
	exec(`INSERT INTO ecs_rental_receipts(receipt_id,rental_id,status,payload_json,created_at,delivery_attempts)
	 SELECT 'old_'||i,'offline','job_completed',jsonb_build_object('receipt_id','old_'||i),now()-interval '1 hour',
	 CASE WHEN i=1 THEN 2147483647 ELSE 1 END FROM generate_series(1,50) i`)
	exec(`INSERT INTO ecs_rental_receipts(receipt_id,rental_id,status,payload_json,created_at,delivered_at)
	 VALUES ('sent','online','failed','{}',now(),now()), ('new','online','settled','{"receipt_id":"new"}',now(),NULL)`)
	for range 2 {
		execRetireV4MigrationFile(t, db, ecsRetryMigration+".up.sql")
	}
	list := func(want int) []store.ComputeTaskReceipt {
		t.Helper()
		rows, err := db.ListUndeliveredECSRentalReceipts(ctx, 50)
		if err != nil || len(rows) != want {
			t.Fatalf("list got %d, want %d: %v", len(rows), want, err)
		}
		return rows
	}
	rows := list(50)
	if rows[0].ReceiptID != "new" || rows[1].CallerUID == rows[0].CallerUID {
		t.Fatalf("online caller blocked: %+v", rows[:2])
	}
	if err := db.MarkECSRentalReceiptDelivered(ctx, "new"); err != nil {
		t.Fatal(err)
	}
	for _, r := range list(50) {
		if err := db.TouchECSRentalReceiptDelivery(ctx, r.ReceiptID); err != nil {
			t.Fatal(err)
		}
	}
	list(0)
	var ok bool
	if err := db.db.QueryRow(`SELECT bool_and(delivered_at IS NULL AND next_attempt_at IS NOT NULL AND
	 next_attempt_at - statement_timestamp() BETWEEN interval '1 second' AND interval '300 seconds'
	 AND CASE WHEN receipt_id='old_1' THEN delivery_attempts=2147483647 AND next_attempt_at > now()+interval '280 seconds'
	 ELSE delivery_attempts=2 AND next_attempt_at <= now()+interval '20 seconds' END)
	 FROM ecs_rental_receipts WHERE rental_id='offline'`).Scan(&ok); err != nil || !ok {
		t.Fatalf("legacy retry backoff: %t, %v", ok, err)
	}
	// Simulate the retry clock and a continuous stream of new messages.
	exec(`UPDATE ecs_rental_receipts SET next_attempt_at=now() WHERE rental_id='offline'`)
	exec(`INSERT INTO ecs_rental_receipts(receipt_id,rental_id,status,payload_json,created_at)
	 SELECT 'fresh_'||i,'online','settled','{}',now() FROM generate_series(1,250) i`)
	seen := map[string]bool{}
	for range 5 {
		for _, r := range list(50) {
			if r.DeliveryAttempts > 0 {
				seen[r.ReceiptID] = true
			}
			if err := db.MarkECSRentalReceiptDelivered(ctx, r.ReceiptID); err != nil {
				t.Fatal(err)
			}
		}
	}
	if len(seen) != 50 {
		t.Fatalf("retry starvation after reconnect: got %d of 50", len(seen))
	}
}

func TestPostgresECSRentalReceiptLiveExpiryAndOps(t *testing.T) {
	db, exec := receiptFixture(t)
	ctx := t.Context()
	exec(`UPDATE ecs_rentals SET release_mask=2,document='{"machines":[
	 {"state":"ready","due_at":"2020-01-01T00:00:00Z","hard_deadline":"2100-01-01T00:00:00Z"},
	 {"state":"ready"}, {"state":"ready","hard_deadline":"2020-01-01T01:00:00+01:00"},
	 {"state":"done"}, {"state":"ready","hard_deadline":"2027-02-31T00:00:00Z","released_at":"0001-01-01T00:00:00Z"},
	 {"state":"ready","due_at":"2100-01-01T00:00:00Z","hard_deadline":"2100-01-01T01:00:00Z"}
	]}' WHERE id='offline'`)
	exec(`INSERT INTO ecs_jobs(rental_id,job_id,machine_index,document,next_at) VALUES
	 ('offline','ended',0,'{}',NULL),('offline','ongoing',0,'{}',now())`)
	exec(`INSERT INTO ecs_rental_receipts(receipt_id,rental_id,status,payload_json,created_at)
	 SELECT id,rental,status,payload::jsonb,now()-interval '16 hours' FROM (VALUES
	 ('settled_ready','online','ready','{}'), ('masked','offline','ready','{"machine_index":1}'),
	 ('hard','offline','ready','{"machine_index":2}'), ('released','offline','expiring','{"machine_index":3}'),
	 ('late','offline','expiring_soon','{"machine_index":0}'), ('extended','offline','expiring','{"machine_index":5}'),
	 ('job','offline','job_reminder','{"machine_index":0,"job_id":"ended"}')
	 ) x(id,rental,status,payload)`)
	assertNoAlert := func() {
		t.Helper()
		now := time.Now().UTC()
		s, err := db.ComputeOpsSnapshot(ctx, now.Add(-48*time.Hour), now, now)
		if err != nil || s.Overview.Summary.Undelivered != 0 {
			t.Fatalf("expired receipts counted by ops: %+v, %v", s, err)
		}
	}
	assertNoAlert()
	if rows, err := db.ListUndeliveredECSRentalReceipts(ctx, 50); err != nil || len(rows) != 0 {
		t.Fatalf("stale: %+v, %v", rows, err)
	}
	if err := db.MarkECSRentalReceiptDelivered(ctx, "hard"); err != nil {
		t.Fatal(err)
	}
	if err := db.TouchECSRentalReceiptDelivery(ctx, "hard"); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := db.db.QueryRow(`SELECT count(*) FROM ecs_rental_receipts WHERE suppressed_at IS NOT NULL
	 AND delivered_at IS NULL AND delivery_attempts=0`).Scan(&n); err != nil || n != 7 {
		t.Fatalf("suppression count %d: %v", n, err)
	}
	assertNoAlert()
	exec(`INSERT INTO ecs_rental_receipts(receipt_id,rental_id,status,payload_json,created_at)
	 SELECT id,rental,status,payload::jsonb,now() FROM (VALUES
	 ('ready','offline','ready','{"machine_index":0}'), ('grace','offline','expiring','{"machine_index":0}'),
	 ('soon','offline','expiring_soon','{"machine_index":5}'),('running','offline','job_reminder','{"machine_index":0,"job_id":"ongoing"}'),
	 ('legacy','offline','ready','{}'),('unknown','offline','ready','{"machine_index":4}'),
	 ('invalid','offline','ready','{"machine_index":999999999999999999999999}'),('future','online','future_event','{}'),
	 ('settled','online','settled','{}'),('failed','online','failed','{}'),
	 ('success','offline','job_completed','{"machine_index":1}'),('error','offline','job_failed','{"machine_index":3}')
	 ) x(id,rental,status,payload)`)
	if rows, err := db.ListUndeliveredECSRentalReceipts(ctx, 50); err != nil || len(rows) != 12 {
		t.Fatalf("lost valid, terminal or ambiguous receipts: %+v, %v", rows, err)
	}
}
