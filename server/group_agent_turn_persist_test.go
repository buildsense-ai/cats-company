package server

import (
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type memoryGroupAgentTurnStore struct {
	mu      sync.Mutex
	records map[[2]int64]*types.GroupAgentTurn
}

func newMemoryGroupAgentTurnStore() *memoryGroupAgentTurnStore {
	return &memoryGroupAgentTurnStore{records: make(map[[2]int64]*types.GroupAgentTurn)}
}

func (s *memoryGroupAgentTurnStore) GetGroupAgentTurn(groupID, botUID int64) (*types.GroupAgentTurn, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record := s.records[[2]int64{groupID, botUID}]
	if record == nil {
		return nil, nil
	}
	copy := *record
	return &copy, nil
}

func (s *memoryGroupAgentTurnStore) ListGroupAgentTurns(groupID int64) ([]*types.GroupAgentTurn, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var turns []*types.GroupAgentTurn
	for key, record := range s.records {
		if key[0] != groupID || record == nil {
			continue
		}
		copy := *record
		turns = append(turns, &copy)
	}
	return turns, nil
}

func (s *memoryGroupAgentTurnStore) UpsertGroupAgentTurn(turn *types.GroupAgentTurn) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	copy := *turn
	s.records[[2]int64{turn.GroupID, turn.BotUID}] = &copy
	return nil
}

func (s *memoryGroupAgentTurnStore) DeleteGroupAgentTurn(groupID, botUID int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.records, [2]int64{groupID, botUID})
	return nil
}

func TestGroupAgentTurnSurvivesRestartAndClearsOnTerminal(t *testing.T) {
	persistence := newMemoryGroupAgentTurnStore()
	first := newGroupAgentTurnTracker(defaultGroupAgentTurnTTL)
	first.store = persistence
	if !first.begin(80, 42, 7, 101) {
		t.Fatal("expected the first routed request to reserve the turn")
	}
	first.observeTaskStatus(80, 42, "run-a", "running")

	// Simulate a process restart: the in-memory tracker is empty, but the
	// initiator reservation and bound run are still durable.
	second := newGroupAgentTurnTracker(defaultGroupAgentTurnTTL)
	second.store = persistence
	if !slices.Contains(second.activeBots(80), int64(42)) {
		t.Fatal("activeBots lost the persisted turn after restart")
	}
	if !second.initiatedRunBy(80, 42, 7, "run-a") {
		t.Fatal("initiator lost access to the active run after restart")
	}
	if second.initiatedRunBy(80, 42, 8, "run-a") {
		t.Fatal("another group member must not gain control of the persisted run")
	}
	if second.begin(80, 42, 8, 102) {
		t.Fatal("a new routed request must not replace the persisted active initiator")
	}

	// A terminal event for the same run must clear both memory and storage.
	third := newGroupAgentTurnTracker(defaultGroupAgentTurnTTL)
	third.store = persistence
	third.observeTaskStatus(80, 42, "run-a", "completed")
	fourth := newGroupAgentTurnTracker(defaultGroupAgentTurnTTL)
	fourth.store = persistence
	if fourth.initiatedRunBy(80, 42, 7, "run-a") {
		t.Fatal("terminal task status left a persisted initiator behind")
	}
}

func TestGroupAgentTurnPersistenceRejectsExpiredRecord(t *testing.T) {
	persistence := newMemoryGroupAgentTurnStore()
	_ = persistence.UpsertGroupAgentTurn(&types.GroupAgentTurn{
		GroupID: 80, BotUID: 42, InitiatorUID: 7, RequestSeqID: 101,
		RunID: "run-old", UpdatedAt: time.Now().Add(-2 * defaultGroupAgentTurnTTL),
	})
	tracker := newGroupAgentTurnTracker(defaultGroupAgentTurnTTL)
	tracker.store = persistence
	if tracker.initiatedRunBy(80, 42, 7, "run-old") {
		t.Fatal("expired persisted turn must not authorize task control")
	}
	if len(tracker.activeBots(80)) != 0 {
		t.Fatal("expired persisted turn must not keep the bot busy")
	}
}
