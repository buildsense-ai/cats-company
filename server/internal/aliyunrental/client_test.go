package aliyunrental

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

func testConfig() Config {
	return Config{
		RegionID: "cn-hangzhou", VSwitchID: "vsw-test",
		SecurityGroupIDs: []string{"sg-test"}, ImageID: "img-test",
	}
}

func testClient(t *testing.T, handler http.HandlerFunc) (*Client, *httptest.Server) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	client := &Client{
		cfg: testConfig(), accessKey: "ak-test", secretKey: "sk-test",
		host: "ecs.cn-hangzhou.aliyuncs.com", httpClient: server.Client(),
		now:     func() time.Time { return time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC) },
		baseURL: server.URL,
	}
	return client, server
}

func TestAliyunQuoteHardware(t *testing.T) {
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("Action") != "DescribeInstanceTypes" || q.Get("InstanceTypes.1") != "ecs.cpu" || q.Get("InstanceTypes.3") != "ecs.unknown" {
			t.Errorf("unexpected instance type filter")
		}
		_, _ = w.Write([]byte(`{"InstanceTypes":{"InstanceType":[
			{"InstanceTypeId":"ecs.gpu","CpuCoreCount":8,"MemorySize":30.5,"GPUAmount":2,"GPUSpec":"NVIDIA A10","GPUMemorySize":24},
			{"InstanceTypeId":"ecs.cpu","GPUAmount":0},{"InstanceTypeId":"ecs.unknown"},{"InstanceTypeId":"ecs.extra"}]}}`))
	})
	got := client.QuoteHardware(t.Context(), []string{"ecs.cpu", "ecs.gpu", "ecs.unknown"})
	gpu := got["ecs.gpu"]
	if len(got) != 3 || gpu.VCPU != 8 || gpu.MemoryGiB != 30.5 || gpu.GPUCount == nil || *gpu.GPUCount != 2 || gpu.GPUType != "NVIDIA A10" || gpu.GPUMemoryGiB != 24 {
		t.Fatalf("wrong GPU hardware: %#v", got)
	}
	if count := got["ecs.cpu"].GPUCount; count == nil || *count != 0 || got["ecs.unknown"].GPUCount != nil {
		t.Fatal("missing GPU count must differ from explicit zero")
	}
}

func TestAliyunSignatureAndQueryEncoding(t *testing.T) {
	var seen http.Header
	var seenQuery string
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = r.Header.Clone()
		seenQuery = r.URL.RawQuery
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"InstanceTypes":{"InstanceType":[{"InstanceTypeId":"ecs.gn7i-c8g1.2xlarge","CpuCoreCount":8,"MemorySize":30,"GPUAmount":1,"GPUSpec":"NVIDIA A10","InstanceTypeFamily":"gn7i","CpuArchitecture":"x86_64"}]}}`))
	})
	if _, err := client.Catalog(context.Background()); err != nil {
		t.Fatal(err)
	}
	authorization := seen.Get("Authorization")
	if !strings.HasPrefix(authorization, "ACS3-HMAC-SHA256 Credential=ak-test,SignedHeaders=") {
		t.Fatalf("authorization = %q", authorization)
	}
	// The scope-path form (ak/date/region/service/aliyun_v4_request) is rejected
	// by the live endpoint with InvalidAccessKeyId, so guard against it returning.
	if strings.Contains(authorization, "aliyun_v4_request") {
		t.Fatalf("authorization carries a credential scope path: %q", authorization)
	}
	for _, header := range []string{"X-Acs-Action", "X-Acs-Date", "X-Acs-Signature-Nonce", "X-Acs-Content-Sha256", "X-Acs-Version"} {
		if seen.Get(header) == "" {
			t.Fatalf("missing signed header %s", header)
		}
	}
	if !strings.HasPrefix(seenQuery, "Action=DescribeInstanceTypes") || !strings.Contains(seenQuery, "Version=2014-05-26") {
		t.Fatalf("query = %q", seenQuery)
	}
}

func TestAliyunCanonicalQuerySortsAndEncodes(t *testing.T) {
	query := canonicalQuery(map[string]string{"b": "x y", "a": "1", "c": "*~"})
	if query != "a=1&b=x%20y&c=%2A~" {
		t.Fatalf("canonical query = %q", query)
	}
}

func TestAliyunFindMapsPublicAddressAndDisks(t *testing.T) {
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Query().Get("Action") {
		case "DescribeInstances":
			_, _ = w.Write([]byte(`{"Instances":{"Instance":[{"InstanceId":"i-123","InstanceName":"cats-rent-abc","Status":"Running","ZoneId":"cn-hangzhou-h","CreationTime":"2026-12-10T08:00Z","PublicIpAddress":{"IpAddress":["47.1.2.3"]},"VpcAttributes":{"PrivateIpAddress":{"IpAddress":["10.0.0.5"]}}}]},"TotalCount":1}`))
		case "DescribeDisks":
			_, _ = w.Write([]byte(`{"Disks":{"Disk":[{"DiskId":"d-1","Type":"system","Category":"cloud_essd","Size":40}]}}`))
		default:
			t.Errorf("unexpected action %q", r.URL.Query().Get("Action"))
		}
	})
	machine, err := client.Find(context.Background(), "cats-rent-abc")
	if err != nil {
		t.Fatal(err)
	}
	if machine.ID != "i-123" || machine.IP != "47.1.2.3" || machine.PrivateIP != "10.0.0.5" {
		t.Fatalf("machine = %+v", machine)
	}
	if !machine.HasAttachmentInventory(1) {
		t.Fatalf("attachment inventory incomplete: %+v", machine.Disks)
	}
	if machine.Disks[0].Type != "cloud_essd" || machine.Disks[0].SizeGB != 40 || !machine.Disks[0].System {
		t.Fatalf("disk = %+v", machine.Disks[0])
	}
}

func TestAliyunGoneTreatsNotFoundAsDeleted(t *testing.T) {
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"Code":"InvalidInstanceId.NotFound","Message":"not found"}`))
	})
	machine := rental.Machine{ID: "i-gone"}
	gone, err := client.Gone(context.Background(), &machine)
	if err != nil {
		t.Fatal(err)
	}
	if !gone {
		t.Fatal("a missing instance must be reported as gone")
	}
}

func TestAliyunCreateRejectionIsClassified(t *testing.T) {
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"Code":"InvalidVSwitchId.NotFound","Message":"vswitch missing"}`))
	})
	_, err := client.Create(context.Background(), rental.Spec{FlavorName: "ecs.gn7i-c8g1.2xlarge", SystemDiskGB: 40},
		"cats-rent-test-01", "token", "password", "")
	if !errors.Is(err, ErrRejected) {
		t.Fatalf("create error = %v, want ErrRejected", err)
	}
}

func TestAliyunQuoteDefaultsTheSystemDisk(t *testing.T) {
	var seen string
	client, server := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = r.URL.RawQuery
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"PriceInfo":{"Price":{"TradePrice":0.202}}}`))
	})
	defer server.Close()
	// Callers that never mention a disk size must not turn into a
	// DescribePrice error; Create already falls back to the image default.
	if _, err := client.Quote(context.Background(), rental.Spec{FlavorName: "ecs.t6-c1m1.large"}); err != nil {
		t.Fatalf("quote: %v", err)
	}
	if !strings.Contains(seen, "SystemDisk.Size=40") && !strings.Contains(seen, "SystemDisk.Size%3D40") {
		t.Fatalf("query = %q, want the default disk size", seen)
	}
}
