ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS conversation_models JSONB NOT NULL DEFAULT '{}'::jsonb;
