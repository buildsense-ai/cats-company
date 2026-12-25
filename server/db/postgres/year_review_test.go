package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
)

func TestLoadYearReviewFactsSeparatesPrivateTasksFromSharedGroups(t *testing.T) {
	sqlDB, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("create sqlmock: %v", err)
	}
	defer sqlDB.Close()

	const uid = int64(7)
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	end := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	msgTime := time.Date(2026, 6, 15, 8, 30, 0, 0, time.UTC)

	// 1. Channel bindings & WeChat token
	mock.ExpectQuery(`SELECT COALESCE\(actor_uid, 0\), channel FROM channel_agent_bindings WHERE canonical_uid = \$1 AND status = 'active'`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"actor_uid", "channel"}).AddRow(int64(701), "weixin"))
	mock.ExpectQuery(`SELECT COALESCE\(actor_uid, 0\), channel FROM channel_group_bindings WHERE canonical_uid = \$1 AND status = 'active'`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"actor_uid", "channel"}))
	mock.ExpectQuery(`SELECT 'weixin' FROM weixin_clawbot_tokens WHERE owner_uid = \$1 AND status = 'active' LIMIT 1`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"channel"}))

	// 2. Owned bots & friends
	mock.ExpectQuery(`SELECT u\.id, COALESCE\(NULLIF\(u\.display_name, ''\), u\.username\), COALESCE\(u\.avatar_url, ''\), COALESCE\(b\.role, 'general'\) FROM bot_config b`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"id", "display_name", "avatar_url", "role"}).
			AddRow(int64(42), "小八", "/uploads/xiaoba.png", "general"))
	mock.ExpectQuery(`SELECT u\.id, COALESCE\(NULLIF\(u\.display_name, ''\), u\.username\), COALESCE\(u\.avatar_url, ''\), u\.account_type, COALESCE\(b\.role, 'general'\) FROM friends f`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"id", "display_name", "avatar_url", "account_type", "role"}).
			AddRow(int64(55), "共享审稿员", "", "bot", "reviewer").
			AddRow(int64(12), "同事小王", "", "human", ""))

	// 3. Groups (one agent_task owned by user 7, one standard shared group whose name must NOT leak into PrivateTaskTitles)
	mock.ExpectQuery(`SELECT DISTINCT g\.id, g\.name, g\.owner_id, COALESCE\(g\.group_kind, 'standard'\), g\.created_at FROM group_members gm`).
		WillReturnRows(sqlmock.NewRows([]string{"id", "name", "owner_id", "group_kind", "created_at"}).
			AddRow(int64(100), "自动化巡检脚本修复", int64(7), "agent_task", msgTime).
			AddRow(int64(200), "公司大群（敏感群名）", int64(12), "standard", msgTime))

	// 4. Custom P2P conversation titles & projects
	mock.ExpectQuery(`SELECT title FROM conversation_titles WHERE user_id = \$1`).
		WithArgs(uid, start, end).
		WillReturnRows(sqlmock.NewRows([]string{"title"}).AddRow("年度预算核算"))
	mock.ExpectQuery(`SELECT name FROM projects WHERE owner_uid = \$1`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"name"}).AddRow("CatsCo 核心研发"))

	// 5. Durable device selections & bindings
	mock.ExpectQuery(`SELECT DISTINCT device_id FROM conversation_device_selections WHERE actor_uid = \$1`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"device_id"}).AddRow("macbook-pro"))
	mock.ExpectQuery(`SELECT DISTINCT device_id FROM group_device_share_bindings WHERE owner_uid = \$1`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"device_id"}).AddRow("linux-workstation"))

	// 6. Indexed messages scan across user's topics only
	mock.ExpectQuery(`SELECT m\.id, m\.topic_id, m\.from_uid, \(u\.account_type = 'bot'\) AS is_bot`).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "topic_id", "from_uid", "is_bot", "sender_name", "avatar_url", "bot_role", "is_owned", "reply_to", "msg_type", "content_blocks", "metadata", "created_at",
		}).
			AddRow(int64(1), "grp_100", int64(7), false, "陈默", "", "", false, int64(0), "text", nil, nil, msgTime).
			AddRow(int64(2), "grp_100", int64(42), true, "小八", "/uploads/xiaoba.png", "general", true, int64(0), "text", []byte(`[{"type":"tool_use","name":"read_file"}]`), nil, msgTime).
			AddRow(int64(3), "grp_200", int64(7), false, "陈默", "", "", false, int64(0), "text", nil, nil, msgTime))

	// 7. Deliverables, memory & evolution counts
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM file_version_bindings`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(2))
	mock.ExpectQuery(`SELECT COUNT\(DISTINCT artifact_id\) FROM agent_artifact_tags`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(3))
	mock.ExpectQuery(`SELECT title FROM wiki_catalog`).
		WillReturnRows(sqlmock.NewRows([]string{"title"}).AddRow("发布前自检清单"))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM bot_skill_mutations`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(4))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM skillhub_publication_entries WHERE actor_uid = \$1`).
		WithArgs(uid, start, end).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))

	adapter := &Adapter{db: sqlDB}
	facts, err := adapter.LoadYearReviewFacts(context.Background(), uid, start, end)
	if err != nil {
		t.Fatalf("LoadYearReviewFacts error: %v", err)
	}

	if len(facts.LinkedActorUIDs) != 1 || facts.LinkedActorUIDs[0] != 701 {
		t.Fatalf("linked actor uids=%v, want [701]", facts.LinkedActorUIDs)
	}
	if facts.CollaborativeGroups != 1 {
		t.Fatalf("collaborative_groups=%d, want 1", facts.CollaborativeGroups)
	}
	for _, title := range facts.PrivateTaskTitles {
		if title == "公司大群（敏感群名）" {
			t.Fatalf("shared standard group name leaked into PrivateTaskTitles: %v", facts.PrivateTaskTitles)
		}
	}
	if len(facts.PrivateTaskTitles) != 2 || facts.PrivateTaskTitles[0] != "年度预算核算" || facts.PrivateTaskTitles[1] != "自动化巡检脚本修复" {
		t.Fatalf("unexpected PrivateTaskTitles=%v", facts.PrivateTaskTitles)
	}
	if len(facts.Messages) != 3 || !facts.Messages[0].IsPrivateTask || !facts.Messages[1].IsPrivateTask || facts.Messages[2].IsPrivateTask {
		t.Fatalf("unexpected message IsPrivateTask flags: %+v", facts.Messages)
	}
	if facts.OfficeRevisions != 2 || facts.ArtifactTagsCount != 3 || facts.WikiCount != 1 || facts.SkillEvolutions != 4 || facts.SkillPublications != 1 {
		t.Fatalf("unexpected counts: %+v", facts)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatalf("unmet SQL expectations: %v", err)
	}
}
