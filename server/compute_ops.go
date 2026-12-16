package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"sync"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
	"golang.org/x/sync/singleflight"
)

var computeBeijing = time.FixedZone("UTC+8", 8*3600)
var computeRentalID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

const computePageSize = 25

type computeQuery struct {
	start, end, now  time.Time
	period, view, id string
	after            computeCursor
}

type computeCursor struct {
	View                  string
	Start, End, Confirmed int64
	ID                    string
}

func parseComputeQuery(raw string, now time.Time) (computeQuery, bool) {
	var q computeQuery
	if len(raw) > 1024 {
		return q, false
	}
	v, err := url.ParseQuery(raw)
	if err != nil {
		return q, false
	}
	for key, values := range v {
		switch key {
		case "view", "period", "cursor", "rental_id":
		default:
			return q, false
		}
		if len(values) != 1 {
			return q, false
		}
	}
	q.now = now.In(computeBeijing)
	q.period, q.view, q.id = v.Get("period"), v.Get("view"), v.Get("rental_id")
	y, m, d := q.now.Date()
	today := time.Date(y, m, d, 0, 0, 0, 0, computeBeijing)
	q.end = today.AddDate(0, 0, 1)
	switch q.period {
	case "", "today":
		q.period = "today"
		q.start = today
	case "yesterday":
		q.start = today.AddDate(0, 0, -1)
		q.end = today
	case "7d":
		q.start = today.AddDate(0, 0, -6)
	case "30d":
		q.start = today.AddDate(0, 0, -29)
	default:
		return q, false
	}
	if q.view == "" {
		q.view = "overview"
	}
	if q.view == "detail" {
		return q, computeRentalID.MatchString(q.id) && !v.Has("cursor")
	}
	if v.Has("rental_id") {
		return q, false
	}
	switch q.view {
	case "overview":
		return q, !v.Has("cursor")
	case "orders", "live", "alerts":
	default:
		return q, false
	}
	if cursor := v.Get("cursor"); cursor != "" {
		b, err := base64.RawURLEncoding.Strict().DecodeString(cursor)
		if err != nil || json.Unmarshal(b, &q.after) != nil {
			return q, false
		}
		c := q.after
		if c.View != q.view || c.Start != q.start.Unix() || c.End != q.end.Unix() || !computeRentalID.MatchString(c.ID) || c.Confirmed <= 0 || c.Confirmed > q.now.UnixMicro() {
			return q, false
		}
		if q.view == "orders" && (c.Confirmed < q.start.UnixMicro() || c.Confirmed >= q.end.UnixMicro()) {
			return q, false
		}
	}
	return q, true
}

type computePage struct {
	Coverage store.ComputeCoverage `json:"coverage"`
	Items    []store.ComputeOrder  `json:"items"`
	Next     string                `json:"next_cursor"`
	AsOf     time.Time             `json:"as_of"`
}

func (q computeQuery) page(s *store.ComputeSnapshot) computePage {
	var indexes []int
	switch q.view {
	case "alerts":
		indexes = s.Alerts
	case "live":
		indexes = s.Live
	default:
		indexes = s.Orders
	}
	n := len(indexes)
	at := func(i int) store.ComputeOrder { return s.Rows[indexes[i]] }
	start := 0
	if c := q.after; c.ID != "" {
		start = sort.Search(n, func(i int) bool {
			r := at(i)
			ts := r.ConfirmedAt.UnixMicro()
			return ts < c.Confirmed || ts == c.Confirmed && r.RentalID < c.ID
		})
	}
	end := min(start+computePageSize, n)
	p := computePage{Items: make([]store.ComputeOrder, 0, end-start), AsOf: s.Overview.AsOf}
	p.Coverage = s.Overview.Coverage
	for i := start; i < end; i++ {
		p.Items = append(p.Items, at(i))
	}
	if end < n {
		last := at(end - 1)
		b, _ := json.Marshal(computeCursor{q.view, q.start.Unix(), q.end.Unix(), last.ConfirmedAt.UnixMicro(), last.RentalID})
		p.Next = base64.RawURLEncoding.EncodeToString(b)
	}
	return p
}

// One cache per handler (hence per adapter), four fixed periods. A cursor or
// view change never triggers another range scan. A short negative cache
// prevents a slow query from being retried at request rate during an outage.
type computeOpsCache struct {
	mu      sync.Mutex
	entries map[string]computeEntry
	flights singleflight.Group
	readers int
}

type computeEntry struct {
	start    time.Time
	until    time.Time
	snapshot *store.ComputeSnapshot
	err      error
}

var errComputeBusy = errors.New("compute reports busy")

func (c *computeOpsCache) load(ctx context.Context, reader store.ComputeOpsReader, q computeQuery) (any, error) {
	key := q.period + ":" + q.start.Format(time.DateOnly) + ":" + q.id
	result := c.flights.DoChan(key, func() (any, error) {
		c.mu.Lock()
		if e := c.entries[q.period]; q.id == "" && q.start.Equal(e.start) && time.Now().Before(e.until) {
			c.mu.Unlock()
			return e.snapshot, e.err
		}
		if c.readers >= 2 {
			c.mu.Unlock()
			return nil, errComputeBusy
		}
		c.readers++
		c.mu.Unlock()
		defer func() { c.mu.Lock(); c.readers--; c.mu.Unlock() }()
		// A disconnected tab must not cancel a shared refresh for the other tabs.
		readCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 6*time.Second)
		defer cancel()
		if q.id != "" {
			d, err := reader.ComputeOpsDetail(readCtx, q.start, q.end, q.now, q.id)
			if d == nil {
				return nil, err
			}
			return d, err
		}
		s, err := reader.ComputeOpsSnapshot(readCtx, q.start, q.end, q.now)
		ttl := 60 * time.Second
		if err != nil {
			ttl = 5 * time.Second
		}
		c.mu.Lock()
		if c.entries == nil {
			c.entries = make(map[string]computeEntry)
		}
		c.entries[q.period] = computeEntry{q.start, time.Now().Add(ttl), s, err}
		c.mu.Unlock()
		return s, err
	})
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case v := <-result:
		return v.Val, v.Err
	}
}

func (h *CommercialOpsHandler) HandleComputeOps(w http.ResponseWriter, r *http.Request) {
	service, ok := h.requireService(w, r, false)
	if !ok {
		return
	}
	h.serveComputeOps(w, r, service.Slug)
}

func (h *CommercialOpsHandler) HandleLocalComputeOps(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.admin == nil {
		writeJSON(w, 503, map[string]string{"error": "admin unavailable"})
		return
	}
	if !h.admin.requireAccountAdminAccess(w, r) {
		return
	}
	h.serveComputeOps(w, r, "local-account-admin")
}

func (h *CommercialOpsHandler) serveComputeOps(w http.ResponseWriter, r *http.Request, service string) {
	w.Header().Set("Cache-Control", "no-store")
	event := &types.CommercialOperatorEvent{Service: service, Action: "compute_ops.read", TargetType: "compute_ops"}
	respond := func(code int, value any) {
		event.StatusCode = code
		if h.store != nil {
			if err := h.store.RecordCommercialOperatorEvent(event); err != nil {
				log.Print("failed to audit compute operations read")
			}
		}
		writeJSON(w, code, value)
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		respond(405, map[string]string{"error": "method not allowed"})
		return
	}
	q, ok := parseComputeQuery(r.URL.RawQuery, time.Now())
	if !ok {
		respond(400, map[string]string{"error": "invalid compute query"})
		return
	}
	event.TargetRef = q.view + ":" + q.period
	if q.id != "" {
		event.TargetRef += ":" + q.id
	}
	reader, ok := h.store.(store.ComputeOpsReader)
	if !ok {
		respond(503, map[string]string{"error": "compute reports unavailable"})
		return
	}
	data, err := h.computeOps.load(r.Context(), reader, q)
	if errors.Is(err, errComputeBusy) {
		w.Header().Set("Retry-After", "5")
		respond(429, map[string]string{"error": "compute reports busy"})
		return
	}
	if err != nil {
		respond(503, map[string]string{"error": "compute reports unavailable"})
		return
	}
	if data == nil {
		respond(404, map[string]string{"error": "rental not found"})
		return
	}
	if s, ok := data.(*store.ComputeSnapshot); ok {
		if q.view == "overview" {
			respond(200, s.Overview)
		} else {
			respond(200, q.page(s))
		}
		return
	}
	respond(200, data)
}
