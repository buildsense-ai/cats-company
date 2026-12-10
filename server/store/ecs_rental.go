package store

import (
	"context"
	"encoding/json"
	"time"
)

const (
	ECSRentalQuoted       = "quoted"
	ECSRentalProvisioning = "provisioning"
	ECSRentalActive       = "active"
	ECSRentalReleasing    = "releasing"
	ECSRentalAwaitingBill = "awaiting_bill"
	ECSRentalSettled      = "settled"
	ECSRentalFailed       = "failed"
	// ECSRentalExpired is a quote that was never confirmed before its deadline.
	ECSRentalExpired     = "expired"
	ECSRentalMaxMachines = 32
)

// ECSRental is a quote and its worker checkpoint. Document is owned by the
// rental worker and may contain encrypted credentials. ReleaseMask uses one bit
// per machine, in quote order, and is owned by the release request path.
type ECSRental struct {
	ID           string
	UID          int64
	NotifyBotUID int64
	MaxUnits     int64
	ChargedUnits int64
	ReleaseMask  uint64
	MachineCount int
	CreatedAt    time.Time
	ExpiresAt    time.Time
	ConfirmedAt  time.Time
	State        string
	Document     json.RawMessage
	LeaseID      string
}

type ECSRentalStore interface {
	CreateECSRentalQuote(ctx context.Context, r ECSRental) error
	ExpireECSRentalQuotes(ctx context.Context, now time.Time) (int, error)
	GetECSRental(ctx context.Context, uid int64, id string) (*ECSRental, error)
	ConfirmECSRental(ctx context.Context, uid int64, id string, maxUnits int64, now time.Time) (*ECSRental, error)
	RequestECSRentalRelease(ctx context.Context, uid int64, id string, index *int, now time.Time) (*ECSRental, error)
	// AdjustECSRental extends or shortens one machine's approved term. A
	// positive deltaSeconds reserves deltaUnits more credits; a negative one
	// releases -deltaUnits and moves the deadlines earlier.
	AdjustECSRental(ctx context.Context, uid int64, id string, index int, deltaSeconds int, deltaUnits int64, now time.Time) (*ECSRental, error)
	ClaimECSRental(ctx context.Context, now time.Time, lease time.Duration) (*ECSRental, error)
	// SaveECSRentalCreateIntent records one prepared machine's create intent while retaining the claim.
	SaveECSRentalCreateIntent(ctx context.Context, r ECSRental, index int, machine json.RawMessage) error
	// SaveECSRental commits a checkpoint, schedules the next phase, and releases
	// the claim. A changed release mask invalidates the checkpoint and receipts.
	SaveECSRental(ctx context.Context, r ECSRental, next time.Time, receipts []ComputeTaskReceipt) error
	ListUndeliveredECSRentalReceipts(ctx context.Context, limit int) ([]ComputeTaskReceipt, error)
	MarkECSRentalReceiptDelivered(ctx context.Context, receiptID string) error
	TouchECSRentalReceiptDelivery(ctx context.Context, receiptID string) error
}
