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
}

func billingResources(m Machine) ([]billingResource, bool) {
	if m.ResourceID == "" || m.EIPID == "" || len(m.Disks) == 0 {
		return nil, false
	}
	resources := []billingResource{
		{m.ResourceID, []string{m.ResourceID, m.ID}},
		{firstNonempty(m.EIPResourceID, m.EIPID), []string{m.EIPResourceID, m.EIPID}},
	}
	for _, disk := range m.Disks {
		if disk.ID == "" {
			return nil, false
		}
		// A packaged disk with no separate billing identity belongs to the ECS order.
		if disk.Packaged && (disk.ResourceID == "" || disk.ResourceID == m.ResourceID) {
			continue
		}
		resources = append(resources, billingResource{firstNonempty(disk.ResourceID, disk.ID), []string{disk.ResourceID, disk.ID}})
	}
	seen := make(map[string]bool)
	for _, resource := range resources {
		if seen[resource.identifier] {
			return nil, false
		}
		seen[resource.identifier] = true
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
}

func (row billRow) matches(resource billingResource) bool {
	for _, id := range resource.aliases {
		if id != "" && (row.ResourceID == id || row.RealResourceID == id ||
			(row.ResourceID == "" && row.RealResourceID == "" && row.MasterResourceID == id)) {
			return true
		}
	}
	return false
}

func (c *Client) Bills(ctx context.Context, m Machine, from, to, now time.Time) (Bill, error) {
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
	if !to.After(from) {
		return Bill{}, nil
	}
	start := from.In(billingZone)
	end := to.In(billingZone)
	firstCycle := time.Date(start.Year(), start.Month(), 1, 0, 0, 0, 0, billingZone)
	// The provider can assign the last hour of a month to the next billing cycle.
	lastCycleCutoff := end.Add(-time.Nanosecond).Truncate(time.Hour).Add(time.Hour)
	total := new(big.Rat)
	for _, resource := range resources {
		var intervals []usageInterval
		for month := firstCycle; !month.After(lastCycleCutoff); month = month.AddDate(0, 1, 0) {
			subtotal, usage, err := c.billMonth(ctx, projectID, resource, month.Format("200601"), start, end, now)
			if err != nil {
				return Bill{}, err
			}
			intervals = append(intervals, usage...)
			total.Add(total, subtotal)
		}
		complete = complete && coversUsage(intervals, start, end)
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
	start time.Time
	end   time.Time
}

func coversUsage(intervals []usageInterval, from, to time.Time) bool {
	sort.Slice(intervals, func(i, j int) bool { return intervals[i].start.Before(intervals[j].start) })
	for _, interval := range intervals {
		if interval.start.After(from) {
			return false
		}
		if interval.end.After(from) {
			from = interval.end
		}
		if !from.Before(to) {
			return true
		}
	}
	return false
}

func (c *Client) billMonth(ctx context.Context, projectID string, resource billingResource, cycle string, from, to, now time.Time) (*big.Rat, []usageInterval, error) {
	total := new(big.Rat)
	var intervals []usageInterval
	seenRows := 0
	for page := 1; page <= maxListPages; page++ {
		var result struct {
			Rows       []billRow `json:"result"`
			TotalCount *int      `json:"totalCount"`
			PageNo     int       `json:"pageNo"`
		}
		err := c.call(ctx, "bill", "QueryUsageDetailBill", &result, "--billMode", "2", "--billingCycleId", cycle,
			"--projectId", projectID, "--resourceId", resource.identifier, "--pageNo", strconv.Itoa(page), "--pageSize", strconv.Itoa(listPageSize))
		if err != nil {
			return nil, nil, err
		}
		if result.TotalCount == nil || *result.TotalCount < 0 || (result.PageNo != 0 && result.PageNo != page) {
			return nil, nil, errors.New("ctyun QueryUsageDetailBill: invalid pagination")
		}
		for _, row := range result.Rows {
			if !row.matches(resource) || (row.Cycle != "" && row.Cycle != cycle) {
				continue
			}
			interval, ok := row.usageInterval()
			if !ok {
				return nil, nil, errors.New("ctyun QueryUsageDetailBill: invalid consumption interval")
			}
			if !interval.start.Before(to) || !interval.end.After(from) {
				continue
			}
			amount, ok := decimal(row.Payable)
			if !ok {
				return nil, nil, errors.New("ctyun QueryUsageDetailBill: invalid payable amount")
			}
			total.Add(total, amount)
			if !interval.end.After(now) {
				intervals = append(intervals, interval)
			}
		}
		seenRows += len(result.Rows)
		if seenRows == *result.TotalCount {
			return total, intervals, nil
		}
		if seenRows > *result.TotalCount || len(result.Rows) == 0 {
			return nil, nil, errors.New("ctyun QueryUsageDetailBill: incomplete pagination")
		}
	}
	return nil, nil, errors.New("ctyun QueryUsageDetailBill: pagination exceeded limit")
}

func (row billRow) usageInterval() (usageInterval, bool) {
	start, end, ranged := strings.Cut(stringValue(row.ConsumeDate), " - ")
	interval := usageInterval{start: billTime(start), end: billTime(end)}
	if ranged && !interval.end.IsZero() {
		// The API expresses an inclusive end at second granularity.
		interval.end = interval.end.Add(time.Second)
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

func (c *Client) Traffic(ctx context.Context, m Machine, from, to time.Time) (int64, error) {
	ip, err := netip.ParseAddr(m.IP)
	if err != nil || !ip.Is4() || from.IsZero() || to.Before(from) {
		return 0, errors.New("ctyun rental invalid traffic query")
	}
	if to.Equal(from) {
		return 0, nil
	}
	projectID := firstNonempty(m.ProjectID, c.cfg.ProjectID)
	if projectID != c.cfg.ProjectID {
		return 0, errors.New("ctyun rental unexpected monitoring project")
	}
	const metric = "egress_throughput"
	const period = time.Minute
	start := from.Truncate(period).Unix()
	end := to.Unix()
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
		"--startTime", strconv.FormatInt(start, 10), "--endTime", strconv.FormatInt(end, 10))
	if err != nil {
		return 0, err
	}
	seen := make(map[int64]*big.Rat)
	total := new(big.Rat)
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
			return 0, errors.New("ctyun rental unexpected egress traffic unit")
		}
		for _, sample := range item.Data {
			stamp, err := strconv.ParseInt(stringValue(sample.Timestamp), 10, 64)
			if err != nil {
				return 0, errors.New("ctyun rental invalid egress sample timestamp")
			}
			if stamp >= 1_000_000_000_000 {
				stamp /= 1000
			}
			if stamp < start || stamp > end {
				continue
			}
			value, ok := decimal(sample.Value)
			if !ok || value.Sign() < 0 {
				return 0, errors.New("ctyun rental invalid egress sample value")
			}
			if previous := seen[stamp]; previous != nil {
				if previous.Cmp(value) != 0 {
					return 0, errors.New("ctyun rental conflicting egress samples")
				}
				continue
			}
			seen[stamp] = value
			total.Add(total, value)
		}
	}
	if len(seen) == 0 {
		return 0, errors.New("ctyun rental egress samples are not available yet")
	}
	bytes, ok := scaleUp(total, 1)
	if !ok {
		return 0, errors.New("ctyun rental egress byte count exceeds supported range")
	}
	return bytes, nil
}
