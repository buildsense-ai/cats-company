package aliyunrental

import (
	"context"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

// Bills reads the provider's usage bill for one machine.
//
// Alibaba Cloud publishes on-demand bills through BSS (bssopenapi), a separate
// product with its own endpoint and permissions, and like the ctyun bill it
// arrives days later. Reporting "incomplete" is deliberate: the rental settles
// from the quote and the real bill is left for later reconciliation, which is
// the behaviour the platform already implements for ctyun.
func (c *Client) Bills(context.Context, rental.Machine, time.Time, time.Time, time.Time, time.Time) (rental.Bill, error) {
	return rental.Bill{Complete: false}, nil
}

// Traffic returns the egress the provider reported for a machine.
//
// Egress on an instance's public address is metered by CloudMonitor, which is a
// separate client and a per-instance metric query. Until that is wired up the
// rental reports no observed egress; the hourly quote covers the instance and
// its disks, and the egress budget still caps what a rental may spend.
func (c *Client) Traffic(context.Context, rental.Machine, time.Time, time.Time) (rental.TrafficUsage, error) {
	return rental.TrafficUsage{}, nil
}
