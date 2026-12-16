package store

import (
	"context"
	"time"
)

// ComputeOpsReader returns sanitized data only. The immutable period snapshot
// is shared by the overview and all three list views, never by other adapters.
type ComputeOpsReader interface {
	ComputeOpsSnapshot(ctx context.Context, start, end, now time.Time) (*ComputeSnapshot, error)
	ComputeOpsDetail(ctx context.Context, start, end, now time.Time, id string) (*ComputeDetail, error)
}

type ComputeSnapshot struct {
	Overview             ComputeOverview
	Rows                 []ComputeOrder
	Orders, Live, Alerts []int // indexes into Rows, in descending key order
}

type ComputeOverview struct {
	AsOf      time.Time         `json:"as_of"`
	Start     time.Time         `json:"start"`
	End       time.Time         `json:"end"`
	Summary   ComputeSummary    `json:"summary"`
	Daily     []ComputeDay      `json:"daily"`
	Transfers []ComputeTransfer `json:"transfers"`
	Coverage  ComputeCoverage   `json:"coverage"`
}

type ComputeCoverage struct {
	Cohort              string     `json:"cohort"`
	Partial             bool       `json:"partial"`
	TotalOrders         int        `json:"total_orders"`
	SampledOrders       int        `json:"sampled_orders"`
	LiveOrders          int        `json:"live_orders"`
	LivePartial         bool       `json:"live_partial"`
	MissingMachineData  int        `json:"missing_machine_data"`
	MissingLedger       int        `json:"missing_ledger"`
	FirstTransferBucket *time.Time `json:"first_transfer_bucket"`
}

type ComputeTransfer struct {
	Event string `json:"event"`
	Count int64  `json:"count"`
	Bytes int64  `json:"bytes"`
}

type ComputeTotals struct {
	Orders       int   `json:"orders"`
	Machines     int   `json:"machines"`
	Ready        int   `json:"ready"`
	Jobs         int   `json:"jobs"`
	Completed    int   `json:"completed"`
	ChargedUnits int64 `json:"charged_units"`
}

type ComputeDay struct {
	Day string `json:"day"`
	ComputeTotals
}

type ComputeSummary struct {
	ComputeTotals
	Users         int   `json:"users"`
	Active        int   `json:"active"`
	Failed        int   `json:"failed"`
	FailedOrders  int   `json:"failed_orders"`
	ArchivedFiles int   `json:"archived_files"`
	ReleasedUnits int64 `json:"released_units"`
	ExpiredUnits  int64 `json:"expired_units"`
	Overdue       int   `json:"overdue"`
	Alerts        int   `json:"alerts"`
	QuoteBilled   int   `json:"quote_billed"`
	Undelivered   int   `json:"undelivered_receipts"`
}

type ComputeRental struct {
	RentalID      string    `json:"rental_id"`
	State         string    `json:"state"`
	CreatedAt     time.Time `json:"created_at"`
	ConfirmedAt   time.Time `json:"confirmed_at"`
	ChargedUnits  int64     `json:"charged_units"`
	MaxUnits      int64     `json:"max_units"`
	ReleasedUnits int64     `json:"released_units"`
	ExpiredUnits  int64     `json:"expired_units"`
	Problem       string    `json:"problem"`
}

type ComputeOrder struct {
	ComputeRental
	Machines      int        `json:"machines"`
	Ready         int        `json:"ready"`
	Active        int        `json:"active"`
	Jobs          int        `json:"jobs"`
	Completed     int        `json:"completed"`
	Failed        int        `json:"failed"`
	ArchivedFiles int        `json:"archived_files"`
	DueAt         *time.Time `json:"due_at"`
}

type ComputeDetail struct {
	ComputeRental
	Machines []ComputeMachine `json:"machines"`
	Jobs     []ComputeJob     `json:"jobs"`
	Timeline []ComputeStatus  `json:"timeline"`
}

type ComputeMachine struct {
	Index        int        `json:"index"`
	State        string     `json:"state"`
	Flavor       string     `json:"flavor"`
	ReadyAt      *time.Time `json:"ready_at"`
	DueAt        *time.Time `json:"due_at"`
	HardDeadline *time.Time `json:"hard_deadline"`
	ReleasedAt   *time.Time `json:"released_at"`
	ChargedUnits int64      `json:"charged_units"`
	BillSource   string     `json:"bill_source"`
	Problem      string     `json:"problem"`
}

type ComputeJob struct {
	State         string `json:"state"`
	Problem       string `json:"problem"`
	ExitCode      *int   `json:"exit_code"`
	ArchivedFiles int    `json:"archived_files"`
}

type ComputeStatus struct {
	At     time.Time `json:"at"`
	Status string    `json:"status"`
}
