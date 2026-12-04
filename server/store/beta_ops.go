package store

import "time"

// BetaOpsEvent carries report dimensions from successful actions. Key is a
// stable message ID, publication identity, or client event ID.
type BetaOpsEvent struct {
	Kind       string
	Key        string
	UID        int64
	OccurredAt time.Time
	Surface    string
}
