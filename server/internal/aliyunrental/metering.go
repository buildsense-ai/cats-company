package aliyunrental

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strconv"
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

type metricPoint struct {
	Timestamp  int64    `json:"timestamp"`
	InstanceID string   `json:"instanceId"`
	Average    *float64 `json:"Average"`
}

// Traffic integrates consecutive, fully elapsed 60-second InternetOutRate
// datapoints (bit/s). A missing point is not zero traffic.
func (c *Client) Traffic(ctx context.Context, m rental.Machine, from, to time.Time) (rental.TrafficUsage, error) {
	if !c.cfg.EnableTrafficMetering || m.Internal || !m.PublicIPAttached || m.ID == "" || from.IsZero() {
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
	host := "cms." + c.machineRegion(m.Region) + ".aliyuncs.com"
	params := map[string]string{"Namespace": "acs_ecs_dashboard", "MetricName": "InternetOutRate", "Period": "60", "StartTime": strconv.FormatInt(start.UnixMilli(), 10), "EndTime": strconv.FormatInt(stop.UnixMilli(), 10), "Dimensions": string(dimensions), "Length": "1000"}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	points := make(map[int64]float64)
	for page := 0; page < 4; page++ {
		var r struct {
			Code       string
			Success    bool
			Datapoints string
			NextToken  string
		}
		if err := c.callEndpoint(ctx, host, cmsVersion, "DescribeMetricList", params, &r); err != nil {
			return rental.TrafficUsage{}, err
		}
		if !r.Success || r.Code != "200" {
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
			points[p.Timestamp] = *p.Average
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
			break
		}
		total += rate * 60 / 8
		if total >= float64(math.MaxInt64) {
			return rental.TrafficUsage{}, errors.New("Aliyun traffic overflow")
		}
		out.Through = t.Add(time.Minute)
	}
	out.Bytes = int64(math.Ceil(total))
	return out, nil
}
