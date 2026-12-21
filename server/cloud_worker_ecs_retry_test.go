package server

import (
	"context"
	"errors"
	"fmt"
	"os"
	"syscall"
	"testing"
)

func TestCloudWorkerECSOrderRetry(t *testing.T) {
	for _, tc := range []struct {
		err      error
		attempts int
	}{
		{fmt.Errorf("start: %w", &os.PathError{Op: "fork/exec", Err: syscall.EAGAIN}), 2},
		{&os.PathError{Op: "read", Err: syscall.EAGAIN}, 1},
		{&os.PathError{Op: "fork/exec", Err: syscall.EACCES}, 1},
		{errors.New("exit status 1"), 1}, {context.DeadlineExceeded, 1}, {nil, 1},
	} {
		n := 0
		err := runGuardedECSOrder(func() error { n++; return tc.err })
		if n != tc.attempts || err != tc.err {
			t.Fatalf("%v: %d attempts, %v", tc.err, n, err)
		}
	}
}
