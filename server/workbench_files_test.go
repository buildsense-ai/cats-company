package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type workbenchFilesTestStore struct {
	*agentFileTestStore
	err error
}

func (s *workbenchFilesTestStore) ListWorkbenchFileMessages(ctx context.Context, uid, before int64, at time.Time, limit int) ([]*types.Message, error) {
	if _, ok := ctx.Deadline(); !ok {
		return nil, errors.New("missing deadline")
	}
	s.fileMessageCalls++
	s.queriedAgentUID, s.queriedBeforeID, s.queriedBeforeAt, s.queriedLimit = uid, before, at, limit
	return s.messages, s.err
}

func TestWorkbenchFilesPagination(t *testing.T) {
	at := time.Date(2026, 1, 7, 8, 0, 0, 123456000, time.UTC)
	s := &workbenchFilesTestStore{agentFileTestStore: newAgentFileTestStore(7, 440)}
	for i, topic := range []string{"grp_8", "p2p_7_440", "grp_8"} {
		s.messages = append(s.messages, &types.Message{ID: int64(10 - i), TopicID: topic, CreatedAt: at, ContentBlocks: []types.ContentBlock{
			{Type: "file", Payload: map[string]any{"name": "共享.pdf", "url": "/uploads/files/report.pdf"}},
		}})
	}
	h := NewCloudArtifactHandler("https://example.test/index.json", nil)
	h.SetStore(s)
	request := func(query string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.HandleWorkbenchFiles(w, authenticatedArtifactRequestPath(http.MethodGet, "/api/workbench/files?"+query))
		return w
	}
	w := request("uid=999&topic_id=grp_777&limit=2")
	var result struct {
		Files []agentFileRecord `json:"files"`
		More  bool              `json:"has_more"`
		ID    int64             `json:"next_before_id"`
		At    string            `json:"next_before_created_at"`
	}
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &result) != nil ||
		s.queriedAgentUID != 7 || s.queriedLimit != 3 || !result.More || result.ID != 9 || result.At != at.Format(time.RFC3339Nano) ||
		len(result.Files) != 2 || result.Files[0].TopicID != "grp_8" || result.Files[1].TopicID != "p2p_7_440" {
		t.Fatalf("incorrect first page or viewer: %d %s", w.Code, w.Body)
	}
	s.messages = s.messages[2:]
	w = request("limit=2&before_id=9&before_created_at=" + url.QueryEscape(result.At))
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Files) != 1 || result.More || result.ID != 0 ||
		s.queriedBeforeID != 9 || !s.queriedBeforeAt.Equal(at) || s.queriedAgentUID != 7 {
		t.Fatalf("incorrect second page: %d %s", w.Code, w.Body)
	}
	for _, query := range []string{"before_id=1", "before_created_at=2026-01-01T00:00:00Z", "before_id=-1&before_created_at=bad"} {
		if w = request(query); w.Code != 400 || s.fileMessageCalls != 2 {
			t.Fatalf("invalid cursor: %s %d", query, w.Code)
		}
	}
	w = httptest.NewRecorder()
	h.HandleWorkbenchFiles(w, httptest.NewRequest(http.MethodGet, "/api/workbench/files?uid=7", nil))
	if w.Code != 401 || s.fileMessageCalls != 2 {
		t.Fatal("unauthenticated request reached storage")
	}
	s.err = errors.New("private database error")
	if w = request(""); w.Code != 503 || strings.Contains(w.Body.String(), "private") || strings.Contains(w.Body.String(), "report.pdf") {
		t.Fatalf("database error response %s", w.Body)
	}
}
