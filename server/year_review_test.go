package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

type fakeYearReviewStore struct {
	store.Store
	users          map[int64]*types.User
	rawByUser      map[int64]*store.YearReviewRawFacts
	streamMessages bool
	delay          time.Duration
	calls          int
	atomicCalls    atomic.Int32
	err            error
}

func (s *fakeYearReviewStore) GetUser(uid int64) (*types.User, error) {
	if s.users == nil {
		return nil, nil
	}
	return s.users[uid], nil
}

func (s *fakeYearReviewStore) LoadYearReviewFacts(
	ctx context.Context,
	uid int64,
	start, end time.Time,
	visit store.YearReviewMessageVisitor,
) (*store.YearReviewRawFacts, error) {
	s.atomicCalls.Add(1)
	s.calls = int(s.atomicCalls.Load())
	if s.delay > 0 {
		select {
		case <-time.After(s.delay):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if s.err != nil {
		return nil, s.err
	}
	raw := s.rawByUser[uid]
	if raw == nil {
		return &store.YearReviewRawFacts{}, nil
	}
	_ = start
	_ = end
	if s.streamMessages {
		actorSet := map[int64]bool{uid: true}
		for _, linked := range raw.LinkedActorUIDs {
			if linked > 0 {
				actorSet[linked] = true
			}
		}
		userMsgIDs := make(map[int64]bool, len(raw.Messages))
		for _, m := range raw.Messages {
			if (m.IsActorSender || actorSet[m.FromUID]) && m.ID > 0 {
				userMsgIDs[m.ID] = true
			}
		}
		for _, m := range raw.Messages {
			streamed := m
			streamed.IsActorSender = streamed.IsActorSender || actorSet[streamed.FromUID]
			streamed.DirectReplyToActor = streamed.DirectReplyToActor || (!streamed.IsPrivateTask && streamed.IsBotSender && streamed.ReplyTo > 0 && userMsgIDs[streamed.ReplyTo])
			streamed.HasAnnotations = streamed.HasAnnotations || messageHasAnnotations(streamed.Metadata)
			streamed.Metadata = nil
			if visit != nil {
				visit(streamed)
			}
		}
		cloned := *raw
		cloned.Messages = nil
		return &cloned, nil
	}
	return raw, nil
}

func yearReviewReq(method, target string, uid int64) *http.Request {
	req := httptest.NewRequest(method, target, nil)
	if uid > 0 {
		req = req.WithContext(context.WithValue(req.Context(), uidKey, uid))
	}
	return req
}

func mustShanghaiTime(t *testing.T, value string) time.Time {
	t.Helper()
	loc := time.FixedZone("CST", 8*3600)
	parsed, err := time.ParseInLocation("2006-01-02 15:04:05", value, loc)
	if err != nil {
		t.Fatalf("parse time %q: %v", value, err)
	}
	return parsed.UTC()
}

func TestYearReviewAuthAndValidationGates(t *testing.T) {
	db := &fakeYearReviewStore{
		users: map[int64]*types.User{
			7:  {ID: 7, Username: "alice", DisplayName: "Alice", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-03-01 10:00:00")},
			99: {ID: 99, Username: "xiaoba", DisplayName: "小八", AccountType: types.AccountBot, CreatedAt: mustShanghaiTime(t, "2026-03-01 10:00:00")},
		},
	}
	handler := NewYearReviewHandler(db)
	handler.now = func() time.Time { return mustShanghaiTime(t, "2026-12-24 20:00:00") }

	// Unauthenticated caller must get 401.
	rec := httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review", 0))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d, want 401", rec.Code)
	}

	// Non-GET must get 405.
	rec = httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodPost, "/api/me/year-review", 7))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST status=%d, want 405", rec.Code)
	}

	// Bot account must get 403 (human-only feature).
	rec = httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review", 99))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("bot status=%d, want 403", rec.Code)
	}

	// Out-of-range year must get 400.
	rec = httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2024", 7))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid year status=%d, want 400", rec.Code)
	}
}

func TestYearReviewStarterModeForSparseAccount(t *testing.T) {
	db := &fakeYearReviewStore{
		users: map[int64]*types.User{
			8: {
				ID:          8,
				Username:    "newcomer",
				DisplayName: "林新",
				AccountType: types.AccountHuman,
				CreatedAt:   mustShanghaiTime(t, "2026-12-20 09:00:00"),
			},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			8: {
				OwnedBots: []store.YearReviewPartnerBot{
					{UID: 101, DisplayName: "小八", Role: "general", IsOwned: true},
				},
				Messages: []store.YearReviewMessageFact{
					{ID: 1, TopicID: "p2p_8_101", IsPrivateTask: true, FromUID: 8, MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-12-20 09:05:00")},
				},
			},
		},
	}
	handler := NewYearReviewHandler(db)
	handler.now = func() time.Time { return mustShanghaiTime(t, "2026-12-24 18:00:00") }

	rec := httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review", 8))
	if rec.Code != http.StatusOK {
		t.Fatalf("starter status=%d body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "private, no-store" {
		t.Fatalf("Cache-Control=%q, want private, no-store", got)
	}

	var summary types.YearReview
	if err := json.Unmarshal(rec.Body.Bytes(), &summary); err != nil {
		t.Fatalf("unmarshal starter summary: %v", err)
	}
	if summary.Mode != "starter" {
		t.Fatalf("mode=%q, want starter", summary.Mode)
	}
	if summary.Year != 2026 {
		t.Fatalf("year=%d, want 2026", summary.Year)
	}
	if summary.CompanionDays != 5 {
		t.Fatalf("companion_days=%d, want 5", summary.CompanionDays)
	}
	if summary.Archetype.ID != "new_partner" {
		t.Fatalf("archetype.id=%q, want new_partner", summary.Archetype.ID)
	}
	if len(summary.Chapters) != 0 {
		t.Fatalf("starter chapters=%v, want empty", summary.Chapters)
	}
	if summary.TopPartner == nil || summary.TopPartner.DisplayName != "小八" {
		t.Fatalf("starter top_partner=%+v, want 小八", summary.TopPartner)
	}
}

func TestYearReviewFullAggregationAndGroupPrivacyIsolation(t *testing.T) {
	rawBlocksExec, _ := json.Marshal([]types.ContentBlock{
		{Type: "thinking", Thinking: "checking logs"},
		{Type: "tool_use", ID: "t1", Name: "read_file", Input: map[string]interface{}{"file_path": "server/app.go", "target": "office-mac"}},
		{Type: "tool_result", ToolUseID: "t1", Content: "ok"},
		{Type: "tool_use", ID: "t2", Name: "execute_shell", Input: map[string]interface{}{"command": "go test ./...", "target": "home-linux"}},
		{Type: "tool_use", ID: "t3", Name: "spawn_subagent", Input: map[string]interface{}{"task": "audit schema"}},
		{Type: "tool_use", ID: "t4", Name: "catslog_knowledge_recall", Input: map[string]interface{}{"query": "migration gate"}},
		{Type: "text", Text: "已完成跨环境检查并整理结果。"},
	})
	rawBlocksOtherMember, _ := json.Marshal([]types.ContentBlock{
		{Type: "tool_use", ID: "t9", Name: "execute_shell", Input: map[string]interface{}{"command": "rm -rf tmp", "target": "stranger-pc"}},
		{Type: "text", Text: "已处理其他成员请求。"},
	})
	rawBlocksDirectGroupReply, _ := json.Marshal([]types.ContentBlock{
		{Type: "tool_use", ID: "t10", Name: "write_file", Input: map[string]interface{}{"file_path": "report.md"}},
		{Type: "text", Text: "报告已写入。"},
	})
	rawAnnotatedMeta, _ := json.Marshal(map[string]interface{}{
		"file_annotations": map[string]interface{}{"version": 1},
	})

	db := &fakeYearReviewStore{
		users: map[int64]*types.User{
			7: {
				ID:          7,
				Username:    "chen",
				DisplayName: "陈默",
				AvatarURL:   "/uploads/chen.png",
				AccountType: types.AccountHuman,
				CreatedAt:   mustShanghaiTime(t, "2026-02-20 10:00:00"),
			},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			7: {
				LinkedActorUIDs:    []int64{7001}, // Bound WeChat actor UID
				ConnectedChannels:  []string{"weixin", "feishu"},
				AuthorizedDeviceID: []string{"office-mac", "home-linux"},
				OwnedBots: []store.YearReviewPartnerBot{
					{UID: 42, DisplayName: "小八", AvatarURL: "/uploads/xiaoba.png", Role: "general", IsOwned: true},
				},
				PartnerBots: map[int64]store.YearReviewPartnerBot{
					42: {UID: 42, DisplayName: "小八", AvatarURL: "/uploads/xiaoba.png", Role: "general", IsOwned: true},
					55: {UID: 55, DisplayName: "审稿专员", Role: "reviewer", IsOwned: false},
				},
				ProjectNames:        []string{"Q4 财报自动化", "跨端构建流水线"},
				PrivateTaskTitles:   []string{"修复生产迁移锁超时", "整理周会纪要 PPT", "不该暴露的群聊名将被过滤在Store之外"},
				CollaborativeGroups: 2,
				OfficeRevisions:     3,
				ArtifactTagsCount:   4,
				WikiCount:           5,
				WikiTitles:          []string{"PostgreSQL 发布门禁规范", "周报排版偏好"},
				SkillEvolutions:     2,
				SkillPublications:   1,
				Messages: []store.YearReviewMessageFact{
					// Streak of 3 days in March (including late night 23:40 CST and WeChat actor 7001)
					{ID: 10, TopicID: "grp_1", IsPrivateTask: true, FromUID: 7, MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-03-10 23:40:00")},
					{ID: 11, TopicID: "grp_1", IsPrivateTask: true, FromUID: 42, IsBotSender: true, MsgType: "text", ContentBlocks: rawBlocksExec, CreatedAt: mustShanghaiTime(t, "2026-03-10 23:41:00")},
					{ID: 12, TopicID: "grp_1", IsPrivateTask: true, FromUID: 7001, MsgType: "file", Metadata: rawAnnotatedMeta, CreatedAt: mustShanghaiTime(t, "2026-03-11 14:20:00")},
					{ID: 13, TopicID: "grp_1", IsPrivateTask: true, FromUID: 42, IsBotSender: true, MsgType: "file", CreatedAt: mustShanghaiTime(t, "2026-03-11 14:22:00")},
					{ID: 14, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, MsgType: "voice", CreatedAt: mustShanghaiTime(t, "2026-03-12 15:10:00")},
					// Shared multi-person group grp_99:
					// Message 20 is from stranger UID 88 -> MUST NOT count for user 7!
					{ID: 20, TopicID: "grp_99", IsPrivateTask: false, FromUID: 88, MsgType: "file", CreatedAt: mustShanghaiTime(t, "2026-07-01 10:00:00")},
					// Message 21 is bot 55 replying to stranger's message 20 -> MUST NOT count for user 7!
					{ID: 21, TopicID: "grp_99", IsPrivateTask: false, FromUID: 55, IsBotSender: true, ReplyTo: 20, MsgType: "text", ContentBlocks: rawBlocksOtherMember, CreatedAt: mustShanghaiTime(t, "2026-07-01 10:01:00")},
					// Message 22 is user 7 speaking in shared group grp_99 -> counts!
					{ID: 22, TopicID: "grp_99", IsPrivateTask: false, FromUID: 7, MsgType: "image", CreatedAt: mustShanghaiTime(t, "2026-11-05 16:00:00")},
					// Message 23 is bot 55 directly replying to user 7's message 22 -> counts!
					{ID: 23, TopicID: "grp_99", IsPrivateTask: false, FromUID: 55, IsBotSender: true, ReplyTo: 22, MsgType: "text", ContentBlocks: rawBlocksDirectGroupReply, CreatedAt: mustShanghaiTime(t, "2026-11-05 16:01:00")},
				},
			},
		},
	}

	handler := NewYearReviewHandler(db)
	handler.now = func() time.Time { return mustShanghaiTime(t, "2026-12-24 18:00:00") }

	rec := httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}

	var got types.YearReview
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	if got.Mode != "full" {
		t.Fatalf("mode=%q, want full", got.Mode)
	}
	// User sent messages 10, 12 (via linked WeChat 7001), 14, 22 = 4 messages (stranger 20 excluded!).
	if got.UserMessages != 4 {
		t.Fatalf("user_messages=%d, want 4", got.UserMessages)
	}
	// Active days: 2026-03-10, 2026-03-11, 2026-03-12, 2026-11-05 = 4 days; longest streak = 3.
	if got.ActiveDays != 4 || got.LongestStreakDays != 3 {
		t.Fatalf("active_days=%d longest_streak=%d, want 4 and 3", got.ActiveDays, got.LongestStreakDays)
	}
	if got.LateNightDays != 1 {
		t.Fatalf("late_night_days=%d, want 1", got.LateNightDays)
	}
	// Monthly active days: March (index 2) = 3, November (index 10) = 1.
	if len(got.MonthlyActiveDays) != 12 || got.MonthlyActiveDays[2] != 3 || got.MonthlyActiveDays[10] != 1 {
		t.Fatalf("monthly_active_days=%v, want Mar=3 Nov=1", got.MonthlyActiveDays)
	}
	// Peak window: 3 afternoon messages (14:20, 15:10, 16:00) vs 1 late night (23:40) -> 午后.
	if got.PeakWindow != "午后 12:00–18:00" {
		t.Fatalf("peak_window=%q, want 午后 12:00–18:00", got.PeakWindow)
	}
	// Tool calls: 4 from msg 11 + 1 from msg 23 = 5 (msg 21 to stranger MUST be excluded!).
	if got.Execution.TotalToolCalls != 5 {
		t.Fatalf("total_tool_calls=%d, want 5", got.Execution.TotalToolCalls)
	}
	if got.Execution.FileActions != 2 || got.Execution.CommandActions != 1 || got.Execution.DelegationActions != 1 || got.Execution.MemoryActions != 1 {
		t.Fatalf("execution breakdown=%+v", got.Execution)
	}
	// Remote devices: office-mac + home-linux = 2 (stranger-pc from msg 21 MUST be excluded!).
	if got.Execution.RemoteTargetCalls != 2 || got.Execution.AuthorizedDevices != 2 {
		t.Fatalf("remote_calls=%d devices=%d, want 2 and 2", got.Execution.RemoteTargetCalls, got.Execution.AuthorizedDevices)
	}
	// Deliverables: files from msg 12 (user) + msg 13 (private bot) = 2 (stranger msg 20 excluded!), image msg 22 = 1, voice msg 14 = 1, office_revisions = 3, annotated = 1.
	if got.Deliverables.FilesCount != 2 || got.Deliverables.ImagesCount != 1 || got.Deliverables.VoiceCount != 1 || got.Deliverables.OfficeRevisions != 3 || got.Deliverables.AnnotatedReviews != 1 {
		t.Fatalf("deliverables=%+v", got.Deliverables)
	}
	// Top partner: 小八 (2 replies in private topics) vs 审稿专员 (1 reply to user 7; reply to stranger excluded).
	if got.TopPartner == nil || got.TopPartner.UID != 42 || got.TopPartner.Turns != 2 {
		t.Fatalf("top_partner=%+v, want UID 42 with 2 turns", got.TopPartner)
	}
	// Second request hits short TTL cache instead of re-querying store.
	rec2 := httptest.NewRecorder()
	handler.HandleMyYearReview(rec2, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	if rec2.Code != http.StatusOK || db.calls != 1 {
		t.Fatalf("expected cached response with 1 store call, got status=%d calls=%d", rec2.Code, db.calls)
	}
}

func TestYearReviewServesPrecomputedSnapshotWithoutDatabaseLoad(t *testing.T) {
	dir := t.TempDir()
	yearDir := filepath.Join(dir, "2026")
	if err := os.MkdirAll(yearDir, 0o755); err != nil {
		t.Fatal(err)
	}
	snapshot := types.YearReview{
		Year:          2026,
		Mode:          "full",
		DisplayName:   "快照用户",
		CompanionDays: 280,
		ActiveDays:    120,
		UserMessages:  640,
		Archetype: types.YearReviewArchetype{
			ID:      "cross_device_commander",
			Title:   "跨端调度指挥官",
			Summary: "多台授权电脑协同运转",
		},
	}
	raw, _ := json.Marshal(snapshot)
	if err := os.WriteFile(filepath.Join(yearDir, "7.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	db := &fakeYearReviewStore{
		users: map[int64]*types.User{
			7: {ID: 7, Username: "snap", DisplayName: "快照用户", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-03-20 10:00:00")},
		},
	}
	handler := NewYearReviewHandler(db)
	handler.SetSnapshotDir(dir)

	rec := httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("snapshot status=%d body=%s", rec.Code, rec.Body.String())
	}
	if db.calls != 0 {
		t.Fatalf("expected 0 DB fact loads when snapshot exists, got %d", db.calls)
	}
	var got types.YearReview
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.ActiveDays != 120 || got.Archetype.ID != "cross_device_commander" {
		t.Fatalf("unexpected snapshot payload: %+v", got)
	}
	if len(got.DailyTurns) != 0 {
		t.Fatalf("legacy snapshot without daily_turns must omit DailyTurns rather than zero-filling %d days", len(got.DailyTurns))
	}
	var rawMap map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &rawMap); err != nil {
		t.Fatal(err)
	}
	if _, present := rawMap["daily_turns"]; present {
		t.Fatalf("legacy snapshot JSON should omit daily_turns when absent, got %v", rawMap["daily_turns"])
	}
}

func TestYearReviewMultiBotToolAttributionDoesNotCreditReplyWinnerOnly(t *testing.T) {
	toolBlocks, _ := json.Marshal([]types.ContentBlock{
		{Type: "tool_use", ID: "t1", Name: "execute_shell", Input: map[string]interface{}{"command": "go test ./..."}},
		{Type: "tool_use", ID: "t2", Name: "read_file", Input: map[string]interface{}{"file_path": "main.go"}},
		{Type: "tool_use", ID: "t3", Name: "edit_file", Input: map[string]interface{}{"file_path": "main.go"}},
		{Type: "tool_use", ID: "t4", Name: "execute_shell", Input: map[string]interface{}{"command": "pnpm test"}},
	})
	db := &fakeYearReviewStore{
		users: map[int64]*types.User{
			7: {ID: 7, Username: "chen", DisplayName: "陈默", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-01-10 09:00:00")},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			7: {
				OwnedBots: []store.YearReviewPartnerBot{
					{UID: 42, DisplayName: "顾问小八", Role: "general", IsOwned: true},
					{UID: 43, DisplayName: "执行工匠", Role: "coder", IsOwned: true},
				},
				Messages: []store.YearReviewMessageFact{
					{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-03-01 10:00:00")},
					{ID: 2, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-03-01 10:01:00")},
					{ID: 3, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-03-02 10:00:00")},
					{ID: 4, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-03-02 10:01:00")},
					{ID: 5, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-03-03 10:00:00")},
					{ID: 6, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-03-03 10:01:00")},
					// Bot 43 executes all 4 tool calls on an internal row + 1 visible reply
					{ID: 7, TopicID: "p2p_7_43", IsPrivateTask: true, FromUID: 43, IsBotSender: true, Content: "", MsgType: "text", ContentBlocks: toolBlocks, CreatedAt: mustShanghaiTime(t, "2026-03-03 11:00:00")},
					{ID: 8, TopicID: "p2p_7_43", IsPrivateTask: true, FromUID: 43, IsBotSender: true, Content: "done", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-03-03 11:01:00")},
				},
			},
		},
	}

	handler := NewYearReviewHandler(db)
	handler.now = func() time.Time { return mustShanghaiTime(t, "2026-12-28 20:00:00") }
	rec := httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var got types.YearReview
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.TopPartner == nil || got.TopPartner.UID != 42 {
		t.Fatalf("expected top_partner UID 42 by visible replies, got %+v", got.TopPartner)
	}
	if got.Archetype.ID != "execution_director" {
		t.Fatalf("expected execution_director archetype, got %s", got.Archetype.ID)
	}
	if containsSubstring(got.PartnerNote, "顾问小八 在后台为你动手执行了 4 次") {
		t.Fatalf("partner_note falsely credited reply-only bot 42 with bot 43's tool calls: %q", got.PartnerNote)
	}
}

func TestYearReviewEndToEndWithJWTMiddleware(t *testing.T) {
	rawBlocks, _ := json.Marshal([]types.ContentBlock{
		{Type: "tool_use", ID: "t1", Name: "read_file", Input: map[string]interface{}{"file_path": "server/year_review.go", "target": "office-mac"}},
		{Type: "tool_use", ID: "t2", Name: "edit_file", Input: map[string]interface{}{"file_path": "webapp/src/views/year-review-modal.jsx", "target": "office-mac"}},
		{Type: "tool_use", ID: "t3", Name: "execute_shell", Input: map[string]interface{}{"command": "go test ./server/...", "target": "home-workstation"}},
		{Type: "tool_use", ID: "t4", Name: "spawn_subagent", Input: map[string]interface{}{"task": "核对多端消息归并口径"}},
		{Type: "tool_use", ID: "t5", Name: "catslog_knowledge_recall", Input: map[string]interface{}{"query": "PostgreSQL 统计查询超时规范"}},
		{Type: "tool_use", ID: "t6", Name: "browser_control", Input: map[string]interface{}{"action": "screenshot"}},
		{Type: "text", Text: "已完成本轮任务。"},
	})
	annotatedMeta, _ := json.Marshal(map[string]interface{}{
		"file_annotations": map[string]interface{}{"version": 1},
	})

	var messages []store.YearReviewMessageFact
	seq := int64(100)
	// Realistic 2026 distribution across Feb..Dec for user 7 and partner bot 42.
	monthDays := map[int]int{2: 3, 3: 7, 4: 6, 5: 9, 6: 8, 7: 11, 8: 10, 9: 9, 10: 12, 11: 15, 12: 11}
	for month := 2; month <= 12; month++ {
		days := monthDays[month]
		for d := 1; d <= days; d++ {
			seq++
			hour := 14
			if d == 1 && month >= 9 {
				hour = 23 // 4 late-night days
			}
			ts := time.Date(2026, time.Month(month), d, hour, 20, 0, 0, yearReviewCST).UTC()
			msgType := "text"
			var meta []byte
			if d == 2 {
				msgType = "file"
				meta = annotatedMeta
			} else if d == 3 && month%2 == 0 {
				msgType = "image"
			} else if d == 4 && month >= 8 {
				msgType = "voice"
			}
			messages = append(messages, store.YearReviewMessageFact{
				ID:            seq,
				TopicID:       "grp_10",
				IsPrivateTask: true,
				FromUID:       7,
				MsgType:       msgType,
				Metadata:      meta,
				CreatedAt:     ts,
			})
			seq++
			var blocks []byte
			if d <= 3 {
				blocks = rawBlocks
			}
			messages = append(messages, store.YearReviewMessageFact{
				ID:            seq,
				TopicID:       "grp_10",
				IsPrivateTask: true,
				FromUID:       42,
				IsBotSender:   true,
				MsgType:       "text",
				ContentBlocks: blocks,
				CreatedAt:     ts.Add(45 * time.Second),
			})
		}
	}

	db := &fakeYearReviewStore{
		users: map[int64]*types.User{
			7: {
				ID:          7,
				Username:    "chenmo",
				Email:       "chenmo@example.com",
				DisplayName: "陈默",
				AccountType: types.AccountHuman,
				CreatedAt:   mustShanghaiTime(t, "2026-02-18 09:30:00"),
			},
			8: {
				ID:          8,
				Username:    "linxin",
				Email:       "linxin@example.com",
				DisplayName: "林新",
				AccountType: types.AccountHuman,
				CreatedAt:   mustShanghaiTime(t, "2026-12-21 10:00:00"),
			},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			7: {
				ConnectedChannels:  []string{"weixin", "feishu"},
				AuthorizedDeviceID: []string{"office-mac", "home-workstation", "cloud-worker-01"},
				OwnedBots: []store.YearReviewPartnerBot{
					{UID: 42, DisplayName: "小八", Role: "general", IsOwned: true},
				},
				PartnerBots: map[int64]store.YearReviewPartnerBot{
					42: {UID: 42, DisplayName: "小八", Role: "general", IsOwned: true},
				},
				ProjectsCount:       4,
				ProjectNames:        []string{"跨设备远程研发工作流", "Q4 经营复盘报告", "PostgreSQL 迁移门禁"},
				PrivateTasksCount:   46,
				PrivateTaskTitles:   []string{"整理年度汇报 PPTX 并修订版式", "排查线上连接池慢查询", "自动化回归验证脚本"},
				CollaborativeGroups: 3,
				OfficeRevisions:     14,
				ArtifactTagsCount:   6,
				WikiCount:           9,
				WikiTitles:          []string{"数据库发布门禁清单", "周报与汇报排版约定", "多机构建环境目录映射"},
				SkillEvolutions:     5,
				SkillPublications:   2,
				Messages:            messages,
			},
			8: {
				OwnedBots: []store.YearReviewPartnerBot{
					{UID: 108, DisplayName: "小八", Role: "general", IsOwned: true},
				},
			},
		},
	}

	handler := NewYearReviewHandler(db)
	handler.now = func() time.Time { return mustShanghaiTime(t, "2026-12-24 18:00:00") }
	protected := JWTAuthMiddlewareWithDB(db)(handler.HandleMyYearReview)

	token7, err := GenerateToken(7, "chenmo", "chenmo@example.com")
	if err != nil {
		t.Fatalf("GenerateToken(7): %v", err)
	}
	req7 := httptest.NewRequest(http.MethodGet, "/api/me/year-review?year=2026", nil)
	req7.Header.Set("Authorization", "Bearer "+token7)
	rec7 := httptest.NewRecorder()
	protected(rec7, req7)
	if rec7.Code != http.StatusOK {
		t.Fatalf("JWT protected user 7 status=%d body=%s", rec7.Code, rec7.Body.String())
	}

	token8, err := GenerateToken(8, "linxin", "linxin@example.com")
	if err != nil {
		t.Fatalf("GenerateToken(8): %v", err)
	}
	req8 := httptest.NewRequest(http.MethodGet, "/api/me/year-review?year=2026", nil)
	req8.Header.Set("Authorization", "Bearer "+token8)
	rec8 := httptest.NewRecorder()
	protected(rec8, req8)
	if rec8.Code != http.StatusOK {
		t.Fatalf("JWT protected user 8 status=%d body=%s", rec8.Code, rec8.Body.String())
	}

	if dumpDir := os.Getenv("YEAR_REVIEW_DUMP_DIR"); dumpDir != "" {
		if err := os.MkdirAll(dumpDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dumpDir, "full.json"), rec7.Body.Bytes(), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dumpDir, "starter.json"), rec8.Body.Bytes(), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestYearReviewExcludesInternalRuntimeRowsFromReplyAndPartnerTurns(t *testing.T) {
	thinkingBlocks, _ := json.Marshal([]types.ContentBlock{{Type: "thinking", Thinking: "analyzing"}})
	toolUseBlocks, _ := json.Marshal([]types.ContentBlock{{Type: "tool_use", ID: "t1", Name: "read_file", Input: map[string]interface{}{"file_path": "a.go"}}})
	toolResultBlocks, _ := json.Marshal([]types.ContentBlock{{Type: "tool_result", ToolUseID: "t1", Content: "package main"}})
	combinedBlocks, _ := json.Marshal([]types.ContentBlock{
		{Type: "tool_use", ID: "t2", Name: "execute_shell", Input: map[string]interface{}{"command": "go test ./..."}},
		{Type: "text", Text: "测试通过，修复已就绪。"},
	})

	db := &fakeYearReviewStore{
		users: map[int64]*types.User{
			7: {ID: 7, Username: "chen", DisplayName: "陈默", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-01-10 09:00:00")},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			7: {
				PartnerBots: map[int64]store.YearReviewPartnerBot{
					42: {UID: 42, DisplayName: "主力搭档", Role: "general", IsOwned: true},
					99: {UID: 99, DisplayName: "噪音机器人", Role: "general", IsOwned: false},
				},
				Messages: []store.YearReviewMessageFact{
					{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "排查问题 1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 10:00:00")},
					// Three runtime working rows + one AI文本 prefix row + one runtime_plan row for bot 99 (0 visible replies!)
					{ID: 2, TopicID: "p2p_7_99", IsPrivateTask: true, FromUID: 99, IsBotSender: true, Content: "thinking", MsgType: "text", ContentBlocks: thinkingBlocks, CreatedAt: mustShanghaiTime(t, "2026-11-01 10:00:02")},
					{ID: 3, TopicID: "p2p_7_99", IsPrivateTask: true, FromUID: 99, IsBotSender: true, Content: "read_file", MsgType: "text", ContentBlocks: toolUseBlocks, CreatedAt: mustShanghaiTime(t, "2026-11-01 10:00:03")},
					{ID: 4, TopicID: "p2p_7_99", IsPrivateTask: true, FromUID: 99, IsBotSender: true, Content: "result", MsgType: "text", ContentBlocks: toolResultBlocks, CreatedAt: mustShanghaiTime(t, "2026-11-01 10:00:04")},
					{ID: 5, TopicID: "p2p_7_99", IsPrivateTask: true, FromUID: 99, IsBotSender: true, Content: "AI文本: 内部草稿", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 10:00:05")},
					{ID: 6, TopicID: "p2p_7_99", IsPrivateTask: true, FromUID: 99, IsBotSender: true, Content: "plan", MsgType: "runtime_plan", CreatedAt: mustShanghaiTime(t, "2026-11-01 10:00:06")},
					// Two visible answers from bot 42 across Nov 1..3
					{ID: 7, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "定位到了连接泄漏。", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 10:01:00")},
					{ID: 8, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "继续修复", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 10:00:00")},
					{ID: 9, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "测试通过，修复已就绪。", MsgType: "text", ContentBlocks: combinedBlocks, CreatedAt: mustShanghaiTime(t, "2026-11-02 10:02:00")},
					{ID: 10, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "归档结论", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-03 10:00:00")},
				},
			},
		},
	}
	handler := NewYearReviewHandler(db)
	rec := httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var got types.YearReview
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.PartnerReplies != 2 {
		t.Fatalf("partner_replies=%d, want 2 visible replies (runtime rows must not inflate reply count)", got.PartnerReplies)
	}
	if got.MonthlyTurns[10] != 5 {
		t.Fatalf("november turns=%d, want 5 (3 user + 2 visible bot replies)", got.MonthlyTurns[10])
	}
	if got.TopPartner == nil || got.TopPartner.UID != 42 || got.TopPartner.Turns != 2 {
		t.Fatalf("top_partner=%+v, want bot 42 with 2 visible turns (noisy runtime bot 99 has 0 visible turns)", got.TopPartner)
	}
	if got.Execution.TotalToolCalls != 2 || got.Execution.FileActions != 1 || got.Execution.CommandActions != 1 {
		t.Fatalf("execution=%+v, want total=2 file=1 cmd=1 (tool blocks on runtime rows still count)", got.Execution)
	}
}

func TestYearReviewEvidenceGateRequiresThreeActiveDaysOrTenTurns(t *testing.T) {
	toolOnlyBlocks, _ := json.Marshal([]types.ContentBlock{{Type: "tool_use", ID: "t1", Name: "read_file"}})

	cases := []struct {
		name         string
		projects     int
		messages     []store.YearReviewMessageFact
		expectedMode string
	}{
		{
			name:     "one day with three user questions and a project stays starter",
			projects: 1,
			messages: []store.YearReviewMessageFact{
				{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 09:00:00")},
				{ID: 2, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 10:00:00")},
				{ID: 3, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 11:00:00")},
			},
			expectedMode: "starter",
		},
		{
			name: "two days with nine visible turns plus internal runtime rows stays starter",
			messages: []store.YearReviewMessageFact{
				{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 09:00:00")},
				{ID: 2, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 09:01:00")},
				{ID: 3, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 10:00:00")},
				{ID: 4, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 10:01:00")},
				{ID: 5, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 09:00:00")},
				{ID: 6, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 09:01:00")},
				{ID: 7, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q4", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 10:00:00")},
				{ID: 8, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a4", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 10:01:00")},
				{ID: 9, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q5", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 11:00:00")},
				{ID: 10, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "tool", MsgType: "text", ContentBlocks: toolOnlyBlocks, CreatedAt: mustShanghaiTime(t, "2026-11-02 11:01:00")},
			},
			expectedMode: "starter",
		},
		{
			name: "two days with ten visible turns unlocks full",
			messages: []store.YearReviewMessageFact{
				{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 09:00:00")},
				{ID: 2, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 09:01:00")},
				{ID: 3, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 10:00:00")},
				{ID: 4, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 10:01:00")},
				{ID: 5, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 09:00:00")},
				{ID: 6, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 09:01:00")},
				{ID: 7, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q4", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 10:00:00")},
				{ID: 8, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a4", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 10:01:00")},
				{ID: 9, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q5", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 11:00:00")},
				{ID: 10, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "a5", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 11:01:00")},
			},
			expectedMode: "full",
		},
		{
			name: "three active days with three questions unlocks full",
			messages: []store.YearReviewMessageFact{
				{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 09:00:00")},
				{ID: 2, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 09:00:00")},
				{ID: 3, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-03 09:00:00")},
			},
			expectedMode: "full",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db := &fakeYearReviewStore{
				users: map[int64]*types.User{
					7: {ID: 7, Username: "u7", DisplayName: "测试用户", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-01-01 09:00:00")},
				},
				rawByUser: map[int64]*store.YearReviewRawFacts{
					7: {
						ProjectsCount: tc.projects,
						Messages:      tc.messages,
					},
				},
			}
			rec := httptest.NewRecorder()
			NewYearReviewHandler(db).HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
			if rec.Code != http.StatusOK {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
			var got types.YearReview
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if got.Mode != tc.expectedMode {
				t.Fatalf("mode=%q, want %q (active_days=%d user=%d replies=%d)", got.Mode, tc.expectedMode, got.ActiveDays, got.UserMessages, got.PartnerReplies)
			}
		})
	}
}

func TestYearReviewDoesNotFabricateDeviceCountsOrPromoteZeroExecutionDevices(t *testing.T) {
	// Case 1: 2 registered devices but 0 tool executions -> must NOT become cross_device_commander with "0 次工具执行".
	dbZeroExec := &fakeYearReviewStore{
		users: map[int64]*types.User{
			7: {ID: 7, Username: "u7", DisplayName: "陈默", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-01-01 09:00:00")},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			7: {
				AuthorizedDeviceID: []string{"mac-1", "mac-2"},
				Messages: []store.YearReviewMessageFact{
					{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 09:00:00")},
					{ID: 2, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 09:00:00")},
					{ID: 3, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-03 09:00:00")},
				},
			},
		},
	}
	rec1 := httptest.NewRecorder()
	NewYearReviewHandler(dbZeroExec).HandleMyYearReview(rec1, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	var got1 types.YearReview
	if err := json.Unmarshal(rec1.Body.Bytes(), &got1); err != nil {
		t.Fatal(err)
	}
	if got1.Archetype.ID == "cross_device_commander" {
		t.Fatalf("expected non-cross-device archetype when TotalToolCalls=0, got %s (%s)", got1.Archetype.ID, got1.PartnerNote)
	}

	// Case 2: 3 remote target calls all on ONE active remote computer -> must NEVER fabricate "2 个授权环境".
	oneRemoteBlocks, _ := json.Marshal([]types.ContentBlock{
		{Type: "tool_use", ID: "t1", Name: "execute_shell", Input: map[string]interface{}{"target": "single-mac"}},
		{Type: "tool_use", ID: "t2", Name: "read_file", Input: map[string]interface{}{"target": "single-mac"}},
		{Type: "tool_use", ID: "t3", Name: "edit_file", Input: map[string]interface{}{"target": "single-mac"}},
		{Type: "text", Text: "完成。"},
	})
	dbOneRemote := &fakeYearReviewStore{
		users: map[int64]*types.User{
			7: {ID: 7, Username: "u7", DisplayName: "陈默", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-01-01 09:00:00")},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			7: {
				AuthorizedDeviceID: []string{"single-mac"},
				Messages: []store.YearReviewMessageFact{
					{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 09:00:00")},
					{ID: 2, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "完成。", MsgType: "text", ContentBlocks: oneRemoteBlocks, CreatedAt: mustShanghaiTime(t, "2026-11-01 09:01:00")},
					{ID: 3, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 09:00:00")},
					{ID: 4, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-03 09:00:00")},
				},
			},
		},
	}
	rec2 := httptest.NewRecorder()
	NewYearReviewHandler(dbOneRemote).HandleMyYearReview(rec2, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	var got2 types.YearReview
	if err := json.Unmarshal(rec2.Body.Bytes(), &got2); err != nil {
		t.Fatal(err)
	}
	if got2.Execution.RemoteTargetCalls != 3 || got2.Execution.AuthorizedDevices != 1 {
		t.Fatalf("remote_target_calls=%d authorized_devices=%d, want 3 and 1", got2.Execution.RemoteTargetCalls, got2.Execution.AuthorizedDevices)
	}
	if got2.Archetype.ID == "cross_device_commander" {
		t.Fatalf("single authorized device must not become cross_device_commander: %+v", got2.Archetype)
	}
	if got2.PartnerNote != "" && (containsSubstring(got2.PartnerNote, "2 个授权") || containsSubstring(got2.PartnerNote, "跨越 2")) {
		t.Fatalf("PartnerNote fabricated 2 devices when only 1 exists: %q", got2.PartnerNote)
	}

	// Case 3: Historical tool_use.input.target referencing revoked devices (old1, old2) streamed with
	// empty raw.Messages -> RemoteTargetCalls preserved as historical execution fact, AuthorizedDevices stays 0.
	revokedTargetBlocks, _ := json.Marshal([]types.ContentBlock{
		{Type: "tool_use", ID: "p1", Name: "read_file", Input: map[string]interface{}{"target": "old1"}},
		{Type: "tool_use", ID: "p2", Name: "write_file", Input: map[string]interface{}{"target": "old2"}},
		{Type: "text", Text: "历史执行记录。"},
	})
	dbRevokedTargets := &fakeYearReviewStore{
		streamMessages: true,
		users: map[int64]*types.User{
			7: {ID: 7, Username: "u7", DisplayName: "陈默", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-01-01 09:00:00")},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			7: {
				AuthorizedDeviceID: nil, // old1 and old2 were revoked (active=false)
				Messages: []store.YearReviewMessageFact{
					{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-10-01 09:00:00")},
					{ID: 2, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "历史执行记录。", MsgType: "text", ContentBlocks: revokedTargetBlocks, CreatedAt: mustShanghaiTime(t, "2026-10-01 09:01:00")},
					{ID: 3, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-10-02 09:00:00")},
					{ID: 4, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-10-03 09:00:00")},
				},
			},
		},
	}
	rec3 := httptest.NewRecorder()
	NewYearReviewHandler(dbRevokedTargets).HandleMyYearReview(rec3, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	var got3 types.YearReview
	if err := json.Unmarshal(rec3.Body.Bytes(), &got3); err != nil {
		t.Fatal(err)
	}
	if got3.Execution.RemoteTargetCalls != 2 {
		t.Fatalf("historical remote_target_calls=%d, want 2", got3.Execution.RemoteTargetCalls)
	}
	if got3.Execution.AuthorizedDevices != 0 {
		t.Fatalf("revoked historical targets reinstated authorized_devices=%d, want 0", got3.Execution.AuthorizedDevices)
	}
	if got3.Archetype.ID == "cross_device_commander" {
		t.Fatalf("revoked historical targets promoted archetype to cross_device_commander: %+v", got3.Archetype)
	}
}

func TestYearReviewCoalescesConcurrentColdRequestsAndLogsStoreErrors(t *testing.T) {
	db := &fakeYearReviewStore{
		delay: 40 * time.Millisecond,
		users: map[int64]*types.User{
			7: {ID: 7, Username: "u7", DisplayName: "陈默", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-01-01 09:00:00")},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			7: {
				Messages: []store.YearReviewMessageFact{
					{ID: 1, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-01 09:00:00")},
					{ID: 2, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-02 09:00:00")},
					{ID: 3, TopicID: "p2p_7_42", IsPrivateTask: true, FromUID: 7, Content: "q3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-03 09:00:00")},
				},
			},
		},
	}

	handler := NewYearReviewHandler(db)
	if handler.timeout < 30*time.Second {
		t.Fatalf("default timeout=%s, want >= 30s for cold production database scans", handler.timeout)
	}

	const concurrency = 8
	var wg sync.WaitGroup
	codes := make([]int, concurrency)
	wg.Add(concurrency)
	for i := 0; i < concurrency; i++ {
		go func(idx int) {
			defer wg.Done()
			rec := httptest.NewRecorder()
			handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
			codes[idx] = rec.Code
		}(i)
	}
	wg.Wait()

	for i, code := range codes {
		if code != http.StatusOK {
			t.Fatalf("caller %d status=%d, want 200", i, code)
		}
	}
	if gotCalls := db.atomicCalls.Load(); gotCalls != 1 {
		t.Fatalf("concurrent cold requests triggered %d DB loads, want 1 coalesced load", gotCalls)
	}

	// Verify 500 store failures emit server-side diagnostics rather than failing silently.
	errDB := &fakeYearReviewStore{
		err: errors.New("pq: canceling statement due to conflict with recovery"),
		users: map[int64]*types.User{
			7: {ID: 7, Username: "u7", DisplayName: "陈默", AccountType: types.AccountHuman, CreatedAt: mustShanghaiTime(t, "2026-01-01 09:00:00")},
		},
	}
	var logBuf bytes.Buffer
	origOut := log.Writer()
	log.SetOutput(&logBuf)
	defer log.SetOutput(origOut)

	errRec := httptest.NewRecorder()
	NewYearReviewHandler(errDB).HandleMyYearReview(errRec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	if errRec.Code != http.StatusInternalServerError {
		t.Fatalf("error status=%d, want 500", errRec.Code)
	}
	logged := logBuf.String()
	if !containsSubstring(logged, "uid=7") || !containsSubstring(logged, "canceling statement") {
		t.Fatalf("expected 500 failure to log uid and underlying DB error, got log=%q", logged)
	}
}

func containsSubstring(s, sub string) bool {
	return len(sub) > 0 && len(s) >= len(sub) && (s == sub || json.Valid([]byte(`""`)) && indexString(s, sub) >= 0)
}

func indexString(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

func TestYearReviewLetterDailyRhythmSeriesRevisitAndPrivacy(t *testing.T) {
	fileAndShellBlocks, _ := json.Marshal([]types.ContentBlock{
		{Type: "tool_use", ID: "t1", Name: "read_file", Input: map[string]interface{}{"file_path": "a.go"}},
		{Type: "tool_use", ID: "t2", Name: "execute_shell", Input: map[string]interface{}{"command": "go test ./..."}},
		{Type: "text", Text: "首轮方案已就绪。"},
	})
	subagentAndMemBlocks, _ := json.Marshal([]types.ContentBlock{
		{Type: "tool_use", ID: "t3", Name: "spawn_subagent", Input: map[string]interface{}{"task": "review"}},
		{Type: "tool_use", ID: "t4", Name: "catslog_recall", Input: map[string]interface{}{"query": "roadmap"}},
		{Type: "text", Text: "复盘已完成。"},
	})

	db := &fakeYearReviewStore{
		streamMessages: true,
		users: map[int64]*types.User{
			7: {
				ID:          7,
				Username:    "chen",
				DisplayName: "陈默",
				AccountType: types.AccountHuman,
				CreatedAt:   mustShanghaiTime(t, "2026-02-01 09:00:00"),
			},
		},
		rawByUser: map[int64]*store.YearReviewRawFacts{
			7: {
				OwnedBots: []store.YearReviewPartnerBot{
					{UID: 42, DisplayName: "小八", Role: "general", IsOwned: true},
					{UID: 43, DisplayName: "文书搭档", Role: "writer", IsOwned: true},
				},
				PartnerBots: map[int64]store.YearReviewPartnerBot{
					42: {UID: 42, DisplayName: "小八", Role: "general", IsOwned: true},
					43: {UID: 43, DisplayName: "文书搭档", Role: "writer", IsOwned: true},
				},
				ProjectsCount: 2,
				ProjectNames:  []string{"秋季产品焕新", "年度架构演进"},
				PrivateTopicTitles: map[string]string{
					"grp_101": "起草架构基线与接口契约",
					"grp_102": "压测网关与多端同步回归",
					"grp_201": "整理秋季发布会视觉稿",
					"grp_202": "核对秋季发布会落地页终稿",
					"grp_999": "多人共享群绝不可泄露标题",
				},
				PrivateTopicProjects: map[string]string{
					"grp_101": "年度架构演进",
					"grp_102": "年度架构演进",
					"grp_201": "秋季产品焕新",
					"grp_202": "秋季产品焕新",
					"grp_999": "共享机密项目",
				},
				Messages: []store.YearReviewMessageFact{
					// Feb 10 (day index 40): Project "年度架构演进", task grp_101 with 小八 (42)
					{ID: 1, TopicID: "grp_101", IsPrivateTask: true, FromUID: 7, Content: "开始起草", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-02-10 10:00:00")},
					{ID: 2, TopicID: "grp_101", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "首轮方案已就绪。", MsgType: "text", ContentBlocks: fileAndShellBlocks, CreatedAt: mustShanghaiTime(t, "2026-02-10 10:02:00")},
					// May 20 (day index 139, gap = 99 days on "年度架构演进"): task grp_102 with 小八 (42)
					{ID: 3, TopicID: "grp_102", IsPrivateTask: true, FromUID: 7, Content: "继续压测", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-05-20 14:00:00")},
					{ID: 4, TopicID: "grp_102", IsPrivateTask: true, FromUID: 42, IsBotSender: true, Content: "复盘已完成。", MsgType: "text", ContentBlocks: subagentAndMemBlocks, CreatedAt: mustShanghaiTime(t, "2026-05-20 14:05:00")},
					// Sep 05 (day index 247): Project "秋季产品焕新", task grp_201 with 文书搭档 (43)
					{ID: 5, TopicID: "grp_201", IsPrivateTask: true, FromUID: 7, Content: "整理视觉稿", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-09-05 16:00:00")},
					{ID: 6, TopicID: "grp_201", IsPrivateTask: true, FromUID: 43, IsBotSender: true, Content: "视觉清单整理完毕。", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-09-05 16:03:00")},
					// Nov 15..Nov 18 (4-day streak, day indices 318..321): Project "秋季产品焕新", task grp_202
					{ID: 7, TopicID: "grp_202", IsPrivateTask: true, FromUID: 7, Content: "d1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-15 11:00:00")},
					{ID: 8, TopicID: "grp_202", IsPrivateTask: true, FromUID: 43, IsBotSender: true, Content: "r1", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-15 11:02:00")},
					{ID: 9, TopicID: "grp_202", IsPrivateTask: true, FromUID: 7, Content: "d2", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-16 11:00:00")},
					{ID: 10, TopicID: "grp_202", IsPrivateTask: true, FromUID: 7, Content: "d3", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-17 11:00:00")},
					{ID: 11, TopicID: "grp_202", IsPrivateTask: true, FromUID: 7, Content: "d4", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-18 11:00:00")},
					// Shared non-private topic grp_999 (IsPrivateTask: false) must NEVER enter ProjectSeries / Revisit / Journey
					{ID: 12, TopicID: "grp_999", IsPrivateTask: false, FromUID: 7, Content: "群内提问", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-18 15:00:00")},
					{ID: 13, TopicID: "grp_999", IsPrivateTask: false, FromUID: 42, IsBotSender: true, ReplyTo: 12, Content: "群内直回", MsgType: "text", CreatedAt: mustShanghaiTime(t, "2026-11-18 15:01:00")},
				},
			},
		},
	}

	handler := NewYearReviewHandler(db)
	handler.now = func() time.Time { return mustShanghaiTime(t, "2026-12-28 20:00:00") }

	rec := httptest.NewRecorder()
	handler.HandleMyYearReview(rec, yearReviewReq(http.MethodGet, "/api/me/year-review?year=2026", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}

	var got types.YearReview
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	if len(got.DailyTurns) != 365 {
		t.Fatalf("len(daily_turns)=%d, want 365", len(got.DailyTurns))
	}
	nonZeroDays := 0
	for _, v := range got.DailyTurns {
		if v > 0 {
			nonZeroDays++
		}
	}
	if nonZeroDays != got.ActiveDays || got.ActiveDays != 7 {
		t.Fatalf("nonZero(daily_turns)=%d active_days=%d, want 7", nonZeroDays, got.ActiveDays)
	}
	if got.DailyTurns[40] != 2 || got.DailyTurns[139] != 2 || got.DailyTurns[321] != 3 {
		t.Fatalf("unexpected daily_turns samples: feb10=%d may20=%d nov18=%d", got.DailyTurns[40], got.DailyTurns[139], got.DailyTurns[321])
	}
	if got.FirstActiveDate != "2026-02-10" || got.LastActiveDate != "2026-11-18" {
		t.Fatalf("first=%q last=%q, want 2026-02-10 and 2026-11-18", got.FirstActiveDate, got.LastActiveDate)
	}
	if got.LongestStreakDays != 4 || got.StreakStartDate != "2026-11-15" || got.StreakEndDate != "2026-11-18" {
		t.Fatalf("streak=%d (%q..%q), want 4 (2026-11-15..2026-11-18)", got.LongestStreakDays, got.StreakStartDate, got.StreakEndDate)
	}

	if len(got.PartnerSeries) != 2 || got.PartnerSeries[0].Label != "小八" || got.PartnerSeries[0].Count != 3 || len(got.PartnerSeries[0].Monthly) != 12 {
		t.Fatalf("unexpected partner_series=%+v", got.PartnerSeries)
	}
	if len(got.ToolSeries) != 4 {
		t.Fatalf("len(tool_series)=%d, want 4 active tool categories: %+v", len(got.ToolSeries), got.ToolSeries)
	}

	if len(got.ProjectSeries) != 2 {
		t.Fatalf("len(project_series)=%d, want 2 private projects (shared excluded): %+v", len(got.ProjectSeries), got.ProjectSeries)
	}
	for _, ps := range got.ProjectSeries {
		if ps.Label == "共享机密项目" {
			t.Fatalf("shared project leaked into project_series: %+v", ps)
		}
	}

	if got.Revisit == nil {
		t.Fatalf("expected revisit evidence, got nil")
	}
	if got.Revisit.Label != "年度架构演进" || got.Revisit.GapDays != 99 || got.Revisit.StartDate != "2026-02-10" || got.Revisit.EndDate != "2026-05-20" {
		t.Fatalf("unexpected revisit=%+v", got.Revisit)
	}
	if got.Revisit.BeforeTitle != "起草架构基线与接口契约" || got.Revisit.AfterTitle != "压测网关与多端同步回归" {
		t.Fatalf("unexpected revisit titles=%+v", got.Revisit)
	}

	if got.CrossMonthLinks != 2 || len(got.Journey) < 3 {
		t.Fatalf("cross_month_links=%d journey=%+v, want 2 and >=3 stops", got.CrossMonthLinks, got.Journey)
	}
	for _, stop := range got.Journey {
		if containsSubstring(stop.Title, "多人共享群") || containsSubstring(stop.Project, "共享机密") {
			t.Fatalf("shared topic leaked into journey: %+v", stop)
		}
	}
}
