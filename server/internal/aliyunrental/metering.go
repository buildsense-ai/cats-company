package aliyunrental

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

const cmsVersion = "2019-01-01"
const bssVersion = "2017-12-14"

// Bills deliberately keeps quote settlement until published rows can prove
// completeness for the instance, disk and traffic over the whole rental.
func (c *Client) Bills(context.Context, rental.Machine, time.Time, time.Time, time.Time, time.Time) (rental.Bill, error) {
	return rental.Bill{Complete: false}, nil
}

// BillEvidence returns only rows that exactly match one ECS instance and day.
// A match is evidence for reconciliation, not proof that the bill is complete.
func (c *Client) BillEvidence(ctx context.Context, instanceID string, day time.Time) ([]json.RawMessage, error) {
	if instanceID == "" || day.IsZero() {
		return nil, errors.New("missing billing identity or date")
	}
	local := day.In(time.FixedZone("UTC+8", 8*3600))
	date := local.Format("2006-01-02")
	const pageSize = 100
	var rows []json.RawMessage
	seen, expected := 0, -1
	for page := 1; page <= 4; page++ {
		var r struct {
			Success bool
			Code    string
			Data    struct {
				TotalCount *int
				Items      struct{ Item []json.RawMessage }
			}
		}
		params := map[string]string{"BillingCycle": local.Format("2006-01"), "BillingDate": date, "Granularity": "DAILY", "ProductCode": "ecs", "PageNum": strconv.Itoa(page), "PageSize": strconv.Itoa(pageSize)}
		if err := c.callEndpoint(ctx, "business.aliyuncs.com", bssVersion, "QueryInstanceBill", params, &r); err != nil {
			return nil, err
		}
		if !r.Success || r.Code != "Success" || r.Data.TotalCount == nil || *r.Data.TotalCount < 0 {
			return nil, errors.New("incomplete Aliyun bill response")
		}
		if expected == -1 {
			expected = *r.Data.TotalCount
		}
		if expected != *r.Data.TotalCount || expected > 4*pageSize || seen+len(r.Data.Items.Item) > expected {
			break
		}
		for _, row := range r.Data.Items.Item {
			var item struct{ InstanceID, BillingDate string }
			if json.Unmarshal(row, &item) != nil {
				return nil, errors.New("invalid Aliyun bill row")
			}
			if item.InstanceID == instanceID && item.BillingDate == date {
				rows = append(rows, row)
			}
		}
		seen += len(r.Data.Items.Item)
		if seen == expected {
			return rows, nil
		}
		if len(r.Data.Items.Item) < pageSize {
			break
		}
	}
	return nil, errors.New("Aliyun bill pagination incomplete")
}

const (
	egressNamespace = "acs_ecs_dashboard"
	egressMetric    = "InternetOutRate"
)

func (c *Client) TrafficMeteringEnabled() bool { return c.cfg.EnableTrafficMetering }

// PreflightTraffic is an explicit read-only operator check, including when
// metering is off. Use an existing instance and a known, fully published
// window. It never creates a resource, enables collection or records usage.
func (c *Client) PreflightTraffic(ctx context.Context, m rental.Machine, from, to time.Time) error {
	usage, err := c.readTraffic(ctx, m, from, to)
	if err != nil {
		return err
	}
	if usage.Through.IsZero() || usage.Incomplete {
		return errors.New("Aliyun traffic preflight requires continuous published samples")
	}
	return nil
}

// Verify the provider's own metric definition before interpreting any value.
// In particular, B/s, byte totals and unknown units cannot be treated as bit/s.
func (c *Client) egressRateScale(ctx context.Context, host string) (float64, error) {
	var r struct {
		Success   bool
		Code      json.Number
		Resources struct {
			Resource []struct {
				Namespace, MetricName, Unit, Dimensions, Statistics, Periods string
			}
		}
	}
	params := map[string]string{"Namespace": egressNamespace, "MetricName": egressMetric}
	if err := c.callEndpoint(ctx, host, cmsVersion, "DescribeMetricMetaList", params, &r); err != nil {
		return 0, err
	}
	if !r.Success || r.Code != "200" || len(r.Resources.Resource) != 1 {
		return 0, errors.New("Aliyun traffic metadata unavailable")
	}
	metric := r.Resources.Resource[0]
	has := func(list, value string) bool {
		for _, item := range strings.Split(list, ",") {
			if strings.TrimSpace(item) == value {
				return true
			}
		}
		return false
	}
	if metric.Namespace != egressNamespace || metric.MetricName != egressMetric ||
		!has(metric.Dimensions, "instanceId") || !has(metric.Statistics, "Average") || !has(metric.Periods, "60") {
		return 0, errors.New("unexpected Aliyun traffic metric definition")
	}
	switch strings.TrimSpace(metric.Unit) {
	case "bit/s", "bits/s", "bps":
		return 1, nil
	case "Kbit/s", "kbit/s", "Kbps", "kbps":
		return 1000, nil
	default:
		return 0, errors.New("unsupported Aliyun traffic unit")
	}
}

type metricPoint struct {
	Timestamp  int64    `json:"timestamp"`
	InstanceID string   `json:"instanceId"`
	Average    *float64 `json:"Average"`
}

// Traffic integrates consecutive, fully elapsed 60-second InternetOutRate
// datapoints (bit/s). A missing point is not zero traffic.
func (c *Client) Traffic(ctx context.Context, m rental.Machine, from, to time.Time) (rental.TrafficUsage, error) {
	if !c.TrafficMeteringEnabled() {
		return rental.TrafficUsage{}, nil
	}
	return c.readTraffic(ctx, m, from, to)
}

func (c *Client) readTraffic(ctx context.Context, m rental.Machine, from, to time.Time) (rental.TrafficUsage, error) {
	if m.Internal || !m.PublicIPAttached || m.ID == "" || from.IsZero() {
		return rental.TrafficUsage{}, nil
	}
	start := from.UTC().Truncate(time.Minute)
	if start.Before(from) {
		start = start.Add(time.Minute)
	}
	// Leave a full minute for CloudMonitor to publish the most recent bucket.
	stop := to.UTC().Truncate(time.Minute).Add(-time.Minute)
	if !stop.After(start) {
		return rental.TrafficUsage{}, nil
	}
	// The supported lease term is at most a day. Keep queries and pagination bounded.
	if stop.Sub(start) > 48*time.Hour {
		return rental.TrafficUsage{}, errors.New("Aliyun traffic range too large")
	}
	dimensions, _ := json.Marshal([]map[string]string{{"instanceId": m.ID}})
	// CloudMonitor's regional OpenAPI endpoint uses the metrics prefix.
	host := "metrics." + c.machineRegion(m.Region) + ".aliyuncs.com"
	params := map[string]string{"Namespace": egressNamespace, "MetricName": egressMetric, "Period": "60", "StartTime": strconv.FormatInt(start.UnixMilli(), 10), "EndTime": strconv.FormatInt(stop.UnixMilli(), 10), "Dimensions": string(dimensions), "Length": "1000"}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	scale, err := c.egressRateScale(ctx, host)
	if err != nil {
		return rental.TrafficUsage{}, err
	}
	points := make(map[int64]float64)
	for page := 0; page < 4; page++ {
		var r struct {
			Code       json.Number
			Period     json.Number
			Success    bool
			Datapoints string
			NextToken  string
		}
		if err := c.callEndpoint(ctx, host, cmsVersion, "DescribeMetricList", params, &r); err != nil {
			return rental.TrafficUsage{}, err
		}
		if !r.Success || r.Code != "200" || r.Period != "60" {
			return rental.TrafficUsage{}, errors.New("Aliyun traffic sample unavailable")
		}
		var batch []metricPoint
		if r.Datapoints != "" && json.Unmarshal([]byte(r.Datapoints), &batch) != nil {
			return rental.TrafficUsage{}, errors.New("invalid Aliyun datapoints")
		}
		for _, p := range batch {
			if p.InstanceID != m.ID || p.Average == nil || *p.Average < 0 || math.IsNaN(*p.Average) || math.IsInf(*p.Average, 0) || p.Timestamp%60_000 != 0 {
				return rental.TrafficUsage{}, errors.New("invalid Aliyun traffic point")
			}
			if p.Timestamp < start.UnixMilli() || p.Timestamp >= stop.UnixMilli() {
				continue
			}
			if _, ok := points[p.Timestamp]; ok {
				return rental.TrafficUsage{}, errors.New("duplicate Aliyun traffic point")
			}
			points[p.Timestamp] = *p.Average * scale
		}
		if r.NextToken == "" {
			return contiguousEgress(start, stop, points)
		}
		if r.NextToken == params["NextToken"] {
			break
		}
		params["NextToken"] = r.NextToken
	}
	return rental.TrafficUsage{}, errors.New("Aliyun traffic pagination incomplete")
}

func contiguousEgress(start, stop time.Time, points map[int64]float64) (rental.TrafficUsage, error) {
	var out rental.TrafficUsage
	var total float64
	for t := start; t.Before(stop); t = t.Add(time.Minute) {
		rate, ok := points[t.UnixMilli()]
		if !ok {
			out.Incomplete = true
			continue
		}
		total += rate * 60 / 8
		if total >= float64(math.MaxInt64) {
			return rental.TrafficUsage{}, errors.New("Aliyun traffic overflow")
		}
		// After a gap, only use actual samples as a lower bound for
		// budget protection. Never extrapolate or bill across that gap.
		if !out.Incomplete {
			out.Through = t.Add(time.Minute)
			out.Bytes = int64(math.Ceil(total))
		}
	}
	out.BudgetBytes = int64(math.Ceil(total))
	return out, nil
}
