package server

import (
	"context"
	"log"
	"sync"
	"time"
)

type transferSink interface {
	AddComputeTransfers(context.Context, time.Time, map[string][2]int64) error
}

const transferFlushTimeout = 3 * time.Second

// A single writer drains at most two UTC hours (a tick crossing the hour).
// Never buffer requests, file metadata, or identifiers, including on DB failure.
type transferMetrics struct {
	mu      sync.Mutex
	pending map[time.Time]map[string][2]int64
	closed  bool
	stop    context.CancelFunc
	done    chan struct{}
}

// StartTransferMetrics is called once at startup, before UseChatLinks and serving.
// Adapters without compute metrics support leave collection disabled.
func StartTransferMetrics(ctx context.Context, db any, up *UploadHandler) {
	sink, ok := db.(transferSink)
	if !ok || up == nil || up.metrics != nil {
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	m := &transferMetrics{stop: cancel, done: make(chan struct{})}
	up.metrics = m
	go func() {
		defer close(m.done)
		tick := time.NewTicker(30 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-tick.C:
				m.flush(sink, false)
			case <-ctx.Done():
				m.flush(sink, true)
				return
			}
		}
	}()
}

// StopTransferMetrics may be deferred after StartTransferMetrics to wait for
// the final drain before closing the DB or returning from main.
func (h *UploadHandler) StopTransferMetrics() {
	if m := h.metrics; m != nil {
		m.stop()
		select {
		case <-m.done:
		case <-time.After(2 * transferFlushTimeout): // in-flight tick plus final drain
		}
	}
}

func (m *transferMetrics) record(event string, size int64) {
	if m == nil {
		return
	}
	switch event {
	case "direct_completed", "input_completed", "archive_saved", "download_saved":
		if size < 0 {
			return
		}
	case "direct_started", "direct_rejected", "direct_aborted", "direct_error",
		"input_started", "input_error", "archive_error", "download_granted", "download_denied",
		"download_failed", "download_resumed", "download_cancelled":
		size = 0
	default:
		return
	}
	hour := time.Now().UTC().Truncate(time.Hour)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	if m.pending == nil {
		m.pending = make(map[time.Time]map[string][2]int64)
	}
	counts := m.pending[hour]
	if counts == nil {
		if len(m.pending) >= 2 { // clock jumps or stalled adapter
			return
		}
		counts = make(map[string][2]int64)
		m.pending[hour] = counts
	}
	c := counts[event]
	counts[event] = [2]int64{c[0] + 1, c[1] + size}
}

func (m *transferMetrics) flush(sink transferSink, final bool) {
	m.mu.Lock()
	batch := m.pending
	m.pending = nil
	m.closed = final
	m.mu.Unlock()
	if len(batch) == 0 {
		return
	}
	// Independent of the shutdown signal. Additive writes cannot safely be
	// retried after an ambiguous commit; drop failed batches, never log errors.
	ctx, cancel := context.WithTimeout(context.Background(), transferFlushTimeout)
	defer cancel()
	for hour, counts := range batch {
		if sink.AddComputeTransfers(ctx, hour, counts) != nil {
			log.Print("transfer metrics batch write failed; not retrying")
		}
	}
}
