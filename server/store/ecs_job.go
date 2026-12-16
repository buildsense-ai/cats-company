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
	// Claims and renewals use database time. Only a live lease can start or save a job.
	ClaimECSJob(ctx context.Context, lease time.Duration) (*ECSJob, error)
	RenewECSJob(ctx context.Context, j ECSJob, lease time.Duration) error
	StartECSJob(ctx context.Context, j ECSJob) error
	SaveECSJob(ctx context.Context, j ECSJob, receipts []ComputeTaskReceipt) error
	ReopenECSJob(ctx context.Context, j ECSJob, previous json.RawMessage) error
}
