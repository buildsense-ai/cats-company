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
