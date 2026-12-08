package postgres

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestPostgresArtifactAppMetadataPersistence(t *testing.T) {
	rawDSN := os.Getenv("CATS_PG_TEST_DSN")
	if rawDSN == "" {
		t.Skip("set CATS_PG_TEST_DSN for database integration")
	}
	schema := fmt.Sprintf("cats_app_metadata_%d", time.Now().UnixNano())
	base := &Adapter{}
	if err := base.Open(rawDSN); err != nil {
		t.Fatal(err)
	}
	defer base.Close()
	if _, err := base.db.Exec("CREATE SCHEMA " + quoteIdent(schema)); err != nil {
		t.Fatal(err)
	}
	defer base.db.Exec("DROP SCHEMA " + quoteIdent(schema) + " CASCADE")
	db := &Adapter{}
	if err := db.Open(dsnWithSearchPath(t, rawDSN, schema)); err != nil {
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
	// Saving an identical form works with zero affected rows too.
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
	if _, err := db.db.Exec(`INSERT INTO artifact_app_metadata (app_id, agent_uid, owner_uid, creator_uid, title, description, icon_url) VALUES ($1, $2, 0, $3, 'Unowned', '', '')`, id, firstAgentUID, 8); err != nil {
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

	// A row the backfill attributed to the publishing bot itself (owner_uid =
	// agent_uid) names no person. Only the creator recorded on that row may claim
	// it, and only from the bot. This is the shape an ownerless publisher's entry
	// is republished through, so it has to converge instead of failing the
	// ownership check.
	publisherOwnedID := id + "-publisher-owned"
	if _, err := db.db.Exec(`INSERT INTO artifact_app_metadata (app_id, agent_uid, owner_uid, creator_uid, title, description, icon_url) VALUES ($1, $2, $2, $3, 'Bot-owned', '', '')`, publisherOwnedID, firstAgentUID, ownerUID); err != nil {
		t.Fatal(err)
	}
	if err := db.EnsureArtifactAppMetadata(ctx, store.ArtifactAppMetadata{AppID: publisherOwnedID, AgentUID: firstAgentUID, OwnerUID: ownerUID, CreatorUID: 8, Title: "Reclaimed"}); err != nil {
		t.Fatalf("claiming a publisher-owned row: %v", err)
	}
	reclaimed, err := db.ListArtifactAppMetadataByAppIDs(ctx, []string{publisherOwnedID})
	if err != nil || reclaimed[publisherOwnedID].OwnerUID != ownerUID || reclaimed[publisherOwnedID].CreatorUID != ownerUID || reclaimed[publisherOwnedID].Title != "Bot-owned" {
		t.Fatalf("reclaimed row = (%+v,%v)", reclaimed, err)
	}

	// An unattributed row of another application goes with it when its owner
	// deletes the application, so the next publisher of that id cannot inherit
	// its presentation.
	orphanID := id + "-orphan"
	if _, err := db.db.Exec(`INSERT INTO artifact_app_metadata (app_id, agent_uid, owner_uid, creator_uid, title, description, icon_url) VALUES ($1, $2, 0, 0, 'Orphan', '', '')`, orphanID, firstAgentUID); err != nil {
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
	t.Run("startup backfill fills a pre-upgrade table", func(t *testing.T) {
		suffix := time.Now().UnixNano()
		backfillSchema := fmt.Sprintf("cats_app_metadata_backfill_%d", suffix)
		if _, err := base.db.Exec("CREATE SCHEMA " + quoteIdent(backfillSchema)); err != nil {
			t.Fatal(err)
		}
		defer base.db.Exec("DROP SCHEMA " + quoteIdent(backfillSchema) + " CASCADE")
		upgrade := &Adapter{}
		if err := upgrade.Open(dsnWithSearchPath(t, rawDSN, backfillSchema)); err != nil {
			t.Fatal(err)
		}
		defer upgrade.Close()

		// bot_config is at its current shape here: the backfill reads
		// bot_config.owner_id, which the startup path adds before running it.
		for _, statement := range []string{createUsersTable, createBotConfigTable, migrateBotConfigAddOwnerID} {
			if _, err := upgrade.db.Exec(statement); err != nil {
				t.Fatalf("pre-upgrade bot_config: %v", err)
			}
		}
		insertUser := func(username string) int64 {
			t.Helper()
			var uid int64
			if err := upgrade.db.QueryRow(`INSERT INTO users (username, pass_hash) VALUES ($1, $2) RETURNING id`, username, []byte("test")).Scan(&uid); err != nil {
				t.Fatalf("insert user %s: %v", username, err)
			}
			return uid
		}
		backfillOwnerUID := insertUser(fmt.Sprintf("backfill-owner-%d", suffix))
		ownedBotUID := insertUser(fmt.Sprintf("backfill-bot-%d", suffix))
		orphanBotUID := insertUser(fmt.Sprintf("backfill-orphan-bot-%d", suffix))
		if _, err := upgrade.db.Exec(`INSERT INTO bot_config (user_id, owner_id) VALUES ($1, $2)`, ownedBotUID, backfillOwnerUID); err != nil {
			t.Fatalf("insert bot_config: %v", err)
		}
		var botOwnerUID int64
		if err := upgrade.db.QueryRow(`SELECT owner_id FROM bot_config WHERE user_id = $1`, ownedBotUID).Scan(&botOwnerUID); err != nil {
			t.Fatalf("read bot_config.owner_id: %v", err)
		}

		// A table from before owner_uid existed: the startup CREATE and index
		// are no-ops until the ALTER and the backfill run.
		for _, statement := range []string{createArtifactAppMetadataTable, `ALTER TABLE artifact_app_metadata DROP COLUMN owner_uid`} {
			if _, err := upgrade.db.Exec(statement); err != nil {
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
		for _, app := range apps {
			if _, err := upgrade.db.Exec(`INSERT INTO artifact_app_metadata (app_id, agent_uid, creator_uid, title, description, icon_url) VALUES ($1, $2, 0, 'pre-upgrade', '', '')`, app.id, app.agentUID); err != nil {
				t.Fatalf("insert pre-upgrade metadata %s: %v", app.id, err)
			}
		}

		if err := upgrade.CreateSchema(); err != nil {
			t.Fatalf("startup schema on a pre-upgrade table: %v", err)
		}

		var nullable, dataType, columnDefault string
		if err := upgrade.db.QueryRow(`SELECT is_nullable, data_type, COALESCE(column_default, '')
			FROM information_schema.columns
			WHERE table_schema = current_schema() AND table_name = 'artifact_app_metadata' AND column_name = 'owner_uid'`).Scan(&nullable, &dataType, &columnDefault); err != nil {
			t.Fatalf("owner_uid column is missing after startup: %v", err)
		}
		if nullable != "NO" || dataType != "bigint" || columnDefault != "0" {
			t.Fatalf("owner_uid is nullable=%q type=%q default=%q, want NOT NULL bigint DEFAULT 0", nullable, dataType, columnDefault)
		}
		var hasOwnerIndex bool
		if err := upgrade.db.QueryRow(`SELECT EXISTS (
			SELECT 1 FROM pg_indexes
			WHERE schemaname = current_schema() AND indexname = 'idx_artifact_app_metadata_owner')`).Scan(&hasOwnerIndex); err != nil {
			t.Fatalf("inspect owner index: %v", err)
		}
		if !hasOwnerIndex {
			t.Fatal("startup path did not create idx_artifact_app_metadata_owner")
		}

		readOwners := func() map[string]int64 {
			t.Helper()
			rows, err := upgrade.db.Query(`SELECT app_id, owner_uid FROM artifact_app_metadata`)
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
		if _, err := upgrade.db.Exec(`UPDATE artifact_app_metadata SET owner_uid = $1 WHERE app_id = $2`, preOwnedUID, apps[2].id); err != nil {
			t.Fatalf("pre-own metadata row: %v", err)
		}
		before := readOwners()
		if err := upgrade.CreateSchema(); err != nil {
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

// The numbered migration is an operator step. A deploy that skips it must still
// end up with a filled column, because an owner_uid of 0 hides the owner's own
// metadata and makes the next publish of that app fail the ownership check.
func TestPostgresArtifactAppMetadataOwnerBackfillAlsoRunsAtStartup(t *testing.T) {
	for _, fragment := range []string{
		"COALESCE(",
		"FROM bot_config c WHERE c.user_id = m.agent_uid",
		"WHERE m.owner_uid = 0",
	} {
		if !strings.Contains(migrateArtifactAppMetadataBackfillOwnerUID, fragment) {
			t.Fatalf("启动回填缺 %q: %s", fragment, migrateArtifactAppMetadataBackfillOwnerUID)
		}
	}
}

// The startup path adds owner_uid on every boot while the numbered migration
// runs once; both must describe the same column and index, and the migration
// must stay idempotent because the integration suite replays every up file.
func TestPostgresArtifactAppMetadataOwnerMigrationMirrorsStartup(t *testing.T) {
	up, err := os.ReadFile("../migrations/postgres/000100_artifact_app_metadata_owner.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, fragment := range []string{
		"ADD COLUMN IF NOT EXISTS owner_uid BIGINT NOT NULL DEFAULT 0",
		"CREATE INDEX IF NOT EXISTS idx_artifact_app_metadata_owner",
		"COALESCE(",
		"FROM bot_config c WHERE c.user_id = m.agent_uid",
		"WHERE m.owner_uid = 0",
	} {
		if !strings.Contains(string(up), fragment) {
			t.Fatalf("up 迁移缺 %q: %s", fragment, up)
		}
	}
	down, err := os.ReadFile("../migrations/postgres/000100_artifact_app_metadata_owner.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, fragment := range []string{
		"DROP INDEX IF EXISTS idx_artifact_app_metadata_owner",
		"DROP COLUMN IF EXISTS owner_uid",
	} {
		if !strings.Contains(string(down), fragment) {
			t.Fatalf("down 迁移必须可逆，缺 %q: %s", fragment, down)
		}
	}
	if !strings.Contains(migrateArtifactAppMetadataAddOwnerUID, "ADD COLUMN IF NOT EXISTS owner_uid BIGINT NOT NULL DEFAULT 0") {
		t.Fatalf("启动路径 DDL 与编号迁移不一致: %s", migrateArtifactAppMetadataAddOwnerUID)
	}
	if !strings.Contains(migrateArtifactAppMetadataOwnerIndex, "CREATE INDEX IF NOT EXISTS idx_artifact_app_metadata_owner") {
		t.Fatalf("启动路径索引与编号迁移不一致: %s", migrateArtifactAppMetadataOwnerIndex)
	}
}

// 000100 的顺序在启动路径上也要成立：列、回填、索引；回填读 bot_config.owner_id，
// 所以它还必须在 bot_config 建表和加列之后。空库执行到“关系不存在”的语句就会中断，
// 整个建表流程连同后面的迁移都不会跑——升级路径能不能用，取决于这个顺序。
func TestPostgresArtifactAppMetadataStartupOrder(t *testing.T) {
	source, err := os.ReadFile("schema.go")
	if err != nil {
		t.Fatal(err)
	}
	list := string(source)
	start := strings.Index(list, "statements := []string{")
	if start < 0 {
		t.Fatal("schema.go 没有 statements 列表")
	}
	end := strings.Index(list[start:], "\n\t}")
	if end < 0 {
		t.Fatal("schema.go 的 statements 列表没有闭合")
	}
	list = list[start : start+end]
	position := func(name string) int {
		at := strings.Index(list, "\t\t"+name+",")
		if at < 0 {
			t.Fatalf("启动路径没有执行 %s", name)
		}
		return at
	}
	if !(position("createBotConfigTable") < position("migrateBotConfigAddOwnerID") &&
		position("migrateBotConfigAddOwnerID") < position("migrateArtifactAppMetadataBackfillOwnerUID") &&
		position("migrateArtifactAppMetadataAddOwnerUID") < position("migrateArtifactAppMetadataBackfillOwnerUID") &&
		position("migrateArtifactAppMetadataBackfillOwnerUID") < position("migrateArtifactAppMetadataOwnerIndex")) {
		t.Fatal("启动路径的 000100 顺序不对：要先建 bot_config 与 owner_id，再加列，再回填，最后建索引")
	}
	// 存量表在 ALTER 之前没有 owner_uid，把索引写在建表常量里会让启动停在缺列上。
	if strings.Contains(createArtifactAppMetadataTable, "idx_artifact_app_metadata_owner") {
		t.Fatal("建表常量里带了 owner 索引，存量表会在加列之前就建它")
	}
	up, err := os.ReadFile("../migrations/postgres/000100_artifact_app_metadata_owner.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(strings.Fields(string(up)), " "), strings.Join(strings.Fields(migrateArtifactAppMetadataBackfillOwnerUID), " ")) {
		t.Fatal("启动路径的回填语句与 000100 不一致")
	}
}
