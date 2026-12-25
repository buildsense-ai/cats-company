package store

import "github.com/openchat/openchat/server/store/types"

// GroupAgentTurnStore persists the active initiator reservation for a bot in a
// group. It is optional so focused stores and non-SQL adapters keep working.
type GroupAgentTurnStore interface {
	GetGroupAgentTurn(groupID, botUID int64) (*types.GroupAgentTurn, error)
	ListGroupAgentTurns(groupID int64) ([]*types.GroupAgentTurn, error)
	UpsertGroupAgentTurn(turn *types.GroupAgentTurn) error
	DeleteGroupAgentTurn(groupID, botUID int64) error
}
