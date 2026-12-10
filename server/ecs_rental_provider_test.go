package server

import (
	"encoding/json"
	"testing"
)

func TestECSRentalRoutesByMachineProvider(t *testing.T) {
	primary := &ecsLifecycleCloud{}
	secondary := &ecsLifecycleCloud{}
	h := &ECSRentalHandler{
		cloud:  primary,
		clouds: map[string]ecsCloud{"ctyun": primary, "gpu": secondary},
	}
	cases := []struct {
		name     string
		provider string
		want     ecsCloud
	}{
		{"empty falls back to the default backend", "", primary},
		{"explicit primary provider", "ctyun", primary},
		{"registered secondary provider", "gpu", secondary},
		{"unknown provider falls back to the default", "nope", primary},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := h.cloudFor(tc.provider); got != tc.want {
				t.Fatalf("cloudFor(%q) = %p, want %p", tc.provider, got, tc.want)
			}
		})
	}
}

func TestECSRentalMachineProviderSurvivesTheDocument(t *testing.T) {
	raw, err := json.Marshal(ecsRentalMachine{Name: "cats-rent-test-01", Provider: "gpu"})
	if err != nil {
		t.Fatal(err)
	}
	var decoded ecsRentalMachine
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Provider != "gpu" {
		t.Fatalf("provider after round trip = %q", decoded.Provider)
	}
	// Rentals written before the field existed decode with an empty provider,
	// which routes to the configured default.
	var legacy ecsRentalMachine
	if err := json.Unmarshal([]byte(`{"name":"cats-rent-legacy-01"}`), &legacy); err != nil {
		t.Fatal(err)
	}
	if legacy.Provider != "" {
		t.Fatalf("legacy provider = %q, want empty", legacy.Provider)
	}
}
