package server

import (
	"context"
	"net/http"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type workbenchFileStore interface {
	ListWorkbenchFileMessages(context.Context, int64, int64, time.Time, int) ([]*types.Message, error)
}

// HandleWorkbenchFiles returns one page across conversations. Do not accept
// account or topic IDs from the client. Recheck access on every page.
func (h *CloudArtifactHandler) HandleWorkbenchFiles(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	db, ok := h.db.(workbenchFileStore)
	if !ok {
		writeJSON(w, http.StatusNotImplemented, map[string]string{"error": "workbench files unavailable"})
		return
	}
	limit := queryIntInRange(r, "limit", defaultAgentFilesLimit, 1, maxAgentFilesLimit)
	before, at := queryInt64(r, "before_id"), queryTime(r, "before_created_at")
	if (r.URL.Query().Has("before_id") || r.URL.Query().Has("before_created_at")) && (before == 0 || at.IsZero()) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid cursor"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	rows, err := db.ListWorkbenchFileMessages(ctx, uid, before, at, limit+1)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "failed to load workbench files"})
		return
	}
	more := len(rows) > limit
	var nextID int64
	var nextTime string
	if more {
		rows = rows[:limit]
		last := rows[len(rows)-1]
		nextID, nextTime = last.ID, formatFileCursorTime(last.CreatedAt)
	}
	// A forwarded file in two conversations must remain discoverable by either name.
	files := agentFilesFromMessages(rows, nil)
	writeJSON(w, http.StatusOK, map[string]any{"files": files, "has_more": more,
		"next_before_id": nextID, "next_before_created_at": nextTime})
}
