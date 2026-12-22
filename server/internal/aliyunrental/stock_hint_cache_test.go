package aliyunrental

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

func stockHintTestClock(start time.Time) (func() time.Time, func(time.Duration)) {
	var ticks atomic.Int64
	ticks.Store(start.UnixNano())
	now := func() time.Time { return time.Unix(0, ticks.Load()).UTC() }
	advance := func(d time.Duration) { ticks.Add(int64(d)) }
	return now, advance
}

func TestStockHintCacheCoalescesAndExpires(t *testing.T) {
	now, advance := stockHintTestClock(time.Date(2026, 12, 22, 7, 0, 0, 0, time.UTC))
	var calls atomic.Int32
	started := make(chan struct{})
	release := make(chan struct{})
	var startOnce sync.Once
	fetch := func(context.Context) (rental.Stock, error) {
		calls.Add(1)
		startOnce.Do(func() { close(started) })
		<-release
		return rental.Stock{Status: "in_stock", CheckedAt: now(), InStock: 1}, nil
	}
	cache := &stockHintCache{}
	var wg sync.WaitGroup
	errs := make(chan error, 24)
	for range 24 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, err := cache.get(context.Background(), "sku-a", now, fetch)
			if err != nil || got.Status != "in_stock" || got.InStock != 1 {
				errs <- errors.New("unexpected stock hint")
			}
		}()
	}
	<-started
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	if calls.Load() != 1 {
		t.Fatalf("concurrent stock queries = %d, want 1", calls.Load())
	}
	advance(19 * time.Second)
	if _, err := cache.get(context.Background(), "sku-a", now, fetch); err != nil || calls.Load() != 1 {
		t.Fatalf("fresh cache failed before TTL: calls=%d err=%v", calls.Load(), err)
	}
	advance(2 * time.Second)
	if _, err := cache.get(context.Background(), "sku-a", now, fetch); err != nil || calls.Load() != 2 {
		t.Fatalf("expired cache was not refreshed: calls=%d err=%v", calls.Load(), err)
	}
}

func TestStockHintCacheUsesRecentSuccessStaleAndBacksOff(t *testing.T) {
	now, advance := stockHintTestClock(time.Date(2026, 12, 22, 7, 0, 0, 0, time.UTC))
	var calls atomic.Int32
	fail := atomic.Bool{}
	boom := errors.New("provider timeout")
	fetch := func(context.Context) (rental.Stock, error) {
		calls.Add(1)
		if fail.Load() {
			return rental.Stock{}, boom
		}
		return rental.Stock{Status: "in_stock", CheckedAt: now(), InStock: 1}, nil
	}
	cache := &stockHintCache{}
	first, err := cache.get(context.Background(), "sku-a", now, fetch)
	if err != nil || first.Status != "in_stock" {
		t.Fatalf("first=%+v err=%v", first, err)
	}
	advance(21 * time.Second)
	fail.Store(true)
	got, err := cache.get(context.Background(), "sku-a", now, fetch)
	if err != nil || got.Status != "in_stock" || calls.Load() != 2 {
		t.Fatalf("stale fallback got=%+v calls=%d err=%v", got, calls.Load(), err)
	}
	advance(2 * time.Second)
	if got, err := cache.get(context.Background(), "sku-a", now, fetch); err != nil || got.Status != "in_stock" || calls.Load() != 2 {
		t.Fatalf("failure backoff failed got=%+v calls=%d err=%v", got, calls.Load(), err)
	}
	advance(4 * time.Second)
	if got, err := cache.get(context.Background(), "sku-a", now, fetch); err != nil || got.Status != "in_stock" || calls.Load() != 3 {
		t.Fatalf("post-backoff retry failed got=%+v calls=%d err=%v", got, calls.Load(), err)
	}
}

func TestStockHintCacheNegativeBackoff(t *testing.T) {
	now, advance := stockHintTestClock(time.Date(2026, 12, 22, 7, 0, 0, 0, time.UTC))
	var calls atomic.Int32
	boom := errors.New("provider timeout")
	fetch := func(context.Context) (rental.Stock, error) {
		calls.Add(1)
		return rental.Stock{}, boom
	}
	cache := &stockHintCache{}
	if _, err := cache.get(context.Background(), "sku-bad", now, fetch); !errors.Is(err, boom) {
		t.Fatalf("err=%v", err)
	}
	if _, err := cache.get(context.Background(), "sku-bad", now, fetch); !errors.Is(err, boom) || calls.Load() != 1 {
		t.Fatalf("error was not cached: calls=%d err=%v", calls.Load(), err)
	}
	advance(6 * time.Second)
	if _, err := cache.get(context.Background(), "sku-bad", now, fetch); !errors.Is(err, boom) || calls.Load() != 2 {
		t.Fatalf("expired error cache did not retry: calls=%d err=%v", calls.Load(), err)
	}
}

func TestStockHintCacheRateLimitsDistinctKeys(t *testing.T) {
	now, advance := stockHintTestClock(time.Date(2026, 12, 22, 7, 0, 0, 0, time.UTC))
	var calls atomic.Int32
	fetch := func(context.Context) (rental.Stock, error) {
		calls.Add(1)
		return rental.Stock{Status: "sold_out", CheckedAt: now()}, nil
	}
	cache := &stockHintCache{}
	for i := range int(stockHintBurst) {
		if _, err := cache.get(context.Background(), string(rune('a'+i)), now, fetch); err != nil {
			t.Fatalf("burst key %d: %v", i, err)
		}
	}
	if _, err := cache.get(context.Background(), "limited", now, fetch); !errors.Is(err, ErrStockQueryLimited) {
		t.Fatalf("want rate limited, got %v", err)
	}
	if calls.Load() != int32(stockHintBurst) {
		t.Fatalf("calls=%d want=%d", calls.Load(), int(stockHintBurst))
	}
	advance(2 * time.Second)
	if _, err := cache.get(context.Background(), "limited", now, fetch); err != nil || calls.Load() != int32(stockHintBurst)+1 {
		t.Fatalf("token did not refill: calls=%d err=%v", calls.Load(), err)
	}
}
