package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/db/postgres"
	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func TestYearReviewPostgresContract(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("CATS_YEAR_REVIEW_TEST_PG_DSN"))
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("CATS_PG_TEST_DSN"))
	}
	if dsn == "" {
		t.Skip("set CATS_YEAR_REVIEW_TEST_PG_DSN or CATS_PG_TEST_DSN for real PostgreSQL year-review contract")
	}

	rawDB, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatalf("open raw pgx: %v", err)
	}
	defer rawDB.Close()

	schemaName := fmt.Sprintf("yr_contract_%d", time.Now().UnixNano())
	if _, err := rawDB.Exec(`CREATE SCHEMA ` + schemaName); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	defer rawDB.Exec(`DROP SCHEMA IF EXISTS ` + schemaName + ` CASCADE`)

	scopedDSN := dsn
	if strings.Contains(scopedDSN, "://") {
		sep := "?"
		if strings.Contains(scopedDSN, "?") {
			sep = "&"
		}
		scopedDSN += sep + "search_path=" + schemaName
	} else {
		scopedDSN += " search_path=" + schemaName
	}

	adapter := new(postgres.Adapter)
	if err := adapter.Open(scopedDSN); err != nil {
		t.Fatalf("adapter.Open: %v", err)
	}
	defer adapter.Close()
	if err := adapter.CreateSchema(); err != nil {
		t.Fatalf("adapter.CreateSchema: %v", err)
	}

	db, err := sql.Open("pgx", scopedDSN)
	if err != nil {
		t.Fatalf("open scoped pgx: %v", err)
	}
	defer db.Close()

	execSQL := func(q string, args ...interface{}) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatalf("exec %q: %v", q, err)
		}
	}

	fetchReview := func(uid int64) types.YearReview {
		t.Helper()
		h := NewYearReviewHandler(adapter)
		h.now = func() time.Time { return mustShanghaiTime(t, "2026-12-25 12:00:00") }
		rec := httptest.NewRecorder()
		h.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", uid))
		if rec.Code != http.StatusOK {
			t.Fatalf("uid=%d status=%d body=%s", uid, rec.Code, rec.Body.String())
		}
		var out types.YearReview
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal review: %v", err)
		}
		return out
	}

	execSQL(`
		INSERT INTO users(id, username, display_name, account_type, pass_hash, created_at) VALUES
			(7, 'owner', '陈默', 'human', '', '2025-06-01T00:00:00Z'),
			(8, 'invitee', '林新', 'human', '', '2025-06-01T00:00:00Z'),
			(9, 'xiaoba', '小八', 'bot', '', '2025-06-01T00:00:00Z'),
			(10, 'only2027', '未来用户', 'human', '', '2026-12-01T00:00:00Z'),
			(11, 'silent_invitee', '静默受邀人', 'human', '', '2025-06-01T00:00:00Z'),
			(701, 'wx_actor_701', '陈默微信', 'human', '', '2026-01-05T00:00:00Z'),
			(702, 'fs_actor_702', '陈默飞书', 'human', '', '2026-01-05T00:00:00Z');
		INSERT INTO bot_config(user_id, owner_id, role) VALUES (9, 7, 'general');
		INSERT INTO topics(id, type) VALUES ('p2p_7_9', 'p2p'), ('p2p_701_9', 'p2p');
		INSERT INTO channel_agent_bindings(channel, channel_user_id, actor_uid, canonical_uid, owner_uid, agent_uid, status) VALUES
			('weixin', 'wx_u7', 701, 7, 7, 9, 'active');
	`)

	// 1. Item 5: Three messages on a single day must NOT unlock full mode.
	execSQL(`INSERT INTO messages(topic_id, from_uid, content, created_at)
		SELECT 'p2p_7_9', 7, 'question', '2026-11-01T02:00:00Z' FROM generate_series(1, 3)`)
	rSameDay := fetchReview(7)
	if rSameDay.Mode != "starter" || rSameDay.ActiveDays != 1 || rSameDay.UserMessages != 3 {
		t.Fatalf("three same-day questions: mode=%s days=%d msgs=%d, want starter/1/3",
			rSameDay.Mode, rSameDay.ActiveDays, rSameDay.UserMessages)
	}

	// 2. Item 2: >2,000 topics and >25,000 unrelated group messages must NOT erase personal activity.
	execSQL(`
		INSERT INTO messages(topic_id, from_uid, content, created_at) VALUES
			('p2p_7_9', 7, 'nov2', '2026-11-02T03:00:00Z'),
			('p2p_7_9', 7, 'nov3', '2026-11-03T03:00:00Z');
		INSERT INTO topics(id, type)
			SELECT 'grp_' || g, 'group' FROM generate_series(1, 2105) g;
		INSERT INTO "groups"(id, name, owner_id, group_kind, created_at)
			SELECT g, 'shared_group_' || g, 8, 'standard', '2026-01-15T00:00:00Z'::timestamptz + (g || ' seconds')::interval
			FROM generate_series(1, 2104) g;
		INSERT INTO "groups"(id, name, owner_id, group_kind, created_at) VALUES
			(2105, '早期个人独立任务', 7, 'agent_task', '2026-01-02T00:00:00Z');
		INSERT INTO group_members(group_id, user_id, role)
			SELECT g, 7, 'member' FROM generate_series(1, 2104) g;
		INSERT INTO group_members(group_id, user_id, role)
			SELECT g, 8, 'owner' FROM generate_series(1, 2104) g;
		INSERT INTO group_members(group_id, user_id, role) VALUES
			(2105, 7, 'owner'), (2105, 9, 'member');
		INSERT INTO messages(topic_id, from_uid, content, created_at) VALUES
			('grp_2105', 7, 'task beyond 2000 topic cap', '2026-12-10T04:00:00Z');
		INSERT INTO messages(topic_id, from_uid, content, created_at)
			SELECT 'grp_1', 8, 'unrelated busy chat', '2026-02-01T01:00:00Z' FROM generate_series(1, 25500);
	`)
	rBusy := fetchReview(7)
	if rBusy.Mode != "full" || rBusy.ActiveDays != 4 || rBusy.UserMessages != 6 {
		t.Fatalf("after 2105 topics + 25500 unrelated group rows: mode=%s days=%d msgs=%d, want full/4/6",
			rBusy.Mode, rBusy.ActiveDays, rBusy.UserMessages)
	}
	// Also verify user 8's own 25,500 messages across keyset pages were counted completely without 25,000 cap truncation,
	// AND streamed page-by-page with zero rows retained in facts.Messages.
	rUser8FullYear := fetchReview(8)
	if rUser8FullYear.UserMessages != 25500 {
		t.Fatalf("pagination truncated user 8's 25500 messages: got %d, want 25500", rUser8FullYear.UserMessages)
	}

	readStatCounter := func(table, expr string) int64 {
		t.Helper()
		_, _ = db.Exec(`SELECT pg_stat_force_next_flush()`)
		var val int64
		q := fmt.Sprintf(`SELECT COALESCE(%s, 0) FROM pg_stat_user_tables WHERE schemaname = $1 AND relname = $2`, expr)
		if err := db.QueryRow(q, schemaName, table).Scan(&val); err != nil {
			t.Fatalf("query pg_stat_user_tables(%s, %s): %v", table, expr, err)
		}
		return val
	}

	msgReadsBefore := readStatCounter("messages", "seq_tup_read + idx_tup_fetch")

	probeAdapter := new(postgres.Adapter)
	if err := probeAdapter.Open(scopedDSN); err != nil {
		t.Fatalf("probeAdapter.Open: %v", err)
	}
	streamedCount := 0
	rawFacts8, err := probeAdapter.LoadYearReviewFacts(
		context.Background(),
		8,
		time.Date(2026, time.January, 1, 0, 0, 0, 0, yearReviewCST).UTC(),
		time.Date(2027, time.January, 1, 0, 0, 0, 0, yearReviewCST).UTC(),
		func(m store.YearReviewMessageFact) {
			streamedCount++
			if len(m.Metadata) != 0 {
				t.Fatalf("expected streamed message row not to carry raw metadata bytes, got %d bytes", len(m.Metadata))
			}
		},
	)
	_ = probeAdapter.Close() // Closing flushes backend stats to pg_stat_user_tables deterministically.
	if err != nil {
		t.Fatalf("LoadYearReviewFacts(8): %v", err)
	}
	if len(rawFacts8.Messages) != 0 || streamedCount != 25500 {
		t.Fatalf("expected O(1) streaming with 0 retained rows and 25500 streamed rows, got retained=%d streamed=%d", len(rawFacts8.Messages), streamedCount)
	}
	msgReadsDelta := readStatCounter("messages", "seq_tup_read + idx_tup_fetch") - msgReadsBefore
	if msgReadsDelta > 40000 {
		t.Fatalf("non-linear message tuple scan detected for 25500 rows: read %d tuples (want <= 40000 linear scan, not O(P^2) re-paging)", msgReadsDelta)
	}

	// 3. Item 4: Internal runtime rows (thinking / tool_use / tool_result) must not count as replies,
	// and malformed/scalar/null JSONB shapes in content_blocks or metadata must never fail with 500.
	execSQL(`
		INSERT INTO channel_group_bindings(channel, channel_user_id, actor_uid, canonical_uid, group_id, topic_id, status) VALUES
			('feishu', 'fs_u7', 702, 7, 1, 'grp_1', 'active');
		INSERT INTO messages(topic_id, from_uid, content, content_blocks, metadata, created_at) VALUES
			('p2p_7_9', 9, 'thinking', '[{"type":"thinking","thinking":"processing"}]', 'null'::jsonb, '2026-11-04T02:00:00Z'),
			('p2p_7_9', 9, 'read_file', '[{"type":"tool_use","name":"read_file","id":"t1","input":"non_object_input"}]', '[]'::jsonb, '2026-11-04T02:00:01Z'),
			('p2p_7_9', 9, 'result', '[{"type":"tool_result","tool_use_id":"t1","content":"ok"}, null, "scalar_elem"]', '"scalar_meta"'::jsonb, '2026-11-04T02:00:02Z'),
			('p2p_7_9', 9, 'final visible answer', '{}'::jsonb, NULL, '2026-11-04T02:00:03Z');
	`)
	gmSeqBeforeOwner := readStatCounter("group_members", "seq_scan")
	ownerProbe := new(postgres.Adapter)
	if err := ownerProbe.Open(scopedDSN); err != nil {
		t.Fatalf("ownerProbe.Open: %v", err)
	}
	_, err = ownerProbe.LoadYearReviewFacts(
		context.Background(),
		7,
		time.Date(2026, time.January, 1, 0, 0, 0, 0, yearReviewCST).UTC(),
		time.Date(2027, time.January, 1, 0, 0, 0, 0, yearReviewCST).UTC(),
		nil,
	)
	_ = ownerProbe.Close()
	if err != nil {
		t.Fatalf("ownerProbe.LoadYearReviewFacts(7): %v", err)
	}
	if gotSeq := readStatCounter("group_members", "seq_scan") - gmSeqBeforeOwner; gotSeq != 0 {
		t.Fatalf("expected 0 sequential scans on group_members for agent_task owner, got %d", gotSeq)
	}
	rRuntime := fetchReview(7)
	if rRuntime.PartnerReplies != 1 || rRuntime.Execution.TotalToolCalls != 1 {
		t.Fatalf("runtime rows: replies=%d tools=%d, want 1 visible reply and 1 tool call",
			rRuntime.PartnerReplies, rRuntime.Execution.TotalToolCalls)
	}
	if rRuntime.TopPartner == nil || rRuntime.TopPartner.Turns != 1 {
		t.Fatalf("top partner turns=%+v, want 1", rRuntime.TopPartner)
	}

	// 4. Item 8: Revoked device bindings & stale selection pointing to revoked device must be excluded,
	// even when historical tool_use blocks carry input.target referencing those revoked devices.
	execSQL(`
		INSERT INTO group_device_share_bindings(owner_uid, device_id, epoch, active, revoked_before_ms) VALUES
			(7, 'revoked-dev-1', 2, false, 100),
			(7, 'revoked-dev-2', 2, false, 100);
		INSERT INTO conversation_device_selections(actor_uid, session_key, device_id, revision, source, updated_at_ms, owner_uid) VALUES
			(7, 'sess-old', 'revoked-dev-1', 'r1', 'manual', 100, 7);
		INSERT INTO messages(topic_id, from_uid, content, content_blocks, created_at) VALUES
			('p2p_7_9', 9, 'read_file', '[{"type":"tool_use","name":"read_file","id":"past1","input":{"target":"revoked-dev-1"}}]', '2026-10-04T02:00:00Z'),
			('p2p_7_9', 9, 'write_file', '[{"type":"tool_use","name":"write_file","id":"past2","input":{"target":"revoked-dev-2"}}]', '2026-10-05T02:00:00Z');
	`)
	rRevoked := fetchReview(7)
	if rRevoked.Execution.RemoteTargetCalls != 2 {
		t.Fatalf("historical remote_target_calls=%d, want 2", rRevoked.Execution.RemoteTargetCalls)
	}
	if rRevoked.Execution.AuthorizedDevices != 0 {
		t.Fatalf("revoked devices with historical uses counted as active: authorized_devices=%d, want 0", rRevoked.Execution.AuthorizedDevices)
	}
	if rRevoked.Archetype.ID == "cross_device_commander" {
		t.Fatalf("revoked devices with historical uses promoted archetype to cross_device_commander: %+v", rRevoked.Archetype)
	}

	// 5. Item 3: Multi-human agent_task must use direct-reply & personal scope for BOTH invitee and owner.
	execSQL(`
		INSERT INTO topics(id, type) VALUES ('grp_3000', 'group');
		INSERT INTO "groups"(id, name, owner_id, group_kind, created_at) VALUES
			(3000, '共享机密并购任务', 7, 'agent_task', '2026-11-05T01:00:00Z');
		INSERT INTO group_members(group_id, user_id, role) VALUES
			(3000, 7, 'owner'), (3000, 8, 'member'), (3000, 11, 'member'), (3000, 9, 'member');
		INSERT INTO messages(id, topic_id, from_uid, content, created_at) VALUES
			(90001, 'grp_3000', 7, 'owner prompt', '2026-11-05T02:00:00Z');
		INSERT INTO messages(id, topic_id, from_uid, content, reply_to, content_blocks, created_at) VALUES
			(90002, 'grp_3000', 9, 'done for owner', 90001, '[{"type":"tool_use","name":"read_file","id":"to1"},{"type":"text","text":"done for owner"}]', '2026-11-05T02:00:10Z');
		INSERT INTO file_version_bindings(topic_id, source_message_id, source_attachment_index, source_file_key, latest_file_key, latest_url, latest_name, latest_mime_type, updated_by_uid, created_at, updated_at) VALUES
			('grp_3000', 90001, 0, 'k1', 'k2', '/u/k2', 'owner.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 7, '2026-11-05T02:05:00Z', '2026-11-05T02:05:00Z');
		INSERT INTO wiki_catalog(id, bot_uid, topic_id, title, created_at, revision) VALUES
			('w_shared_task', 9, 'grp_3000', '共享任务内部纪要', '2026-11-05T02:06:00.000000Z', '1');
	`)
	rSilentInvitee := fetchReview(11)
	if rSilentInvitee.Mode != "starter" || rSilentInvitee.PartnerReplies != 0 || rSilentInvitee.Execution.TotalToolCalls != 0 || rSilentInvitee.Deliverables.OfficeRevisions != 0 || rSilentInvitee.Memory.WikiCount != 0 {
		t.Fatalf("silent invitee got credit from multi-human agent_task: %+v", rSilentInvitee)
	}
	for _, h := range rSilentInvitee.Deliverables.TaskHighlights {
		if h == "共享机密并购任务" {
			t.Fatalf("multi-human agent_task title leaked to invitee: %v", rSilentInvitee.Deliverables.TaskHighlights)
		}
	}

	// Now invitee 8 speaks in grp_3000 and bot 9 replies to invitee 8 + invitee 8 edits an Office doc:
	// Owner 7 MUST NOT get invitee 8's bot reply, tool call, Office binding, or shared task/wiki titles!
	execSQL(`
		INSERT INTO messages(id, topic_id, from_uid, content, created_at) VALUES
			(90003, 'grp_3000', 8, 'invitee prompt', '2026-11-06T02:00:00Z');
		INSERT INTO messages(id, topic_id, from_uid, content, reply_to, content_blocks, created_at) VALUES
			(90004, 'grp_3000', 9, 'done for invitee', 90003, '[{"type":"tool_use","name":"execute_shell","id":"ti1"},{"type":"text","text":"done for invitee"}]', '2026-11-06T02:00:10Z');
		INSERT INTO file_version_bindings(topic_id, source_message_id, source_attachment_index, source_file_key, latest_file_key, latest_url, latest_name, latest_mime_type, updated_by_uid, created_at, updated_at) VALUES
			('grp_3000', 90003, 0, 'k3', 'k4', '/u/k4', 'invitee.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 8, '2026-11-06T02:05:00Z', '2026-11-06T02:05:00Z');
	`)
	rOwnerAfterInvitee := fetchReview(7)
	if rOwnerAfterInvitee.Execution.CommandActions != 0 {
		t.Fatalf("owner got invitee's execute_shell tool call in multi-human agent_task: %+v", rOwnerAfterInvitee.Execution)
	}
	if rOwnerAfterInvitee.Deliverables.OfficeRevisions != 1 {
		t.Fatalf("owner office_revisions=%d, want 1 (must exclude invitee's binding in multi-human agent_task)", rOwnerAfterInvitee.Deliverables.OfficeRevisions)
	}
	if rOwnerAfterInvitee.Memory.WikiCount != 0 {
		t.Fatalf("owner wiki_count=%d, want 0 (multi-human agent_task wiki must not be treated as private memory)", rOwnerAfterInvitee.Memory.WikiCount)
	}
	for _, h := range rOwnerAfterInvitee.Deliverables.TaskHighlights {
		if h == "共享机密并购任务" {
			t.Fatalf("multi-human agent_task title leaked into owner's private TaskHighlights: %v", rOwnerAfterInvitee.Deliverables.TaskHighlights)
		}
	}

	// Even after guests leave group_members, historical human participation in grp_3000 must keep
	// guest replies, tool calls, Office bindings, wiki entries, and task titles isolated from owner 7.
	if err := adapter.RemoveGroupMember(3000, 8); err != nil {
		t.Fatalf("RemoveGroupMember(3000, 8): %v", err)
	}
	if err := adapter.RemoveGroupMember(3000, 11); err != nil {
		t.Fatalf("RemoveGroupMember(3000, 11): %v", err)
	}
	rOwnerAfterGuestsLeave := fetchReview(7)
	if rOwnerAfterGuestsLeave.PartnerReplies != rOwnerAfterInvitee.PartnerReplies {
		t.Fatalf("after guests left, owner partner_replies changed from %d to %d", rOwnerAfterInvitee.PartnerReplies, rOwnerAfterGuestsLeave.PartnerReplies)
	}
	if rOwnerAfterGuestsLeave.Execution.TotalToolCalls != rOwnerAfterInvitee.Execution.TotalToolCalls || rOwnerAfterGuestsLeave.Execution.CommandActions != 0 {
		t.Fatalf("after guests left, owner absorbed guest tool calls: before=%+v after=%+v", rOwnerAfterInvitee.Execution, rOwnerAfterGuestsLeave.Execution)
	}
	if rOwnerAfterGuestsLeave.Deliverables.OfficeRevisions != 1 {
		t.Fatalf("after guests left, owner office_revisions=%d, want 1", rOwnerAfterGuestsLeave.Deliverables.OfficeRevisions)
	}
	if rOwnerAfterGuestsLeave.Memory.WikiCount != 0 {
		t.Fatalf("after guests left, owner wiki_count=%d, want 0", rOwnerAfterGuestsLeave.Memory.WikiCount)
	}
	for _, h := range rOwnerAfterGuestsLeave.Deliverables.TaskHighlights {
		if h == "共享机密并购任务" {
			t.Fatalf("after guests left, multi-human agent_task title leaked into owner TaskHighlights: %v", rOwnerAfterGuestsLeave.Deliverables.TaskHighlights)
		}
	}

	// Also verify an Office-only guest who never sent a message and later left group_members
	// still keeps that agent_task classified as multi-human (no wiki/title/Office leak to owner).
	execSQL(`
		INSERT INTO topics(id, type) VALUES ('grp_3099', 'group');
		INSERT INTO "groups"(id, name, owner_id, group_kind, created_at) VALUES
			(3099, '访客仅改文档后离群任务', 7, 'agent_task', '2026-11-07T01:00:00Z');
		INSERT INTO group_members(group_id, user_id, role) VALUES
			(3099, 7, 'owner'), (3099, 8, 'member'), (3099, 9, 'member');
		INSERT INTO messages(id, topic_id, from_uid, content, msg_type, metadata, created_at) VALUES
			(90010, 'grp_3099', 7, 'upload draft', 'file', '{"file_annotations":{"v":1},"huge_payload":"ignored"}', '2026-11-07T02:00:00Z');
		INSERT INTO file_version_bindings(topic_id, source_message_id, source_attachment_index, source_file_key, latest_file_key, latest_url, latest_name, latest_mime_type, updated_by_uid, created_at, updated_at) VALUES
			('grp_3099', 90010, 0, 'ko1', 'ko2', '/u/ko2', 'guest_edit.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 8, '2026-11-07T02:10:00Z', '2026-11-07T02:10:00Z');
		INSERT INTO wiki_catalog(id, bot_uid, topic_id, title, created_at, revision) VALUES
			('w_office_guest_task', 9, 'grp_3099', '访客改文档共享记忆', '2026-11-07T02:15:00.000000Z', '1');
	`)
	if err := adapter.RemoveGroupMember(3099, 8); err != nil {
		t.Fatalf("RemoveGroupMember(3099, 8): %v", err)
	}
	rOwnerAfterOfficeGuestLeaves := fetchReview(7)
	if rOwnerAfterOfficeGuestLeaves.Deliverables.AnnotatedReviews != 1 {
		t.Fatalf("expected SQL has_annotations to count owner's annotated file msg once, got %d", rOwnerAfterOfficeGuestLeaves.Deliverables.AnnotatedReviews)
	}
	if rOwnerAfterOfficeGuestLeaves.Deliverables.OfficeRevisions != 1 {
		t.Fatalf("expected departed guest's Office binding in grp_3099 to stay excluded, got office_revisions=%d", rOwnerAfterOfficeGuestLeaves.Deliverables.OfficeRevisions)
	}
	if rOwnerAfterOfficeGuestLeaves.Memory.WikiCount != 0 {
		t.Fatalf("expected wiki in grp_3099 with departed Office guest to stay excluded, got wiki_count=%d", rOwnerAfterOfficeGuestLeaves.Memory.WikiCount)
	}
	for _, h := range rOwnerAfterOfficeGuestLeaves.Deliverables.TaskHighlights {
		if h == "访客仅改文档后离群任务" {
			t.Fatalf("departed Office guest's agent_task title leaked into owner TaskHighlights: %v", rOwnerAfterOfficeGuestLeaves.Deliverables.TaskHighlights)
		}
	}

	// 6. Item 6: Shanghai year boundaries [2026-01-01 00:00:00+08, 2027-01-01 00:00:00+08) & full counts > LIMIT.
	execSQL(`
		INSERT INTO projects(owner_uid, name, created_at, updated_at)
			SELECT 7, 'proj_2026_' || n, '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z' FROM generate_series(1, 21) n;
		INSERT INTO projects(owner_uid, name, created_at, updated_at) VALUES
			(7, 'proj_2025_last_sec', '2025-12-31T15:59:59Z', '2025-12-31T15:59:59Z'),
			(7, 'proj_2026_first_sec', '2025-12-31T16:00:00Z', '2025-12-31T16:00:00Z'),
			(7, 'proj_2027_first_sec', '2026-12-31T16:00:00Z', '2026-12-31T16:00:00Z');

		INSERT INTO wiki_catalog(id, bot_uid, topic_id, title, created_at, revision)
			SELECT 'w_2026_' || n, 9, 'p2p_7_9', 'memo_' || n, '2026-05-01T00:00:00.000000Z', '1' FROM generate_series(1, 51) n;
		INSERT INTO wiki_catalog(id, bot_uid, topic_id, title, created_at, revision) VALUES
			('w_2025_edge', 9, 'p2p_7_9', 'memo_2025_edge', '2025-12-31T15:59:59.999999Z', '1'),
			('w_2026_edge', 9, 'p2p_7_9', 'memo_2026_edge', '2025-12-31T16:00:00.000000Z', '1'),
			('w_2027_edge', 9, 'p2p_7_9', 'memo_2027_edge', '2026-12-31T16:00:00.000000Z', '1');

		INSERT INTO topics(id, type) VALUES ('grp_3001', 'group'), ('grp_3002', 'group');
		INSERT INTO "groups"(id, name, owner_id, group_kind, created_at) VALUES
			(3001, '2025旧任务标题', 7, 'agent_task', '2025-12-31T15:59:59Z'),
			(3002, '2027新任务标题', 7, 'agent_task', '2026-12-31T16:00:00Z');
		INSERT INTO group_members(group_id, user_id, role) VALUES
			(3001, 7, 'owner'), (3001, 9, 'member'),
			(3002, 7, 'owner'), (3002, 9, 'member');

		INSERT INTO projects(owner_uid, name, created_at, updated_at) VALUES
			(10, 'only_2027_project', '2027-02-01T00:00:00Z', '2027-02-01T00:00:00Z');
	`)

	rCounts := fetchReview(7)
	if rCounts.Deliverables.ProjectsCount != 22 {
		t.Fatalf("projects_count=%d, want 22 (21 mid-year + 1 exact Shanghai start boundary, uncapped by LIMIT 20)", rCounts.Deliverables.ProjectsCount)
	}
	if rCounts.Memory.WikiCount != 52 {
		t.Fatalf("wiki_count=%d, want 52 (51 mid-year + 1 exact Shanghai start boundary, uncapped by LIMIT 50)", rCounts.Memory.WikiCount)
	}
	for _, p := range rCounts.Deliverables.ProjectNames {
		if p == "proj_2025_last_sec" || p == "proj_2027_first_sec" {
			t.Fatalf("out-of-year project leaked into highlights: %v", rCounts.Deliverables.ProjectNames)
		}
	}
	for _, th := range rCounts.Deliverables.TaskHighlights {
		if th == "2025旧任务标题" || th == "2027新任务标题" {
			t.Fatalf("out-of-year inactive agent_task leaked into highlights: %v", rCounts.Deliverables.TaskHighlights)
		}
	}

	rOnly2027 := fetchReview(10)
	if rOnly2027.Mode != "starter" || rOnly2027.Deliverables.ProjectsCount != 0 {
		t.Fatalf("user with only 2027 project: mode=%s projects=%d, want starter/0", rOnly2027.Mode, rOnly2027.Deliverables.ProjectsCount)
	}
}
