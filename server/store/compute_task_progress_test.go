package store

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestComputeTaskProgressNormalizedKeepsSmallFieldsIntact(t *testing.T) {
	in := ComputeTaskProgress{
		Phase:      "slurm_running",
		SlurmJobID: "63",
		Output:     "OMP_NUM_THREADS=128\nmatrix done in 4s",
		Problem:    "shrink: node returned 500",
	}
	got := in.Normalized()
	if got.Output != in.Output {
		t.Fatalf("small output must not be touched: %q", got.Output)
	}
	if got.Problem != in.Problem {
		t.Fatalf("small problem must not be touched: %q", got.Problem)
	}
	if got.Phase != in.Phase || got.SlurmJobID != in.SlurmJobID {
		t.Fatalf("unrelated fields must survive normalization: %+v", got)
	}
}

func TestComputeTaskProgressNormalizedKeepsOutputTail(t *testing.T) {
	head := strings.Repeat("a", ComputeTaskOutputLimit)
	tail := "\nFINAL: result=42"
	in := ComputeTaskProgress{Output: head + tail}

	got := in.Normalized()

	if len(got.Output) > ComputeTaskOutputLimit+len("…") {
		t.Fatalf("output still too long: %d bytes", len(got.Output))
	}
	if !strings.HasPrefix(got.Output, "…") {
		t.Fatalf("trimmed output must announce the cut: %q", got.Output[:10])
	}
	if !strings.HasSuffix(got.Output, tail) {
		t.Fatalf("the end of the job log must survive: %q", got.Output[len(got.Output)-len(tail):])
	}
}

func TestComputeTaskProgressNormalizedNeverSplitsARune(t *testing.T) {
	// 三个字节一个字符：任何按字节硬切的边界都有机会落在字符中间。
	in := ComputeTaskProgress{Output: strings.Repeat("张", ComputeTaskOutputLimit), Problem: strings.Repeat("错", ComputeTaskProblemLimit)}
	got := in.Normalized()
	if !utf8.ValidString(got.Output) {
		t.Fatalf("output is not valid UTF-8 (%d bytes)", len(got.Output))
	}
	if !utf8.ValidString(got.Problem) {
		t.Fatalf("problem is not valid UTF-8 (%d bytes)", len(got.Problem))
	}
	if !strings.HasPrefix(got.Problem, strings.Repeat("错", 3)) {
		t.Fatalf("problem must keep its head: %q", got.Problem[:10])
	}
	if !strings.HasSuffix(got.Problem, "…") {
		t.Fatalf("trimmed problem must announce the cut: %q", got.Problem[len(got.Problem)-10:])
	}
	if !strings.HasSuffix(got.Output, "张") {
		t.Fatalf("output must keep whole runes at the tail: %q", got.Output[:10])
	}
}

func TestComputeTaskProgressNormalizedKeepsProblemHead(t *testing.T) {
	in := ComputeTaskProgress{Problem: "expand: " + strings.Repeat("x", ComputeTaskProblemLimit)}
	got := in.Normalized()
	if len(got.Problem) > ComputeTaskProblemLimit+len("…") {
		t.Fatalf("problem still too long: %d bytes", len(got.Problem))
	}
	if !strings.HasPrefix(got.Problem, "expand: ") {
		t.Fatalf("the phase label explains the failure, it must survive: %q", got.Problem[:20])
	}
	if !strings.HasSuffix(got.Problem, "…") {
		t.Fatalf("trimmed problem must announce the cut: %q", got.Problem[len(got.Problem)-10:])
	}
}

func TestComputeTaskProgressNormalizedLeavesEmptyFieldsEmpty(t *testing.T) {
	got := ComputeTaskProgress{}.Normalized()
	if got.Output != "" || got.Problem != "" {
		t.Fatalf("empty fields must stay empty: %+v", got)
	}
}
