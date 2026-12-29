package postgres

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func (a *Adapter) GetConversationModelBinding(botUID int64, topicID string) (*types.ConversationModelBinding, error) {
	var raw []byte
	err := a.db.QueryRow(
		`SELECT conversation_models -> $2::text FROM bot_config WHERE user_id = $1`,
		botUID, topicID,
	).Scan(&raw)
	if err == sql.ErrNoRows || len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get conversation model binding: %w", err)
	}
	var binding types.ConversationModelBinding
	if err := json.Unmarshal(raw, &binding); err != nil {
		return nil, fmt.Errorf("decode conversation model binding: %w", err)
	}
	if binding.Kind == "" {
		binding.Kind = "catalog"
	}
	if binding.ModelID == "" {
		return nil, nil
	}
	return &binding, nil
}

func (a *Adapter) SaveConversationModelBinding(
	botUID int64,
	topicID, kind, modelID, reasoningEffort string,
	updatedBy int64,
) (*types.ConversationModelBinding, error) {
	tx, err := a.db.Begin()
	if err != nil {
		return nil, fmt.Errorf("begin conversation model update: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var existingRaw []byte
	err = tx.QueryRow(
		`SELECT conversation_models -> $2::text FROM bot_config WHERE user_id = $1 FOR UPDATE`,
		botUID, topicID,
	).Scan(&existingRaw)
	if err != nil && err != sql.ErrNoRows {
		return nil, fmt.Errorf("lock conversation model binding: %w", err)
	}
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("bot model config not found: %w", err)
	}
	var previous types.ConversationModelBinding
	if len(existingRaw) > 0 && string(existingRaw) != "null" {
		_ = json.Unmarshal(existingRaw, &previous)
		if previous.Revision < 1 {
			previous.Revision = 1
		}
	}
	now := time.Now().UTC().Format(time.RFC3339)
	binding := types.ConversationModelBinding{
		Kind:            kind,
		ModelID:         modelID,
		ReasoningEffort: reasoningEffort,
		Revision:        previous.Revision + 1,
		UpdatedBy:       updatedBy,
		UpdatedAt:       now,
	}
	encoded, err := json.Marshal(binding)
	if err != nil {
		return nil, fmt.Errorf("encode conversation model binding: %w", err)
	}
	if _, err := tx.Exec(
		`UPDATE bot_config
		 SET conversation_models = jsonb_set(COALESCE(conversation_models, '{}'::jsonb), ARRAY[$2::text], $3::jsonb, true)
		 WHERE user_id = $1`,
		botUID, topicID, string(encoded),
	); err != nil {
		return nil, fmt.Errorf("save conversation model binding: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit conversation model binding: %w", err)
	}
	return &binding, nil
}

func (a *Adapter) DeleteConversationModelBinding(botUID int64, topicID string) error {
	_, err := a.db.Exec(
		`UPDATE bot_config
		 SET conversation_models = COALESCE(conversation_models, '{}'::jsonb) - $2::text
		 WHERE user_id = $1`,
		botUID, topicID,
	)
	if err != nil {
		return fmt.Errorf("delete conversation model binding: %w", err)
	}
	return nil
}
