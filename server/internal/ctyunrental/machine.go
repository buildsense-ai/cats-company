package ctyunrental

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

type Order struct {
	ID          string   `json:"id,omitempty"`
	Number      string   `json:"number,omitempty"`
	ResourceID  string   `json:"resource_id,omitempty"`
	Status      string   `json:"status,omitempty"`
	InstanceIDs []string `json:"instance_ids,omitempty"`
}

type Machine struct {
	ID            string    `json:"id,omitempty"`
	Name          string    `json:"name,omitempty"`
	Status        string    `json:"status,omitempty"`
	IP            string    `json:"ip,omitempty"`
	ProjectID     string    `json:"project_id,omitempty"`
	ResourceID    string    `json:"resource_id,omitempty"`
	CreatedAt     time.Time `json:"created_at,omitzero"`
	EIPID         string    `json:"eip_id,omitempty"`
	EIPResourceID string    `json:"eip_resource_id,omitempty"`
	Disks         []Disk    `json:"disks,omitempty"`
}

type Disk struct {
	ID         string `json:"id"`
	ResourceID string `json:"resource_id,omitempty"`
	Packaged   bool   `json:"packaged,omitempty"`
}

var rentalName = regexp.MustCompile(`^cats-rent-[a-f0-9]{32}-[0-9]{2}$`)
var stableToken = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

func (c *Client) Create(ctx context.Context, spec Spec, name, token, password, hostPrivateKey string) (Order, error) {
	if !rentalName.MatchString(name) || !stableToken.MatchString(token) || len(password) < 8 || len(password) > 30 || strings.ContainsAny(password, "\r\n\x00") {
		return Order{}, fmt.Errorf("%w: invalid rental create parameters", ErrRejected)
	}
	if c.cfg.VPCID == "" || c.cfg.SubnetID == "" || len(c.cfg.SecurityGroupIDs) == 0 {
		return Order{}, fmt.Errorf("%w: rental network configuration is incomplete", ErrRejected)
	}
	userData, err := cloudInit(password, hostPrivateKey)
	if err != nil {
		return Order{}, err
	}
	_, image, err := c.validateSpec(ctx, spec)
	if err != nil {
		return Order{}, err
	}
	nic := []map[string]any{{"subnetID": c.cfg.SubnetID, "isMaster": true}}
	args := []string{"--regionID", c.cfg.RegionID, "--azName", c.cfg.AZName, "--projectID", c.cfg.ProjectID,
		"--clientToken", token, "--instanceName", name, "--displayName", name, "--onDemand", "true",
		"--flavorName", spec.FlavorName, "--imageID", image.ID, "--imageType", strconv.Itoa(image.Type),
		"--bootDiskSize", strconv.Itoa(spec.SystemDiskGB), "--bootDiskType", spec.SystemDiskType,
		"--extIP", "1", "--demandBillingType", "upflowc", "--bandwidth", strconv.Itoa(spec.BandwidthMbps),
		"--vpcID", c.cfg.VPCID, "--networkCardList", jsonArg(nic), "--secGroupList", jsonArg(c.cfg.SecurityGroupIDs),
		"--userName", "root", "--userPassword=" + password, "--userData", userData}
	if len(spec.DataDisks) != 0 {
		args = append(args, "--dataDiskList", jsonArg(diskArgs(spec.DataDisks)))
	}
	var result struct {
		ID         string `json:"masterOrderID"`
		Number     string `json:"masterOrderNO"`
		ResourceID string `json:"masterResourceID"`
	}
	if err := c.call(ctx, "ecs", "CreateEcsInstance", &result, args...); err != nil {
		return Order{}, err
	}
	if result.ID == "" && result.ResourceID == "" {
		return Order{}, errors.New("ctyun CreateEcsInstance: provider omitted order identity")
	}
	return Order{ID: result.ID, Number: result.Number, ResourceID: result.ResourceID}, nil
}

func cloudInit(password, hostPrivateKey string) (string, error) {
	key, err := ssh.ParsePrivateKey([]byte(hostPrivateKey))
	if err != nil || key.PublicKey().Type() != ssh.KeyAlgoED25519 {
		return "", fmt.Errorf("%w: invalid Ed25519 SSH host private key", ErrRejected)
	}
	publicKey := string(ssh.MarshalAuthorizedKey(key.PublicKey()))
	config := map[string]any{
		"disable_root":    false,
		"ssh_pwauth":      true,
		"ssh_deletekeys":  true,
		"ssh_genkeytypes": []string{},
		"ssh_keys":        map[string]string{"ed25519_private": hostPrivateKey, "ed25519_public": publicKey},
		"chpasswd":        map[string]any{"list": "root:" + password, "expire": false},
		"runcmd":          [][]string{{"sh", "-ec", "sed -i '1i PermitRootLogin yes' /etc/ssh/sshd_config; sshd -t; systemctl reload ssh || systemctl reload sshd"}},
	}
	encoded := base64.StdEncoding.EncodeToString([]byte("#cloud-config\n" + jsonArg(config) + "\n"))
	if len(encoded) > 16384 {
		return "", fmt.Errorf("%w: rental cloud-init configuration is too large", ErrRejected)
	}
	return encoded, nil
}

func (c *Client) OrderStatus(ctx context.Context, order Order) (Order, error) {
	if order.ID == "" {
		return Order{}, errors.New("ctyun rental order ID is required")
	}
	var result struct {
		Status      string   `json:"orderStatus"`
		InstanceIDs []string `json:"instanceIDList"`
	}
	if err := c.call(ctx, "ecs", "QueryEcsOrderUuid", &result, "--masterOrderID", order.ID); err != nil {
		return Order{}, err
	}
	order.Status, order.InstanceIDs = result.Status, result.InstanceIDs
	return order, nil
}

type instance struct {
	ID           string    `json:"instanceID"`
	Name         string    `json:"instanceName"`
	State        string    `json:"instanceStatus"`
	IP           string    `json:"floatingIP"`
	AZName       string    `json:"azName"`
	VPCID        string    `json:"vpcID"`
	ProjectID    string    `json:"projectID"`
	ResourceID   string    `json:"resourceID"`
	CreatedAt    time.Time `json:"createdTime"`
	EIPID        string    `json:"eipID"`
	VolumeIDs    []string  `json:"attachedVolume"`
	NetworkCards []struct {
		ID string `json:"networkCardID"`
	} `json:"networkCardList"`
}

const listPageSize = 50
const maxListPages = 200

func (c *Client) listInstance(ctx context.Context, filter, value string) (instance, error) {
	base := []string{"--regionID", c.cfg.RegionID, "--projectID", c.cfg.ProjectID, filter, value, "--pageSize", strconv.Itoa(listPageSize)}
	var found instance
	seenRows := 0
	for page := 1; page <= maxListPages; page++ {
		var result struct {
			Results    []instance `json:"results"`
			TotalPages *int       `json:"totalPage"`
			TotalCount *int       `json:"totalCount"`
		}
		if err := c.call(ctx, "ecs", "ListEcsInstances", &result, append(base, "--pageNo", strconv.Itoa(page))...); err != nil {
			return instance{}, err
		}
		if result.TotalPages == nil && result.TotalCount == nil && result.Results == nil {
			return instance{}, errors.New("ctyun ListEcsInstances: missing pagination and result evidence")
		}
		seenRows += len(result.Results)
		for _, item := range result.Results {
			matches := (filter == "--instanceName" && item.Name == value) || (filter == "--instanceIDList" && item.ID == value)
			if !matches {
				continue
			}
			if item.ID == "" || (item.AZName != "" && item.AZName != c.cfg.AZName) || (item.ProjectID != "" && item.ProjectID != c.cfg.ProjectID) || (item.VPCID != "" && c.cfg.VPCID != "" && item.VPCID != c.cfg.VPCID) {
				return instance{}, errors.New("ctyun ListEcsInstances: exact match has unexpected identity or scope")
			}
			if found.ID != "" && found.ID != item.ID {
				return instance{}, errors.New("ctyun ListEcsInstances: multiple instances match the rental name")
			}
			found = item
		}
		if pageComplete(page, len(result.Results), result.TotalPages, result.TotalCount) {
			if result.TotalCount != nil && seenRows != *result.TotalCount {
				return instance{}, errors.New("ctyun ListEcsInstances: incomplete pagination")
			}
			if found.ID == "" {
				return instance{}, ErrNotFound
			}
			return found, nil
		}
	}
	return instance{}, errors.New("ctyun ListEcsInstances: pagination exceeded limit")
}

func pageComplete(page, returned int, totalPages, totalCount *int) bool {
	if totalPages != nil {
		return page >= *totalPages
	}
	if totalCount != nil {
		return page*listPageSize >= *totalCount
	}
	return returned < listPageSize
}

type eipDetail struct {
	ID            string `json:"ID"`
	Address       string `json:"eipAddress"`
	AssociationID string `json:"associationID"`
	PortID        string `json:"portID"`
	ResourceID    string `json:"resourceID"`
}

type diskDetail struct {
	ID         string `json:"diskID"`
	ResourceID string `json:"resourceID"`
	Packaged   bool   `json:"isPackaged"`
	InstanceID string `json:"instanceID"`
}

func (c *Client) Find(ctx context.Context, name string) (Machine, error) {
	if !rentalName.MatchString(name) {
		return Machine{}, errors.New("ctyun rental invalid stable instance name")
	}
	item, err := c.listInstance(ctx, "--instanceName", name)
	if err != nil {
		return Machine{}, err
	}
	m := Machine{ID: item.ID, Name: item.Name, Status: item.State, IP: item.IP, ProjectID: c.cfg.ProjectID, ResourceID: item.ResourceID, EIPID: item.EIPID, CreatedAt: item.CreatedAt}
	seen := make(map[string]bool)
	for _, id := range item.VolumeIDs {
		if id != "" && !seen[id] {
			m.Disks = append(m.Disks, Disk{ID: id})
			seen[id] = true
		}
	}
	if item.IP != "" {
		address, err := netip.ParseAddr(item.IP)
		if err != nil || !address.Is4() {
			return m, errors.New("ctyun rental provider returned an invalid public IPv4 address")
		}
		eip, err := c.findEIP(ctx, item)
		if err != nil {
			return m, err
		}
		if eip.ID == "" {
			return m, errors.New("ctyun rental EIP attachment is not visible yet")
		}
		m.EIPID, m.EIPResourceID = eip.ID, eip.ResourceID
	}
	for i := range m.Disks {
		id := m.Disks[i].ID
		var disk diskDetail
		if err := c.call(ctx, "evs", "GetEbsInfo", &disk, "--regionID", c.cfg.RegionID, "--diskID", id); err != nil {
			return m, fmt.Errorf("ctyun rental could not confirm volume attachment details: %w", err)
		}
		if disk.ID != id || (disk.InstanceID != "" && disk.InstanceID != m.ID) {
			return m, errors.New("ctyun GetEbsInfo: unexpected disk identity or attachment")
		}
		m.Disks[i] = Disk{ID: id, ResourceID: disk.ResourceID, Packaged: disk.Packaged}
	}
	if m.IP != "" && (len(m.Disks) == 0 || m.ResourceID == "") {
		return m, errors.New("ctyun rental volume or billing identity is not visible yet")
	}
	return m, nil
}

func (c *Client) findEIP(ctx context.Context, item instance) (eipDetail, error) {
	for page := 1; page <= maxListPages; page++ {
		token, err := randomToken()
		if err != nil {
			return eipDetail{}, err
		}
		var result struct {
			EIPs       []eipDetail `json:"eips"`
			TotalPages *int        `json:"totalPage"`
			TotalCount *int        `json:"totalCount"`
		}
		if err := c.call(ctx, "eip", "ListEipNew", &result, "--regionID", c.cfg.RegionID, "--projectID", c.cfg.ProjectID,
			"--clientToken", token, "--ip", item.IP, "--pageNo", strconv.Itoa(page), "--pageSize", strconv.Itoa(listPageSize)); err != nil {
			return eipDetail{}, err
		}
		for _, eip := range result.EIPs {
			if eip.Address != item.IP || eip.ID == "" || (item.EIPID != "" && eip.ID != item.EIPID) {
				continue
			}
			boundToInstance := eip.AssociationID == item.ID
			for _, card := range item.NetworkCards {
				boundToInstance = boundToInstance || (card.ID != "" && (card.ID == eip.AssociationID || card.ID == eip.PortID))
			}
			if boundToInstance || item.EIPID == eip.ID {
				return eip, nil
			}
		}
		if pageComplete(page, len(result.EIPs), result.TotalPages, result.TotalCount) {
			return eipDetail{}, nil
		}
	}
	return eipDetail{}, errors.New("ctyun ListEipNew: pagination exceeded limit")
}

func (c *Client) Release(ctx context.Context, m Machine, token string) error {
	if m.ID == "" || !rentalName.MatchString(m.Name) || !stableToken.MatchString(token) {
		return errors.New("ctyun rental invalid release identity")
	}
	item, err := c.listInstance(ctx, "--instanceIDList", m.ID)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if item.Name != m.Name || (m.ResourceID != "" && item.ResourceID != m.ResourceID) {
		return errors.New("ctyun rental exact release identity mismatch")
	}
	args := []string{"--regionID", c.cfg.RegionID, "--instanceID", m.ID}
	err = c.call(ctx, "ecs", "UnsubscribeEcsInstance", nil, append(args, "--clientToken", token)...)
	if !errors.Is(err, errNeedsStop) {
		return err
	}
	if strings.EqualFold(item.State, "stopping") {
		return errNeedsStop
	}
	if err := c.call(ctx, "ecs", "StopEcsInstance", nil, args...); err != nil {
		return err
	}
	// Stopping is asynchronous. The lifecycle retries unsubscribe with the same token.
	return errNeedsStop
}

func needsStop(details ...string) bool {
	for _, detail := range details {
		lower := strings.ToLower(detail)
		for _, phrase := range []string{"please stop the instance first", "please stop the ecs first", "must be stopped", "only stopped instances", "请先关机", "请先停止云主机", "请先将云主机关机", "只允许关机状态", "关机后再"} {
			if strings.Contains(lower, phrase) {
				return true
			}
		}
	}
	return false
}

func (c *Client) Gone(ctx context.Context, m Machine) (bool, error) {
	if m.ID == "" || !rentalName.MatchString(m.Name) {
		return false, errors.New("ctyun rental invalid gone-check identity")
	}
	item, err := c.listInstance(ctx, "--instanceIDList", m.ID)
	if err == nil {
		if item.Name != m.Name || (m.ResourceID != "" && item.ResourceID != m.ResourceID) {
			return false, errors.New("ctyun rental exact gone-check identity mismatch")
		}
		return false, nil
	}
	if !errors.Is(err, ErrNotFound) {
		return false, err
	}
	if m.EIPID == "" || len(m.Disks) == 0 {
		return false, errors.New("ctyun rental attachment inventory is incomplete")
	}
	var eip eipDetail
	err = c.call(ctx, "eip", "ShowEip", &eip, "--regionID", c.cfg.RegionID, "--eipID", m.EIPID)
	if err == nil && eip.ID != m.EIPID {
		return false, errors.New("ctyun ShowEip: unexpected EIP identity")
	}
	if !errors.Is(err, errAttachmentNotFound) {
		return false, err
	}
	for _, disk := range m.Disks {
		if disk.ID == "" {
			return false, errors.New("ctyun rental disk identity is missing")
		}
		var result diskDetail
		err := c.call(ctx, "evs", "GetEbsInfo", &result, "--regionID", c.cfg.RegionID, "--diskID", disk.ID)
		if err == nil && result.ID != disk.ID {
			return false, errors.New("ctyun GetEbsInfo: unexpected disk identity")
		}
		if !errors.Is(err, errAttachmentNotFound) {
			return false, err
		}
	}
	return true, nil
}
