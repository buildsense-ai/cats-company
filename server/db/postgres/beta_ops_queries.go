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
INSERT INTO beta_ops_snapshots (start_day, end_day, updated_at, observed_from, coverage)
SELECT $1::text::date, $2::text::date, transaction_timestamp(),
    CASE WHEN transaction_timestamp() >= GREATEST(s.installed_at, ($1::text::date::timestamp AT TIME ZONE 'Asia/Shanghai'))
          AND transaction_timestamp() < (($2::text::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
         THEN transaction_timestamp() END,
    jsonb_build_object(
    'invites', CASE WHEN EXISTS (SELECT 1 FROM user_referral_codes WHERE created_at IS NULL)
        OR EXISTS (SELECT 1 FROM beta_ops_admin_codes WHERE issuer_uid IS NULL) THEN 'partial' ELSE 'ready' END,
    'chat', event_log.activity_coverage,
    'pages', event_log.activity_coverage,
    'payments', 'ready',
    'artifacts', 'partial',
    'recovery', 'partial',
    'machine_cost', 'unavailable',
    'trial_machine_allocation', 'partial',
    'churn', 'partial'
)
FROM beta_ops_settings s
CROSS JOIN LATERAL (
    SELECT CASE WHEN s.installed_at > (($1::text::date - 6)::timestamp AT TIME ZONE 'Asia/Shanghai')
        OR EXISTS (SELECT 1 FROM beta_ops_events WHERE NOT applied)
        THEN 'partial' ELSE 'ready' END AS activity_coverage
) event_log
ON CONFLICT (start_day) DO UPDATE SET end_day = EXCLUDED.end_day,
    updated_at = EXCLUDED.updated_at, coverage = EXCLUDED.coverage,
    observed_from = COALESCE(beta_ops_snapshots.observed_from, EXCLUDED.observed_from);
`

const recordBetaOpsObservationSlot = `
INSERT INTO beta_ops_observation_slots (start_day, slot_at)
SELECT start_day, date_bin(INTERVAL '10 minutes', updated_at, TIMESTAMPTZ '2000-01-01 00:00:00+00')
FROM beta_ops_snapshots
WHERE start_day = $1::text::date AND updated_at >= observed_from
  AND updated_at < ((end_day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
ON CONFLICT DO NOTHING;
`

// The trigger captures new facts at deletion. Older rows can only be sampled
// from the sources that still exist, so their contribution coverage is partial.
const backfillBetaOpsRecoveries = `
WITH batch AS MATERIALIZED (
    SELECT l.id, l.owner_uid, l.worker_uid, l.deleted_at
    FROM cloud_worker_lifecycles l
    WHERE l.state = 'deleted' AND l.deleted_at >= ($1::text::date::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND l.deleted_at < LEAST((($2::text::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai'), transaction_timestamp())
      AND NOT EXISTS (SELECT 1 FROM beta_ops_recoveries r WHERE r.lifecycle_id = l.id)
    ORDER BY l.deleted_at, l.id LIMIT $3
)
INSERT INTO beta_ops_recoveries (lifecycle_id, uid, worker_uid, event_at, contribution)
SELECT id, owner_uid, worker_uid, deleted_at, beta_ops_contribution(owner_uid, deleted_at, FALSE)
FROM batch ON CONFLICT (lifecycle_id) DO NOTHING;
`

// Book a whole trial at grant time. The worker credit is the native proof of
// a shared light seat allocation, whether or not the user launches it.
const captureBetaOpsTrialMachineAllocations = `
WITH grants AS (
    SELECT c.id, c.uid, (e.starts_at AT TIME ZONE 'Asia/Shanghai')::date AS grant_day,
           CASE WHEN e.source_ref = 'user-referral:' || e.uid::text THEN 'referral' ELSE 'admin' END AS channel
    FROM commercial_entitlements e
    JOIN cloud_worker_credits c ON (c.entitlement_id, c.uid) = (e.id, e.uid)
    JOIN users u ON u.id = c.uid AND u.account_type = 'human'
    WHERE e.source = 'invite' AND e.starts_at >= ($1::text::date::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND e.starts_at < LEAST((($2::text::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai'), transaction_timestamp())
      AND c.deployment_profile = 'packed_shared' AND c.runtime_plan = 'light'
      AND c.expires_at = e.starts_at + INTERVAL '72 hours'
      AND NOT EXISTS (SELECT 1 FROM beta_ops_trial_machine_allocations a WHERE a.credit_id = c.id)
)
INSERT INTO beta_ops_trial_machine_allocations (credit_id, uid, grant_day, channel, rate_day, machine_milli_cny)
SELECT g.id, g.uid, g.grant_day, g.channel, rate.effective_day,
       rate.monthly_seat_fen::bigint * 10 * 72 / (30 * 24)
FROM grants g LEFT JOIN LATERAL (
    SELECT effective_day, monthly_seat_fen FROM beta_ops_trial_seat_rates
    WHERE effective_day <= g.grant_day ORDER BY effective_day DESC LIMIT 1
) rate ON TRUE
ON CONFLICT (credit_id) DO NOTHING;
`

// starts_at is the actual redemption clock on the native admin-invite path.
// created_at defaults to the transaction start, before the account lock waits.
const buildBetaOpsSnapshot = `
WITH RECURSIVE params AS (
    SELECT b.start_day, b.end_day, b.start_day::timestamp AT TIME ZONE 'Asia/Shanghai' AS start_at,
           (b.end_day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai' AS end_at,
           LEAST((b.end_day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai', transaction_timestamp()) AS as_of,
           (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date AS today,
           CASE WHEN b.observed_from IS NOT NULL THEN GREATEST(b.observed_from, s.installed_at) END AS observed_from
    FROM beta_ops_snapshots b CROSS JOIN beta_ops_settings s
    WHERE b.start_day = $1::text::date AND b.end_day = $2::text::date
), calendar AS (
    SELECT p.start_day + n AS day
    FROM params p CROSS JOIN LATERAL generate_series(0, LEAST(p.end_day, p.today) - p.start_day) n
), channels(channel) AS (VALUES ('admin'), ('referral')),
activity AS (
    SELECT a.* FROM params p JOIN beta_ops_activity a ON a.day BETWEEN p.start_day - 6 AND LEAST(p.end_day, p.today)
    JOIN users u ON u.id = a.uid AND u.account_type = 'human'
), admin_codes AS (
    SELECT lower(c.code) AS code_match, c.created_at, c.issuer_uid,
        left(encode(sha256(convert_to(s.code_salt::text || ':admin:' || c.id::text, 'UTF8')), 'hex'), 32) AS code_id,
        count(*) OVER (PARTITION BY lower(c.code)) AS matches
    FROM beta_ops_admin_codes c CROSS JOIN beta_ops_settings s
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
           e.id AS redemption_id, c.created_at
    FROM params p JOIN commercial_entitlements e ON e.source = 'invite' AND e.starts_at < p.as_of
    JOIN admin_codes c ON c.code_match = lower(e.source_ref) AND c.matches = 1
    WHERE e.source_ref <> ('user-referral:' || e.uid::text)
    UNION ALL
    SELECT c.code_id, 'referral', c.issuer_uid, c.invitee_uid, c.redeemed_at, c.trial_expires_at, NULL, c.created_at
    FROM params p JOIN referral_codes c ON c.redeemed_at < p.as_of AND c.invitee_uid IS NOT NULL
), relationships AS (
    SELECT r.*, CASE WHEN inviter.id <> r.uid AND inviter.created_at < r.activated_at
                       AND (r.created_at IS NULL OR inviter.created_at <= r.created_at)
                     THEN inviter.id END AS inviter_uid
    FROM redemptions r JOIN users invitee ON invitee.id = r.uid AND invitee.account_type = 'human'
    LEFT JOIN users inviter ON inviter.id = r.issuer_uid AND inviter.account_type = 'human'
    WHERE invitee.created_at <= r.activated_at AND (r.created_at IS NULL OR r.created_at <= r.activated_at)
), first_native AS MATERIALIZED (
    SELECT r.* FROM (
        SELECT r.*, rank() OVER (PARTITION BY uid ORDER BY activated_at) AS first_rank,
            count(*) OVER (PARTITION BY uid, activated_at) AS simultaneous
        FROM relationships r
    ) r WHERE first_rank = 1 AND simultaneous = 1
-- Only a relationship already proven at issue time can be an upstream edge.
-- Strictly increasing redemption times also make the recursive walk acyclic.
), upstream AS MATERIALIZED (
    SELECT r.*, prior.uid AS prior_uid, prior.inviter_uid AS parent_inviter_uid
    FROM first_native r LEFT JOIN first_native prior
      ON r.channel = 'referral' AND prior.uid = r.inviter_uid AND prior.activated_at < r.created_at
), invite_depth AS (
    SELECT uid, 1 AS depth FROM upstream WHERE channel = 'admin'
    UNION ALL
    SELECT child.uid, parent.depth + 1 FROM invite_depth parent JOIN upstream child ON child.prior_uid = parent.uid
), attribution AS (
    SELECT u.*, d.depth AS invite_depth FROM upstream u LEFT JOIN invite_depth d USING (uid)
), window_redemptions AS (
    SELECT r.*, rel.inviter_uid FROM params p JOIN redemptions r ON r.activated_at >= p.start_at
    LEFT JOIN relationships rel ON (rel.uid, rel.code_id, rel.activated_at) = (r.uid, r.code_id, r.activated_at)
      AND rel.redemption_id IS NOT DISTINCT FROM r.redemption_id
), registered AS (
    SELECT u.id AS uid FROM params p JOIN users u ON u.created_at >= p.start_at AND u.created_at < p.as_of
    WHERE u.account_type = 'human'
), recovery AS (
    SELECT r.* FROM params p JOIN beta_ops_recoveries r ON r.event_at >= p.start_at AND r.event_at < p.as_of
), cash_window AS (
    SELECT o.id, o.uid, o.plan_id, o.paid_at, (o.paid_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
           o.amount_fen AS paid_fen, 0::bigint AS refund_fen
    FROM params p JOIN commercial_orders o ON o.paid_at >= p.start_at AND o.paid_at < p.as_of
    WHERE o.channel = 'alipay_page' AND o.currency = 'CNY' AND o.amount_fen > 0
      AND o.fulfilled_at IS NOT NULL AND o.status IN ('fulfilled', 'refunding', 'refunded')
    UNION ALL
    SELECT o.id, o.uid, o.plan_id, o.paid_at, (o.refunded_at AT TIME ZONE 'Asia/Shanghai')::date,
           0::bigint, o.amount_fen
    FROM params p JOIN commercial_orders o ON o.refunded_at >= p.start_at AND o.refunded_at < p.as_of
    WHERE o.channel = 'alipay_page' AND o.currency = 'CNY' AND o.amount_fen > 0 AND o.status = 'refunded'
),
/* A complete Beijing day needs a live refresh in each slot and positive
   evidence that the event collector recorded data that day. */
covered_days AS MATERIALIZED (
    SELECT day FROM (
        SELECT (s.slot_at AT TIME ZONE 'Asia/Shanghai')::date AS day
        FROM params p JOIN beta_ops_observation_slots s USING (start_day)
        WHERE s.slot_at >= p.observed_from AND s.slot_at >= p.start_at AND s.slot_at < p.end_at
        GROUP BY 1 HAVING count(*) = 144
    ) observed CROSS JOIN params p
    WHERE ((day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai') <= LEAST(p.end_at, transaction_timestamp() - INTERVAL '5 minutes')
      AND EXISTS (SELECT 1 FROM beta_ops_events e
        WHERE e.occurred_at >= (day::timestamp AT TIME ZONE 'Asia/Shanghai')
          AND e.occurred_at < ((day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai'))
), beta_subjects AS MATERIALIZED (
    SELECT a.uid, GREATEST(u.created_at, a.activated_at) AS enrolled_at
    FROM params p JOIN attribution a ON a.activated_at >= p.start_at
    JOIN users u ON u.id = a.uid
    WHERE (SELECT count(*) FROM covered_days) >= 7
), observed_activity AS MATERIALIZED (
    SELECT DISTINCT b.uid, (a.occurred_at AT TIME ZONE 'Asia/Shanghai')::date AS day
    FROM beta_subjects b CROSS JOIN params p CROSS JOIN LATERAL (
        -- Raw events, including pending ones, can rule out inactivity.
        SELECT occurred_at FROM beta_ops_events WHERE uid = b.uid AND occurred_at >= b.enrolled_at AND occurred_at < p.as_of
        UNION ALL
        SELECT paid_at FROM commercial_orders WHERE uid = b.uid AND channel = 'alipay_page'
          AND currency = 'CNY' AND amount_fen > 0 AND status IN ('paid', 'fulfilled', 'refunding', 'refunded')
        UNION ALL
        SELECT starts_at FROM commercial_entitlements WHERE uid = b.uid AND source = 'invite'
        UNION ALL
        SELECT created_at FROM beta_ops_admin_codes WHERE issuer_uid = b.uid
        UNION ALL
        SELECT r.activated_at FROM relationships r WHERE r.inviter_uid = b.uid
        UNION ALL
        SELECT created_at FROM user_referral_codes WHERE inviter_uid = b.uid
        UNION ALL
        SELECT redeemed_at FROM user_referral_codes WHERE invitee_uid = b.uid
        UNION ALL
        SELECT onboarding_claimed_at FROM user_referral_codes WHERE invitee_uid = b.uid
    ) a WHERE a.occurred_at >= b.enrolled_at AND a.occurred_at < p.as_of
), observed_streaks AS (
    SELECT b.uid, c.day, max(a.day) OVER history AS last_activity_day,
        count(d.day) OVER last_week AS covered,
        count(a.day) OVER last_week AS active
    FROM beta_subjects b CROSS JOIN calendar c
    LEFT JOIN covered_days d ON d.day = c.day
    LEFT JOIN observed_activity a ON a.uid = b.uid AND a.day = c.day
    WHERE (c.day::timestamp AT TIME ZONE 'Asia/Shanghai') >= b.enrolled_at
    WINDOW history AS (PARTITION BY b.uid ORDER BY c.day), last_week AS (history ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)
), inactive_candidates AS MATERIALIZED (
    SELECT DISTINCT ON (uid, last_activity_day) uid, (day + 1)::timestamp AT TIME ZONE 'Asia/Shanghai' AS event_at
    FROM observed_streaks WHERE covered = 7 AND active = 0
    ORDER BY uid, last_activity_day, day
), new_inactive AS (
    INSERT INTO beta_ops_inactive (start_day, uid, event_at, contribution)
    SELECT p.start_day, i.uid, i.event_at, beta_ops_contribution(i.uid, i.event_at - INTERVAL '1 microsecond', FALSE)
    FROM inactive_candidates i CROSS JOIN params p
    WHERE NOT EXISTS (SELECT 1 FROM beta_ops_inactive old WHERE (old.start_day, old.uid, old.event_at) = (p.start_day, i.uid, i.event_at))
    ORDER BY i.event_at, i.uid LIMIT $3
    ON CONFLICT DO NOTHING RETURNING uid, event_at, contribution
), inactive_facts AS (
    -- Late activity can invalidate a provisional inactivity episode. Recheck
    -- candidates without changing any frozen contributions or recovery facts.
    SELECT f.uid, f.event_at, f.contribution
    FROM params p JOIN beta_ops_inactive f ON f.start_day = p.start_day JOIN inactive_candidates i USING (uid, event_at)
    UNION ALL
    SELECT uid, event_at, contribution FROM new_inactive
), report_user_ids AS (
    SELECT uid FROM registered
    UNION SELECT uid FROM window_redemptions
    UNION SELECT a.uid FROM params p JOIN activity a ON a.day >= p.start_day
    UNION SELECT uid FROM cash_window
    UNION SELECT uid FROM recovery
), report_users AS (
    SELECT u.id AS uid, u.created_at AS registered_at, a.channel, a.code_id, a.activated_at, a.trial_expires_at,
           a.inviter_uid, a.parent_inviter_uid, a.invite_depth, first_chat.occurred_at AS first_chat_at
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
        FROM value_cutoffs v JOIN relationships r ON r.inviter_uid = v.uid AND r.activated_at <= v.cutoff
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
), channel_cash AS (
    SELECT a.channel, sum(w.paid_fen) AS paid_fen, sum(w.refund_fen) AS refund_fen
    FROM cash_window w JOIN attribution a ON a.uid = w.uid AND a.activated_at <= w.paid_at
    GROUP BY a.channel
), daily_orders AS (
    SELECT w.day, w.plan_id, CASE WHEN grouping(w.plan_id) = 1 THEN 'day' ELSE 'plan' END AS kind,
           sum(w.paid_fen) AS paid_fen, sum(w.refund_fen) AS refund_fen,
           count(DISTINCT w.uid) FILTER (WHERE w.paid_fen > 0) AS payers,
           count(DISTINCT w.uid) FILTER (WHERE w.paid_fen > 0 AND w.id <> fp.id) AS repeat_payers,
           count(DISTINCT w.uid) FILTER (WHERE w.paid_fen > 0 AND w.id = fp.id) AS first_payers
    FROM cash_window w LEFT JOIN first_paid fp ON fp.uid = w.uid
    GROUP BY GROUPING SETS ((w.day), (w.day, w.plan_id))
), orders AS (
    SELECT cal.day, NULL::bigint AS plan_id, 'day' AS kind, paid_fen, refund_fen, payers, first_payers, repeat_payers
    FROM calendar cal LEFT JOIN daily_orders d ON d.day = cal.day AND d.kind = 'day'
    UNION ALL
    SELECT day, plan_id, kind, paid_fen, refund_fen, payers, first_payers, repeat_payers FROM daily_orders WHERE kind = 'plan'
), code_totals AS (
    SELECT code_id, count(*) FILTER (WHERE r.activated_at >= p.start_at) AS redemptions,
           min(r.activated_at) AS first_activated_at,
           -- 核销人 uid 列表：本周期内激活该码的用户，运营排查「谁用了这个码」时不用再逐个点开。
           string_agg(DISTINCT r.uid::text, '、' ORDER BY r.uid::text) FILTER (WHERE r.activated_at >= p.start_at) AS redeemer_uids
    FROM redemptions r CROSS JOIN params p GROUP BY code_id
), code_in_window AS (
    SELECT c.code_id FROM codes c CROSS JOIN params p WHERE c.created_at >= p.start_at AND c.created_at < p.as_of
    UNION SELECT code_id FROM code_totals WHERE redemptions > 0
    UNION SELECT code_id FROM code_daily
    UNION SELECT code_id FROM code_weekly
), trial_costs AS (
    SELECT a.grant_day, a.uid, CASE WHEN grouping(a.channel) = 1 THEN 'all' ELSE a.channel END AS channel,
        count(*) AS grants,
        CASE WHEN count(*) = count(a.machine_milli_cny) THEN sum(a.machine_milli_cny) END AS machine_milli_cny
    FROM params p JOIN beta_ops_trial_machine_allocations a ON a.grant_day BETWEEN p.start_day AND p.end_day
    GROUP BY GROUPING SETS ((a.channel), (a.grant_day, a.channel), (a.grant_day), (a.uid))
), rows(section, sort_key, filter_key, data) AS (
    SELECT 'overview', '0:' || c.channel, '', jsonb_build_object(
        'kind', 'channel', 'channel', c.channel, 'registered', COALESCE(s.registered, 0),
        'activated', COALESCE(s.activated, 0), 'effective', COALESCE(s.effective, 0), 'first_paid', COALESCE(s.first_paid, 0),
        'paid_fen', COALESCE(m.paid_fen, 0), 'refund_fen', COALESCE(m.refund_fen, 0),
        'trial_grants', COALESCE(t.grants, 0), 'trial_machine_milli_cny', CASE WHEN t.grants IS NULL THEN 0 ELSE t.machine_milli_cny END)
    FROM channels c LEFT JOIN cohort s USING (channel)
    LEFT JOIN channel_cash m USING (channel)
    LEFT JOIN trial_costs t ON t.channel = c.channel AND t.grant_day IS NULL
    UNION ALL
    SELECT 'overview', '1:' || to_char(cal.day, 'YYYY-MM-DD') || ':' || c.channel, '', jsonb_build_object(
        'kind', 'day', 'day', to_char(cal.day, 'YYYY-MM-DD'), 'channel', c.channel,
        'dau', COALESCE(d.dau, 0), 'wau', COALESCE(w.wau, 0), 'apps_pv', COALESCE(d.apps_pv, 0),
        'apps_uv', COALESCE(d.apps_uv, 0), 'skills_pv', COALESCE(d.skills_pv, 0), 'skills_uv', COALESCE(d.skills_uv, 0),
        'trial_grants', COALESCE(t.grants, 0), 'trial_machine_milli_cny', CASE WHEN t.grants IS NULL THEN 0 ELSE t.machine_milli_cny END)
    FROM calendar cal CROSS JOIN (SELECT channel FROM channels UNION ALL SELECT 'all') c
    LEFT JOIN daily d ON d.day = cal.day AND d.channel = c.channel
    LEFT JOIN weekly w ON w.day = cal.day AND w.channel = c.channel
    LEFT JOIN trial_costs t ON t.grant_day = cal.day AND t.channel = c.channel
    UNION ALL
    SELECT 'invites', c.channel || ':' || c.code_id, '', jsonb_build_object(
        'code_id', c.code_id, 'code_label', '••••-' || left(c.code_id, 8), 'channel', c.channel,
        'issuer_uid', c.issuer_uid, 'created_at', c.created_at, 'first_activated_at', t.first_activated_at,
        'redemptions', COALESCE(t.redemptions, 0), 'redeemer_uids', COALESCE(t.redeemer_uids, ''))
    FROM code_in_window i JOIN codes c USING (code_id) LEFT JOIN code_totals t USING (code_id)
    UNION ALL
    SELECT 'redemptions', '0:' || to_char(r.activated_at, 'YYYY-MM-DD HH24:MI:SS.US') || ':' || r.uid || ':' || r.code_id || ':' || COALESCE(r.redemption_id::text, ''),
        r.code_id, jsonb_build_object('kind', 'redemption', 'code_id', r.code_id, 'uid', r.uid, 'channel', r.channel,
        'registered_at', u.created_at, 'activated_at', r.activated_at, 'trial_expires_at', r.trial_expires_at,
        'first_attribution', a.uid IS NOT NULL, 'inviter_uid', r.inviter_uid,
        'parent_inviter_uid', a.parent_inviter_uid, 'invite_depth', a.invite_depth)
    FROM window_redemptions r JOIN users u ON u.id = r.uid
    LEFT JOIN attribution a ON (a.uid, a.code_id, a.activated_at) = (r.uid, r.code_id, r.activated_at)
      AND a.redemption_id IS NOT DISTINCT FROM r.redemption_id
    UNION ALL
    SELECT 'redemptions', '1:' || to_char(day, 'YYYY-MM-DD') || ':' || code_id, code_id, jsonb_build_object(
        'kind', 'day', 'code_id', code_id, 'day', to_char(day, 'YYYY-MM-DD'), 'conversations', COALESCE(d.conversations, 0),
        'clicks', COALESCE(d.clicks, 0), 'dau', COALESCE(d.dau, 0), 'wau', COALESCE(w.wau, 0))
    FROM code_daily d FULL JOIN code_weekly w USING (day, code_id)
    UNION ALL
    SELECT 'orders', to_char(day, 'YYYY-MM-DD') || ':' || kind || ':' || COALESCE(lpad(plan_id::text, 19, '0'), ''),
        '', jsonb_build_object('kind', kind, 'day', to_char(day, 'YYYY-MM-DD'), 'plan_id', plan_id,
        'paid_fen', COALESCE(paid_fen, 0), 'refund_fen', COALESCE(refund_fen, 0), 'payers', COALESCE(payers, 0),
        'first_payers', COALESCE(first_payers, 0), 'repeat_payers', COALESCE(repeat_payers, 0))
    FROM orders
    UNION ALL
    SELECT 'users', lpad(u.uid::text, 19, '0'), u.uid::text, jsonb_build_object(
        'uid', u.uid, 'channel', u.channel, 'code_label', '••••-' || left(u.code_id, 8),
        'inviter_uid', u.inviter_uid, 'parent_inviter_uid', u.parent_inviter_uid, 'invite_depth', u.invite_depth,
        'registered_at', u.registered_at, 'activated_at', u.activated_at, 'trial_expires_at', u.trial_expires_at,
        'paid_fen', v.paid_fen, 'invites', v.invites, 'artifacts', v.artifacts,
        'first_chat_at', u.first_chat_at, 'first_paid_at', v.first_paid_at,
        'trial_grants', COALESCE(t.grants, 0), 'trial_machine_milli_cny', CASE WHEN t.grants IS NULL THEN 0 ELSE t.machine_milli_cny END)
    FROM report_users u CROSS JOIN params p JOIN user_value v ON v.uid = u.uid AND v.cutoff = p.as_of
    LEFT JOIN trial_costs t ON t.uid = u.uid
    UNION ALL
    SELECT 'recovery', to_char(r.event_at, 'YYYY-MM-DD HH24:MI:SS.US') || ':recovery:' || lpad(r.lifecycle_id::text, 19, '0'),
        r.uid::text, jsonb_build_object('uid', r.uid, 'worker_uid', r.worker_uid, 'event_kind', 'recovery',
        'event_at', r.event_at, 'recovered_at', r.event_at) || r.contribution
    FROM recovery r
    UNION ALL
    SELECT 'recovery', to_char(i.event_at, 'YYYY-MM-DD HH24:MI:SS.US') || ':inactive:' || lpad(i.uid::text, 19, '0'),
        i.uid::text, jsonb_build_object('uid', i.uid, 'event_kind', 'inactive', 'event_at', i.event_at,
        'activity_coverage', 'partial') || i.contribution
    FROM inactive_facts i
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
