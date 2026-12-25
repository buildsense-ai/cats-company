package postgres

import (
	"database/sql"
	"errors"
	"regexp"
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

const isChannelManagedGroupQuery = `SELECT group_kind IN ('channel_managed', 'artifact_review') FROM "groups" WHERE id = $1`

func TestIsChannelManagedGroupMissingGroupIsNotManaged(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mock.ExpectQuery(regexp.QuoteMeta(isChannelManagedGroupQuery)).
		WithArgs(int64(42)).
		WillReturnError(sql.ErrNoRows)

	managed, err := (&Adapter{db: db}).IsChannelManagedGroup(42)
	if err != nil {
		t.Fatalf("expected no error for missing group, got %v", err)
	}
	if managed {
		t.Fatal("expected missing group to be reported as not channel-managed")
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

func TestIsChannelManagedGroupReturnsStoredKind(t *testing.T) {
	for _, want := range []bool{true, false} {
		db, mock, err := sqlmock.New()
		if err != nil {
			t.Fatal(err)
		}
		mock.ExpectQuery(regexp.QuoteMeta(isChannelManagedGroupQuery)).
			WithArgs(int64(7)).
			WillReturnRows(sqlmock.NewRows([]string{"managed"}).AddRow(want))

		got, err := (&Adapter{db: db}).IsChannelManagedGroup(7)
		if err != nil {
			t.Fatalf("IsChannelManagedGroup(%v) error: %v", want, err)
		}
		if got != want {
			t.Fatalf("IsChannelManagedGroup = %v, want %v", got, want)
		}
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Fatal(err)
		}
		db.Close()
	}
}

func TestIsChannelManagedGroupPreservesLookupErrors(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mock.ExpectQuery(regexp.QuoteMeta(isChannelManagedGroupQuery)).
		WithArgs(int64(9)).
		WillReturnError(errors.New("connection lost"))

	managed, err := (&Adapter{db: db}).IsChannelManagedGroup(9)
	if err == nil || managed {
		t.Fatalf("expected lookup error, got managed=%v err=%v", managed, err)
	}
	if !strings.Contains(err.Error(), "connection lost") {
		t.Fatalf("expected wrapped lookup error, got %v", err)
	}
}
