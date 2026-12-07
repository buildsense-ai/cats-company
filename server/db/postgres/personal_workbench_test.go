package postgres

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store"
)

func TestPersonalWorkbenchMigration(t *testing.T) {
	up, err := os.ReadFile("../migrations/postgres/000092_personal_workbench_apps.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(up)) != createPersonalWorkbenchAppsTable+";" {
		t.Fatal("personal workbench startup schema differs from the numbered migration")
	}
	t.Run("integration", func(t *testing.T) {
		db := openCreditMonthlyTestDB(t)
		down, err := os.ReadFile("../migrations/postgres/000092_personal_workbench_apps.down.sql")
		if err != nil {
			t.Fatal(err)
		}
		for _, statement := range []string{string(down), string(up), string(up)} {
			if _, err := db.db.Exec(statement); err != nil {
				t.Fatal(err)
			}
		}
		ctx := context.Background()
		owner := createCreditMonthlyTestUser(t, db, "workbench-owner")
		other := createCreditMonthlyTestUser(t, db, "workbench-other")
		app := store.PersonalWorkbench{
			ID: strings.Repeat("0", 32), Revision: 1,
			Definition: store.PersonalWorkbenchDefinition{Title: "我的工作台", Layout: "grid", Modules: []string{"image", "file", "app"}},
		}
		if err := db.CreatePersonalWorkbench(ctx, owner, app); err != nil {
			t.Fatal(err)
		}
		duplicate := app
		duplicate.ID = strings.Repeat("1", 32)
		if err := db.CreatePersonalWorkbench(ctx, owner, duplicate); err != nil {
			t.Fatal(err)
		}
		actual, err := db.GetPersonalWorkbench(ctx, owner)
		if err != nil || actual.ID != app.ID || actual.Definition.Title != app.Definition.Title {
			t.Fatalf("get workbench: %+v, %v", actual, err)
		}
		if _, err := db.GetPersonalWorkbench(ctx, other); !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("other user should have no workbench: %v", err)
		}
		app.Definition.Layout = "list"
		if updated, err := db.SavePersonalWorkbench(ctx, other, app); err != nil || updated {
			t.Fatalf("another user's workbench was writable: %t, %v", updated, err)
		}
		if updated, err := db.SavePersonalWorkbench(ctx, owner, app); err != nil || !updated {
			t.Fatalf("could not save workbench: %t, %v", updated, err)
		}
		if updated, err := db.SavePersonalWorkbench(ctx, owner, app); err != nil || updated {
			t.Fatalf("stale workbench was writable: %t, %v", updated, err)
		}
		actual, err = db.GetPersonalWorkbench(ctx, owner)
		if err != nil || actual.Revision != 2 || actual.Definition.Layout != "list" {
			t.Fatalf("workbench update did not persist: %+v, %v", actual, err)
		}
		if _, err := db.db.Exec(string(down)); err == nil || !strings.Contains(err.Error(), "contains user applications") {
			t.Fatalf("rollback should protect saved applications: %v", err)
		}
	})
}
