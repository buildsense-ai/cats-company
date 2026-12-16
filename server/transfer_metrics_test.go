package server

import (
	"context"
	"maps"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

type transferSinkFunc func(context.Context, time.Time, map[string][2]int64) error

func (f transferSinkFunc) AddComputeTransfers(ctx context.Context, hour time.Time, counts map[string][2]int64) error {
	return f(ctx, hour, counts)
}

func checkTransferCounts(t *testing.T, m *transferMetrics, want map[string][2]int64) {
	t.Helper()
	got := make(map[string][2]int64)
	m.flush(transferSinkFunc(func(_ context.Context, _ time.Time, counts map[string][2]int64) error {
		for event, c := range counts {
			prev := got[event]
			got[event] = [2]int64{prev[0] + c[0], prev[1] + c[1]}
		}
		return nil
	}), false)
	if !maps.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestTransferMetricsConcurrentShutdown(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		up := &UploadHandler{}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		var batches []map[string][2]int64
		StartTransferMetrics(ctx, transferSinkFunc(func(ctx context.Context, hour time.Time, counts map[string][2]int64) error {
			if hour != time.Now().UTC().Truncate(time.Hour) || ctx.Err() != nil {
				t.Error("invalid bucket or cancelled drain")
			}
			batches = append(batches, counts)
			if len(batches) == 1 {
				<-ctx.Done() // stalled database must not hold the producer lock
				return ctx.Err()
			}
			return nil
		}), up)
		defer up.StopTransferMetrics()
		h := &ECSRentalHandler{}
		h.UseChatLinks(up)
		up.metrics.record("download_granted", 100)
		up.metrics.record("not_allowed", 100)
		up.metrics.record("archive_saved", -1)
		time.Sleep(29 * time.Second)
		if len(batches) != 0 {
			t.Fatal("flushed early")
		}
		time.Sleep(time.Second)
		synctest.Wait()
		if len(batches) != 1 || !maps.Equal(batches[0], map[string][2]int64{"download_granted": {1, 0}}) {
			t.Fatal("unexpected first batch")
		}
		var wg sync.WaitGroup
		for range 64 {
			wg.Go(func() {
				for range 100 {
					h.metrics.record("archive_saved", 5)
					up.metrics.record("direct_completed", 7)
				}
			})
		}
		wg.Wait()
		cancel()
		start := time.Now()
		<-up.metrics.done
		if time.Since(start) != transferFlushTimeout || len(batches) != 2 || !maps.Equal(batches[1], map[string][2]int64{
			"archive_saved": {6400, 32000}, "direct_completed": {6400, 44800},
		}) {
			t.Fatalf("unexpected shutdown batches %v", batches)
		}
	})
}

func TestTransferMetricsHourBoundary(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		hour := time.Now().UTC().Truncate(time.Hour)
		m := &transferMetrics{}
		for range 3 {
			m.record("input_completed", 10)
			time.Sleep(time.Hour)
		}
		if len(m.pending) != 2 || m.pending[hour]["input_completed"] != [2]int64{1, 10} || m.pending[hour.Add(time.Hour)]["input_completed"] != [2]int64{1, 10} {
			t.Fatal("wrong bucket or unbounded queue")
		}
	})
}
