// Package rental holds the provider-neutral vocabulary of a compute rental:
// what a catalog advertises, what a quote costs, what a machine looks like once
// a provider created it, and how that machine's bill is summarised.
//
// Every provider package speaks these types and implements Client, so the
// rental handler never depends on one vendor. Anything vendor-specific (billing
// resource identity, price lookups, instance APIs) stays in that provider.
package rental

import (
	"context"
	"time"
)

// Image is a bootable image a provider offers.
type Image struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Type      int    `json:"type"`
	MinDiskGB int    `json:"min_disk_gb,omitempty"`
	// CPUType is the architecture the image boots. Empty means x86.
	CPUType string `json:"cpu_type,omitempty"`
}

// DiskLimit is the size range a provider accepts for one disk role.
type DiskLimit struct {
	Type  string `json:"type"`
	MinGB int    `json:"min_gb"`
	MaxGB int    `json:"max_gb"`
}

// Flavor is one instance size a provider sells.
type Flavor struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	VCPU     int    `json:"vcpu"`
	RAMGB    int    `json:"ram_gb"`
	GPUCount int    `json:"gpu_count,omitempty"`
	GPUType  string `json:"gpu_type,omitempty"`
	// CPUInfo is the provider's architecture label (x86, Hygon, ARM, ...).
	// Exposing it lets a caller pick a flavor the configured image can boot.
	CPUInfo      string `json:"cpu_info,omitempty"`
	Series       string `json:"series,omitempty"`
	MaxDataDisks int    `json:"max_data_disks"`
}

// Catalog is what a provider can sell right now in one region.
type Catalog struct {
	RegionID     string      `json:"region_id"`
	AZName       string      `json:"az_name"`
	Flavors      []Flavor    `json:"flavors"`
	Images       []Image     `json:"images"`
	SystemDisks  []DiskLimit `json:"system_disks"`
	DataDisks    []DiskLimit `json:"data_disks,omitempty"`
	MaxDataDisks int         `json:"max_data_disks"`
	RefreshedAt  time.Time   `json:"refreshed_at"`
}

// Spec is what the caller asks a provider to create.
const (
	PurchaseOnDemand = "on_demand"
	PurchaseSpot     = "spot"
)

type Spec struct {
	PurchaseMode   string     `json:"purchase_mode,omitempty"`
	FlavorName     string     `json:"flavor"`
	ImageID        string     `json:"image_id"`
	SystemDiskType string     `json:"disk_type"`
	SystemDiskGB   int        `json:"disk_gib"`
	DataDisks      []DiskSpec `json:"data_disks,omitempty"`
	BandwidthMbps  int        `json:"bandwidth_mbps"`
}

// DiskSpec is one requested data disk.
type DiskSpec struct {
	Type   string `json:"type"`
	SizeGB int    `json:"gib"`
}

// Price is the provider quote expressed in platform units per hour and per
// gigabyte of egress.
type Price struct {
	HourlyUnits       int64 `json:"hourly_units"`
	TrafficUnitsPerGB int64 `json:"traffic_units_per_gb"`
}

// Order is the provider's acknowledgement of a create request.
type Order struct {
	ID          string   `json:"id,omitempty"`
	Number      string   `json:"number,omitempty"`
	ResourceID  string   `json:"resource_id,omitempty"`
	Status      string   `json:"status,omitempty"`
	InstanceIDs []string `json:"instance_ids,omitempty"`
}

// Disk is one volume attached to a machine.
type Disk struct {
	ID         string    `json:"id"`
	ResourceID string    `json:"resource_id,omitempty"`
	Packaged   bool      `json:"packaged,omitempty"`
	GoneAt     time.Time `json:"gone_at,omitzero"`
	Type       string    `json:"type,omitempty"`
	SizeGB     int       `json:"size_gb,omitempty"`
	System     bool      `json:"system,omitempty"`
}

// Machine is a provider instance as the rental sees it.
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
	// Region is the provider region the machine lives in, so follow-up calls do not
	// have to guess. Providers with a single region may leave it empty.
	// PublicIPAttached means the address is released with the instance, not a separate EIP.
	PublicIPAttached bool   `json:"public_ip_attached,omitempty"`
	Region           string `json:"region,omitempty"`
}

// HasAttachmentInventory reports whether every attached resource was observed:
// the instance plus the expected number of disks, each with a distinct id.
func (m Machine) HasAttachmentInventory(disks int) bool {
	if m.ID == "" || len(m.Disks) != disks || (!m.Internal && !m.PublicIPAttached && m.EIPID == "") {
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

// Bill is what a provider says a machine cost, in platform units.
type Bill struct {
	Complete bool  `json:"complete"`
	Units    int64 `json:"units"`
}

// TrafficUsage is the egress a provider reported for a machine.
type TrafficUsage struct {
	Bytes   int64
	Through time.Time
}

// Client is what a provider must implement to back a rental.
type Client interface {
	Catalog(ctx context.Context) (Catalog, error)
	Quote(ctx context.Context, spec Spec) (Price, error)
	Create(ctx context.Context, spec Spec, name, token, password, hostPrivateKey string) (Order, error)
	Find(ctx context.Context, name string) (Machine, error)
	Release(ctx context.Context, m Machine, token string) error
	Gone(ctx context.Context, m *Machine) (bool, error)
	Bills(ctx context.Context, m Machine, from, ready, to, now time.Time) (Bill, error)
	Traffic(ctx context.Context, m Machine, from, to time.Time) (TrafficUsage, error)
}
