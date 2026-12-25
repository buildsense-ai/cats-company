package mysql

import (
	"database/sql"
	"errors"

	"github.com/openchat/openchat/server/store/types"
)

func (a *Adapter) GetGroupAgentTurn(groupID, botUID int64) (*types.GroupAgentTurn, error) {
	var turn types.GroupAgentTurn
	err := a.db.QueryRow(`
		SELECT group_id, bot_uid, initiator_uid, request_seq_id, run_id, updated_at
		FROM group_agent_turns WHERE group_id = ? AND bot_uid = ?`,
		groupID, botUID,
	).Scan(&turn.GroupID, &turn.BotUID, &turn.InitiatorUID, &turn.RequestSeqID, &turn.RunID, &turn.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &turn, nil
}

func (a *Adapter) ListGroupAgentTurns(groupID int64) ([]*types.GroupAgentTurn, error) {
	rows, err := a.db.Query(`
		SELECT group_id, bot_uid, initiator_uid, request_seq_id, run_id, updated_at
		FROM group_agent_turns WHERE group_id = ? ORDER BY bot_uid`,
		groupID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var turns []*types.GroupAgentTurn
	for rows.Next() {
		var turn types.GroupAgentTurn
		if err := rows.Scan(&turn.GroupID, &turn.BotUID, &turn.InitiatorUID, &turn.RequestSeqID, &turn.RunID, &turn.UpdatedAt); err != nil {
			return nil, err
		}
		turns = append(turns, &turn)
	}
	return turns, rows.Err()
}

func (a *Adapter) UpsertGroupAgentTurn(turn *types.GroupAgentTurn) error {
	if turn == nil {
		return errors.New("group agent turn is required")
	}
	_, err := a.db.Exec(`
		INSERT INTO group_agent_turns (group_id, bot_uid, initiator_uid, request_seq_id, run_id, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON DUPLICATE KEY UPDATE
			initiator_uid = VALUES(initiator_uid),
			request_seq_id = VALUES(request_seq_id),
			run_id = VALUES(run_id),
			updated_at = VALUES(updated_at)`,
		turn.GroupID, turn.BotUID, turn.InitiatorUID, turn.RequestSeqID, turn.RunID, turn.UpdatedAt,
	)
	return err
}

func (a *Adapter) DeleteGroupAgentTurn(groupID, botUID int64) error {
	_, err := a.db.Exec(`DELETE FROM group_agent_turns WHERE group_id = ? AND bot_uid = ?`, groupID, botUID)
	return err
}
