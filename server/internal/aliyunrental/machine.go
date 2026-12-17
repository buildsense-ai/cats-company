package aliyunrental

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/internal/rental"
)

type runInstancesResponse struct {
	InstanceIDSets struct {
		InstanceIDSet []string `json:"InstanceIdSet"`
	} `json:"InstanceIdSets"`
}

type instance struct {
	InstanceID   string `json:"InstanceId"`
	InstanceName string `json:"InstanceName"`
	Status       string `json:"Status"`
	InstanceType string `json:"InstanceType"`
	RegionID     string `json:"RegionId"`
	ZoneID       string `json:"ZoneId"`
	CreationTime string `json:"CreationTime"`
	PublicIPs    struct {
		IPAddress []string `json:"IpAddress"`
	} `json:"PublicIpAddress"`
	VpcAttributes struct {
		PrivateIPs struct {
			IPAddress []string `json:"IpAddress"`
		} `json:"PrivateIpAddress"`
		VSwitchID string `json:"VSwitchId"`
	} `json:"VpcAttributes"`
}

type describeInstancesResponse struct {
	Instances struct {
		Instance []instance `json:"Instance"`
	} `json:"Instances"`
	TotalCount int `json:"TotalCount"`
}

type disk struct {
	DiskID     string `json:"DiskId"`
	Type       string `json:"Type"`
	Category   string `json:"Category"`
	Size       int    `json:"Size"`
	InstanceID string `json:"InstanceId"`
}

type describeDisksResponse struct {
	Disks struct {
		Disk []disk `json:"Disk"`
	} `json:"Disks"`
}

func (c *Client) systemDisk(spec rental.Spec) (int, string) {
	size, category := spec.SystemDiskGB, spec.SystemDiskType
	if size == 0 {
		size = c.defaultDiskGB()
	}
	if category == "" {
		category = c.cfg.SystemDiskByInstanceType[spec.FlavorName]
	}
	if category == "" {
		category = c.cfg.SystemDiskCategory
	}
	if category == "" {
		category = "cloud_essd"
	}
	return size, category
}

func (c *Client) MatchesDisks(m rental.Machine, spec rental.Spec) bool {
	size, category := c.systemDisk(spec)
	return len(spec.DataDisks) == 0 && m.HasAttachmentInventory(1) &&
		m.Disks[0].System && m.Disks[0].SizeGB == size && m.Disks[0].Type == category
}

// zoneUnavailableCodes are the answers that mean "this zone cannot sell the
// instance right now", so Create moves on to the next zone.
var zoneUnavailableCodes = map[string]bool{
	"OperationDenied.NoStock":               true,
	"InvalidResourceType.NotSupported":      true,
	"InvalidInstanceType.ValueNotSupported": true,
}

// regionError marks a failure that only affects one region: Create keeps trying
// the remaining candidates instead of giving up.
type regionError struct {
	region string
	err    error
}

func (e *regionError) Error() string { return fmt.Sprintf("region %s: %v", e.region, e.err) }

func (e *regionError) Unwrap() error { return e.err }

// createPlan holds what Create settled on before it starts searching regions.
type createPlan struct {
	spec      rental.Spec
	name      string
	token     string
	password  string
	userData  string
	diskSize  int
	diskType  string
	bandwidth int
}

// Create boots one instance. The provider allocates a public IPv4 by default,
// which is what makes the plain SSH path work without a bastion.
//
// Nothing pins the rental to one region: the candidates are tried in order, and
// inside a region the zones that report stock come first. A sold-out zone only
// costs that zone.
func (c *Client) Create(ctx context.Context, spec rental.Spec, name, token, password, hostPrivateKey string) (rental.Order, error) {
	if strings.TrimSpace(name) == "" || strings.TrimSpace(token) == "" || strings.TrimSpace(spec.FlavorName) == "" {
		return rental.Order{}, fmt.Errorf("%w: missing name, token or flavor", ErrRejected)
	}
	if err := c.validateRentalSpec(spec); err != nil {
		return rental.Order{}, err
	}
	userData := ""
	if hostPrivateKey != "" {
		var err error
		userData, err = rental.PublicSSHUserData(password, hostPrivateKey)
		if err != nil {
			return rental.Order{}, fmt.Errorf("%w: %w", ErrRejected, err)
		}
	}
	diskSize, diskType := c.systemDisk(spec)
	if diskSize < c.defaultDiskGB() {
		return rental.Order{}, fmt.Errorf("%w: system disk smaller than image minimum", ErrRejected)
	}
	plan := createPlan{
		spec: spec, name: name, token: token, password: password, userData: userData,
		diskSize: diskSize, diskType: diskType, bandwidth: spec.BandwidthMbps,
	}
	if plan.bandwidth <= 0 {
		plan.bandwidth = c.cfg.InternetMaxBandwidthOut
	}
	if plan.bandwidth <= 0 {
		plan.bandwidth = 100
	}
	regions := c.regions()
	if len(regions) == 0 {
		return rental.Order{}, fmt.Errorf("%w: no region is configured", ErrRejected)
	}
	var createFailures, networkFailures []error
	for _, region := range regions {
		order, err := c.createIn(ctx, region, plan)
		if err == nil {
			return order, nil
		}
		var regional *regionError
		if !errors.As(err, &regional) {
			return rental.Order{}, err
		}
		if errors.Is(err, errZoneUnavailable) {
			createFailures = append(createFailures, err)
		} else {
			networkFailures = append(networkFailures, err)
		}
	}
	// ErrorCode finds a vendor error in tree order. A RunInstances rejection
	// explains the failure better than discovery in a region we never tried.
	return rental.Order{}, fmt.Errorf("%w: %w", ErrRejected, errors.Join(append(createFailures, networkFailures...)...))
}

// createIn tries every usable zone of one region and reports a regionError when
// the region cannot serve the request, so Create can pick up the next region.
func (c *Client) createIn(ctx context.Context, region string, plan createPlan) (rental.Order, error) {
	strategy, err := purchaseStrategy(plan.spec.PurchaseMode)
	if err != nil {
		return rental.Order{}, err
	}
	network, err := c.network(ctx, region)
	if err != nil {
		return rental.Order{}, &regionError{region: region, err: err}
	}
	zones := c.zoneOrder(ctx, region, plan.spec.FlavorName, plan.diskType, strategy, network.switches)
	if len(zones) == 0 {
		return rental.Order{}, &regionError{region: region,
			err: fmt.Errorf("%w: aliyun region %s has no switch", errNoSwitch, region)}
	}
	var lastErr error
	for _, zone := range zones {
		params := map[string]string{
			"RegionId":                region,
			"ZoneId":                  zone,
			"ImageId":                 c.cfg.ImageID,
			"InstanceType":            plan.spec.FlavorName,
			"SecurityGroupId":         network.sgIDs[0],
			"VSwitchId":               network.switches[zone],
			"InstanceName":            plan.name,
			"Amount":                  "1",
			"ClientToken":             plan.token,
			"InstanceChargeType":      "PostPaid",
			"InternetChargeType":      "PayByTraffic",
			"InternetMaxBandwidthOut": strconv.Itoa(plan.bandwidth),
			"SystemDisk.Category":     plan.diskType,
			"SystemDisk.Size":         strconv.Itoa(plan.diskSize),
		}
		if strategy != "" {
			params["SpotStrategy"] = strategy
		}
		if plan.userData != "" {
			params["UserData"] = plan.userData
		}
		if c.cfg.KeyPairName != "" {
			params["KeyPairName"] = c.cfg.KeyPairName
		} else if plan.password != "" {
			params["Password"] = plan.password
		}
		var body runInstancesResponse
		if err := c.callIn(ctx, region, "RunInstances", params, &body); err != nil {
			var failure *apiError
			if errors.As(err, &failure) && failure.Status >= 400 && failure.Status < 500 && failure.Status != 408 && failure.Status != 429 {
				if zoneUnavailableCodes[failure.Code] {
					lastErr = fmt.Errorf("%w: region %s zone %s: %w", errZoneUnavailable, region, zone, err)
					continue
				}
				return rental.Order{}, fmt.Errorf("%w: %w", ErrRejected, err)
			}
			return rental.Order{}, err
		}
		if len(body.InstanceIDSets.InstanceIDSet) != 1 || body.InstanceIDSets.InstanceIDSet[0] == "" {
			return rental.Order{}, errors.New("aliyun create response has no unique instance identity")
		}
		first := body.InstanceIDSets.InstanceIDSet[0]
		// An order carries no machine record: Find searches the candidate
		// regions and records the one the instance actually appeared in.
		return rental.Order{
			ID: first, Number: first, ResourceID: first, Status: "creating",
			InstanceIDs: body.InstanceIDSets.InstanceIDSet,
		}, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("%w: aliyun region %s has no usable zone", errZoneUnavailable, region)
	}
	return rental.Order{}, &regionError{region: region, err: lastErr}
}

// Find looks a rental up by instance name. The name is unique per account, not
// per region, and the region that accepted Create is not known here, so every
// candidate region is searched and the machine records where it was found.
func (c *Client) Find(ctx context.Context, name string) (rental.Machine, error) {
	var lastErr error
	for _, region := range c.regions() {
		machine, err := c.findIn(ctx, region, name)
		if err == nil {
			return machine, nil
		}
		if errors.Is(err, ErrNotFound) {
			continue
		}
		lastErr = err
	}
	if lastErr != nil {
		return rental.Machine{}, lastErr
	}
	return rental.Machine{}, ErrNotFound
}

func (c *Client) findIn(ctx context.Context, region, name string) (rental.Machine, error) {
	var body describeInstancesResponse
	params := map[string]string{
		"RegionId": region, "InstanceName": name, "PageSize": "10", "PageNumber": "1",
	}
	if err := c.callIn(ctx, region, "DescribeInstances", params, &body); err != nil {
		return rental.Machine{}, err
	}
	if len(body.Instances.Instance) == 0 {
		return rental.Machine{}, ErrNotFound
	}
	found := body.Instances.Instance[0]
	machine := rental.Machine{
		ID:               found.InstanceID,
		Name:             found.InstanceName,
		Status:           strings.ToLower(found.Status),
		ResourceID:       found.InstanceID,
		PublicIPAttached: true,
		ProjectID:        found.ZoneID,
		Region:           region,
	}
	if len(found.PublicIPs.IPAddress) > 0 {
		machine.IP = found.PublicIPs.IPAddress[0]
	}
	if len(found.VpcAttributes.PrivateIPs.IPAddress) > 0 {
		machine.PrivateIP = found.VpcAttributes.PrivateIPs.IPAddress[0]
	}
	if found.CreationTime != "" {
		if stamp, err := time.Parse(time.RFC3339, found.CreationTime); err == nil {
			machine.CreatedAt = stamp
		}
	}
	if disks, err := c.systemDisks(ctx, region, found.InstanceID); err == nil {
		machine.Disks = disks
	}
	return machine, nil
}

// systemDisks reads the attached volumes so delivery can verify inventory.
func (c *Client) systemDisks(ctx context.Context, region, instanceID string) ([]rental.Disk, error) {
	var body describeDisksResponse
	params := map[string]string{"RegionId": region, "InstanceId": instanceID, "PageSize": "20"}
	if err := c.callIn(ctx, region, "DescribeDisks", params, &body); err != nil {
		return nil, err
	}
	disks := make([]rental.Disk, 0, len(body.Disks.Disk))
	for _, item := range body.Disks.Disk {
		disks = append(disks, rental.Disk{
			ID: item.DiskID, ResourceID: item.DiskID, Type: item.Category,
			SizeGB: item.Size, System: strings.EqualFold(item.Type, "system"),
		})
	}
	return disks, nil
}

// Release deletes the instance and its attached disks.
func (c *Client) Release(ctx context.Context, m rental.Machine, _ string) error {
	if m.ID == "" {
		return fmt.Errorf("%w: missing instance id", ErrRejected)
	}
	region := c.machineRegion(m.Region)
	params := map[string]string{
		"RegionId": region, "InstanceId": m.ID, "Force": "true",
	}
	if err := c.callIn(ctx, region, "DeleteInstance", params, nil); err != nil {
		var failure *apiError
		if errors.As(err, &failure) {
			return fmt.Errorf("%w: %s", ErrRejected, failure.Error())
		}
		return err
	}
	return nil
}

// Gone reports whether the provider no longer has the instance.
func (c *Client) Gone(ctx context.Context, m *rental.Machine) (bool, error) {
	if m == nil || m.ID == "" {
		return true, nil
	}
	region := c.machineRegion(m.Region)
	var body describeInstancesResponse
	params := map[string]string{"RegionId": region, "InstanceIds": fmt.Sprintf(`["%s"]`, m.ID)}
	err := c.callIn(ctx, region, "DescribeInstances", params, &body)
	var failure *apiError
	if errors.As(err, &failure) && (failure.Code == "InvalidInstanceId.NotFound" || failure.Code == "InvalidInstanceIds.NotFound") {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	if len(body.Instances.Instance) == 0 {
		return true, nil
	}
	status := strings.ToLower(body.Instances.Instance[0].Status)
	gone := status == "deleted" || status == "released"
	if gone {
		m.GoneAt = time.Now().UTC()
	}
	return gone, nil
}
