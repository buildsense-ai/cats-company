DROP TABLE IF EXISTS beta_ops_rows;
DROP TABLE IF EXISTS beta_ops_snapshots;
DROP TABLE IF EXISTS beta_ops_activity;
DROP TABLE IF EXISTS beta_ops_events;
DROP TABLE IF EXISTS beta_ops_settings;
ALTER TABLE user_referral_codes DROP COLUMN IF EXISTS created_at;
