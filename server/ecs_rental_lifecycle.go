package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/netip"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/openchat/openchat/server/internal/aliyunrental"
	"github.com/openchat/openchat/server/internal/ctyunrental"
	"github.com/openchat/openchat/server/store"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

const (
	ecsLeaseDuration   = 75 * time.Second
	ecsCloudTimeout    = 40 * time.Second
	ecsBillInterval    = 5 * time.Minute
	ecsTrafficInterval = time.Minute

	ecsRecoveryReviewAfter = 15 * time.Minute
	// A machine settles from the provider bill when it is published, and from the
	// quoted price otherwise. The source is recorded so the two can be reconciled.
	ecsBillSourceCloud = "cloud"
	ecsBillSourceQuote = "quote"
	// A provider order that has produced no instance, under both recorded
	// identities, six hours after submission is treated as never delivered.
	ecsUndeliveredSettleAfter = 6 * time.Hour
	ecsReviewInterval         = 30 * time.Minute
	ecsReleaseTrafficTimeout  = 4 * time.Second
	// Abandoned quotes are swept so they stop showing up in rental listings.
	ecsQuoteExpirySweep = 10 * time.Minute
)

// Run keeps confirmed rentals moving independently of MCP clients. Work is
// claimed and committed in small steps so a restart can resume any rental.
func (h *ECSRentalHandler) Run(ctx context.Context, pusher computeTaskReceiptPusher) {
	if h == nil {
		return
	}
	deliverer := NewComputeTaskReceiptDeliverer(ecsReceiptStore{h.store}, pusher)
	// 回执只投原机器人。机器人被删除或改属他人后停止重试；存储不支持归属
	// 查询时保持原有退避行为。
	if owner, ok := h.store.(BotOwnerResolver); ok {
		deliverer.SetBotOwner(owner)
	}
	go deliverer.Start(5 * time.Second)
	defer deliverer.Stop()
	go h.refreshCatalog(ctx)
	go h.deleteStaleQuotes(ctx)
	if jobs, ok := h.store.(store.ECSJobStore); ok && h.jobStorage != nil {
		if zos, ok := h.jobStorage.(*zosUploadStorage); ok && zos.directJobs() {
			go zos.runJobTransferCleanup(ctx)
		}
		for range 3 {
			go h.runJobWorker(ctx, jobs)
		}
	}
	for i := 0; i < 3; i++ {
		go h.runRentalWorker(ctx, deliverer)
	}
	<-ctx.Done()
}

func (h *ECSRentalHandler) refreshCatalog(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		query, cancel := context.WithTimeout(ctx, ecsCloudTimeout)
		_, err := h.cloud.Catalog(query)
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Print("ECS rental catalog refresh unavailable")
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// deleteStaleQuotes removes quotes that were never confirmed in time. They hold
// no credits and can no longer be confirmed, so this only keeps listings clean.
func (h *ECSRentalHandler) deleteStaleQuotes(ctx context.Context) {
	ticker := time.NewTicker(ecsQuoteExpirySweep)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		query, cancel := context.WithTimeout(ctx, ecsCloudTimeout)
		deleted, err := h.store.DeleteExpiredECSRentalQuotes(query, time.Now().UTC())
		cancel()
		if err != nil {
			if ctx.Err() == nil {
				log.Printf("ECS rental quote cleanup failed: %v", err)
			}
			continue
		}
		if deleted > 0 {
			log.Printf("ECS rental removed %d unconfirmed quotes", deleted)
		}
	}
}

func (h *ECSRentalHandler) runRentalWorker(ctx context.Context, deliverer *ComputeTaskReceiptDeliverer) {
	wait := time.NewTicker(time.Second)
	defer wait.Stop()
	for ctx.Err() == nil {
		now := time.Now().UTC()
		rental, err := h.store.ClaimECSRental(ctx, now, ecsLeaseDuration)
		if err == nil && rental != nil {
			err = h.advanceRental(ctx, *rental, now, deliverer)
			if err == nil || errors.Is(err, store.ErrComputeTaskConflict) {
				continue
			}
		}
		if err != nil && ctx.Err() == nil {
			log.Print("ECS rental lifecycle step unavailable")
		}
		select {
		case <-ctx.Done():
			return
		case <-wait.C:
		}
	}
}

func (h *ECSRentalHandler) advanceRental(ctx context.Context, rental store.ECSRental, now time.Time, deliverer *ComputeTaskReceiptDeliverer) error {
	var doc ecsRentalDocument
	if err := json.Unmarshal(rental.Document, &doc); err != nil {
		return err
	}
	if len(doc.Machines) != rental.MachineCount || len(doc.Machines) == 0 {
		return errors.New("ECS rental machine count mismatch")
	}
	var receipts []store.ComputeTaskReceipt
	reviewIndex := -1
	recoveryIndex := -1
	var recoveryLookup rentalLookupResult
	cutoff := rental.ConfirmedAt.Add(ecsProvisionTTL)
	applyRentalDeadlines(rental, &doc, now, cutoff, &receipts)
	// Bound the provider work so there is time to checkpoint the result before the lease expires.
	if index := nextRentalMachine(doc, now); index >= 0 {
		started := time.Now()
		budget := ecsCloudTimeout
		if state := doc.Machines[index].State; state == "prepared" || state == "creating" {
			budget = min(budget, cutoff.Sub(now))
		}
		query, cancel := context.WithTimeout(ctx, budget)
		defer cancel()
		m := &doc.Machines[index]
		wasInReview := !m.ReviewSince.IsZero()
		if m.State == "prepared" {
			m.State, m.StartedAt, m.NextCheck = "creating", now, now.Add(ecsPollInterval)
			m.CreateUncertain = true
			intent, err := json.Marshal(m)
			if err != nil {
				return err
			}
			if err := h.store.SaveECSRentalCreateIntent(query, rental, index, intent); err != nil {
				return err
			}
			h.createRentalMachine(query, rental.UID, m, now, true)
		} else {
			lookup := h.advanceMachine(query, rental.UID, m, now)
			if lookup.order != "" {
				recoveryIndex, recoveryLookup = index, lookup
			}
		}
		if !wasInReview && !m.ReviewSince.IsZero() {
			reviewIndex = index
		}
		now = now.Add(time.Since(started))
	}

	if !doc.Abort && now.Before(cutoff) {
		canDeliver := true
		if !doc.AllowPartial {
			for _, m := range doc.Machines {
				canDeliver = canDeliver && m.State == "verified"
			}
		}
		if canDeliver {
			for i := range doc.Machines {
				if doc.Machines[i].State == "verified" {
					deliverRentalMachine(rental, &doc, i, now, &receipts)
				}
			}
		}
	}
	applyRentalDeadlines(rental, &doc, now, cutoff, &receipts)

	var next time.Time
	var charged int64
	var provisioning, active, releasing, waiting, delivered bool
	for _, m := range doc.Machines {
		delivered = delivered || m.Delivered
		charged += m.ChargedUnits
		due := m.NextCheck
		switch m.State {
		case "planned", "prepared", "creating", "provisioning", "verified":
			provisioning = true
			if m.State == "verified" || cutoff.Before(due) {
				due = cutoff
			}
		case "ready":
			active = true
			deadline := m.HardDeadline
			if !m.Reminded && m.DueAt.Before(deadline) {
				deadline = m.DueAt
			}
			if !m.Reminded && !m.EarlyReminded && !m.RemindAt.IsZero() && m.RemindAt.Before(deadline) {
				deadline = m.RemindAt
			}
			if due.IsZero() || deadline.Before(due) {
				due = deadline
			}
		case "releasing", "recovering":
			releasing = true
		case "awaiting_bill":
			waiting = true
		case "done":
			continue
		default:
			return errors.New("unknown ECS rental machine state")
		}
		if due.IsZero() {
			due = now
		}
		if next.IsZero() || due.Before(next) {
			next = due
		}
	}
	switch {
	case provisioning:
		rental.State = "provisioning"
	case active:
		rental.State = "active"
	case releasing:
		rental.State = "releasing"
	case waiting:
		rental.State = "awaiting_bill"
	default:
		rental.State = "failed"
		message := "云主机未交付。资源已回收，预占积分已退回。"
		if reason := rentalFailureReason(doc); reason != "" {
			message += " " + reason
		}
		if delivered {
			rental.State = "settled"
			message = fmt.Sprintf("云主机已回收并完成结算，实扣 %s 积分。", computeCreditText(charged))
		}
		rental.ChargedUnits = charged
		receipts = append(receipts, rentalReceipt(rental, rental.State, nil, now, message))
	}
	var err error
	rental.Document, err = json.Marshal(doc)
	if err != nil {
		return err
	}
	if err := h.store.SaveECSRental(ctx, rental, next, receipts); err != nil {
		return err
	}
	if recoveryIndex >= 0 {
		log.Printf("ECS rental recovery lookup: quote_id=%s machine_index=%d order_lookup=%s name_lookup=%s", rental.ID, recoveryIndex, recoveryLookup.order, recoveryLookup.name)
	}
	if reviewIndex >= 0 {
		log.Printf("ECS rental review required: quote_id=%s machine_index=%d reason=%s", rental.ID, reviewIndex, doc.Machines[reviewIndex].ReviewReason)
	}
	if len(receipts) > 0 {
		deliverer.Kick()
	}
	return nil
}

func applyRentalDeadlines(rental store.ECSRental, doc *ecsRentalDocument, now, cutoff time.Time, receipts *[]store.ComputeTaskReceipt) {
	if !doc.AllowPartial {
		for i, m := range doc.Machines {
			if !m.Delivered && (m.State == "done" || rental.ReleaseMask&(1<<i) != 0 || !now.Before(cutoff)) {
				doc.Abort = true
			}
		}
	}
	for i := range doc.Machines {
		m := &doc.Machines[i]
		stop := doc.Abort || rental.ReleaseMask&(1<<i) != 0 || !m.Delivered && !now.Before(cutoff)
		if m.State == "ready" && !m.EarlyReminded && !m.RemindAt.IsZero() && !now.Before(m.RemindAt) && now.Before(m.DueAt) && !stop {
			m.EarlyReminded = true
			message := fmt.Sprintf("第 %d 台云主机将在 %s 到期，最晚 %s 回收。请先保存结果，需要继续使用请安排续期或重新报价，避免被打断。", i+1, m.DueAt.Format(time.RFC3339), m.HardDeadline.Format(time.RFC3339))
			*receipts = append(*receipts, rentalTermReceipt(rental, "expiring_soon", &i, m.TermRevision, now, message))
		}
		if m.State == "ready" && !m.Reminded && !now.Before(m.DueAt) && !stop {
			m.Reminded = true
			message := fmt.Sprintf("第 %d 台云主机已到预计用完时间，最晚于 %s 回收。", i+1, m.HardDeadline.Format(time.RFC3339))
			*receipts = append(*receipts, rentalTermReceipt(rental, "expiring", &i, m.TermRevision, now, message))
		}
		if !stop && (m.State != "ready" || now.Before(m.HardDeadline)) {
			continue
		}
		switch m.State {
		case "planned", "prepared":
			m.State, m.Ciphertext, m.Billed = "done", "", true
		case "creating", "provisioning":
			m.State, m.NextCheck, m.Ciphertext = "recovering", now, ""
			m.Problem = "已停止交付，正在核对开通结果和云资源。"
		case "verified", "ready":
			m.State, m.NextCheck, m.Ciphertext = "releasing", now, ""
		}
	}
}

func nextRentalMachine(doc ecsRentalDocument, now time.Time) int {
	index, priority := -1, 4
	var earliest time.Time
	for i, m := range doc.Machines {
		if m.NextCheck.After(now) {
			continue
		}
		p := 1
		switch m.State {
		case "releasing", "recovering":
			p = 0
		case "planned", "prepared", "creating", "provisioning":
		case "ready":
			p = 2
		case "awaiting_bill":
			p = 3
		default:
			continue
		}
		if p < priority || p == priority && m.NextCheck.Before(earliest) {
			index, priority, earliest = i, p, m.NextCheck
		}
	}
	return index
}

func (h *ECSRentalHandler) advanceMachine(ctx context.Context, uid int64, m *ecsRentalMachine, now time.Time) (recovery rentalLookupResult) {
	m.NextCheck = now.Add(ecsPollInterval)
	switch m.State {
	case "planned":
		if h.prepareMachine(uid, m) != nil {
			m.Problem = "无法初始化租机凭证。"
			return
		}
		m.State, m.NextCheck = "prepared", now
	case "creating":
		found, err := h.cloudFor(m.Provider).Find(ctx, m.Name)
		if mergeRentalDiscovery(m, found) {
			m.State, m.NextCheck = "provisioning", now
			return
		}
		// An Aliyun create may have reached a different zone; replaying after a
		// timeout could open a second machine there. Recover by discovery only.
		if m.Provider != "aliyun" && errors.Is(err, ctyunrental.ErrNotFound) && m.Cloud.ID == "" && m.Order.ID == "" && m.Order.ResourceID == "" && ctx.Err() == nil {
			h.createRentalMachine(ctx, uid, m, now, false)
		}
	case "provisioning", "recovering":
		found, err, lookup := h.findRentalMachine(ctx, *m)
		matched := mergeRentalDiscovery(m, found)
		if m.State == "recovering" {
			// Recovery must not submit a create: the original request may never have reached the provider.
			m.Ciphertext = ""
			if m.Cloud.ID != "" && (m.Cloud.HasAttachmentInventory(1+len(m.Spec.DataDisks)) || now.Sub(m.StartedAt) >= ecsProvisionTTL+time.Minute) {
				m.State, m.NextCheck = "releasing", now
				m.ReviewSince, m.ReviewReason = time.Time{}, ""
			} else if rentalOrderFailed(lookup) {
				// The provider order will not deliver an instance. Stop holding credits.
				m.State, m.NextCheck, m.Billed, m.ChargedUnits = "done", now, true, 0
				m.ReviewSince, m.ReviewReason = time.Time{}, ""
				m.ProblemCode = ecsProblemOrderNotCreated
				m.Problem = "云主机订单未生成实例，按未交付处理，预占积分已退还。"
				recovery = lookup
			} else if rentalUndelivered(lookup) && now.Sub(m.StartedAt) >= ecsUndeliveredSettleAfter {
				// The provider answered for both identities and nothing exists. Stop holding credits.
				m.State, m.NextCheck, m.Billed, m.ChargedUnits = "done", now, true, 0
				m.ReviewSince, m.ReviewReason = time.Time{}, ""
				m.ProblemCode = ecsProblemUndelivered
				m.Problem = "等待期内始终未找到已开通资源，按未交付处理，预占积分已退还。"
				recovery = lookup
			} else if now.Sub(m.StartedAt) >= ecsRecoveryReviewAfter {
				m.requireReview(now, "create_outcome_unconfirmed", "开通结果仍待复核，平台会继续查找并回收云资源。")
				recovery = lookup
			} else {
				m.NextCheck = now.Add(time.Minute)
			}
			return
		}
		// A private-only rental has no public address, so the delivery probe
		// must reach it through its private IP; requiring a public one here kept
		// such machines in provisioning until the delivery window expired.
		target := m.Cloud.IP
		if m.Cloud.Internal {
			target = m.Cloud.PrivateIP
		}
		if err != nil || !matched || target == "" || !h.deliveryInventory(*m) {
			return
		}
		secret, err := h.machineSecret(uid, *m)
		if err == nil && target != "" {
			if probeErr := h.sshReady(ctx, target, secret.Password, m.HostKey); probeErr == nil {
				m.State, m.Problem = "verified", ""
			} else {
				log.Printf("ECS rental SSH probe failed: category=%s internal=%t detail=%s", rentalSSHProbeCategory(probeErr), m.Cloud.Internal, rentalSSHProbeDetail(probeErr))
			}
		}
	case "ready":
		m.NextCheck = now.Add(ecsTrafficInterval)
		if m.Spec.PurchaseMode == "spot" {
			// A spot instance may disappear long before the approved term ends.
			m.NextCheck = now.Add(ecsPollInterval)
			if gone, err := h.cloudFor(m.Provider).Gone(ctx, &m.Cloud); err == nil && gone {
				// Keep the ordinary release path so network and billing cleanup
				// use the same checks as an explicit release.
				m.State, m.NextCheck, m.Ciphertext = "releasing", now, ""
				m.Problem = "抢占式实例已不可用，正在核对资源与结算。"
				return
			}
		}
		if m.Cloud.Internal {
			// Private-only rentals share the resource pool NAT, so the provider
			// exposes no per-machine EIP sample to meter against.
			return
		}
		if !h.observeRentalTraffic(ctx, m, now) {
			return
		}
		if m.trafficBudgetReached() {
			m.State, m.NextCheck, m.Ciphertext = "releasing", now, ""
			m.Problem = "供应商监控显示出向流量达到预估预算，开始回收。"
		}
	case "releasing":
		// Alibaba deletes the instance-owned disk and public IP with the instance.
		// A failed disk-list call must not prevent polling for its disappearance.
		if !m.Cloud.PublicIPAttached && !m.Cloud.HasAttachmentInventory(1+len(m.Spec.DataDisks)) {
			if attachments, ok := h.cloudFor(m.Provider).(ecsAttachmentRecovery); ok && !m.CleanupNext {
				found, _ := attachments.RefreshAttachments(ctx, m.Cloud)
				mergeRentalDiscovery(m, found)
				m.CleanupNext = true
				return
			}
			m.CleanupNext = false
			m.Problem = "正在退订已确认的云资源，并核对附件清单。"
			_ = h.cloudFor(m.Provider).Release(ctx, m.Cloud, m.ReleaseToken)
			return
		}
		if m.Delivered && !m.ReleaseTrafficChecked && m.Cloud.ReleaseRequestedAt.IsZero() &&
			m.Cloud.GoneAt.IsZero() && m.Cloud.EIPGoneAt.IsZero() {
			// Save the latest available sample before the next step can remove the EIP.
			query, cancel := context.WithTimeout(ctx, ecsReleaseTrafficTimeout)
			h.observeRentalTraffic(query, m, now)
			cancel()
			m.ReleaseTrafficChecked = true
			m.NextCheck = now
			return
		}
		if !h.releaseRentalMachine(ctx, m) {
			return
		}
		m.ReleasedAt = now
		for _, observed := range []time.Time{m.Cloud.GoneAt, m.Cloud.EIPGoneAt} {
			if observed.After(m.ReleasedAt) {
				m.ReleasedAt = observed
			}
		}
		for _, disk := range m.Cloud.Disks {
			if disk.GoneAt.After(m.ReleasedAt) {
				m.ReleasedAt = disk.GoneAt
			}
		}
		m.State, m.NextCheck, m.Problem = "awaiting_bill", m.ReleasedAt, ""
		m.ReviewSince, m.ReviewReason = time.Time{}, ""
		if !m.Delivered {
			m.State, m.Billed = "done", true
		}
	case "awaiting_bill":
		m.NextCheck = now.Add(ecsBillInterval)
		bill, err := h.cloudFor(m.Provider).Bills(ctx, m.Cloud, m.StartedAt, m.ReadyAt, m.ReleasedAt, now)
		if err == nil && bill.Complete && bill.Units >= 0 {
			m.ChargedUnits, m.Billed, m.State = min(bill.Units, m.MaxUnits), true, "done"
			m.BillSource = ecsBillSourceCloud
		} else {
			// Provider on-demand usage bills are published days after the machine
			// is deleted, so waiting for them would hold the customer's credits
			// for days. Charge the quoted price for the delivered time instead and
			// mark the source so the cloud bill can be reconciled later.
			m.ChargedUnits, m.Billed, m.State = m.estimatedSettlementUnits(), true, "done"
			m.BillSource = ecsBillSourceQuote
		}
		m.ReviewSince, m.ReviewReason, m.Problem = time.Time{}, "", ""
	}
	return recovery
}

func (m *ecsRentalMachine) estimatedSettlementUnits() int64 {
	_, _, total, _ := m.quotedUsage(time.Time{})
	return total
}

// quotedUsage bounds delivered compute independently of disk and EIP cleanup.
// A live estimate also stops at asOf; settlement uses only recorded endpoints.
func (m *ecsRentalMachine) quotedUsage(asOf time.Time) (compute, egress, total int64, ok bool) {
	from := m.ReadyAt
	if from.IsZero() {
		from = m.StartedAt
	}
	if !m.Delivered || from.IsZero() || m.Price.HourlyUnits <= 0 {
		return 0, 0, 0, false
	}
	end := asOf
	for _, stop := range []time.Time{m.Cloud.GoneAt, m.HardDeadline, m.ReleasedAt} {
		if !stop.Before(from) && (end.IsZero() || stop.Before(end)) {
			end = stop
		}
	}
	if end.Before(from) {
		return 0, 0, 0, false
	}
	seconds := int64(end.Sub(from) / time.Second)
	compute = min(m.MaxUnits, estimatedRentalUnits(seconds, m.Price.HourlyUnits, 3600))
	if bytes := m.billableTrafficBytes(); bytes > 0 && m.Price.TrafficUnitsPerGB > 0 {
		egress = estimatedRentalUnits(bytes, m.Price.TrafficUnitsPerGB, 1_000_000_000)
	}
	return compute, egress, min(m.MaxUnits, maxComputeJSONInteger, compute+egress), true
}

const (
	ecsProblemCreateRejected        = "create_rejected"
	ecsProblemCreateRejectedNoStock = "create_rejected_no_stock"
	ecsProblemCreateRejectedQuota   = "create_rejected_quota"
	ecsProblemCreateRejectedInvalid = "create_rejected_invalid"
	ecsProblemOrderNotCreated       = "order_not_created"
	ecsProblemUndelivered           = "undelivered"
)

func ecsRejectedProblem(provider, providerCode string) (string, string) {
	if provider == "aliyun" && providerCode != "" && providerCode != "unavailable" {
		kind := ecsProblemCreateRejected
		lower := strings.ToLower(providerCode)
		switch {
		case strings.Contains(lower, "nostock"), strings.Contains(lower, "stocknotenough"),
			strings.Contains(lower, "notavailable"), strings.Contains(lower, "soldout"):
			kind = ecsProblemCreateRejectedNoStock
		case strings.Contains(lower, "quota"), strings.Contains(lower, "limitexceeded"),
			strings.Contains(lower, "arrearage"):
			kind = ecsProblemCreateRejectedQuota
		case strings.HasPrefix(providerCode, "Invalid"), strings.Contains(lower, "malformed"),
			strings.Contains(lower, "notsupported"):
			kind = ecsProblemCreateRejectedInvalid
		}
		switch kind {
		case ecsProblemCreateRejectedNoStock:
			return kind, fmt.Sprintf("云主机开通失败：供应商当前规格无可用库存（%s），未交付、未收费。请更换规格、可用区或购买模式后重新报价。", providerCode)
		case ecsProblemCreateRejectedQuota:
			return kind, fmt.Sprintf("云主机开通失败：供应商配额或账号受限（%s），未交付、未收费。请联系支持处理配额后再重新报价。", providerCode)
		case ecsProblemCreateRejectedInvalid:
			return kind, fmt.Sprintf("云主机开通失败：配置参数不被供应商支持（%s），未交付、未收费。请重新查询目录并调整配置后报价。", providerCode)
		default:
			return kind, fmt.Sprintf("云主机开通失败（%s），未交付、未收费。请核对库存提示和配置，或联系支持后重新报价。", providerCode)
		}
	}
	return ecsProblemCreateRejected, "云主机开通失败，未交付、未收费。请核对库存提示和配置后重新报价。"
}

func (h *ECSRentalHandler) createRentalMachine(ctx context.Context, uid int64, m *ecsRentalMachine, now time.Time, firstAttempt bool) {
	secret, err := h.machineSecret(uid, *m)
	if err != nil {
		m.Problem = "无法读取租机凭证。"
		return
	}
	order, err := h.cloudFor(m.Provider).Create(ctx, m.Spec.Spec, m.Name, m.CreateToken, secret.Password, secret.HostPrivateKey)
	rejected := errors.Is(err, ctyunrental.ErrRejected) || errors.Is(err, aliyunrental.ErrRejected)
	if err != nil {
		provider, code := m.Provider, ""
		if provider == "" {
			provider = "ctyun"
		}
		if m.Provider == "aliyun" {
			code = aliyunrental.ErrorCode(err)
		}
		log.Printf("ECS rental create failed: provider=%s rejected=%t code=%s", provider, rejected, code)
	}
	switch {
	case err == nil:
		m.Order, m.State, m.NextCheck = order, "provisioning", now
	case rejected && firstAttempt:
		m.State, m.Ciphertext, m.Billed = "done", "", true
		code := ""
		if m.Provider == "aliyun" {
			code = aliyunrental.ErrorCode(err)
		}
		m.ProblemCode, m.Problem = ecsRejectedProblem(m.Provider, code)
	case rejected:
		// A replay can be rejected after the original request reached the provider.
		m.State, m.NextCheck, m.Ciphertext = "recovering", now, ""
		m.Problem = "开通请求被拒绝，正在核对是否有已开通的云资源。"
	default:
		m.Problem = "正在核对云主机开通结果。"
	}
}

func rentalFailureReason(doc ecsRentalDocument) string {
	for _, m := range doc.Machines {
		if m.Problem != "" {
			return m.Problem
		}
	}
	return ""
}

func (m *ecsRentalMachine) requireReview(now time.Time, reason, problem string) {
	if m.ReviewSince.IsZero() {
		m.ReviewSince = now
	}
	m.ReviewReason, m.Problem, m.NextCheck = reason, problem, now.Add(ecsReviewInterval)
}

type rentalLookupResult struct {
	order string
	name  string
}

// rentalUndelivered reports whether the provider conclusively answered that no
// instance exists for either recorded identity. Any inconclusive lookup keeps
// the rental open so credits are never refunded while a resource may exist.
func rentalUndelivered(lookup rentalLookupResult) bool {
	return lookup.name == "not_found" && (lookup.order == "not_found" || lookup.order == "not_attempted")
}

// rentalOrderFailed reports a provider order that will never deliver an
// instance, as long as no instance is visible by name either.
func rentalOrderFailed(lookup rentalLookupResult) bool {
	return lookup.order == "order_failed" && lookup.name != "found"
}

func rentalLookupOutcome(found ctyunrental.Machine, err error) string {
	switch {
	case errors.Is(err, ctyunrental.ErrNotFound), errors.Is(err, aliyunrental.ErrNotFound):
		return "not_found"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	case errors.Is(err, context.Canceled):
		return "canceled"
	case errors.Is(err, ctyunrental.ErrOrderFailed):
		return "order_failed"
	case errors.Is(err, ctyunrental.ErrLookupIdentity):
		return "identity_mismatch"
	case errors.Is(err, ctyunrental.ErrProviderRejected):
		return "provider_rejected"
	case errors.Is(err, ctyunrental.ErrInvalidResult):
		return "invalid_result"
	case errors.Is(err, ctyunrental.ErrCLICall):
		return "cli_failed"
	case err != nil:
		return "lookup_failed"
	case found.ID == "":
		return "missing_identity"
	default:
		return "found"
	}
}

func (h *ECSRentalHandler) findRentalMachine(ctx context.Context, m ecsRentalMachine) (ctyunrental.Machine, error, rentalLookupResult) {
	lookupResult := rentalLookupResult{order: "not_attempted", name: "not_attempted"}
	if m.Order.ID != "" || m.Order.ResourceID != "" {
		if lookup, ok := h.cloudFor(m.Provider).(interface {
			FindByOrder(context.Context, string, ctyunrental.Order) (ctyunrental.Machine, error)
		}); ok {
			found, err := lookup.FindByOrder(ctx, m.Name, m.Order)
			lookupResult.order = rentalLookupOutcome(found, err)
			if !errors.Is(err, ctyunrental.ErrNotFound) {
				return found, err, lookupResult
			}
		}
	}
	found, err := h.cloudFor(m.Provider).Find(ctx, m.Name)
	lookupResult.name = rentalLookupOutcome(found, err)
	return found, err, lookupResult
}

func (h *ECSRentalHandler) observeRentalTraffic(ctx context.Context, m *ecsRentalMachine, now time.Time) bool {
	if m.ReadyAt.IsZero() {
		return false
	}
	usage, err := h.cloudFor(m.Provider).Traffic(ctx, m.Cloud, m.ReadyAt, now)
	return m.recordTraffic(usage, err, now)
}

func (h *ECSRentalHandler) releaseRentalMachine(ctx context.Context, m *ecsRentalMachine) bool {
	gone, err := h.cloudFor(m.Provider).Gone(ctx, &m.Cloud)
	if err != nil || gone {
		return gone && err == nil
	}
	requestedAt := time.Now().UTC()
	if err := h.cloudFor(m.Provider).Release(ctx, m.Cloud, m.ReleaseToken); err != nil {
		m.Problem = "云主机正在退订，平台会继续核对回收状态。"
	} else if m.Cloud.GoneAt.IsZero() && m.Cloud.ReleaseRequestedAt.IsZero() {
		m.Cloud.ReleaseRequestedAt = requestedAt
	}
	return false
}

func rentalAttachmentInventory(m ecsRentalMachine) bool {
	return ctyunrental.MatchesDisks(m.Cloud, m.Spec.Spec)
}

func (h *ECSRentalHandler) deliveryInventory(m ecsRentalMachine) bool {
	if backend, ok := h.cloudFor(m.Provider).(interface {
		MatchesDisks(ctyunrental.Machine, ctyunrental.Spec) bool
	}); ok {
		return backend.MatchesDisks(m.Cloud, m.Spec.Spec)
	}
	return rentalAttachmentInventory(m)
}

// Keep observations already verified for this instance across partial and
// eventually consistent snapshots. Conflicting identities stop delivery.
func mergeRentalDiscovery(m *ecsRentalMachine, found ctyunrental.Machine) bool {
	if found.ID == "" || found.Name != m.Name ||
		(m.Order.ResourceID != "" && found.ResourceID != "" && m.Order.ResourceID != found.ResourceID) {
		return false
	}
	known := m.Cloud
	if known.ID == "" {
		m.Cloud = found
		return true
	}
	if known.ID != found.ID || known.Name != found.Name {
		return false
	}
	merge := func(old *string, next string) bool {
		if next == "" || next == *old {
			return true
		}
		if *old != "" {
			return false
		}
		*old = next
		return true
	}
	if !merge(&known.ProjectID, found.ProjectID) || !merge(&known.ResourceID, found.ResourceID) ||
		!merge(&known.EIPID, found.EIPID) || !merge(&known.EIPResourceID, found.EIPResourceID) || !merge(&known.IP, found.IP) {
		return false
	}
	if !merge(&known.Region, found.Region) || !merge(&known.PrivateIP, found.PrivateIP) {
		return false
	}
	if found.PublicIPAttached {
		known.PublicIPAttached, known.Internal = true, false
	}
	known.Disks = slices.Clone(known.Disks)
	for _, disk := range found.Disks {
		i := slices.IndexFunc(known.Disks, func(old ctyunrental.Disk) bool { return old.ID == disk.ID })
		if i < 0 {
			known.Disks = append(known.Disks, disk)
			continue
		}
		if !merge(&known.Disks[i].ResourceID, disk.ResourceID) {
			return false
		}
		known.Disks[i].Packaged = known.Disks[i].Packaged || disk.Packaged
		if !merge(&known.Disks[i].Type, disk.Type) || (known.Disks[i].SizeGB != 0 && disk.SizeGB != 0 && known.Disks[i].SizeGB != disk.SizeGB) {
			return false
		}
		if disk.SizeGB != 0 {
			known.Disks[i].SizeGB = disk.SizeGB
		}
		known.Disks[i].System = known.Disks[i].System || disk.System
	}
	if known.CreatedAt.IsZero() {
		known.CreatedAt = found.CreatedAt
	}
	if found.Status != "" {
		known.Status = found.Status
	}
	known.NetworkCardIDs = slices.Clone(known.NetworkCardIDs)
	for _, id := range found.NetworkCardIDs {
		if !slices.Contains(known.NetworkCardIDs, id) {
			known.NetworkCardIDs = append(known.NetworkCardIDs, id)
		}
	}
	m.Cloud = known
	return true
}

func deliverRentalMachine(rental store.ECSRental, doc *ecsRentalDocument, index int, now time.Time, receipts *[]store.ComputeTaskReceipt) {
	m := &doc.Machines[index]
	m.State, m.Delivered, m.ReadyAt = "ready", true, now
	m.DueAt = now.Add(time.Duration(m.Spec.DurationSeconds) * time.Second)
	m.HardDeadline = m.DueAt.Add(time.Duration(doc.GraceSeconds) * time.Second)
	m.NextCheck = now.Add(ecsPollInterval)
	if m.Spec.RemindBeforeSeconds > 0 {
		m.RemindAt = m.DueAt.Add(-time.Duration(m.Spec.RemindBeforeSeconds) * time.Second)
		if m.RemindAt.Before(now) {
			m.RemindAt = now
		}
	}
	message := fmt.Sprintf("第 %d 台云主机已就绪，最晚回收时间 %s。可通过 credentials 读取 SSH 凭证。", index+1, m.HardDeadline.Format(time.RFC3339))
	*receipts = append(*receipts, rentalReceipt(rental, "ready", &index, now, message))
}

func rentalReceipt(r store.ECSRental, event string, index *int, now time.Time, message string) store.ComputeTaskReceipt {
	return rentalTermReceipt(r, event, index, 0, now, message)
}

func rentalTermReceipt(r store.ECSRental, event string, index *int, revision int64, now time.Time, message string) store.ComputeTaskReceipt {
	id := "ecr_" + strings.TrimPrefix(r.ID, "ecs_") + "_" + event
	if index != nil {
		id += fmt.Sprintf("_%d", *index)
	}
	if revision > 0 {
		id += fmt.Sprintf("_r%d", revision)
	}
	progress, _ := json.Marshal(store.ComputeTaskProgress{Output: message})
	msg := MsgComputeTaskReceipt{
		ContractVersion: store.ComputeTaskReceiptContract,
		ReceiptID:       id, QuoteID: r.ID, Status: event, State: r.State, Kind: "ecs", Event: event, MachineIndex: index,
		ChargedUnits: r.ChargedUnits, Progress: progress,
		CreatedAt: now.UTC().Format(time.RFC3339),
	}
	payload, _ := json.Marshal(msg)
	return store.ComputeTaskReceipt{ReceiptID: id, QuoteID: r.ID, CallerUID: r.UID, NotifyBotUID: r.NotifyBotUID, Status: event, Payload: payload, CreatedAt: now}
}

type ecsReceiptStore struct{ store.ECSRentalStore }

func (s ecsReceiptStore) ListUndeliveredComputeTaskReceipts(ctx context.Context, limit int) ([]store.ComputeTaskReceipt, error) {
	return s.ListUndeliveredECSRentalReceipts(ctx, limit)
}

func (s ecsReceiptStore) MarkComputeTaskReceiptDelivered(ctx context.Context, id string) error {
	return s.MarkECSRentalReceiptDelivered(ctx, id)
}

func (s ecsReceiptStore) TouchComputeTaskReceiptDelivery(ctx context.Context, id string) error {
	return s.TouchECSRentalReceiptDelivery(ctx, id)
}

// rentalSSHHopsEnv configures the bastion chain used for private-only rentals,
// for example the shared cluster jump host in front of a private subnet.
const rentalSSHHopsEnv = "CATSCOMPANY_ECS_RENTAL_SSH_HOPS"

// SuppressECSRentalReceipt retires a receipt whose only possible recipient no
// longer exists. It is not a delivery: delivered_at stays NULL so audits keep
// the distinction.
func (s ecsReceiptStore) SuppressECSRentalReceipt(ctx context.Context, id string) error {
	suppress, ok := s.ECSRentalStore.(interface {
		SuppressECSRentalReceipt(context.Context, string) error
	})
	if !ok {
		return errReceiptSuppressionUnsupported
	}
	return suppress.SuppressECSRentalReceipt(ctx, id)
}

type rentalSSHHop struct {
	Addr       string `json:"addr"`
	User       string `json:"user"`
	KeyPath    string `json:"key_path"`
	KnownHosts string `json:"known_hosts,omitempty"`
}

func parseRentalSSHHops(raw string) ([]rentalSSHHop, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var hops []rentalSSHHop
	if err := json.Unmarshal([]byte(raw), &hops); err != nil {
		return nil, errors.New("ECS rental SSH hops are invalid")
	}
	for _, hop := range hops {
		if hop.Addr == "" || hop.User == "" || hop.KeyPath == "" {
			return nil, errors.New("ECS rental SSH hops are incomplete")
		}
	}
	return hops, nil
}

func rentalSSHHostKeyCallback(knownHostsPath string) ssh.HostKeyCallback {
	if knownHostsPath == "" {
		// Hops are operator-supplied bastions; without a known-hosts file there is
		// no pinned identity to compare against.
		return ssh.InsecureIgnoreHostKey()
	}
	callback, err := knownhosts.New(knownHostsPath)
	if err != nil {
		return func(string, net.Addr, ssh.PublicKey) error {
			return errors.New("ECS rental SSH hop known hosts are unreadable")
		}
	}
	return callback
}

func probeRentalSSH(ctx context.Context, ip, password, fingerprint string) error {
	addr, err := netip.ParseAddr(ip)
	if err != nil || !addr.Is4() || !addr.IsGlobalUnicast() || netip.MustParsePrefix("100.64.0.0/10").Contains(addr) {
		return errors.New("ECS rental address is invalid")
	}
	if addr.IsPrivate() {
		hops, err := parseRentalSSHHops(os.Getenv(rentalSSHHopsEnv))
		if err != nil {
			return err
		}
		if len(hops) == 0 {
			return errors.New("ECS private address requires configured SSH hops")
		}
		return probeRentalSSHViaHops(ctx, hops, ip, password, fingerprint)
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	endpoint := net.JoinHostPort(ip, "22")
	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "tcp", endpoint)
	if err != nil {
		return err
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	if err := conn.SetDeadline(deadline); err != nil {
		return err
	}
	config := &ssh.ClientConfig{
		User: "root", Auth: []ssh.AuthMethod{ssh.Password(password)}, HostKeyAlgorithms: []string{ssh.KeyAlgoED25519},
		HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
			if fingerprint == "" || ssh.FingerprintSHA256(key) != fingerprint {
				return errors.New("ECS SSH host key mismatch")
			}
			return nil
		},
	}
	client, _, _, err := ssh.NewClientConn(conn, endpoint, config)
	if err != nil {
		return err
	}
	return client.Close()
}

func probeRentalSSHViaHops(ctx context.Context, hops []rentalSSHHop, ip, password, fingerprint string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second+time.Duration(len(hops))*4*time.Second)
	defer cancel()
	// dialRentalSSH keeps every hop connection alive until the tunnel closes.
	// The probe used to close a hop as soon as the next one was established,
	// which also tore down the channel that hop rode on, so the following
	// channel open failed with "unexpected packet in response to channel open".
	tunnel, err := dialRentalSSH(ctx, ip, password, fingerprint)
	if err != nil {
		return err
	}
	return tunnel.Close()
}

func rentalSSHHopConfig(hop rentalSSHHop) *ssh.ClientConfig {
	key, err := os.ReadFile(hop.KeyPath)
	if err != nil {
		return &ssh.ClientConfig{User: hop.User, HostKeyCallback: func(string, net.Addr, ssh.PublicKey) error {
			return errors.New("ECS rental SSH hop key is unreadable")
		}}
	}
	signer, err := ssh.ParsePrivateKey(key)
	if err != nil {
		return &ssh.ClientConfig{User: hop.User, HostKeyCallback: func(string, net.Addr, ssh.PublicKey) error {
			return errors.New("ECS rental SSH hop key is invalid")
		}}
	}
	return &ssh.ClientConfig{User: hop.User, Auth: []ssh.AuthMethod{ssh.PublicKeys(signer)}, HostKeyCallback: rentalSSHHostKeyCallback(hop.KnownHosts)}
}

// rentalSSHProbeCategory keeps diagnostics comparable across runs without
// recording addresses or credentials.
func rentalSSHProbeCategory(err error) string {
	text := strings.ToLower(err.Error())
	switch {
	case errors.Is(err, context.DeadlineExceeded), strings.Contains(text, "timeout"), strings.Contains(text, "timed out"):
		return "timeout"
	case strings.Contains(text, "host key"), strings.Contains(text, "knownhosts"), strings.Contains(text, "key is unknown"):
		return "host_key"
	case strings.Contains(text, "unable to authenticate"), strings.Contains(text, "no supported methods"):
		return "auth"
	case strings.Contains(text, "refused"):
		return "refused"
	case strings.Contains(text, "no route to host"):
		return "no_route"
	case strings.Contains(text, "connection reset"):
		return "reset"
	case strings.Contains(text, "administratively prohibited"):
		return "forwarding_blocked"
	case strings.Contains(text, "unexpected eof"), strings.HasSuffix(text, ": eof"):
		return "eof"
	case strings.Contains(text, "hops"), strings.Contains(text, "hop key"):
		return "hops"
	default:
		return "failed"
	}
}

// rentalAddressPattern keeps delivered diagnostics comparable without putting
// addresses or credentials in the service log.
var rentalAddressPattern = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b|\[[0-9a-fA-F:]+\](?::\d+)?`)

func rentalSSHProbeDetail(err error) string {
	if err == nil {
		return ""
	}
	text := rentalAddressPattern.ReplaceAllString(err.Error(), "<addr>")
	if len(text) > 240 {
		text = text[:240] + "…"
	}
	return text
}
