package ctyunrental

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"slices"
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
	ID                 string    `json:"id,omitempty"`
	Name               string    `json:"name,omitempty"`
	Status             string    `json:"status,omitempty"`
	IP                 string    `json:"ip,omitempty"`
	ProjectID          string    `json:"project_id,omitempty"`
	ResourceID         string    `json:"resource_id,omitempty"`
	CreatedAt          time.Time `json:"created_at,omitzero"`
	EIPID              string    `json:"eip_id,omitempty"`
	EIPResourceID      string    `json:"eip_resource_id,omitempty"`
	Disks              []Disk    `json:"disks,omitempty"`
	NetworkCardIDs     []string  `json:"network_card_ids,omitempty"`
	GoneAt             time.Time `json:"gone_at,omitzero"`
	EIPGoneAt          time.Time `json:"eip_gone_at,omitzero"`
	ReleaseRequestedAt time.Time `json:"release_requested_at,omitzero"`
	Internal           bool      `json:"internal,omitempty"`
	PrivateIP          string    `json:"private_ip,omitempty"`
}

type Disk struct {
	ID         string    `json:"id"`
	ResourceID string    `json:"resource_id,omitempty"`
	Packaged   bool      `json:"packaged,omitempty"`
	GoneAt     time.Time `json:"gone_at,omitzero"`
	Type       string    `json:"type,omitempty"`
	SizeGB     int       `json:"size_gb,omitempty"`
	System     bool      `json:"system,omitempty"`
}

func (m Machine) HasAttachmentInventory(disks int) bool {
	if m.ID == "" || len(m.Disks) != disks || (!m.Internal && m.EIPID == "") {
		return false
	}
	seen := make(map[string]bool, disks)
	for _, disk := range m.Disks {
		if disk.ID == "" || seen[disk.ID] {
			return false
		}
		seen[disk.ID] = true
	}
	return true
}

func (m Machine) HasBillingInventory(disks int) bool {
	if !m.HasAttachmentInventory(disks) {
		return false
	}
	_, ok := billingResources(m)
	return ok
}

func (m Machine) MatchesDisks(spec Spec) bool {
	if !m.HasBillingInventory(1 + len(spec.DataDisks)) {
		return false
	}
	remaining := make(map[DiskSpec]int, len(spec.DataDisks))
	for _, disk := range spec.DataDisks {
		remaining[disk]++
	}
	system := false
	for _, disk := range m.Disks {
		if disk.System {
			if system || disk.Type != spec.SystemDiskType || disk.SizeGB != spec.SystemDiskGB {
				return false
			}
			system = true
			continue
		}
		key := DiskSpec{Type: disk.Type, SizeGB: disk.SizeGB}
		if remaining[key] == 0 {
			return false
		}
		remaining[key]--
	}
	return system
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
		return Order{}, fmt.Errorf("%w: rental spec unavailable before submission", ErrRejected)
	}
	body := map[string]any{
		"regionID": c.cfg.RegionID, "azName": c.cfg.AZName, "projectID": c.cfg.ProjectID,
		"clientToken": token, "instanceName": name, "displayName": name, "onDemand": true,
		"flavorName": spec.FlavorName, "imageID": image.ID, "imageType": image.Type,
		"bootDiskSize": spec.SystemDiskGB, "bootDiskType": spec.SystemDiskType,
		"extIP": "1", "demandBillingType": "upflowc", "bandwidth": spec.BandwidthMbps,
		"vpcID": c.cfg.VPCID, "networkCardList": []map[string]any{{"subnetID": c.cfg.SubnetID, "isMaster": true}}, "secGroupList": c.cfg.SecurityGroupIDs,
		"userName": "root", "userPassword": password, "userData": userData,
	}
	if c.internal() {
		// Private-only rentals must not allocate a public IP; the shared NAT in
		// the resource pool carries their egress traffic.
		body["extIP"] = "0"
		delete(body, "bandwidth")
		delete(body, "demandBillingType")
	}
	if len(spec.DataDisks) != 0 {
		body["dataDiskList"] = diskArgs(spec.DataDisks)
	}
	var result struct {
		ID         string `json:"masterOrderID"`
		Number     string `json:"masterOrderNO"`
		ResourceID string `json:"masterResourceID"`
	}
	if err := postCreateInstance(ctx, body, &result); err != nil {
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
	PrivateIP    string    `json:"privateIP"`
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
			return instance{}, fmt.Errorf("ctyun ListEcsInstances: missing pagination and result evidence: %w", ErrInvalidResult)
		}
		seenRows += len(result.Results)
		for _, item := range result.Results {
			matches := (filter == "--instanceName" && item.Name == value) ||
				(filter == "--instanceIDList" && item.ID == value) ||
				(filter == "--resourceID" && item.ResourceID == value)
			if !matches {
				continue
			}
			if item.ID == "" || (item.AZName != "" && item.AZName != c.cfg.AZName) || (item.ProjectID != "" && item.ProjectID != c.cfg.ProjectID) || (item.VPCID != "" && c.cfg.VPCID != "" && item.VPCID != c.cfg.VPCID) {
				return instance{}, fmt.Errorf("ctyun ListEcsInstances: unexpected identity or scope: %w", ErrLookupIdentity)
			}
			if found.ID != "" && found.ID != item.ID {
				return instance{}, fmt.Errorf("ctyun ListEcsInstances: multiple matching instances: %w", ErrLookupIdentity)
			}
			found = item
		}
		if pageComplete(page, len(result.Results), result.TotalPages, result.TotalCount) {
			if result.TotalCount != nil && seenRows != *result.TotalCount {
				return instance{}, fmt.Errorf("ctyun ListEcsInstances: incomplete pagination: %w", ErrInvalidResult)
			}
			if found.ID == "" {
				return instance{}, ErrNotFound
			}
			return found, nil
		}
	}
	return instance{}, fmt.Errorf("ctyun ListEcsInstances: pagination exceeded limit: %w", ErrInvalidResult)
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

func (eip eipDetail) boundTo(m Machine) bool {
	return eip.AssociationID != "" && (eip.AssociationID == m.ID || slices.Contains(m.NetworkCardIDs, eip.AssociationID)) ||
		eip.PortID != "" && slices.Contains(m.NetworkCardIDs, eip.PortID)
}

type diskDetail struct {
	ID           string            `json:"diskID"`
	ResourceID   string            `json:"resourceID"`
	Packaged     bool              `json:"isPackaged"`
	ProjectID    string            `json:"projectID"`
	InstanceID   string            `json:"instanceID"`
	Status       string            `json:"diskStatus"`
	InstanceName string            `json:"instanceName"`
	Type         string            `json:"diskType"`
	SizeGB       int               `json:"diskSize"`
	System       bool              `json:"isSystemVolume"`
	Attachments  []json.RawMessage `json:"attachments"`
}

func (c *Client) Find(ctx context.Context, name string) (Machine, error) {
	if !rentalName.MatchString(name) {
		return Machine{}, errors.New("ctyun rental invalid stable instance name")
	}
	item, err := c.listInstance(ctx, "--instanceName", name)
	if err != nil {
		return Machine{}, err
	}
	return c.inspectInstance(ctx, item)
}

// FindByOrder verifies the provider's order-to-instance mapping against the
// rental's exact name and scope before returning any resource for recovery.
func (c *Client) FindByOrder(ctx context.Context, name string, order Order) (Machine, error) {
	if !rentalName.MatchString(name) {
		return Machine{}, errors.New("ctyun rental invalid stable instance name")
	}
	if order.ResourceID != "" {
		item, err := c.listInstance(ctx, "--resourceID", order.ResourceID)
		if err == nil {
			if item.Name != name {
				return Machine{}, ErrLookupIdentity
			}
			return c.inspectInstance(ctx, item)
		}
		if !errors.Is(err, ErrNotFound) || order.ID == "" {
			return Machine{}, err
		}
	}
	current, err := c.OrderStatus(ctx, order)
	if err != nil {
		return Machine{}, err
	}
	if len(current.InstanceIDs) == 0 {
		if OrderStatusFailed(current.Status) {
			return Machine{}, fmt.Errorf("ctyun rental order status %s produced no instance: %w", current.Status, ErrOrderFailed)
		}
		return Machine{}, ErrNotFound
	}
	if len(current.InstanceIDs) != 1 || current.InstanceIDs[0] == "" {
		return Machine{}, ErrLookupIdentity
	}
	item, err := c.listInstance(ctx, "--instanceIDList", current.InstanceIDs[0])
	if err != nil {
		return Machine{}, err
	}
	if item.Name != name || (current.ResourceID != "" && item.ResourceID != "" && current.ResourceID != item.ResourceID) {
		return Machine{}, ErrLookupIdentity
	}
	return c.inspectInstance(ctx, item)
}

func (c *Client) inspectInstance(ctx context.Context, item instance) (Machine, error) {
	m := Machine{ID: item.ID, Name: item.Name, Status: item.State, IP: item.IP, PrivateIP: item.PrivateIP, ProjectID: c.cfg.ProjectID, ResourceID: item.ResourceID, EIPID: item.EIPID, CreatedAt: item.CreatedAt, Internal: c.internal()}
	for _, card := range item.NetworkCards {
		if card.ID != "" {
			m.NetworkCardIDs = append(m.NetworkCardIDs, card.ID)
		}
	}
	seen := make(map[string]bool)
	for _, id := range item.VolumeIDs {
		if id != "" && !seen[id] {
			m.Disks = append(m.Disks, Disk{ID: id})
			seen[id] = true
		}
	}
	return c.inspectAttachments(ctx, m)
}

// Refresh attachments by known IDs and the original NIC binding if the
// instance became invisible before its attachment inventory was saved.
func (c *Client) RefreshAttachments(ctx context.Context, m Machine) (Machine, error) {
	found, err := c.Find(ctx, m.Name)
	if !errors.Is(err, ErrNotFound) {
		return found, err
	}
	// Match exact attachment identities from the disk inventory because
	// the provider's instance filter is fuzzy and its services converge separately.
	m.Disks = slices.Clone(m.Disks)
	var listErr error
	for page := 1; page <= maxListPages; page++ {
		var result struct {
			Disks      []diskDetail `json:"diskList"`
			TotalPages *int         `json:"totalPage"`
			TotalCount *int         `json:"totalCount"`
		}
		listErr = c.call(ctx, "evs", "ListEbs", &result, "--regionID", c.cfg.RegionID, "--projectID", c.cfg.ProjectID,
			"--queryKeys", "instanceID", "--queryContent", m.ID, "--pageSize", strconv.Itoa(listPageSize), "--pageNo", strconv.Itoa(page))
		if listErr != nil {
			break
		}
		for _, disk := range result.Disks {
			if disk.ID == "" || disk.InstanceID != m.ID || disk.ProjectID != c.cfg.ProjectID ||
				(disk.InstanceName != "" && disk.InstanceName != m.Name) ||
				slices.ContainsFunc(m.Disks, func(known Disk) bool { return known.ID == disk.ID }) {
				continue
			}
			m.Disks = append(m.Disks, Disk{ID: disk.ID, ResourceID: disk.ResourceID, Packaged: disk.Packaged, Type: disk.Type, SizeGB: disk.SizeGB, System: disk.System})
		}
		if pageComplete(page, len(result.Disks), result.TotalPages, result.TotalCount) {
			break
		}
	}
	m, err = c.inspectAttachments(ctx, m)
	return m, errors.Join(listErr, err)
}

func (c *Client) inspectAttachments(ctx context.Context, m Machine) (Machine, error) {
	var inventoryErr error
	if m.IP != "" && m.EIPResourceID == "" {
		address, err := netip.ParseAddr(m.IP)
		if err != nil || !address.Is4() {
			inventoryErr = errors.New("ctyun rental provider returned an invalid public IPv4 address")
		} else {
			eip, err := c.findEIP(ctx, m)
			if err != nil {
				inventoryErr = err
			} else if eip.ID != "" {
				m.EIPID, m.EIPResourceID = eip.ID, eip.ResourceID
			} else {
				inventoryErr = errors.New("ctyun rental EIP attachment is not visible yet")
			}
		}
	}
	m.Disks = slices.Clone(m.Disks)
	for i, known := range m.Disks {
		var disk diskDetail
		err := c.call(ctx, "evs", "GetEbsInfo", &disk, "--regionID", c.cfg.RegionID, "--diskID", known.ID)
		if err != nil {
			inventoryErr = errors.Join(inventoryErr, err)
			continue
		}
		if !c.matchesDisk(disk, known) || (disk.InstanceID != "" && disk.InstanceID != m.ID) {
			inventoryErr = errors.Join(inventoryErr, errors.New("ctyun GetEbsInfo: unexpected disk identity or attachment"))
			continue
		}
		m.Disks[i].ResourceID = firstNonempty(disk.ResourceID, known.ResourceID)
		m.Disks[i].Packaged = disk.Packaged
		m.Disks[i].Type = disk.Type
		m.Disks[i].SizeGB = disk.SizeGB
		m.Disks[i].System = disk.System
	}
	return m, inventoryErr
}

func (c *Client) findEIP(ctx context.Context, item Machine) (eipDetail, error) {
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
			boundToInstance := eip.boundTo(item)
			if !boundToInstance && item.EIPID == eip.ID && (eip.AssociationID != "" || eip.PortID != "") && len(item.NetworkCardIDs) == 0 {
				// The instance returned this exact EIP ID but omitted its NIC list.
				boundToInstance = true
			}
			if boundToInstance || (item.EIPID == eip.ID && eip.AssociationID == "" && eip.PortID == "") {
				return eip, nil
			}
		}
		if pageComplete(page, len(result.EIPs), result.TotalPages, result.TotalCount) {
			return eipDetail{}, nil
		}
	}
	return eipDetail{}, errors.New("ctyun ListEipNew: pagination exceeded limit")
}

func (c *Client) matchesDisk(disk diskDetail, known Disk) bool {
	return disk.ID == known.ID && (disk.ProjectID == "" || disk.ProjectID == c.cfg.ProjectID) &&
		(known.ResourceID == "" || disk.ResourceID == "" || disk.ResourceID == known.ResourceID)
}

func (c *Client) Release(ctx context.Context, m Machine, token string) error {
	if m.ID == "" || !rentalName.MatchString(m.Name) || !stableToken.MatchString(token) {
		return errors.New("ctyun rental invalid release identity")
	}
	if !m.GoneAt.IsZero() {
		return c.releaseDetached(ctx, m, token)
	}
	item, err := c.listInstance(ctx, "--instanceIDList", m.ID)
	if errors.Is(err, ErrNotFound) {
		return c.releaseDetached(ctx, m, token)
	}
	if err != nil {
		return err
	}
	if item.Name != m.Name || (item.ResourceID != "" && m.ResourceID != "" && item.ResourceID != m.ResourceID) {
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

func (c *Client) releaseDetached(ctx context.Context, m Machine, token string) error {
	if m.EIPID != "" {
		var eip eipDetail
		err := c.call(ctx, "eip", "ShowEip", &eip, "--regionID", c.cfg.RegionID, "--eipID", m.EIPID)
		if err != nil && !errors.Is(err, errAttachmentNotFound) {
			return err
		}
		if err == nil && eip.ID == m.EIPID && (m.IP == "" || eip.Address == m.IP) && (eip.ResourceID == "" || m.EIPResourceID == "" || eip.ResourceID == m.EIPResourceID) && eip.AssociationID == "" && eip.PortID == "" {
			if err := c.call(ctx, "eip", "DeleteEip", nil, "--regionID", c.cfg.RegionID, "--eipID", eip.ID, "--clientToken", attachmentToken(token, eip.ID)); err != nil {
				return err
			}
		}
	}
	for _, known := range m.Disks {
		var disk diskDetail
		err := c.call(ctx, "evs", "GetEbsInfo", &disk, "--regionID", c.cfg.RegionID, "--diskID", known.ID)
		if errors.Is(err, errAttachmentNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		if c.matchesDisk(disk, known) && disk.InstanceID == "" && len(disk.Attachments) == 0 && strings.EqualFold(disk.Status, "available") {
			if err := c.call(ctx, "evs", "RefundEbs", nil, "--regionID", c.cfg.RegionID, "--diskID", disk.ID, "--clientToken", attachmentToken(token, disk.ID)); err != nil {
				return err
			}
		}
	}
	return nil
}

func attachmentToken(orderToken, resource string) string {
	sum := sha256.Sum256([]byte(orderToken + ":" + resource))
	return hex.EncodeToString(sum[:16])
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

func (c *Client) Gone(ctx context.Context, m *Machine) (bool, error) {
	if m.ID == "" || !rentalName.MatchString(m.Name) {
		return false, errors.New("ctyun rental invalid gone-check identity")
	}
	if m.GoneAt.IsZero() {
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
		m.GoneAt = time.Now().UTC()
	}
	if (!m.Internal && m.EIPID == "") || len(m.Disks) == 0 {
		return false, errors.New("ctyun rental attachment inventory is incomplete")
	}
	// A private-only machine has no EIP to wait for; asking for one returned an
	// error and kept it in releasing forever.
	if !m.Internal && m.EIPGoneAt.IsZero() {
		var eip eipDetail
		err := c.call(ctx, "eip", "ShowEip", &eip, "--regionID", c.cfg.RegionID, "--eipID", m.EIPID)
		if err == nil && eip.ID != m.EIPID {
			return false, errors.New("ctyun ShowEip: unexpected EIP identity")
		}
		if errors.Is(err, errAttachmentNotFound) {
			m.EIPGoneAt = time.Now().UTC()
		} else if err != nil {
			return false, err
		}
	}
	allGone := m.Internal || !m.EIPGoneAt.IsZero()
	for i := range m.Disks {
		disk := &m.Disks[i]
		if !disk.GoneAt.IsZero() {
			continue
		}
		var result diskDetail
		err := c.call(ctx, "evs", "GetEbsInfo", &result, "--regionID", c.cfg.RegionID, "--diskID", disk.ID)
		if err == nil && !c.matchesDisk(result, *disk) {
			return false, errors.New("ctyun GetEbsInfo: unexpected disk identity")
		}
		if !errors.Is(err, errAttachmentNotFound) {
			if err != nil {
				return false, err
			}
			allGone = false
			continue
		}
		disk.GoneAt = time.Now().UTC()
	}
	return allGone, nil
}

// OrderStatusFailed reports a provider order state that will never deliver an
// instance. Production evidence: fulfilled orders report 3; orders the provider
// accepted but never fulfilled report 11 while listing no instance.
func OrderStatusFailed(status string) bool {
	return status == "11"
}
