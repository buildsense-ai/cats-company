package server

import (
	"encoding/json"
	"log"
	"net/http"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const (
	taskControlCapability = "task-control.v1"
	maxTaskFollowupBytes  = 8192
	taskControlReceiptTTL = 6 * time.Minute
)

type taskControlRequestKey struct {
	topic, runID, requestID string
	requesterUID            int64
}

type taskControlRequest struct {
	requester, target *Client
	action            string
	dispatchedAt      time.Time
}

// Task controls are transient and use an empty stream delta so older servers
// cannot persist them as user messages. A dispatch ack only confirms enqueue.
func (h *Hub) handleTaskControl(client *Client, msg *MsgClientPub, topic, streamID, control string) {
	reply := func(code int, text string) {
		h.SendToClient(client, &ServerMessage{Ctrl: &MsgServerCtrl{
			ID: msg.ID, Topic: topic, Code: code, Text: text,
		}})
	}
	runID := firstMetadataString(msg.Metadata, "run_id")
	if runID == "" || len(runID) > 128 || len(streamID) > 128 {
		reply(http.StatusBadRequest, "invalid task control identifiers")
		return
	}
	isResult := control == "task_control_result"
	if isResult {
		if client.accountType != types.AccountBot || !client.hasRuntimeCapability(taskControlCapability) {
			reply(http.StatusForbidden, "task control receipt requires a compatible Agent")
			return
		}
	} else if client.accountType != types.AccountHuman {
		reply(http.StatusForbidden, "task control requires a human account")
		return
	}
	if code, text := h.validateMessagePublish(client.uid, client.accountType, topic, !isResult); code != 0 {
		reply(code, text)
		return
	}
	metadata := map[string]interface{}{"run_id": runID, "stream_id": streamID, "control": control, "stream_event": "task_control"}
	data := &ServerMessage{Data: &MsgServerData{
		Topic: topic, From: formatUID(client.uid), Content: "", Type: "stream_delta", MsgType: "text",
		Metadata: metadata, Mode: "stream",
	}}
	if isResult {
		requesterUID := firstMetadataInt64(msg.Metadata, "requester_uid")
		if requesterUID <= 0 || requesterUID == client.uid {
			reply(http.StatusBadRequest, "invalid task control requester")
			return
		}
		if code, text := h.validateTopicReadAccess(requesterUID, types.AccountHuman, topic); code != 0 {
			reply(code, text)
			return
		}
		result := firstMetadataString(msg.Metadata, "result")
		switch result {
		case "accepted", "consumed", "expired", "rejected":
		default:
			reply(http.StatusBadRequest, "invalid task control receipt")
			return
		}
		key := taskControlRequestKey{topic, runID, streamID, requesterUID}
		value, ok := h.taskControlRequests.Load(key)
		if !ok {
			reply(http.StatusConflict, "task control request is no longer pending")
			return
		}
		request := value.(*taskControlRequest)
		if request.target != client || (result == "consumed" && request.action != "followup_task") {
			reply(http.StatusForbidden, "task control receipt does not match dispatch")
			return
		}
		if (result != "accepted" || request.action == "stop_task") && !h.taskControlRequests.CompareAndDelete(key, request) {
			reply(http.StatusConflict, "task control request is no longer pending")
			return
		}
		metadata["result"] = result
		h.SendToClient(request.requester, data)
		log.Printf("task control receipt: run=%q request=%q action=%s result=%s elapsed_ms=%d", runID, streamID, request.action, result, time.Since(request.dispatchedAt).Milliseconds())
		reply(http.StatusOK, "ok")
		return
	}

	targetUID := firstMetadataInt64(msg.Metadata, "target_bot_uid")
	if targetUID <= 0 {
		reply(http.StatusBadRequest, "target agent required")
		return
	}
	if isGroupTopic(topic) {
		groupID := extractGroupID(topic)
		if _, _, code, text := h.authorizeGroupStreamCancel(groupID, client.uid, map[string]interface{}{
			"target_bot_uid": targetUID, "run_id": runID,
		}); code != 0 {
			reply(code, text)
			return
		}
	} else if targetUID != extractPeerUID(topic, client.uid) || !h.isBotUser(targetUID) {
		reply(http.StatusForbidden, "target is not the conversation Agent")
		return
	}
	metadata["target_bot_uid"] = targetUID
	if control == "followup_task" {
		text := firstMetadataString(msg.Metadata, "followup_text")
		if text == "" || len(text) > maxTaskFollowupBytes {
			reply(http.StatusBadRequest, "invalid task follow-up text")
			return
		}
		metadata["followup_text"] = text
	}

	statusStore, ok := h.db.(store.ConversationTaskStatusStore)
	if !ok {
		reply(http.StatusServiceUnavailable, "task status store unavailable")
		return
	}
	status, err := statusStore.GetConversationTaskStatusForSource(topic, targetUID)
	if err != nil {
		reply(http.StatusServiceUnavailable, "task status unavailable")
		return
	}
	if status == nil || status.RunID != runID || (status.State != "running" && status.State != "waiting") ||
		(status.ExpiresAt != nil && !status.ExpiresAt.After(time.Now())) {
		reply(http.StatusConflict, "task is no longer active")
		return
	}

	// Prefer a unique task-control connection. A legacy cancellation acts on
	// the whole session, so only send it to a single messaging connection.
	var target, legacyTarget *Client
	legacyCount := 0
	for _, peer := range h.getClients(targetUID) {
		if peer.deviceConnector != nil || peer.accountType != types.AccountBot {
			continue
		}
		if !peer.hasRuntimeCapability(taskControlCapability) {
			legacyTarget = peer
			legacyCount++
			continue
		}
		if target != nil {
			reply(http.StatusServiceUnavailable, "multiple Agent connections")
			return
		}
		target = peer
	}
	ackParams := map[string]interface{}{"stream_id": streamID, "task_control": taskControlCapability}
	if target == nil {
		switch {
		case legacyCount == 0:
			reply(http.StatusServiceUnavailable, "Agent messaging connection unavailable")
			return
		case control != "stop_task":
			reply(http.StatusNotImplemented, "Agent task control upgrade required")
			return
		case legacyCount != 1:
			reply(http.StatusServiceUnavailable, "multiple Agent connections")
			return
		}
		data.Data.Type = "stream_cancel"
		data.Data.Role = "assistant"
		metadata["stream_event"] = "cancel"
		metadata["control"] = "interrupt"
		packet, err := json.Marshal(data)
		if err != nil || !h.sendRawToClient(legacyTarget, packet) {
			reply(http.StatusServiceUnavailable, "task control could not be delivered")
			return
		}
		// Keep the group turn and task status intact until the Agent reports
		// its terminal state. The legacy Agent sends no task control receipt.
		ackParams["stop_transport"] = "stream_cancel"
		h.ackTaskControlDispatch(client, msg.ID, topic, ackParams)
		log.Printf("legacy stop dispatched: run=%q request=%q", runID, streamID)
		return
	}
	key := taskControlRequestKey{topic, runID, streamID, client.uid}
	request := &taskControlRequest{requester: client, target: target, action: control, dispatchedAt: time.Now()}
	if _, loaded := h.taskControlRequests.LoadOrStore(key, request); loaded {
		reply(http.StatusConflict, "task control request is already pending")
		return
	}
	packet, err := json.Marshal(data)
	if err != nil || !h.sendRawToClient(target, packet) {
		h.taskControlRequests.CompareAndDelete(key, request)
		reply(http.StatusServiceUnavailable, "task control could not be delivered")
		return
	}
	time.AfterFunc(taskControlReceiptTTL, func() { h.taskControlRequests.CompareAndDelete(key, request) })
	log.Printf("task control dispatched: run=%q request=%q action=%s", runID, streamID, control)
	h.ackTaskControlDispatch(client, msg.ID, topic, ackParams)
}

func (h *Hub) ackTaskControlDispatch(client *Client, id, topic string, params map[string]interface{}) {
	h.SendToClient(client, &ServerMessage{Ctrl: &MsgServerCtrl{
		ID: id, Topic: topic, Code: http.StatusAccepted, Text: "accepted", Params: params,
	}})
}
