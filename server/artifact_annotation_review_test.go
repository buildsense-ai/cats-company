package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

type annotationAccessTestStore struct {
	*openBindingTestStore
	requests map[string]store.ArtifactAnnotationAccess
	modes    map[string]string
}

func (s *annotationAccessTestStore) GetArtifactAnnotationMode(_ context.Context, app string, agent int64) (string, error) {
	mode := s.modes[reviewKey(app, agent, 0)]
	if mode == "" {
		mode = store.ArtifactAnnotationModeApproval
	}
	return mode, nil
}

func (s *annotationAccessTestStore) SetArtifactAnnotationMode(_ context.Context, app string, agent int64, mode string) error {
	s.modes[reviewKey(app, agent, 0)] = mode
	return nil
}

func (s *annotationAccessTestStore) DeleteArtifactAnnotationAccess(_ context.Context, app string, agent int64) error {
	delete(s.modes, reviewKey(app, agent, 0))
	for key, row := range s.requests {
		if key == reviewKey(app, agent, row.ViewerUID) {
			delete(s.requests, key)
		}
	}
	return nil
}

func reviewKey(app string, agent, viewer int64) string {
	return fmt.Sprintf("%s/%d/%d", app, agent, viewer)
}

func (s *annotationAccessTestStore) GetArtifactAnnotationAccess(_ context.Context, app string, agent, viewer int64) (store.ArtifactAnnotationAccess, error) {
	row, ok := s.requests[reviewKey(app, agent, viewer)]
	if !ok {
		return row, sql.ErrNoRows
	}
	return row, nil
}

func (s *annotationAccessTestStore) ListArtifactAnnotationAccess(ctx context.Context, app string, agent int64) ([]store.ArtifactAnnotationAccess, error) {
	result := []store.ArtifactAnnotationAccess{}
	if row, err := s.GetArtifactAnnotationAccess(ctx, app, agent, 8); err == nil {
		result = append(result, row)
	}
	return result, nil
}

func (s *annotationAccessTestStore) ChangeArtifactAnnotationAccess(ctx context.Context, app string, agent, viewer int64, action, note string) (store.ArtifactAnnotationAccess, error) {
	row, _ := s.GetArtifactAnnotationAccess(ctx, app, agent, viewer)
	row.ViewerUID = viewer
	switch {
	case action == "request" && (row.Status == "" || row.Status == "none"):
		row.Status, row.Note = "pending", note
	case action == "approve" && row.Status == "pending", action == "grant":
		row.Status = "approved"
	case action == "deny" && row.Status == "pending":
		row.Status = "denied"
	case action == "revoke" && row.Status == "approved":
		row.Status = "revoked"
	default:
		return row, store.ErrArtifactAnnotationDecision
	}
	s.requests[reviewKey(app, agent, viewer)] = row
	return row, nil
}

func (s *annotationAccessTestStore) OpenArtifactAnnotationGroup(ctx context.Context, app string, agent, viewer int64, manager bool) (int64, error) {
	row, _ := s.GetArtifactAnnotationAccess(ctx, app, agent, viewer)
	mode, _ := s.GetArtifactAnnotationMode(ctx, app, agent)
	if row.Status != "approved" && !manager && mode != store.ArtifactAnnotationModeOpen {
		return 0, store.ErrArtifactAnnotationDecision
	}
	if row.Status == "" {
		row.Status, row.ViewerUID = "none", viewer
	}
	if row.GroupID == 0 {
		row.GroupID = int64(10 + len(s.groups))
		s.requests[reviewKey(app, agent, viewer)] = row
		s.groups[row.GroupID] = &types.Group{ID: row.GroupID, OwnerID: agent, Kind: types.GroupKindArtifactReview, AgentIDs: []int64{agent}}
		s.members[row.GroupID] = []*types.GroupMember{{UserID: viewer}, {UserID: agent, IsBot: true}}
		s.groupMembers[fmt.Sprintf("%d:%d", row.GroupID, viewer)] = true
		s.groupMembers[fmt.Sprintf("%d:%d", row.GroupID, agent)] = true
	}
	return row.GroupID, nil
}

func (s *annotationAccessTestStore) IsChannelManagedGroup(groupID int64) (bool, error) {
	return s.groups[groupID] != nil && types.IsManagedGroupKind(s.groups[groupID].Kind), nil
}

func newAnnotationAccessFixture(t *testing.T) (*openBindingFixture, *annotationAccessTestStore) {
	t.Helper()
	f := newOpenBindingFixture(t)
	f.reviewFixture = true
	db := &annotationAccessTestStore{
		openBindingTestStore: f.db,
		requests:             make(map[string]store.ArtifactAnnotationAccess), modes: make(map[string]string),
	}
	f.hub.db = db
	f.bindings.messages.db = db
	auth := JWTAuthMiddlewareWithDB(db)
	f.mux.HandleFunc("GET /api/artifacts/annotation-access/{app}", auth(f.bindings.HandleArtifactReviewAccess))
	f.mux.HandleFunc("POST /api/artifacts/annotation-access/{app}", auth(f.bindings.HandleArtifactReviewAccess))
	f.mux.HandleFunc("GET /api/artifacts/annotation-access/{app}/{section}", auth(f.bindings.HandleArtifactReviewAccess))
	return f, db
}

func TestArtifactAnnotationAccessNonFriendFlow(t *testing.T) {
	f, _ := newAnnotationAccessFixture(t)
	base := "/api/artifacts/annotation-access/board"
	viewer := f.otherActor
	owner := f.token
	initial := f.request(t, "GET", base, viewer, nil, 200)
	if initial["status"] != "none" {
		t.Fatal(initial)
	}
	f.request(t, "GET", base+"/members", viewer, nil, 403)
	f.request(t, "POST", base, viewer, map[string]any{"action": "grant", "viewer_uid": 8}, 403)
	f.request(t, "POST", base, viewer, map[string]any{"action": "request", "viewer_uid": 7}, 400)
	f.request(t, "POST", base, viewer, map[string]any{"action": "request", "note": "内容评审"}, 200)
	launch := map[string]any{"app": "board", "annotation_review": true}
	f.request(t, "POST", "/api/artifacts/launch", viewer, launch, 403)
	requests := f.request(t, "GET", base+"/members", owner, nil, 200)
	if len(requests["members"].([]any)) != 1 {
		t.Fatal(requests)
	}
	f.request(t, "POST", base, owner, map[string]any{"action": "approve", "viewer_uid": 8}, 200)
	f.request(t, "POST", base, owner, map[string]any{"action": "deny", "viewer_uid": 8}, 409)
	other := f.request(t, "GET", "/api/artifacts/annotation-access/board-two", viewer, nil, 200)
	if other["status"] != "none" {
		t.Fatal("app grant applies to another app for the same Agent", other)
	}
	f.request(t, "POST", "/api/artifacts/launch", viewer, map[string]any{"app": "board-two", "annotation_review": true}, 403)
	opened := f.request(t, "POST", "/api/artifacts/launch", viewer, launch, 200)
	var binding ArtifactOpenBinding
	raw, _ := json.Marshal(opened["open_binding"])
	if err := json.Unmarshal(raw, &binding); err != nil || binding.TopicID == "" || binding.AppID != "board" {
		t.Fatalf("invalid review binding: %s", raw)
	}
	f.request(t, "GET", "/api/messages?topic_id="+binding.TopicID, viewer, nil, 404)
	f.request(t, "POST", "/api/messages/send", viewer, map[string]any{"topic_id": binding.TopicID, "content": "无关消息", "type": "text"}, http.StatusNotFound)
	payload := boundPayload(binding, "review-1")
	f.request(t, "POST", "/api/artifacts/annotations", viewer, payload, 400)
	delete(payload, "reply_to")
	f.request(t, "POST", "/api/artifacts/annotations", viewer, payload, 200)
	history := f.request(t, "GET", base+"/conversation", viewer, nil, 200)
	if len(history["messages"].([]any)) != 1 || len(f.db.durable) != 1 || f.db.durable[0].FromUID != 8 {
		t.Fatal("review was not stored as the approved viewer", history)
	}
	f.request(t, "POST", base, owner, map[string]any{"action": "revoke", "viewer_uid": 8}, 200)
	payload["client_msg_id"] = "after-revocation"
	f.request(t, "POST", "/api/artifacts/annotations", viewer, payload, 403)
	f.request(t, "GET", base+"/conversation", viewer, nil, 403)
	f.request(t, "POST", "/api/artifacts/launch", viewer, launch, 403)
	if len(f.db.durable) != 1 {
		t.Fatal("a revoked viewer appended a comment")
	}
}

func TestArtifactAnnotationConversationKeepsReplyAttachments(t *testing.T) {
	f, _ := newAnnotationAccessFixture(t)
	const base = "/api/artifacts/annotation-access/board"
	f.request(t, "POST", base, f.token, map[string]any{"action": "grant", "viewer_uid": 8}, 200)
	opened := f.request(t, "POST", "/api/artifacts/launch", f.otherActor, map[string]any{
		"app": "board", "annotation_review": true,
	}, 200)
	binding := opened["open_binding"].(map[string]any)
	topicID := binding["topic_id"].(string)
	agentUID := int64(binding["agent_uid"].(float64))
	f.db.durable = []*types.Message{
		{ID: 1, TopicID: topicID, FromUID: 8, MsgType: "text", Content: "请更新报告"},
		{ID: 2, TopicID: topicID, FromUID: agentUID, MsgType: "thinking", Content: "内部处理过程"},
		{ID: 3, TopicID: topicID, FromUID: agentUID, MsgType: "text", ContentBlocks: []types.ContentBlock{
			{Type: "thinking", Thinking: "内部处理过程"},
			{Type: "assistant_text", Text: "报告已更新"},
			{Type: "file", Payload: map[string]interface{}{"name": "新版报告.pdf", "url": "/uploads/files/report.pdf"}},
		}},
		{ID: 4, TopicID: topicID, FromUID: 77, MsgType: "text", Content: "其他成员的消息"},
	}
	history := f.request(t, "GET", base+"/conversation", f.otherActor, nil, 200)["messages"].([]any)
	if len(history) != 2 {
		t.Fatal(history)
	}
	reply := history[1].(map[string]any)
	blocks := reply["content_blocks"].([]any)
	if reply["from_agent"] != true || len(blocks) != 2 || blocks[0].(map[string]any)["text"] != "报告已更新" ||
		blocks[1].(map[string]any)["payload"].(map[string]any)["name"] != "新版报告.pdf" {
		t.Fatal(reply)
	}
}

func TestArtifactAnnotationOpenModeBelongsToOneAppAndCanBeClosed(t *testing.T) {
	f, db := newAnnotationAccessFixture(t)
	db.users[10] = gatewayAnnotationHuman(10)
	creator, err := GenerateToken(10, "human10", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.EnsureArtifactAppMetadata(context.Background(), store.ArtifactAppMetadata{AppID: "board", AgentUID: 9, CreatorUID: 10}); err != nil {
		t.Fatal(err)
	}
	base := "/api/artifacts/annotation-access/board"
	viewer := f.otherActor
	modeURL := "/api/artifacts/annotation-access?app=board"
	setMode := map[string]any{"mode": "open"}
	if membership := f.request(t, "GET", base+"/members", creator, nil, 200); membership["mode"] != "approval" {
		t.Fatal(membership)
	}
	f.request(t, "PUT", modeURL, viewer, setMode, 403)
	f.request(t, "PUT", "/api/artifacts/annotation-access?app=board-two", creator, setMode, 403)
	f.request(t, "PUT", modeURL, creator, setMode, 200)
	if state := f.request(t, "GET", base, viewer, nil, 200); state["status"] != "approved" {
		t.Fatal(state)
	}
	f.request(t, "POST", "/api/artifacts/launch", viewer, map[string]any{"app": "board-two", "annotation_review": true}, 403)
	opened := f.request(t, "POST", "/api/artifacts/launch", viewer, map[string]any{"app": "board", "annotation_review": true}, 200)
	var binding ArtifactOpenBinding
	raw, _ := json.Marshal(opened["open_binding"])
	if err := json.Unmarshal(raw, &binding); err != nil || binding.AppID != "board" {
		t.Fatalf("invalid review binding: %s", raw)
	}
	payload := boundPayload(binding, "open-review")
	delete(payload, "reply_to")
	f.request(t, "POST", "/api/artifacts/annotations", viewer, payload, 200)
	if history := f.request(t, "GET", base+"/conversation", viewer, nil, 200); len(history["messages"].([]any)) != 1 {
		t.Fatal(history)
	}
	f.request(t, "PUT", modeURL, f.token, map[string]any{"mode": "approval"}, 200)
	payload["client_msg_id"] = "closed-review"
	f.request(t, "POST", "/api/artifacts/annotations", viewer, payload, 403)
	f.request(t, "GET", base+"/conversation", viewer, nil, 403)
	if state := f.request(t, "GET", base, viewer, nil, 200); state["status"] != "none" {
		t.Fatal("open access persisted as an explicit grant", state)
	}
	f.request(t, "POST", base, creator, map[string]any{"action": "grant", "viewer_uid": 8}, 200)
	f.request(t, "GET", base+"/conversation", viewer, nil, 200)
}
