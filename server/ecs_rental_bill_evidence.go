package server

import (
	"context"
	"encoding/json"
	"math/big"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/store"
)

type ecsBillEvidenceBackend interface {
	BillEvidence(context.Context, string, time.Time) ([]json.RawMessage, error)
}

func (h *ECSRentalHandler) publicECSBillEvidence(ctx context.Context, r store.ECSRental, doc ecsRentalDocument, index *int) (*mcp.CallToolResult, any, error) {
	if r.State != store.ECSRentalSettled {
		return serviceToolError("invalid_compute_rental: 订单尚未结算，结算后可在订单状态中查看实际扣费"), nil, nil
	}
	i, ok := rentalExecMachine(doc, index)
	if !ok {
		return serviceToolError("invalid_compute_rental: 请指定要查询费用明细的机器编号（machine_index）"), nil, nil
	}
	m := doc.Machines[i]
	if m.Provider != "aliyun" || !m.Delivered || m.Cloud.ID == "" || m.ReleasedAt.IsZero() {
		return serviceToolError("invalid_compute_rental: 该机器不提供分项明细，请以订单结算金额为准"), nil, nil
	}
	backend, ok := h.cloudFor(m.Provider).(ecsBillEvidenceBackend)
	if !ok {
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	zone := time.FixedZone("UTC+8", 8*3600)
	start := m.Cloud.CreatedAt
	if start.IsZero() {
		start = m.StartedAt
	}
	if start.IsZero() || start.After(m.ReleasedAt) {
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	dayStart := func(t time.Time) time.Time {
		y, mo, d := t.In(zone).Date()
		return time.Date(y, mo, d, 0, 0, 0, 0, zone)
	}
	from, to := dayStart(start), dayStart(m.ReleasedAt)
	if to.Sub(from) > 48*time.Hour {
		return serviceToolError("compute_rental_unavailable"), nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	count, valid := 0, true
	var amount big.Rat
	for day := from; !day.After(to); day = day.AddDate(0, 0, 1) {
		rows, err := backend.BillEvidence(ctx, m.Cloud.ID, day)
		if err != nil {
			return serviceToolError("compute_rental_unavailable"), nil, nil
		}
		count += len(rows)
		for _, row := range rows {
			var item struct {
				Currency     string
				PretaxAmount json.Number
			}
			if json.Unmarshal(row, &item) != nil || item.Currency != "CNY" || len(item.PretaxAmount) > 40 {
				valid = false
				continue
			}
			if strings.ContainsAny(item.PretaxAmount.String(), "eE/") {
				valid = false
				continue
			}
			n, ok := new(big.Rat).SetString(item.PretaxAmount.String())
			if !ok {
				valid = false
				continue
			}
			amount.Add(&amount, n)
		}
	}
	out := map[string]any{"mode": "ecs", "quote_id": r.ID, "machine_index": i, "status": "pending", "matched_rows": count, "complete": false, "charged_units": m.ChargedUnits, "bill_source": m.BillSource}
	if count > 0 {
		out["status"] = "partial"
		if valid {
			out["observed_pretax_cny"] = amount.FloatString(8)
		}
	}
	return computeTaskResult(out, "已匹配的厂商账单行仅供对账，可能尚未出齐；不会修改订单或补扣积分。")
}
