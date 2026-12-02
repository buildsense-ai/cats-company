package server

import (
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestTaskControlDispatchAndReceipts(t *testing.T) {
	const topic = "grp_80"
	db := &groupStreamCancelStore{
		members:    []*types.GroupMember{{UserID: 7}, {UserID: 8}, {UserID: 42, IsBot: true}},
		taskStatus: &types.ConversationTaskStatus{TopicID: topic, SourceUID: 42, RunID: "run-a", State: "running"},
	}
	hub := NewHub(db, nil)
	connect := func(uid int64, account types.AccountType) *Client {
		client := &Client{uid: uid, accountType: account, send: make(chan []byte, 8)}
		hub.addClient(client)
		return client
	}
	requester := connect(7, types.AccountHuman)
	otherTab := connect(7, types.AccountHuman)
	otherMember := connect(8, types.AccountHuman)
	bot := connect(42, types.AccountBot)
	hub.groupTurns.begin(80, 42, 7, 1)
	hub.groupTurns.observeTaskStatus(80, 42, "run-a", "running")
	send := func(client *Client, metadata map[string]interface{}) {
		hub.handleStreamPub(client, &MsgClientPub{
			ID: "pub", Topic: topic, Type: "stream_delta", Metadata: metadata,
		}, topic)
	}
	assertCode := func(client *Client, code int) {
		t.Helper()
		var message ServerMessage
		decodeQueuedServerMessage(t, client.send, &message)
		if message.Ctrl == nil || message.Ctrl.Code != code {
			t.Fatalf("expected ctrl code %d, got %#v", code, message.Ctrl)
		}
		if code == 202 && message.Ctrl.Params.(map[string]interface{})["task_control"] != taskControlCapability {
			t.Fatalf("missing protocol marker in dispatch acknowledgement: %#v", message.Ctrl)
		}
	}
	assertNoDelivery := func(client *Client) {
		t.Helper()
		select {
		case <-client.send:
			t.Fatal("unexpected delivery")
		default:
		}
	}
	command := map[string]interface{}{
		"control": "followup_task", "run_id": "run-a", "stream_id": "request-1",
		"target_bot_uid": int64(42), "followup_text": "additional constraint", "requester_uid": int64(8),
	}
	send(otherMember, command)
	assertCode(otherMember, 403)
	send(requester, command)
	assertCode(requester, 501)
	assertNoDelivery(bot)

	bot.setRuntimeCapabilities([]string{taskControlCapability})
	db.taskStatus.State = "completed"
	send(requester, command)
	assertCode(requester, 409)
	db.taskStatus.State = "running"
	past := time.Now().Add(-time.Second)
	db.taskStatus.ExpiresAt = &past
	send(requester, command)
	assertCode(requester, 409)
	db.taskStatus.ExpiresAt = nil
	assertNoDelivery(bot)

	send(requester, command)
	assertCode(requester, 202)
	var delivery ServerMessage
	decodeQueuedServerMessage(t, bot.send, &delivery)
	if delivery.Data == nil || delivery.Data.From != "usr7" ||
		delivery.Data.Metadata["followup_text"] != "additional constraint" ||
		delivery.Data.Metadata["stream_event"] != "task_control" || delivery.Data.Metadata["requester_uid"] != nil {
		t.Fatalf("unexpected task control: %#v", delivery.Data)
	}
	assertNoDelivery(otherMember)

	otherBotConnection := connect(42, types.AccountBot)
	otherBotConnection.setRuntimeCapabilities([]string{taskControlCapability})
	result := map[string]interface{}{
		"control": "task_control_result", "run_id": "run-a", "stream_id": "request-1",
		"requester_uid": int64(8), "result": "accepted",
	}
	send(bot, result)
	assertCode(bot, 409)
	result["requester_uid"] = int64(7)
	send(otherBotConnection, result)
	assertCode(otherBotConnection, 403)
	assertNoDelivery(requester)

	for _, outcome := range []string{"accepted", "consumed"} {
		result["result"] = outcome
		send(bot, result)
		assertCode(bot, 200)
		var receipt ServerMessage
		decodeQueuedServerMessage(t, requester.send, &receipt)
		if receipt.Data == nil || receipt.Data.From != "usr42" || receipt.Data.Metadata["result"] != outcome ||
			receipt.Data.Metadata["stream_id"] != "request-1" || receipt.Data.Metadata["run_id"] != "run-a" {
			t.Fatalf("unexpected receipt: %#v", receipt.Data)
		}
		assertNoDelivery(otherTab)
		assertNoDelivery(otherMember)
	}
	send(bot, result)
	assertCode(bot, 409)
	assertNoDelivery(requester)

	otherBotConnection.setRuntimeCapabilities(nil)
	for len(bot.send) < cap(bot.send) {
		bot.send <- []byte("queued")
	}
	command["stream_id"] = "request-2"
	send(requester, command)
	assertCode(requester, 503)
	if _, ok := hub.taskControlRequests.Load(taskControlRequestKey{topic, "run-a", "request-2", 7}); ok {
		t.Fatal("failed dispatch left a pending request")
	}
}

type directTaskControlStore struct {
	groupStreamCancelStore
}

func (s *directTaskControlStore) GetBotOwner(int64) (int64, error)      { return 7, nil }
func (s *directTaskControlStore) AreFriends(int64, int64) (bool, error) { return false, nil }

func TestTaskControlDirectStop(t *testing.T) {
	const topic = "p2p_7_42"
	db := &directTaskControlStore{groupStreamCancelStore: groupStreamCancelStore{
		members:    []*types.GroupMember{{UserID: 42, IsBot: true}},
		taskStatus: &types.ConversationTaskStatus{TopicID: topic, SourceUID: 42, RunID: "run-a", State: "running"},
	}}
	hub := NewHub(db, nil)
	human := &Client{uid: 7, accountType: types.AccountHuman, send: make(chan []byte, 8)}
	bot := &Client{uid: 42, accountType: types.AccountBot, send: make(chan []byte, 8)}
	bot.setRuntimeCapabilities([]string{taskControlCapability})
	hub.addClient(human)
	hub.addClient(bot)
	publish := func(client *Client, metadata map[string]interface{}) int {
		t.Helper()
		hub.handleStreamPub(client, &MsgClientPub{
			ID: "pub", Topic: topic, Type: "stream_delta", Metadata: metadata,
		}, topic)
		var reply ServerMessage
		decodeQueuedServerMessage(t, client.send, &reply)
		return reply.Ctrl.Code
	}
	command := map[string]interface{}{
		"control": "stop_task", "run_id": "run-a", "stream_id": "stop-a", "target_bot_uid": int64(99),
	}
	if code := publish(human, command); code != 403 {
		t.Fatalf("wrong peer status = %d", code)
	}
	command["target_bot_uid"] = int64(42)
	command["run_id"] = "older-run"
	if code := publish(human, command); code != 409 {
		t.Fatalf("old run status = %d", code)
	}
	command["run_id"] = "run-a"
	if code := publish(human, command); code != 202 {
		t.Fatalf("dispatch status = %d", code)
	}
	var incoming ServerMessage
	decodeQueuedServerMessage(t, bot.send, &incoming)
	if incoming.Data == nil || incoming.Data.SeqID != 0 || incoming.Data.From != "usr7" ||
		incoming.Data.Type != "stream_delta" || incoming.Data.Metadata["run_id"] != "run-a" ||
		incoming.Data.Metadata["control"] != "stop_task" {
		t.Fatalf("unexpected stop command: %#v", incoming.Data)
	}
	result := map[string]interface{}{
		"control": "task_control_result", "run_id": "run-a", "stream_id": "stop-a",
		"requester_uid": int64(7), "result": "accepted",
	}
	if code := publish(bot, result); code != 200 {
		t.Fatalf("receipt status = %d", code)
	}
	var receipt ServerMessage
	decodeQueuedServerMessage(t, human.send, &receipt)
	if receipt.Data == nil || receipt.Data.From != "usr42" || receipt.Data.Metadata["result"] != "accepted" || receipt.TaskStatus != nil {
		t.Fatalf("unexpected stop receipt: %#v", receipt)
	}
}

func TestTaskControlLegacyStop(t *testing.T) {
	for _, tc := range []struct {
		name, topic string
		requester   int64
		legacy      int
		modern      int
		runID       string
		wantCode    int
		wantType    string
	}{
		{"direct", "p2p_7_42", 7, 1, 0, "run-a", 202, "stream_cancel"},
		{"group", "grp_80", 7, 1, 0, "run-a", 202, "stream_cancel"},
		{"other group member", "grp_80", 8, 1, 0, "run-a", 403, ""},
		{"switched direct run", "p2p_7_42", 7, 1, 0, "run-b", 409, ""},
		{"switched group run", "grp_80", 7, 1, 0, "run-b", 409, ""},
		{"offline with device connection", "p2p_7_42", 7, 0, 0, "run-a", 503, ""},
		{"ambiguous legacy connections", "p2p_7_42", 7, 2, 0, "run-a", 503, ""},
		{"modern connection preferred", "p2p_7_42", 7, 1, 1, "run-a", 202, "stream_delta"},
		{"ambiguous modern connections", "p2p_7_42", 7, 1, 2, "run-a", 503, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := &directTaskControlStore{groupStreamCancelStore: groupStreamCancelStore{
				members:    []*types.GroupMember{{UserID: 7}, {UserID: 8}, {UserID: 42, IsBot: true}, {UserID: 43, IsBot: true}},
				taskStatus: &types.ConversationTaskStatus{TopicID: tc.topic, SourceUID: 42, RunID: tc.runID, State: "waiting"},
			}}
			hub := NewHub(db, nil)
			requester := &Client{uid: tc.requester, accountType: types.AccountHuman, send: make(chan []byte, 8)}
			otherBot := &Client{uid: 43, accountType: types.AccountBot, send: make(chan []byte, 8)}
			device := &Client{uid: 42, accountType: types.AccountBot, send: make(chan []byte, 8), deviceConnector: &DeviceConnectorClaims{}}
			for _, client := range []*Client{requester, otherBot, device} {
				hub.addClient(client)
			}
			var bots []*Client
			for i := 0; i < tc.legacy+tc.modern; i++ {
				bot := &Client{uid: 42, accountType: types.AccountBot, send: make(chan []byte, 8)}
				if i >= tc.legacy {
					bot.setRuntimeCapabilities([]string{taskControlCapability})
				}
				hub.addClient(bot)
				bots = append(bots, bot)
			}
			if isGroupTopic(tc.topic) {
				hub.groupTurns.begin(80, 42, 7, 1)
				hub.groupTurns.observeTaskStatus(80, 42, "run-a", "waiting")
			}
			hub.handleStreamPub(requester, &MsgClientPub{
				ID: "pub", Topic: tc.topic, Type: "stream_delta", Metadata: map[string]interface{}{
					"control": "stop_task", "target_bot_uid": int64(42), "run_id": "run-a", "stream_id": "stop-a",
				},
			}, tc.topic)
			var reply ServerMessage
			decodeQueuedServerMessage(t, requester.send, &reply)
			if reply.Ctrl == nil || reply.Ctrl.Code != tc.wantCode {
				t.Fatalf("expected status %d, got %#v", tc.wantCode, reply.Ctrl)
			}
			if tc.wantType != "" {
				params := reply.Ctrl.Params.(map[string]interface{})
				if params["task_control"] != taskControlCapability || params["stream_id"] != "stop-a" {
					t.Fatalf("unexpected dispatch acknowledgement: %#v", params)
				}
				target := bots[0]
				wantEvent, wantControl := "cancel", "interrupt"
				if tc.wantType == "stream_delta" {
					target = bots[tc.legacy]
					wantEvent, wantControl = "task_control", "stop_task"
					if params["stop_transport"] != nil {
						t.Fatalf("modern dispatch marked as legacy: %#v", params)
					}
				} else if params["stop_transport"] != "stream_cancel" {
					t.Fatalf("missing legacy transport: %#v", params)
				}
				var incoming ServerMessage
				decodeQueuedServerMessage(t, target.send, &incoming)
				data := incoming.Data
				if data == nil || data.Topic != tc.topic || data.From != "usr7" || data.Type != tc.wantType ||
					data.SeqID != 0 || data.Content != "" || data.Metadata["run_id"] != "run-a" ||
					data.Metadata["stream_id"] != "stop-a" || data.Metadata["stream_event"] != wantEvent ||
					data.Metadata["control"] != wantControl || data.Metadata["target_bot_uid"] != float64(42) {
					t.Fatalf("unexpected stop delivery: %#v", data)
				}
			}
			for _, client := range append(bots, otherBot, device, requester) {
				select {
				case <-client.send:
					t.Fatalf("unexpected extra delivery to uid=%d", client.uid)
				default:
				}
			}
			if tc.wantType == "stream_cancel" {
				if _, ok := hub.taskControlRequests.Load(taskControlRequestKey{tc.topic, "run-a", "stop-a", 7}); ok {
					t.Fatal("legacy dispatch left a pending receipt")
				}
				if db.taskStatus.State != "waiting" || (isGroupTopic(tc.topic) && !hub.groupTurns.initiatedRunBy(80, 42, 7, "run-a")) {
					t.Fatal("legacy dispatch prematurely ended the task")
				}
			}
		})
	}
}
