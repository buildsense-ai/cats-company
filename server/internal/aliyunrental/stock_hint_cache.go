package aliyunrental

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
	"golang.org/x/sync/singleflight"
)

const (
	stockHintFreshTTL     = 20 * time.Second
	stockHintFailureTTL   = 5 * time.Second
	stockHintMaxStale     = 2 * time.Minute
	stockHintBurst        = 12.0
	stockHintPerSecond    = 0.5
	stockHintQueryTimeout = 12 * time.Second
)

// ErrStockQueryLimited means the process-wide stock refresh budget was used up
// and no sufficiently recent result exists for this SKU.
var ErrStockQueryLimited = errors.New("aliyun stock query temporarily limited")

type stockHintCache struct {
	mu      sync.Mutex
	group   singleflight.Group
	entries map[string]stockHintEntry
	tokens  float64
	tokenAt time.Time
}

type stockHintEntry struct {
	value     rental.Stock
	err       error
	successAt time.Time
	expires   time.Time
	hasValue  bool
}

// Stock returns a short-lived stock hint. Concurrent callers for the same SKU
// share one provider query; failures preserve a recent successful hint and
// back off briefly. It never reserves inventory.
func (c *Client) Stock(ctx context.Context, spec rental.Spec) (rental.Stock, error) {
	if err := c.validateRentalSpec(spec); err != nil {
		return rental.Stock{Status: "unknown"}, err
	}
	key := strings.Join([]string{spec.FlavorName, spec.PurchaseMode, spec.SystemDiskType}, "\x00")
	return c.stockHints.get(ctx, key, c.now, func(queryCtx context.Context) (rental.Stock, error) {
		return c.stockLive(queryCtx, spec)
	})
}

func (h *stockHintCache) get(ctx context.Context, key string, now func() time.Time, fetch func(context.Context) (rental.Stock, error)) (rental.Stock, error) {
	if v, err, ok := h.lookup(key, now()); ok {
		return v, err
	}
	ch := h.group.DoChan(key, func() (any, error) {
		at := now()
		if v, err, ok := h.lookup(key, at); ok {
			return v, err
		}
		if !h.takeToken(at) {
			if v, ok := h.stale(key, at); ok {
				return v, nil
			}
			return rental.Stock{}, ErrStockQueryLimited
		}
		queryCtx, cancel := context.WithTimeout(context.Background(), stockHintQueryTimeout)
		defer cancel()
		v, err := fetch(queryCtx)
		finished := now()
		if err != nil {
			if old, ok := h.stale(key, finished); ok {
				h.store(key, stockHintEntry{value: old, successAt: h.successAt(key, finished), expires: finished.Add(stockHintFailureTTL), hasValue: true})
				return old, nil
			}
			h.store(key, stockHintEntry{err: err, expires: finished.Add(stockHintFailureTTL)})
			return rental.Stock{}, err
		}
		h.store(key, stockHintEntry{value: v, successAt: finished, expires: finished.Add(stockHintFreshTTL), hasValue: true})
		return v, nil
	})
	select {
	case <-ctx.Done():
		return rental.Stock{Status: "unknown"}, ctx.Err()
	case result := <-ch:
		if result.Err != nil {
			return rental.Stock{Status: "unknown"}, result.Err
		}
		return result.Val.(rental.Stock), nil
	}
}

func (h *stockHintCache) lookup(key string, now time.Time) (rental.Stock, error, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	entry, ok := h.entries[key]
	if !ok || !now.Before(entry.expires) {
		return rental.Stock{}, nil, false
	}
	if entry.hasValue {
		return entry.value, nil, true
	}
	if entry.err != nil {
		return rental.Stock{}, entry.err, true
	}
	return rental.Stock{}, nil, false
}

func (h *stockHintCache) stale(key string, now time.Time) (rental.Stock, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	entry, ok := h.entries[key]
	if !ok || !entry.hasValue || entry.successAt.IsZero() || now.Sub(entry.successAt) > stockHintMaxStale || now.Before(entry.successAt) {
		return rental.Stock{}, false
	}
	return entry.value, true
}

func (h *stockHintCache) successAt(key string, now time.Time) time.Time {
	h.mu.Lock()
	defer h.mu.Unlock()
	if entry, ok := h.entries[key]; ok && entry.hasValue && !entry.successAt.IsZero() && now.Sub(entry.successAt) <= stockHintMaxStale && !now.Before(entry.successAt) {
		return entry.successAt
	}
	return time.Time{}
}

func (h *stockHintCache) store(key string, entry stockHintEntry) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.entries == nil {
		h.entries = make(map[string]stockHintEntry)
	}
	h.entries[key] = entry
}

func (h *stockHintCache) takeToken(now time.Time) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.tokenAt.IsZero() {
		h.tokens = stockHintBurst
		h.tokenAt = now
	} else if elapsed := now.Sub(h.tokenAt).Seconds(); elapsed > 0 {
		h.tokens = min(stockHintBurst, h.tokens+elapsed*stockHintPerSecond)
		h.tokenAt = now
	}
	if h.tokens < 1 {
		return false
	}
	h.tokens--
	return true
}
