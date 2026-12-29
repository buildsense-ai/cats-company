package server

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestCommercialPlanReconcileWaitsForRelayClassification(t *testing.T) {
	var mode atomic.Int32
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch mode.Load() {
		case 0:
			w.WriteHeader(http.StatusServiceUnavailable)
			fmt.Fprint(w, `{"error":"unavailable"}`)
		case 1:
			fmt.Fprint(w, `{"models":["gpt-6.1-sol"]}`)
		default:
			fmt.Fprint(w, `{"models":["gpt-6.1-sol"],"internal_only":["gpt-6.2-sol"],"source":"adapter"}`)
		}
	}))
	defer relay.Close()
	catalog := newTestCatalog(t, relay)
	catalog.writeSnapshot([]string{"gpt-6.1-sol"}, []string{"gpt-6.2-sol"}, true, nil, false)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if _, source, err := catalog.Models(ctx); err != nil || source != "snapshot" {
		t.Fatalf("fallback read: source=%s err=%v", source, err)
	}

	var writes atomic.Int32
	applied := make(chan error, 1)
	catalog.startPlanReconcile(ctx, 10*time.Millisecond, func(_ context.Context, models, internal []string, known bool) error {
		writes.Add(1)
		if !known || len(models) != 1 || models[0] != "gpt-6.1-sol" || len(internal) != 1 || internal[0] != "gpt-6.2-sol" {
			applied <- fmt.Errorf("unexpected reconcile input: models=%v internal=%v known=%t", models, internal, known)
		} else {
			applied <- nil
		}
		return nil
	})
	if n := writes.Load(); n != 0 {
		t.Fatalf("snapshot triggered %d writes", n)
	}
	mode.Store(1)
	if catalog.reconcilePlans(ctx, func(context.Context, []string, []string, bool) error {
		writes.Add(1)
		return nil
	}) || writes.Load() != 0 {
		t.Fatal("unclassified live catalog reached the reconciler")
	}
	mode.Store(2)
	select {
	case err := <-applied:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("startup retry did not pick up the classified catalog")
	}
}

func TestCommercialPlanReconcileAcceptsExplicitEmptyInternalList(t *testing.T) {
	relay, _ := catalogTestServer(t, []string{"gpt-6.1-sol"}, http.StatusOK)
	catalog := newTestCatalog(t, relay)
	called := false
	ok := catalog.reconcilePlans(context.Background(), func(_ context.Context, models, internal []string, known bool) error {
		called = true
		if !known || len(models) != 1 || len(internal) != 0 {
			t.Fatalf("reconcile input: models=%v internal=%v known=%t", models, internal, known)
		}
		return nil
	})
	if !ok || !called {
		t.Fatal("authoritative empty internal list did not reach the reconciler")
	}
}
