package server

import (
	"errors"
	"os"
	"syscall"
	"time"
)

// Retry only an OS failure to start the process. A timeout, nonzero exit,
// incomplete receipt or unchanged provider clock never proves non-submission.
func runGuardedECSOrder(run func() error) error {
	err := run()
	var e *os.PathError
	if errors.As(err, &e) && e.Op == "fork/exec" && errors.Is(e.Err, syscall.EAGAIN) {
		time.Sleep(250 * time.Millisecond)
		return run()
	}
	return err
}
