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

// Create boots one instance. The provider allocates a public IPv4 by default,
// which is what makes the plain SSH path work without a bastion.
func (c *Client) Create(ctx context.Context, spec rental.Spec, name, token, password, _ string) (rental.Order, error) {
	if strings.TrimSpace(name) == "" || strings.TrimSpace(token) == "" || strings.TrimSpace(spec.FlavorName) == "" {
		return rental.Order{}, fmt.Errorf("%w: missing name, token or flavor", ErrRejected)
	}
	diskSize := spec.SystemDiskGB
	if diskSize <= 0 {
		diskSize = c.defaultDiskGB()
	}
	diskType := spec.SystemDiskType
	if diskType == "" {
		diskType = c.cfg.SystemDiskCategory
	}
	if diskType == "" {
		diskType = "cloud_essd"
	}
	bandwidth := spec.BandwidthMbps
	if bandwidth <= 0 {
		bandwidth = c.cfg.InternetMaxBandwidthOut
	}
	if bandwidth <= 0 {
		bandwidth = 100
	}
	params := map[string]string{
		"RegionId":                c.cfg.RegionID,
		"ZoneId":                  c.cfg.ZoneID,
		"ImageId":                 c.cfg.ImageID,
		"InstanceType":            spec.FlavorName,
		"SecurityGroupId":         c.cfg.SecurityGroupIDs[0],
		"VSwitchId":               c.cfg.VSwitchID,
		"InstanceName":            name,
		"Amount":                  "1",
		"ClientToken":             token,
		"InternetChargeType":      "PayByTraffic",
		"InternetMaxBandwidthOut": strconv.Itoa(bandwidth),
		"SystemDisk.Category":     diskType,
		"SystemDisk.Size":         strconv.Itoa(diskSize),
	}
	if c.cfg.KeyPairName != "" {
		params["KeyPairName"] = c.cfg.KeyPairName
	} else if password != "" {
		params["Password"] = password
	}
	var body runInstancesResponse
	if err := c.call(ctx, "RunInstances", params, &body); err != nil {
		var failure *apiError
		if errors.As(err, &failure) {
			return rental.Order{}, fmt.Errorf("%w: %s", ErrRejected, failure.Error())
		}
		return rental.Order{}, err
	}
	if len(body.InstanceIDSets.InstanceIDSet) == 0 {
		return rental.Order{}, fmt.Errorf("%w: no instance was created", ErrRejected)
	}
	first := body.InstanceIDSets.InstanceIDSet[0]
	return rental.Order{
		ID: first, Number: first, ResourceID: first, Status: "creating",
		InstanceIDs: body.InstanceIDSets.InstanceIDSet,
	}, nil
}

// Find looks a rental up by instance name.
func (c *Client) Find(ctx context.Context, name string) (rental.Machine, error) {
	var body describeInstancesResponse
	params := map[string]string{
		"RegionId": c.cfg.RegionID, "InstanceName": name, "PageSize": "10", "PageNumber": "1",
	}
	if err := c.call(ctx, "DescribeInstances", params, &body); err != nil {
		return rental.Machine{}, err
	}
	if len(body.Instances.Instance) == 0 {
		return rental.Machine{}, ErrNotFound
	}
	found := body.Instances.Instance[0]
	machine := rental.Machine{
		ID:         found.InstanceID,
		Name:       found.InstanceName,
		Status:     strings.ToLower(found.Status),
		ResourceID: found.InstanceID,
		// A public address is attached to the instance itself, not a separate EIP
		// resource, so the machine is marked internal for attachment accounting
		// while IP still carries the address the SSH runner dials.
		Internal:  true,
		ProjectID: found.ZoneID,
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
	if disks, err := c.systemDisks(ctx, found.InstanceID); err == nil {
		machine.Disks = disks
	}
	return machine, nil
}

// systemDisks reads the attached volumes so delivery can verify inventory.
func (c *Client) systemDisks(ctx context.Context, instanceID string) ([]rental.Disk, error) {
	var body describeDisksResponse
	params := map[string]string{"RegionId": c.cfg.RegionID, "InstanceId": instanceID, "PageSize": "20"}
	if err := c.call(ctx, "DescribeDisks", params, &body); err != nil {
		return nil, err
	}
	disks := make([]rental.Disk, 0, len(body.Disks.Disk))
	for index, item := range body.Disks.Disk {
		disks = append(disks, rental.Disk{
			ID: item.DiskID, ResourceID: item.DiskID, Type: item.Category,
			SizeGB: item.Size, System: index == 0,
		})
	}
	return disks, nil
}

// Release deletes the instance and its attached disks.
func (c *Client) Release(ctx context.Context, m rental.Machine, _ string) error {
	if m.ID == "" {
		return fmt.Errorf("%w: missing instance id", ErrRejected)
	}
	params := map[string]string{
		"RegionId": c.cfg.RegionID, "InstanceId": m.ID, "Force": "true",
	}
	if err := c.call(ctx, "DeleteInstance", params, nil); err != nil {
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
	var body describeInstancesResponse
	params := map[string]string{"RegionId": c.cfg.RegionID, "InstanceIds": fmt.Sprintf(`["%s"]`, m.ID)}
	err := c.call(ctx, "DescribeInstances", params, &body)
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
