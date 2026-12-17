package store

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

var ErrECSJobReleaseBlocked = errors.New("ECS job prevents rental release")

// ECSJobReleaseBlock contains only identifiers safe to return to the owner.
type ECSJobReleaseBlock struct {
	MachineIndex int
	JobID        string
	Active       bool
}

func (e *ECSJobReleaseBlock) Error() string { return ErrECSJobReleaseBlocked.Error() }
func (e *ECSJobReleaseBlock) Unwrap() error { return ErrECSJobReleaseBlocked }

// ECSJobResults is the output declaration in the persisted job Args. Pending
// declarations from earlier collections live outside the tool's arguments.
type ECSJobResults struct {
	Files []string `json:"result_files,omitempty"`
	Dirs  []string `json:"result_dirs,omitempty"`
}

type ECSJobArtifact struct {
	ID   string `json:"artifact_id"`
	Path string `json:"path"`
	Size int64  `json:"size"`
	SHA  string `json:"sha256"`
}

func (r ECSJobResults) Empty() bool { return len(r.Files)+len(r.Dirs) == 0 }

// Missing requires an exact file or a descendant of each declared directory.
// A failed manifest/transfer can leave partial artifacts, even in every dir.
func (r ECSJobResults) Missing(artifacts []ECSJobArtifact, problem string) ECSJobResults {
	if problem != "" {
		return r
	}
	var missing ECSJobResults
	for _, file := range r.Files {
		if !slices.ContainsFunc(artifacts, func(a ECSJobArtifact) bool { return a.ID != "" && a.Path == file }) {
			missing.Files = append(missing.Files, file)
		}
	}
	for _, dir := range r.Dirs {
		if !slices.ContainsFunc(artifacts, func(a ECSJobArtifact) bool { return a.ID != "" && strings.HasPrefix(a.Path, dir+"/") }) {
			missing.Dirs = append(missing.Dirs, dir)
		}
	}
	return missing
}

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
