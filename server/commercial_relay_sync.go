package server

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const (
	commercialRelayBlockedLimit           = 0.000001
	commercialRelayCatalogWarningInterval = 30 * time.Minute
)

type CommercialRelayManagedStore interface {
	GetCommercialSummary(uid int64) (*types.CommercialSummary, error)
	ListCommercialManagedRelayBudgets(uid int64) ([]*types.CommercialManagedRelayBudget, error)
	ReplaceCommercialManagedRelayBudgets(uid int64, budgets []*types.CommercialManagedRelayBudget) error
	CommercialRelaySyncRequired(uid int64) (bool, error)
	ListCommercialReconcileUIDs(afterUID int64, limit int) ([]int64, error)
	GetUser(uid int64) (*types.User, error)
}

type commercialRelayBaselineStore interface {
	EnsureCommercialRelayBaseline(uid int64, profile string, budgets map[string]float64, startsAt time.Time) (bool, error)
}

type CommercialRelaySyncerOptions struct {
	EnforceEnabled bool
	EnforceUIDs    map[int64]bool
	ModelCatalog   *CommercialModelCatalog
	Interval       time.Duration
	RetryDelays    []time.Duration
}

type commercialRelaySyncRequest struct {
	uid        int64
	generation uint64
	attempt    int
}

type commercialRelayPendingState struct {
	generation   uint64
	queued       bool
	inFlight     bool
	retryWaiting bool
}

type CommercialRelaySyncer struct {
	store            CommercialRelayManagedStore
	relayAdmin       *RelayAdminClient
	modelCatalog     *CommercialModelCatalog
	enforceEnabled   bool
	enforceUIDs      map[int64]bool
	interval         time.Duration
	retryDelays      []time.Duration
	queue            chan commercialRelaySyncRequest
	reconcileQueue   chan struct{}
	pendingMu        sync.Mutex
	pendingUIDs      map[int64]*commercialRelayPendingState
	catalogWarningMu sync.Mutex
	catalogWarnings  map[string]time.Time
}

func NewCommercialRelaySyncer(store CommercialRelayManagedStore, relayAdmin *RelayAdminClient, opts CommercialRelaySyncerOptions) *CommercialRelaySyncer {
	interval := opts.Interval
	if interval <= 0 {
		interval = 5 * time.Minute
	}
	retryDelays := opts.RetryDelays
	if retryDelays == nil {
		retryDelays = []time.Duration{2 * time.Second, 5 * time.Second, 15 * time.Second}
	}
	retryDelays = append([]time.Duration(nil), retryDelays...)
	return &CommercialRelaySyncer{
		store:           store,
		relayAdmin:      relayAdmin,
		modelCatalog:    opts.ModelCatalog,
		enforceEnabled:  opts.EnforceEnabled,
		enforceUIDs:     copyCommercialUIDSet(opts.EnforceUIDs),
		interval:        interval,
		retryDelays:     retryDelays,
		queue:           make(chan commercialRelaySyncRequest, 256),
		reconcileQueue:  make(chan struct{}, 1),
		pendingUIDs:     map[int64]*commercialRelayPendingState{},
		catalogWarnings: map[string]time.Time{},
	}
}

func (s *CommercialRelaySyncer) EnforcedFor(uid int64) bool {
	return s != nil && uid > 0 && (s.enforceEnabled || s.enforceUIDs[uid])
}

func (s *CommercialRelaySyncer) Enqueue(uid int64) {
	if s == nil || uid <= 0 || s.store == nil || s.relayAdmin == nil {
		return
	}
	if !s.notifyAndQueue(context.Background(), uid, false) {
		log.Printf("commercial relay sync queue is full; uid=%d will be retried by reconciliation", uid)
		s.requestReconciliation()
	}
}

func (s *CommercialRelaySyncer) Start(ctx context.Context) {
	if s == nil || s.store == nil || s.relayAdmin == nil {
		return
	}
	go s.run(ctx)
	go s.runReconciliation(ctx)
	go s.runRelayIdentitySync(ctx)
	if s.enforceEnabled {
		go s.bootstrapConfiguredRelayUsers(ctx)
	}
	s.requestReconciliation()
}

func (s *CommercialRelaySyncer) bootstrapConfiguredRelayUsers(ctx context.Context) {
	for {
		if err := s.bootstrapConfiguredRelayUsersOnce(ctx); err == nil {
			return
		} else {
			log.Printf("commercial relay baseline bootstrap failed: %v", err)
		}
		timer := time.NewTimer(30 * time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (s *CommercialRelaySyncer) bootstrapConfiguredRelayUsersOnce(ctx context.Context) error {
	missing, err := s.queueConfiguredRelayUsers(ctx)
	if err != nil {
		return err
	}
	if len(missing) > 0 {
		// 一条汇总日志代替「每个 uid 4 条 error」：这些账号需要人工处理
		// （revoke relay key，或补建平台账号），重试无意义。
		log.Printf("commercial relay baseline skipped %d relay key(s) with no platform account: %v", len(missing), missing)
	}
	return nil
}

// queueConfiguredRelayUsers 把 relay 侧配置了 key 的账号逐个入队做基线同步，
// 同时返回其中在平台 users 表里已不存在的 uid。
//
// relay key 的生命周期独立于平台账号：删号之后 key 仍然 configured，平台自己的
// 服务 key（例 cats-company-server / uid 9900020699）用的是平台外的合成 uid。
// 建基线的第一步是锁 users 行（SELECT ... FROM users FOR UPDATE），这类账号无论
// 重试多少次都不会成功 —— 在这里筛掉，避免每次启动都刷 4 倍日志和无效 relay 调用。
func (s *CommercialRelaySyncer) queueConfiguredRelayUsers(ctx context.Context) ([]int64, error) {
	// Relay usage rows include the full provider/model catalog. Keep bootstrap
	// pages comfortably below RelayAdminClient's bounded response size.
	const pageSize = 10
	missing := map[int64]struct{}{}
	for offset := 0; ; offset += pageSize {
		var page commercialRelayUsageResponse
		// 两个后台同步都只消费 uid/configured（结构体里没有 usage 与 summary 字段），
		// 显式跳过最贵的两段：逐用户用量扫 logs.db、以及每页再跑一次全局汇总。
		path := fmt.Sprintf("/internal/usage/users?offset=%d&limit=%d&include_governance=1&include_summary=0&include_usage=0", offset, pageSize)
		if err := s.relayAdmin.Do(ctx, http.MethodGet, path, nil, &page); err != nil {
			return nil, fmt.Errorf("offset %d: %w", offset, err)
		}
		for index := range page.Users {
			user := &page.Users[index]
			if !user.Configured || user.UID <= 0 {
				continue
			}
			if !s.platformUserExists(user.UID) {
				missing[user.UID] = struct{}{}
				continue
			}
			if !s.notifyAndQueue(ctx, user.UID, true) {
				if err := ctx.Err(); err != nil {
					return nil, fmt.Errorf("queue uid %d: %w", user.UID, err)
				}
				return nil, fmt.Errorf("queue uid %d", user.UID)
			}
		}
		if len(page.Users) < pageSize || (page.TotalCount > 0 && offset+len(page.Users) >= page.TotalCount) {
			return sortedRelayUIDs(missing), nil
		}
	}
}

// platformUserExists 判断该 uid 在平台 users 表里是否还有行。
// 读库失败按「存在」处理：数据库抖动不该被当成账号已删，否则会静默漏同步。
func (s *CommercialRelaySyncer) platformUserExists(uid int64) bool {
	user, err := s.store.GetUser(uid)
	if err != nil {
		return true
	}
	return user != nil
}

func sortedRelayUIDs(set map[int64]struct{}) []int64 {
	uids := make([]int64, 0, len(set))
	for uid := range set {
		uids = append(uids, uid)
	}
	sort.Slice(uids, func(i, j int) bool { return uids[i] < uids[j] })
	return uids
}

// runRelayIdentitySync mirrors owner-platform usernames and emails onto relay
// key rows so operators can search the relay console by either. It is
// deliberately independent of commercial enforcement: identity is
// presentation metadata and every relay key has a platform owner regardless
// of billing state. Failures retry until the relay side accepts the writes
// (e.g. while a relay release that predates the identity endpoint drains).
func (s *CommercialRelaySyncer) runRelayIdentitySync(ctx context.Context) {
	for {
		if err := s.syncRelayIdentitiesOnce(ctx); err == nil {
			return
		}
		timer := time.NewTimer(30 * time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (s *CommercialRelaySyncer) syncRelayIdentitiesOnce(ctx context.Context) error {
	const pageSize = 20
	updated := 0
	for offset := 0; ; offset += pageSize {
		var page commercialRelayUsageResponse
		path := fmt.Sprintf("/internal/usage/users?offset=%d&limit=%d&include_summary=0&include_usage=0", offset, pageSize)
		if err := s.relayAdmin.Do(ctx, http.MethodGet, path, nil, &page); err != nil {
			return fmt.Errorf("offset %d: %w", offset, err)
		}
		for index := range page.Users {
			user := &page.Users[index]
			if user.UID <= 0 || !user.Configured {
				continue
			}
			account, err := s.store.GetUser(user.UID)
			if err != nil {
				log.Printf("relay identity sync load user failed uid=%d: %v", user.UID, err)
				continue
			}
			if account == nil {
				continue
			}
			payload := map[string]interface{}{}
			if username := strings.TrimSpace(account.Username); username != "" && username != strings.TrimSpace(user.Username) {
				payload["username"] = username
			}
			if email := strings.TrimSpace(account.Email); email != "" && email != strings.TrimSpace(user.Email) {
				payload["email"] = email
			}
			if len(payload) == 0 {
				continue
			}
			var response map[string]interface{}
			err = s.relayAdmin.Do(ctx, http.MethodPost, fmt.Sprintf("/internal/users/%d/identity", user.UID), payload, &response)
			if err != nil {
				var relayErr relayAdminError
				if errors.As(err, &relayErr) && relayErr.status == http.StatusNotFound {
					// The key row vanished between listing and push (revoked/deleted
					// concurrently); there is nothing left to mirror.
					continue
				}
				return fmt.Errorf("uid %d: %w", user.UID, err)
			}
			updated++
		}
		if len(page.Users) < pageSize || (page.TotalCount > 0 && offset+len(page.Users) >= page.TotalCount) {
			if updated > 0 {
				log.Printf("relay identity sync mirrored %d user identities", updated)
			}
			return nil
		}
	}
}

func (s *CommercialRelaySyncer) run(ctx context.Context) {
	ticker := time.NewTicker(s.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case request := <-s.queue:
			generation, attempt, ok := s.beginSync(request)
			if !ok {
				continue
			}
			if err := s.syncWithTimeout(ctx, request.uid); err != nil {
				if errors.Is(err, store.ErrCommercialRelayUserMissing) {
					// 账号在平台不存在（已删号，或 relay key 用的是平台外的合成
					// uid）：基线永远建不成，这是终态而不是瞬时故障。
					s.finishPermanentFailure(request.uid, generation)
					continue
				}
				log.Printf("commercial relay sync failed uid=%d attempt=%d: %v", request.uid, attempt+1, err)
				s.finishFailedSync(ctx, request.uid, generation, attempt)
			} else {
				s.finishSuccessfulSync(ctx, request.uid, generation)
			}
		case <-ticker.C:
			s.requestReconciliation()
		}
	}
}

func (s *CommercialRelaySyncer) notifyAndQueue(ctx context.Context, uid int64, wait bool) bool {
	s.pendingMu.Lock()
	pending := s.pendingUIDs[uid]
	if pending == nil {
		pending = &commercialRelayPendingState{}
		s.pendingUIDs[uid] = pending
	}
	pending.generation++
	if pending.queued || pending.inFlight || pending.retryWaiting {
		s.pendingMu.Unlock()
		return true
	}
	pending.queued = true
	request := commercialRelaySyncRequest{uid: uid, generation: pending.generation}
	s.pendingMu.Unlock()
	return s.dispatchRequest(ctx, request, wait)
}

func (s *CommercialRelaySyncer) ensureQueued(ctx context.Context, uid int64, wait bool) bool {
	s.pendingMu.Lock()
	pending := s.pendingUIDs[uid]
	if pending == nil {
		pending = &commercialRelayPendingState{generation: 1}
		s.pendingUIDs[uid] = pending
	}
	if pending.queued || pending.inFlight || pending.retryWaiting {
		s.pendingMu.Unlock()
		return true
	}
	pending.queued = true
	request := commercialRelaySyncRequest{uid: uid, generation: pending.generation}
	s.pendingMu.Unlock()
	return s.dispatchRequest(ctx, request, wait)
}

func (s *CommercialRelaySyncer) dispatchRequest(ctx context.Context, request commercialRelaySyncRequest, wait bool) bool {
	if wait {
		select {
		case <-ctx.Done():
			s.markDispatchFailed(request.uid)
			return false
		case s.queue <- request:
			return true
		}
	}
	select {
	case s.queue <- request:
		return true
	default:
		s.markDispatchFailed(request.uid)
		return false
	}
}

func (s *CommercialRelaySyncer) markDispatchFailed(uid int64) {
	s.pendingMu.Lock()
	if pending := s.pendingUIDs[uid]; pending != nil {
		pending.queued = false
	}
	s.pendingMu.Unlock()
}

func (s *CommercialRelaySyncer) beginSync(request commercialRelaySyncRequest) (uint64, int, bool) {
	s.pendingMu.Lock()
	pending := s.pendingUIDs[request.uid]
	if pending == nil {
		s.pendingMu.Unlock()
		return 0, 0, false
	}
	pending.queued = false
	pending.inFlight = true
	generation := pending.generation
	attempt := request.attempt
	if request.generation != generation {
		attempt = 0
	}
	s.pendingMu.Unlock()
	return generation, attempt, true
}

func (s *CommercialRelaySyncer) finishSuccessfulSync(ctx context.Context, uid int64, generation uint64) {
	s.pendingMu.Lock()
	pending := s.pendingUIDs[uid]
	if pending == nil {
		s.pendingMu.Unlock()
		return
	}
	pending.inFlight = false
	if pending.generation == generation {
		delete(s.pendingUIDs, uid)
		s.pendingMu.Unlock()
		return
	}
	pending.queued = true
	request := commercialRelaySyncRequest{uid: uid, generation: pending.generation}
	s.pendingMu.Unlock()

	if !s.dispatchRequest(ctx, request, false) {
		log.Printf("commercial relay follow-up queue is full; uid=%d will be retried by reconciliation", uid)
		s.requestReconciliation()
	}
}

// finishPermanentFailure 收掉一个不可能成功的待办：账号在平台不存在时，基线
// 永远建不起来。与 finishFailedSync 的区别是不排重试、不打 error 日志。
func (s *CommercialRelaySyncer) finishPermanentFailure(uid int64, generation uint64) {
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	pending := s.pendingUIDs[uid]
	if pending == nil || pending.generation != generation {
		return
	}
	delete(s.pendingUIDs, uid)
}

func (s *CommercialRelaySyncer) finishFailedSync(ctx context.Context, uid int64, generation uint64, attempt int) {
	s.pendingMu.Lock()
	pending := s.pendingUIDs[uid]
	if pending == nil {
		s.pendingMu.Unlock()
		return
	}
	pending.inFlight = false
	if pending.generation != generation {
		pending.queued = true
		request := commercialRelaySyncRequest{uid: uid, generation: pending.generation}
		s.pendingMu.Unlock()
		if !s.dispatchRequest(ctx, request, false) {
			log.Printf("commercial relay fresh-update queue is full; uid=%d will be retried by reconciliation", uid)
			s.requestReconciliation()
		}
		return
	}
	if attempt >= len(s.retryDelays) {
		delete(s.pendingUIDs, uid)
		s.pendingMu.Unlock()
		return
	}
	pending.retryWaiting = true
	delay := s.retryDelays[attempt]
	if delay <= 0 {
		delay = time.Millisecond
	}
	nextAttempt := attempt + 1
	s.pendingMu.Unlock()
	s.scheduleRetry(ctx, uid, generation, nextAttempt, delay)
}

func (s *CommercialRelaySyncer) scheduleRetry(ctx context.Context, uid int64, generation uint64, attempt int, delay time.Duration) {
	go func() {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			s.clearRetryWaiting(uid)
			return
		case <-timer.C:
		}

		s.pendingMu.Lock()
		pending := s.pendingUIDs[uid]
		if pending == nil || !pending.retryWaiting {
			s.pendingMu.Unlock()
			return
		}
		pending.retryWaiting = false
		if pending.generation != generation {
			attempt = 0
		}
		pending.queued = true
		request := commercialRelaySyncRequest{uid: uid, generation: pending.generation, attempt: attempt}
		s.pendingMu.Unlock()
		if !s.dispatchRequest(ctx, request, true) && ctx.Err() == nil {
			s.requestReconciliation()
		}
	}()
}

func (s *CommercialRelaySyncer) clearRetryWaiting(uid int64) {
	s.pendingMu.Lock()
	if pending := s.pendingUIDs[uid]; pending != nil && pending.retryWaiting {
		delete(s.pendingUIDs, uid)
	}
	s.pendingMu.Unlock()
}

func (s *CommercialRelaySyncer) requestReconciliation() {
	select {
	case s.reconcileQueue <- struct{}{}:
	default:
	}
}

func (s *CommercialRelaySyncer) runReconciliation(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.reconcileQueue:
			s.reconcileAll(ctx)
		}
	}
}

func (s *CommercialRelaySyncer) reconcileAll(ctx context.Context) {
	if !s.queueIdlePending(ctx) {
		return
	}
	var afterUID int64
	for {
		uids, err := s.store.ListCommercialReconcileUIDs(afterUID, 50)
		if err != nil {
			log.Printf("commercial relay reconciliation list failed: %v", err)
			return
		}
		for _, uid := range uids {
			if !s.EnforcedFor(uid) {
				managed, managedErr := s.store.ListCommercialManagedRelayBudgets(uid)
				if managedErr != nil {
					log.Printf("commercial relay reconciliation state failed uid=%d: %v", uid, managedErr)
					continue
				}
				required, requiredErr := s.store.CommercialRelaySyncRequired(uid)
				if requiredErr != nil {
					log.Printf("commercial relay entitlement state failed uid=%d: %v", uid, requiredErr)
					continue
				}
				if len(managed) == 0 && !required {
					continue
				}
			}
			if !s.ensureQueued(ctx, uid, true) && ctx.Err() != nil {
				return
			}
		}
		if len(uids) < 50 {
			return
		}
		afterUID = uids[len(uids)-1]
	}
}

func (s *CommercialRelaySyncer) queueIdlePending(ctx context.Context) bool {
	s.pendingMu.Lock()
	requests := make([]commercialRelaySyncRequest, 0, len(s.pendingUIDs))
	for uid, pending := range s.pendingUIDs {
		if pending == nil || pending.queued || pending.inFlight || pending.retryWaiting {
			continue
		}
		pending.queued = true
		requests = append(requests, commercialRelaySyncRequest{uid: uid, generation: pending.generation})
	}
	s.pendingMu.Unlock()

	sort.Slice(requests, func(i, j int) bool { return requests[i].uid < requests[j].uid })
	for _, request := range requests {
		if !s.dispatchRequest(ctx, request, true) {
			return false
		}
	}
	return true
}

func (s *CommercialRelaySyncer) syncWithTimeout(parent context.Context, uid int64) error {
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	_, err := s.SyncUID(ctx, uid)
	return err
}

func (s *CommercialRelaySyncer) SyncUID(ctx context.Context, uid int64) ([]commercialRelayProviderBudgetUpdate, error) {
	if s == nil || s.store == nil || s.relayAdmin == nil {
		return nil, fmt.Errorf("commercial relay sync is not configured")
	}
	managed, err := s.store.ListCommercialManagedRelayBudgets(uid)
	if err != nil {
		return nil, fmt.Errorf("load managed relay budgets: %w", err)
	}
	required, err := s.store.CommercialRelaySyncRequired(uid)
	if err != nil {
		return nil, fmt.Errorf("load commercial relay entitlement state: %w", err)
	}
	if !s.EnforcedFor(uid) && len(managed) == 0 && !required {
		return nil, fmt.Errorf("commercial relay enforce is disabled")
	}
	summary, err := s.store.GetCommercialSummary(uid)
	if err != nil {
		return nil, fmt.Errorf("load commercial summary: %w", err)
	}
	if summary == nil {
		return nil, fmt.Errorf("commercial summary is unavailable")
	}
	relayUser, err := fetchRelayLimitsForUID(ctx, s.relayAdmin, uid)
	if err != nil {
		return nil, fmt.Errorf("load relay usage: %w", err)
	}
	if relayUser == nil || !relayUser.Configured {
		return nil, fmt.Errorf("relay key is not configured")
	}
	if s.EnforcedFor(uid) && !commercialRelayHasBaselineEntitlement(summary) && !commercialRelayHasPermanentPackage(summary, time.Now().UTC()) {
		if baselineStore, ok := s.store.(commercialRelayBaselineStore); ok {
			profile, budgets, baselineErr := commercialRelayBaselineForSummary(summary, relayUser)
			if baselineErr != nil {
				return nil, baselineErr
			}
			startsAt := commercialRelayBaselineStart(relayUser)
			created, baselineErr := baselineStore.EnsureCommercialRelayBaseline(uid, profile, budgets, startsAt)
			if baselineErr != nil {
				return nil, fmt.Errorf("create commercial relay baseline: %w", baselineErr)
			}
			if created {
				summary, err = s.store.GetCommercialSummary(uid)
				if err != nil {
					return nil, fmt.Errorf("reload commercial summary: %w", err)
				}
			}
		}
	}
	trialEnabled := commercialFreeTerraTrialEnabled(summary, time.Now().UTC())
	if trialEnabled {
		// Do not grant trial access through an older Relay that would silently
		// interpret it as renewable/shared credit.
		if relayUser.Limits.FreeTerraTrial == nil {
			return nil, fmt.Errorf("Relay must support the lifetime Terra trial before Free access can be enabled")
		}
		summary = commercialSummaryWithTerraTrial(summary)
		for _, model := range commercialRelayMissingRequiredModels(summary, relayUser, managed) {
			if normalizeRelayModelName(model) == normalizeRelayModelName(commercialTerraTrialModel) {
				return nil, fmt.Errorf("Relay must expose Terra before Free trial access can be enabled")
			}
		}
	}
	summary = commercialRelaySummaryWithRestrictedModels(ctx, s.modelCatalog, summary)
	creditModels, err := creditRelayScopeModels(ctx, s.store, uid, s.modelCatalog)
	if err != nil {
		return nil, fmt.Errorf("load credit model scope permissions: %w", err)
	}
	trialChanged := relayUser.Limits.FreeTerraTrial != nil && relayUser.Limits.FreeTerraTrial.Enabled != trialEnabled
	s.logMissingRelayModels(uid, commercialRelayMissingRequiredModels(summary, relayUser, managed))
	updates, nextManaged := commercialRelayManagedPlan(uid, summary, relayUser, managed)
	modelScopes := commercialRelayModelScopes(summary, relayUser, managed, creditModels...)
	scopesChanged := !commercialRelayModelScopesMatch(relayUser.Limits.ModelScopes, modelScopes)
	sharedQuota := s.EnforcedFor(uid)
	if sharedQuota {
		updates, nextManaged = commercialRelaySharedManagedPlan(uid, summary, relayUser, managed)
	}
	sharedLimit := commercialRelaySharedLimit(summary)
	usageWindowStart := commercialRelayUsageWindowStartForSync(summary, relayUser)
	tokenQuota := summary.TokenQuota
	tokenQuotaDuration := strings.TrimSpace(summary.TokenQuotaDuration)
	if tokenQuota > 0 && tokenQuotaDuration == "" {
		tokenQuotaDuration = "1M"
	}
	tokenLimitNeedsSync := tokenQuota > 0 &&
		(relayUser.Limits.RateLimit.TokenMaxLimit != tokenQuota ||
			strings.TrimSpace(relayUser.Limits.RateLimit.TokenResetDuration) != tokenQuotaDuration)
	tokenLimitNeedsClear := tokenQuota == 0 && s.EnforcedFor(uid) && relayUser.Limits.RateLimit.TokenMaxLimit > 0
	policyNeedsSync := tokenLimitNeedsSync || tokenLimitNeedsClear
	if sharedQuota {
		policyNeedsSync = policyNeedsSync || !nearlyEqual(relayUser.Limits.MonthlyBudget.MaxLimit, sharedLimit) ||
			defaultRelayResetDuration(relayUser.Limits.MonthlyBudget.ResetDuration) != "1M" ||
			!sameCommercialRelayTimestamp(relayUser.UsageWindowStart, usageWindowStart)
	}
	if len(updates) > 0 || scopesChanged || policyNeedsSync || trialChanged {
		payload := map[string]interface{}{}
		if relayUser.Limits.FreeTerraTrial != nil {
			payload["free_terra_trial"] = trialEnabled
		}
		if len(updates) > 0 {
			payload["provider_config_budgets"] = updates
		}
		if scopesChanged {
			payload["model_scopes"] = modelScopes
		}
		if sharedQuota {
			payload["monthly_budget"] = sharedLimit
			payload["monthly_budget_duration"] = "1M"
			if usageWindowStart == "" {
				payload["usage_window_start"] = nil
			} else {
				payload["usage_window_start"] = usageWindowStart
			}
		}
		if tokenQuota > 0 {
			payload["token_limit"] = tokenQuota
			payload["token_limit_duration"] = tokenQuotaDuration
		} else if tokenLimitNeedsClear {
			// Relay treats a zero token limit as "no token cap"; this clears a
			// quota that belonged to an expired package.
			payload["token_limit"] = 0
			payload["token_limit_duration"] = "1M"
		}
		var response map[string]interface{}
		if err := s.relayAdmin.Do(ctx, http.MethodPost, fmt.Sprintf("/internal/users/%d/key/limits", uid), payload, &response); err != nil {
			return nil, fmt.Errorf("write relay budgets: %w", err)
		}
		verified, err := fetchRelayLimitsForUID(ctx, s.relayAdmin, uid)
		if err != nil {
			return nil, fmt.Errorf("verify relay budgets: %w", err)
		}
		if err := verifyCommercialRelayUpdates(updates, verified); err != nil {
			return nil, err
		}
		if err := verifyCommercialRelayModelScopes(modelScopes, verified); err != nil {
			return nil, err
		}
		if relayUser.Limits.FreeTerraTrial != nil && (verified.Limits.FreeTerraTrial == nil || verified.Limits.FreeTerraTrial.Enabled != trialEnabled) {
			return nil, fmt.Errorf("Relay Terra trial policy verification failed")
		}
		if sharedQuota {
			if err := verifyCommercialRelaySharedPolicy(sharedLimit, usageWindowStart, verified); err != nil {
				return nil, err
			}
		}
		if tokenQuota > 0 && (verified.Limits.RateLimit.TokenMaxLimit != tokenQuota ||
			strings.TrimSpace(verified.Limits.RateLimit.TokenResetDuration) != tokenQuotaDuration) {
			return nil, fmt.Errorf("Relay token quota policy verification failed")
		}
		if tokenLimitNeedsClear && verified.Limits.RateLimit.TokenMaxLimit != 0 {
			return nil, fmt.Errorf("Relay token quota was not cleared")
		}
	}
	if err := s.store.ReplaceCommercialManagedRelayBudgets(uid, nextManaged); err != nil {
		return nil, fmt.Errorf("save managed relay budgets: %w", err)
	}
	return updates, nil
}

// Adjust the model-specific sync input, not the shared pool or its usage window.
func commercialRelaySummaryWithRestrictedModels(ctx context.Context, catalog *CommercialModelCatalog, summary *types.CommercialSummary) *types.CommercialSummary {
	if summary == nil {
		return nil
	}
	var hasRestricted bool
	for model := range summary.TotalsByModel {
		hasRestricted = hasRestricted || types.RestrictedLegacyModel(model) != ""
	}
	if !hasRestricted {
		return summary
	}
	filtered := *summary
	filtered.TotalCNY = commercialRelaySharedLimit(summary)
	filtered.TotalsByModel = make(map[string]float64, len(summary.TotalsByModel))
	now := time.Now()
	for model, amount := range summary.TotalsByModel {
		if target := types.RestrictedLegacyModel(model); target == "" {
			filtered.TotalsByModel[model] = amount
		} else if model == target {
			if quota := restrictedLegacyQuota(summary, target, now); quota > 0 && catalog.RestrictedLegacyModelEnabled(ctx, target) {
				filtered.TotalsByModel[target] = quota
			}
		}
	}
	return &filtered
}

const (
	commercialRelayBaselineProfileFree   = "free"
	commercialRelayBaselineProfileLegacy = "legacy"
	commercialRelayUniversalModel        = "deepseek-flash"
)

// commercialRelayV4EraFreeBudgets is the Free pool generation that still
// carried DeepSeek V4 Flash (the six-model chat set with the image lane).
// Relay keys created before the V4 retirement report this 2300 pool; they
// are still recognized as Free and upgraded to the current baseline.
var commercialRelayV4EraFreeBudgets = map[string]float64{
	"MiniMax-M2.7":           1000,
	"MiniMax-M3":             500,
	"deepseek-v4-flash":      100,
	"deepseek-flash":         100,
	"glm-5.3-flash":          100,
	"gpt-image-2":            100,
	"gpt-image-2.5":          100,
	"gpt-image-2.5-flare":    100,
	"gpt-image-2.5-sunburst": 100,
	"chatgpt-image-latest":   100,
}

// commercialRelayV5EraFreeBudgets is the Free pool generation of the 2.5
// image line: nine models totalling 2200, before the 2.6 image family
// (gpt-image-2.6, -flare, -sunburst) joined the pool. Relay keys created
// before 000073 report this shape; they are still recognized as Free and
// upgraded to the current baseline instead of being frozen as legacy.
var commercialRelayV5EraFreeBudgets = map[string]float64{
	"MiniMax-M2.7":           1000,
	"MiniMax-M3":             500,
	"deepseek-flash":         100,
	"glm-5.3-flash":          100,
	"gpt-image-2":            100,
	"gpt-image-2.5":          100,
	"gpt-image-2.5-flare":    100,
	"gpt-image-2.5-sunburst": 100,
	"chatgpt-image-latest":   100,
}

// commercialRelayFreeBudgets is the Free baseline pool, including the image
// lane since 000024 so every public plan can use image generation. DeepSeek
// V4 Flash was retired on 2026-09-23 and is no longer part of any pool.
// The 2.6 image family (000073) follows the Free image precedent: 100 per
// model, which brings the pool to twelve models and 2500.
var commercialRelayFreeBudgets = map[string]float64{
	"MiniMax-M2.7":           1000,
	"MiniMax-M3":             500,
	"deepseek-flash":         100,
	"glm-5.3-flash":          100,
	"gpt-image-2":            100,
	"gpt-image-2.5":          100,
	"gpt-image-2.5-flare":    100,
	"gpt-image-2.5-sunburst": 100,
	"chatgpt-image-latest":   100,
	"gpt-image-2.6":          100,
	"gpt-image-2.6-flare":    100,
	"gpt-image-2.6-sunburst": 100,
}

// commercialRelayLegacyFreeBudgets is the pre-image-lane Free pool, kept so
// Relay keys created before 000024 are still recognized as Free and upgraded.
var commercialRelayLegacyFreeBudgets = map[string]float64{
	"MiniMax-M2.7":      1000,
	"MiniMax-M3":        500,
	"deepseek-v4-flash": 100,
	"deepseek-flash":    100,
	"glm-5.3-flash":     100,
}

// commercialRelayGlmEraFreeBudgets is the oldest Free pool generation (the
// GLM 5.3 Flash add-on set, before the DeepSeek Flash add-on). Relay keys
// created from a default template older than 000022 carry this pool; they
// must still be recognized as Free and upgraded to the current baseline
// instead of being frozen as legacy.
var commercialRelayGlmEraFreeBudgets = map[string]float64{
	"MiniMax-M2.7":      1000,
	"MiniMax-M3":        500,
	"deepseek-v4-flash": 100,
	"glm-5.3-flash":     100,
}

func commercialRelayBudgetsMatch(budgets, expected map[string]float64) bool {
	if len(budgets) != len(expected) {
		return false
	}
	normalized := make(map[string]float64, len(budgets))
	for model, amount := range budgets {
		normalized[normalizeRelayModelName(model)] = amount
	}
	for model, amount := range expected {
		if !nearlyEqual(normalized[normalizeRelayModelName(model)], amount) {
			return false
		}
	}
	return true
}

// commercialRelayBudgetsAreFreePoolSubset reports whether a Relay key reports
// a subset of the Free pool at exactly Free prices.
//
// Relay seeds a new key's per-model budgets from the catalog defaults, but only
// for provider configs that list exactly one model. What a brand-new key
// reports is therefore whichever Free models happened to sit in a single-model
// provider at that time — never the complete Free pool. Production has carried
// several of these shapes: MiniMax only plus the five image models (¥2000), the
// same set after glm-5.3-flash was added (¥2100), the four text models plus
// gpt-image-2 (¥1800), and the text-only four-model seed (¥1700). None matched
// a known Free generation, so every signup since the image providers were
// merged into multi-model configs was frozen into the legacy "internal
// retention" package.
//
// A pool qualifies when every reported model belongs to the Free pool and
// carries exactly the Free amount. Anything else — a higher or discounted
// amount, a model that never belonged to Free, an empty key — stays legacy.
// This classifier only runs for accounts without any commercial entitlement or
// grant, so an operator's custom pool is never re-classified by it.
func commercialRelayBudgetsAreFreePoolSubset(budgets map[string]float64) bool {
	if len(budgets) == 0 {
		return false
	}
	expected := make(map[string]float64, len(commercialRelayFreeBudgets))
	for model, amount := range commercialRelayFreeBudgets {
		expected[normalizeRelayModelName(model)] = amount
	}
	for model, amount := range budgets {
		want, ok := expected[normalizeRelayModelName(model)]
		if !ok || !nearlyEqual(amount, want) {
			return false
		}
	}
	return true
}

// commercialRelayKnownFreePoolModels is the union of every model that has
// ever belonged to a Free pool generation. A shared-pool key is only upgraded
// when all of its models fall inside this set, so a custom pool that happens
// to share the same total keeps its legacy semantics.
func commercialRelayKnownFreePoolModels() map[string]bool {
	known := make(map[string]bool, len(commercialRelayFreeBudgets))
	for _, pool := range []map[string]float64{
		commercialRelayGlmEraFreeBudgets,
		commercialRelayLegacyFreeBudgets,
		commercialRelayV4EraFreeBudgets,
		commercialRelayV5EraFreeBudgets,
		commercialRelayFreeBudgets,
	} {
		for model := range pool {
			known[normalizeRelayModelName(model)] = true
		}
	}
	return known
}

// commercialRelaySharedPoolFreeUpgrade detects Relay keys that report the
// shared monthly pool total on every model entry (the shared-pool
// representation used by current relay-admin versions). When that total
// equals a known Free pool generation and every listed model belongs to a
// known Free set, the key is treated as Free and upgraded to the current
// baseline instead of being normalized down to a frozen legacy pool.
func commercialRelaySharedPoolFreeUpgrade(sharedLimit float64, budgets map[string]float64) (map[string]float64, bool) {
	if len(budgets) == 0 || sharedLimit <= commercialRelayBlockedLimit {
		return nil, false
	}
	for _, amount := range budgets {
		if !nearlyEqual(amount, sharedLimit) {
			return nil, false
		}
	}
	known := commercialRelayKnownFreePoolModels()
	for model := range budgets {
		if !known[normalizeRelayModelName(model)] {
			return nil, false
		}
	}
	knownTotal := nearlyEqual(sharedLimit, commercialRelayBudgetTotal(commercialRelayGlmEraFreeBudgets)) ||
		nearlyEqual(sharedLimit, commercialRelayBudgetTotal(commercialRelayLegacyFreeBudgets)) ||
		nearlyEqual(sharedLimit, commercialRelayBudgetTotal(commercialRelayV4EraFreeBudgets)) ||
		nearlyEqual(sharedLimit, commercialRelayBudgetTotal(commercialRelayV5EraFreeBudgets)) ||
		nearlyEqual(sharedLimit, commercialRelayBudgetTotal(commercialRelayFreeBudgets))
	if !knownTotal {
		return nil, false
	}
	return commercialRelayFreeBudgetsCopy(), true
}

// commercialRelayFreeBudgetsCopy returns a copy of the current Free pool so
// callers never hand the package-level map to a store.
func commercialRelayFreeBudgetsCopy() map[string]float64 {
	budgets := make(map[string]float64, len(commercialRelayFreeBudgets))
	for model, amount := range commercialRelayFreeBudgets {
		budgets[model] = amount
	}
	return budgets
}

// commercialRelayUniformBudgetValue reports the common value when every budget
// entry carries the same amount (the shared-pool representation where each
// model entry repeats the shared monthly total).
func commercialRelayUniformBudgetValue(budgets map[string]float64) (float64, bool) {
	if len(budgets) == 0 {
		return 0, false
	}
	shared := 0.0
	first := true
	for _, amount := range budgets {
		if first {
			shared = amount
			first = false
			continue
		}
		if !nearlyEqual(amount, shared) {
			return 0, false
		}
	}
	return shared, true
}

func commercialRelayHasBaselineEntitlement(summary *types.CommercialSummary) bool {
	if summary == nil {
		return false
	}
	for _, entitlement := range summary.Entitlements {
		if entitlement == nil || !strings.EqualFold(strings.TrimSpace(entitlement.State), "active") {
			continue
		}
		source := strings.ToLower(strings.TrimSpace(entitlement.Source))
		if source == commercialRelayBaselineProfileFree || source == commercialRelayBaselineProfileLegacy || entitlement.PlanSlug == "catsco-free" {
			return true
		}
	}
	return false
}

// A permanent internal replacement already supplies its full monthly pool.
// Do not recreate Free grants after the operator revoked the previous package:
// that would silently inflate a 50,000 package to 53,200 on the next sync.
func commercialRelayHasPermanentPackage(summary *types.CommercialSummary, now time.Time) bool {
	if summary == nil {
		return false
	}
	current := types.PrimaryCommercialEntitlement(summary.Entitlements, now)
	if current == nil {
		return false
	}
	for _, plan := range summary.Plans {
		if plan != nil && plan.ID == current.PlanID && plan.State == 0 && plan.DurationDays == -1 {
			return true
		}
	}
	return false
}

func commercialRelayBaselineForSummary(summary *types.CommercialSummary, relayUser *commercialRelayUsageUser) (string, map[string]float64, error) {
	if summary != nil {
		for _, grant := range summary.Grants {
			if grant != nil && grant.AmountCNY > 0 && strings.EqualFold(strings.TrimSpace(grant.GrantType), "manual") {
				return commercialRelayBaselineProfileLegacy, nil, nil
			}
		}
		if len(summary.Entitlements) > 0 || len(summary.Grants) > 0 {
			return commercialRelayBaselineProfileFree, commercialRelayFreeBudgetsCopy(), nil
		}
		// Paid upgrades revoke the prior free entitlement. A later refund
		// leaves only the immutable refund ledger entries, so use that audit
		// signal to recreate the default free baseline before reconciling the
		// stale shared Relay quota.
		for _, entry := range summary.Ledger {
			if entry != nil && strings.EqualFold(strings.TrimSpace(entry.SourceType), "refund") {
				return commercialRelayBaselineProfileFree, commercialRelayFreeBudgetsCopy(), nil
			}
		}
	}
	profile, budgets := commercialRelayBaseline(relayUser)
	if len(budgets) == 0 {
		return "", nil, fmt.Errorf("relay quota exists without recoverable model limits")
	}
	// A Relay key created before commercial entitlements existed may already
	// carry a shared pool. Keys rebuilt from an outdated default template are
	// upgraded to the current Free pool (see commercialRelaySharedPoolFreeUpgrade);
	// anything else preserves its model access and exact pool total as an
	// auditable baseline instead of multiplying the shared limit by model count.
	if relayUser != nil {
		sharedLimit := relayUser.Limits.MonthlyBudget.MaxLimit
		originalTotal := commercialRelayBudgetTotal(budgets)
		knownFreeBaseline := profile == commercialRelayBaselineProfileFree &&
			len(budgets) == len(commercialRelayFreeBudgets) &&
			nearlyEqual(originalTotal, commercialRelayBudgetTotal(commercialRelayFreeBudgets))
		if !knownFreeBaseline {
			effectiveShared := sharedLimit
			if effectiveShared <= commercialRelayBlockedLimit {
				// Relay keys without a monthly budget still repeat the shared
				// value on every model entry, so read it from the limits.
				if uniform, ok := commercialRelayUniformBudgetValue(budgets); ok {
					effectiveShared = uniform
				}
			}
			if upgraded, ok := commercialRelaySharedPoolFreeUpgrade(effectiveShared, budgets); ok {
				profile = commercialRelayBaselineProfileFree
				budgets = upgraded
			} else if sharedLimit > commercialRelayBlockedLimit && (profile != commercialRelayBaselineProfileFree || !nearlyEqual(originalTotal, sharedLimit)) {
				profile = commercialRelayBaselineProfileLegacy
				budgets = normalizeCommercialRelaySharedBaseline(budgets, sharedLimit)
			}
		}
	}
	return profile, budgets, nil
}

func commercialRelayBudgetTotal(budgets map[string]float64) float64 {
	total := 0.0
	for _, amount := range budgets {
		if amount > 0 {
			total += amount
		}
	}
	return total
}

func normalizeCommercialRelaySharedBaseline(budgets map[string]float64, sharedLimit float64) map[string]float64 {
	total := commercialRelayBudgetTotal(budgets)
	if total <= commercialRelayBlockedLimit || sharedLimit <= commercialRelayBlockedLimit || nearlyEqual(total, sharedLimit) {
		return budgets
	}
	normalized := make(map[string]float64, len(budgets))
	for model, amount := range budgets {
		if amount > 0 {
			normalized[model] = amount * sharedLimit / total
		}
	}
	return normalized
}

func commercialRelayBaseline(relayUser *commercialRelayUsageUser) (string, map[string]float64) {
	budgets := map[string]float64{}
	allowed := map[string]bool{}
	hasScopes := relayUser != nil && len(relayUser.Limits.ModelScopes) > 0
	if hasScopes {
		for _, scope := range relayUser.Limits.ModelScopes {
			for _, model := range scope.AllowedModels {
				allowed[normalizeRelayModelName(model)] = true
			}
		}
	}
	if relayUser != nil {
		for _, limit := range relayUser.Limits.ModelLimits {
			model := strings.TrimSpace(limit.Model)
			if model == "" || model == "*" || types.RestrictedLegacyModel(model) != "" || limit.Budget.MaxLimit <= commercialRelayBlockedLimit {
				continue
			}
			if hasScopes && !allowed[normalizeRelayModelName(model)] {
				continue
			}
			if limit.Budget.MaxLimit > budgets[model] {
				budgets[model] = limit.Budget.MaxLimit
			}
		}
	}
	if commercialRelayBudgetsMatch(budgets, commercialRelayFreeBudgets) {
		return commercialRelayBaselineProfileFree, budgets
	}
	// Relay keys created before the image lane opened still carry an older
	// Free pool (the nine-model 2.5 image set before 000073, the six-model
	// V4-era set, the five models after the DeepSeek Flash add-on, or the four
	// models in the GLM era). Recognize every generation as Free and upgrade
	// it to the current baseline so older keys are not frozen out of the new
	// models.
	if commercialRelayBudgetsMatch(budgets, commercialRelayV4EraFreeBudgets) ||
		commercialRelayBudgetsMatch(budgets, commercialRelayV5EraFreeBudgets) ||
		commercialRelayBudgetsMatch(budgets, commercialRelayLegacyFreeBudgets) ||
		commercialRelayBudgetsMatch(budgets, commercialRelayGlmEraFreeBudgets) {
		return commercialRelayBaselineProfileFree, commercialRelayFreeBudgetsCopy()
	}
	// A key seeded only from the single-model catalog providers carries a
	// subset of the Free pool at Free prices. Upgrade it to the full baseline
	// instead of mistaking the partial default for a pre-migration pool.
	if commercialRelayBudgetsAreFreePoolSubset(budgets) {
		return commercialRelayBaselineProfileFree, commercialRelayFreeBudgetsCopy()
	}
	return commercialRelayBaselineProfileLegacy, budgets
}

func commercialRelayBaselineStart(relayUser *commercialRelayUsageUser) time.Time {
	if relayUser == nil {
		return time.Now().UTC()
	}
	if parsed, ok := parseCommercialRelayTime(relayUser.UsageWindowStart); ok {
		return parsed
	}
	var earliest time.Time
	for _, limit := range relayUser.Limits.ModelLimits {
		if limit.Budget.MaxLimit <= commercialRelayBlockedLimit {
			continue
		}
		if parsed, ok := parseCommercialRelayTime(limit.Budget.LastReset); ok && (earliest.IsZero() || parsed.Before(earliest)) {
			earliest = parsed
		}
	}
	if earliest.IsZero() {
		return time.Now().UTC()
	}
	return earliest
}

func parseCommercialRelayTime(value string) (time.Time, bool) {
	value = strings.TrimSpace(value)
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05.999999999Z07:00"} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.UTC(), true
		}
	}
	return time.Time{}, false
}

// errCommercialPlanNotPurchasable marks a purchase refusal caused by the plan
// definition itself: a mixed credit/legacy budget, a ladder tier the relay
// cannot price, or credit sold before the relay settlement channel exists.
// Nothing here clears by retrying, so the payment handler answers it as "this
// plan is unavailable" instead of promising the buyer that a later attempt may
// work.
var errCommercialPlanNotPurchasable = errors.New("commercial plan is not purchasable")

// ValidatePurchase is the last gate before a real payment order is created.
//
// Legacy CNY/token packages keep their original contract: the plan has to carry
// relay model budgets and this buyer's relay key has to resolve every one of
// them to a live provider/model mapping, otherwise the order is refused.
//
// Credit-only packages (ModelCreditUnits > 0, no legacy budgets) must not go
// through that path at all. They sell ledger credit priced by the package tier,
// the relay never seeds them with per-model CNY budgets, and a brand-new buyer
// has no relay key yet — reading one turned every credit purchase into a 503.
// The credit contract the ledger and the relay both rely on is checked instead
// (validateCommercialCreditPurchase), and a plan that is neither clean credit
// nor clean legacy fails closed here rather than selling a mixed product.
func (s *CommercialRelaySyncer) ValidatePurchase(ctx context.Context, uid int64, plan *types.CommercialPlan) error {
	if s == nil || s.store == nil || s.relayAdmin == nil || !s.EnforcedFor(uid) {
		return fmt.Errorf("commercial relay sync is not enabled for uid")
	}
	if plan == nil {
		return fmt.Errorf("commercial plan is required")
	}
	if plan.ModelCreditUnits > 0 {
		return validateCommercialCreditPurchase(plan)
	}
	if !commercialModelBudgetsConfigured(plan.ModelBudgets) {
		return fmt.Errorf("commercial plan has no relay model budgets")
	}
	relayUser, err := fetchRelayLimitsForUID(ctx, s.relayAdmin, uid)
	if err != nil {
		return fmt.Errorf("load relay usage: %w", err)
	}
	return validateCommercialRelayModels(plan.ModelBudgets, relayUser)
}

// validateCommercialCreditPurchase checks the credit contract of a package that
// sells nothing but model credit. It reads no relay state on purpose: the buyer
// may never have had a key, and the relay grants models from the credit tier
// rather than from per-model budgets. Failing closed here is still required,
// because every item below is something the ledger, the relay task gate or the
// catalogue would otherwise discover only after the buyer paid.
func validateCommercialCreditPurchase(plan *types.CommercialPlan) error {
	if plan == nil || plan.ModelCreditUnits <= 0 {
		return fmt.Errorf("%w: commercial plan sells no model credit", errCommercialPlanNotPurchasable)
	}
	// Credit and the legacy CNY/token budgets are separate products; the plan
	// editor refuses the combination, so a row that has both is corrupt and must
	// not be sold as whichever branch happens to win.
	if !commercialCreditOnlyPlan(plan) {
		return fmt.Errorf("%w: commercial plan mixes model credit with legacy CNY/token budgets", errCommercialPlanNotPurchasable)
	}
	// The relay snapshots plan_tier into a running task to price it and refuses
	// to start any task without a trusted tier (store.ModelCreditTaskPlanTierTrusted).
	// A credit package off the ladder would sell credit nobody can spend.
	if !store.ModelCreditTaskPlanTierTrusted(plan.PlanTier) {
		return fmt.Errorf("%w: commercial plan tier %d is not on the priced ladder", errCommercialPlanNotPurchasable, plan.PlanTier)
	}
	// Credit is only spendable through the relay's eligibility/reserve/settle
	// channel; selling it before that channel is configured is the same failure
	// the catalogue gate prevents by hiding the package.
	if !commercialCreditPlanSaleGatesOpen() {
		return fmt.Errorf("%w: relay credit settlement is not configured", errCommercialPlanNotPurchasable)
	}
	// A credit package bills in anchored natural months, so it needs a period to
	// anchor the first one on.
	if plan.DurationDays <= 0 {
		return fmt.Errorf("%w: commercial plan has no billing period", errCommercialPlanNotPurchasable)
	}
	return nil
}

func commercialModelBudgetsConfigured(budgets map[string]float64) bool {
	for model, amount := range budgets {
		model = strings.TrimSpace(model)
		if model != "" && model != "*" && amount > 0 {
			return true
		}
	}
	return false
}

func validateCommercialRelayModels(budgets map[string]float64, relayUser *commercialRelayUsageUser) error {
	if relayUser == nil || !relayUser.Configured {
		return fmt.Errorf("relay key is not configured")
	}
	if relayUser.Key != nil && !strings.EqualFold(strings.TrimSpace(relayUser.Key.State), "active") {
		return fmt.Errorf("relay key is not active")
	}
	if strings.TrimSpace(relayUser.GovernanceError) != "" {
		return fmt.Errorf("relay governance is unavailable: %s", relayUser.GovernanceError)
	}
	for model, amount := range budgets {
		model = strings.TrimSpace(model)
		if model == "" || model == "*" || amount <= 0 {
			continue
		}
		matched := false
		for _, limit := range commercialRelayCatalogLimits(relayUser) {
			if strings.TrimSpace(limit.Model) == model && strings.TrimSpace(limit.Provider) != "" && len(limit.AllowedModels) > 0 {
				matched = true
				break
			}
		}
		if !matched {
			return fmt.Errorf("relay model budget is not configured for %s", model)
		}
	}
	return nil
}

func validateCommercialRelayRequiredModels(summary *types.CommercialSummary, relayUser *commercialRelayUsageUser, managed []*types.CommercialManagedRelayBudget) error {
	for _, model := range commercialRelayRequiredModels(summary, managed) {
		if !commercialRelayCatalogHasExactModel(relayUser, model) {
			return fmt.Errorf("commercial relay model mapping is unavailable for %s", model)
		}
	}
	return nil
}

func commercialRelayRequiredModels(summary *types.CommercialSummary, managed []*types.CommercialManagedRelayBudget) []string {
	required := map[string]bool{}
	legacyManual := map[string]bool{}
	if summary != nil {
		for _, grant := range summary.Grants {
			if grant == nil || grant.AmountCNY <= 0 {
				continue
			}
			model := strings.TrimSpace(grant.Model)
			grantType := strings.ToLower(strings.TrimSpace(grant.GrantType))
			if model != "" && model != "*" && grantType == "manual" && commercialRelayGrantGoverned(summary, grantType) {
				// Retired manual models keep their value in the shared pool without requiring a live route.
				legacyManual[model] = true
				continue
			}
			if model != "" && model != "*" && commercialRelayGrantGoverned(summary, grantType) {
				required[model] = true
			}
		}
		for _, item := range managed {
			if item == nil || summary.TotalsByModel[strings.TrimSpace(item.Model)] <= 0 {
				continue
			}
			model := strings.TrimSpace(item.Model)
			if model != "" && model != "*" && (!legacyManual[model] || required[model]) {
				required[model] = true
			}
		}
	}
	models := make([]string, 0, len(required))
	for model := range required {
		models = append(models, model)
	}
	sort.Slice(models, func(i, j int) bool { return normalizeRelayModelName(models[i]) < normalizeRelayModelName(models[j]) })
	return models
}

func commercialRelayMissingRequiredModels(summary *types.CommercialSummary, relayUser *commercialRelayUsageUser, managed []*types.CommercialManagedRelayBudget) []string {
	missing := []string{}
	for _, model := range commercialRelayRequiredModels(summary, managed) {
		if !commercialRelayCatalogHasModel(relayUser, model) {
			missing = append(missing, model)
		}
	}
	return missing
}

func (s *CommercialRelaySyncer) logMissingRelayModels(uid int64, models []string) {
	if s == nil || len(models) == 0 {
		return
	}
	now := time.Now()
	newWarnings := make([]string, 0, len(models))
	s.catalogWarningMu.Lock()
	for _, model := range models {
		key := normalizeRelayModelName(model)
		if last := s.catalogWarnings[key]; last.IsZero() || now.Sub(last) >= commercialRelayCatalogWarningInterval {
			s.catalogWarnings[key] = now
			newWarnings = append(newWarnings, model)
		}
	}
	s.catalogWarningMu.Unlock()
	if len(newWarnings) > 0 {
		log.Printf(
			"commercial relay model mappings unavailable; isolated_models=%s sample_uid=%d healthy models continue syncing",
			strings.Join(newWarnings, ","), uid,
		)
	}
}

func commercialRelayCatalogHasExactModel(relayUser *commercialRelayUsageUser, model string) bool {
	wanted := normalizeRelayModelName(model)
	if wanted == "" || wanted == "*" || relayUser == nil {
		return false
	}
	for _, limit := range commercialRelayCatalogLimits(relayUser) {
		if strings.TrimSpace(limit.Provider) != "" && len(limit.AllowedModels) > 0 && normalizeRelayModelName(limit.Model) == wanted {
			return true
		}
	}
	return false
}

func commercialRelayCatalogHasModel(relayUser *commercialRelayUsageUser, model string) bool {
	wanted := normalizeRelayModelName(model)
	if wanted == "" || wanted == "*" || relayUser == nil {
		return false
	}
	for _, limit := range commercialRelayCatalogLimits(relayUser) {
		if strings.TrimSpace(limit.Provider) == "" || len(limit.AllowedModels) == 0 {
			continue
		}
		if normalizeRelayModelName(limit.Model) == wanted {
			return true
		}
		for _, allowed := range limit.AllowedModels {
			if normalizeRelayModelName(allowed) == wanted {
				return true
			}
		}
	}
	return false
}

func verifyCommercialRelayUpdates(updates []commercialRelayProviderBudgetUpdate, relayUser *commercialRelayUsageUser) error {
	if relayUser == nil || !relayUser.Configured {
		return fmt.Errorf("relay budget verification failed: relay key is not configured")
	}
	if relayUser.Key != nil && !strings.EqualFold(strings.TrimSpace(relayUser.Key.State), "active") {
		return fmt.Errorf("relay budget verification failed: relay key is not active")
	}
	if strings.TrimSpace(relayUser.GovernanceError) != "" {
		return fmt.Errorf("relay budget verification failed: %s", relayUser.GovernanceError)
	}
	for _, update := range updates {
		matched := false
		for _, limit := range relayUser.Limits.ModelLimits {
			if commercialManagedBudgetKey(limit.Provider, limit.AllowedModels) == commercialManagedBudgetKey(update.Provider, update.AllowedModels) &&
				nearlyEqual(limit.Budget.MaxLimit, update.MaxLimit) &&
				defaultRelayResetDuration(limit.Budget.ResetDuration) == defaultRelayResetDuration(update.ResetDuration) {
				matched = true
				break
			}
		}
		if !matched {
			return fmt.Errorf("relay budget verification failed for provider %s", update.Provider)
		}
	}
	return nil
}

func verifyCommercialRelayModelScopes(expected []commercialRelayModelScope, relayUser *commercialRelayUsageUser) error {
	if relayUser == nil || !relayUser.Configured {
		return fmt.Errorf("relay model scope verification failed: relay key is not configured")
	}
	if !commercialRelayModelScopesMatch(relayUser.Limits.ModelScopes, expected) {
		return fmt.Errorf("relay model scope verification failed")
	}
	return nil
}

func commercialRelayCatalogLimits(relayUser *commercialRelayUsageUser) []commercialRelayModelLimit {
	if relayUser == nil {
		return nil
	}
	if len(relayUser.Limits.AvailableModelLimits) > 0 {
		return relayUser.Limits.AvailableModelLimits
	}
	return relayUser.Limits.ModelLimits
}

func normalizedCommercialModels(models []string) []string {
	seen := map[string]string{}
	for _, model := range models {
		model = strings.TrimSpace(model)
		if model == "" || model == "*" {
			continue
		}
		key := strings.ToLower(model)
		if seen[key] == "" {
			seen[key] = model
		}
	}
	keys := make([]string, 0, len(seen))
	for key := range seen {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	result := make([]string, 0, len(keys))
	for _, key := range keys {
		result = append(result, seen[key])
	}
	return result
}

func commercialRelayModelSetKey(models []string) string {
	normalized := normalizedCommercialModels(models)
	for index := range normalized {
		normalized[index] = strings.ToLower(normalized[index])
	}
	return strings.Join(normalized, "\x00")
}

func commercialRelayModelScopesMatch(actual, expected []commercialRelayModelScope) bool {
	actual = canonicalCommercialRelayModelScopes(actual)
	expected = canonicalCommercialRelayModelScopes(expected)
	if len(actual) != len(expected) {
		return false
	}
	actualByKey := map[string]string{}
	for _, scope := range actual {
		actualByKey[commercialRelayModelSetKey(scope.ManagedModels)] = commercialRelayModelSetKey(scope.AllowedModels)
	}
	for _, scope := range expected {
		if actualByKey[commercialRelayModelSetKey(scope.ManagedModels)] != commercialRelayModelSetKey(scope.AllowedModels) {
			return false
		}
	}
	return true
}

// canonicalCommercialRelayModelScopes mirrors Relay Admin's model-scope
// merge contract. Relay Admin merges requested scopes that share any managed
// model into one scope, retaining non-overlapping managed/allowed models from
// the existing scope. Comparing the raw arrays would therefore report a
// permanent mismatch for valid overlapping provider families (for example a
// Terra/Sol provider alongside a Terra/Sol/Luna provider).
func canonicalCommercialRelayModelScopes(scopes []commercialRelayModelScope) []commercialRelayModelScope {
	canonical := make([]commercialRelayModelScope, 0, len(scopes))
	for _, scope := range scopes {
		managed := normalizedCommercialModels(scope.ManagedModels)
		if len(managed) == 0 {
			continue
		}
		allowed := normalizedCommercialModels(scope.AllowedModels)
		managedSet := map[string]bool{}
		for _, model := range managed {
			managedSet[strings.ToLower(model)] = true
		}
		filteredAllowed := make([]string, 0, len(allowed))
		for _, model := range allowed {
			if managedSet[strings.ToLower(model)] {
				filteredAllowed = append(filteredAllowed, model)
			}
		}
		update := commercialRelayModelScope{ManagedModels: managed, AllowedModels: filteredAllowed}
		merged := false
		for index := range canonical {
			current := canonical[index]
			currentManagedSet := map[string]bool{}
			for _, model := range current.ManagedModels {
				currentManagedSet[strings.ToLower(model)] = true
			}
			intersects := false
			for _, model := range update.ManagedModels {
				if currentManagedSet[strings.ToLower(model)] {
					intersects = true
					break
				}
			}
			if !intersects {
				continue
			}

			mergedManaged := append([]string(nil), update.ManagedModels...)
			updateManagedSet := map[string]bool{}
			for _, model := range update.ManagedModels {
				updateManagedSet[strings.ToLower(model)] = true
			}
			for _, model := range current.ManagedModels {
				if !updateManagedSet[strings.ToLower(model)] {
					mergedManaged = append(mergedManaged, model)
				}
			}
			mergedAllowed := append([]string(nil), update.AllowedModels...)
			mergedAllowedSet := map[string]bool{}
			for _, model := range mergedAllowed {
				mergedAllowedSet[strings.ToLower(model)] = true
			}
			for _, model := range current.AllowedModels {
				key := strings.ToLower(model)
				if updateManagedSet[key] || mergedAllowedSet[key] {
					continue
				}
				mergedAllowed = append(mergedAllowed, model)
				mergedAllowedSet[key] = true
			}
			canonical[index] = commercialRelayModelScope{
				ManagedModels: normalizedCommercialModels(mergedManaged),
				AllowedModels: normalizedCommercialModels(mergedAllowed),
			}
			merged = true
			break
		}
		if !merged {
			canonical = append(canonical, update)
		}
	}
	sort.Slice(canonical, func(i, j int) bool {
		left := commercialRelayModelSetKey(canonical[i].ManagedModels)
		right := commercialRelayModelSetKey(canonical[j].ManagedModels)
		if left == right {
			return commercialRelayModelSetKey(canonical[i].AllowedModels) < commercialRelayModelSetKey(canonical[j].AllowedModels)
		}
		return left < right
	})
	return canonical
}

// creditRelayScopeModels returns the credit-priced models that a spendable
// credit account must keep allowed in its Relay model scopes. Credit-only
// packages have no legacy CNY totals for these models, so without this Relay
// rejects them (for example gpt-6.2-sol) before credit billing can admit them.
func creditRelayScopeModels(ctx context.Context, source interface{}, uid int64, catalog *CommercialModelCatalog) ([]string, error) {
	if uid <= 0 {
		return nil, nil
	}
	reader, ok := source.(ModelCreditEligibilityReader)
	if !ok || reader == nil {
		return nil, nil
	}
	enabled, tier, allowance, err := reader.GetModelCreditEligibility(ctx, uid)
	if err != nil {
		return nil, err
	}
	permission := botModelCreditPermission{known: true, enabled: enabled, tier: tier, allowance: allowance}
	if !permission.spendable() {
		return nil, nil
	}
	models := []string{deepSeekPublicModelID, types.GPT62Sol}
	if catalog != nil {
		creditModels, known, catalogErr := catalog.CreditModels(ctx)
		if catalogErr != nil {
			return nil, catalogErr
		}
		if known {
			models = normalizeCatalogModels(creditModels)
		}
	}
	return models, nil
}

func commercialRelayModelScopes(summary *types.CommercialSummary, relayUser *commercialRelayUsageUser, managed []*types.CommercialManagedRelayBudget, creditAllowed ...string) []commercialRelayModelScope {
	totals := map[string]float64{}
	governed := map[string]bool{}
	if summary != nil {
		for model, amount := range summary.TotalsByModel {
			model = strings.TrimSpace(model)
			if model != "" && model != "*" && amount > 0 {
				totals[strings.ToLower(model)] = amount
			}
		}
		for _, grant := range summary.Grants {
			if grant == nil || grant.AmountCNY <= 0 {
				continue
			}
			grantType := strings.ToLower(strings.TrimSpace(grant.GrantType))
			if commercialRelayGrantGoverned(summary, grantType) {
				governed[strings.ToLower(strings.TrimSpace(grant.Model))] = true
			}
		}
	}
	credit := map[string]bool{}
	for _, model := range creditAllowed {
		model = strings.TrimSpace(model)
		if model == "" || model == "*" {
			continue
		}
		key := strings.ToLower(model)
		credit[key] = true
		governed[key] = true
	}
	for _, item := range managed {
		if item != nil {
			governed[strings.ToLower(strings.TrimSpace(item.Model))] = true
		}
	}

	families := map[string][]string{}
	if relayUser != nil {
		for _, scope := range relayUser.Limits.ModelScopes {
			models := normalizedCommercialModels(scope.ManagedModels)
			if len(models) > 0 {
				families[commercialRelayModelSetKey(models)] = models
				for _, model := range models {
					governed[strings.ToLower(model)] = true
				}
			}
		}
		if commercialRelayHasActivePackage(summary) && commercialRelayCatalogHasExactModel(relayUser, commercialRelayUniversalModel) {
			families[commercialRelayModelSetKey([]string{commercialRelayUniversalModel})] = []string{commercialRelayUniversalModel}
			governed[strings.ToLower(commercialRelayUniversalModel)] = true
		}
		for _, limit := range commercialRelayCatalogLimits(relayUser) {
			models := normalizedCommercialModels(limit.AllowedModels)
			if len(models) == 0 {
				continue
			}
			owned := false
			for _, model := range models {
				if governed[strings.ToLower(model)] {
					owned = true
					break
				}
			}
			if owned {
				families[commercialRelayModelSetKey(models)] = models
			}
		}
	}

	scopes := make([]commercialRelayModelScope, 0, len(families))
	for _, models := range families {
		allowed := make([]string, 0, len(models))
		for _, model := range models {
			if totals[strings.ToLower(model)] > 0 || credit[strings.ToLower(model)] || strings.EqualFold(model, commercialRelayUniversalModel) {
				allowed = append(allowed, model)
			}
		}
		scopes = append(scopes, commercialRelayModelScope{ManagedModels: models, AllowedModels: allowed})
	}
	sort.Slice(scopes, func(i, j int) bool {
		return commercialRelayModelSetKey(scopes[i].ManagedModels) < commercialRelayModelSetKey(scopes[j].ManagedModels)
	})
	return scopes
}

func commercialRelayGovernedGrant(grantType string) bool {
	switch strings.ToLower(strings.TrimSpace(grantType)) {
	case "order", "invite", "trial", "free_trial", "bonus", "free", "legacy", "operator_plan", "adjustment_credit", "adjustment_debit":
		return true
	default:
		return false
	}
}

func commercialRelayGrantGoverned(summary *types.CommercialSummary, grantType string) bool {
	if commercialRelayGovernedGrant(grantType) {
		return true
	}
	if !strings.EqualFold(strings.TrimSpace(grantType), "manual") || summary == nil {
		return false
	}
	for _, entitlement := range summary.Entitlements {
		if entitlement != nil && strings.EqualFold(strings.TrimSpace(entitlement.State), "active") &&
			strings.EqualFold(strings.TrimSpace(entitlement.Source), commercialRelayBaselineProfileLegacy) {
			return true
		}
	}
	return false
}

func commercialRelayScopedAllowedModels(models []string, totals map[string]float64) []string {
	allowed := []string{}
	for _, model := range normalizedCommercialModels(models) {
		if totals[strings.ToLower(model)] > 0 || strings.EqualFold(model, commercialRelayUniversalModel) {
			allowed = append(allowed, model)
		}
	}
	return allowed
}

func commercialRelayHasActivePackage(summary *types.CommercialSummary) bool {
	if summary == nil {
		return false
	}
	if summary.CurrentEntitlement != nil && strings.EqualFold(strings.TrimSpace(summary.CurrentEntitlement.State), "active") {
		return true
	}
	for _, entitlement := range summary.Entitlements {
		if entitlement != nil && strings.EqualFold(strings.TrimSpace(entitlement.State), "active") {
			return true
		}
	}
	return false
}

func commercialRelayScopeOwnsModels(scopes []commercialRelayModelScope, models []string) bool {
	wanted := map[string]bool{}
	for _, model := range models {
		wanted[strings.ToLower(strings.TrimSpace(model))] = true
	}
	for _, scope := range scopes {
		for _, model := range scope.ManagedModels {
			if wanted[strings.ToLower(strings.TrimSpace(model))] {
				return true
			}
		}
	}
	return false
}

func commercialRelayManagedPlan(uid int64, summary *types.CommercialSummary, relayUser *commercialRelayUsageUser, managed []*types.CommercialManagedRelayBudget) ([]commercialRelayProviderBudgetUpdate, []*types.CommercialManagedRelayBudget) {
	return commercialRelayManagedPlanForMode(uid, summary, relayUser, managed, false)
}

func commercialRelaySharedManagedPlan(uid int64, summary *types.CommercialSummary, relayUser *commercialRelayUsageUser, managed []*types.CommercialManagedRelayBudget) ([]commercialRelayProviderBudgetUpdate, []*types.CommercialManagedRelayBudget) {
	return commercialRelayManagedPlanForMode(uid, summary, relayUser, managed, true)
}

func commercialRelayManagedPlanForMode(uid int64, summary *types.CommercialSummary, relayUser *commercialRelayUsageUser, managed []*types.CommercialManagedRelayBudget, shared bool) ([]commercialRelayProviderBudgetUpdate, []*types.CommercialManagedRelayBudget) {
	totals := map[string]float64{}
	normalizedTotals := map[string]float64{}
	if summary != nil {
		for model, amount := range summary.TotalsByModel {
			model = strings.TrimSpace(model)
			if model != "" && model != "*" && amount > 0 {
				totals[model] = amount
				normalizedTotals[strings.ToLower(model)] = amount
			}
		}
	}
	relayByModel := map[string][]commercialRelayModelLimit{}
	if relayUser != nil {
		for _, limit := range commercialRelayCatalogLimits(relayUser) {
			model := strings.TrimSpace(limit.Model)
			if model != "" && model != "*" && limit.Provider != "" && len(limit.AllowedModels) > 0 {
				relayByModel[normalizeRelayModelName(model)] = append(relayByModel[normalizeRelayModelName(model)], limit)
			}
		}
	}
	currentByKey := map[string]commercialRelayModelLimit{}
	if relayUser != nil {
		for _, limit := range relayUser.Limits.ModelLimits {
			currentByKey[commercialManagedBudgetKey(limit.Provider, limit.AllowedModels)] = limit
		}
	}
	modelScopes := commercialRelayModelScopes(summary, relayUser, managed)
	updatesByKey := map[string]commercialRelayProviderBudgetUpdate{}
	nextByKey := map[string]*types.CommercialManagedRelayBudget{}
	configByKey := map[string]*types.CommercialManagedRelayBudget{}
	desiredByKey := map[string]float64{}
	sharedLimit := commercialRelaySharedLimit(summary)
	for model, amount := range totals {
		candidateByKey := map[string]*types.CommercialManagedRelayBudget{}
		if strings.EqualFold(model, commercialRelayUniversalModel) && !commercialRelayCatalogHasExactModel(relayUser, model) {
			continue
		}
		for _, limit := range relayByModel[normalizeRelayModelName(model)] {
			allowedModels := commercialRelayScopedAllowedModels(limit.AllowedModels, normalizedTotals)
			if len(allowedModels) == 0 {
				continue
			}
			key := commercialManagedBudgetKey(limit.Provider, allowedModels)
			if candidateByKey[key] == nil {
				candidateByKey[key] = &types.CommercialManagedRelayBudget{
					UID: uid, Model: model, Provider: limit.Provider, AllowedModels: append([]string(nil), allowedModels...),
					ResetDuration: defaultRelayResetDuration(limit.Budget.ResetDuration),
				}
			}
		}
		for _, item := range candidateByKey {
			key := commercialManagedBudgetKey(item.Provider, item.AllowedModels)
			configByKey[key] = item
			if shared {
				desiredByKey[key] = sharedLimit
			} else {
				desiredByKey[key] += amount
			}
			nextByKey[model+"\x00"+key] = &types.CommercialManagedRelayBudget{
				UID: uid, Model: model, Provider: item.Provider, AllowedModels: append([]string(nil), item.AllowedModels...),
				ResetDuration: defaultRelayResetDuration(item.ResetDuration),
			}
		}
	}
	if shared && commercialRelayHasActivePackage(summary) && commercialRelayCatalogHasExactModel(relayUser, commercialRelayUniversalModel) {
		for _, limit := range commercialRelayCatalogLimits(relayUser) {
			if !strings.EqualFold(strings.TrimSpace(limit.Model), commercialRelayUniversalModel) || strings.TrimSpace(limit.Provider) == "" || len(limit.AllowedModels) == 0 {
				continue
			}
			allowedModels := []string{commercialRelayUniversalModel}
			key := commercialManagedBudgetKey(limit.Provider, allowedModels)
			configByKey[key] = &types.CommercialManagedRelayBudget{
				UID: uid, Model: commercialRelayUniversalModel, Provider: limit.Provider,
				AllowedModels: allowedModels, ResetDuration: defaultRelayResetDuration(limit.Budget.ResetDuration),
			}
			desiredByKey[key] = sharedLimit
			nextByKey[commercialRelayUniversalModel+"\x00"+key] = configByKey[key]
			break
		}
	}
	for key, amount := range desiredByKey {
		item := configByKey[key]
		resetDuration := defaultRelayResetDuration(item.ResetDuration)
		for associationKey, managedItem := range nextByKey {
			if strings.HasSuffix(associationKey, "\x00"+key) {
				managedItem.MaxLimit = amount
				managedItem.ResetDuration = resetDuration
			}
		}
		current, found := currentByKey[key]
		if !found || !nearlyEqual(current.Budget.MaxLimit, amount) || defaultRelayResetDuration(current.Budget.ResetDuration) != resetDuration {
			updatesByKey[key] = commercialRelayProviderBudgetUpdate{
				Provider: item.Provider, AllowedModels: append([]string(nil), item.AllowedModels...),
				MaxLimit: amount, ResetDuration: resetDuration,
			}
		}
	}
	for _, item := range managed {
		if item == nil {
			continue
		}
		key := commercialManagedBudgetKey(item.Provider, item.AllowedModels)
		if desiredByKey[key] > 0 {
			continue
		}
		if commercialRelayScopeOwnsModels(modelScopes, item.AllowedModels) {
			continue
		}
		current, found := currentByKey[key]
		if !found {
			continue
		}
		resetDuration := defaultRelayResetDuration(item.ResetDuration)
		nextByKey[item.Model+"\x00"+key] = &types.CommercialManagedRelayBudget{
			UID: uid, Model: item.Model, Provider: item.Provider, AllowedModels: append([]string(nil), item.AllowedModels...),
			MaxLimit: commercialRelayBlockedLimit, ResetDuration: resetDuration,
		}
		if !nearlyEqual(current.Budget.MaxLimit, commercialRelayBlockedLimit) || defaultRelayResetDuration(current.Budget.ResetDuration) != resetDuration {
			updatesByKey[key] = commercialRelayProviderBudgetUpdate{
				Provider: item.Provider, AllowedModels: append([]string(nil), item.AllowedModels...),
				MaxLimit: commercialRelayBlockedLimit, ResetDuration: resetDuration,
			}
		}
	}

	updates := make([]commercialRelayProviderBudgetUpdate, 0, len(updatesByKey))
	for _, item := range updatesByKey {
		updates = append(updates, item)
	}
	sort.Slice(updates, func(i, j int) bool {
		return commercialManagedBudgetKey(updates[i].Provider, updates[i].AllowedModels) < commercialManagedBudgetKey(updates[j].Provider, updates[j].AllowedModels)
	})
	nextManaged := make([]*types.CommercialManagedRelayBudget, 0, len(nextByKey))
	for _, item := range nextByKey {
		nextManaged = append(nextManaged, item)
	}
	sort.Slice(nextManaged, func(i, j int) bool {
		if nextManaged[i].Model != nextManaged[j].Model {
			return nextManaged[i].Model < nextManaged[j].Model
		}
		return commercialManagedBudgetKey(nextManaged[i].Provider, nextManaged[i].AllowedModels) < commercialManagedBudgetKey(nextManaged[j].Provider, nextManaged[j].AllowedModels)
	})
	return updates, nextManaged
}

func commercialRelaySharedLimit(summary *types.CommercialSummary) float64 {
	total := 0.0
	if summary != nil {
		total = summary.TotalCNY
		if total <= 0 {
			for _, amount := range summary.TotalsByModel {
				if amount > 0 {
					total += amount
				}
			}
		}
	}
	if total <= 0 {
		return commercialRelayBlockedLimit
	}
	return total
}

func commercialRelayUsageWindowStart(summary *types.CommercialSummary) string {
	var earliestPackage time.Time
	var earliestBaseline time.Time
	if summary != nil {
		for _, entitlement := range summary.Entitlements {
			if entitlement == nil || !strings.EqualFold(strings.TrimSpace(entitlement.State), "active") || entitlement.StartsAt.IsZero() {
				continue
			}
			source := strings.ToLower(strings.TrimSpace(entitlement.Source))
			if source == commercialRelayBaselineProfileFree || source == commercialRelayBaselineProfileLegacy {
				if earliestBaseline.IsZero() || entitlement.StartsAt.Before(earliestBaseline) {
					earliestBaseline = entitlement.StartsAt
				}
				continue
			}
			if earliestPackage.IsZero() || entitlement.StartsAt.Before(earliestPackage) {
				earliestPackage = entitlement.StartsAt
			}
		}
	}
	earliest := earliestPackage
	if earliest.IsZero() {
		earliest = earliestBaseline
	}
	if earliest.IsZero() {
		return ""
	}
	return earliest.UTC().Format(time.RFC3339)
}

func commercialRelayUsageWindowStartForSync(summary *types.CommercialSummary, relayUser *commercialRelayUsageUser) string {
	desired := commercialRelayUsageWindowStart(summary)
	if desired == "" || relayUser == nil || strings.TrimSpace(relayUser.UsageWindowStart) == "" {
		return desired
	}
	desiredTime, desiredOK := parseCommercialRelayTime(desired)
	currentTime, currentOK := parseCommercialRelayTime(relayUser.UsageWindowStart)
	if desiredOK && currentOK && currentTime.After(desiredTime) {
		return relayUser.UsageWindowStart
	}
	return desired
}

func sameCommercialRelayTimestamp(left, right string) bool {
	if strings.TrimSpace(left) == "" || strings.TrimSpace(right) == "" {
		return strings.TrimSpace(left) == strings.TrimSpace(right)
	}
	leftTime, leftOK := parseCommercialRelayTime(left)
	rightTime, rightOK := parseCommercialRelayTime(right)
	return leftOK && rightOK && leftTime.Truncate(time.Second).Equal(rightTime.Truncate(time.Second))
}

func verifyCommercialRelaySharedPolicy(limit float64, usageWindowStart string, relayUser *commercialRelayUsageUser) error {
	if relayUser == nil || !relayUser.Configured {
		return fmt.Errorf("relay shared quota verification failed: relay key is not configured")
	}
	if !nearlyEqual(relayUser.Limits.MonthlyBudget.MaxLimit, limit) ||
		defaultRelayResetDuration(relayUser.Limits.MonthlyBudget.ResetDuration) != "1M" {
		return fmt.Errorf("relay shared quota verification failed: monthly budget mismatch")
	}
	if !sameCommercialRelayTimestamp(relayUser.UsageWindowStart, usageWindowStart) {
		return fmt.Errorf("relay shared quota verification failed: usage window mismatch")
	}
	return nil
}

func findCommercialRelayLimit(limits []commercialRelayModelLimit, provider string, allowedModels []string) (commercialRelayModelLimit, bool) {
	key := commercialManagedBudgetKey(provider, allowedModels)
	for _, limit := range limits {
		if commercialManagedBudgetKey(limit.Provider, limit.AllowedModels) == key {
			return limit, true
		}
	}
	return commercialRelayModelLimit{}, false
}

func commercialManagedBudgetKey(provider string, allowedModels []string) string {
	seen := map[string]struct{}{}
	models := make([]string, 0, len(allowedModels))
	for _, value := range allowedModels {
		model := commercialRelayCanonicalModelName(value)
		if model == "" {
			continue
		}
		if _, ok := seen[strings.ToLower(model)]; ok {
			continue
		}
		seen[strings.ToLower(model)] = struct{}{}
		models = append(models, model)
	}
	sort.Strings(models)
	return strings.TrimSpace(provider) + "\x00" + strings.Join(models, "\x00")
}

// commercialRelayCanonicalModelName keeps provider-config budget identity
// aligned with relay-admin.  The vision endpoint is an internal capability of
// the public DeepSeek V4 model, so relay-admin may persist both names while
// CatsCompany sends updates for the public name only.  Comparing raw model
// arrays would make the post-write verification fail forever for that alias.
func commercialRelayCanonicalModelName(value string) string {
	model := strings.TrimSpace(value)
	if strings.EqualFold(model, "deepseek-v4-flash-vision-exp") {
		return "deepseek-v4-flash"
	}
	return model
}
