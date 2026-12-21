package types

import "time"

// CloudWorkerReminder is a leased Web Push attempt, not a lifecycle command.
// Attempt fences off an old process after lease recovery.
type CloudWorkerReminder struct {
	WorkerUID, OwnerUID int64
	Stage               string
	Deadline            time.Time
	Attempt             int64
}
