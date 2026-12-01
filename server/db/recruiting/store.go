package recruiting

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/openchat/openchat/server/store"
)

type SQLStore struct {
	db       *sql.DB
	postgres bool
}

func NewSQLStore(db *sql.DB, postgres bool) *SQLStore {
	return &SQLStore{db: db, postgres: postgres}
}

func (s *SQLStore) bind(query string) string {
	if !s.postgres {
		return query
	}
	parts := strings.Split(query, "?")
	var bound strings.Builder
	for i, part := range parts {
		if i > 0 {
			bound.WriteByte('$')
			bound.WriteString(strconv.Itoa(i))
		}
		bound.WriteString(part)
	}
	return bound.String()
}

func isDuplicate(err error) bool {
	var mysqlErr *mysql.MySQLError
	var postgresErr *pgconn.PgError
	return (errors.As(err, &mysqlErr) && mysqlErr.Number == 1062) ||
		(errors.As(err, &postgresErr) && postgresErr.Code == "23505")
}

func (s *SQLStore) SaveRecruitingApplication(ctx context.Context, submission store.RecruitingSubmission) (bool, error) {
	application := submission.Application
	if len(application.Attachments) != len(submission.OpenFiles) {
		return false, errors.New("recruiting attachment metadata mismatch")
	}
	raw, err := json.Marshal(application)
	if err != nil {
		return false, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, s.bind(`INSERT INTO recruiting_applications
		(id, fingerprint, payload, submitted_at_ms, status) VALUES (?, ?, ?, ?, ?)`),
		application.ID, submission.Fingerprint, string(raw), application.SubmittedAt.UnixMilli(), application.Status)
	if isDuplicate(err) {
		_ = tx.Rollback()
		var fingerprint string
		err = s.db.QueryRowContext(ctx, s.bind("SELECT fingerprint FROM recruiting_applications WHERE id = ?"), application.ID).Scan(&fingerprint)
		if err != nil {
			return false, err
		}
		if fingerprint != submission.Fingerprint {
			return false, store.ErrRecruitingSubmissionConflict
		}
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for i, attachment := range application.Attachments {
		file, err := submission.OpenFiles[i]()
		if err != nil {
			return false, err
		}
		content, err := io.ReadAll(io.LimitReader(file, attachment.Size+1))
		_ = file.Close()
		if err != nil {
			return false, err
		}
		if int64(len(content)) != attachment.Size {
			return false, fmt.Errorf("recruiting attachment %d changed while saving", i)
		}
		if _, err := tx.ExecContext(ctx, s.bind(`INSERT INTO recruiting_attachments
			(application_id, attachment_index, file_name, file_size, content) VALUES (?, ?, ?, ?, ?)`),
			application.ID, attachment.Index, attachment.Name, attachment.Size, content); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

type scanner interface {
	Scan(...any) error
}

func scanApplication(row scanner) (store.RecruitingApplication, error) {
	var application store.RecruitingApplication
	var raw []byte
	var status string
	if err := row.Scan(&raw, &status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			err = store.ErrRecruitingApplicationNotFound
		}
		return application, err
	}
	if err := json.Unmarshal(raw, &application); err != nil {
		return application, err
	}
	application.Status = status
	return application, nil
}

func (s *SQLStore) ListRecruitingApplications(ctx context.Context) ([]store.RecruitingApplication, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT payload, status FROM recruiting_applications ORDER BY submitted_at_ms DESC, id DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	applications := make([]store.RecruitingApplication, 0)
	for rows.Next() {
		application, err := scanApplication(rows)
		if err != nil {
			return nil, err
		}
		applications = append(applications, application)
	}
	return applications, rows.Err()
}

func (s *SQLStore) UpdateRecruitingApplicationStatus(ctx context.Context, id, status string, updatedBy int64) (store.RecruitingApplication, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return store.RecruitingApplication{}, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, s.bind(`UPDATE recruiting_applications
		SET status = ?, status_updated_by = ?, status_updated_at_ms = ? WHERE id = ?`),
		status, updatedBy, time.Now().UnixMilli(), id); err != nil {
		return store.RecruitingApplication{}, err
	}
	application, err := scanApplication(tx.QueryRowContext(ctx, s.bind("SELECT payload, status FROM recruiting_applications WHERE id = ?"), id))
	if err != nil {
		return store.RecruitingApplication{}, err
	}
	return application, tx.Commit()
}

func (s *SQLStore) ReadRecruitingAttachment(ctx context.Context, id string, index int) (store.RecruitingAttachment, []byte, error) {
	attachment := store.RecruitingAttachment{Index: index}
	var content []byte
	err := s.db.QueryRowContext(ctx, s.bind(`SELECT file_name, file_size, content FROM recruiting_attachments
		WHERE application_id = ? AND attachment_index = ?`), id, index).Scan(&attachment.Name, &attachment.Size, &content)
	if errors.Is(err, sql.ErrNoRows) {
		err = store.ErrRecruitingApplicationNotFound
	}
	return attachment, content, err
}
