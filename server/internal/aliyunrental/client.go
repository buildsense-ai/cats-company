// Package aliyunrental implements the rental Client interface for Alibaba
// Cloud ECS. It speaks the ECS OpenAPI directly with the ACS3-HMAC-SHA256
// signature instead of shelling out to a CLI, so the provider has no runtime
// dependency beyond the network.
//
// Scope: catalog, quote, create, find, release and gone. Bills and traffic
// depend on separate Alibaba Cloud products (BSS and CloudMonitor) and are
// reported as "not published yet" until those are wired up.
package aliyunrental

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Config is the aliyun backend configuration.
//
// Only RegionID and ImageID are required. A rental only needs a public address
// and a root password, so the switch and the security group are discovered (or
// created) on first use instead of being pre-built by an operator per region.
type Config struct {
	RegionID string `json:"region_id"`
	// Regions lists the candidate regions, tried in order. Empty means the
	// single RegionID.
	Regions []string `json:"regions,omitempty"`
	ZoneID  string   `json:"zone_id,omitempty"`
	// VSwitchID and SecurityGroupIDs are optional pins: set them to reuse a
	// hand-built network, leave them empty to use the region's default one.
	VSwitchID        string   `json:"vswitch_id,omitempty"`
	SecurityGroupIDs []string `json:"security_group_ids,omitempty"`
	// AllowSameVPCFallback adds existing switches from the pinned switch's VPC.
	// An explicit ZoneID still restricts the primary region to that zone.
	AllowSameVPCFallback bool   `json:"allow_same_vpc_fallback,omitempty"`
	ImageID              string `json:"image_id"`
	// InstanceTypes restricts rentals, not public GPU discovery, when set.
	InstanceTypes []string `json:"instance_types,omitempty"`
	// SystemDiskCategory and SystemDiskGB describe what the provider accepts.
	// SystemDiskGB must cover the image size: GPU images are 100 GiB and asking
	// for less is rejected with InvalidSystemDiskSize.LessThanImageSize.
	SystemDiskCategory string `json:"system_disk_category,omitempty"`
	// Disk overrides are valid only for explicitly enabled instance types.
	SystemDiskByInstanceType map[string]string `json:"system_disk_by_instance_type,omitempty"`
	SystemDiskGB             int               `json:"system_disk_gb,omitempty"`
	InternetMaxBandwidthOut  int               `json:"internet_max_bandwidth_out,omitempty"`
	// KeyPairName is preferred over a password when set.
	KeyPairName           string `json:"key_pair_name,omitempty"`
	EnableTrafficMetering bool   `json:"enable_traffic_metering,omitempty"`
}

// Credentials come from the environment so no secret lands in the config file.
const (
	envAccessKeyID     = "ALIYUN_ACCESS_KEY_ID"
	envAccessKeySecret = "ALIYUN_ACCESS_KEY_SECRET"
	apiVersion         = "2014-05-26"
	apiService         = "ecs"
)

var (
	// ErrRejected marks a create the provider refused outright.
	ErrRejected = errors.New("aliyun rental request rejected")
	// ErrNotFound marks a lookup that found nothing.
	ErrNotFound = errors.New("aliyun rental resource not found")
)

// Client talks to the ECS API. It starts on the configured region and can reach
// any other one, which is what lets a rental land wherever there is room.
type Client struct {
	cfg        Config
	accessKey  string
	secretKey  string
	host       string
	httpClient *http.Client
	now        func() time.Time
	// baseURL overrides the scheme and host, which tests use to point the client
	// at a local server. Empty means "https://" + host.
	baseURL   string
	discovery discoveryCache
	// mu guards networks, the per-region switch and security-group cache.
	mu       sync.Mutex
	networks map[string]*regionNetwork
	// stockHints coalesces and briefly caches read-only stock hints.
	stockHints stockHintCache
}

// hostFor returns the ECS endpoint host for region. The configured host is kept
// for the default region so a single-region client is unchanged.
func (c *Client) hostFor(region string) string {
	region = strings.TrimSpace(region)
	if region == "" || region == strings.TrimSpace(c.cfg.RegionID) {
		if host := strings.TrimSpace(c.host); host != "" {
			return host
		}
		region = strings.TrimSpace(c.cfg.RegionID)
	}
	if region == "" {
		return c.host
	}
	return "ecs." + region + ".aliyuncs.com"
}

// endpointFor builds the signed request URL for one region.
func (c *Client) endpointFor(region, query string) string {
	base := c.baseURL
	if base == "" {
		base = "https://" + c.hostFor(region)
	}
	return base + "/?" + query
}

// New builds a client. Credentials are read from the environment.
//
// The switch and the security group are optional: an empty configuration
// discovers the region's default network on first use, so any region can sell a
// rental without an operator preparing one.
func New(cfg Config, accessKeyID, accessKeySecret string) (*Client, error) {
	if strings.TrimSpace(cfg.RegionID) == "" || strings.TrimSpace(cfg.ImageID) == "" {
		return nil, errors.New("aliyun rental configuration is incomplete")
	}
	for sku, disk := range cfg.SystemDiskByInstanceType {
		if strings.TrimSpace(sku) == "" || !slices.Contains(cfg.InstanceTypes, sku) || (disk != "cloud_ssd" && disk != "cloud_efficiency" && disk != "cloud_essd") {
			return nil, errors.New("invalid aliyun rental instance type or system disk override")
		}
	}
	if strings.TrimSpace(accessKeyID) == "" || strings.TrimSpace(accessKeySecret) == "" {
		return nil, errors.New("aliyun rental credentials are missing")
	}
	return &Client{
		cfg:        cfg,
		accessKey:  accessKeyID,
		secretKey:  accessKeySecret,
		host:       "ecs." + cfg.RegionID + ".aliyuncs.com",
		httpClient: &http.Client{Timeout: 30 * time.Second},
		now:        time.Now,
	}, nil
}

// NewWithHTTP is used by tests to inject a transport and clock.
func NewWithHTTP(cfg Config, accessKeyID, accessKeySecret string, httpClient *http.Client, now func() time.Time) *Client {
	return &Client{cfg: cfg, accessKey: accessKeyID, secretKey: accessKeySecret,
		host: "ecs." + cfg.RegionID + ".aliyuncs.com", httpClient: httpClient, now: now}
}

type apiError struct {
	Code    string
	Message string
	Status  int `json:"-"`
}

func (e *apiError) Error() string {
	return fmt.Sprintf("aliyun %s: %s", e.Code, e.Message)
}

// ErrorCode is safe for operational diagnostics. Never log the vendor's
// message: it can echo the submitted parameters.
func ErrorCode(err error) string {
	var failure *apiError
	if !errors.As(err, &failure) || len(failure.Code) == 0 || len(failure.Code) > 80 {
		return "unavailable"
	}
	for _, ch := range failure.Code {
		if !(ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' || ch == '.' || ch == '_') {
			return "unavailable"
		}
	}
	return failure.Code
}

// call performs one signed OpenAPI request against the configured region.
func (c *Client) call(ctx context.Context, action string, params map[string]string, out any) error {
	return c.callIn(ctx, c.cfg.RegionID, action, params, out)
}

// callIn performs one signed OpenAPI request against region. Both the endpoint
// and the signed host header follow the region, so one client can serve every
// region a rental may land in.
func (c *Client) callIn(ctx context.Context, region, action string, params map[string]string, out any) error {
	return c.callEndpoint(ctx, c.hostFor(region), apiVersion, action, params, out)
}

func (c *Client) callEndpoint(ctx context.Context, host, version, action string, params map[string]string, out any) error {
	query := map[string]string{"Action": action, "Version": version, "Format": "JSON"}
	method, payload := http.MethodGet, ""
	fields := make(map[string]string, len(params))
	for key, value := range params {
		if value == "" {
			continue
		}
		if action == "RunInstances" && (key == "Password" || key == "UserData") {
			fields[key] = value
		} else {
			query[key] = value
		}
	}
	if action == "RunInstances" {
		// Password and cloud-init key material must not appear in URLs.
		method, payload = http.MethodPost, canonicalQuery(fields)
	}
	timestamp := c.now().UTC().Format("2006-01-02T15:04:05Z")
	nonce, err := randomHex(16)
	if err != nil {
		return err
	}
	payloadHash := sha256Hex(payload)
	headers := map[string]string{
		"host":                  host,
		"x-acs-action":          action,
		"x-acs-content-sha256":  payloadHash,
		"x-acs-date":            timestamp,
		"x-acs-signature-nonce": nonce,
		"x-acs-version":         version,
	}
	if method == http.MethodPost {
		headers["content-type"] = "application/x-www-form-urlencoded"
	}
	signedKeys := make([]string, 0, len(headers))
	for key := range headers {
		signedKeys = append(signedKeys, key)
	}
	sort.Strings(signedKeys)
	signed := strings.Join(signedKeys, ";")
	var canonicalHeaders strings.Builder
	for _, key := range signedKeys {
		canonicalHeaders.WriteString(key)
		canonicalHeaders.WriteString(":")
		canonicalHeaders.WriteString(headers[key])
		canonicalHeaders.WriteString("\n")
	}
	canonicalRequest := strings.Join([]string{
		method,
		"/",
		canonicalQuery(query),
		canonicalHeaders.String(),
		signed,
		payloadHash,
	}, "\n")
	signature := hex.EncodeToString(hmacSHA256(c.secretKey,
		"ACS3-HMAC-SHA256\n"+sha256Hex(canonicalRequest)))
	// ACS3 carries only the access key id in Credential; the date, region and
	// service live in the signed headers instead.
	authorization := fmt.Sprintf("ACS3-HMAC-SHA256 Credential=%s,SignedHeaders=%s,Signature=%s",
		c.accessKey, signed, signature)

	var requestBody io.Reader
	if method == http.MethodPost {
		requestBody = strings.NewReader(payload)
	}
	base := c.baseURL
	if base == "" {
		base = "https://" + host
	}
	req, err := http.NewRequestWithContext(ctx, method, base+"/?"+canonicalQuery(query), requestBody)
	if err != nil {
		return err
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	// The API routes on the Host header, and Go only sends the one in req.Host:
	// the "host" entry above is signed but never written to the wire.
	if method == http.MethodGet {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Host = host
	req.Header.Set("Authorization", authorization)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("aliyun %s: %w", action, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("aliyun %s: %w", action, err)
	}
	if resp.StatusCode != http.StatusOK {
		var failure apiError
		if json.Unmarshal(body, &failure) == nil && failure.Code != "" {
			failure.Status = resp.StatusCode
			return &failure
		}
		return fmt.Errorf("aliyun %s: http %d", action, resp.StatusCode)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("aliyun %s: decode: %w", action, err)
	}
	return nil
}

// canonicalQuery sorts and percent-encodes the query the way ACS3 expects.
func canonicalQuery(query map[string]string) string {
	keys := make([]string, 0, len(query))
	for key := range query {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, key := range keys {
		parts = append(parts, percentEncode(key)+"="+percentEncode(query[key]))
	}
	return strings.Join(parts, "&")
}

// percentEncode follows RFC 3986, which the signature requires (url.QueryEscape
// would emit "+" for a space and leave "*" alone).
func percentEncode(value string) string {
	encoded := url.QueryEscape(value)
	encoded = strings.ReplaceAll(encoded, "+", "%20")
	encoded = strings.ReplaceAll(encoded, "*", "%2A")
	encoded = strings.ReplaceAll(encoded, "%7E", "~")
	return encoded
}

func sha256Hex(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func hmacSHA256(key, value string) []byte {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(value))
	return mac.Sum(nil)
}

func randomHex(size int) (string, error) {
	buf := make([]byte, size)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// priceUnits converts a CNY amount into platform units (1 credit = 1e6 units =
// CNY 0.01, so CNY 1 = 1e8 units).
func priceUnits(yuan float64) int64 {
	if yuan <= 0 {
		return 0
	}
	return int64(yuan*1e8 + 0.5)
}

// defaultDiskGB is the system disk size used when a caller omits one. It has to
// cover the image: the GPU images Alibaba Cloud publishes are 100 GiB, and
// asking for less fails with InvalidSystemDiskSize.LessThanImageSize.
func (c *Client) defaultDiskGB() int {
	if c.cfg.SystemDiskGB > 0 {
		return c.cfg.SystemDiskGB
	}
	return 40
}

// formatFloat renders a money amount the way the API accepts it.
func formatFloat(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}

// regions is the ordered list of candidate regions, so follow-up calls and
// creates do not have to guess where a machine lives.
func (c *Client) regions() []string {
	out := make([]string, 0, len(c.cfg.Regions)+1)
	seen := make(map[string]bool, len(c.cfg.Regions))
	for _, region := range c.cfg.Regions {
		region = strings.TrimSpace(region)
		if region == "" || seen[region] {
			continue
		}
		seen[region] = true
		out = append(out, region)
	}
	if len(out) == 0 {
		if region := strings.TrimSpace(c.cfg.RegionID); region != "" {
			out = append(out, region)
		}
	}
	return out
}

// preferredRegion is the region catalog and quote speak to.
func (c *Client) preferredRegion() string {
	if regions := c.regions(); len(regions) > 0 {
		return regions[0]
	}
	return c.cfg.RegionID
}

// machineRegion locates a machine: its own region when known, else the
// configured one.
func (c *Client) machineRegion(region string) string {
	if region = strings.TrimSpace(region); region != "" {
		return region
	}
	return c.cfg.RegionID
}
