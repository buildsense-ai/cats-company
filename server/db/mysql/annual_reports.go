package mysql

import (
	"context"
	"database/sql"
)

const createAnnualReports = `CREATE TABLE IF NOT EXISTS annual_reports (
    owner_uid BIGINT NOT NULL,
    report_year INTEGER NOT NULL,
    lease_until BIGINT NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (owner_uid, report_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`

func (a *Adapter) ReadAnnual(ctx context.Context, owner int64, year int) (string, int64, error) {
	var text string
	var lease int64
	err := a.db.QueryRowContext(ctx, `SELECT content,lease_until FROM annual_reports WHERE owner_uid=? AND report_year=?`, owner, year).Scan(&text, &lease)
	return text, lease, err
}
func (a *Adapter) ClaimAnnual(ctx context.Context, owner int64, year int, previousLease, lease int64, previousContent string) (bool, error) {
	// First claim or an explicit retry. Match both the exact prior result
	// and lease so concurrent submissions cannot replace a completed letter.
	if _, err := a.db.ExecContext(ctx, `INSERT INTO annual_reports (owner_uid, report_year, lease_until, content) VALUES (?, ?, ?, '') ON DUPLICATE KEY UPDATE owner_uid=owner_uid`, owner, year, 0); err != nil {
		return false, err
	}
	res, err := a.db.ExecContext(ctx, `UPDATE annual_reports SET content='',lease_until=? WHERE owner_uid=? AND report_year=? AND lease_until=? AND content=?`, lease, owner, year, previousLease, previousContent)
	if err != nil {
		return false, err
	}
	rows, err := res.RowsAffected()
	return rows == 1, err
}
func (a *Adapter) FinishAnnual(ctx context.Context, owner int64, year int, lease int64, text string) error {
	res, err := a.db.ExecContext(ctx, `UPDATE annual_reports SET content=?,lease_until=0 WHERE owner_uid=? AND report_year=? AND lease_until=? AND content=''`, text, owner, year, lease)
	if err != nil {
		return err
	}
	if rows, err := res.RowsAffected(); err != nil {
		return err
	} else if rows != 1 {
		return sql.ErrNoRows
	}
	return nil
}
