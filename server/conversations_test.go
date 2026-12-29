package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// TestBuildGroupConversationSummary_FallbackToCreatedAt 测试：
// 当群组没有消息时，使用 created_at 作为排序时间
func TestBuildGroupConversationSummary_FallbackToCreatedAt(t *testing.T) {
	now := time.Now()
	createdAt := now.Add(-1 * time.Hour)

	group := &types.Group{
		ID:          1,
		Name:        "Test Group",
		OwnerID:     100,
		MemberCount: 4,
		AgentIDs:    []int64{42, 43},
		CreatedAt:   createdAt,
	}

	summary := buildGroupConversationSummary("grp_1", group, nil)

	if summary.LastTime == nil {
		t.Fatal("LastTime should not be nil when group has no messages")
	}
	if !summary.LastTime.Equal(createdAt) {
		t.Fatalf("expected LastTime=%v, got %v", createdAt, summary.LastTime)
	}
	if summary.ID != "grp_1" {
		t.Fatalf("expected ID=grp_1, got %s", summary.ID)
	}
	if summary.Name != "Test Group" {
		t.Fatalf("expected Name=Test Group, got %s", summary.Name)
	}
	if !summary.IsGroup {
		t.Fatal("expected IsGroup=true")
	}
	if summary.GroupID != 1 {
		t.Fatalf("expected GroupID=1, got %d", summary.GroupID)
	}
	if summary.MemberCount != 4 {
		t.Fatalf("expected MemberCount=4, got %d", summary.MemberCount)
	}
	if len(summary.AgentIDs) != 2 || summary.AgentIDs[0] != 42 || summary.AgentIDs[1] != 43 {
		t.Fatalf("expected AgentIDs=[42 43], got %v", summary.AgentIDs)
	}
}

// TestBuildGroupConversationSummary_UsesLatestMessageWhenAvailable 测试：
// 当群组有消息时，使用最新消息时间而不是 created_at
func TestBuildGroupConversationSummary_UsesLatestMessageWhenAvailable(t *testing.T) {
	groupCreatedAt := time.Now().Add(-2 * time.Hour)
	messageTime := time.Now().Add(-10 * time.Minute)

	group := &types.Group{
		ID:        2,
		Name:      "Active Group",
		OwnerID:   100,
		CreatedAt: groupCreatedAt,
	}

	latestMsg := &types.Message{
		ID:        999,
		CreatedAt: messageTime,
		Content:   "Hello",
		MsgType:   "text",
	}

	summary := buildGroupConversationSummary("grp_2", group, latestMsg)

	if summary.LastTime == nil {
		t.Fatal("LastTime should not be nil when group has messages")
	}
	if !summary.LastTime.Equal(messageTime) {
		t.Fatalf("expected LastTime=%v (message time), got %v", messageTime, summary.LastTime)
	}
	if summary.Preview != "Hello" {
		t.Fatalf("expected Preview=Hello, got %s", summary.Preview)
	}
	if summary.LatestSeq != 999 {
		t.Fatalf("expected LatestSeq=999, got %d", summary.LatestSeq)
	}
}

// TestBuildGroupConversationSummary_UsesCreatedAtWhenLatestIsOlder 测试：
// 如果群组最新消息时间早于创建时间，仍使用 created_at 作为排序时间
func TestBuildGroupConversationSummary_UsesCreatedAtWhenLatestIsOlder(t *testing.T) {
	groupCreatedAt := time.Now()
	messageTime := groupCreatedAt.Add(-10 * time.Minute)

	group := &types.Group{
		ID:        3,
		Name:      "New Topic",
		OwnerID:   100,
		CreatedAt: groupCreatedAt,
	}

	latestMsg := &types.Message{
		ID:        1000,
		CreatedAt: messageTime,
		Content:   "Older message",
		MsgType:   "text",
	}

	summary := buildGroupConversationSummary("grp_3", group, latestMsg)

	if summary.LastTime == nil {
		t.Fatal("LastTime should not be nil")
	}
	if !summary.LastTime.Equal(groupCreatedAt) {
		t.Fatalf("expected LastTime=%v (group created time), got %v", groupCreatedAt, summary.LastTime)
	}
	if summary.Preview != "Older message" {
		t.Fatalf("expected Preview=Older message, got %s", summary.Preview)
	}
	if summary.LatestSeq != 1000 {
		t.Fatalf("expected LatestSeq=1000, got %d", summary.LatestSeq)
	}
}

// TestConversationLess_NoMessagesGroupAtTop 测试：
// 验证无消息群组按创建时间降序排列（越新越靠前），复用实际排序函数
func TestConversationLess_NoMessagesGroupAtTop(t *testing.T) {
	now := time.Now()

	olderGroup := &types.Group{
		ID:        10,
		Name:      "Older Group",
		OwnerID:   100,
		CreatedAt: now.Add(-2 * time.Hour),
	}
	newerGroup := &types.Group{
		ID:        11,
		Name:      "Newer Group",
		OwnerID:   100,
		CreatedAt: now.Add(-1 * time.Hour),
	}

	olderSummary := buildGroupConversationSummary("grp_10", olderGroup, nil)
	newerSummary := buildGroupConversationSummary("grp_11", newerGroup, nil)

	if olderSummary.LastTime == nil || newerSummary.LastTime == nil {
		t.Fatal("both groups should have LastTime")
	}
	if !newerSummary.LastTime.After(*olderSummary.LastTime) {
		t.Fatal("newer group should have later LastTime")
	}

	conversations := []*types.ConversationSummary{olderSummary, newerSummary}
	sort.SliceStable(conversations, conversationLess(conversations))

	if conversations[0].GroupID != 11 {
		t.Fatalf("expected newer group first, got groupID=%d", conversations[0].GroupID)
	}
}

// TestConversationLess_SameCreatedAtUsesGroupIDDesc 测试：
// MySQL 时间戳可能只有秒级精度，同一秒创建的群应使用 ID 确定新群优先
func TestConversationLess_SameCreatedAtUsesGroupIDDesc(t *testing.T) {
	createdAt := time.Now().Truncate(time.Second)

	olderIDGroup := buildGroupConversationSummary("grp_30", &types.Group{
		ID:        30,
		Name:      "Older ID",
		OwnerID:   100,
		CreatedAt: createdAt,
	}, nil)
	newerIDGroup := buildGroupConversationSummary("grp_31", &types.Group{
		ID:        31,
		Name:      "Newer ID",
		OwnerID:   100,
		CreatedAt: createdAt,
	}, nil)

	conversations := []*types.ConversationSummary{olderIDGroup, newerIDGroup}
	sort.SliceStable(conversations, conversationLess(conversations))

	if conversations[0].GroupID != 31 {
		t.Fatalf("expected higher group ID first when timestamps tie, got GroupID=%d", conversations[0].GroupID)
	}
}

// TestConversationLess_SameTimePrefersGroup 测试：
// 同秒情况下，新话题应优先浮到会话区顶部，避免创建后看起来仍在底部
func TestConversationLess_SameTimePrefersGroup(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	groupSummary := buildGroupConversationSummary("grp_40", &types.Group{
		ID:        40,
		Name:      "New Topic",
		OwnerID:   100,
		CreatedAt: now,
	}, nil)
	friendSummary := buildFriendConversationSummary("p2p_100_200", &types.User{
		ID:          200,
		DisplayName: "Friend",
		Username:    "friend",
	}, &types.Message{
		ID:        999,
		TopicID:   "p2p_100_200",
		FromUID:   200,
		Content:   "Same second",
		MsgType:   "text",
		CreatedAt: now,
	}, nil)

	conversations := []*types.ConversationSummary{friendSummary, groupSummary}
	sort.SliceStable(conversations, conversationLess(conversations))

	if conversations[0].GroupID != 40 {
		t.Fatalf("expected group first when timestamps tie, got %#v", conversations[0])
	}
}

func TestBuildFriendConversationSummaryUsesBotBodyLeaseForBotOnline(t *testing.T) {
	hub := NewHub(nil, nil)
	hub.addClient(&Client{uid: 42, send: make(chan []byte, 1)})
	botWithoutBody := buildFriendConversationSummary("p2p_7_42", &types.User{
		ID:          42,
		DisplayName: "ck1",
		Username:    "ck1",
		AccountType: types.AccountBot,
	}, nil, hub)
	if botWithoutBody.IsOnline {
		t.Fatalf("bot without active body lease must be offline: %+v", botWithoutBody)
	}

	if _, err := hub.bodyLeases.acquire(43, "body-xiaoba", "conn-xiaoba"); err != nil {
		t.Fatalf("acquire bot body lease: %v", err)
	}
	hub.addRegisteredClient(&Client{
		uid:          43,
		accountType:  types.AccountBot,
		bodyID:       "body-xiaoba",
		connectionID: "conn-xiaoba",
		send:         make(chan []byte, 1),
	})
	activeBot := buildFriendConversationSummary("p2p_7_43", &types.User{
		ID:          43,
		DisplayName: "XiaoBa",
		Username:    "xiaoba",
		AccountType: types.AccountBot,
	}, nil, hub)
	if !activeBot.IsOnline {
		t.Fatalf("bot with active body lease must be online: %+v", activeBot)
	}
}

// TestConversationLess_MixedWithP2P 测试：
// 验证无消息群组 vs 无消息 P2P 会话的排序，复用实际排序函数
func TestConversationLess_MixedWithP2P(t *testing.T) {
	now := time.Now()

	group := &types.Group{
		ID:        20,
		Name:      "Empty Group",
		OwnerID:   100,
		CreatedAt: now.Add(-30 * time.Minute),
	}
	groupSummary := buildGroupConversationSummary("grp_20", group, nil)

	friend := &types.User{
		ID:          200,
		DisplayName: "Friend",
		Username:    "friend",
	}
	friendSummary := buildFriendConversationSummary("p2p_100_200", friend, nil, nil)

	if groupSummary.LastTime == nil {
		t.Fatal("group LastTime should use created_at")
	}
	if friendSummary.LastTime != nil {
		t.Fatal("P2P LastTime should be nil when no messages")
	}

	conversations := []*types.ConversationSummary{friendSummary, groupSummary}
	sort.SliceStable(conversations, conversationLess(conversations))

	if conversations[0].GroupID != 20 {
		t.Fatalf("expected empty group first, got GroupID=%d", conversations[0].GroupID)
	}
}

type conversationTestStore struct {
	store.Store
	friends                       []*types.User
	groups                        []*types.Group
	ownerBots                     []map[string]interface{}
	latestByTopic                 map[string]*types.Message
	taskStatuses                  map[string]*types.ConversationTaskStatus
	projectTopics                 []*types.ProjectTopic
	requestedIDs                  []string
	titles                        map[string]string
	allowRename                   bool
	renamedOwner                  int64
	renamedTopic                  string
	renamedTitle                  string
	mutedTopics                   map[string]bool
	notificationPreferenceErr     error
	notificationPreferenceOwner   int64
	notificationPreferenceTopicID string
	notificationPreferenceMuted   bool
	groupMembership               map[int64]bool
}

func (s *conversationTestStore) GetFriends(uid int64) ([]*types.User, error) {
	return s.friends, nil
}

func (s *conversationTestStore) GetUserGroups(userID int64) ([]*types.Group, error) {
	return s.groups, nil
}

func (s *conversationTestStore) ListBotsByOwner(ownerID int64) ([]map[string]interface{}, error) {
	return s.ownerBots, nil
}

func (s *conversationTestStore) GetLatestMessagesForTopics(topicIDs []string) (map[string]*types.Message, error) {
	s.requestedIDs = append([]string(nil), topicIDs...)
	if s.latestByTopic == nil {
		return map[string]*types.Message{}, nil
	}
	return s.latestByTopic, nil
}

func (s *conversationTestStore) GetConversationTaskStatuses(topicIDs []string) (map[string]*types.ConversationTaskStatus, error) {
	out := make(map[string]*types.ConversationTaskStatus)
	for _, topicID := range topicIDs {
		if status := s.taskStatuses[topicID]; status != nil {
			out[topicID] = status
		}
	}
	return out, nil
}

func (s *conversationTestStore) GetConversationTaskStatusForSource(topicID string, sourceUID int64) (*types.ConversationTaskStatus, error) {
	status := s.taskStatuses[topicID]
	if status == nil || status.SourceUID != sourceUID {
		return nil, nil
	}
	return status, nil
}

func (s *conversationTestStore) UpsertConversationTaskStatus(status *types.ConversationTaskStatus) (*types.ConversationTaskStatus, error) {
	if s.taskStatuses == nil {
		s.taskStatuses = make(map[string]*types.ConversationTaskStatus)
	}
	prepared := prepareTestConversationTaskStatus(status)
	s.taskStatuses[prepared.TopicID] = prepared
	return prepared, nil
}

func (s *conversationTestStore) ListProjectTopics(ownerUID int64) ([]*types.ProjectTopic, error) {
	return s.projectTopics, nil
}

func TestBuildGroupConversationSummaryMarksAgentTasks(t *testing.T) {
	summary := buildGroupConversationSummary("grp_77", &types.Group{
		ID:      77,
		Name:    "Release Review Task",
		Kind:    types.GroupKindAgentTask,
		HasBot:  true,
		OwnerID: 100,
	}, nil)

	if !summary.IsGroup {
		t.Fatal("expected agent task to remain a group conversation")
	}
	if !summary.IsAgentTask {
		t.Fatal("expected agent task marker in conversation summary")
	}
}

func (s *conversationTestStore) GetConversationTitles(ownerID int64, topicIDs []string) (map[string]string, error) {
	return s.titles, nil
}

func (s *conversationTestStore) UpdateConversationTitle(ownerID int64, topicID, title string) (bool, error) {
	s.renamedOwner = ownerID
	s.renamedTopic = topicID
	s.renamedTitle = title
	return s.allowRename, nil
}

func (s *conversationTestStore) ListMutedConversationTopics(_ context.Context, ownerID int64, topicIDs []string) (map[string]bool, error) {
	if s.notificationPreferenceErr != nil {
		return nil, s.notificationPreferenceErr
	}
	muted := make(map[string]bool)
	for _, topicID := range topicIDs {
		if s.mutedTopics[topicID] {
			muted[topicID] = true
		}
	}
	return muted, nil
}

func (s *conversationTestStore) SetConversationNotificationsMuted(_ context.Context, ownerID int64, topicID string, muted bool) error {
	if s.notificationPreferenceErr != nil {
		return s.notificationPreferenceErr
	}
	if s.mutedTopics == nil {
		s.mutedTopics = make(map[string]bool)
	}
	s.notificationPreferenceOwner = ownerID
	s.notificationPreferenceTopicID = topicID
	s.notificationPreferenceMuted = muted
	if muted {
		s.mutedTopics[topicID] = true
	} else {
		delete(s.mutedTopics, topicID)
	}
	return nil
}

func (s *conversationTestStore) IsConversationNotificationsMuted(_ context.Context, _ int64, topicID string) (bool, error) {
	if s.notificationPreferenceErr != nil {
		return false, s.notificationPreferenceErr
	}
	return s.mutedTopics[topicID], nil
}

func (s *conversationTestStore) IsGroupMember(groupID, _ int64) (bool, error) {
	return s.groupMembership[groupID], nil
}

func TestConversationsIncludeOwnedAgentsWithoutFriendRelationship(t *testing.T) {
	now := time.Date(2026, 5, 30, 8, 0, 0, 0, time.UTC)
	store := &conversationTestStore{
		ownerBots: []map[string]interface{}{
			{
				"id":           int64(42),
				"username":     "dev-agent",
				"display_name": "Dev Agent",
				"avatar_url":   "/uploads/dev.png",
			},
		},
		latestByTopic: map[string]*types.Message{
			"p2p_7_42": {ID: 9, TopicID: "p2p_7_42", FromUID: 7, Content: "hello dev", MsgType: "text", CreatedAt: now},
		},
		projectTopics: []*types.ProjectTopic{{ProjectID: 12, ProjectName: "Website Launch", TopicID: "p2p_7_42"}},
	}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/conversations", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleList(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Conversations []*types.ConversationSummary `json:"conversations"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Conversations) != 1 {
		t.Fatalf("conversation count=%d, want 1: %+v", len(body.Conversations), body.Conversations)
	}
	got := body.Conversations[0]
	if got.ID != "p2p_7_42" || got.Name != "Dev Agent" || got.FriendID != 42 || !got.IsBot {
		t.Fatalf("unexpected owner agent conversation: %+v", got)
	}
	if got.Preview != "hello dev" || got.LatestSeq != 9 {
		t.Fatalf("unexpected latest message fields: %+v", got)
	}
	if got.ProjectID != 12 || got.ProjectName != "Website Launch" {
		t.Fatalf("unexpected project fields: %+v", got)
	}
	if len(store.requestedIDs) != 1 || store.requestedIDs[0] != "p2p_7_42" {
		t.Fatalf("requested topic ids = %#v, want p2p_7_42", store.requestedIDs)
	}
}

func TestConversationsUseCustomTaskTitle(t *testing.T) {
	store := &conversationTestStore{
		ownerBots: []map[string]interface{}{{
			"id":           int64(42),
			"username":     "dev-agent",
			"display_name": "Dev Agent",
		}},
		titles: map[string]string{"p2p_7_42": "Release checklist"},
	}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/conversations", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleList(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Conversations []*types.ConversationSummary `json:"conversations"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Conversations) != 1 || body.Conversations[0].Name != "Release checklist" {
		t.Fatalf("unexpected custom task title: %+v", body.Conversations)
	}
}

func TestConversationTitleUpdate(t *testing.T) {
	store := &conversationTestStore{allowRename: true}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodPatch, "/api/conversations", strings.NewReader(`{"topic_id":"p2p_7_42","name":" Release checklist "}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.Handle(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if store.renamedOwner != 7 || store.renamedTopic != "p2p_7_42" || store.renamedTitle != "Release checklist" {
		t.Fatalf("unexpected rename request: owner=%d topic=%q title=%q", store.renamedOwner, store.renamedTopic, store.renamedTitle)
	}
}

func TestConversationTitleUpdateRejectsUnrelatedTask(t *testing.T) {
	store := &conversationTestStore{allowRename: true}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodPatch, "/api/conversations", strings.NewReader(`{"topic_id":"p2p_8_42","name":"Not mine"}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.Handle(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if store.renamedTopic != "" {
		t.Fatalf("unexpected rename for unrelated task: %q", store.renamedTopic)
	}
}

func TestConversationsIncludeNotificationMuteState(t *testing.T) {
	store := &conversationTestStore{
		friends: []*types.User{{ID: 8, Username: "alice", DisplayName: "Alice"}},
		groups:  []*types.Group{{ID: 9, Name: "Muted group", OwnerID: 7}},
		mutedTopics: map[string]bool{
			"p2p_7_8": true,
		},
	}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/conversations", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleList(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Conversations []map[string]interface{} `json:"conversations"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	byTopic := make(map[string]map[string]interface{}, len(body.Conversations))
	for _, conversation := range body.Conversations {
		byTopic[conversation["id"].(string)] = conversation
	}
	if muted, ok := byTopic["p2p_7_8"]["notifications_muted"].(bool); !ok || !muted {
		t.Fatalf("P2P mute state = %#v, want true", byTopic["p2p_7_8"])
	}
	if muted, ok := byTopic["grp_9"]["notifications_muted"].(bool); !ok || muted {
		t.Fatalf("group mute state = %#v, want false", byTopic["grp_9"])
	}
}

func TestConversationsNotificationMuteLookupFailureFailsOpen(t *testing.T) {
	store := &conversationTestStore{
		friends:                   []*types.User{{ID: 8, Username: "alice", DisplayName: "Alice"}},
		notificationPreferenceErr: errors.New("database unavailable"),
	}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/conversations", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleList(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Conversations []*types.ConversationSummary `json:"conversations"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Conversations) != 1 {
		t.Fatalf("conversation count=%d, want 1: %+v", len(body.Conversations), body.Conversations)
	}
	if body.Conversations[0].NotificationsMuted {
		t.Fatalf("notification lookup failure must not mark conversation muted: %+v", body.Conversations[0])
	}
}

func TestConversationNotificationPreferenceUpdatesAccessibleConversation(t *testing.T) {
	tests := []struct {
		name            string
		topicID         string
		store           *conversationTestStore
		muted           bool
		wantStatus      int
		wantStoredValue bool
	}{
		{
			name:    "friend P2P conversation",
			topicID: "p2p_7_8",
			store: &conversationTestStore{
				friends: []*types.User{{ID: 8, Username: "alice"}},
			},
			muted:           true,
			wantStatus:      http.StatusOK,
			wantStoredValue: true,
		},
		{
			name:    "group membership",
			topicID: "grp_9",
			store: &conversationTestStore{
				groupMembership: map[int64]bool{9: true},
			},
			muted:      false,
			wantStatus: http.StatusOK,
		},
		{
			name:    "unrelated P2P conversation",
			topicID: "p2p_7_9",
			store: &conversationTestStore{
				friends: []*types.User{{ID: 8, Username: "alice"}},
			},
			muted:      true,
			wantStatus: http.StatusForbidden,
		},
		{
			name:    "nonmember group",
			topicID: "grp_9",
			store: &conversationTestStore{
				groupMembership: map[int64]bool{9: false},
			},
			muted:      true,
			wantStatus: http.StatusForbidden,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			handler := NewConversationHandler(test.store, nil)
			body := `{"topic_id":"` + test.topicID + `","muted":` + strconv.FormatBool(test.muted) + `}`
			req := httptest.NewRequest(http.MethodPut, "/api/conversations/notification-preferences", strings.NewReader(body))
			req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
			rec := httptest.NewRecorder()

			handler.HandleNotificationPreference(rec, req)

			if rec.Code != test.wantStatus {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
			if test.wantStatus != http.StatusOK {
				if test.store.notificationPreferenceTopicID != "" {
					t.Fatalf("inaccessible topic was persisted: %+v", test.store)
				}
				return
			}
			if test.store.notificationPreferenceOwner != 7 || test.store.notificationPreferenceTopicID != test.topicID || test.store.notificationPreferenceMuted != test.muted {
				t.Fatalf("stored notification preference = owner=%d topic=%q muted=%t", test.store.notificationPreferenceOwner, test.store.notificationPreferenceTopicID, test.store.notificationPreferenceMuted)
			}
			if test.store.mutedTopics[test.topicID] != test.wantStoredValue {
				t.Fatalf("stored muted state = %#v, want %t", test.store.mutedTopics, test.wantStoredValue)
			}
		})
	}
}

func TestConversationNotificationPreferenceRequiresMuted(t *testing.T) {
	store := &conversationTestStore{}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodPut, "/api/conversations/notification-preferences", strings.NewReader(`{"topic_id":"p2p_7_8"}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleNotificationPreference(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestConversationsDeduplicateOwnedAgentThatIsAlreadyFriend(t *testing.T) {
	store := &conversationTestStore{
		friends: []*types.User{
			{ID: 42, Username: "dev-agent", DisplayName: "Dev Agent", AccountType: types.AccountBot},
		},
		ownerBots: []map[string]interface{}{
			{
				"id":           int64(42),
				"username":     "dev-agent",
				"display_name": "Dev Agent",
			},
		},
	}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/conversations", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleList(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Conversations []*types.ConversationSummary `json:"conversations"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Conversations) != 1 {
		t.Fatalf("conversation count=%d, want 1: %+v", len(body.Conversations), body.Conversations)
	}
	if !body.Conversations[0].IsBot {
		t.Fatalf("friend bot conversation should be marked is_bot: %+v", body.Conversations[0])
	}
}

func TestConversationsMarkGroupsContainingBots(t *testing.T) {
	store := &conversationTestStore{
		groups: []*types.Group{
			{
				ID:        9,
				Name:      "Bot Room",
				OwnerID:   7,
				HasBot:    true,
				CreatedAt: time.Date(2026, 6, 4, 8, 0, 0, 0, time.UTC),
			},
		},
	}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/conversations", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleList(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Conversations []*types.ConversationSummary `json:"conversations"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Conversations) != 1 {
		t.Fatalf("conversation count=%d, want 1: %+v", len(body.Conversations), body.Conversations)
	}
	got := body.Conversations[0]
	if got.ID != "grp_9" || !got.IsGroup || got.GroupID != 9 {
		t.Fatalf("unexpected group conversation: %+v", got)
	}
	if !got.HasBot {
		t.Fatalf("bot group conversation should be marked has_bot: %+v", got)
	}
}

func TestAccountTaskCounts(t *testing.T) {
	past := time.Now().Add(-time.Minute)
	db := &conversationTestStore{
		friends:   []*types.User{{ID: 11}, {ID: 12, AccountType: types.AccountBot}},
		ownerBots: []map[string]interface{}{{"id": int64(12)}, {"id": int64(13)}},
		groups:    []*types.Group{{ID: 1}, {ID: 2}, {ID: 3}, {ID: 4}, {ID: 5}, {ID: 6}},
		taskStatuses: map[string]*types.ConversationTaskStatus{
			"p2p_7_11": {State: "completed"}, // ordinary friend
			"p2p_7_12": {State: "running", Summary: "private"},
			"p2p_7_13": {State: "completed"},
			"grp_1":    {State: "completed"},
			"grp_2":    {State: "running"},
			"grp_3":    {State: "waiting"},
			"grp_4":    {State: "failed"},
			"grp_5":    {State: "running", ExpiresAt: &past},
			"grp_6":    {State: "cancelled"},
			"grp_99":   {State: "running"}, // not a member
		},
	}
	request := func(handler *ConversationHandler, uid int64, method, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/conversations/task-counts?uid=99", strings.NewReader(body))
		rec := httptest.NewRecorder()
		handler.HandleTaskCounts(rec, req.WithContext(context.WithValue(req.Context(), uidKey, uid)))
		return rec
	}
	h := NewConversationHandler(db, nil)
	rec := request(h, 7, http.MethodPost, `{"excluded":["grp_2","grp_99"]}`)
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"completed":2,"running":1,"uid":7}` ||
		rec.Header().Get("Cache-Control") != "no-store" || db.requestedIDs != nil {
		t.Fatalf("expected only scoped totals without loading messages, got %d %s", rec.Code, rec.Body)
	}
	for _, tc := range []struct {
		uid          int64
		method, body string
		code         int
	}{
		{0, http.MethodPost, "{}", http.StatusUnauthorized},
		{7, http.MethodPost, `{"uid":99}`, http.StatusBadRequest},
		{7, http.MethodGet, "", http.StatusMethodNotAllowed},
	} {
		if rec := request(h, tc.uid, tc.method, tc.body); rec.Code != tc.code {
			t.Errorf("expected %d, got %d", tc.code, rec.Code)
		}
	}
	if rec := request(NewConversationHandler(failingTaskCountStore{db}, nil), 7, http.MethodPost, "{}"); rec.Code != http.StatusServiceUnavailable {
		t.Fatal("failed reads must not appear as zero tasks")
	}
}

type failingTaskCountStore struct{ *conversationTestStore }

func (failingTaskCountStore) GetConversationTaskStatuses([]string) (map[string]*types.ConversationTaskStatus, error) {
	return nil, errors.New("offline")
}

func TestConversationsIncludeTaskStatus(t *testing.T) {
	updatedAt := time.Date(2026, 7, 8, 10, 30, 0, 0, time.UTC)
	store := &conversationTestStore{
		groups: []*types.Group{
			{
				ID:        9,
				Name:      "Task Room",
				OwnerID:   7,
				HasBot:    true,
				CreatedAt: time.Date(2026, 7, 8, 9, 0, 0, 0, time.UTC),
			},
		},
		taskStatuses: map[string]*types.ConversationTaskStatus{
			"grp_9": {
				TopicID:   "grp_9",
				RunID:     "run-1",
				State:     "running",
				Summary:   "正在执行：npm test",
				SourceUID: 42,
				UpdatedAt: updatedAt,
			},
		},
	}
	handler := NewConversationHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/conversations", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleList(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Conversations []*types.ConversationSummary `json:"conversations"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Conversations) != 1 {
		t.Fatalf("conversation count=%d, want 1: %+v", len(body.Conversations), body.Conversations)
	}
	status := body.Conversations[0].TaskStatus
	if status == nil {
		t.Fatalf("missing task status: %+v", body.Conversations[0])
	}
	if status.State != "running" || status.Summary != "正在执行：npm test" || status.RunID != "run-1" {
		t.Fatalf("unexpected task status: %+v", status)
	}
}
