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

func TestECSRentalBackendForNeverFallsBack(t *testing.T) {
	primary := &ecsLifecycleCloud{}
	secondary := &ecsLifecycleCloud{}
	h := &ECSRentalHandler{
		cloud:  primary,
		clouds: map[string]ecsCloud{"ctyun": primary, "aliyun": secondary},
	}
	if got, err := h.backendFor(""); err != nil || got != primary {
		t.Fatalf("backendFor(\"\") = %p, %v; want the default backend", got, err)
	}
	if got, err := h.backendFor(" aliyun "); err != nil || got != secondary {
		t.Fatalf("backendFor(\" aliyun \") = %p, %v; want the aliyun backend", got, err)
	}
	// Unlike cloudFor, a caller that names another cloud must not silently
	// land on ctyun: it would create the machine on the wrong provider.
	if _, err := h.backendFor("gpu"); err == nil {
		t.Fatal("backendFor(\"gpu\") returned no error, want a rejection")
	}
}

func TestECSRentalSpecProviderSurvivesTheRequest(t *testing.T) {
	var spec ecsRentalMachineSpec
	raw := `{"flavor":"ecs.gn7i-c8g1.2xlarge","provider":"aliyun","duration_seconds":900}`
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		t.Fatal(err)
	}
	if spec.Provider != "aliyun" {
		t.Fatalf("provider = %q, want aliyun", spec.Provider)
	}
	if spec.Spec.FlavorName != "ecs.gn7i-c8g1.2xlarge" {
		t.Fatalf("flavor = %q", spec.Spec.FlavorName)
	}
	if spec.DurationSeconds != 900 {
		t.Fatalf("duration = %d", spec.DurationSeconds)
	}
	// A request without a provider keeps the historical behaviour.
	var legacy ecsRentalMachineSpec
	if err := json.Unmarshal([]byte(`{"flavor":"s8e.large.2","duration_seconds":600}`), &legacy); err != nil {
		t.Fatal(err)
	}
	if legacy.Provider != "" {
		t.Fatalf("legacy provider = %q, want empty", legacy.Provider)
	}
}
