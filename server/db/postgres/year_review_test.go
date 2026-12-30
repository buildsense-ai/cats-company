package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/openchat/openchat/server/store"
)

func TestLoadYearReviewFactsSeparatesPrivateTasksFromSharedGroups(t *testing.T) {
	sqlDB, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("create sqlmock: %v", err)
	}
	defer sqlDB.Close()

	const uid = int64(7)
	start := time.Date(2025, 12, 31, 16, 0, 0, 0, time.UTC)
	end := time.Date(2026, 12, 31, 16, 0, 0, 0, time.UTC)
	msgTime := time.Date(2026, 6, 15, 8, 30, 0, 0, time.UTC)

	// 1. Channel bindings & WeChat token
	mock.ExpectQuery(`SELECT COALESCE\(actor_uid, 0\), COALESCE\(channel, ''\) FROM channel_agent_bindings WHERE canonical_uid = \$1 AND status = 'active'`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"actor_uid", "channel"}).AddRow(int64(701), "weixin"))
	mock.ExpectQuery(`SELECT COALESCE\(actor_uid, 0\), COALESCE\(channel, ''\) FROM channel_group_bindings WHERE canonical_uid = \$1 AND status = 'active'`).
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

	// 3. Groups:
	// - grp_100: single-human agent_task owned by user 7 -> private
	// - grp_150: multi-human agent_task owned by user 7 where another human was invited -> shared!
	// - grp_200: standard shared group -> shared!
	mock.ExpectQuery(`SELECT DISTINCT g\.id, COALESCE\(g\.name, ''\), g\.owner_id, COALESCE\(g\.group_kind, 'standard'\), g\.created_at`).
		WillReturnRows(sqlmock.NewRows([]string{"id", "name", "owner_id", "group_kind", "created_at"}).
			AddRow(int64(100), "自动化巡检脚本修复", int64(7), "agent_task", msgTime).
			AddRow(int64(150), "邀请同事参与的协作任务", int64(7), "agent_task", msgTime).
			AddRow(int64(200), "公司大群（敏感群名）", int64(12), "standard", msgTime))
	mock.ExpectQuery(`SELECT DISTINCT gm\.group_id FROM group_members gm`).
		WillReturnRows(sqlmock.NewRows([]string{"group_id"}).AddRow(int64(150)))
	mock.ExpectQuery(`SELECT DISTINCT gir\.group_id FROM group_invite_requests gir`).
		WillReturnRows(sqlmock.NewRows([]string{"group_id"}))
	mock.ExpectQuery(`SELECT DISTINCT fvb\.topic_id FROM file_version_bindings fvb`).
		WillReturnRows(sqlmock.NewRows([]string{"topic_id"}))
	mock.ExpectQuery(`SELECT DISTINCT gds\.topic_id FROM group_device_shares gds`).
		WillReturnRows(sqlmock.NewRows([]string{"topic_id"}))
	mock.ExpectQuery(`SELECT DISTINCT m\.topic_id FROM messages m`).
		WillReturnRows(sqlmock.NewRows([]string{"topic_id"}))

	// 4. Custom conversation titles & private project-topic joins + in-year projects (separate COUNT(*) + highlight LIMIT)
	mock.ExpectQuery(`SELECT topic_id, title, \(updated_at >= \$2 AND updated_at < \$3\) AS in_year FROM conversation_titles WHERE user_id = \$1`).
		WithArgs(uid, start, end).
		WillReturnRows(sqlmock.NewRows([]string{"topic_id", "title", "in_year"}).
			AddRow("p2p_7_42", "年度预算核算", true).
			AddRow("grp_100", "历史单人任务自定义标题", false).
			AddRow("grp_150", "多真人任务自定义标题", true).
			AddRow("grp_200", "被重命名的共享群标题", true))
	mock.ExpectQuery(`SELECT pt\.topic_id, p\.name FROM project_topics pt JOIN projects p ON p\.id = pt\.project_id WHERE pt\.owner_uid = \$1`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"topic_id", "name"}).
			AddRow("grp_100", "CatsCo 核心研发").
			AddRow("grp_150", "多真人共享项目").
			AddRow("grp_200", "公共大群项目"))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM projects WHERE owner_uid = \$1`).
		WithArgs(uid, start, end).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(25))
	mock.ExpectQuery(`SELECT name FROM projects WHERE owner_uid = \$1`).
		WithArgs(uid, start, end).
		WillReturnRows(sqlmock.NewRows([]string{"name"}).AddRow("CatsCo 核心研发"))

	// 5. Active device selections & active bindings
	mock.ExpectQuery(`SELECT DISTINCT cds\.device_id FROM conversation_device_selections cds WHERE cds\.actor_uid = \$1`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"device_id"}).AddRow("macbook-pro"))
	mock.ExpectQuery(`SELECT DISTINCT device_id FROM group_device_share_bindings WHERE owner_uid = \$1 AND active = true`).
		WithArgs(uid).
		WillReturnRows(sqlmock.NewRows([]string{"device_id"}).AddRow("linux-workstation"))

	// 6a. Private topics attributed messages scan (streamed without retaining raw metadata)
	mock.ExpectQuery(`SELECT m\.id, m\.topic_id, m\.from_uid, \(u\.account_type = 'bot'\) AS is_bot`).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "topic_id", "from_uid", "is_bot", "sender_name", "avatar_url", "bot_role", "is_owned", "reply_to", "content", "msg_type", "content_blocks", "has_annotations", "created_at",
		}).
			AddRow(int64(1), "grp_100", int64(7), false, "陈默", "", "", false, int64(0), "请修复巡检", "file", nil, true, msgTime).
			AddRow(int64(2), "grp_100", int64(42), true, "小八", "/uploads/xiaoba.png", "general", true, int64(0), "已完成", "text", []byte(`[{"type":"tool_use","name":"read_file"},{"type":"text","text":"已完成"}]`), false, msgTime))

	// 6b. Shared topics attributed messages scan (filters by actor & parent.from_uid IN SQL)
	mock.ExpectQuery(`SELECT m\.id, m\.topic_id, m\.from_uid, \(u\.account_type = 'bot'\) AS is_bot`).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "topic_id", "from_uid", "is_bot", "sender_name", "avatar_url", "bot_role", "is_owned", "reply_to", "content", "msg_type", "content_blocks", "has_annotations", "created_at",
		}).
			AddRow(int64(3), "grp_200", int64(7), false, "陈默", "", "", false, int64(0), "群内提问", "text", nil, false, msgTime))

	// 7a. Office bindings (private batch + shared user-authored batch)
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM file_version_bindings WHERE topic_id IN`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM file_version_bindings WHERE topic_id IN .* AND updated_by_uid IN`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))

	// 7b. Artifact tags
	mock.ExpectQuery(`SELECT COUNT\(DISTINCT artifact_id\) FROM agent_artifact_tags`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(3))

	// 7c. Wiki memories (owner-only topic_id='' + single-human private topics, uncapped COUNT(*))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM wiki_catalog WHERE \(bot_uid IN \(\$3\) AND topic_id = ''\)`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM wiki_catalog WHERE topic_id IN`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(53))
	mock.ExpectQuery(`SELECT title, created_at, id FROM wiki_catalog WHERE topic_id IN`).
		WillReturnRows(sqlmock.NewRows([]string{"title", "created_at", "id"}).
			AddRow("发布前自检清单", "2026-06-15T08:30:00.000000Z", "w1"))

	// 7d. Skill evolutions & publications
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM bot_skill_mutations`).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(4))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM skillhub_publication_entries WHERE actor_uid = \$1`).
		WithArgs(uid, start, end).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))

	adapter := &Adapter{db: sqlDB}
	var streamed []store.YearReviewMessageFact
	facts, err := adapter.LoadYearReviewFacts(context.Background(), uid, start, end, func(m store.YearReviewMessageFact) {
		streamed = append(streamed, m)
	})
	if err != nil {
		t.Fatalf("LoadYearReviewFacts error: %v", err)
	}
	if len(facts.Messages) != 0 {
		t.Fatalf("expected facts.Messages to remain empty when streaming, got %d retained rows", len(facts.Messages))
	}

	if len(facts.LinkedActorUIDs) != 1 || facts.LinkedActorUIDs[0] != 701 {
		t.Fatalf("linked actor uids=%v, want [701]", facts.LinkedActorUIDs)
	}
	if facts.CollaborativeGroups != 2 {
		t.Fatalf("collaborative_groups=%d, want 2 (standard group + multi-human agent_task)", facts.CollaborativeGroups)
	}
	if facts.PrivateTasksCount != 1 {
		t.Fatalf("private_tasks_count=%d, want 1", facts.PrivateTasksCount)
	}
	for _, title := range facts.PrivateTaskTitles {
		if title == "公司大群（敏感群名）" || title == "邀请同事参与的协作任务" || title == "被重命名的共享群标题" {
			t.Fatalf("shared or multi-human group name leaked into PrivateTaskTitles: %v", facts.PrivateTaskTitles)
		}
	}
	if len(facts.PrivateTaskTitles) != 2 || facts.PrivateTaskTitles[0] != "年度预算核算" || facts.PrivateTaskTitles[1] != "自动化巡检脚本修复" {
		t.Fatalf("unexpected PrivateTaskTitles=%v", facts.PrivateTaskTitles)
	}
	if facts.PrivateTopicTitles["p2p_7_42"] != "年度预算核算" || facts.PrivateTopicTitles["grp_100"] != "历史单人任务自定义标题" {
		t.Fatalf("expected single-human private topic titles in PrivateTopicTitles, got %+v", facts.PrivateTopicTitles)
	}
	if _, leaked := facts.PrivateTopicTitles["grp_150"]; leaked {
		t.Fatalf("multi-human agent_task grp_150 leaked into PrivateTopicTitles: %+v", facts.PrivateTopicTitles)
	}
	if _, leaked := facts.PrivateTopicTitles["grp_200"]; leaked {
		t.Fatalf("shared group grp_200 leaked into PrivateTopicTitles: %+v", facts.PrivateTopicTitles)
	}
	if facts.PrivateTopicProjects["grp_100"] != "CatsCo 核心研发" {
		t.Fatalf("expected grp_100 project in PrivateTopicProjects, got %+v", facts.PrivateTopicProjects)
	}
	if _, leaked := facts.PrivateTopicProjects["grp_150"]; leaked {
		t.Fatalf("multi-human agent_task grp_150 leaked into PrivateTopicProjects: %+v", facts.PrivateTopicProjects)
	}
	if _, leaked := facts.PrivateTopicProjects["grp_200"]; leaked {
		t.Fatalf("shared group grp_200 leaked into PrivateTopicProjects: %+v", facts.PrivateTopicProjects)
	}
	if len(streamed) != 3 || !streamed[0].IsPrivateTask || !streamed[0].HasAnnotations || !streamed[1].IsPrivateTask || streamed[2].IsPrivateTask {
		t.Fatalf("unexpected streamed message flags: %+v", streamed)
	}
	if facts.ProjectsCount != 25 || facts.OfficeRevisions != 2 || facts.ArtifactTagsCount != 3 || facts.WikiCount != 53 || facts.SkillEvolutions != 4 || facts.SkillPublications != 1 {
		t.Fatalf("unexpected counts: %+v", facts)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatalf("unmet SQL expectations: %v", err)
	}
}
