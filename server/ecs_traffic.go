package server

import (
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

// Only the live configuration can tell us whether polling is enabled. Reading
// status must not trigger a remote probe, or trust a historical quote's flag.
func (h *ECSRentalHandler) refreshTrafficConfig(doc ecsRentalDocument) {
	meter, ok := h.clouds["aliyun"].(interface{ TrafficMeteringEnabled() bool })
	for i := range doc.Machines {
		m := &doc.Machines[i]
		if m.Provider == "aliyun" && ok {
			enabled := meter.TrafficMeteringEnabled()
			m.trafficEnabled = &enabled
		}
	}
}

func (m ecsRentalMachine) verifiedTraffic() bool {
	if !m.TrafficVerified || m.TrafficThrough.IsZero() || m.LastTrafficBytes < 0 {
		return false
	}
	if m.Provider != "aliyun" {
		return true
	}
	return !m.ReadyAt.IsZero() && m.TrafficThrough.After(m.ReadyAt) &&
		(m.ReleasedAt.IsZero() || !m.TrafficThrough.After(m.ReleasedAt)) &&
		!m.Cloud.Internal && !m.Price.SharedNAT
}

func (m ecsRentalMachine) billableTrafficBytes() int64 {
	// Keep other providers' existing settlement rules for historical rentals.
	if m.Provider == "aliyun" && !m.verifiedTraffic() {
		return 0
	}
	return m.LastTrafficBytes
}

func (m ecsRentalMachine) trafficBudgetReached() bool {
	observed := m.billableTrafficBytes()
	if m.Provider == "aliyun" {
		observed = max(observed, m.TrafficBudgetBytes)
	}
	return m.Spec.EgressBudgetGB > 0 && observed/1_000_000_000 >= m.Spec.EgressBudgetGB
}

// recordTraffic takes cumulative snapshots, never deltas. Keep the last
// verified prefix across failures, and never combine overlapping snapshots.
func (m *ecsRentalMachine) recordTraffic(usage rental.TrafficUsage, err error, now time.Time) bool {
	if m.Provider != "aliyun" {
		if err != nil || usage.Through.IsZero() {
			return false
		}
		if !m.TrafficVerified || (usage.Bytes >= m.LastTrafficBytes && !usage.Through.Before(m.TrafficThrough)) {
			m.LastTrafficBytes, m.TrafficThrough, m.TrafficVerified = usage.Bytes, usage.Through, true
		}
		return true
	}
	m.TrafficIncomplete = true
	if err != nil || m.ReadyAt.IsZero() || m.Cloud.Internal || m.Price.SharedNAT ||
		usage.Bytes < 0 || usage.BudgetBytes < 0 || usage.Through.After(now) {
		return false
	}
	if usage.Through.IsZero() {
		// No billable prefix. Later complete minutes can still prove that
		// the budget has been exhausted without ever entering settlement.
		if !usage.Incomplete || usage.Bytes != 0 || usage.BudgetBytes == 0 {
			return false
		}
		m.TrafficBudgetBytes = max(m.TrafficBudgetBytes, usage.BudgetBytes)
		return true
	}
	if !usage.Through.After(m.ReadyAt) {
		return false
	}
	m.TrafficBudgetBytes = max(m.TrafficBudgetBytes, usage.BudgetBytes)
	if m.verifiedTraffic() && (usage.Bytes < m.LastTrafficBytes || usage.Through.Before(m.TrafficThrough)) {
		return true
	}
	m.TrafficIncomplete = usage.Incomplete
	m.LastTrafficBytes, m.TrafficThrough, m.TrafficVerified = usage.Bytes, usage.Through, true
	return true
}

func (m ecsRentalMachine) trafficStatus(now time.Time) (string, string) {
	switch {
	case m.Provider != "aliyun" || m.Price.SharedNAT || m.Cloud.Internal:
		return "", ""
	case m.Billed || !m.ReleasedAt.IsZero() || m.State == "releasing":
		if m.TrafficIncomplete && m.TrafficBudgetBytes > m.billableTrafficBytes() {
			return "incomplete", "出网监控有缺样，缺口后的已核实用量仅用于判断是否到量回收。按报价结算只计缺口前的连续样本。"
		}
		if !m.verifiedTraffic() {
			return "unavailable", "没有核实的出网样本，无法自动执行流量预算，未核实流量不计费。"
		}
		return "ended", "出网巡检已结束，按报价结算只计已核实的连续样本。"
	case m.trafficEnabled == nil:
		return "unknown", "无法确认出网监控能力，无法自动执行流量预算。"
	case !*m.trafficEnabled:
		return "disabled", "出网计量未启用，流量预算仅用于预占，无法自动执行预算或到量回收。未核实流量不计费。"
	case m.TrafficIncomplete || (m.verifiedTraffic() && (m.TrafficThrough.After(now) || now.Sub(m.TrafficThrough) > 3*time.Minute)) ||
		(!m.verifiedTraffic() && !m.ReadyAt.IsZero() && now.Sub(m.ReadyAt) > 3*time.Minute):
		return "incomplete", "出网监控缺样或延迟，无法自动执行完整的流量预算。已核实样本达到预算仍会回收，未核实流量不计费。"
	case !m.verifiedTraffic():
		return "pending", "出网计量已启用，尚无已核实样本，暂时无法自动执行流量预算。采样有延迟，请自行控制出网。"
	default:
		return "monitoring", "按已核实出网用量达到预算后开始回收，采样有延迟，可能超出预算。"
	}
}

func trafficNotice(doc ecsRentalDocument, now time.Time) string {
	for _, m := range doc.Machines {
		if status, notice := m.trafficStatus(now); status != "" && status != "monitoring" && status != "ended" {
			return " 阿里云机器请逐台核对 egress_notice。" + notice
		}
	}
	return ""
}
