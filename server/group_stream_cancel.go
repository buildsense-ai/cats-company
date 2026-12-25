package server

import (
	"log"
	"strings"
	"sync"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const defaultGroupAgentTurnTTL = defaultActiveTaskStatusTTL + 30*time.Minute

type groupAgentTurn struct {
	initiatorUID int64
	requestSeqID int
	runID        string
	updatedAt    time.Time
}

type groupAgentTurnTracker struct {
	mu    sync.Mutex
	ttl   time.Duration
	turns map[int64]map[int64]groupAgentTurn
	store store.GroupAgentTurnStore
}

func newGroupAgentTurnTracker(ttl time.Duration) *groupAgentTurnTracker {
	if ttl <= 0 {
		ttl = defaultGroupAgentTurnTTL
	}
	return &groupAgentTurnTracker{
		ttl:   ttl,
		turns: make(map[int64]map[int64]groupAgentTurn),
	}
}

// begin reserves an agent's next active turn for the first routed request.
// Later messages cannot replace that initiator until an explicit lifecycle
// event clears the turn.
func (t *groupAgentTurnTracker) begin(groupID, botUID, initiatorUID int64, requestSeqID int) bool {
	if t == nil || groupID <= 0 || botUID <= 0 || initiatorUID <= 0 || requestSeqID <= 0 {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	t.pruneExpiredLocked(now)
	if t.turns[groupID] == nil {
		t.turns[groupID] = make(map[int64]groupAgentTurn)
	}
	if _, active := t.turns[groupID][botUID]; active {
		return false
	}
	if persisted, ok := t.loadPersistedLocked(groupID, botUID, now); ok {
		t.turns[groupID][botUID] = persisted
		return false
	}
	turn := groupAgentTurn{
		initiatorUID: initiatorUID,
		requestSeqID: requestSeqID,
		updatedAt:    now,
	}
	t.turns[groupID][botUID] = turn
	t.persistTurnLocked(groupID, botUID, turn)
	return true
}

func (t *groupAgentTurnTracker) initiatedBy(groupID, botUID, requesterUID int64) bool {
	return t.initiatedRunBy(groupID, botUID, requesterUID, "")
}

func (t *groupAgentTurnTracker) initiatedRunBy(groupID, botUID, requesterUID int64, runID string) bool {
	if t == nil || groupID <= 0 || botUID <= 0 || requesterUID <= 0 {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	groupTurns := t.turns[groupID]
	if turn, ok := groupTurns[botUID]; ok {
		if now.Sub(turn.updatedAt) > t.ttl {
			t.clearLocked(groupID, botUID)
		} else {
			return turn.initiatorUID == requesterUID && (runID == "" || turn.runID == runID)
		}
	}
	persisted, ok := t.loadPersistedLocked(groupID, botUID, now)
	if !ok {
		return false
	}
	if t.turns[groupID] == nil {
		t.turns[groupID] = make(map[int64]groupAgentTurn)
	}
	t.turns[groupID][botUID] = persisted
	return persisted.initiatorUID == requesterUID && (runID == "" || persisted.runID == runID)
}

// observeTaskStatus binds the reserved request to the agent's explicit run ID.
// Only a terminal event for that same run may release the turn.
func (t *groupAgentTurnTracker) observeTaskStatus(groupID, botUID int64, runID, state string) {
	if t == nil || groupID <= 0 || botUID <= 0 {
		return
	}
	runID = strings.TrimSpace(runID)
	state = normalizeTaskStatusState(state)
	if runID == "" || (state != "running" && state != "waiting" && !isTerminalTaskStatus(state)) {
		return
	}

	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	t.pruneExpiredLocked(now)
	groupTurns := t.turns[groupID]
	turn, ok := groupTurns[botUID]
	if !ok {
		persisted, found := t.loadPersistedLocked(groupID, botUID, now)
		if !found {
			return
		}
		if t.turns[groupID] == nil {
			t.turns[groupID] = make(map[int64]groupAgentTurn)
		}
		groupTurns = t.turns[groupID]
		turn = persisted
		groupTurns[botUID] = turn
	}

	if state == "running" || state == "waiting" {
		if turn.runID != "" && turn.runID != runID {
			return
		}
		turn.runID = runID
		turn.updatedAt = now
		groupTurns[botUID] = turn
		t.persistTurnLocked(groupID, botUID, turn)
		return
	}
	if turn.runID != runID {
		return
	}
	t.clearLocked(groupID, botUID)
	t.deletePersistedLocked(groupID, botUID)
}

func (t *groupAgentTurnTracker) pruneExpiredLocked(now time.Time) {
	for groupID, groupTurns := range t.turns {
		for botUID, turn := range groupTurns {
			if now.Sub(turn.updatedAt) > t.ttl {
				delete(groupTurns, botUID)
			}
		}
		if len(groupTurns) == 0 {
			delete(t.turns, groupID)
		}
	}
}

// activeBots lists the members currently holding a turn in this group. The
// tracker already knows them — it reserves a turn on activation and clears it
// on stream cancel or a terminal task status — so this exposes that state to
// the activation path instead of making it re-derive "who is busy" from the
// transcript.
//
// Expired turns are pruned first, so a bot that vanished without a terminal
// event stops counting as busy after the TTL instead of being excluded
// forever.
func (t *groupAgentTurnTracker) activeBots(groupID int64) []int64 {
	if t == nil || groupID <= 0 {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	t.pruneExpiredLocked(now)
	bots := make(map[int64]struct{})
	for botUID := range t.turns[groupID] {
		bots[botUID] = struct{}{}
	}
	if t.store != nil {
		records, err := t.store.ListGroupAgentTurns(groupID)
		if err != nil {
			log.Printf("group agent turn store: list group=%d: %v", groupID, err)
		} else {
			for _, record := range records {
				if record == nil || record.BotUID <= 0 || record.InitiatorUID <= 0 {
					continue
				}
				if record.UpdatedAt.IsZero() || now.Sub(record.UpdatedAt) > t.ttl {
					t.deletePersistedLocked(groupID, record.BotUID)
					continue
				}
				bots[record.BotUID] = struct{}{}
				if t.turns[groupID] == nil {
					t.turns[groupID] = make(map[int64]groupAgentTurn)
				}
				if _, exists := t.turns[groupID][record.BotUID]; !exists {
					t.turns[groupID][record.BotUID] = groupAgentTurn{
						initiatorUID: record.InitiatorUID,
						requestSeqID: int(record.RequestSeqID),
						runID:        strings.TrimSpace(record.RunID),
						updatedAt:    record.UpdatedAt,
					}
				}
			}
		}
	}
	if len(bots) == 0 {
		return nil
	}
	uids := make([]int64, 0, len(bots))
	for botUID := range bots {
		uids = append(uids, botUID)
	}
	return uids
}

func (t *groupAgentTurnTracker) clear(groupID, botUID int64) {
	if t == nil || groupID <= 0 || botUID <= 0 {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.clearLocked(groupID, botUID)
	t.deletePersistedLocked(groupID, botUID)
}

func (t *groupAgentTurnTracker) clearLocked(groupID, botUID int64) {
	groupTurns := t.turns[groupID]
	delete(groupTurns, botUID)
	if len(groupTurns) == 0 {
		delete(t.turns, groupID)
	}
}

func (t *groupAgentTurnTracker) loadPersistedLocked(groupID, botUID int64, now time.Time) (groupAgentTurn, bool) {
	if t.store == nil {
		return groupAgentTurn{}, false
	}
	record, err := t.store.GetGroupAgentTurn(groupID, botUID)
	if err != nil {
		log.Printf("group agent turn store: get group=%d bot=%d: %v", groupID, botUID, err)
		return groupAgentTurn{}, false
	}
	if record == nil || record.InitiatorUID <= 0 {
		return groupAgentTurn{}, false
	}
	if record.UpdatedAt.IsZero() || now.Sub(record.UpdatedAt) > t.ttl {
		t.deletePersistedLocked(groupID, botUID)
		return groupAgentTurn{}, false
	}
	return groupAgentTurn{
		initiatorUID: record.InitiatorUID,
		requestSeqID: int(record.RequestSeqID),
		runID:        strings.TrimSpace(record.RunID),
		updatedAt:    record.UpdatedAt,
	}, true
}

func (t *groupAgentTurnTracker) persistTurnLocked(groupID, botUID int64, turn groupAgentTurn) {
	if t.store == nil {
		return
	}
	record := &types.GroupAgentTurn{
		GroupID:      groupID,
		BotUID:       botUID,
		InitiatorUID: turn.initiatorUID,
		RequestSeqID: int64(turn.requestSeqID),
		RunID:        turn.runID,
		UpdatedAt:    turn.updatedAt,
	}
	if err := t.store.UpsertGroupAgentTurn(record); err != nil {
		log.Printf("group agent turn store: upsert group=%d bot=%d: %v", groupID, botUID, err)
	}
}

func (t *groupAgentTurnTracker) deletePersistedLocked(groupID, botUID int64) {
	if t.store == nil {
		return
	}
	if err := t.store.DeleteGroupAgentTurn(groupID, botUID); err != nil {
		log.Printf("group agent turn store: delete group=%d bot=%d: %v", groupID, botUID, err)
	}
}

func isGroupAgentTurnRequest(msg *ServerMessage) bool {
	if msg == nil || msg.Data == nil || msg.Data.SeqID <= 0 {
		return false
	}
	msgType := strings.TrimSpace(firstNonEmpty(msg.Data.Type, msg.Data.MsgType))
	return msgType == "text" && strings.TrimSpace(normalizeContentText(msg.Data.Content)) != ""
}

func (h *Hub) observeGroupAgentTaskStatus(status *types.ConversationTaskStatus) {
	if h == nil || h.groupTurns == nil || status == nil || !isGroupTopic(status.TopicID) {
		return
	}
	groupID := extractGroupID(status.TopicID)
	if groupID <= 0 || status.SourceUID <= 0 {
		return
	}
	h.groupTurns.observeTaskStatus(groupID, status.SourceUID, status.RunID, status.State)
}

func (h *Hub) authorizeGroupStreamCancel(groupID, requesterUID int64, metadata map[string]interface{}) (int64, []*types.GroupMember, int, string) {
	if h == nil || h.db == nil || groupID <= 0 || requesterUID <= 0 {
		return 0, nil, 500, "cancel authorization unavailable"
	}
	members, err := h.db.GetGroupMembers(groupID)
	if err != nil {
		return 0, nil, 500, "group members unavailable"
	}

	targetBotUID := firstMetadataInt64(metadata, "target_bot_uid", "target_agent_uid")
	var (
		requesterIsMember bool
		requesterIsBot    bool
		targetIsBot       bool
		onlyBotUID        int64
		botCount          int
		memberCount       int
	)
	for _, member := range members {
		if member == nil {
			continue
		}
		memberCount++
		isBot := member.IsBot || h.isBotUser(member.UserID)
		if member.UserID == requesterUID {
			requesterIsMember = true
			requesterIsBot = isBot
		}
		if !isBot {
			continue
		}
		botCount++
		onlyBotUID = member.UserID
		if member.UserID == targetBotUID {
			targetIsBot = true
		}
	}
	if !requesterIsMember {
		return 0, nil, 403, "not a group member"
	}
	if targetBotUID == 0 && memberCount == 2 && botCount == 1 && !requesterIsBot {
		targetBotUID = onlyBotUID
		targetIsBot = true
	}
	if targetBotUID == 0 || !targetIsBot {
		return 0, nil, 403, "target agent required"
	}
	if memberCount == 2 && botCount == 1 && !requesterIsBot {
		return targetBotUID, members, 0, ""
	}
	if !h.groupTurns.initiatedRunBy(groupID, targetBotUID, requesterUID, firstMetadataString(metadata, "run_id")) {
		return 0, nil, 403, "only the current turn initiator can stop this agent"
	}
	return targetBotUID, members, 0, ""
}

func (h *Hub) fanoutGroupStreamCancel(
	requesterUID int64,
	topicID string,
	streamID string,
	targetBotUID int64,
	metadata map[string]interface{},
	members []*types.GroupMember,
) {
	if h == nil {
		return
	}
	streamMetadata := make(map[string]interface{}, len(metadata)+3)
	for key, value := range metadataWithoutXiaobaRuntime(metadataWithoutArtifactContext(metadata)) {
		streamMetadata[key] = value
	}
	streamMetadata["stream_id"] = streamID
	streamMetadata["stream_event"] = "cancel"
	streamMetadata["target_bot_uid"] = targetBotUID
	message := &ServerMessage{
		Data: &MsgServerData{
			Topic:    topicID,
			From:     formatUID(requesterUID),
			SeqID:    0,
			Content:  "",
			Type:     "stream_cancel",
			MsgType:  "text",
			Metadata: streamMetadata,
			Mode:     "stream",
			Role:     "assistant",
		},
	}
	for _, member := range members {
		if member == nil || member.UserID == requesterUID {
			continue
		}
		isBot := member.IsBot || h.isBotUser(member.UserID)
		if isBot && member.UserID != targetBotUID {
			continue
		}
		h.SendToUser(member.UserID, message)
	}
}
