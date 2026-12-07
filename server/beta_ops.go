package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/openchat/openchat/server/store"
)

const (
	betaOpsDays       = 31
	betaOpsBatchSize  = 128
	betaOpsQueueSize  = 2048
	betaOpsWebBatch   = 12
	betaOpsDateLayout = "2006-01-02"
)

var (
	betaOpsBeijing = time.FixedZone("Asia/Shanghai", 8*60*60)
	betaOpsEventID = regexp.MustCompile(`^[a-f0-9]{32}$`)
	betaOpsCodeID  = regexp.MustCompile(`^[a-f0-9]{32}$`)
	betaOpsOffset  = regexp.MustCompile(`^[0-9]{1,6}$`)
	betaOpsLimit   = regexp.MustCompile(`^[0-9]{1,3}$`)
)

type BetaOpsStore interface {
	RecordBetaOpsEvents(context.Context, []store.BetaOpsEvent) error
	RefreshBetaOps(context.Context, time.Time, int) error
	ReadBetaOps(context.Context, time.Time, string, int, int, store.BetaOpsReportFilters) (json.RawMessage, error)
}

type BetaOps struct {
	store      BetaOpsStore
	start, end time.Time
	events     chan store.BetaOpsEvent
	shutdown   chan context.Context
	writerDone chan struct{}
	enqueueMu  sync.RWMutex
	stopping   bool
	dropped    atomic.Uint64
}

// StartBetaOps enables a bounded observation window on PostgreSQL only.
func StartBetaOps(ctx context.Context, db any, startDay string) *BetaOps {
	if strings.TrimSpace(startDay) == "" {
		return nil
	}
	start, err := time.ParseInLocation(betaOpsDateLayout, strings.TrimSpace(startDay), betaOpsBeijing)
	if err != nil {
		log.Print("beta ops disabled: CATSCO_BETA_OPS_START must be YYYY-MM-DD")
		return nil
	}
	backend, ok := db.(BetaOpsStore)
	if !ok {
		log.Print("beta ops disabled: storage adapter does not support it")
		return nil
	}
	b := &BetaOps{
		store: backend, start: start, end: start.AddDate(0, 0, betaOpsDays),
		events:   make(chan store.BetaOpsEvent, betaOpsQueueSize),
		shutdown: make(chan context.Context, 1), writerDone: make(chan struct{}),
	}
	go b.writeEvents(ctx)
	go b.refresh(ctx)
	return b
}

func (b *BetaOps) collecting(now time.Time) bool {
	return b != nil && !now.Before(b.start) && now.Before(b.end)
}

// Attach wires accepted chat and publication events before the HTTP server starts.
func (b *BetaOps) Attach(hub *Hub, artifacts *CloudArtifactHandler) {
	hub.betaOps = b
	artifacts.betaOps = b
}

func (b *BetaOps) enqueue(event store.BetaOpsEvent) bool {
	b.enqueueMu.RLock()
	defer b.enqueueMu.RUnlock()
	if b.stopping {
		return false
	}
	select {
	case b.events <- event:
		return true
	default:
		return false
	}
}

func (b *BetaOps) recordChat(uid int64, payload *normalizedMessagePayload, result *savedMessageResult) {
	if b == nil || result.ID <= 0 || uid <= 0 || (result.Duplicate && payload.ArtifactTaskRef == nil) {
		return
	}
	// Account type is checked in the bulk write. This path performs no lookup.
	if (payload.Role != "" && payload.Role != "user") || !isBetaOpsChatType(payload.DisplayType) {
		return
	}
	b.recordServerEvent(store.BetaOpsEvent{Kind: "chat", UID: uid, Key: strconv.FormatInt(result.ID, 10)})
}

func isBetaOpsChatType(messageType string) bool {
	switch messageType {
	case "text", "image", "file", "voice", "audio", "video", "code":
		return true
	default:
		return false
	}
}

func (b *BetaOps) recordPublish(uid, agentUID int64, artifactID string) {
	if b == nil {
		return
	}
	// Artifact IDs are scoped to the publishing Agent. Retain only a stable
	// digest, so no external artifact locator is present in the analytics DB.
	digest := sha256.Sum256([]byte(fmt.Sprintf("%d:%s", agentUID, artifactID)))
	b.recordServerEvent(store.BetaOpsEvent{Kind: "artifact_publish", UID: uid, Key: hex.EncodeToString(digest[:])})
}

func (b *BetaOps) recordServerEvent(event store.BetaOpsEvent) {
	event.OccurredAt = time.Now().UTC()
	if b.collecting(event.OccurredAt) && !b.enqueue(event) {
		b.dropped.Add(1)
	}
}

// Shutdown stops accepting events and gives the writer a short deadline to
// persist previously accepted events before the database connection closes.
func (b *BetaOps) Shutdown(ctx context.Context) {
	if b == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	b.enqueueMu.Lock()
	if !b.stopping {
		b.stopping = true
		b.shutdown <- ctx
	}
	b.enqueueMu.Unlock()
	select {
	case <-b.writerDone:
	case <-ctx.Done():
		log.Print("beta ops: timed out waiting for the event writer during shutdown")
	}
}

func (b *BetaOps) takeEvents(batch []store.BetaOpsEvent) []store.BetaOpsEvent {
	for len(batch) < cap(batch) {
		select {
		case event := <-b.events:
			batch = append(batch, event)
		default:
			return batch
		}
	}
	return batch
}

func (b *BetaOps) flushEvents(ctx context.Context, batch []store.BetaOpsEvent) {
	for {
		batch = b.takeEvents(batch)
		if len(batch) == 0 {
			return
		}
		if err := b.store.RecordBetaOpsEvents(ctx, batch); err != nil {
			log.Printf("beta ops: shutdown flush failed with %d unconfirmed events", len(batch)+len(b.events))
			return
		}
		batch = batch[:0]
	}
}

func (b *BetaOps) writeEvents(ctx context.Context) {
	defer close(b.writerDone)
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	batch := make([]store.BetaOpsEvent, 0, betaOpsBatchSize)
	failures := 0
	for {
		select {
		case <-ctx.Done():
			return
		case shutdownCtx := <-b.shutdown:
			b.flushEvents(shutdownCtx, batch)
			return
		case <-ticker.C:
		}
		batch = b.takeEvents(batch)
		if n := b.dropped.Swap(0); n > 0 {
			log.Printf("beta ops: event queue full, dropped %d server events", n)
		}
		if len(batch) == 0 {
			continue
		}
		writeCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		err := b.store.RecordBetaOpsEvents(writeCtx, batch)
		cancel()
		if err == nil {
			failures = 0
			clear(batch)
			batch = batch[:0]
			continue
		}
		failures++
		if failures == 1 || failures%60 == 0 {
			log.Printf("beta ops: event batch write failed (%d consecutive attempts)", failures)
		}
	}
}

func (b *BetaOps) refresh(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Minute)
	defer ticker.Stop()
	for {
		if !time.Now().Before(b.start) {
			refreshCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
			err := b.store.RefreshBetaOps(refreshCtx, b.start, betaOpsDays)
			cancel()
			if err != nil && ctx.Err() == nil {
				log.Print("beta ops: report refresh failed; serving the last successful snapshot")
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

type betaOpsPageEvent struct {
	ID         string    `json:"id"`
	Kind       string    `json:"kind"`
	Surface    string    `json:"surface"`
	OccurredAt time.Time `json:"occurred_at"`
}

func (b *BetaOps) HandlePageEvents(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if b == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	now := time.Now()
	if now.Before(b.start) || !now.Before(b.end.Add(2*time.Minute)) {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var input struct {
		Events []betaOpsPageEvent `json:"events"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || decoder.Decode(new(any)) != io.EOF || len(input.Events) < 1 || len(input.Events) > betaOpsWebBatch {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid page event batch"})
		return
	}
	for _, event := range input.Events {
		if !betaOpsEventID.MatchString(event.ID) || (event.Kind != "view" && event.Kind != "click") ||
			(event.Surface != "apps" && event.Surface != "skills" && event.Surface != "artifact") ||
			event.OccurredAt.Before(now.Add(-2*time.Minute)) || event.OccurredAt.After(now.Add(5*time.Second)) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid page event"})
			return
		}
	}
	for _, event := range input.Events {
		occurredAt := event.OccurredAt.UTC()
		if occurredAt.After(now) {
			occurredAt = now.UTC()
		}
		if b.collecting(occurredAt) && !b.enqueue(store.BetaOpsEvent{Kind: event.Kind, Key: event.ID, UID: uid, OccurredAt: occurredAt, Surface: event.Surface}) {
			w.Header().Set("Retry-After", "2")
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "page event buffer busy"})
			return
		}
	}
	w.WriteHeader(http.StatusAccepted)
}

func (h *CommercialOpsHandler) BetaOpsReadHandler(b *BetaOps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		if _, ok := h.requireService(w, r, false); !ok {
			return
		}
		if b == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "beta ops is not configured"})
			return
		}
		query, queryErr := url.ParseQuery(r.URL.RawQuery)
		section := query.Get("section")
		filters, filtersOK := betaOpsReportFilters(section, query)
		limit, limitOK := betaOpsQueryInt(query.Get("limit"), 100, 1, 100)
		offset, offsetOK := betaOpsQueryInt(query.Get("offset"), 0, 0, 100000)
		if queryErr != nil || len(r.URL.RawQuery) > 4096 || !filtersOK || !limitOK || !offsetOK {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid beta ops report query"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		result, err := b.store.ReadBetaOps(ctx, b.start, section, offset, limit, filters)
		if err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "beta ops report unavailable"})
			return
		}
		writeJSON(w, http.StatusOK, result)
	}
}

func betaOpsReportFilters(section string, query url.Values) (store.BetaOpsReportFilters, bool) {
	filters := store.BetaOpsReportFilters{Key: query.Get("filter")}
	for key, values := range query {
		if len(values) != 1 {
			return filters, false
		}
		switch key {
		case "section", "filter":
		case "limit":
			if !betaOpsLimit.MatchString(values[0]) {
				return filters, false
			}
		case "offset":
			if !betaOpsOffset.MatchString(values[0]) {
				return filters, false
			}
		case "channel":
			filters.Channel = values[0]
			if (section != "invites" && section != "users") || (filters.Channel != "" && filters.Channel != "admin" && filters.Channel != "referral") {
				return filters, false
			}
		case "event":
			filters.Event = values[0]
			if section != "recovery" || (filters.Event != "" && filters.Event != "recovery" && filters.Event != "inactive") {
				return filters, false
			}
		case "kind":
			filters.Kind = values[0]
			if section != "orders" || (filters.Kind != "" && filters.Kind != "day" && filters.Kind != "plan") {
				return filters, false
			}
		case "from_day", "to_day":
			if section != "orders" || !betaOpsReportDay(values[0]) {
				return filters, false
			}
		default:
			return filters, false
		}
	}
	filters.FromDay, filters.ToDay = query.Get("from_day"), query.Get("to_day")
	return filters, betaOpsValidFilter(section, filters.Key) && (filters.ToDay == "" || filters.FromDay <= filters.ToDay)
}

func betaOpsReportDay(value string) bool {
	if value == "" {
		return true
	}
	day, err := time.Parse(time.DateOnly, value)
	return err == nil && day.Year() > 0 && day.Format(time.DateOnly) == value
}

func betaOpsQueryInt(value string, defaultValue, minValue, maxValue int) (int, bool) {
	if value == "" {
		return defaultValue, true
	}
	parsed, err := strconv.Atoi(value)
	return parsed, err == nil && parsed >= minValue && parsed <= maxValue
}

func betaOpsValidFilter(section, filter string) bool {
	switch section {
	case "overview", "invites", "orders":
		return filter == ""
	case "redemptions":
		return betaOpsCodeID.MatchString(filter)
	case "users", "recovery":
		if filter == "" {
			return true
		}
		uid, err := strconv.ParseInt(filter, 10, 64)
		return err == nil && uid > 0 && strconv.FormatInt(uid, 10) == filter
	default:
		return false
	}
}
