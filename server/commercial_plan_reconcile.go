package server

import (
	"context"
	"log"
	"time"
)

// StartPlanReconcile runs a bounded startup pass, then retries in the background
// until both the relay classification and the database write succeed.
func (c *CommercialModelCatalog) StartPlanReconcile(ctx context.Context, reconcile func(context.Context, []string, []string, bool) error) {
	c.startPlanReconcile(ctx, 15*time.Second, reconcile)
}

func (c *CommercialModelCatalog) startPlanReconcile(ctx context.Context, retryInterval time.Duration, reconcile func(context.Context, []string, []string, bool) error) {
	if c.reconcilePlans(ctx, reconcile) {
		return
	}
	go func() {
		ticker := time.NewTicker(retryInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if c.reconcilePlans(ctx, reconcile) {
					return
				}
			}
		}
	}()
}

func (c *CommercialModelCatalog) reconcilePlans(ctx context.Context, reconcile func(context.Context, []string, []string, bool) error) bool {
	attempt, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	models, internal, known, _, _, source, err := c.catalog(attempt, true)
	if err != nil {
		log.Printf("commercial plan model reconcile deferred: relay catalog unavailable: %v", err)
		return false
	}
	if (source != "live" && source != "memory") || !known {
		log.Printf("commercial plan model reconcile deferred: relay classification unavailable source=%s known=%t", source, known)
		return false
	}
	if err := reconcile(attempt, models, internal, known); err != nil {
		log.Printf("commercial plan model reconcile failed: %v", err)
		return false
	}
	log.Printf("commercial plan model reconcile done: catalog=%d models internal_only=%d known=%t source=%s", len(models), len(internal), known, source)
	return true
}
