package ctyunrental

import (
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"net/netip"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

type Bill struct {
	Complete bool  `json:"complete"`
	Units    int64 `json:"units"`
}

var billingZone = time.FixedZone("CST", 8*60*60)

type billingResource struct {
	identifier string
	aliases    []string
	goneAt     time.Time
}

func billingResources(m Machine) ([]billingResource, bool) {
	if m.ResourceID == "" || !m.HasAttachmentInventory(len(m.Disks)) || len(m.Disks) == 0 {
		return nil, false
	}
	// A private-only machine has no EIP, so its bill covers compute and disks
	// only. Requiring an EIP resource here kept such machines from ever being
	// delivered.
	if !m.Internal && m.EIPResourceID == "" {
		return nil, false
	}
	resources := []billingResource{{m.ResourceID, []string{m.ResourceID, m.ID}, m.GoneAt}}
	seen := map[string]bool{m.ResourceID: true}
	if m.EIPResourceID != "" {
		if seen[m.EIPResourceID] {
			return nil, false
		}
		seen[m.EIPResourceID] = true
		resources = append(resources, billingResource{m.EIPResourceID, []string{m.EIPResourceID, m.EIPID}, m.EIPGoneAt})
	}
	for _, disk := range m.Disks {
		// EVS can bill a packaged disk separately. Its detail API may only return
		// the UUID, which the vendor's resourceId filter does not accept.
		identifier := disk.ResourceID
		if identifier == m.ResourceID && disk.Packaged {
			identifier = ""
		}
		if identifier != "" && seen[identifier] {
			return nil, false
		}
		seen[identifier] = true
		resources = append(resources, billingResource{identifier, []string{identifier, disk.ID}, disk.GoneAt})
	}
	return resources, true
}

func firstNonempty(value, fallback string) string {
	if value != "" {
		return value
	}
	return fallback
}

type billRow struct {
	ResourceID       string          `json:"resourceId"`
	RealResourceID   string          `json:"realResourceId"`
	MasterResourceID string          `json:"masterResourceId"`
	Cycle            string          `json:"billingCycleId"`
	ConsumeDate      json.RawMessage `json:"consumeDate"`
	UsageEndTime     json.RawMessage `json:"usageEndTime"`
	Payable          json.RawMessage `json:"payableAmount"`
	UsageType        string          `json:"usageType"`
	UsageDuration    json.RawMessage `json:"usageDuration"`
}

func (row billRow) matches(resource billingResource) bool {
	if resource.identifier == "" {
		return row.RealResourceID != "" && slices.Contains(resource.aliases, row.RealResourceID)
	}
	for _, id := range resource.aliases {
		if id != "" && (row.ResourceID == id || row.RealResourceID == id ||
			(row.ResourceID == "" && row.RealResourceID == "" && row.MasterResourceID == id)) {
			return true
		}
	}
	return false
}

func (c *Client) Bills(ctx context.Context, m Machine, from, ready, to, now time.Time) (Bill, error) {
	if from.IsZero() || !to.After(from) || now.Before(to) {
		return Bill{}, errors.New("ctyun rental invalid billing window")
	}
	projectID := firstNonempty(m.ProjectID, c.cfg.ProjectID)
	if projectID != c.cfg.ProjectID {
		return Bill{}, errors.New("ctyun rental unexpected billing project")
	}
	resources, complete := billingResources(m)
	if !complete {
		return Bill{}, nil
	}
	if m.CreatedAt.After(from) {
		from = m.CreatedAt
	}
	if m.CreatedAt.IsZero() || m.CreatedAt.Before(from) {
		ready = time.Time{}
	}
	if !to.After(from) {
		return Bill{}, nil
	}
	start := from.In(billingZone).Truncate(time.Second)
	firstCycle := time.Date(start.Year(), start.Month(), 1, 0, 0, 0, 0, billingZone)
	total := new(big.Rat)
	projectRows := make(map[string][]billRow)
	for _, resource := range resources {
		end := to.In(billingZone)
		if !resource.goneAt.IsZero() && resource.goneAt.Before(end) {
			end = resource.goneAt.In(billingZone)
		}
		if !end.After(start) {
			return Bill{}, nil
		}
		// Consumption can be split between its own cycle and the following
		// cycle, including mid-month usage. Read both before settling.
		lastUsage := end.Add(-time.Nanosecond)
		nextCycle := time.Date(lastUsage.Year(), lastUsage.Month()+1, 1, 0, 0, 0, 0, billingZone)
		amounts := make(map[usageInterval]*big.Rat)
		var intervals []usageInterval
		for month := firstCycle; !month.After(nextCycle); month = month.AddDate(0, 1, 0) {
			cycle := month.Format("200601")
			rows, cached := projectRows[cycle]
			if resource.identifier != "" || !cached {
				var err error
				rows, err = c.billRows(ctx, projectID, resource.identifier, cycle)
				if err != nil {
					return Bill{}, err
				}
				if resource.identifier == "" {
					projectRows[cycle] = rows
				}
			}
			buckets, err := billAmounts(rows, resource, cycle, start, end)
			if err != nil {
				return Bill{}, err
			}
			if err := checkBillCycleOverlap(amounts, buckets); err != nil {
				return Bill{}, err
			}
			for interval, amount := range buckets {
				if _, counted := amounts[interval]; counted {
					continue
				}
				amounts[interval] = amount
				total.Add(total, amount)
				if !interval.end.After(now) {
					intervals = append(intervals, interval)
				}
			}
		}
		complete = complete && coversUsage(intervals, start, ready, end, m.ReleaseRequestedAt, now)
	}
	if total.Sign() < 0 {
		return Bill{}, errors.New("ctyun rental bill has a negative total")
	}
	units, ok := scaleUp(total, 100_000_000)
	if !ok {
		return Bill{}, errors.New("ctyun rental bill exceeds supported precision")
	}
	return Bill{Complete: complete, Units: units}, nil
}

type usageInterval struct {
	start    time.Time
	end      time.Time
	exactEnd bool
}

func coversUsage(intervals []usageInterval, from, ready, to, releaseRequestedAt, now time.Time) bool {
	sort.Slice(intervals, func(i, j int) bool { return intervals[i].start.Before(intervals[j].start) })
	if len(intervals) != 0 {
		first := intervals[0]
		hour := from.Truncate(time.Hour)
		// A resource can be visible briefly before its first billed second.
		// Only use the provider's exact start after the creation hour closed
		// and when it precedes the observed delivery.
		gap := first.start.Sub(from)
		if first.exactEnd && gap > 0 && gap <= 30*time.Second && !first.start.After(ready) && !ready.After(to) &&
			first.start.Before(hour.Add(time.Hour)) && !now.Before(hour.Add(time.Hour)) {
			from = first.start
		}
	}
	exactEnd := false
	for _, interval := range intervals {
		if interval.start.After(from) {
			return false
		}
		if interval.end.After(from) {
			from, exactEnd = interval.end, interval.exactEnd
		}
		if !from.Before(to) {
			return true
		}
	}
	// ECS and EVS can post an exact last second before the disappearance
	// poll. A row cut at an hour boundary cannot establish that usage ended.
	return exactEnd && !releaseRequestedAt.IsZero() && !from.Before(releaseRequestedAt.Truncate(time.Second)) &&
		!from.Equal(from.Truncate(time.Hour)) && !now.Before(to.Truncate(time.Hour).Add(time.Hour))
}

func (c *Client) billRows(ctx context.Context, projectID, resourceID, cycle string) ([]billRow, error) {
	var rows []billRow
	for page := 1; page <= maxListPages; page++ {
		var result struct {
			Rows       []billRow `json:"result"`
			TotalCount *int      `json:"totalCount"`
			PageNo     int       `json:"pageNo"`
		}
		args := []string{"--billMode", "2", "--billingCycleId", cycle, "--projectId", projectID,
			"--pageNo", strconv.Itoa(page), "--pageSize", strconv.Itoa(listPageSize)}
		if resourceID != "" {
			args = append(args, "--resourceId", resourceID)
		}
		err := c.call(ctx, "bill", "QueryUsageDetailBill", &result, args...)
		if err != nil {
			return nil, err
		}
		if result.TotalCount == nil || *result.TotalCount < 0 || (result.PageNo != 0 && result.PageNo != page) {
			return nil, errors.New("ctyun QueryUsageDetailBill: invalid pagination")
		}
		rows = append(rows, result.Rows...)
		if len(rows) == *result.TotalCount {
			return rows, nil
		}
		if len(rows) > *result.TotalCount || len(result.Rows) == 0 {
			return nil, errors.New("ctyun QueryUsageDetailBill: incomplete pagination")
		}
	}
	return nil, errors.New("ctyun QueryUsageDetailBill: pagination exceeded limit")
}

func billAmounts(rows []billRow, resource billingResource, cycle string, from, to time.Time) (map[usageInterval]*big.Rat, error) {
	amounts := make(map[usageInterval]*big.Rat)
	for _, row := range rows {
		if !row.matches(resource) || (row.Cycle != "" && row.Cycle != cycle) {
			continue
		}
		interval, ok := row.usageInterval()
		if !ok {
			return nil, errors.New("ctyun QueryUsageDetailBill: invalid consumption interval")
		}
		if !interval.start.Before(to) || !interval.end.After(from) {
			continue
		}
		amount, ok := decimal(row.Payable)
		if !ok {
			return nil, errors.New("ctyun QueryUsageDetailBill: invalid payable amount")
		}
		interval.start, interval.end = interval.start.UTC(), interval.end.UTC()
		if subtotal := amounts[interval]; subtotal != nil {
			subtotal.Add(subtotal, amount)
		} else {
			amounts[interval] = amount
		}
	}
	return amounts, nil
}

// A bill interval can be visible in both cycles during rollover. Only combine
// disjoint intervals or exact copies of the same resource's subtotal.
func checkBillCycleOverlap(previous, next map[usageInterval]*big.Rat) error {
	for candidate, amount := range next {
		if subtotal := previous[candidate]; subtotal != nil && amount.Cmp(subtotal) == 0 {
			continue
		}
		for interval := range previous {
			if candidate.start.Before(interval.end) && interval.start.Before(candidate.end) {
				return errors.New("ctyun QueryUsageDetailBill: conflicting usage across billing cycles")
			}
		}
	}
	return nil
}

func (row billRow) usageInterval() (usageInterval, bool) {
	start, end, ranged := strings.Cut(stringValue(row.ConsumeDate), " - ")
	interval := usageInterval{start: billTime(start), end: billTime(end)}
	if ranged && !interval.end.IsZero() {
		if row.UsageType == "秒" {
			seconds, err := strconv.ParseInt(stringValue(row.UsageDuration), 10, 64)
			if err != nil || seconds <= 0 || seconds > 86_400 {
				return usageInterval{}, false
			}
			measured := interval.start.Add(time.Duration(seconds) * time.Second)
			if !measured.Equal(interval.end) && !measured.Equal(interval.end.Add(time.Second)) {
				return usageInterval{}, false
			}
			interval.end, interval.exactEnd = measured, true
		} else {
			// Hourly rows end at HH:59:59, with that second included.
			interval.end = interval.end.Add(time.Second)
		}
	} else if !ranged {
		interval.end = billTime(stringValue(row.UsageEndTime))
	}
	return interval, !interval.start.IsZero() && interval.end.After(interval.start)
}

func billTime(text string) time.Time {
	if unix, err := strconv.ParseInt(text, 10, 64); err == nil {
		if len(text) == 13 {
			return time.UnixMilli(unix)
		}
		if len(text) == 10 {
			return time.Unix(unix, 0)
		}
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05.999999999", "2006-01-02T15:04:05.999999999"} {
		if t, err := time.ParseInLocation(layout, text, billingZone); err == nil {
			return t
		}
	}
	return time.Time{}
}

type TrafficUsage struct {
	Bytes   int64
	Through time.Time
}

func (c *Client) Traffic(ctx context.Context, m Machine, from, to time.Time) (TrafficUsage, error) {
	var usage TrafficUsage
	ip, err := netip.ParseAddr(m.IP)
	if err != nil || !ip.Is4() || m.ID == "" || m.EIPID == "" || m.EIPResourceID == "" || from.IsZero() || to.Before(from) {
		return usage, errors.New("ctyun rental invalid traffic query")
	}
	projectID := firstNonempty(m.ProjectID, c.cfg.ProjectID)
	if projectID != c.cfg.ProjectID {
		return usage, errors.New("ctyun rental unexpected monitoring project")
	}
	const metric = "egress_throughput"
	const period = time.Minute
	// The provider's IP series can contain samples from the previous allocation.
	// Query only buckets wholly within the verified rental window.
	start := from.Truncate(period)
	if start.Before(from) {
		start = start.Add(period)
	}
	if to.Before(start.Add(period)) {
		return usage, nil
	}
	firstEnd, end := start.Add(period).Unix(), to.Unix()
	var result struct {
		Items []struct {
			Name       string `json:"itemName"`
			Unit       string `json:"itemUnit"`
			Dimensions []struct {
				Name  string          `json:"name"`
				Value json.RawMessage `json:"value"`
			} `json:"dimensions"`
			Data []struct {
				Timestamp json.RawMessage `json:"timestamp"`
				Value     json.RawMessage `json:"value"`
			} `json:"itemData"`
		} `json:"itemList"`
	}
	dimensions := []map[string]any{{"name": "instance", "value": []string{ip.String()}}}
	err = c.call(ctx, "cm", "QueryMonitorHistoryMetricData", &result, "--regionID", c.cfg.RegionID,
		"--service", "ippool", "--dimension", "fip", "--dimensions", jsonArg(dimensions), "--itemNameList", jsonArg([]string{metric}),
		"--fun", "sum", "--period", "60", "--projectIDList", jsonArg([]string{projectID}),
		"--startTime", strconv.FormatInt(start.Unix(), 10), "--endTime", strconv.FormatInt(end, 10))
	if err != nil {
		return usage, err
	}
	seen := make(map[int64]*big.Rat)
	total := new(big.Rat)
	var latest int64
	for _, item := range result.Items {
		if item.Name != metric {
			continue
		}
		matched := false
		for _, dimension := range item.Dimensions {
			if dimension.Name != "instance" {
				continue
			}
			var values []string
			matched = stringValue(dimension.Value) == ip.String() || (json.Unmarshal(dimension.Value, &values) == nil && slices.Contains(values, ip.String()))
		}
		if !matched {
			continue
		}
		if item.Unit != "B" && !strings.EqualFold(item.Unit, "Byte") && !strings.EqualFold(item.Unit, "Bytes") {
			return usage, errors.New("ctyun rental unexpected egress traffic unit")
		}
		for _, sample := range item.Data {
			stamp, err := strconv.ParseInt(stringValue(sample.Timestamp), 10, 64)
			if err != nil {
				return usage, errors.New("ctyun rental invalid egress sample timestamp")
			}
			if stamp >= 1_000_000_000_000 {
				stamp /= 1000
			}
			if stamp < firstEnd || stamp > end {
				continue
			}
			value, ok := decimal(sample.Value)
			if !ok || value.Sign() < 0 {
				return usage, errors.New("ctyun rental invalid egress sample value")
			}
			if previous := seen[stamp]; previous != nil {
				if previous.Cmp(value) != 0 {
					return usage, errors.New("ctyun rental conflicting egress samples")
				}
				continue
			}
			seen[stamp] = value
			latest = max(latest, stamp)
			total.Add(total, value)
		}
	}
	if len(seen) == 0 {
		return usage, errors.New("ctyun rental egress samples are not available yet")
	}
	bytes, ok := scaleUp(total, 1)
	if !ok {
		return usage, errors.New("ctyun rental egress byte count exceeds supported range")
	}
	// Recheck after reading the IP series so a concurrent release cannot make
	// a replacement allocation's samples eligible for the old rental.
	var eip eipDetail
	if err := c.call(ctx, "eip", "ShowEip", &eip, "--regionID", c.cfg.RegionID, "--eipID", m.EIPID); err != nil {
		return usage, err
	}
	if eip.ID != m.EIPID || eip.Address != ip.String() ||
		(eip.ResourceID != "" && eip.ResourceID != m.EIPResourceID) || !eip.boundTo(m) {
		return usage, errors.New("ctyun rental monitoring EIP binding changed")
	}
	return TrafficUsage{Bytes: bytes, Through: time.Unix(latest, 0).UTC()}, nil
}
