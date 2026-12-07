package server

import (
	"encoding/json"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

type streamPerfTestStore struct {
	store.Store
	members             map[int64][]*types.GroupMember
	users               map[int64]*types.User
	isGroupMemberCalls  atomic.Int32
	isMemberMutedCalls  atomic.Int32
	getUsersByIDsCalls  atomic.Int32
	getUserCalls        atomic.Int32
}

func (s *streamPerfTestStore) IsChannelManagedGroup(int64) (bool, error) {
	return false, nil
}

func (s *streamPerfTestStore) IsGroupMember(groupID, userID int64) (bool, error) {
	s.isGroupMemberCalls.Add(1)
	for _, m := range s.members[groupID] {
		if m != nil && m.UserID == userID {
			return true, nil
		}
	}
	return false, nil
}

func (s *streamPerfTestStore) IsMemberMuted(int64, int64) (bool, error) {
	s.isMemberMutedCalls.Add(1)
	return false, nil
}

func (s *streamPerfTestStore) GetGroupMembers(groupID int64) ([]*types.GroupMember, error) {
	return s.members[groupID], nil
}

func (s *streamPerfTestStore) GetUsersByIDs(ids []int64) (map[int64]*types.User, error) {
	s.getUsersByIDsCalls.Add(1)
	out := make(map[int64]*types.User, len(ids))
	for _, id := range ids {
		if u, ok := s.users[id]; ok {
			out[id] = u
		}
	}
	return out, nil
}

func (s *streamPerfTestStore) GetUser(id int64) (*types.User, error) {
	s.getUserCalls.Add(1)
	if u, ok := s.users[id]; ok {
		return u, nil
	}
	return nil, nil
}

func (s *streamPerfTestStore) IsUserBot(id int64) (bool, error) {
	if u, ok := s.users[id]; ok {
		return u.AccountType == types.AccountBot, nil
	}
	return false, nil
}

func (s *streamPerfTestStore) GetBotOwner(int64) (int64, error) {
	return 0, nil
}

func TestClientStreamPubCacheConcurrentTopicsAndEviction(t *testing.T) {
	client := &Client{}
	base := time.Now()

	for i := 0; i < streamPubAuthCacheMaxEntries+8; i++ {
		topic := fmt.Sprintf("grp_%d", i+1)
		streamID := fmt.Sprintf("s-%d", i+1)
		client.setStreamPubCache(topic, streamID, clientStreamPubCacheEntry{
			expiresAt: base.Add(time.Duration(i+1) * time.Second),
		}, base)
	}

	if got := len(client.streamPubCache); got > streamPubAuthCacheMaxEntries {
		t.Fatalf("cache exceeded max entries: got %d, want <= %d", got, streamPubAuthCacheMaxEntries)
	}

	latestTopic := fmt.Sprintf("grp_%d", streamPubAuthCacheMaxEntries+8)
	latestStream := fmt.Sprintf("s-%d", streamPubAuthCacheMaxEntries+8)
	if _, hit := client.getStreamPubCache(latestTopic, latestStream, base); !hit {
		t.Fatalf("expected latest stream %s/%s to hit cache", latestTopic, latestStream)
	}

	client.deleteStreamPubCache(latestTopic, latestStream)
	if _, hit := client.getStreamPubCache(latestTopic, latestStream, base); hit {
		t.Fatalf("expected deleted stream %s/%s to miss cache", latestTopic, latestStream)
	}
}

func TestHandleStreamPubCachesMultipleConcurrentConversations(t *testing.T) {
	db := &streamPerfTestStore{
		members: map[int64][]*types.GroupMember{
			10: {
				{GroupID: 10, UserID: 1, Username: "bot1", IsBot: true},
				{GroupID: 10, UserID: 2, Username: "alice", IsBot: false},
			},
			20: {
				{GroupID: 20, UserID: 1, Username: "bot1", IsBot: true},
				{GroupID: 20, UserID: 3, Username: "bob", IsBot: false},
			},
		},
		users: map[int64]*types.User{
			1: {ID: 1, Username: "bot1", AccountType: types.AccountBot},
			2: {ID: 2, Username: "alice", AccountType: types.AccountHuman},
			3: {ID: 3, Username: "bob", AccountType: types.AccountHuman},
		},
	}

	hub := NewHub(db, nil)
	botClient := &Client{hub: hub, uid: 1, accountType: types.AccountBot, send: make(chan []byte, 32)}
	aliceClient := &Client{hub: hub, uid: 2, accountType: types.AccountHuman, send: make(chan []byte, 32)}
	bobClient := &Client{hub: hub, uid: 3, accountType: types.AccountHuman, send: make(chan []byte, 32)}
	hub.clients[1] = map[*Client]struct{}{botClient: {}}
	hub.clients[2] = map[*Client]struct{}{aliceClient: {}}
	hub.clients[3] = map[*Client]struct{}{bobClient: {}}

	// Interleave 3 deltas on grp_10 and 3 deltas on grp_20 over the same bot connection.
	for i := 0; i < 3; i++ {
		hub.handleStreamPub(botClient, &MsgClientPub{
			ID:       fmt.Sprintf("a-%d", i),
			Topic:    "grp_10",
			Type:     "stream_delta",
			Content:  json.RawMessage(`"hello"`),
			Metadata: map[string]interface{}{"stream_id": "stream-10"},
		}, "grp_10")
		hub.handleStreamPub(botClient, &MsgClientPub{
			ID:       fmt.Sprintf("b-%d", i),
			Topic:    "grp_20",
			Type:     "stream_delta",
			Content:  json.RawMessage(`"world"`),
			Metadata: map[string]interface{}{"stream_id": "stream-20"},
		}, "grp_20")
	}

	if got := db.isGroupMemberCalls.Load(); got != 2 {
		t.Fatalf("expected 2 IsGroupMember calls (1 per conversation), got %d", got)
	}
	if got := db.isMemberMutedCalls.Load(); got != 2 {
		t.Fatalf("expected 2 IsMemberMuted calls (1 per conversation), got %d", got)
	}
	if got := len(aliceClient.send); got != 3 {
		t.Fatalf("expected 3 streamed deltas delivered to alice, got %d", got)
	}
	if got := len(bobClient.send); got != 3 {
		t.Fatalf("expected 3 streamed deltas delivered to bob, got %d", got)
	}
}

func TestBroadcastToGroupWithMentionsPreservesServiceAccountType(t *testing.T) {
	db := &streamPerfTestStore{
		members: map[int64][]*types.GroupMember{
			42: {
				{GroupID: 42, UserID: 100, Username: "svc_notifier", DisplayName: "Notifier", IsBot: false},
				{GroupID: 42, UserID: 200, Username: "helper_bot", DisplayName: "Helper", IsBot: true},
			},
		},
		users: map[int64]*types.User{
			100: {ID: 100, Username: "svc_notifier", DisplayName: "Notifier", AccountType: types.AccountService},
			200: {ID: 200, Username: "helper_bot", DisplayName: "Helper", AccountType: types.AccountBot},
		},
	}

	hub := NewHub(db, nil)
	botClient := &Client{hub: hub, uid: 200, accountType: types.AccountBot, send: make(chan []byte, 4)}
	hub.clients[200] = map[*Client]struct{}{botClient: {}}

	msg := &ServerMessage{
		Data: &MsgServerData{
			Topic:   "grp_42",
			From:    formatUID(100),
			SeqID:   7,
			Content: "deploy finished",
			Type:    "text",
			MsgType: "text",
		},
	}

	hub.broadcastToGroupWithMentions(42, msg, 100, nil, 100, false)

	select {
	case raw := <-botClient.send:
		var delivered ServerMessage
		if err := json.Unmarshal(raw, &delivered); err != nil {
			t.Fatalf("unmarshal delivered message: %v", err)
		}
		if delivered.Data == nil || delivered.Data.Metadata == nil {
			t.Fatalf("expected delivered data metadata, got %+v", delivered.Data)
		}
		catsco, _ := delivered.Data.Metadata["catsco_identity"].(map[string]interface{})
		actor, _ := catsco["actor"].(map[string]interface{})
		if got, _ := actor["account_type"].(string); got != string(types.AccountService) {
			t.Fatalf("expected actor account_type=%q, got %q (metadata=%+v)", types.AccountService, got, delivered.Data.Metadata)
		}
	default:
		t.Fatal("expected bot recipient to receive group broadcast")
	}

	if got := db.getUsersByIDsCalls.Load(); got != 1 {
		t.Fatalf("expected 1 batch GetUsersByIDs call, got %d", got)
	}
}
