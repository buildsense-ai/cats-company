package store

import "time"

// BetaOpsReportFilters selects rows within a report before pagination.
type BetaOpsReportFilters struct {
	Key     string
	Channel string
	Event   string
	Kind    string
	FromDay string
	ToDay   string
}

// BetaOpsEvent carries report dimensions from successful actions. Key is a
// stable message ID, publication identity, or client event ID.
type BetaOpsEvent struct {
	Kind       string
	Key        string
	UID        int64
	OccurredAt time.Time
	Surface    string
}
