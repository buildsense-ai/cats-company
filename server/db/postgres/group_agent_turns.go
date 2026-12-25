package postgres

import (
	"database/sql"
	"errors"

	"github.com/openchat/openchat/server/store/types"
)

func (a *Adapter) GetGroupAgentTurn(groupID, botUID int64) (*types.GroupAgentTurn, error) {
	var turn types.GroupAgentTurn
	err := a.db.QueryRow(`
		SELECT group_id, bot_uid, initiator_uid, request_seq_id, run_id, updated_at
		FROM group_agent_turns WHERE group_id = $1 AND bot_uid = $2`,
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
		FROM group_agent_turns WHERE group_id = $1 ORDER BY bot_uid`,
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
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (group_id, bot_uid) DO UPDATE SET
			initiator_uid = EXCLUDED.initiator_uid,
			request_seq_id = EXCLUDED.request_seq_id,
			run_id = EXCLUDED.run_id,
			updated_at = EXCLUDED.updated_at`,
		turn.GroupID, turn.BotUID, turn.InitiatorUID, turn.RequestSeqID, turn.RunID, turn.UpdatedAt,
	)
	return err
}

func (a *Adapter) DeleteGroupAgentTurn(groupID, botUID int64) error {
	_, err := a.db.Exec(`DELETE FROM group_agent_turns WHERE group_id = $1 AND bot_uid = $2`, groupID, botUID)
	return err
}
