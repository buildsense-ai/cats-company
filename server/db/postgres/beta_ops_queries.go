package postgres

// Marking the exact rows selected prevents a transaction that commits a lower
// identity value late from being skipped by an advancing cursor.
const applyBetaOpsEvents = `
WITH batch AS (
    SELECT id FROM beta_ops_events WHERE NOT applied ORDER BY id LIMIT $1
), applied AS (
    UPDATE beta_ops_events e SET applied = TRUE FROM batch WHERE e.id = batch.id
    RETURNING e.kind, e.uid, e.surface, e.occurred_at
)
INSERT INTO beta_ops_activity (day, uid, chats, clicks, active_clicks, apps_pv, skills_pv)
SELECT (occurred_at AT TIME ZONE 'Asia/Shanghai')::date, uid,
    count(*) FILTER (WHERE kind = 'chat'),
    count(*) FILTER (WHERE kind = 'click' AND surface IN ('apps', 'skills')),
    count(*) FILTER (WHERE kind = 'click'),
    count(*) FILTER (WHERE kind = 'view' AND surface = 'apps'),
    count(*) FILTER (WHERE kind = 'view' AND surface = 'skills')
FROM applied
WHERE kind IN ('chat', 'click') OR (kind = 'view' AND surface IN ('apps', 'skills'))
GROUP BY 1, 2
ON CONFLICT (day, uid) DO UPDATE SET
    chats = beta_ops_activity.chats + EXCLUDED.chats,
    clicks = beta_ops_activity.clicks + EXCLUDED.clicks,
    active_clicks = beta_ops_activity.active_clicks + EXCLUDED.active_clicks,
    apps_pv = beta_ops_activity.apps_pv + EXCLUDED.apps_pv,
    skills_pv = beta_ops_activity.skills_pv + EXCLUDED.skills_pv;
`

const upsertBetaOpsSnapshot = `
INSERT INTO beta_ops_snapshots (start_day, end_day, updated_at, coverage)
SELECT $1::text::date, $2::text::date, transaction_timestamp(), jsonb_build_object(
    'invites', CASE WHEN EXISTS (SELECT 1 FROM user_referral_codes WHERE created_at IS NULL) THEN 'partial' ELSE 'ready' END,
    'chat', event_log.activity_coverage,
    'pages', event_log.activity_coverage,
    'payments', 'ready',
    'artifacts', 'partial',
    'recovery', 'ready',
    'machine_cost', 'unavailable',
    'churn', 'unavailable'
)
FROM beta_ops_settings s
CROSS JOIN LATERAL (
    SELECT CASE WHEN s.installed_at > (($1::text::date - 6)::timestamp AT TIME ZONE 'Asia/Shanghai')
        OR EXISTS (SELECT 1 FROM beta_ops_events WHERE NOT applied)
        THEN 'partial' ELSE 'ready' END AS activity_coverage
) event_log
ON CONFLICT (start_day) DO UPDATE SET end_day = EXCLUDED.end_day,
    updated_at = EXCLUDED.updated_at, coverage = EXCLUDED.coverage;
`

// Attribution is the earliest native redemption across both channels. The
// per-code detail still reports every redemption that occurred in the window.
// The per-user and recovery totals share one calculation with different cutoffs.
const buildBetaOpsSnapshot = `
WITH params AS (
    SELECT start_day, end_day, start_day::timestamp AT TIME ZONE 'Asia/Shanghai' AS start_at,
           LEAST((end_day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai', transaction_timestamp()) AS as_of,
           (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date AS today
    FROM beta_ops_snapshots WHERE start_day = $1::text::date AND end_day = $2::text::date
), calendar AS (
    SELECT p.start_day + n AS day
    FROM params p CROSS JOIN LATERAL generate_series(0, LEAST(p.end_day, p.today) - p.start_day) n
), channels(channel) AS (VALUES ('admin'), ('referral')),
activity AS (
    SELECT a.* FROM params p JOIN beta_ops_activity a ON a.day BETWEEN p.start_day - 6 AND LEAST(p.end_day, p.today)
    JOIN users u ON u.id = a.uid AND u.account_type = 'human'
), admin_codes AS (
    SELECT c.code, lower(c.code) AS code_match, c.id AS native_id, c.created_at, c.created_by_uid AS issuer_uid,
        left(encode(sha256(convert_to(s.code_salt::text || ':admin:' || c.id::text, 'UTF8')), 'hex'), 32) AS code_id
    FROM commercial_invite_codes c CROSS JOIN beta_ops_settings s
), admin_code_lookup AS (
    SELECT DISTINCT ON (code_match) code_match, code_id, issuer_uid
    FROM admin_codes ORDER BY code_match, (code = upper(code)) DESC, native_id
), referral_codes AS (
    SELECT c.created_at, c.inviter_uid AS issuer_uid, c.invitee_uid, c.redeemed_at, c.trial_expires_at,
        left(encode(sha256(convert_to(s.code_salt::text || ':referral:' || c.inviter_uid::text || ':' || c.slot::text, 'UTF8')), 'hex'), 32) AS code_id
    FROM user_referral_codes c CROSS JOIN beta_ops_settings s
), codes AS (
    SELECT code_id, 'admin' AS channel, issuer_uid, created_at FROM admin_codes
    UNION ALL
    SELECT code_id, 'referral', issuer_uid, created_at FROM referral_codes
), redemptions AS MATERIALIZED (
    SELECT c.code_id, 'admin' AS channel, c.issuer_uid, e.uid, e.starts_at AS activated_at, e.expires_at AS trial_expires_at,
           e.id AS redemption_id
    FROM params p JOIN commercial_entitlements e ON e.source = 'invite' AND e.starts_at < p.as_of
    JOIN admin_code_lookup c ON c.code_match = lower(e.source_ref)
    WHERE e.source_ref <> ('user-referral:' || e.uid::text)
    UNION ALL
    SELECT c.code_id, 'referral', c.issuer_uid, c.invitee_uid, c.redeemed_at, c.trial_expires_at, NULL
    FROM params p JOIN referral_codes c ON c.redeemed_at < p.as_of AND c.invitee_uid IS NOT NULL
), window_redemptions AS (
    SELECT r.* FROM params p JOIN redemptions r ON r.activated_at >= p.start_at
), registered AS (
    SELECT u.id AS uid FROM params p JOIN users u ON u.created_at >= p.start_at AND u.created_at < p.as_of
    WHERE u.account_type = 'human'
), recovery AS (
    SELECT l.id, l.owner_uid AS uid, l.worker_uid, l.deleted_at AS recovered_at
    FROM params p JOIN cloud_worker_lifecycles l ON l.deleted_at >= p.start_at AND l.deleted_at < p.as_of
    WHERE l.state = 'deleted'
), cash_window AS (
    SELECT o.id, o.uid, o.plan_id, (o.paid_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
           o.amount_fen AS paid_fen, 0::bigint AS refund_fen
    FROM params p JOIN commercial_orders o ON o.paid_at >= p.start_at AND o.paid_at < p.as_of
    WHERE o.channel = 'alipay_page' AND o.currency = 'CNY' AND o.amount_fen > 0
      AND o.fulfilled_at IS NOT NULL AND o.status IN ('fulfilled', 'refunding', 'refunded')
    UNION ALL
    SELECT o.id, o.uid, o.plan_id, (o.refunded_at AT TIME ZONE 'Asia/Shanghai')::date,
           0::bigint, o.amount_fen
    FROM params p JOIN commercial_orders o ON o.refunded_at >= p.start_at AND o.refunded_at < p.as_of
    WHERE o.channel = 'alipay_page' AND o.currency = 'CNY' AND o.amount_fen > 0 AND o.status = 'refunded'
), report_user_ids AS (
    SELECT uid FROM registered
    UNION SELECT uid FROM window_redemptions
    UNION SELECT a.uid FROM params p JOIN activity a ON a.day >= p.start_day
    UNION SELECT uid FROM cash_window
    UNION SELECT uid FROM recovery
), attribution AS (
    SELECT DISTINCT ON (r.uid) r.* FROM redemptions r
    WHERE r.uid IN (SELECT uid FROM report_user_ids UNION SELECT uid FROM activity)
    ORDER BY r.uid, r.activated_at, r.channel, r.code_id, r.redemption_id
), report_users AS (
    SELECT u.id AS uid, u.created_at AS registered_at, a.channel, a.code_id, a.activated_at, a.trial_expires_at,
           first_chat.occurred_at AS first_chat_at
    FROM report_user_ids i JOIN users u ON u.id = i.uid AND u.account_type = 'human'
    CROSS JOIN params p
    LEFT JOIN attribution a ON a.uid = u.id
    LEFT JOIN LATERAL (
        SELECT e.occurred_at FROM beta_ops_events e
        WHERE e.uid = u.id AND e.kind = 'chat' AND e.applied AND e.occurred_at < p.as_of
        ORDER BY e.occurred_at LIMIT 1
    ) first_chat ON TRUE
), value_cutoffs AS (
    SELECT u.uid, p.as_of AS cutoff FROM report_users u CROSS JOIN params p
    UNION SELECT uid, recovered_at FROM recovery
), cash_users AS (
    SELECT DISTINCT uid FROM value_cutoffs UNION SELECT uid FROM cash_window WHERE paid_fen > 0
), qualifying_cash AS MATERIALIZED (
    SELECT o.id, o.uid, o.amount_fen, o.paid_at
    FROM cash_users u JOIN commercial_orders o ON o.uid = u.uid
    CROSS JOIN params p
    WHERE o.channel = 'alipay_page' AND o.currency = 'CNY' AND o.amount_fen > 0 AND o.paid_at < p.as_of
      AND o.fulfilled_at IS NOT NULL AND o.status IN ('fulfilled', 'refunding', 'refunded')
), first_paid AS (
    SELECT DISTINCT ON (uid) uid, id FROM qualifying_cash ORDER BY uid, paid_at, id
), user_value AS (
    SELECT v.uid, v.cutoff,
        COALESCE(cash.paid_fen, 0) AS paid_fen, cash.first_paid_at,
        COALESCE(invites.total, 0) AS invites,
        (SELECT count(*) FROM beta_ops_events e
         WHERE e.uid = v.uid AND e.kind = 'artifact_publish' AND e.applied AND e.occurred_at <= v.cutoff) AS artifacts
    FROM value_cutoffs v
    LEFT JOIN (
        SELECT v.uid, v.cutoff, sum(q.amount_fen) AS paid_fen, min(q.paid_at) AS first_paid_at
        FROM value_cutoffs v JOIN qualifying_cash q ON q.uid = v.uid AND q.paid_at <= v.cutoff
        GROUP BY v.uid, v.cutoff
    ) cash USING (uid, cutoff)
    LEFT JOIN (
        SELECT v.uid, v.cutoff, count(DISTINCT r.uid) AS total
        FROM value_cutoffs v JOIN redemptions r ON r.issuer_uid = v.uid AND r.activated_at <= v.cutoff
        GROUP BY v.uid, v.cutoff
    ) invites USING (uid, cutoff)
), attributed_activity AS (
    SELECT e.*, a.channel, a.code_id
    FROM activity e LEFT JOIN attribution a
      ON a.uid = e.uid AND a.activated_at < ((e.day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
), daily AS (
    SELECT e.day, CASE WHEN grouping(e.channel) = 1 THEN 'all' ELSE e.channel END AS channel,
           count(*) FILTER (WHERE chats > 0 OR active_clicks > 0) AS dau,
           sum(apps_pv) AS apps_pv, count(*) FILTER (WHERE apps_pv > 0) AS apps_uv,
           sum(skills_pv) AS skills_pv, count(*) FILTER (WHERE skills_pv > 0) AS skills_uv
    FROM attributed_activity e JOIN calendar cal ON cal.day = e.day
    GROUP BY GROUPING SETS ((e.day), (e.day, e.channel))
), code_daily AS (
    SELECT e.day, e.code_id, sum(chats) AS conversations, sum(clicks) AS clicks,
           count(*) FILTER (WHERE chats > 0 OR active_clicks > 0) AS dau
    FROM attributed_activity e JOIN calendar cal ON cal.day = e.day
    WHERE e.code_id IS NOT NULL AND (e.chats > 0 OR e.active_clicks > 0)
    GROUP BY e.day, e.code_id
), active_weekly_users AS (
    SELECT e.day + n AS day, e.uid,
           CASE WHEN grouping(e.channel) = 1 THEN 'all' ELSE e.channel END AS channel, e.code_id
    FROM attributed_activity e CROSS JOIN LATERAL generate_series(0, 6) n
    JOIN calendar cal ON cal.day = e.day + n
    WHERE e.chats > 0 OR e.active_clicks > 0
    GROUP BY GROUPING SETS ((e.day + n, e.uid), (e.day + n, e.uid, e.channel), (e.day + n, e.uid, e.channel, e.code_id))
    HAVING count(*) >= 3
), weekly AS (
    SELECT day, channel, count(*) AS wau FROM active_weekly_users
    WHERE channel IS NOT NULL AND code_id IS NULL GROUP BY day, channel
), code_weekly AS (
    SELECT day, code_id, count(*) AS wau FROM active_weekly_users WHERE code_id IS NOT NULL GROUP BY day, code_id
), cohort AS (
    SELECT u.channel,
        count(*) FILTER (WHERE u.registered_at >= p.start_at) AS registered,
        count(*) FILTER (WHERE u.activated_at >= p.start_at) AS activated,
        count(*) FILTER (WHERE u.registered_at >= p.start_at AND u.first_chat_at >= u.registered_at) AS effective,
        count(*) FILTER (WHERE v.first_paid_at >= GREATEST(p.start_at, u.activated_at)) AS first_paid
    FROM report_users u CROSS JOIN params p JOIN user_value v ON v.uid = u.uid AND v.cutoff = p.as_of
    WHERE u.activated_at >= p.start_at OR u.registered_at >= p.start_at
    GROUP BY u.channel
), daily_orders AS (
    SELECT w.day, w.plan_id, CASE WHEN grouping(w.plan_id) = 1 THEN 'day' ELSE 'plan' END AS kind,
           sum(w.paid_fen) AS paid_fen, sum(w.refund_fen) AS refund_fen,
           count(DISTINCT w.uid) FILTER (WHERE w.paid_fen > 0) AS payers,
           count(DISTINCT w.uid) FILTER (WHERE w.paid_fen > 0 AND w.id = fp.id) AS first_payers
    FROM cash_window w LEFT JOIN first_paid fp ON fp.uid = w.uid
    GROUP BY GROUPING SETS ((w.day), (w.day, w.plan_id))
), orders AS (
    SELECT cal.day, NULL::bigint AS plan_id, 'day' AS kind, paid_fen, refund_fen, payers, first_payers
    FROM calendar cal LEFT JOIN daily_orders d ON d.day = cal.day AND d.kind = 'day'
    UNION ALL
    SELECT day, plan_id, kind, paid_fen, refund_fen, payers, first_payers FROM daily_orders WHERE kind = 'plan'
), code_totals AS (
    SELECT code_id, count(*) AS redemptions FROM window_redemptions GROUP BY code_id
), code_in_window AS (
    SELECT c.code_id FROM codes c CROSS JOIN params p WHERE c.created_at >= p.start_at AND c.created_at < p.as_of
    UNION SELECT code_id FROM code_totals
    UNION SELECT code_id FROM code_daily
    UNION SELECT code_id FROM code_weekly
), rows(section, sort_key, filter_key, data) AS (
    SELECT 'overview', '0:' || c.channel, '', jsonb_build_object(
        'kind', 'channel', 'channel', c.channel, 'registered', COALESCE(s.registered, 0),
        'activated', COALESCE(s.activated, 0), 'effective', COALESCE(s.effective, 0), 'first_paid', COALESCE(s.first_paid, 0))
    FROM channels c LEFT JOIN cohort s USING (channel)
    UNION ALL
    SELECT 'overview', '1:' || to_char(cal.day, 'YYYY-MM-DD') || ':' || c.channel, '', jsonb_build_object(
        'kind', 'day', 'day', to_char(cal.day, 'YYYY-MM-DD'), 'channel', c.channel,
        'dau', COALESCE(d.dau, 0), 'wau', COALESCE(w.wau, 0), 'apps_pv', COALESCE(d.apps_pv, 0),
        'apps_uv', COALESCE(d.apps_uv, 0), 'skills_pv', COALESCE(d.skills_pv, 0), 'skills_uv', COALESCE(d.skills_uv, 0))
    FROM calendar cal CROSS JOIN (SELECT channel FROM channels UNION ALL SELECT 'all') c
    LEFT JOIN daily d ON d.day = cal.day AND d.channel = c.channel
    LEFT JOIN weekly w ON w.day = cal.day AND w.channel = c.channel
    UNION ALL
    SELECT 'invites', c.channel || ':' || c.code_id, '', jsonb_build_object(
        'code_id', c.code_id, 'code_label', '••••-' || left(c.code_id, 8), 'channel', c.channel,
        'issuer_uid', c.issuer_uid, 'created_at', c.created_at, 'redemptions', COALESCE(t.redemptions, 0))
    FROM code_in_window i JOIN codes c USING (code_id) LEFT JOIN code_totals t USING (code_id)
    UNION ALL
    SELECT 'redemptions', '0:' || to_char(r.activated_at, 'YYYY-MM-DD HH24:MI:SS.US') || ':' || r.uid || ':' || r.code_id || ':' || COALESCE(r.redemption_id::text, ''),
        r.code_id, jsonb_build_object('kind', 'redemption', 'code_id', r.code_id, 'uid', r.uid, 'channel', r.channel,
        'registered_at', u.created_at, 'activated_at', r.activated_at, 'trial_expires_at', r.trial_expires_at,
        'first_attribution', COALESCE(a.code_id = r.code_id AND a.redemption_id IS NOT DISTINCT FROM r.redemption_id, FALSE))
    FROM window_redemptions r JOIN users u ON u.id = r.uid LEFT JOIN attribution a ON a.uid = r.uid
    UNION ALL
    SELECT 'redemptions', '1:' || to_char(day, 'YYYY-MM-DD') || ':' || code_id, code_id, jsonb_build_object(
        'kind', 'day', 'code_id', code_id, 'day', to_char(day, 'YYYY-MM-DD'), 'conversations', COALESCE(d.conversations, 0),
        'clicks', COALESCE(d.clicks, 0), 'dau', COALESCE(d.dau, 0), 'wau', COALESCE(w.wau, 0))
    FROM code_daily d FULL JOIN code_weekly w USING (day, code_id)
    UNION ALL
    SELECT 'orders', to_char(day, 'YYYY-MM-DD') || ':' || kind || ':' || COALESCE(lpad(plan_id::text, 19, '0'), ''),
        '', jsonb_build_object('kind', kind, 'day', to_char(day, 'YYYY-MM-DD'), 'plan_id', plan_id,
        'paid_fen', COALESCE(paid_fen, 0), 'refund_fen', COALESCE(refund_fen, 0), 'payers', COALESCE(payers, 0),
        'first_payers', COALESCE(first_payers, 0), 'repeat_payers', COALESCE(payers - first_payers, 0))
    FROM orders
    UNION ALL
    SELECT 'users', lpad(u.uid::text, 19, '0'), u.uid::text, jsonb_build_object(
        'uid', u.uid, 'channel', u.channel, 'code_label', '••••-' || left(u.code_id, 8),
        'registered_at', u.registered_at, 'activated_at', u.activated_at, 'trial_expires_at', u.trial_expires_at,
        'paid_fen', v.paid_fen, 'invites', v.invites, 'artifacts', v.artifacts,
        'first_chat_at', u.first_chat_at, 'first_paid_at', v.first_paid_at)
    FROM report_users u CROSS JOIN params p JOIN user_value v ON v.uid = u.uid AND v.cutoff = p.as_of
    UNION ALL
    SELECT 'recovery', to_char(r.recovered_at, 'YYYY-MM-DD HH24:MI:SS.US') || ':' || lpad(r.id::text, 19, '0'),
        r.uid::text, jsonb_build_object('uid', r.uid, 'worker_uid', r.worker_uid, 'recovered_at', r.recovered_at,
        'invites', v.invites, 'paid_fen', v.paid_fen, 'artifacts', v.artifacts)
    FROM recovery r JOIN user_value v ON v.uid = r.uid AND v.cutoff = r.recovered_at
), snapshot_rows AS MATERIALIZED (
    SELECT p.start_day, r.* FROM rows r CROSS JOIN params p
), discarded AS (
    DELETE FROM beta_ops_rows old USING params p
    WHERE old.start_day = p.start_day AND NOT EXISTS (
        SELECT 1 FROM snapshot_rows current
        WHERE current.start_day = old.start_day AND current.section = old.section AND current.sort_key = old.sort_key
    )
)
INSERT INTO beta_ops_rows (start_day, section, sort_key, filter_key, data)
SELECT current.start_day, current.section, current.sort_key, current.filter_key, current.data
FROM snapshot_rows current LEFT JOIN beta_ops_rows old USING (start_day, section, sort_key)
WHERE (old.filter_key, old.data) IS DISTINCT FROM (current.filter_key, current.data)
ON CONFLICT (start_day, section, sort_key) DO UPDATE SET filter_key = EXCLUDED.filter_key, data = EXCLUDED.data;
`
