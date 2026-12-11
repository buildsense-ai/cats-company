package server

import (
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
	"github.com/openchat/openchat/server/store"
)

func TestECSRentalPurchaseAndStartup(t *testing.T) {
	if mode, err := normalizeECSPurchaseMode("", ""); err != nil || mode != rental.PurchaseOnDemand {
		t.Fatalf("legacy default: %q, %v", mode, err)
	}
	if _, err := normalizeECSPurchaseMode("ctyun", rental.PurchaseSpot); err == nil {
		t.Fatal("unsupported provider accepted spot")
	}
	if mode, err := normalizeECSPurchaseMode("aliyun", rental.PurchaseSpot); err != nil || mode != rental.PurchaseSpot {
		t.Fatalf("Aliyun spot: %q, %v", mode, err)
	}
	if len(ecsPurchaseOptions("aliyun")) != 2 || len(ecsPurchaseOptions("ctyun")) != 1 {
		t.Fatal("purchase modes do not match provider capabilities")
	}
	confirmed := time.Now().UTC()
	now := confirmed.Add(90 * time.Second)
	r := store.ECSRental{State: store.ECSRentalProvisioning, ConfirmedAt: confirmed}
	doc := ecsRentalDocument{Machines: []ecsRentalMachine{
		{State: "ready", ReadyAt: now, Delivered: true}, {State: "provisioning"},
	}}
	view := rentalView(r, doc, now)
	window := view["startup"].(map[string]any)
	if window["wait_for_state"] != "ready" || window["deadline_at"] != confirmed.Add(ecsProvisionTTL) || window["remaining_seconds"] != 510 || window["poll_after_seconds"] != 10 {
		t.Fatalf("startup window: %+v", window)
	}
	if view["machines"].([]map[string]any)[0]["startup_elapsed_seconds"] != 90 {
		t.Fatal("delivered machine is missing measured startup time")
	}
	if late := ecsRentalStartupWindow(confirmed, confirmed.Add(time.Hour)); late["remaining_seconds"] != 0 {
		t.Fatalf("startup remaining time did not clamp: %+v", late)
	}
}

func TestECSRentalSpotDisappearanceStopsDelivery(t *testing.T) {
	cloud := &ecsLifecycleCloud{resourceGone: true}
	h := &ECSRentalHandler{clouds: map[string]ecsCloud{"aliyun": cloud}}
	now := time.Now().UTC()
	m := ecsRentalMachine{State: "ready", Provider: "aliyun", Delivered: true, Ciphertext: "encrypted"}
	m.Spec.PurchaseMode = rental.PurchaseSpot
	h.advanceMachine(t.Context(), 1, &m, now)
	if m.State != "releasing" || m.Ciphertext != "" || !m.NextCheck.Equal(now) || !m.Delivered {
		t.Fatalf("spot cleanup not scheduled: state=%s next=%v", m.State, m.NextCheck)
	}
}
