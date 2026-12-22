package aliyunrental

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/openchat/openchat/server/internal/rental"
)

// The platform aggregates and resells compute: a rental only needs a public
// address and a root password, so a region does not have to be prepared by an
// operator. The client discovers the region's default switch and security group
// and only creates what is missing.
const (
	// defaultGroupName is the security group Alibaba Cloud creates with a VPC.
	defaultGroupName = "default"
	// rentalGroupName names the group this client creates when a region has
	// nothing usable.
	rentalGroupName   = "cats-rental"
	vswitchPageSize   = 50
	vswitchMaxPages   = 10
	securityGroupPage = 50
)

// errZoneUnavailable marks a zone that cannot sell the instance right now, so
// Create should try the next one instead of failing the rental.
var errZoneUnavailable = errors.New("aliyun zone cannot serve this instance")

// errNoSwitch means a region has no switch a rental could join.
var errNoSwitch = errors.New("aliyun region has no switch")

type vSwitch struct {
	VSwitchID string `json:"VSwitchId"`
	ZoneID    string `json:"ZoneId"`
	VpcID     string `json:"VpcId"`
	IsDefault bool   `json:"IsDefault"`
}

type describeVSwitchesResponse struct {
	VSwitches struct {
		VSwitch []vSwitch `json:"VSwitch"`
	} `json:"VSwitches"`
	TotalCount int `json:"TotalCount"`
}

type securityGroup struct {
	SecurityGroupID   string `json:"SecurityGroupId"`
	SecurityGroupName string `json:"SecurityGroupName"`
	VpcID             string `json:"VpcId"`
}

type describeSecurityGroupsResponse struct {
	SecurityGroups struct {
		SecurityGroup []securityGroup `json:"SecurityGroup"`
	} `json:"SecurityGroups"`
	TotalCount int `json:"TotalCount"`
}

type createSecurityGroupResponse struct {
	SecurityGroupID string `json:"SecurityGroupId"`
}

type availableResourceResponse struct {
	AvailableZones struct {
		AvailableZone []availableZone `json:"AvailableZone"`
	} `json:"AvailableZones"`
}

type availableZone struct {
	ZoneID             string `json:"ZoneId"`
	AvailableResources struct {
		AvailableResource []struct {
			SupportedResources struct {
				SupportedResource []struct {
					Value          string `json:"Value"`
					Status         string `json:"Status"`
					StatusCategory string `json:"StatusCategory"`
				} `json:"SupportedResource"`
			} `json:"SupportedResources"`
		} `json:"AvailableResource"`
	} `json:"AvailableResources"`
}

const (
	skuInStock = iota
	skuUnknown
	skuSoldOut
)

func (z availableZone) stockRank(instanceType string) int {
	rank := skuUnknown
	for _, group := range z.AvailableResources.AvailableResource {
		for _, item := range group.SupportedResources.SupportedResource {
			if item.Value != instanceType {
				continue
			}
			if item.StatusCategory == "WithoutStock" || item.Status == "SoldOut" {
				rank = skuSoldOut
			} else if item.StatusCategory == "WithStock" {
				return skuInStock
			}
		}
	}
	return rank
}

// regionNetwork is the addressing a region offers a rental: one default switch
// per zone plus the security group the instance joins.
type regionNetwork struct {
	switches map[string]string
	sgIDs    []string
}

// ensureNetwork returns the region's zoneId -> vSwitchId map, discovering and
// caching it the first time the region is used.
func (c *Client) ensureNetwork(ctx context.Context, region string) (map[string]string, error) {
	network, err := c.network(ctx, region)
	if err != nil {
		return nil, err
	}
	return network.switches, nil
}

// network is ensureNetwork plus the security group, which Create needs.
func (c *Client) network(ctx context.Context, region string) (*regionNetwork, error) {
	region = c.machineRegion(region)
	if network, ok := c.cachedNetwork(region); ok {
		return network, nil
	}
	switches, vpcID, err := c.discoverSwitches(ctx, region)
	if err != nil {
		return nil, err
	}
	if len(switches) == 0 {
		return nil, fmt.Errorf("%w: aliyun region %s has no switch", errNoSwitch, region)
	}
	sgIDs, err := c.discoverSecurityGroups(ctx, region, vpcID)
	if err != nil {
		return nil, err
	}
	network := &regionNetwork{switches: switches, sgIDs: sgIDs}
	c.storeNetwork(region, network)
	return network, nil
}

func (c *Client) cachedNetwork(region string) (*regionNetwork, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	network, ok := c.networks[region]
	return network, ok
}

func (c *Client) storeNetwork(region string, network *regionNetwork) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.networks == nil {
		c.networks = make(map[string]*regionNetwork, 1)
	}
	c.networks[region] = network
}

// Network pins identify resources in RegionID, not in every candidate region.
func (c *Client) usesPrimaryNetwork(region string) bool {
	return region == strings.TrimSpace(c.cfg.RegionID)
}

// discoverSwitches finds one switch per zone: the pinned one when configured,
// else the region's default switches, else any switch that exists.
func (c *Client) discoverSwitches(ctx context.Context, region string) (map[string]string, string, error) {
	switches := make(map[string]string, 3)
	vpcID := ""
	if configured := strings.TrimSpace(c.cfg.VSwitchID); configured != "" && c.usesPrimaryNetwork(region) {
		found, err := c.describeVSwitches(ctx, region, map[string]string{"VSwitchId": configured})
		if err != nil {
			return nil, "", err
		}
		for _, item := range found {
			if item.VSwitchID != configured || item.ZoneID == "" {
				continue
			}
			switches[item.ZoneID] = item.VSwitchID
			vpcID = item.VpcID
		}
		if len(switches) == 0 {
			return nil, "", fmt.Errorf("aliyun vswitch %s is not in region %s", configured, region)
		}
		if c.cfg.AllowSameVPCFallback && vpcID != "" && strings.TrimSpace(c.cfg.ZoneID) == "" {
			// A failed listing must not prevent use of the validated pinned switch.
			if peers, err := c.describeVSwitches(ctx, region, map[string]string{"VpcId": vpcID}); err == nil {
				for _, item := range peers {
					if item.VpcID == vpcID && item.ZoneID != "" && item.VSwitchID != "" && switches[item.ZoneID] == "" {
						switches[item.ZoneID] = item.VSwitchID
					}
				}
			}
		}
		return switches, vpcID, nil
	}
	found, err := c.describeVSwitches(ctx, region, map[string]string{"IsDefault": "true"})
	if err != nil {
		return nil, "", err
	}
	for _, item := range found {
		if item.ZoneID == "" || item.VSwitchID == "" {
			continue
		}
		if _, ok := switches[item.ZoneID]; ok {
			continue
		}
		switches[item.ZoneID] = item.VSwitchID
		if vpcID == "" {
			vpcID = item.VpcID
		}
	}
	if len(switches) > 0 {
		return switches, vpcID, nil
	}
	// Older regions flag no switch as default: take one per zone from whatever
	// the region already has.
	all, err := c.describeVSwitches(ctx, region, nil)
	if err != nil {
		return nil, "", err
	}
	for _, item := range all {
		if item.ZoneID == "" || item.VSwitchID == "" {
			continue
		}
		if _, ok := switches[item.ZoneID]; ok {
			continue
		}
		switches[item.ZoneID] = item.VSwitchID
		if vpcID == "" {
			vpcID = item.VpcID
		}
	}
	return switches, vpcID, nil
}

// describeVSwitches pages through DescribeVSwitches so a region with many
// switches still yields one per zone.
func (c *Client) describeVSwitches(ctx context.Context, region string, params map[string]string) ([]vSwitch, error) {
	all := make([]vSwitch, 0, vswitchPageSize)
	for page := 1; page <= vswitchMaxPages; page++ {
		query := map[string]string{
			"RegionId": region, "PageNumber": strconv.Itoa(page), "PageSize": strconv.Itoa(vswitchPageSize),
		}
		for key, value := range params {
			query[key] = value
		}
		var body describeVSwitchesResponse
		if err := c.callIn(ctx, region, "DescribeVSwitches", query, &body); err != nil {
			return nil, fmt.Errorf("describe vswitches in %s: %w", region, err)
		}
		all = append(all, body.VSwitches.VSwitch...)
		if len(body.VSwitches.VSwitch) < vswitchPageSize {
			break
		}
		if body.TotalCount > 0 && len(all) >= body.TotalCount {
			break
		}
	}
	return all, nil
}

// discoverSecurityGroups returns the groups a rental instance joins: the
// configured ones, else the VPC default, else a group this client creates with
// SSH and all egress open.
func (c *Client) discoverSecurityGroups(ctx context.Context, region, vpcID string) ([]string, error) {
	if c.usesPrimaryNetwork(region) && len(c.cfg.SecurityGroupIDs) > 0 {
		ids := make([]string, 0, len(c.cfg.SecurityGroupIDs))
		for _, id := range c.cfg.SecurityGroupIDs {
			if id = strings.TrimSpace(id); id != "" {
				ids = append(ids, id)
			}
		}
		if len(ids) > 0 {
			return ids, nil
		}
	}
	params := map[string]string{"RegionId": region, "VpcId": vpcID, "PageSize": strconv.Itoa(securityGroupPage), "PageNumber": "1"}
	var body describeSecurityGroupsResponse
	if err := c.callIn(ctx, region, "DescribeSecurityGroups", params, &body); err != nil {
		return nil, fmt.Errorf("describe security groups in %s: %w", region, err)
	}
	// Reuse the VPC default first, then a group an earlier run created, so
	// restarts do not pile up groups.
	for _, name := range []string{defaultGroupName, rentalGroupName} {
		for _, group := range body.SecurityGroups.SecurityGroup {
			if group.SecurityGroupName == name && group.SecurityGroupID != "" {
				return []string{group.SecurityGroupID}, nil
			}
		}
	}
	var created createSecurityGroupResponse
	if err := c.callIn(ctx, region, "CreateSecurityGroup", map[string]string{
		"RegionId": region, "VpcId": vpcID,
		"SecurityGroupName": rentalGroupName,
		"Description":       "cats rental ssh access",
	}, &created); err != nil {
		return nil, fmt.Errorf("create security group in %s: %w", region, err)
	}
	if created.SecurityGroupID == "" {
		return nil, fmt.Errorf("aliyun region %s returned no security group id", region)
	}
	if err := c.authorize(ctx, region, created.SecurityGroupID, "AuthorizeSecurityGroup", map[string]string{
		"IpProtocol": "tcp", "PortRange": "22/22", "SourceCidrIp": "0.0.0.0/0",
	}); err != nil {
		return nil, err
	}
	if err := c.authorize(ctx, region, created.SecurityGroupID, "AuthorizeSecurityGroupEgress", map[string]string{
		"IpProtocol": "all", "PortRange": "-1/-1", "DestCidrIp": "0.0.0.0/0",
	}); err != nil {
		return nil, err
	}
	return []string{created.SecurityGroupID}, nil
}

// authorize opens one rule. Alibaba Cloud answers a repeat of an existing rule
// with a Duplicate code, which for an idempotent setup is success.
func (c *Client) authorize(ctx context.Context, region, securityGroupID, action string, rule map[string]string) error {
	params := map[string]string{"RegionId": region, "SecurityGroupId": securityGroupID}
	for key, value := range rule {
		params[key] = value
	}
	err := c.callIn(ctx, region, action, params, nil)
	var failure *apiError
	if errors.As(err, &failure) && strings.Contains(failure.Code, "Duplicate") {
		return nil
	}
	if err != nil {
		return fmt.Errorf("%s on %s: %w", action, securityGroupID, err)
	}
	return nil
}

// zoneOrder ranks stock for the exact SKU, not the zone-wide status. Stock is
// only a hint: missing or sold-out entries still get a definitive RunInstances
// attempt after the better candidates, since stock can change between calls.
func (c *Client) zoneOrder(ctx context.Context, region, instanceType, diskType, strategy string, switches map[string]string) []string {
	if configured := strings.TrimSpace(c.cfg.ZoneID); configured != "" && c.usesPrimaryNetwork(region) {
		if _, ok := switches[configured]; ok {
			return []string{configured}
		}
		return nil
	}
	ranks := c.skuRanks(ctx, region, instanceType, diskType, strategy, switches)
	zones := make([]string, 0, len(switches))
	for zone := range switches {
		zones = append(zones, zone)
	}
	pinned := strings.TrimSpace(c.cfg.VSwitchID)
	sort.Slice(zones, func(i, j int) bool {
		a, b := zones[i], zones[j]
		if ranks[a] != ranks[b] {
			return ranks[a] < ranks[b]
		}
		if pinned != "" && c.usesPrimaryNetwork(region) && (switches[a] == pinned) != (switches[b] == pinned) {
			return switches[a] == pinned
		}
		return a < b
	})
	return zones
}

func (c *Client) skuRanks(ctx context.Context, region, instanceType, diskType, strategy string, switches map[string]string) map[string]int {
	ranks := make(map[string]int, len(switches))
	for zone := range switches {
		ranks[zone] = skuUnknown
	}
	var body availableResourceResponse
	params := map[string]string{
		"RegionId": region, "DestinationResource": "InstanceType",
		"InstanceChargeType": "PostPaid", "InstanceType": instanceType,
		"NetworkCategory": "vpc", "SystemDiskCategory": diskType,
	}
	if strategy != "" {
		params["SpotStrategy"] = strategy
	}
	if err := c.callIn(ctx, region, "DescribeAvailableResource", params, &body); err == nil {
		for _, zone := range body.AvailableZones.AvailableZone {
			if _, ok := switches[zone.ZoneID]; ok {
				ranks[zone.ZoneID] = zone.stockRank(instanceType)
			}
		}
	}
	return ranks
}

// stockLive reads SKU availability for the switches that creation may consider.
// It must never call network(), which can create security groups.
func (c *Client) stockLive(ctx context.Context, spec rental.Spec) (rental.Stock, error) {
	out := rental.Stock{Status: "unknown"}
	if err := c.validateRentalSpec(spec); err != nil {
		return out, err
	}
	_, disk := c.systemDisk(spec)
	strategy, err := purchaseStrategy(spec.PurchaseMode)
	if err != nil {
		return out, err
	}
	networkUncertain := false
	for _, region := range c.regions() {
		switches, _, err := c.discoverSwitches(ctx, region)
		if err != nil {
			networkUncertain = true
			continue
		}
		if zone := strings.TrimSpace(c.cfg.ZoneID); zone != "" && c.usesPrimaryNetwork(region) {
			if id := switches[zone]; id != "" {
				switches = map[string]string{zone: id}
			} else {
				continue
			}
		}
		if len(switches) == 0 {
			continue
		}
		for _, rank := range c.skuRanks(ctx, region, spec.FlavorName, disk, strategy, switches) {
			out.Candidates++
			switch rank {
			case skuInStock:
				out.InStock++
			case skuSoldOut:
				out.SoldOut++
			default:
				out.Unknown++
			}
		}
	}
	out.CheckedAt = c.now().UTC()
	switch {
	case out.InStock > 0:
		out.Status = "in_stock"
	case networkUncertain || out.Unknown > 0:
	case out.Candidates == 0:
		out.Status = "no_candidate_network"
	default:
		out.Status = "sold_out"
	}
	return out, nil
}
