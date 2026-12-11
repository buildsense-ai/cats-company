package aliyunrental

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

// newFakeClient builds a client pointed at a local fake of the ECS API. The fake
// reads the region a call was aimed at from the signed endpoint host, which is
// what lets one server answer for several regions.
func newFakeClient(t *testing.T, cfg Config, handle func(w http.ResponseWriter, r *http.Request, region string)) *Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		region := endpointRegion(r.Host)
		if region == "" {
			t.Errorf("request host %q carries no region", r.Host)
		}
		w.Header().Set("Content-Type", "application/json")
		handle(w, r, region)
	}))
	t.Cleanup(server.Close)
	client := NewWithHTTP(cfg, "ak-test", "sk-test", server.Client(),
		func() time.Time { return time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC) })
	client.baseURL = server.URL
	return client
}

// endpointRegion turns ecs.<region>.aliyuncs.com back into the region.
func endpointRegion(host string) string {
	if !strings.HasPrefix(host, "ecs.") || !strings.HasSuffix(host, ".aliyuncs.com") {
		return ""
	}
	return strings.TrimSuffix(strings.TrimPrefix(host, "ecs."), ".aliyuncs.com")
}

func writeJSON(w http.ResponseWriter, body string) {
	_, _ = w.Write([]byte(body))
}

// defaultNetwork serves the discovery calls a region answers when it has a
// default switch and the VPC's default security group.
func defaultNetwork(w http.ResponseWriter, r *http.Request, region string) bool {
	switch r.URL.Query().Get("Action") {
	case "DescribeVSwitches":
		writeJSON(w, fmt.Sprintf(
			`{"VSwitches":{"VSwitch":[{"VSwitchId":"vsw-%s","ZoneId":"%s-h","VpcId":"vpc-1","IsDefault":true}]},"TotalCount":1}`,
			region, region))
		return true
	case "DescribeSecurityGroups":
		writeJSON(w, `{"SecurityGroups":{"SecurityGroup":[{"SecurityGroupId":"sg-default","SecurityGroupName":"default","VpcId":"vpc-1"}]},"TotalCount":1}`)
		return true
	case "DescribeAvailableResource":
		writeJSON(w, fmt.Sprintf(
			`{"AvailableZones":{"AvailableZone":[{"ZoneId":"%s-h","StatusCategory":"WithStock"}]}}`, region))
		return true
	}
	return false
}

func TestAliyunCreateDiscoversDefaultSwitch(t *testing.T) {
	var mu sync.Mutex
	ranSwitch, ranZone, ranSecurityGroup := "", "", ""
	client := newFakeClient(t, Config{RegionID: "cn-hangzhou", ImageID: "img-1"},
		func(w http.ResponseWriter, r *http.Request, region string) {
			if defaultNetwork(w, r, region) {
				return
			}
			switch r.URL.Query().Get("Action") {
			case "RunInstances":
				mu.Lock()
				ranSwitch = r.URL.Query().Get("VSwitchId")
				ranZone = r.URL.Query().Get("ZoneId")
				ranSecurityGroup = r.URL.Query().Get("SecurityGroupId")
				mu.Unlock()
				writeJSON(w, `{"InstanceIdSets":{"InstanceIdSet":["i-default"]}}`)
			default:
				t.Errorf("unexpected action %q", r.URL.Query().Get("Action"))
			}
		})
	query := map[string]string{}
	var host string
	// The discovery call has to ask for the region's default switch, not for a
	// hand-configured id.
	client.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("Action") == "DescribeVSwitches" {
			host = r.Host
			query = map[string]string{}
			for key, values := range r.URL.Query() {
				query[key] = values[0]
			}
		}
		return http.DefaultTransport.RoundTrip(r)
	})}
	order, err := client.Create(context.Background(), rental.Spec{FlavorName: "ecs.gn7i-c8g1.2xlarge"},
		"cats-rent-default", "token", "secret", "")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if order.ID != "i-default" {
		t.Fatalf("order = %+v", order)
	}
	if query["IsDefault"] != "true" {
		t.Fatalf("DescribeVSwitches query = %v, want IsDefault=true", query)
	}
	if host != "ecs.cn-hangzhou.aliyuncs.com" {
		t.Fatalf("discovery host = %q", host)
	}
	mu.Lock()
	defer mu.Unlock()
	if ranSwitch != "vsw-cn-hangzhou" || ranZone != "cn-hangzhou-h" {
		t.Fatalf("RunInstances used switch %q in zone %q", ranSwitch, ranZone)
	}
	if ranSecurityGroup != "sg-default" {
		t.Fatalf("RunInstances used security group %q, want the VPC default", ranSecurityGroup)
	}
}

func TestAliyunCreateBuildsSecurityGroupWhenRegionHasNone(t *testing.T) {
	var mu sync.Mutex
	created, ingress, egress, ranSecurityGroup := "", map[string]string{}, map[string]string{}, ""
	client := newFakeClient(t, Config{RegionID: "cn-hangzhou", ImageID: "img-1"},
		func(w http.ResponseWriter, r *http.Request, region string) {
			values := r.URL.Query()
			switch values.Get("Action") {
			case "DescribeVSwitches":
				writeJSON(w, `{"VSwitches":{"VSwitch":[{"VSwitchId":"vsw-h","ZoneId":"cn-hangzhou-h","VpcId":"vpc-1","IsDefault":true}]},"TotalCount":1}`)
			case "DescribeSecurityGroups":
				writeJSON(w, `{"SecurityGroups":{"SecurityGroup":[]},"TotalCount":0}`)
			case "CreateSecurityGroup":
				mu.Lock()
				created = fmt.Sprintf("%s/%s/%s", values.Get("SecurityGroupName"), values.Get("VpcId"), values.Get("RegionId"))
				mu.Unlock()
				writeJSON(w, `{"SecurityGroupId":"sg-created"}`)
			case "AuthorizeSecurityGroup":
				mu.Lock()
				for _, key := range []string{"SecurityGroupId", "IpProtocol", "PortRange", "SourceCidrIp"} {
					ingress[key] = values.Get(key)
				}
				mu.Unlock()
				writeJSON(w, `{}`)
			case "AuthorizeSecurityGroupEgress":
				mu.Lock()
				for _, key := range []string{"SecurityGroupId", "IpProtocol", "PortRange", "DestCidrIp"} {
					egress[key] = values.Get(key)
				}
				mu.Unlock()
				writeJSON(w, `{}`)
			case "DescribeAvailableResource":
				writeJSON(w, `{"AvailableZones":{"AvailableZone":[{"ZoneId":"cn-hangzhou-h","StatusCategory":"WithStock"}]}}`)
			case "RunInstances":
				mu.Lock()
				ranSecurityGroup = values.Get("SecurityGroupId")
				mu.Unlock()
				writeJSON(w, `{"InstanceIdSets":{"InstanceIdSet":["i-fresh"]}}`)
			default:
				t.Errorf("unexpected action %q", values.Get("Action"))
			}
		})
	if _, err := client.Create(context.Background(), rental.Spec{FlavorName: "ecs.gn7i-c8g1.2xlarge"},
		"cats-rent-sg", "token", "secret", ""); err != nil {
		t.Fatalf("create: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if created != "cats-rental/vpc-1/cn-hangzhou" {
		t.Fatalf("CreateSecurityGroup = %q", created)
	}
	wantIngress := map[string]string{
		"SecurityGroupId": "sg-created", "IpProtocol": "tcp", "PortRange": "22/22", "SourceCidrIp": "0.0.0.0/0",
	}
	for key, want := range wantIngress {
		if ingress[key] != want {
			t.Fatalf("ingress rule %s = %q, want %q", key, ingress[key], want)
		}
	}
	wantEgress := map[string]string{
		"SecurityGroupId": "sg-created", "IpProtocol": "all", "PortRange": "-1/-1", "DestCidrIp": "0.0.0.0/0",
	}
	for key, want := range wantEgress {
		if egress[key] != want {
			t.Fatalf("egress rule %s = %q, want %q", key, egress[key], want)
		}
	}
	if ranSecurityGroup != "sg-created" {
		t.Fatalf("RunInstances used security group %q, want the created one", ranSecurityGroup)
	}
}

func TestAliyunDuplicateRuleIsSuccess(t *testing.T) {
	client := newFakeClient(t, Config{RegionID: "cn-hangzhou", ImageID: "img-1"},
		func(w http.ResponseWriter, r *http.Request, region string) {
			switch r.URL.Query().Get("Action") {
			case "DescribeVSwitches":
				writeJSON(w, `{"VSwitches":{"VSwitch":[{"VSwitchId":"vsw-h","ZoneId":"cn-hangzhou-h","VpcId":"vpc-1","IsDefault":true}]},"TotalCount":1}`)
			case "DescribeSecurityGroups":
				writeJSON(w, `{"SecurityGroups":{"SecurityGroup":[]},"TotalCount":0}`)
			case "CreateSecurityGroup":
				writeJSON(w, `{"SecurityGroupId":"sg-created"}`)
			case "AuthorizeSecurityGroup", "AuthorizeSecurityGroupEgress":
				// A rule that already exists is not an error for a setup that
				// has to be idempotent.
				w.WriteHeader(http.StatusBadRequest)
				writeJSON(w, `{"Code":"InvalidPermission.Duplicate","Message":"rule already exists"}`)
			default:
				t.Errorf("unexpected action %q", r.URL.Query().Get("Action"))
			}
		})
	network, err := client.ensureNetwork(context.Background(), "cn-hangzhou")
	if err != nil {
		t.Fatalf("ensure network: %v", err)
	}
	if network["cn-hangzhou-h"] != "vsw-h" {
		t.Fatalf("network = %v", network)
	}
	if cached, err := client.ensureNetwork(context.Background(), "cn-hangzhou"); err != nil || cached["cn-hangzhou-h"] != "vsw-h" {
		t.Fatalf("cached network = %v, err = %v", cached, err)
	}
}

func TestAliyunCreateFallsBackToNextRegion(t *testing.T) {
	var mu sync.Mutex
	var runRegions, findRegions []string
	client := newFakeClient(t,
		Config{
			RegionID: "cn-hangzhou", Regions: []string{"cn-hangzhou", "cn-beijing"}, ImageID: "img-1",
			ZoneID: "cn-hangzhou-h", VSwitchID: "vsw-primary", SecurityGroupIDs: []string{"sg-primary"},
		},
		func(w http.ResponseWriter, r *http.Request, region string) {
			query := r.URL.Query()
			if query.Get("Action") == "DescribeVSwitches" {
				if region == "cn-hangzhou" {
					if query.Get("VSwitchId") != "vsw-primary" {
						t.Error("primary region did not use its pinned switch")
					}
					writeJSON(w, `{"VSwitches":{"VSwitch":[{"VSwitchId":"vsw-primary","ZoneId":"cn-hangzhou-h","VpcId":"vpc-primary"}]},"TotalCount":1}`)
					return
				}
				if query.Get("VSwitchId") != "" || query.Get("IsDefault") != "true" {
					t.Error("fallback region did not discover its own default switch")
				}
			}
			if query.Get("Action") == "DescribeSecurityGroups" && (region != "cn-beijing" || query.Get("VpcId") != "vpc-1") {
				t.Error("security group discovery did not use the fallback VPC")
			}
			if defaultNetwork(w, r, region) {
				return
			}
			switch query.Get("Action") {
			case "RunInstances":
				mu.Lock()
				runRegions = append(runRegions, region)
				mu.Unlock()
				if region == "cn-hangzhou" {
					if query.Get("VSwitchId") != "vsw-primary" || query.Get("SecurityGroupId") != "sg-primary" || query.Get("ZoneId") != "cn-hangzhou-h" {
						t.Error("primary create did not use its pinned network")
					}
					w.WriteHeader(http.StatusForbidden)
					writeJSON(w, `{"Code":"OperationDenied.NoStock","Message":"sold out"}`)
					return
				}
				if query.Get("VSwitchId") != "vsw-cn-beijing" || query.Get("SecurityGroupId") != "sg-default" || query.Get("ZoneId") != "cn-beijing-h" {
					t.Error("fallback create did not use its own network")
				}
				writeJSON(w, `{"InstanceIdSets":{"InstanceIdSet":["i-beijing"]}}`)
			case "DescribeInstances":
				mu.Lock()
				findRegions = append(findRegions, region)
				mu.Unlock()
				if region == "cn-hangzhou" {
					writeJSON(w, `{"Instances":{"Instance":[]},"TotalCount":0}`)
					return
				}
				writeJSON(w, `{"Instances":{"Instance":[{"InstanceId":"i-beijing","InstanceName":"cats-rent-multi","Status":"Running","ZoneId":"cn-beijing-h","PublicIpAddress":{"IpAddress":["47.1.2.3"]}}]},"TotalCount":1}`)
			case "DescribeDisks":
				writeJSON(w, `{"Disks":{"Disk":[{"DiskId":"d-1","Category":"cloud_essd","Size":40}]}}`)
			default:
				t.Errorf("unexpected action %q", r.URL.Query().Get("Action"))
			}
		})
	order, err := client.Create(context.Background(), rental.Spec{FlavorName: "ecs.gn7i-c8g1.2xlarge"},
		"cats-rent-multi", "token", "secret", "")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if order.ID != "i-beijing" {
		t.Fatalf("order = %+v", order)
	}
	mu.Lock()
	if len(runRegions) != 2 || runRegions[0] != "cn-hangzhou" || runRegions[1] != "cn-beijing" {
		mu.Unlock()
		t.Fatalf("RunInstances regions = %v, want the sold-out region then the next one", runRegions)
	}
	mu.Unlock()
	// The order carries no machine record, so the region comes back through Find.
	machine, err := client.Find(context.Background(), "cats-rent-multi")
	if err != nil {
		t.Fatalf("find: %v", err)
	}
	if machine.Region != "cn-beijing" {
		t.Fatalf("machine region = %q, want cn-beijing", machine.Region)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(findRegions) != 2 || findRegions[0] != "cn-hangzhou" || findRegions[1] != "cn-beijing" {
		t.Fatalf("DescribeInstances regions = %v", findRegions)
	}
}

func TestAliyunFindReleaseGoneUseMachineRegion(t *testing.T) {
	var mu sync.Mutex
	seen := map[string][]string{}
	record := func(action, region string) {
		mu.Lock()
		defer mu.Unlock()
		seen[action] = append(seen[action], region)
	}
	client := newFakeClient(t,
		Config{RegionID: "cn-hangzhou", Regions: []string{"cn-hangzhou", "cn-beijing"}, ImageID: "img-1"},
		func(w http.ResponseWriter, r *http.Request, region string) {
			values := r.URL.Query()
			action := values.Get("Action")
			switch action {
			case "DescribeInstances":
				record(action, region)
				if values.Get("InstanceIds") != "" {
					writeJSON(w, `{"Instances":{"Instance":[]},"TotalCount":0}`)
					return
				}
				if region == "cn-hangzhou" {
					writeJSON(w, `{"Instances":{"Instance":[]},"TotalCount":0}`)
					return
				}
				writeJSON(w, fmt.Sprintf(`{"Instances":{"Instance":[{"InstanceId":"i-remote","InstanceName":"cats-rent-remote","Status":"Running","ZoneId":"%s-h","PublicIpAddress":{"IpAddress":["47.1.2.9"]}}]},"TotalCount":1}`, region))
			case "DescribeDisks":
				record(action, region)
				writeJSON(w, `{"Disks":{"Disk":[{"DiskId":"d-remote","Category":"cloud_essd","Size":40}]}}`)
			case "DeleteInstance":
				record(action, region)
				if values.Get("RegionId") != region {
					t.Errorf("DeleteInstance RegionId = %q on the %q endpoint", values.Get("RegionId"), region)
				}
				writeJSON(w, `{}`)
			default:
				t.Errorf("unexpected action %q", action)
			}
		})
	machine, err := client.Find(context.Background(), "cats-rent-remote")
	if err != nil {
		t.Fatalf("find: %v", err)
	}
	if machine.Region != "cn-beijing" || machine.ID != "i-remote" {
		t.Fatalf("machine = %+v", machine)
	}
	mu.Lock()
	disks := append([]string{}, seen["DescribeDisks"]...)
	mu.Unlock()
	if len(disks) != 1 || disks[0] != "cn-beijing" {
		t.Fatalf("DescribeDisks regions = %v, want the machine's own region", disks)
	}
	if err := client.Release(context.Background(), machine, "token"); err != nil {
		t.Fatalf("release: %v", err)
	}
	gone, err := client.Gone(context.Background(), &machine)
	if err != nil {
		t.Fatalf("gone: %v", err)
	}
	if !gone {
		t.Fatal("an empty instance list must report the machine as gone")
	}
	// A machine written before the region was recorded still releases through
	// the configured region.
	if err := client.Release(context.Background(), rental.Machine{ID: "i-legacy"}, "token"); err != nil {
		t.Fatalf("legacy release: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if got := seen["DeleteInstance"]; len(got) != 2 || got[0] != "cn-beijing" || got[1] != "cn-hangzhou" {
		t.Fatalf("DeleteInstance regions = %v, want the machine region then the configured one", got)
	}
	if got := seen["DescribeInstances"]; len(got) != 3 || got[0] != "cn-hangzhou" || got[1] != "cn-beijing" || got[2] != "cn-beijing" {
		t.Fatalf("DescribeInstances regions = %v", got)
	}
}

// roundTripFunc lets a test observe the request the client is about to send.
type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
