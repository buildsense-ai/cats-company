package ctyunrental

import "testing"

func TestCPUArchFoldsProviderLabels(t *testing.T) {
	cases := []struct {
		label string
		want  string
	}{
		{"", "x86"},
		{"x86", "x86"},
		{"X86", "x86"},
		{"Intel", "x86"},
		{"amd64", "x86"},
		{"Hygon", "hygon"},
		{"海光", "hygon"},
		{"ARM", "arm"},
		{"aarch64", "arm"},
		{"鲲鹏", "arm"},
		{"kunpeng", "arm"},
		{"sparc", "sparc"},
	}
	for _, tc := range cases {
		if got := cpuArch(tc.label); got != tc.want {
			t.Fatalf("cpuArch(%q) = %q, want %q", tc.label, got, tc.want)
		}
	}
}

func TestCPUArchMatchesHonoursTheConfiguredImage(t *testing.T) {
	if !cpuArchMatches("x86", "") {
		t.Fatal("an empty image architecture must be treated as x86")
	}
	if !cpuArchMatches("Intel", "x86") {
		t.Fatal("Intel labels must match an x86 image")
	}
	if cpuArchMatches("Hygon", "x86") {
		t.Fatal("a Hygon flavor must not match an x86 image")
	}
	if cpuArchMatches("ARM", "") {
		t.Fatal("an ARM flavor must not match the default x86 image")
	}
}
