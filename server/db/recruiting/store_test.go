package recruiting

import (
	"context"
	"errors"
	"io"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/openchat/openchat/server/store"
)

func TestRecruitingPersistence(t *testing.T) {
	const id = "b7d214eb-5a53-4c18-91dd-abec1d2caabc"
	const content = "%PDF-1.4 test"
	submission := store.RecruitingSubmission{
		Application: store.RecruitingApplication{
			ID: id, JobID: "ai-app-development", Status: "new", SubmittedAt: time.Unix(1, 0).UTC(),
			Attachments: []store.RecruitingAttachment{{Index: 0, Name: "简历.pdf", Size: int64(len(content))}},
		},
		Fingerprint: "test-fingerprint",
		OpenFiles:   []func() (io.ReadCloser, error){func() (io.ReadCloser, error) { return io.NopCloser(strings.NewReader(content)), nil }},
	}
	for _, dialect := range []struct {
		name        string
		postgres    bool
		arguments   string
		last        string
		duplication error
	}{
		{"mysql", false, "?, ?, ?, ?, ?", "?", &mysql.MySQLError{Number: 1062}},
		{"postgres", true, "$1, $2, $3, $4, $5", "$1", &pgconn.PgError{Code: "23505"}},
	} {
		t.Run(dialect.name, func(t *testing.T) {
			db, mock, err := sqlmock.New()
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			s := NewSQLStore(db, dialect.postgres)
			appSQL := regexp.QuoteMeta("INSERT INTO recruiting_applications (id, fingerprint, payload, submitted_at_ms, status) VALUES (" + dialect.arguments + ")")
			fileSQL := regexp.QuoteMeta("INSERT INTO recruiting_attachments (application_id, attachment_index, file_name, file_size, content) VALUES (" + dialect.arguments + ")")
			begin := func() *sqlmock.ExpectedExec {
				mock.ExpectBegin()
				return mock.ExpectExec(appSQL).WithArgs(id, submission.Fingerprint, sqlmock.AnyArg(), int64(1000), "new")
			}
			file := func() *sqlmock.ExpectedExec {
				return mock.ExpectExec(fileSQL).WithArgs(id, 0, "简历.pdf", int64(len(content)), []byte(content))
			}

			begin().WillReturnResult(sqlmock.NewResult(0, 1))
			file().WillReturnResult(sqlmock.NewResult(0, 1))
			mock.ExpectCommit()
			if created, err := s.SaveRecruitingApplication(context.Background(), submission); err != nil || !created {
				t.Fatalf("expected saved record: %v %v", created, err)
			}

			begin().WillReturnResult(sqlmock.NewResult(0, 1))
			file().WillReturnError(errors.New("storage failure"))
			mock.ExpectRollback()
			if _, err := s.SaveRecruitingApplication(context.Background(), submission); err == nil {
				t.Fatal("attachment failure must roll back the application")
			}

			for _, fingerprint := range []string{submission.Fingerprint, "different"} {
				begin().WillReturnError(dialect.duplication)
				mock.ExpectRollback()
				mock.ExpectQuery(regexp.QuoteMeta("SELECT fingerprint FROM recruiting_applications WHERE id = " + dialect.last)).
					WithArgs(id).WillReturnRows(sqlmock.NewRows([]string{"fingerprint"}).AddRow(fingerprint))
				created, err := s.SaveRecruitingApplication(context.Background(), submission)
				if created || (fingerprint == submission.Fingerprint && err != nil) ||
					(fingerprint != submission.Fingerprint && !errors.Is(err, store.ErrRecruitingSubmissionConflict)) {
					t.Fatalf("unexpected duplicate result: %v %v", created, err)
				}
			}
			if err := mock.ExpectationsWereMet(); err != nil {
				t.Fatal(err)
			}
		})
	}
}
