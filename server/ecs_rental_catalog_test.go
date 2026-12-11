package server

import (
	"context"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

func TestECSRentalCatalogFiltersAndPages(t *testing.T) {
	f := []rental.Flavor{{ID: "b", Name: "b", CPUInfo: "x86"}, {ID: "b", Name: "b", CPUInfo: "x86"}, {ID: "a", Name: "a", CPUInfo: "amd64"}, {ID: "arm", Name: "arm", CPUInfo: "aarch64"}, {ID: "gpu", Name: "gpu", GPUCount: 1, GPUType: "A10"}}
	c := rental.Catalog{Flavors: f, Images: []rental.Image{{ID: "img", MinDiskGB: 40}}, SystemDisks: []rental.DiskLimit{{Type: "SAS", MaxGB: 100}}}
	h := ECSRentalHandler{cloud: ecsCatalogTestCloud{catalog: c}, cfg: ecsRentalConfig{AllAccounts: true}}
	args := ecsRentalArgs{Action: "catalog", CatalogQuery: ecsCatalogQuery{Kind: "cpu", Limit: 1, ImageID: "img"}}
	get := func() map[string]any {
		t.Helper()
		r, raw, err := h.call(t.Context(), 7, 0, args)
		if err != nil || r == nil || r.IsError {
			t.Fatalf("catalog failed: %v %v", r, err)
		}
		return raw.(map[string]any)["catalog"].(map[string]any)
	}
	first := get()
	if counts := first["flavor_counts"].(map[string]int); counts["total"] != 4 || counts["cpu"] != 3 || counts["gpu"] != 1 || counts["compatible"] != 2 {
		t.Fatal(counts)
	}
	if first["next_offset"] != 1 || first["matched_flavors"] != 2 || first["flavors"].([]ecsCatalogFlavor)[0].Name != "a" {
		t.Fatal(first)
	}
	args.CatalogQuery.Offset = 1
	second := get()
	if second["next_offset"] != nil || second["flavors"].([]ecsCatalogFlavor)[0].Name != "b" {
		t.Fatal(second)
	}
	args.CatalogQuery = ecsCatalogQuery{IncludeIncompatible: true, Kind: "gpu", GPUModel: "a10"}
	if got := get()["flavors"].([]ecsCatalogFlavor); len(got) != 1 || got[0].Issue != "gpu_driver_unverified" {
		t.Fatal(got)
	}
	args.CatalogQuery = ecsCatalogQuery{IncludeIncompatible: true, Architecture: "arm"}
	if got := get()["flavors"].([]ecsCatalogFlavor); len(got) != 1 || got[0].Issue != "no_compatible_image" {
		t.Fatal(got)
	}
}

type ecsNATQuoteCloud struct {
	ecsCloud
	price rental.Price
}

func (c ecsNATQuoteCloud) Quote(_ context.Context, _ rental.Spec) (rental.Price, error) {
	return c.price, nil
}

func TestECSRentalSharedNATQuoteDoesNotHoldEgress(t *testing.T) {
	cloud := ecsNATQuoteCloud{price: rental.Price{HourlyUnits: 35_200_000, SharedNAT: true}}
	h := ECSRentalHandler{cloud: cloud, cfg: ecsRentalConfig{MaxMachines: 1, MaxDurationSeconds: 3600, GraceSeconds: 30}}
	q := ecsRentalRequest{Machines: []ecsRentalMachineSpec{{Spec: rental.Spec{BandwidthMbps: 10}, DurationSeconds: 1200, EgressBudgetGB: 1}}}
	r, doc, err := h.quote(t.Context(), 7, 0, q, time.Now())
	if err != nil || r.MaxUnits != 17_893_334 {
		t.Fatalf("quote = %v, err=%v", r.MaxUnits, err)
	}
	parts := rentalView(r, doc, time.Now())["reserve_breakdown"].(ecsRentalReserveBreakdown)
	if parts.EgressUnits != 0 || parts.total() != r.MaxUnits {
		t.Fatal(parts)
	}
	cloud.price.SharedNAT = false
	h.cloud = cloud
	if _, _, err := h.quote(t.Context(), 7, 0, q, time.Now()); err == nil {
		t.Fatal("unexplained zero public egress price accepted")
	}
}
