package server

import (
	"context"
	"log"
	"time"
)

// modelCreditAdmissionGrace keeps an abandoned postpaid admission long enough
// that a delayed settle still wins; only older receipts are closed.
const modelCreditAdmissionGrace = 7 * 24 * time.Hour

// ModelCreditExpiryReleaser returns only expired holds with confirmed zero
// usage, plus abandoned admissions that never held units. Unknown upstream
// usage is deliberately excluded by the ledger implementation.
type ModelCreditExpiryReleaser interface {
	ReleaseExpiredModelCredits(context.Context, time.Time, int) (int, error)
	ReleaseAbandonedModelCreditAdmissions(context.Context, time.Time, int) (int, error)
}

func StartModelCreditExpiryReaper(ctx context.Context, ledger ModelCreditExpiryReleaser) {
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			if ctx.Err() != nil {
				return
			}
			now := time.Now().UTC()
			batchCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
			count, err := ledger.ReleaseExpiredModelCredits(batchCtx, now, 100)
			closed := 0
			if err == nil {
				// A postpaid admission parks a zero-unit receipt and debits
				// nothing, so closing it returns no credits and writes no
				// ledger event; it only stops the row from counting as an open
				// hold forever once its task can no longer settle.
				closed, err = ledger.ReleaseAbandonedModelCreditAdmissions(batchCtx, now.Add(-modelCreditAdmissionGrace), 100)
			}
			cancel()
			if err != nil && ctx.Err() == nil {
				log.Printf("model credit expiry release failed: %v", err)
			} else {
				if count > 0 {
					log.Printf("model credit confirmed-zero expiry released: count=%d", count)
				}
				if closed > 0 {
					log.Printf("model credit abandoned admissions closed: count=%d", closed)
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}
