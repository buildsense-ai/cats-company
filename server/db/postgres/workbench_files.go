package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

// ListWorkbenchFileMessages pages file-bearing messages, including legacy uploads.
// The authenticated viewer and membership checks belong to the same statement.
func (a *Adapter) ListWorkbenchFileMessages(ctx context.Context, viewer, beforeID int64, beforeTime time.Time, limit int) ([]*types.Message, error) {
	const query = `WITH ` + readableTopicsCTE + `
SELECT m.id, m.topic_id, m.from_uid, m.content, m.msg_type, m.created_at,
       m.content_blocks, m.mode, m.role, NULL, COALESCE(m.reply_to, 0)
FROM readable_topics readable JOIN messages m ON m.topic_id = readable.id
WHERE (m.msg_type IN ('file','image')
    OR m.content_blocks @> '[{"type":"file"}]'::jsonb
    OR m.content_blocks @> '[{"type":"image"}]'::jsonb)`
	args := []any{viewer}
	cursor := ""
	if beforeID > 0 {
		cursor = " AND (m.created_at, m.id) < ($2, $3)"
		args = append(args, beforeTime, beforeID)
	}
	tail := fmt.Sprintf(" ORDER BY m.created_at DESC, m.id DESC LIMIT $%d", len(args)+1)
	rows, err := a.db.QueryContext(ctx, query+cursor+tail, append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanMessages(rows, "scan workbench file")
}
