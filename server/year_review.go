package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const (
	defaultYearReviewYear    = 2026
	minYearReviewYear        = 2026
	maxYearReviewYear        = 2035
	defaultYearReviewTimeout = 30 * time.Second
	defaultYearReviewTTL     = 5 * time.Minute
	maxYearReviewHighlights  = 5
)

var yearReviewCST = time.FixedZone("CST", 8*3600)

type yearReviewCacheKey struct {
	uid  int64
	year int
}

type yearReviewCacheEntry struct {
	summary   types.YearReview
	expiresAt time.Time
}

type yearReviewFlight struct {
	done    chan struct{}
	summary types.YearReview
	err     error
}

// YearReviewHandler serves authenticated human users their annual work summary.
type YearReviewHandler struct {
	db          store.Store
	snapshotDir string
	timeout     time.Duration
	cacheTTL    time.Duration
	now         func() time.Time

	cacheMu sync.RWMutex
	cache   map[yearReviewCacheKey]yearReviewCacheEntry

	flightMu sync.Mutex
	flights  map[yearReviewCacheKey]*yearReviewFlight
}

// NewYearReviewHandler creates a YearReviewHandler backed by db.
func NewYearReviewHandler(db store.Store) *YearReviewHandler {
	return &YearReviewHandler{
		db:       db,
		timeout:  defaultYearReviewTimeout,
		cacheTTL: defaultYearReviewTTL,
		now:      time.Now,
		cache:    make(map[yearReviewCacheKey]yearReviewCacheEntry),
		flights:  make(map[yearReviewCacheKey]*yearReviewFlight),
	}
}

// NewYearReviewHandlerFromEnv configures optional offline snapshot serving via
// CATSCO_YEAR_REVIEW_SNAPSHOT_DIR while falling back to indexed live aggregation.
func NewYearReviewHandlerFromEnv(db store.Store) *YearReviewHandler {
	h := NewYearReviewHandler(db)
	h.SetSnapshotDir(os.Getenv("CATSCO_YEAR_REVIEW_SNAPSHOT_DIR"))
	return h
}

// SetSnapshotDir sets an optional directory containing precomputed <year>/<uid>.json snapshots.
func (h *YearReviewHandler) SetSnapshotDir(dir string) {
	if h == nil {
		return
	}
	h.snapshotDir = strings.TrimSpace(dir)
}

func writeYearReviewJSON(w http.ResponseWriter, status int, data interface{}) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

// HandleMyYearReview serves GET /api/me/year-review?year=2026.
func (h *YearReviewHandler) HandleMyYearReview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeYearReviewJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeYearReviewJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if h == nil || h.db == nil {
		writeYearReviewJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "year review unavailable"})
		return
	}

	year := defaultYearReviewYear
	if rawYear := strings.TrimSpace(r.URL.Query().Get("year")); rawYear != "" {
		parsed, err := strconv.Atoi(rawYear)
		if err != nil || parsed < minYearReviewYear || parsed > maxYearReviewYear {
			writeYearReviewJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid year"})
			return
		}
		year = parsed
	}

	user, err := h.db.GetUser(uid)
	if err != nil {
		log.Printf("year review: GetUser failed uid=%d year=%d: %v", uid, year, err)
		writeYearReviewJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load user"})
		return
	}
	if user == nil {
		writeYearReviewJSON(w, http.StatusNotFound, map[string]string{"error": "user not found"})
		return
	}
	if user.AccountType != "" && user.AccountType != types.AccountHuman {
		writeYearReviewJSON(w, http.StatusForbidden, map[string]string{"error": "year review is available for human accounts only"})
		return
	}

	if snap, ok := h.readSnapshot(uid, year); ok {
		writeYearReviewJSON(w, http.StatusOK, snap)
		return
	}

	now := time.Now()
	if h.now != nil {
		now = h.now()
	}

	key := yearReviewCacheKey{uid: uid, year: year}
	if cached, ok := h.getCached(key, now); ok {
		writeYearReviewJSON(w, http.StatusOK, cached)
		return
	}

	reviewStore, ok := h.db.(store.YearReviewStore)
	if !ok {
		writeYearReviewJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "year review store unavailable"})
		return
	}

	summary, err := h.loadOrCoalesce(r.Context(), reviewStore, user, year, now)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		writeYearReviewJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load year review"})
		return
	}
	writeYearReviewJSON(w, http.StatusOK, summary)
}

func (h *YearReviewHandler) loadOrCoalesce(
	reqCtx context.Context,
	reviewStore store.YearReviewStore,
	user *types.User,
	year int,
	now time.Time,
) (types.YearReview, error) {
	key := yearReviewCacheKey{uid: user.ID, year: year}
	if cached, ok := h.getCached(key, now); ok {
		return cached, nil
	}

	h.flightMu.Lock()
	if cached, ok := h.getCached(key, now); ok {
		h.flightMu.Unlock()
		return cached, nil
	}
	if existing, ok := h.flights[key]; ok {
		h.flightMu.Unlock()
		select {
		case <-existing.done:
			return existing.summary, existing.err
		case <-reqCtx.Done():
			return types.YearReview{}, reqCtx.Err()
		}
	}
	flight := &yearReviewFlight{done: make(chan struct{})}
	h.flights[key] = flight
	h.flightMu.Unlock()

	go func() {
		loadStart := time.Now()
		start := time.Date(year, time.January, 1, 0, 0, 0, 0, yearReviewCST).UTC()
		end := time.Date(year+1, time.January, 1, 0, 0, 0, 0, yearReviewCST).UTC()

		ctx, cancel := context.WithTimeout(context.Background(), h.timeout)
		defer cancel()

		acc := newYearReviewAccumulator(user.ID, year)
		facts, err := reviewStore.LoadYearReviewFacts(ctx, user.ID, start, end, acc.VisitStreamedMessage)
		if err != nil {
			log.Printf(
				"year review: LoadYearReviewFacts failed uid=%d year=%d elapsed=%s: %v",
				user.ID, year, time.Since(loadStart).Round(time.Millisecond), err,
			)
			flight.err = err
		} else {
			summary := acc.Finalize(user, facts, now)
			h.putCached(key, summary, now)
			flight.summary = summary
		}

		h.flightMu.Lock()
		delete(h.flights, key)
		close(flight.done)
		h.flightMu.Unlock()
	}()

	select {
	case <-flight.done:
		return flight.summary, flight.err
	case <-reqCtx.Done():
		return types.YearReview{}, reqCtx.Err()
	}
}

func (h *YearReviewHandler) readSnapshot(uid int64, year int) (types.YearReview, bool) {
	if h == nil || h.snapshotDir == "" || uid <= 0 {
		return types.YearReview{}, false
	}
	cleanBase := filepath.Clean(h.snapshotDir)
	target := filepath.Join(cleanBase, strconv.Itoa(year), fmt.Sprintf("%d.json", uid))
	rel, err := filepath.Rel(cleanBase, target)
	if err != nil || strings.HasPrefix(rel, "..") {
		return types.YearReview{}, false
	}
	raw, err := os.ReadFile(target)
	if err != nil || len(raw) == 0 || len(raw) > (2<<20) {
		return types.YearReview{}, false
	}
	var snap types.YearReview
	if err := json.Unmarshal(raw, &snap); err != nil || snap.Year != year {
		return types.YearReview{}, false
	}
	if snap.MonthlyActiveDays == nil {
		snap.MonthlyActiveDays = make([]int, 12)
	}
	if snap.MonthlyTurns == nil {
		snap.MonthlyTurns = make([]int, 12)
	}
	if len(snap.DailyTurns) > 0 && snap.ActiveDays > 0 {
		hasNonZeroDay := false
		for _, v := range snap.DailyTurns {
			if v > 0 {
				hasNonZeroDay = true
				break
			}
		}
		if !hasNonZeroDay {
			snap.DailyTurns = nil
		}
	}
	if snap.Chapters == nil {
		snap.Chapters = []string{}
	}
	return snap, true
}

func (h *YearReviewHandler) getCached(key yearReviewCacheKey, now time.Time) (types.YearReview, bool) {
	if h == nil || h.cacheTTL <= 0 {
		return types.YearReview{}, false
	}
	h.cacheMu.RLock()
	entry, ok := h.cache[key]
	h.cacheMu.RUnlock()
	if !ok || !now.Before(entry.expiresAt) {
		return types.YearReview{}, false
	}
	return entry.summary, true
}

func (h *YearReviewHandler) putCached(key yearReviewCacheKey, summary types.YearReview, now time.Time) {
	if h == nil || h.cacheTTL <= 0 {
		return
	}
	h.cacheMu.Lock()
	if len(h.cache) >= 2048 {
		for k, v := range h.cache {
			if !now.Before(v.expiresAt) {
				delete(h.cache, k)
			}
		}
	}
	h.cache[key] = yearReviewCacheEntry{
		summary:   summary,
		expiresAt: now.Add(h.cacheTTL),
	}
	h.cacheMu.Unlock()
}

const maxTrackedPrivateTopics = 2048

type yearDayBitset [6]uint64

func (b *yearDayBitset) set(dayIdx int) {
	if dayIdx < 0 || dayIdx >= 366 {
		return
	}
	b[dayIdx/64] |= 1 << (uint(dayIdx) % 64)
}

func (b *yearDayBitset) merge(other yearDayBitset) {
	for i := range b {
		b[i] |= other[i]
	}
}

func (b yearDayBitset) days(limit int) []int {
	var out []int
	for wordIdx, word := range b {
		if word == 0 {
			continue
		}
		base := wordIdx * 64
		for bit := 0; bit < 64; bit++ {
			d := base + bit
			if d >= limit {
				return out
			}
			if word&(1<<uint(bit)) != 0 {
				out = append(out, d)
			}
		}
	}
	return out
}

type privateTopicActivity struct {
	days     yearDayBitset
	monthly  [12]int
	count    int
	firstDay int
	lastDay  int
}

func daysInYearReviewYear(year int) int {
	return time.Date(year, time.December, 31, 0, 0, 0, 0, yearReviewCST).YearDay()
}

func formatDayOfYearISO(year, dayIdx int) string {
	t := time.Date(year, time.January, 1+dayIdx, 0, 0, 0, 0, yearReviewCST)
	return t.Format("2006-01-02")
}

func formatDayOfYearMMDD(year, dayIdx int) string {
	t := time.Date(year, time.January, 1+dayIdx, 0, 0, 0, 0, yearReviewCST)
	return t.Format("01/02")
}

type yearReviewAccumulator struct {
	uid                   int64
	year                  int
	numDays               int
	activeDaySet          map[string]time.Time
	lateNightDaySet       map[string]bool
	monthlyDaySets        []map[string]bool
	monthlyTurns          []int
	actorDailyTurns       []int
	botDailyTurns         []int
	windowCounts          []int
	partnerTurns          map[int64]int
	partnerMonthly        map[int64]*[12]int
	partnerToolCalls      map[int64]int
	toolMonthly           [6][12]int
	privateTopicTopics    map[string]*privateTopicActivity
	privateTaskTopicsSeen map[string]bool
	userMessages          int
	partnerReplies        int
	filesCount            int
	imagesCount           int
	voiceCount            int
	annotatedReviews      int
	execStats             types.YearReviewExecution
}

func newYearReviewAccumulator(uid int64, year int) *yearReviewAccumulator {
	monthlyDaySets := make([]map[string]bool, 12)
	for i := range monthlyDaySets {
		monthlyDaySets[i] = make(map[string]bool)
	}
	numDays := daysInYearReviewYear(year)
	return &yearReviewAccumulator{
		uid:                   uid,
		year:                  year,
		numDays:               numDays,
		activeDaySet:          make(map[string]time.Time),
		lateNightDaySet:       make(map[string]bool),
		monthlyDaySets:        monthlyDaySets,
		monthlyTurns:          make([]int, 12),
		actorDailyTurns:       make([]int, numDays),
		botDailyTurns:         make([]int, numDays),
		windowCounts:          make([]int, 5), // 0:清晨 05-09, 1:上午 09-12, 2:午后 12-18, 3:夜晚 18-23, 4:深夜 23-05
		partnerTurns:          make(map[int64]int),
		partnerMonthly:        make(map[int64]*[12]int),
		partnerToolCalls:      make(map[int64]int),
		privateTopicTopics:    make(map[string]*privateTopicActivity),
		privateTaskTopicsSeen: make(map[string]bool),
	}
}

func (a *yearReviewAccumulator) recordPrivateTopicTurn(topicID string, monthIdx, dayIdx int) {
	if topicID == "" || monthIdx < 0 || monthIdx >= 12 || dayIdx < 0 || dayIdx >= a.numDays {
		return
	}
	stat, exists := a.privateTopicTopics[topicID]
	if !exists {
		if len(a.privateTopicTopics) >= maxTrackedPrivateTopics {
			return
		}
		stat = &privateTopicActivity{
			firstDay: dayIdx,
			lastDay:  dayIdx,
		}
		a.privateTopicTopics[topicID] = stat
	}
	stat.days.set(dayIdx)
	stat.monthly[monthIdx]++
	stat.count++
	if dayIdx < stat.firstDay {
		stat.firstDay = dayIdx
	}
	if dayIdx > stat.lastDay {
		stat.lastDay = dayIdx
	}
}

func (a *yearReviewAccumulator) VisitStreamedMessage(m store.YearReviewMessageFact) {
	a.ingestMessage(m, nil, nil)
}

func (a *yearReviewAccumulator) ingestMessage(
	m store.YearReviewMessageFact,
	actorSet map[int64]bool,
	userMsgIDs map[int64]bool,
) {
	localTime := m.CreatedAt.In(yearReviewCST)
	if localTime.Year() != a.year {
		return
	}
	monthIdx := int(localTime.Month()) - 1
	dayIdx := localTime.YearDay() - 1
	dayKey := localTime.Format("2006-01-02")
	blocks := parseYearReviewContentBlocks(m.ContentBlocks)

	isActor := m.IsActorSender || m.FromUID == a.uid || (actorSet != nil && actorSet[m.FromUID])
	if isActor {
		if !isVisibleYearReviewTurn(m.MsgType, m.Content, blocks) {
			return
		}
		a.userMessages++
		a.activeDaySet[dayKey] = time.Date(localTime.Year(), localTime.Month(), localTime.Day(), 0, 0, 0, 0, yearReviewCST)
		a.monthlyDaySets[monthIdx][dayKey] = true
		a.monthlyTurns[monthIdx]++
		if dayIdx >= 0 && dayIdx < a.numDays {
			a.actorDailyTurns[dayIdx]++
		}
		if m.IsPrivateTask && m.TopicID != "" {
			a.privateTaskTopicsSeen[m.TopicID] = true
			a.recordPrivateTopicTurn(m.TopicID, monthIdx, dayIdx)
		}

		hour := localTime.Hour()
		a.windowCounts[timeWindowIndex(hour)]++
		if hour == 23 || hour < 5 {
			a.lateNightDaySet[dayKey] = true
		}

		switch m.MsgType {
		case "file":
			a.filesCount++
		case "image":
			a.imagesCount++
		case "voice":
			a.voiceCount++
		}
		if m.HasAnnotations || messageHasAnnotations(m.Metadata) {
			a.annotatedReviews++
		}
		return
	}

	if !m.IsBotSender {
		// Another human in a shared group: strictly excluded.
		return
	}
	attributedToUser := m.IsPrivateTask || m.DirectReplyToActor || (m.ReplyTo > 0 && userMsgIDs != nil && userMsgIDs[m.ReplyTo])
	if !attributedToUser {
		return
	}

	// Tool blocks on internal runtime rows still represent work executed for this user,
	// whereas only user-visible replies count toward reply, monthly, and partner turn metrics.
	// Historical remote target calls are counted without overriding current active device authorizations.
	if addedTools := accumulateToolExecutionBlocks(&a.execStats, &a.toolMonthly, monthIdx, blocks); addedTools > 0 && m.FromUID > 0 {
		a.partnerToolCalls[m.FromUID] += addedTools
	}
	if !isVisibleYearReviewTurn(m.MsgType, m.Content, blocks) {
		return
	}

	a.partnerReplies++
	a.monthlyTurns[monthIdx]++
	if dayIdx >= 0 && dayIdx < a.numDays {
		a.botDailyTurns[dayIdx]++
	}
	a.partnerTurns[m.FromUID]++
	pm, ok := a.partnerMonthly[m.FromUID]
	if !ok {
		pm = &[12]int{}
		a.partnerMonthly[m.FromUID] = pm
	}
	pm[monthIdx]++
	if m.IsPrivateTask && m.TopicID != "" {
		a.privateTaskTopicsSeen[m.TopicID] = true
		a.recordPrivateTopicTurn(m.TopicID, monthIdx, dayIdx)
	}

	switch m.MsgType {
	case "file":
		a.filesCount++
	case "image":
		a.imagesCount++
	}
}

func (a *yearReviewAccumulator) Finalize(user *types.User, raw *store.YearReviewRawFacts, now time.Time) types.YearReview {
	if raw == nil {
		raw = &store.YearReviewRawFacts{}
	}
	displayName := strings.TrimSpace(user.DisplayName)
	if displayName == "" {
		displayName = strings.TrimSpace(user.Username)
	}

	joinedCST := user.CreatedAt.In(yearReviewCST)
	if user.CreatedAt.IsZero() {
		joinedCST = now.In(yearReviewCST)
	}
	companionDays := computeCompanionDays(joinedCST, a.year, now.In(yearReviewCST))

	if len(raw.Messages) > 0 {
		actorSet := map[int64]bool{user.ID: true}
		for _, linked := range raw.LinkedActorUIDs {
			if linked > 0 {
				actorSet[linked] = true
			}
		}
		userMsgIDs := make(map[int64]bool, len(raw.Messages))
		for _, m := range raw.Messages {
			if (m.IsActorSender || actorSet[m.FromUID]) && m.ID > 0 {
				userMsgIDs[m.ID] = true
			}
		}
		for _, m := range raw.Messages {
			a.ingestMessage(m, actorSet, userMsgIDs)
		}
	}

	// AuthorizedDevices reflects currently valid authorized device bindings/selections only;
	// historical tool_use targets never reinstate revoked devices.
	deviceSet := make(map[string]bool, len(raw.AuthorizedDeviceID))
	for _, dev := range raw.AuthorizedDeviceID {
		if trimmed := strings.TrimSpace(dev); trimmed != "" {
			deviceSet[trimmed] = true
		}
	}
	a.execStats.AuthorizedDevices = len(deviceSet)

	monthlyActiveDays := make([]int, 12)
	busiestMonth := 0
	busiestScore := 0
	for i := 0; i < 12; i++ {
		monthlyActiveDays[i] = len(a.monthlyDaySets[i])
		score := monthlyActiveDays[i]*1000 + a.monthlyTurns[i]
		if score > busiestScore {
			busiestScore = score
			busiestMonth = i + 1
		}
	}

	longestStreak, firstActiveDate, lastActiveDate, streakStartDate, streakEndDate := computeLongestStreakBounds(a.activeDaySet)
	dailyTurns := make([]int, a.numDays)
	for d := 0; d < a.numDays; d++ {
		if a.actorDailyTurns[d] > 0 {
			dailyTurns[d] = a.actorDailyTurns[d] + a.botDailyTurns[d]
		}
	}
	partnerSeries := buildPartnerSeries(a.partnerTurns, a.partnerMonthly, raw.OwnedBots, raw.PartnerBots)
	toolSeries := buildToolSeries(&a.toolMonthly)
	projectSeries, revisit, journey, crossMonthLinks := buildPrivateStoryEvidence(
		a.year,
		a.numDays,
		a.privateTopicTopics,
		raw.PrivateTopicTitles,
		raw.PrivateTopicProjects,
	)

	peakWindow := selectPeakWindow(a.windowCounts, a.userMessages)
	topPartner := selectTopPartner(a.partnerTurns, raw.OwnedBots, raw.PartnerBots)

	projectNames := uniqueBoundedStrings(raw.ProjectNames, maxYearReviewHighlights)
	projectsCount := raw.ProjectsCount
	if len(projectNames) > projectsCount {
		projectsCount = len(projectNames)
	}
	taskHighlights := uniqueBoundedStrings(raw.PrivateTaskTitles, maxYearReviewHighlights)
	privateTasksCount := raw.PrivateTasksCount
	if len(a.privateTaskTopicsSeen) > privateTasksCount {
		privateTasksCount = len(a.privateTaskTopicsSeen)
	}

	wikiTitles := uniqueBoundedStrings(raw.WikiTitles, 4)
	wikiCount := raw.WikiCount
	if len(wikiTitles) > wikiCount {
		wikiCount = len(wikiTitles)
	}

	channels := normalizeChannelLabels(raw.ConnectedChannels)

	deliverables := types.YearReviewDeliverables{
		FilesCount:        a.filesCount,
		ImagesCount:       a.imagesCount,
		VoiceCount:        a.voiceCount,
		OfficeRevisions:   raw.OfficeRevisions,
		AnnotatedReviews:  a.annotatedReviews,
		ArtifactTagsCount: raw.ArtifactTagsCount,
		ProjectsCount:     projectsCount,
		ProjectNames:      projectNames,
		TaskHighlights:    taskHighlights,
	}
	memory := types.YearReviewMemory{
		WikiCount:  wikiCount,
		WikiTitles: wikiTitles,
	}
	evolution := types.YearReviewEvolution{
		OwnedBotsCount:    len(raw.OwnedBots),
		SkillEvolutions:   raw.SkillEvolutions,
		SkillPublications: raw.SkillPublications,
	}

	totalTurns := a.userMessages + a.partnerReplies
	isFull := len(a.activeDaySet) >= 3 || totalTurns >= 10
	mode := "starter"
	if isFull {
		mode = "full"
	}

	singlePartnerTools := topPartner != nil && a.execStats.TotalToolCalls > 0 && a.partnerToolCalls[topPartner.UID] == a.execStats.TotalToolCalls
	chapters := buildAdaptiveChapters(mode, len(a.activeDaySet), a.userMessages, a.execStats, len(channels), deliverables, memory, evolution, raw.CollaborativeGroups)
	archetype, partnerNote := deriveArchetypeAndNote(mode, displayName, companionDays, len(a.activeDaySet), topPartner, singlePartnerTools, a.execStats, deliverables, memory, evolution, channels)

	return types.YearReview{
		Year:                a.year,
		Mode:                mode,
		GeneratedAt:         now.UTC().Format(time.RFC3339),
		DisplayName:         displayName,
		AvatarURL:           user.AvatarURL,
		JoinedAt:            joinedCST.Format("2006-01-02"),
		CompanionDays:       companionDays,
		ActiveDays:          len(a.activeDaySet),
		LongestStreakDays:   longestStreak,
		LateNightDays:       len(a.lateNightDaySet),
		UserMessages:        a.userMessages,
		PartnerReplies:      a.partnerReplies,
		PrivateTasksCount:   privateTasksCount,
		CollaborativeGroups: raw.CollaborativeGroups,
		PeakWindow:          peakWindow,
		BusiestMonth:        busiestMonth,
		MonthlyActiveDays:   monthlyActiveDays,
		MonthlyTurns:        a.monthlyTurns,
		DailyTurns:          dailyTurns,
		FirstActiveDate:     firstActiveDate,
		LastActiveDate:      lastActiveDate,
		StreakStartDate:     streakStartDate,
		StreakEndDate:       streakEndDate,
		ConnectedChannels:   channels,
		TopPartner:          topPartner,
		PartnerSeries:       partnerSeries,
		ToolSeries:          toolSeries,
		ProjectSeries:       projectSeries,
		Revisit:             revisit,
		Journey:             journey,
		CrossMonthLinks:     crossMonthLinks,
		Archetype:           archetype,
		PartnerNote:         partnerNote,
		Chapters:            chapters,
		Execution:           a.execStats,
		Deliverables:        deliverables,
		Memory:              memory,
		Evolution:           evolution,
	}
}

func computeCompanionDays(joinedCST time.Time, year int, nowCST time.Time) int {
	startDay := time.Date(joinedCST.Year(), joinedCST.Month(), joinedCST.Day(), 0, 0, 0, 0, yearReviewCST)
	yearEndDay := time.Date(year, time.December, 31, 0, 0, 0, 0, yearReviewCST)
	nowDay := time.Date(nowCST.Year(), nowCST.Month(), nowCST.Day(), 0, 0, 0, 0, yearReviewCST)
	endDay := nowDay
	if endDay.After(yearEndDay) {
		endDay = yearEndDay
	}
	if endDay.Before(startDay) {
		return 1
	}
	days := int(endDay.Sub(startDay)/(24*time.Hour)) + 1
	if days < 1 {
		return 1
	}
	return days
}

func computeLongestStreakBounds(daySet map[string]time.Time) (int, string, string, string, string) {
	if len(daySet) == 0 {
		return 0, "", "", "", ""
	}
	days := make([]time.Time, 0, len(daySet))
	for _, t := range daySet {
		days = append(days, t)
	}
	sort.Slice(days, func(i, j int) bool { return days[i].Before(days[j]) })

	best := 1
	bestStart := days[0]
	bestEnd := days[0]
	current := 1
	currStart := days[0]
	for i := 1; i < len(days); i++ {
		diff := int(days[i].Sub(days[i-1]) / (24 * time.Hour))
		if diff == 1 {
			current++
			if current > best {
				best = current
				bestStart = currStart
				bestEnd = days[i]
			}
		} else if diff > 1 {
			current = 1
			currStart = days[i]
		}
	}
	return best,
		days[0].Format("2006-01-02"),
		days[len(days)-1].Format("2006-01-02"),
		bestStart.Format("2006-01-02"),
		bestEnd.Format("2006-01-02")
}

func timeWindowIndex(hour int) int {
	switch {
	case hour >= 5 && hour < 9:
		return 0
	case hour >= 9 && hour < 12:
		return 1
	case hour >= 12 && hour < 18:
		return 2
	case hour >= 18 && hour < 23:
		return 3
	default:
		return 4
	}
}

func selectPeakWindow(counts []int, total int) string {
	if total <= 0 {
		return ""
	}
	labels := []string{
		"清晨 05:00–09:00",
		"上午 09:00–12:00",
		"午后 12:00–18:00",
		"夜晚 18:00–23:00",
		"深夜 23:00–05:00",
	}
	bestIdx := 0
	for i := 1; i < len(counts); i++ {
		if counts[i] > counts[bestIdx] {
			bestIdx = i
		}
	}
	return labels[bestIdx]
}

func messageHasAnnotations(rawMeta []byte) bool {
	if len(rawMeta) == 0 {
		return false
	}
	var meta map[string]json.RawMessage
	if err := json.Unmarshal(rawMeta, &meta); err != nil {
		return false
	}
	_, hasFile := meta["file_annotations"]
	_, hasGateway := meta["gateway_annotations"]
	return hasFile || hasGateway
}

func parseYearReviewContentBlocks(rawBlocks []byte) []types.ContentBlock {
	if len(rawBlocks) == 0 {
		return nil
	}
	var blocks []types.ContentBlock
	if err := json.Unmarshal(rawBlocks, &blocks); err != nil {
		return nil
	}
	return blocks
}

func isVisibleYearReviewTurn(msgType, content string, blocks []types.ContentBlock) bool {
	displayType := strings.TrimSpace(msgType)
	if displayType == "" {
		displayType = "text"
	}
	if !isDurableAgentContextDisplayType(displayType) {
		return false
	}
	return !isInternalAgentWorkingMessage(displayType, content, blocks)
}

func accumulateToolExecutionBlocks(stats *types.YearReviewExecution, monthly *[6][12]int, monthIdx int, blocks []types.ContentBlock) int {
	inMonth := monthly != nil && monthIdx >= 0 && monthIdx < 12
	added := 0
	for _, block := range blocks {
		if block.Type != "tool_use" {
			continue
		}
		added++
		stats.TotalToolCalls++
		name := strings.ToLower(strings.TrimSpace(block.Name))
		switch {
		case name == "read_file" || name == "write_file" || name == "edit_file" ||
			name == "glob" || name == "grep" || name == "resolve_common_directory" ||
			name == "send_file" || name == "import_file" || strings.Contains(name, "file"):
			stats.FileActions++
			if inMonth {
				monthly[0][monthIdx]++
			}
		case name == "execute_shell" || strings.Contains(name, "shell") || strings.Contains(name, "bash"):
			stats.CommandActions++
			if inMonth {
				monthly[1][monthIdx]++
			}
		case name == "spawn_subagent" || strings.Contains(name, "subagent") || strings.Contains(name, "branch"):
			stats.DelegationActions++
			if inMonth {
				monthly[2][monthIdx]++
			}
		case strings.Contains(name, "catslog") || strings.Contains(name, "knowledge") || strings.Contains(name, "memory") || strings.Contains(name, "wiki"):
			stats.MemoryActions++
			if inMonth {
				monthly[3][monthIdx]++
			}
		case strings.Contains(name, "browser") || strings.Contains(name, "desktop"):
			stats.SurfaceActions++
			if inMonth {
				monthly[4][monthIdx]++
			}
		default:
			stats.OtherActions++
			if inMonth {
				monthly[5][monthIdx]++
			}
		}

		if target := extractToolRemoteTarget(block.Input); target != "" {
			stats.RemoteTargetCalls++
		}
	}
	return added
}

func countNonZeroMonths(m [12]int) int {
	n := 0
	for _, v := range m {
		if v > 0 {
			n++
		}
	}
	return n
}

func buildPartnerSeries(
	partnerTurns map[int64]int,
	partnerMonthly map[int64]*[12]int,
	ownedBots []store.YearReviewPartnerBot,
	knownBots map[int64]store.YearReviewPartnerBot,
) []types.YearReviewSeries {
	if len(partnerTurns) == 0 {
		return nil
	}
	ownedByUID := make(map[int64]store.YearReviewPartnerBot, len(ownedBots))
	for _, b := range ownedBots {
		ownedByUID[b.UID] = b
	}
	type row struct {
		uid    int64
		series types.YearReviewSeries
	}
	var rows []row
	for uid, count := range partnerTurns {
		if count <= 0 {
			continue
		}
		info, ok := knownBots[uid]
		if !ok {
			info = ownedByUID[uid]
		}
		_, isOwned := ownedByUID[uid]
		if info.IsOwned {
			isOwned = true
		}
		name := strings.TrimSpace(info.DisplayName)
		if name == "" {
			name = "AI 员工"
		}
		var mArr [12]int
		if pm := partnerMonthly[uid]; pm != nil {
			mArr = *pm
		}
		monthlySlice := make([]int, 12)
		copy(monthlySlice, mArr[:])
		rows = append(rows, row{
			uid: uid,
			series: types.YearReviewSeries{
				Key:       strconv.FormatInt(uid, 10),
				Label:     name,
				Role:      strings.TrimSpace(info.Role),
				AvatarURL: strings.TrimSpace(info.AvatarURL),
				IsOwned:   isOwned,
				Count:     count,
				Months:    countNonZeroMonths(mArr),
				Monthly:   monthlySlice,
			},
		})
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].series.Count != rows[j].series.Count {
			return rows[i].series.Count > rows[j].series.Count
		}
		if rows[i].series.IsOwned != rows[j].series.IsOwned {
			return rows[i].series.IsOwned
		}
		return rows[i].uid < rows[j].uid
	})
	if len(rows) <= 7 {
		out := make([]types.YearReviewSeries, len(rows))
		for i, r := range rows {
			out[i] = r.series
		}
		return out
	}
	out := make([]types.YearReviewSeries, 0, 7)
	for i := 0; i < 6; i++ {
		out = append(out, rows[i].series)
	}
	var restMonthly [12]int
	restCount := 0
	for i := 6; i < len(rows); i++ {
		restCount += rows[i].series.Count
		for m := 0; m < 12; m++ {
			restMonthly[m] += rows[i].series.Monthly[m]
		}
	}
	restSlice := make([]int, 12)
	copy(restSlice, restMonthly[:])
	out = append(out, types.YearReviewSeries{
		Key:     "other_partners",
		Label:   "其余搭档",
		Count:   restCount,
		Months:  countNonZeroMonths(restMonthly),
		Monthly: restSlice,
	})
	return out
}

func buildToolSeries(toolMonthly *[6][12]int) []types.YearReviewSeries {
	if toolMonthly == nil {
		return nil
	}
	meta := [6]struct {
		key   string
		label string
	}{
		{key: "files", label: "文件读写与整理"},
		{key: "commands", label: "命令运行与验证"},
		{key: "delegation", label: "并行子任务协同"},
		{key: "memory", label: "长期记忆与知识回溯"},
		{key: "surface", label: "浏览器与桌面操作"},
		{key: "other", label: "其他工具调用"},
	}
	var out []types.YearReviewSeries
	for i, def := range meta {
		sum := 0
		for _, v := range toolMonthly[i] {
			sum += v
		}
		if sum <= 0 {
			continue
		}
		monthlySlice := make([]int, 12)
		copy(monthlySlice, toolMonthly[i][:])
		out = append(out, types.YearReviewSeries{
			Key:     def.key,
			Label:   def.label,
			Count:   sum,
			Months:  countNonZeroMonths(toolMonthly[i]),
			Monthly: monthlySlice,
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Count > out[j].Count
	})
	return out
}

func buildPrivateStoryEvidence(
	year int,
	numDays int,
	privateTopics map[string]*privateTopicActivity,
	topicTitles map[string]string,
	topicProjects map[string]string,
) ([]types.YearReviewSeries, *types.YearReviewRevisit, []types.YearReviewJourneyStop, int) {
	if len(privateTopics) == 0 {
		return nil, nil, nil, 0
	}

	type themeGroup struct {
		label     string
		days      yearDayBitset
		monthly   [12]int
		count     int
		dayTitles map[int]string
	}

	projectGroups := make(map[string]*themeGroup)
	var standaloneGroups []*themeGroup
	var topicIDs []string
	for tid := range privateTopics {
		topicIDs = append(topicIDs, tid)
	}
	sort.Strings(topicIDs)

	type milestoneCandidate struct {
		day     int
		month   int
		count   int
		title   string
		project string
	}
	var milestones []milestoneCandidate

	for _, tid := range topicIDs {
		stat := privateTopics[tid]
		if stat == nil || stat.count <= 0 {
			continue
		}
		title := strings.TrimSpace(topicTitles[tid])
		project := strings.TrimSpace(topicProjects[tid])

		if project != "" {
			grp, exists := projectGroups[project]
			if !exists {
				grp = &themeGroup{
					label:     project,
					dayTitles: make(map[int]string),
				}
				projectGroups[project] = grp
			}
			grp.days.merge(stat.days)
			for m := 0; m < 12; m++ {
				grp.monthly[m] += stat.monthly[m]
			}
			grp.count += stat.count
			if title != "" {
				for _, d := range stat.days.days(numDays) {
					if grp.dayTitles[d] == "" {
						grp.dayTitles[d] = title
					}
				}
			}
		} else if title != "" {
			standaloneGroups = append(standaloneGroups, &themeGroup{
				label:   title,
				days:    stat.days,
				monthly: stat.monthly,
				count:   stat.count,
			})
		}

		displayTitle := title
		if displayTitle == "" {
			displayTitle = project
		}
		if displayTitle != "" {
			firstMonth := int(time.Date(year, time.January, 1+stat.firstDay, 0, 0, 0, 0, yearReviewCST).Month()) - 1
			milestones = append(milestones, milestoneCandidate{
				day:     stat.firstDay,
				month:   firstMonth,
				count:   stat.count,
				title:   displayTitle,
				project: project,
			})
		}
	}

	var groups []*themeGroup
	if len(projectGroups) > 0 {
		for _, grp := range projectGroups {
			groups = append(groups, grp)
		}
	} else {
		groups = standaloneGroups
	}

	sort.Slice(groups, func(i, j int) bool {
		mi := countNonZeroMonths(groups[i].monthly)
		mj := countNonZeroMonths(groups[j].monthly)
		if mi != mj {
			return mi > mj
		}
		if groups[i].count != groups[j].count {
			return groups[i].count > groups[j].count
		}
		return groups[i].label < groups[j].label
	})

	crossMonthLinks := 0
	for _, grp := range projectGroups {
		if countNonZeroMonths(grp.monthly) >= 2 {
			crossMonthLinks++
		}
	}
	for _, grp := range standaloneGroups {
		if countNonZeroMonths(grp.monthly) >= 2 {
			crossMonthLinks++
		}
	}

	var projectSeries []types.YearReviewSeries
	for _, grp := range groups {
		if len(projectSeries) >= 5 {
			break
		}
		months := countNonZeroMonths(grp.monthly)
		if months == 0 {
			continue
		}
		mSlice := make([]int, 12)
		copy(mSlice, grp.monthly[:])
		projectSeries = append(projectSeries, types.YearReviewSeries{
			Label:   grp.label,
			Count:   grp.count,
			Months:  months,
			Monthly: mSlice,
		})
	}

	// Best multi-week revisit across recurring project groups or standalone titled tasks.
	var allRevisitPools []*themeGroup
	allRevisitPools = append(allRevisitPools, groups...)
	if len(projectGroups) > 0 && len(standaloneGroups) > 0 {
		allRevisitPools = append(allRevisitPools, standaloneGroups...)
	}
	var bestRevisit *types.YearReviewRevisit
	for _, grp := range allRevisitPools {
		activeDays := grp.days.days(numDays)
		if len(activeDays) < 2 {
			continue
		}
		bestGap := 0
		bestIdx := 0
		for i := 0; i < len(activeDays)-1; i++ {
			gap := activeDays[i+1] - activeDays[i]
			if gap > bestGap {
				bestGap = gap
				bestIdx = i
			}
		}
		if bestGap < 14 {
			continue
		}
		if bestRevisit == nil || bestGap > bestRevisit.GapDays {
			d0 := activeDays[bestIdx]
			d1 := activeDays[bestIdx+1]
			beforeTitle := ""
			afterTitle := ""
			if grp.dayTitles != nil {
				beforeTitle = grp.dayTitles[d0]
				afterTitle = grp.dayTitles[d1]
			}
			bestRevisit = &types.YearReviewRevisit{
				Label:       grp.label,
				GapDays:     bestGap,
				StartDay:    d0,
				EndDay:      d1,
				StartDate:   formatDayOfYearISO(year, d0),
				EndDate:     formatDayOfYearISO(year, d1),
				BeforeTitle: beforeTitle,
				AfterTitle:  afterTitle,
				ActiveDays:  activeDays,
			}
		}
	}

	// Chronological cross-month journey stops (up to 5 milestones across distinct months when possible).
	var journey []types.YearReviewJourneyStop
	if len(milestones) >= 2 {
		sort.Slice(milestones, func(i, j int) bool {
			if milestones[i].day != milestones[j].day {
				return milestones[i].day < milestones[j].day
			}
			if milestones[i].count != milestones[j].count {
				return milestones[i].count > milestones[j].count
			}
			return milestones[i].title < milestones[j].title
		})

		byMonth := make(map[int]milestoneCandidate)
		var monthsOrder []int
		for _, cand := range milestones {
			existing, seen := byMonth[cand.month]
			if !seen {
				byMonth[cand.month] = cand
				monthsOrder = append(monthsOrder, cand.month)
			} else if cand.count > existing.count {
				byMonth[cand.month] = cand
			}
		}

		if len(monthsOrder) >= 2 {
			selectedMonths := monthsOrder
			if len(selectedMonths) > 5 {
				picked := []int{
					selectedMonths[0],
					selectedMonths[len(selectedMonths)/4],
					selectedMonths[len(selectedMonths)/2],
					selectedMonths[(len(selectedMonths)*3)/4],
					selectedMonths[len(selectedMonths)-1],
				}
				seenM := make(map[int]bool)
				selectedMonths = selectedMonths[:0]
				for _, m := range picked {
					if !seenM[m] {
						seenM[m] = true
						selectedMonths = append(selectedMonths, m)
					}
				}
			}
			for _, m := range selectedMonths {
				cand := byMonth[m]
				journey = append(journey, types.YearReviewJourneyStop{
					Date:    formatDayOfYearMMDD(year, cand.day),
					Day:     cand.day,
					Title:   cand.title,
					Project: cand.project,
				})
			}
		}
	}

	return projectSeries, bestRevisit, journey, crossMonthLinks
}

func extractToolRemoteTarget(input map[string]interface{}) string {
	if len(input) == 0 {
		return ""
	}
	raw, ok := input["target"]
	if !ok || raw == nil {
		return ""
	}
	switch v := raw.(type) {
	case string:
		trimmed := strings.TrimSpace(v)
		if trimmed == "" || trimmed == "local" || trimmed == "host" || trimmed == "self" {
			return ""
		}
		return trimmed
	case map[string]interface{}:
		for _, key := range []string{"device_id", "deviceId", "id", "name"} {
			if s, ok := v[key].(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

func selectTopPartner(
	partnerTurns map[int64]int,
	ownedBots []store.YearReviewPartnerBot,
	knownBots map[int64]store.YearReviewPartnerBot,
) *types.YearReviewPartner {
	ownedByUID := make(map[int64]store.YearReviewPartnerBot, len(ownedBots))
	for _, b := range ownedBots {
		ownedByUID[b.UID] = b
	}

	var bestUID int64
	bestTurns := 0
	bestOwned := false

	for uid, turns := range partnerTurns {
		if turns <= 0 {
			continue
		}
		_, isOwned := ownedByUID[uid]
		if info, ok := knownBots[uid]; ok && info.IsOwned {
			isOwned = true
		}
		if turns > bestTurns || (turns == bestTurns && isOwned && !bestOwned) || (turns == bestTurns && isOwned == bestOwned && (bestUID == 0 || uid < bestUID)) {
			bestUID = uid
			bestTurns = turns
			bestOwned = isOwned
		}
	}

	if bestUID > 0 {
		info, ok := knownBots[bestUID]
		if !ok {
			info = ownedByUID[bestUID]
		}
		name := strings.TrimSpace(info.DisplayName)
		if name == "" {
			name = "AI 员工"
		}
		return &types.YearReviewPartner{
			UID:         bestUID,
			DisplayName: name,
			AvatarURL:   info.AvatarURL,
			Role:        info.Role,
			Turns:       bestTurns,
			IsOwned:     bestOwned,
		}
	}

	if len(ownedBots) > 0 {
		first := ownedBots[0]
		name := strings.TrimSpace(first.DisplayName)
		if name == "" {
			name = "小八"
		}
		return &types.YearReviewPartner{
			UID:         first.UID,
			DisplayName: name,
			AvatarURL:   first.AvatarURL,
			Role:        first.Role,
			Turns:       0,
			IsOwned:     true,
		}
	}
	return nil
}

func uniqueBoundedStrings(values []string, limit int) []string {
	if len(values) == 0 || limit <= 0 {
		return nil
	}
	seen := make(map[string]bool, len(values))
	out := make([]string, 0, limit)
	for _, raw := range values {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		out = append(out, trimmed)
		if len(out) >= limit {
			break
		}
	}
	return out
}

func normalizeChannelLabels(channels []string) []string {
	if len(channels) == 0 {
		return nil
	}
	seen := make(map[string]bool)
	var out []string
	for _, ch := range channels {
		var label string
		switch strings.ToLower(strings.TrimSpace(ch)) {
		case "weixin", "wechat", "weixin_clawbot":
			label = "微信"
		case "feishu", "lark":
			label = "飞书"
		case "wecom":
			label = "企业微信"
		default:
			label = strings.TrimSpace(ch)
		}
		if label != "" && !seen[label] {
			seen[label] = true
			out = append(out, label)
		}
	}
	return out
}

func buildAdaptiveChapters(
	mode string,
	activeDays int,
	userMessages int,
	exec types.YearReviewExecution,
	channelsCount int,
	deliverables types.YearReviewDeliverables,
	memory types.YearReviewMemory,
	evolution types.YearReviewEvolution,
	collabGroups int,
) []string {
	if mode != "full" {
		return []string{}
	}
	chapters := make([]string, 0, 5)
	if activeDays > 0 || userMessages > 0 {
		chapters = append(chapters, "rhythm")
	}
	if exec.TotalToolCalls > 0 || exec.AuthorizedDevices > 0 || channelsCount > 0 {
		chapters = append(chapters, "execution")
	}
	if deliverables.Total() > 0 || deliverables.ProjectsCount > 0 || len(deliverables.TaskHighlights) > 0 {
		chapters = append(chapters, "deliverables")
	}
	if memory.WikiCount > 0 || exec.MemoryActions > 0 {
		chapters = append(chapters, "memory")
	}
	if evolution.OwnedBotsCount > 0 || evolution.SkillEvolutions > 0 || evolution.SkillPublications > 0 || collabGroups > 0 {
		chapters = append(chapters, "evolution")
	}
	return chapters
}

func deriveArchetypeAndNote(
	mode string,
	displayName string,
	companionDays int,
	activeDays int,
	topPartner *types.YearReviewPartner,
	singlePartnerTools bool,
	exec types.YearReviewExecution,
	deliverables types.YearReviewDeliverables,
	memory types.YearReviewMemory,
	evolution types.YearReviewEvolution,
	channels []string,
) (types.YearReviewArchetype, string) {
	partnerName := "你的 AI 员工"
	if topPartner != nil && strings.TrimSpace(topPartner.DisplayName) != "" {
		partnerName = topPartner.DisplayName
	}

	if mode != "full" {
		return types.YearReviewArchetype{
				ID:      "new_partner",
				Title:   "初见工作搭档",
				Summary: "工作席位已就绪，随时准备接手第一项真实任务。",
			}, fmt.Sprintf(
				"%s，认识的第 %d 天。%s已经在工作台待命，新的一年把繁琐的整理、检索与跨电脑操作交出来就好。",
				displayName, companionDays, partnerName,
			)
	}

	switch {
	case exec.TotalToolCalls > 0 && exec.AuthorizedDevices >= 2:
		note := fmt.Sprintf(
			"这一年你与 %s 等 AI 搭档并肩工作了 %d 天，跨越 %d 个授权环境完成了 %d 次工具执行。你只管交代目标，剩下的路交由搭档们跑通。",
			partnerName, activeDays, exec.AuthorizedDevices, exec.TotalToolCalls,
		)
		if singlePartnerTools {
			note = fmt.Sprintf(
				"这一年你与 %s 并肩工作了 %d 天，跨越 %d 个授权环境完成了 %d 次工具执行。你只管交代目标，剩下的路它替你跑通。",
				partnerName, activeDays, exec.AuthorizedDevices, exec.TotalToolCalls,
			)
		}
		return types.YearReviewArchetype{
			ID:      "cross_device_commander",
			Title:   "跨端调度指挥官",
			Summary: "让工作在最合适的授权电脑间无缝流转，不再被单一屏幕束缚。",
		}, note
	case evolution.SkillEvolutions > 0 || evolution.SkillPublications > 0:
		return types.YearReviewArchetype{
				ID:      "skill_architect",
				Title:   "工作流沉淀师",
				Summary: "不只满足于单次交付，更把做对过的方法打磨成可复用的本领。",
			}, fmt.Sprintf(
				"这一年你和 %s 不仅推进了日常交付，还完成了 %d 次能力进化。每一次校准，都在让明天的协作更省心。",
				partnerName, evolution.SkillEvolutions+evolution.SkillPublications,
			)
	case deliverables.FilesCount+deliverables.OfficeRevisions+deliverables.AnnotatedReviews >= 3:
		return types.YearReviewArchetype{
				ID:      "deliverable_builder",
				Title:   "实干交付派",
				Summary: "以最终成品说话，把零散意图一步步推进成可审阅、可流转的文档与产物。",
			}, fmt.Sprintf(
				"这一年你们围绕真实成果往返打磨，累计沉淀了 %d 项文件交付、在线最新修订与批注记录。好作品都是改出来的，%s记得你对细节的要求。",
				deliverables.FilesCount+deliverables.OfficeRevisions+deliverables.AnnotatedReviews, partnerName,
			)
	case memory.WikiCount >= 2 || exec.MemoryActions >= 2:
		return types.YearReviewArchetype{
				ID:      "memory_curator",
				Title:   "长期记忆共建者",
				Summary: "每一次重要决策与工作脉络都有迹可循，越相处越懂你的上下文。",
			}, fmt.Sprintf(
				"这一年你们共同沉淀并唤醒了多篇长期工作记忆。不用每次重头解释背景，正是 %s 与你默契的来源。",
				partnerName,
			)
	case exec.TotalToolCalls >= 3:
		note := fmt.Sprintf(
			"这一年 AI 员工团队在后台为你动手执行了 %d 次文件、命令与子任务操作。你握住方向盘，繁琐的过程交由搭档们落地。",
			exec.TotalToolCalls,
		)
		if singlePartnerTools {
			note = fmt.Sprintf(
				"这一年 %s 在后台为你动手执行了 %d 次文件、命令与子任务操作。你握住方向盘，繁琐的过程交由它落地。",
				partnerName, exec.TotalToolCalls,
			)
		}
		return types.YearReviewArchetype{
			ID:      "execution_director",
			Title:   "任务编排主理人",
			Summary: "擅长把多步骤工程与检索交给搭档动手查证，自己专注关键判断。",
		}, note
	default:
		channelSuffix := ""
		if len(channels) > 0 {
			channelSuffix = "，甚至在" + strings.Join(channels, "、") + "里也能随时响应"
		}
		return types.YearReviewArchetype{
				ID:      "steady_collaborator",
				Title:   "默契协作伙伴",
				Summary: "把日常思考、资料梳理与即时问答自然融入每天的工作节奏。",
			}, fmt.Sprintf(
				"相识 %d 天、并肩活跃 %d 天。%s始终在线%s，期待新一年继续接住你的每一个新想法。",
				companionDays, activeDays, partnerName, channelSuffix,
			)
	}
}
