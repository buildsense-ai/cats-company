package mysql

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestMySQLArtifactAppMetadataPersistence(t *testing.T) {
	dsn := os.Getenv("CATS_MYSQL_TEST_DSN")
	if dsn == "" {
		t.Skip("set CATS_MYSQL_TEST_DSN for database integration")
	}
	db := &Adapter{}
	if err := db.Open(dsn); err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.db.Exec(createArtifactAppMetadataTable); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	id := fmt.Sprintf("metadata-%d", time.Now().UnixNano())
	const ownerUID, otherOwnerUID, firstAgentUID, secondAgentUID int64 = 42, 43, 100, 101
	original := store.ArtifactAppMetadata{AppID: id, AgentUID: firstAgentUID, OwnerUID: ownerUID, CreatorUID: 8, Title: "Initial"}
	defer db.DeleteArtifactAppMetadata(ctx, ownerUID, id)
	if err := db.EnsureArtifactAppMetadata(ctx, original); err != nil {
		t.Fatal(err)
	}
	edited := original
	edited.Title, edited.Description, edited.IconURL = "Edited", "Shared description", "/uploads/icon.png"
	edited.CreatorUID = 999
	if err := db.UpdateArtifactAppMetadata(ctx, edited); err != nil {
		t.Fatal(err)
	}
	// A republish from another bot of the same owner (D3) cannot replace
	// provenance or edits: the row is keyed by owner_uid, agent_uid stays the
	// first publisher.
	republished := original
	republished.AgentUID = secondAgentUID
	republished.CreatorUID = 7
	republished.Title = "Republished"
	if err := db.EnsureArtifactAppMetadata(ctx, republished); err != nil {
		t.Fatal(err)
	}
	items, err := db.ListArtifactAppMetadata(ctx, ownerUID)
	if err != nil {
		t.Fatal(err)
	}
	got := items[id]
	if got.AgentUID != firstAgentUID || got.OwnerUID != ownerUID || got.CreatorUID != 8 || got.Title != "Edited" || got.Description != edited.Description || got.IconURL != edited.IconURL {
		t.Fatalf("lost metadata: %+v", got)
	}
	// The legacy ownership fallback reads specific rows by app id instead of by
	// owner, and an id that has no row is simply absent from the answer.
	if byID, err := db.ListArtifactAppMetadataByAppIDs(ctx, []string{id, "absent-" + id}); err != nil || len(byID) != 1 || byID[id].OwnerUID != ownerUID || byID[id].AgentUID != firstAgentUID || byID[id].Title != "Edited" {
		t.Fatalf("read by app id = (%+v,%v)", byID, err)
	}
	// The store is keyed by owner, not by agent: asking with the agent UID gets
	// nothing even though that agent published the app.
	byAgent, err := db.ListArtifactAppMetadata(ctx, firstAgentUID)
	if err != nil {
		t.Fatal(err)
	}
	if _, exists := byAgent[id]; exists {
		t.Fatal("metadata list is still keyed by agent_uid")
	}
	// Owner scope is enforced even if a caller passes a real app ID.
	wrong := edited
	wrong.OwnerUID = otherOwnerUID
	if err := db.EnsureArtifactAppMetadata(ctx, wrong); err == nil {
		t.Fatal("cross-owner initialization accepted")
	}
	if err := db.UpdateArtifactAppMetadata(ctx, wrong); err == nil {
		t.Fatal("cross-owner update accepted")
	}
	if err := db.DeleteArtifactAppMetadata(ctx, otherOwnerUID, id); err != nil {
		t.Fatal(err)
	}
	items, err = db.ListArtifactAppMetadata(ctx, ownerUID)
	if err != nil || items[id].Title != "Edited" {
		t.Fatalf("cross-owner deletion changed app: %+v %v", items, err)
	}
	// Saving an identical form works with MySQL's zero affected-row behavior too.
	if err := db.UpdateArtifactAppMetadata(ctx, edited); err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteArtifactAppMetadata(ctx, ownerUID, id); err != nil {
		t.Fatal(err)
	}
	items, err = db.ListArtifactAppMetadata(ctx, ownerUID)
	if err != nil {
		t.Fatal(err)
	}
	if _, exists := items[id]; exists {
		t.Fatal("metadata not removed")
	}

	// A row an instance that predated ownership wrote has no owner. It is
	// unattributed, not somebody else's: the owner the gateway records claims it
	// once, and a second claimant cannot take it.
	if _, err := db.db.Exec(`INSERT INTO artifact_app_metadata (app_id, agent_uid, owner_uid, creator_uid, title, description, icon_url) VALUES (?, ?, 0, ?, 'Unowned', '', '')`, id, firstAgentUID, 8); err != nil {
		t.Fatal(err)
	}
	if err := db.EnsureArtifactAppMetadata(ctx, original); err != nil {
		t.Fatalf("claiming an ownerless row: %v", err)
	}
	claimed, err := db.ListArtifactAppMetadataByAppIDs(ctx, []string{id})
	if err != nil || claimed[id].OwnerUID != ownerUID || claimed[id].CreatorUID != 8 || claimed[id].Title != "Unowned" {
		t.Fatalf("claimed row = (%+v,%v)", claimed, err)
	}
	second := original
	second.OwnerUID = otherOwnerUID
	if err := db.EnsureArtifactAppMetadata(ctx, second); err == nil {
		t.Fatal("a second owner claimed the same row")
	}

	// An unattributed row of another application goes with it when its owner
	// deletes the application, so the next publisher of that id cannot inherit
	// its presentation.
	orphanID := id + "-orphan"
	if _, err := db.db.Exec(`INSERT INTO artifact_app_metadata (app_id, agent_uid, owner_uid, creator_uid, title, description, icon_url) VALUES (?, ?, 0, 0, 'Orphan', '', '')`, orphanID, firstAgentUID); err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteArtifactAppMetadata(ctx, ownerUID, orphanID); err != nil {
		t.Fatal(err)
	}
	if rows, err := db.ListArtifactAppMetadataByAppIDs(ctx, []string{orphanID}); err != nil || len(rows) != 0 {
		t.Fatalf("unattributed row survived its application = (%+v,%v)", rows, err)
	}

	// The backfill is the only statement that rewrites historical rows, so it
	// has to run against a real pre-upgrade table instead of being asserted as
	// SQL text. CreateSchema below is the whole startup path: the table has no
	// owner_uid, and only the ALTER, the backfill and the index may add it.
	//
	// MySQL's test account is scoped to the test database (it cannot create a
	// second one like the Postgres test creates a schema), so this test owns
	// and resets artifact_app_metadata in place; bot_config is only extended
	// with its own rows.
	t.Run("startup backfill fills a pre-upgrade table", func(t *testing.T) {
		suffix := time.Now().UnixNano()
		for _, statement := range []string{createUsersTable, createBotConfigTable} {
			if _, err := db.db.Exec(statement); err != nil {
				t.Fatalf("pre-upgrade bot_config: %v", err)
			}
		}
		if _, err := db.db.Exec(migrateBotConfigAddOwnerID); err != nil && !isIgnorableMigrationError(err) {
			t.Fatalf("add bot_config.owner_id: %v", err)
		}
		insertUser := func(username string) int64 {
			t.Helper()
			result, err := db.db.Exec(`INSERT INTO users (username, pass_hash) VALUES (?, ?)`, username, []byte("test"))
			if err != nil {
				t.Fatalf("insert user %s: %v", username, err)
			}
			uid, err := result.LastInsertId()
			if err != nil {
				t.Fatalf("read user id %s: %v", username, err)
			}
			return uid
		}
		backfillOwnerUID := insertUser(fmt.Sprintf("backfill-owner-%d", suffix))
		ownedBotUID := insertUser(fmt.Sprintf("backfill-bot-%d", suffix))
		orphanBotUID := insertUser(fmt.Sprintf("backfill-orphan-bot-%d", suffix))
		defer db.db.Exec(`DELETE FROM users WHERE id IN (?, ?, ?)`, backfillOwnerUID, ownedBotUID, orphanBotUID)
		if _, err := db.db.Exec(`INSERT INTO bot_config (user_id, owner_id) VALUES (?, ?)`, ownedBotUID, backfillOwnerUID); err != nil {
			t.Fatalf("insert bot_config: %v", err)
		}
		var botOwnerUID int64
		if err := db.db.QueryRow(`SELECT owner_id FROM bot_config WHERE user_id = ?`, ownedBotUID).Scan(&botOwnerUID); err != nil {
			t.Fatalf("read bot_config.owner_id: %v", err)
		}

		// The startup CREATE TABLE is a no-op once the table exists, so the
		// column drop is what makes it look like a pre-upgrade database. The
		// annotation grants table references it, and an instance that predates
		// this change has neither table, so it goes first and the startup schema
		// recreates both.
		for _, statement := range []string{
			`DROP TABLE IF EXISTS artifact_annotation_grants`,
			`DROP TABLE IF EXISTS artifact_app_metadata`,
			createArtifactAppMetadataTable,
			`ALTER TABLE artifact_app_metadata DROP COLUMN owner_uid`,
		} {
			if _, err := db.db.Exec(statement); err != nil {
				t.Fatalf("pre-upgrade artifact_app_metadata: %v", err)
			}
		}
		apps := []struct {
			id       string
			agentUID int64
		}{
			{fmt.Sprintf("backfill-owned-%d", suffix), ownedBotUID},
			{fmt.Sprintf("backfill-orphan-%d", suffix), orphanBotUID},
			{fmt.Sprintf("backfill-preowned-%d", suffix), ownedBotUID},
		}
		defer db.db.Exec(`DELETE FROM artifact_app_metadata WHERE app_id IN (?, ?, ?)`, apps[0].id, apps[1].id, apps[2].id)
		for _, app := range apps {
			if _, err := db.db.Exec(`INSERT INTO artifact_app_metadata (app_id, agent_uid, creator_uid, title, description, icon_url) VALUES (?, ?, 0, 'pre-upgrade', '', '')`, app.id, app.agentUID); err != nil {
				t.Fatalf("insert pre-upgrade metadata %s: %v", app.id, err)
			}
		}

		if err := db.CreateSchema(); err != nil {
			t.Fatalf("startup schema on a pre-upgrade table: %v", err)
		}

		var nullable, dataType, columnDefault string
		if err := db.db.QueryRow(`SELECT IS_NULLABLE, DATA_TYPE, COALESCE(COLUMN_DEFAULT, '')
			FROM information_schema.COLUMNS
			WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'artifact_app_metadata' AND COLUMN_NAME = 'owner_uid'`).Scan(&nullable, &dataType, &columnDefault); err != nil {
			t.Fatalf("owner_uid column is missing after startup: %v", err)
		}
		if nullable != "NO" || dataType != "bigint" || columnDefault != "0" {
			t.Fatalf("owner_uid is nullable=%q type=%q default=%q, want NOT NULL bigint DEFAULT 0", nullable, dataType, columnDefault)
		}
		var ownerIndexColumns int
		if err := db.db.QueryRow(`SELECT COUNT(*) FROM information_schema.STATISTICS
			WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'artifact_app_metadata'
			  AND INDEX_NAME = 'idx_artifact_app_metadata_owner' AND COLUMN_NAME = 'owner_uid'`).Scan(&ownerIndexColumns); err != nil {
			t.Fatalf("inspect owner index: %v", err)
		}
		if ownerIndexColumns == 0 {
			t.Fatal("startup path did not create idx_artifact_app_metadata_owner")
		}

		readOwners := func() map[string]int64 {
			t.Helper()
			rows, err := db.db.Query(`SELECT app_id, owner_uid FROM artifact_app_metadata`)
			if err != nil {
				t.Fatalf("read owner_uid values: %v", err)
			}
			defer rows.Close()
			owners := make(map[string]int64)
			for rows.Next() {
				var appID string
				var owner int64
				if err := rows.Scan(&appID, &owner); err != nil {
					t.Fatalf("scan owner_uid values: %v", err)
				}
				owners[appID] = owner
			}
			if err := rows.Err(); err != nil {
				t.Fatalf("read owner_uid values: %v", err)
			}
			return owners
		}
		owners := readOwners()
		if owners[apps[0].id] != botOwnerUID {
			t.Fatalf("owned metadata owner_uid = %d, want bot_config.owner_id %d", owners[apps[0].id], botOwnerUID)
		}
		if owners[apps[1].id] != orphanBotUID {
			t.Fatalf("orphan metadata owner_uid = %d, want agent_uid %d", owners[apps[1].id], orphanBotUID)
		}
		if owners[apps[2].id] != botOwnerUID {
			t.Fatalf("third metadata owner_uid = %d, want bot_config.owner_id %d", owners[apps[2].id], botOwnerUID)
		}

		// A rolling deploy can already own a row while an older instance boots.
		// The WHERE owner_uid = 0 guard must leave that row alone on the next
		// CreateSchema, so the value deliberately disagrees with the backfill.
		preOwnedUID := botOwnerUID + 1
		if _, err := db.db.Exec(`UPDATE artifact_app_metadata SET owner_uid = ? WHERE app_id = ?`, preOwnedUID, apps[2].id); err != nil {
			t.Fatalf("pre-own metadata row: %v", err)
		}
		before := readOwners()
		if err := db.CreateSchema(); err != nil {
			t.Fatalf("second startup schema: %v", err)
		}
		after := readOwners()
		if len(after) != len(before) {
			t.Fatalf("second startup changed row count: %d -> %d", len(before), len(after))
		}
		for appID, owner := range before {
			if after[appID] != owner {
				t.Fatalf("second startup changed %s owner_uid: %d -> %d", appID, owner, after[appID])
			}
		}
		if after[apps[2].id] != preOwnedUID {
			t.Fatalf("second startup overwrote an already owned row: %d, want %d", after[apps[2].id], preOwnedUID)
		}
	})
}

// The numbered migration is an operator step, and MySQL is not even in that
// flow. A deploy must still end up with a filled column, because an owner_uid of
// 0 hides the owner's own metadata and makes the next publish of that app fail
// the ownership check.
func TestMySQLArtifactAppMetadataOwnerBackfillAlsoRunsAtStartup(t *testing.T) {
	for _, fragment := range []string{
		"COALESCE(c.owner_id, m.agent_uid)",
		"WHERE m.owner_uid = 0",
	} {
		if !strings.Contains(migrateArtifactAppMetadataBackfillOwnerUID, fragment) {
			t.Fatalf("启动回填缺 %q: %s", fragment, migrateArtifactAppMetadataBackfillOwnerUID)
		}
	}
}

// The startup path adds owner_uid on every boot while the numbered migration
// runs once; both must describe the same column and index.
func TestMySQLArtifactAppMetadataOwnerMigrationMirrorsStartup(t *testing.T) {
	up, err := os.ReadFile("../migrations/mysql/000064_artifact_app_metadata_owner.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, fragment := range []string{
		"ALTER TABLE artifact_app_metadata ADD COLUMN owner_uid BIGINT NOT NULL DEFAULT 0",
		"CREATE INDEX idx_artifact_app_metadata_owner ON artifact_app_metadata (owner_uid)",
		"COALESCE(c.owner_id, m.agent_uid)",
	} {
		if !strings.Contains(sqlStatementsOnly(string(up)), fragment) {
			t.Fatalf("up 迁移缺 %q: %s", fragment, up)
		}
	}
	down, err := os.ReadFile("../migrations/mysql/000064_artifact_app_metadata_owner.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, fragment := range []string{
		"DROP INDEX idx_artifact_app_metadata_owner ON artifact_app_metadata",
		"ALTER TABLE artifact_app_metadata DROP COLUMN owner_uid",
	} {
		if !strings.Contains(sqlStatementsOnly(string(down)), fragment) {
			t.Fatalf("down 迁移必须可逆，缺 %q: %s", fragment, down)
		}
	}
}

// 000064 的顺序在启动路径上也要成立：列、回填、索引；回填读 bot_config.owner_id，
// 加列必须排在它之前。MySQL 没有编号迁移通道，启动列表就是它唯一的执行顺序。
func TestMySQLArtifactAppMetadataStartupOrder(t *testing.T) {
	source, err := os.ReadFile("schema.go")
	if err != nil {
		t.Fatal(err)
	}
	list := string(source)
	start := strings.Index(list, "migrations := []string{")
	if start < 0 {
		t.Fatal("schema.go 没有 migrations 列表")
	}
	end := strings.Index(list[start:], "\n\t}")
	if end < 0 {
		t.Fatal("schema.go 的 migrations 列表没有闭合")
	}
	list = list[start : start+end]
	position := func(name string) int {
		at := strings.Index(list, "\t\t"+name+",")
		if at < 0 {
			t.Fatalf("启动路径没有执行 %s", name)
		}
		return at
	}
	if !(position("migrateBotConfigAddOwnerID") < position("migrateArtifactAppMetadataAddOwnerUID") &&
		position("migrateArtifactAppMetadataAddOwnerUID") < position("migrateArtifactAppMetadataBackfillOwnerUID") &&
		position("migrateArtifactAppMetadataBackfillOwnerUID") < position("migrateArtifactAppMetadataOwnerIndex")) {
		t.Fatal("启动路径的 000064 顺序不对：要先有 bot_config.owner_id，再加列，再回填，最后建索引")
	}
	up, err := os.ReadFile("../migrations/mysql/000064_artifact_app_metadata_owner.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(strings.Fields(sqlStatementsOnly(string(up))), " "), strings.Join(strings.Fields(migrateArtifactAppMetadataBackfillOwnerUID), " ")) {
		t.Fatal("启动路径的回填语句与 000064 不一致")
	}
}
