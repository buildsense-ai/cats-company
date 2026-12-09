package ctyunrental

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestCloudInitUsesSuppliedHostKey(t *testing.T) {
	_, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	block, err := ssh.MarshalPrivateKey(privateKey, "rental test")
	if err != nil {
		t.Fatal(err)
	}
	keyPEM := pem.EncodeToMemory(block)
	payload, err := cloudInit("exampleR7!92", string(keyPEM))
	if err != nil {
		t.Fatal(err)
	}
	config, err := base64.StdEncoding.DecodeString(payload)
	if err != nil || !bytes.HasPrefix(config, []byte("#cloud-config\n")) {
		t.Fatal("invalid cloud-init payload")
	}
	var body struct {
		SSHKeys     map[string]string `json:"ssh_keys"`
		DisableRoot bool              `json:"disable_root"`
		SSHPassAuth bool              `json:"ssh_pwauth"`
	}
	if err := json.Unmarshal(bytes.TrimPrefix(config, []byte("#cloud-config\n")), &body); err != nil {
		t.Fatal("invalid cloud-init configuration")
	}
	publicKey, _, _, _, err := ssh.ParseAuthorizedKey([]byte(body.SSHKeys["ed25519_public"]))
	if err != nil {
		t.Fatal("invalid cloud-init public key")
	}
	expected, err := ssh.NewPublicKey(privateKey.Public())
	if err != nil || !bytes.Equal(publicKey.Marshal(), expected.Marshal()) || body.SSHKeys["ed25519_private"] != string(keyPEM) {
		t.Fatal("cloud-init did not preserve the supplied host key pair")
	}
	if !body.SSHPassAuth || body.DisableRoot {
		t.Fatal("cloud-init did not enable password authentication for root")
	}
}

func TestFindByOrderRequiresExactInstanceIdentity(t *testing.T) {
	const name = "cats-rent-0123456789abcdef0123456789abcdef-01"
	for _, tc := range []struct {
		name, project, resource string
		want                    bool
	}{
		{name, "pilot", "bill", true},
		{"cats-rent-other", "pilot", "bill", false},
		{name, "other-project", "bill", false},
		{name, "pilot", "different-bill", false},
	} {
		calls := 0
		client := Client{cfg: Config{RegionID: "region", ProjectID: "pilot"}}
		client.run = func(_ context.Context, args ...string) ([]byte, []byte, error) {
			calls++
			var value any
			switch {
			case slices.Contains(args, "ListEcsInstances") && slices.Contains(args, "--resourceID"):
				value = map[string]any{"results": []any{}, "totalCount": 0}
			case slices.Contains(args, "QueryEcsOrderUuid") && slices.Contains(args, "master-order"):
				value = map[string]any{"instanceIDList": []string{"instance"}}
			case slices.Contains(args, "ListEcsInstances") && slices.Contains(args, "--instanceIDList") && slices.Contains(args, "instance") && slices.Contains(args, "pilot"):
				value = map[string]any{"results": []map[string]string{{"instanceID": "instance", "instanceName": tc.name, "projectID": tc.project, "resourceID": tc.resource}}, "totalCount": 1}
			default:
				t.Fatalf("unexpected lookup: %v", args)
			}
			return []byte(jsonArg(map[string]any{"statusCode": 800, "returnObj": value})), nil, nil
		}
		got, err := client.FindByOrder(t.Context(), name, Order{ID: "master-order", ResourceID: "bill"})
		if calls != 3 || (err == nil) != tc.want || tc.want && got.ID != "instance" || !tc.want && got.ID != "" {
			t.Fatalf("FindByOrder(%+v) = %+v, %v (%d calls)", tc, got, err, calls)
		}
	}
}

func TestFindByOrderWithOnlyResourceID(t *testing.T) {
	const name = "cats-rent-0123456789abcdef0123456789abcdef-01"
	for _, listedName := range []string{name, "different-machine"} {
		client := Client{cfg: Config{RegionID: "region", ProjectID: "pilot"}}
		client.run = func(_ context.Context, args ...string) ([]byte, []byte, error) {
			filter := slices.Index(args, "--resourceID")
			if args[1] != "ListEcsInstances" || filter < 0 || args[filter+1] != "bill" || !slices.Contains(args, "pilot") {
				t.Fatal("expected a scoped, read-only lookup by resource ID")
			}
			return []byte(jsonArg(map[string]any{"statusCode": 800, "returnObj": map[string]any{
				"totalCount": 1, "results": []map[string]string{{"instanceID": "vm", "instanceName": listedName, "resourceID": "bill", "projectID": "pilot"}},
			}})), nil, nil
		}
		got, err := client.FindByOrder(t.Context(), name, Order{ResourceID: "bill"})
		if listedName == name && (err != nil || got.ID != "vm") || listedName != name && (err == nil || got.ID != "") {
			t.Fatalf("unexpected resource match: %+v, %v", got, err)
		}
	}
}

func TestBillRequiresEvidenceForEveryResourceAcrossCSTCycles(t *testing.T) {
	machine := Machine{ID: "ecs", ResourceID: "ecs-billing", EIPID: "eip", EIPResourceID: "eip-billing", ProjectID: "pilot",
		Disks: []Disk{{ID: "system", Packaged: true}, {ID: "data", ResourceID: "data-billing"}}}
	client := Client{cfg: Config{ProjectID: "pilot"}}
	from := time.Date(2026, 11, 30, 22, 57, 0, 0, billingZone)
	to := time.Date(2026, 12, 1, 0, 3, 0, 0, billingZone)
	now := to.Add(2 * time.Hour)
	for _, missing := range []string{"data-billing", ""} {
		client.run = func(_ context.Context, args ...string) ([]byte, []byte, error) {
			resource := args[slices.Index(args, "--resourceId")+1]
			if !slices.Contains(args, "--resourceId") {
				resource = "system"
			}
			cycle := args[slices.Index(args, "--billingCycleId")+1]
			page := args[slices.Index(args, "--pageNo")+1]
			if !slices.Contains(args, "pilot") || (resource == "system" && slices.Contains(args, "--resourceId")) {
				t.Fatal("unexpected billing project or resource")
			}
			var interval string
			var count int
			if cycle == "202611" && page == "1" {
				interval, count = "2026-11-30 22:00:00 - 2026-11-30 22:59:59", 1
			} else if cycle == "202612" && page == "1" {
				interval, count = "2026-11-30 23:00:00 - 2026-11-30 23:59:59", 3
			} else if cycle == "202612" && page == "2" {
				interval, count = "2026-12-01 00:00:00 - 2026-12-01 00:59:59", 3
			} else if cycle == "202701" && page == "1" {
				count = 0
			} else {
				t.Fatal("unexpected billing cycle or page")
			}
			rows := []map[string]string{}
			if resource == missing || count == 0 {
				count = 0
			} else {
				amount := "0.01"
				if resource == "eip-billing" {
					amount = "0.00"
				}
				rows = append(rows, map[string]string{"resourceId": resource, "billingCycleId": cycle, "consumeDate": interval, "payableAmount": amount})
				if resource == "system" {
					rows[0]["resourceId"], rows[0]["realResourceId"] = "system-billing", "system"
				}
				if cycle == "202612" && page == "1" {
					duplicate := make(map[string]string, len(rows[0]))
					for key, value := range rows[0] {
						duplicate[key] = value
					}
					duplicate["consumeDate"] = "2026-11-30 22:00:00 - 2026-11-30 22:59:59"
					rows = append(rows, duplicate)
				}
			}
			result := map[string]any{"statusCode": 800, "returnObj": map[string]any{"result": rows, "totalCount": count}}
			return []byte(jsonArg(result)), nil, nil
		}
		bill, err := client.Bills(t.Context(), machine, from, time.Time{}, to, now)
		if err != nil {
			t.Fatal(err)
		}
		if missing != "" && (bill.Complete || bill.Units != 6_000_000) {
			t.Fatalf("missing disk evidence was lost: %+v", bill)
		}
		if missing == "" && (!bill.Complete || bill.Units != 9_000_000) {
			t.Fatalf("billed usage was not added across pages and cycles: %+v", bill)
		}
	}
}

func TestBillUsesEachResourcesConfirmedReleaseTime(t *testing.T) {
	hour := time.Date(2026, 12, 4, 11, 0, 0, 0, billingZone)
	machine := Machine{ID: "vm", ResourceID: "compute", EIPID: "eip", EIPResourceID: "network",
		GoneAt: hour.Add(-time.Second), EIPGoneAt: hour.Add(time.Second), Disks: []Disk{{ID: "system", ResourceID: "disk", GoneAt: hour.Add(-time.Second)}}}
	for _, nextHourBilled := range []bool{false, true} {
		client := Client{run: func(_ context.Context, args ...string) ([]byte, []byte, error) {
			id := args[slices.Index(args, "--resourceId")+1]
			rows := []map[string]string{{"resourceId": id, "consumeDate": "2026-12-04 10:00:00 - 2026-12-04 10:59:59", "payableAmount": "0.01"}}
			if id == "network" && nextHourBilled {
				rows = append(rows, map[string]string{"resourceId": id, "consumeDate": "2026-12-04 11:00:00 - 2026-12-04 11:59:59", "payableAmount": "0.01"})
			}
			result := map[string]any{"statusCode": 800, "returnObj": map[string]any{"result": rows, "totalCount": len(rows)}}
			return []byte(jsonArg(result)), nil, nil
		}}
		bill, err := client.Bills(t.Context(), machine, hour.Add(-time.Minute), time.Time{}, hour.Add(time.Minute), hour.Add(2*time.Hour))
		if err != nil || bill.Complete != nextHourBilled {
			t.Fatalf("next hour billed=%t: bill=%+v error=%v", nextHourBilled, bill, err)
		}
		if bill.Complete && bill.Units != 4_000_000 {
			t.Fatalf("unexpected total: %+v", bill)
		}
	}
}

func TestSecondBasedBillEndDoesNotRequireAnotherHourAfterRelease(t *testing.T) {
	hour := time.Date(2026, 12, 4, 11, 0, 0, 0, billingZone)
	start, requested, gone := hour.Add(-time.Minute), hour.Add(-10*time.Second), hour.Add(3*time.Second)
	for _, tc := range []struct {
		end, now time.Time
		complete bool
	}{
		{hour.Add(-3 * time.Second), hour.Add(time.Hour), true},
		{hour.Add(-3 * time.Second), hour.Add(time.Minute), false},
		{hour.Add(-20 * time.Second), hour.Add(time.Hour), false},
		{hour, hour.Add(time.Hour), false},
	} {
		dateSpan := start.Format(time.DateTime) + " - " + tc.end.Format(time.DateTime)
		row := billRow{ConsumeDate: json.RawMessage(jsonArg(dateSpan)), UsageType: "秒", UsageDuration: json.RawMessage(jsonArg(int(tc.end.Sub(start) / time.Second)))}
		interval, ok := row.usageInterval()
		if !ok || !interval.end.Equal(tc.end) || coversUsage([]usageInterval{interval}, start, time.Time{}, gone, requested, tc.now) != tc.complete {
			t.Fatalf("unexpected coverage for %+v: %+v", tc, interval)
		}
	}
}

func TestBillFoshanUsagePostedInFollowingCycle(t *testing.T) {
	hour := time.Date(2026, 12, 4, 16, 0, 0, 0, billingZone)
	created := time.Date(2026, 12, 4, 16, 33, 28, 0, billingZone)
	ready := time.Date(2026, 12, 4, 16, 34, 16, 0, billingZone)
	requested := time.Date(2026, 12, 4, 16, 37, 24, 0, billingZone)
	released := time.Date(2026, 12, 4, 16, 37, 58, 0, billingZone)
	machine := Machine{ID: "vm", ResourceID: "ecs", EIPID: "ip", EIPResourceID: "eip", ProjectID: "pilot",
		CreatedAt: created, ReleaseRequestedAt: requested, GoneAt: released.Add(-2 * time.Second), EIPGoneAt: released.Add(-time.Second),
		Disks: []Disk{{ID: "system", Packaged: true, GoneAt: released.Add(-time.Second)}, {ID: "data", GoneAt: released}}}
	secondRow := func(resource, realResource, amount string) map[string]string {
		return map[string]string{"resourceId": resource, "realResourceId": realResource, "masterResourceId": "ecs",
			"billingCycleId": "202701", "consumeDate": "2026-12-04 16:33:52 - 2026-12-04 16:37:33",
			"usageType": "秒", "usageDuration": "221", "payableAmount": amount}
	}
	client := Client{cfg: Config{ProjectID: "pilot"}}
	client.run = func(_ context.Context, args ...string) ([]byte, []byte, error) {
		var rows []map[string]string
		cycle := args[slices.Index(args, "--billingCycleId")+1]
		switch cycle {
		case "202612":
		case "202701":
			switch {
			case !slices.Contains(args, "--resourceId"):
				rows = append(rows, secondRow("system-billing", "system", "0.000675"), secondRow("data-billing", "data", "0.000169"))
			case slices.Contains(args, "ecs"):
				rows = append(rows, secondRow("ecs", "ecs", "0.014181"))
			case slices.Contains(args, "eip"):
				rows = append(rows, map[string]string{"resourceId": "eip", "billingCycleId": "202701", "masterResourceId": "ecs",
					"consumeDate": "2026-12-04 16:00:00 - 2026-12-04 16:59:59", "payableAmount": "0.000001"})
			default:
				t.Fatal("unexpected resource filter")
			}
		default:
			t.Fatalf("unexpected billing cycle %s", cycle)
		}
		result := map[string]any{"statusCode": 800, "returnObj": map[string]any{"result": rows, "totalCount": len(rows)}}
		return []byte(jsonArg(result)), nil, nil
	}
	for _, tc := range []struct {
		name     string
		ready    time.Time
		now      time.Time
		complete bool
	}{
		{"closed creation and release hour", ready, hour.Add(time.Hour), true},
		{"creation hour still open", ready, released.Add(time.Second), false},
		{"billing starts after delivery", created.Add(time.Second), hour.Add(time.Hour), false},
		{"legacy rental without readiness evidence", time.Time{}, hour.Add(time.Hour), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bill, err := client.Bills(t.Context(), machine, created.Add(-14*time.Second), tc.ready, released, tc.now)
			if err != nil || bill.Complete != tc.complete || bill.Units != 1_502_600 {
				t.Fatalf("Bills = %+v, %v, want complete=%t and 1502600 units", bill, err, tc.complete)
			}
		})
	}
}

func TestBillCombinesMidMonthUsageAcrossCycles(t *testing.T) {
	const (
		early = "2026-12-04 16:00:10 - 2026-12-04 16:00:20"
		late  = "2026-12-04 16:00:20 - 2026-12-04 16:00:40"
		whole = "2026-12-04 16:00:10 - 2026-12-04 16:00:40"
	)
	type charge struct{ span, seconds, amount string }
	for _, tc := range []struct {
		name               string
		current, following []charge
		wantUnits          int64
	}{
		{"split before and after first billed second", []charge{{late, "20", "0.02"}}, []charge{{early, "10", "0.01"}}, 9_000_000},
		{"duplicate overlapping line items", []charge{{whole, "30", "0.03"}, {late, "20", "0.02"}}, []charge{{late, "20", "0.02"}}, 15_000_000},
		{"different amounts for the same interval", []charge{{whole, "30", "0.03"}}, []charge{{whole, "30", "0.04"}}, 0},
		{"ambiguous overlapping intervals", []charge{{whole, "30", "0.03"}}, []charge{{late, "20", "0.02"}}, 0},
		{"empty following cycle", []charge{{whole, "30", "0.03"}}, nil, 9_000_000},
	} {
		t.Run(tc.name, func(t *testing.T) {
			from := time.Date(2026, 12, 4, 16, 0, 10, 0, billingZone)
			ready, to := from.Add(15*time.Second), from.Add(30*time.Second)
			machine := Machine{ID: "vm", ResourceID: "ecs", EIPID: "ip", EIPResourceID: "eip",
				CreatedAt: from, Disks: []Disk{{ID: "disk", ResourceID: "evs"}}}
			client := Client{run: func(_ context.Context, args ...string) ([]byte, []byte, error) {
				id := args[slices.Index(args, "--resourceId")+1]
				cycle := args[slices.Index(args, "--billingCycleId")+1]
				charges := tc.current
				switch cycle {
				case "202612":
				case "202701":
					charges = tc.following
				default:
					t.Fatalf("unexpected billing cycle %s", cycle)
				}
				rows := make([]map[string]string, 0, len(charges))
				for _, item := range charges {
					rows = append(rows, map[string]string{"resourceId": id, "billingCycleId": cycle,
						"consumeDate": item.span, "usageType": "秒", "usageDuration": item.seconds, "payableAmount": item.amount})
				}
				result := map[string]any{"statusCode": 800, "returnObj": map[string]any{"result": rows, "totalCount": len(rows)}}
				return []byte(jsonArg(result)), nil, nil
			}}
			got, err := client.Bills(t.Context(), machine, from, ready, to, from.Add(time.Hour))
			if tc.wantUnits == 0 {
				if err == nil || !strings.Contains(err.Error(), "conflicting usage") || got.Complete {
					t.Fatalf("expected billing conflict, got %+v, %v", got, err)
				}
				return
			}
			if err != nil || !got.Complete || got.Units != tc.wantUnits {
				t.Fatalf("Bills = %+v, %v, want complete and %d units", got, err, tc.wantUnits)
			}
		})
	}
}

func TestBillCreationGapRequiresClosedHourAndBoundedDelay(t *testing.T) {
	hour := time.Date(2026, 12, 4, 16, 0, 0, 0, billingZone)
	from, ready, to := hour.Add(time.Minute), hour.Add(2*time.Minute), hour.Add(3*time.Minute)
	for _, tc := range []struct {
		gap      time.Duration
		now      time.Time
		complete bool
	}{
		{30 * time.Second, hour.Add(time.Hour), true},
		{31 * time.Second, hour.Add(time.Hour), false},
		{30 * time.Second, to.Add(time.Second), false},
	} {
		intervals := []usageInterval{{start: from.Add(tc.gap), end: to, exactEnd: true}}
		if got := coversUsage(intervals, from, ready, to, time.Time{}, tc.now); got != tc.complete {
			t.Fatalf("creation gap=%v now=%v: got %v, want %v", tc.gap, tc.now, got, tc.complete)
		}
	}
}

func TestCLIErrorDoesNotExposeArgumentsOrResponse(t *testing.T) {
	const private = "secret-request-and-response"
	client := Client{run: func(_ context.Context, _ ...string) ([]byte, []byte, error) {
		return []byte(`{"statusCode":900,"message":"` + private + `"}`), []byte(private), errors.New(private)
	}}
	err := client.call(t.Context(), "ecs", "CreateEcsInstance", nil, "--userPassword="+private)
	if err == nil || strings.Contains(err.Error(), private) {
		t.Fatal("CLI error leaked a private argument or response")
	}
}

func TestReleaseDetachedUsesExactUnboundAttachmentIdentities(t *testing.T) {
	machine := Machine{ID: "vm", Name: "cats-rent-0123456789abcdef0123456789abcdef-01", EIPID: "eip-1", EIPResourceID: "eip-resource", Disks: []Disk{{ID: "disk-1", ResourceID: "disk-resource"}, {ID: "disk-attached", ResourceID: "disk-other"}}}
	var writes []string
	client := Client{run: func(_ context.Context, args ...string) ([]byte, []byte, error) {
		var result string
		switch args[1] {
		case "ListEcsInstances":
			result = `{"totalCount":0,"results":[]}`
		case "ShowEip":
			result = `{"ID":"eip-1","resourceID":"eip-resource"}`
		case "GetEbsInfo":
			if slices.Contains(args, "disk-attached") {
				result = `{"diskID":"disk-attached","resourceID":"disk-other","instanceID":"another-vm","diskStatus":"available"}`
			} else {
				result = `{"diskID":"disk-1","resourceID":"disk-resource","diskStatus":"available"}`
			}
		case "DeleteEip", "RefundEbs":
			index := slices.Index(args, "--clientToken")
			if index < 0 || args[index+1] == "release-token" || slices.Contains(args, "disk-attached") {
				t.Fatal("unexpected attachment identity or shared token")
			}
			writes = append(writes, args[1])
			result = `{}`
		default:
			t.Fatalf("unexpected cloud call %s", args[1])
		}
		return []byte(`{"statusCode":800,"returnObj":` + result + `}`), nil, nil
	}}
	if err := client.Release(t.Context(), machine, "release-token"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(writes, []string{"DeleteEip", "RefundEbs"}) {
		t.Fatalf("detached cleanup operations: %v", writes)
	}
}

func TestRentalCatalogRefreshesApprovedPublicImages(t *testing.T) {
	client := Client{cfg: Config{RegionID: RegionID, AZName: AZName, CatalogSnapshotPath: t.TempDir() + "/catalog.json",
		Images:      []Image{{ID: "available", Name: "Old name", Type: 1, MinDiskGB: 40}, {ID: "inactive", Name: "Old image", Type: 1}},
		SystemDisks: []DiskLimit{{Type: "SAS", MinGB: 40, MaxGB: 100}}}}
	var imageQueries int
	client.run = func(_ context.Context, args ...string) ([]byte, []byte, error) {
		switch args[1] {
		case "ListEcsFlavor":
			return []byte(`{"statusCode":800,"returnObj":{"flavorList":[{"flavorID":"f","flavorName":"s7","available":true,"azList":["` + AZName + `"],"flavorCPU":2,"flavorRAM":4}]}}`), nil, nil
		case "ListImage":
			imageQueries++
			return []byte(`{"statusCode":800,"returnObj":{"totalCount":3,"images":[
				{"imageID":"available","imageName":"Current name","imageStatus":"active","osType":"linux","imageVisibilityCode":1,"diskSize":50},
				{"imageID":"inactive","imageStatus":"disabled","osType":"linux","imageVisibilityCode":1,"diskSize":40},
				{"imageID":"unapproved","imageStatus":"active","osType":"linux","imageVisibilityCode":1,"diskSize":40}]}}`), nil, nil
		default:
			t.Fatalf("unexpected call %s", args[1])
			return nil, nil, nil
		}
	}
	catalog, err := client.Catalog(t.Context())
	if err != nil || catalog.RefreshedAt.IsZero() || len(catalog.Images) != 1 || catalog.Images[0].Name != "Current name" || catalog.Images[0].MinDiskGB != 50 {
		t.Fatalf("unexpected image catalog: %+v, err=%v", catalog, err)
	}
	spec := Spec{FlavorName: "s7", ImageID: "available", SystemDiskType: "SAS", SystemDiskGB: 40, BandwidthMbps: 50}
	if _, _, err := client.validateSpec(t.Context(), spec); err == nil || imageQueries != 1 {
		t.Fatal("spec validation must use the refreshed minimum disk size and cached catalog")
	}
}

func TestRentalTrafficIsolatesReusedIP(t *testing.T) {
	from := time.Unix(1796361421, 0).UTC()
	through := time.Unix(1796361600, 0).UTC()
	const response = `{"statusCode":800,"returnObj":{"itemList":[{"itemName":"egress_throughput","itemUnit":"Byte","dimensions":[{"name":"instance","value":"192.0.2.1"}],"itemData":[{"timestamp":1796361420,"value":9000},{"timestamp":1796361480,"value":7000},{"timestamp":1796361540,"value":16},{"timestamp":1796361540,"value":16},{"timestamp":1796361600000,"value":0},{"timestamp":1796361660,"value":8000}]}]}}`
	machine := Machine{ID: "vm", IP: "192.0.2.1", EIPID: "eip-1", EIPResourceID: "resource-1", NetworkCardIDs: []string{"nic-1"}}
	for _, tc := range []struct {
		name string
		eip  string
		ok   bool
	}{
		{"original NIC", `{"ID":"eip-1","resourceID":"resource-1","eipAddress":"192.0.2.1","portID":"nic-1"}`, true},
		{"same address new EIP", `{"ID":"eip-2","resourceID":"resource-2","eipAddress":"192.0.2.1","associationID":"vm-2"}`, false},
		{"same EIP different VM", `{"ID":"eip-1","resourceID":"resource-1","eipAddress":"192.0.2.1","associationID":"vm-2"}`, false},
		{"detached EIP", `{"ID":"eip-1","resourceID":"resource-1","eipAddress":"192.0.2.1"}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls []string
			c := Client{cfg: Config{ProjectID: "test"}, run: func(_ context.Context, args ...string) ([]byte, []byte, error) {
				calls = append(calls, args[1])
				switch args[1] {
				case "QueryMonitorHistoryMetricData":
					if !slices.Contains(args, "1796361480") {
						t.Fatalf("query included the partial delivery minute: %v", args)
					}
					return []byte(response), nil, nil
				case "ShowEip":
					if !slices.Contains(args, machine.EIPID) {
						t.Fatalf("query did not use the original EIP ID: %v", args)
					}
					return []byte(`{"statusCode":800,"returnObj":` + tc.eip + `}`), nil, nil
				default:
					t.Fatalf("unexpected provider call: %s", args[1])
					return nil, nil, nil
				}
			}}
			early, err := c.Traffic(t.Context(), machine, from, through.Add(-2*time.Minute))
			if err != nil || early != (TrafficUsage{}) || len(calls) != 0 {
				t.Fatalf("an incomplete minute triggered monitoring: %+v, %v, %v", early, err, calls)
			}
			usage, err := c.Traffic(t.Context(), machine, from, through)
			if !slices.Equal(calls, []string{"QueryMonitorHistoryMetricData", "ShowEip"}) {
				t.Fatalf("samples must be checked against the binding after reading: %v", calls)
			}
			if tc.ok {
				if err != nil || usage.Bytes != 16 || !usage.Through.Equal(through) {
					t.Fatalf("expected one full-minute sample and a later zero: %+v, %v", usage, err)
				}
			} else if err == nil || usage != (TrafficUsage{}) {
				t.Fatalf("accepted samples for a changed or unverified EIP: %+v, %v", usage, err)
			}
		})
	}
}

func TestRentalReleaseNeverDeletesReplacementEIP(t *testing.T) {
	m := Machine{ID: "vm-1", Name: "cats-rent-0123456789abcdef0123456789abcdef-01", IP: "192.0.2.1", EIPID: "eip-old", EIPResourceID: "resource-old", GoneAt: time.Now()}
	for _, eip := range []string{
		`{"ID":"eip-new","resourceID":"resource-new","eipAddress":"192.0.2.1"}`,
		`{"ID":"eip-old","resourceID":"resource-new","eipAddress":"192.0.2.1"}`,
		`{"ID":"eip-old","resourceID":"resource-old","eipAddress":"192.0.2.1","associationID":"vm-new"}`,
	} {
		client := Client{run: func(_ context.Context, args ...string) ([]byte, []byte, error) {
			if args[1] != "ShowEip" || !slices.Contains(args, m.EIPID) {
				t.Fatalf("old cleanup tried to mutate a reused address: %v", args)
			}
			return []byte(`{"statusCode":800,"returnObj":` + eip + `}`), nil, nil
		}}
		if err := client.Release(t.Context(), m, "release-token"); err != nil {
			t.Fatal(err)
		}
	}
}

func TestOrderStatusFailedRecognisesUnfulfilledOrders(t *testing.T) {
	if !OrderStatusFailed("11") {
		t.Fatal("an accepted but unfulfilled provider order must be treated as failed")
	}
	if OrderStatusFailed("3") {
		t.Fatal("a fulfilled provider order must not be treated as failed")
	}
}

func TestInternalRentalInventoryDoesNotRequireEIP(t *testing.T) {
	public := Machine{ID: "vm-1", EIPID: "", Disks: []Disk{{ID: "disk-1"}}}
	if public.HasAttachmentInventory(1) {
		t.Fatal("a public rental without a visible EIP must stay incomplete")
	}
	internal := Machine{ID: "vm-1", Internal: true, Disks: []Disk{{ID: "disk-1"}}}
	if !internal.HasAttachmentInventory(1) {
		t.Fatal("a private-only rental must not require an EIP")
	}
}

func TestAllowedFlavorsRespectsFamilyFilters(t *testing.T) {
	flavors := []Flavor{{Name: "hs3vne.small.1"}, {Name: "s8e.large.2"}, {Name: "c7.large.2"}}
	denied := (&Client{cfg: Config{FlavorFamilyDenylist: []string{"hs3vne"}}}).allowedFlavors(flavors)
	if len(denied) != 2 {
		t.Fatalf("expected the denied family to be removed, got %+v", denied)
	}
	allowed := (&Client{cfg: Config{FlavorFamilyAllowlist: []string{"S8E"}}}).allowedFlavors(flavors)
	if len(allowed) != 1 || allowed[0].Name != "s8e.large.2" {
		t.Fatalf("expected only the allowlisted family, got %+v", allowed)
	}
	untouched := (&Client{cfg: Config{}}).allowedFlavors(flavors)
	if len(untouched) != len(flavors) {
		t.Fatalf("an unfiltered catalog must keep every flavor, got %+v", untouched)
	}
}
