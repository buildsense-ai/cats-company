package store

import (
	"context"
	"time"
)

// ECSDiscardSnapshot binds an owner's decision to the entire machine's job set.
// It is never returned as plaintext to the client.
type ECSDiscardSnapshot struct {
	UID          int64
	RentalID     string
	MachineIndex int
	Digest       string
	PendingJobs  int
	ExpiresAt    time.Time
}

// Separate from the agent-facing rental operations. Only the human owner API
// may request release while a terminal job still has unarchived outputs.
type ECSDiscardStore interface {
	PreviewECSDiscard(context.Context, int64, string, int) (ECSDiscardSnapshot, error)
	ConfirmECSDiscard(context.Context, ECSDiscardSnapshot) error
}
