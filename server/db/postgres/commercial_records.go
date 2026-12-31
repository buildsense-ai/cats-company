package postgres

import (
	"context"
	"fmt"

	"github.com/openchat/openchat/server/store/types"
)

func (a *Adapter) ListCommercialRecords(ctx context.Context, q types.CommercialRecordsQuery) (*types.CommercialRecordsPage, error) {
	// Projections are intentionally explicit. Orders must never expose checkout
	// URLs, request credentials, or payment callback payloads in a list response.
	var projection, from, search, state, uid string
	switch q.Kind {
	case "orders":
		projection = `id, order_no, uid, kind, plan_slug, plan_name, amount_fen, channel, status,
			provider_trade_no, paid_at, fulfilled_at, expires_at, closed_at,
			refund_request_no, refunded_at, LEFT(last_error, 500) AS last_error,
			(paid_at IS NOT NULL OR status IN ('paid','fulfilled','refunding','refunded')) AS is_paid,
			created_at`
		from, search, state, uid = "commercial_orders", "order_no || ' ' || plan_name || ' ' || COALESCE(provider_trade_no,'')", "status", "uid"
	case "invites":
		projection = `i.id, i.code, i.plan_id, p.slug AS plan_slug, p.name AS plan_name, i.max_redemptions, i.redeemed_count,
			i.expires_at, i.state, i.note, i.created_at, i.updated_at, i.cloud_worker_credits, i.cloud_worker_profile, i.cloud_worker_billing_mode,
			COALESCE((SELECT jsonb_agg(redeemer ORDER BY redeemer)
			          FROM (SELECT DISTINCT e.uid AS redeemer
			                FROM commercial_entitlements e
			                WHERE e.source = 'invite' AND lower(e.source_ref) = lower(i.code)) redeemers), '[]'::jsonb) AS redeemer_uids`
		from, search, state, uid = "commercial_invite_codes i JOIN commercial_plans p ON p.id = i.plan_id", "i.code || ' ' || p.name", "i.state::text", "NULL::bigint"
	case "payment-events":
		projection = `e.id, e.channel, e.event_id, e.order_no, e.provider_trade_no, e.event_type,
			e.status, LEFT(e.error_message, 500) AS error_message, e.created_at`
		from, search, state, uid = "commercial_payment_events e LEFT JOIN commercial_orders o ON o.order_no = e.order_no", "e.order_no || ' ' || e.event_id", "e.status", "o.uid"
	case "entitlements":
		projection = commercialEntitlementColumns
		from, search, state, uid = commercialEntitlementFrom, "p.name || ' ' || e.source_ref", "e.state", "e.uid"
	case "operator-events":
		projection = `id, service, action, target_type, target_ref, status_code, created_at`
		from, search, state, uid = "commercial_operator_events", "service || ' ' || action || ' ' || target_ref", "status_code::text", "NULL::bigint"
	case "actions":
		// Durable operator-action history. The projection is explicit on
		// purpose: request/preview carry preview tokens and the internal
		// fingerprint, and lease belongs to the executor. Only the operator
		// facts are listed, and the primary key is aliased to `id` because the
		// shared ORDER BY below needs a tie-breaker column of that name.
		projection = `operation_id AS id, operation_id, uid, intent, status, worker_status, worker_uid,
			LEFT(error, 500) AS error, created_at, updated_at, LEFT(request->>'note', 500) AS note,
			COALESCE(NULLIF(preview->>'deployment_profile', ''), request->>'deployment_profile') AS deployment_profile,
			COALESCE(NULLIF(preview->>'runtime_plan', ''), request->>'runtime_plan') AS runtime_plan,
			preview->>'worker_expires_at' AS worker_expires_at`
		from, search, state, uid = "commercial_ops_actions", "operation_id || ' ' || intent || ' ' || COALESCE(request->>'note','')", "status", "uid"
	default:
		return nil, fmt.Errorf("invalid commercial records kind")
	}
	if q.Limit < 1 || q.Limit > 100 || q.Offset < 0 || q.Offset > 1000000 {
		return nil, fmt.Errorf("invalid pagination")
	}
	paymentFilter := "($4 = '' OR TRUE)"
	if q.Kind == "orders" {
		paymentFilter = `($4 = '' OR ($4 = 'paid' AND (paid_at IS NOT NULL OR status IN ('paid','fulfilled','refunding','refunded'))) OR ($4 = 'unpaid' AND paid_at IS NULL AND status NOT IN ('paid','fulfilled','refunding','refunded')))`
	}
	// Count and page share one statement/snapshot, including an empty last page.
	sql := fmt.Sprintf(`WITH filtered AS NOT MATERIALIZED (
		SELECT %s FROM %s
		WHERE ($1::bigint = 0 OR %s = $1) AND ($2 = '' OR (%s) ILIKE '%%' || $2 || '%%')
		  AND ($3 = '' OR %s = $3)
		  AND %s
	), page AS (SELECT * FROM filtered ORDER BY created_at DESC, id DESC LIMIT $5 OFFSET $6)
	SELECT (SELECT COUNT(*) FROM filtered),
	       COALESCE(jsonb_agg(to_jsonb(page) ORDER BY created_at DESC, id DESC), '[]'::jsonb)
	FROM page`, projection, from, uid, search, state, paymentFilter)
	page := &types.CommercialRecordsPage{Limit: q.Limit, Offset: q.Offset}
	if err := a.db.QueryRowContext(ctx, sql, q.UID, q.Search, q.Status, q.PaymentState, q.Limit, q.Offset).Scan(&page.Total, &page.Records); err != nil {
		return nil, fmt.Errorf("list commercial records: %w", err)
	}
	page.HasMore = int64(q.Offset+q.Limit) < page.Total
	return page, nil
}
