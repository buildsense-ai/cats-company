package types

import "time"

// GroupAgentTurn records which human initiated the currently active task of a
// bot in a group. It is persisted so task control authorization survives
// process restarts and remains consistent across nodes.
type GroupAgentTurn struct {
	GroupID      int64     `json:"group_id"`
	BotUID       int64     `json:"bot_uid"`
	InitiatorUID int64     `json:"initiator_uid"`
	RequestSeqID int64     `json:"request_seq_id"`
	RunID        string    `json:"run_id"`
	UpdatedAt    time.Time `json:"updated_at"`
}
