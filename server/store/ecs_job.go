package store

import (
	"context"
	"encoding/json"
	"time"
)

// ECSJob holds the durable workflow document. A zero NextAt marks a terminal job.
type ECSJob struct {
	RentalID, ID, LeaseID string
	UID                   int64
	MachineIndex          int
	Document              json.RawMessage
	NextAt                time.Time
}

// ECSJobStore saves a leased job and its outgoing receipts in one transaction.
type ECSJobStore interface {
	CreateECSJob(context.Context, ECSJob) error
	GetECSJob(ctx context.Context, uid int64, rentalID, id string) (*ECSJob, error)
	ClaimECSJob(ctx context.Context, now time.Time, lease time.Duration) (*ECSJob, error)
	SaveECSJob(ctx context.Context, j ECSJob, receipts []ComputeTaskReceipt) error
	ReopenECSJob(ctx context.Context, j ECSJob, previous json.RawMessage) error
}
