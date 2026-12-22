package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
)

func TestWorkbenchFilesQuery(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a := &Adapter{db: db}
	at := time.Now().UTC()
	rows := func() *sqlmock.Rows {
		return sqlmock.NewRows([]string{"id", "topic_id", "from_uid", "content", "msg_type", "created_at", "content_blocks", "mode", "role", "metadata", "reply_to"}).AddRow(18, "grp_18", 2, "", "text", at, []byte(`[{"type":"image","payload":{"url":"/uploads/images/x.png"}}]`), nil, nil, nil, 0)
	}
	const prefix = `(?s)WITH .*group_members .*channel_managed.*artifact_review.*peer_bot.owner_id.*friends .*FROM readable_topics readable JOIN messages m ON m.topic_id = readable.id .*m.content_blocks.*`
	const order = `ORDER BY m.created_at DESC, m.id DESC LIMIT `
	mock.ExpectQuery(prefix+order+`\$2$`).WithArgs(7, 101).WillReturnRows(rows()).RowsWillBeClosed()
	mock.ExpectQuery(prefix+`AND \(m.created_at, m.id\) < \(\$2, \$3\) `+order+`\$4$`).WithArgs(7, at, 19, 101).WillReturnRows(rows()).RowsWillBeClosed()
	for _, before := range []int64{0, 19} {
		list, err := a.ListWorkbenchFileMessages(context.Background(), 7, before, at, 101)
		if err != nil || len(list) != 1 || list[0].ID != 18 || len(list[0].ContentBlocks) != 1 {
			t.Fatalf("file page = %v, %v", list, err)
		}
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}
