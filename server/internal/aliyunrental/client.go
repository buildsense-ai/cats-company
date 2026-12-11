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
	"sort"
	"strconv"
	"strings"
	"time"
)

// Config is the aliyun backend configuration.
type Config struct {
	RegionID         string   `json:"region_id"`
	ZoneID           string   `json:"zone_id,omitempty"`
	VSwitchID        string   `json:"vswitch_id"`
	SecurityGroupIDs []string `json:"security_group_ids"`
	ImageID          string   `json:"image_id"`
	// InstanceTypes restricts the catalog to these ids when set.
	InstanceTypes []string `json:"instance_types,omitempty"`
	// SystemDiskCategory and sizes describe what the provider accepts.
	// SystemDiskCategory and SystemDiskGB describe what the provider accepts.
	// SystemDiskGB must cover the image size: GPU images are 100 GiB and asking
	// for less is rejected with InvalidSystemDiskSize.LessThanImageSize.
	SystemDiskCategory      string `json:"system_disk_category,omitempty"`
	SystemDiskGB            int    `json:"system_disk_gb,omitempty"`
	InternetMaxBandwidthOut int    `json:"internet_max_bandwidth_out,omitempty"`
	// KeyPairName is preferred over a password when set.
	KeyPairName string `json:"key_pair_name,omitempty"`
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

// Client talks to one region.
type Client struct {
	cfg        Config
	accessKey  string
	secretKey  string
	host       string
	httpClient *http.Client
	now        func() time.Time
	// baseURL overrides the scheme and host, which tests use to point the client
	// at a local server. Empty means "https://" + host.
	baseURL string
}

// endpoint builds the signed request URL.
func (c *Client) endpoint(query string) string {
	base := c.baseURL
	if base == "" {
		base = "https://" + c.host
	}
	return base + "/?" + query
}

// New builds a client. Credentials are read from the environment.
func New(cfg Config, accessKeyID, accessKeySecret string) (*Client, error) {
	if strings.TrimSpace(cfg.RegionID) == "" || strings.TrimSpace(cfg.VSwitchID) == "" ||
		len(cfg.SecurityGroupIDs) == 0 || strings.TrimSpace(cfg.ImageID) == "" {
		return nil, errors.New("aliyun rental configuration is incomplete")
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
}

func (e *apiError) Error() string {
	return fmt.Sprintf("aliyun %s: %s", e.Code, e.Message)
}

// call performs one signed OpenAPI request and decodes the JSON body into out.
func (c *Client) call(ctx context.Context, action string, params map[string]string, out any) error {
	query := map[string]string{"Action": action, "Version": apiVersion, "Format": "JSON"}
	for key, value := range params {
		if value != "" {
			query[key] = value
		}
	}
	timestamp := c.now().UTC().Format("2006-01-02T15:04:05Z")
	nonce, err := randomHex(16)
	if err != nil {
		return err
	}
	payloadHash := sha256Hex("")
	headers := map[string]string{
		"host":                  c.host,
		"x-acs-action":          action,
		"x-acs-content-sha256":  payloadHash,
		"x-acs-date":            timestamp,
		"x-acs-signature-nonce": nonce,
		"x-acs-version":         apiVersion,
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
		http.MethodGet,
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

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.endpoint(canonicalQuery(query)), nil)
	if err != nil {
		return err
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	req.Header.Set("Authorization", authorization)
	req.Header.Set("Content-Type", "application/json")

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
