package ctyunrental

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

const (
	RegionID       = "200000004421"
	AZName         = "cn-gd-fos7-1a-public-citycloud"
	catalogTTL     = 15 * time.Minute
	priceTTL       = 5 * time.Minute
	commandTimeout = 25 * time.Second
)

var (
	ErrNotFound           = errors.New("ctyun rental instance not found")
	ErrRejected           = errors.New("ctyun rental create request rejected")
	errNeedsStop          = errors.New("ctyun rental instance must be stopped before release")
	errAttachmentNotFound = errors.New("ctyun rental attachment not found")
	ErrLookupIdentity     = errors.New("ctyun rental lookup identity mismatch")
	ErrProviderRejected   = errors.New("provider rejected the request")
	ErrInvalidResult      = errors.New("invalid result")
	ErrCLICall            = errors.New("CLI call failed")
	ErrOrderFailed        = errors.New("ctyun rental order produced no instance")
)

type Config struct {
	CLIPath               string      `json:"cli_path,omitempty"`
	CLIConfigPath         string      `json:"cli_config_path,omitempty"`
	CatalogSnapshotPath   string      `json:"catalog_snapshot_path,omitempty"`
	RegionID              string      `json:"region_id,omitempty"`
	AZName                string      `json:"az_name,omitempty"`
	ProjectID             string      `json:"project_id,omitempty"`
	VPCID                 string      `json:"vpc_id"`
	SubnetID              string      `json:"subnet_id"`
	SecurityGroupIDs      []string    `json:"security_group_ids"`
	Images                []Image     `json:"images"`
	SystemDisks           []DiskLimit `json:"system_disks"`
	DataDisks             []DiskLimit `json:"data_disks,omitempty"`
	MaxDataDisks          int         `json:"max_data_disks,omitempty"`
	PublicIP              *bool       `json:"public_ip,omitempty"`
	FlavorFamilyAllowlist []string    `json:"flavor_family_allowlist,omitempty"`
	FlavorFamilyDenylist  []string    `json:"flavor_family_denylist,omitempty"`
}

type Client struct {
	cfg      Config
	run      func(context.Context, ...string) ([]byte, []byte, error)
	mu       sync.Mutex
	catalog  catalogSnapshot
	prices   map[string]cachedPrice
	requests singleflight.Group
}

func New(cfg Config) (*Client, error) {
	if cfg.CLIPath == "" {
		cfg.CLIPath = "ctyun-cli"
	}
	if cfg.RegionID == "" {
		cfg.RegionID = RegionID
	}
	if cfg.AZName == "" {
		cfg.AZName = AZName
	}
	if cfg.ProjectID == "" {
		cfg.ProjectID = "0"
	}
	// Resource pool is configurable so rentals can follow the account's public
	// IP quota; Foshan 7 stays the default when the config omits it.
	if cfg.PublicIP == nil {
		enabled := true
		cfg.PublicIP = &enabled
	}
	if cfg.RegionID == "" || cfg.AZName == "" {
		return nil, errors.New("ctyun rental requires a resource pool and availability zone")
	}
	if err := configureCatalog(&cfg); err != nil {
		return nil, err
	}
	if cfg.CatalogSnapshotPath == "" {
		base, err := os.UserCacheDir()
		if err != nil {
			return nil, errors.New("ctyun rental catalog snapshot path is required")
		}
		cfg.CatalogSnapshotPath = filepath.Join(base, "ctyun-rental", catalogScope(cfg)+".json")
	}
	c := &Client{cfg: cfg, prices: make(map[string]cachedPrice)}
	c.run = c.runCLI
	c.loadCatalog()
	return c, nil
}

// internal reports whether this client creates private-only rentals that use
// the resource pool's shared NAT instead of a dedicated public IP.
func (c *Client) internal() bool {
	return c.cfg.PublicIP != nil && !*c.cfg.PublicIP
}

func (c *Client) runCLI(ctx context.Context, args ...string) ([]byte, []byte, error) {
	cmd := exec.CommandContext(ctx, c.cfg.CLIPath, args...)
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if !strings.EqualFold(key, "CTYUN_LOG") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	cmd.Env = append(cmd.Env, "CTYUN_LOG=false")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.Output()
	return stdout, stderr.Bytes(), err
}

type envelope struct {
	StatusCode  json.RawMessage `json:"statusCode"`
	Success     *bool           `json:"success"`
	ErrorCode   json.RawMessage `json:"errorCode"`
	Message     string          `json:"message"`
	Msg         string          `json:"msg"`
	Description string          `json:"description"`
	Details     json.RawMessage `json:"details"`
	ReturnObj   json.RawMessage `json:"returnObj"`
	Result      json.RawMessage `json:"result"`
}

func (c *Client) call(ctx context.Context, service, operation string, out any, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, commandTimeout)
	defer cancel()
	callArgs := []string{service, operation, "--output", "json", "--log=false"}
	if c.cfg.CLIConfigPath != "" {
		callArgs = append(callArgs, "--config", c.cfg.CLIConfigPath)
	}
	stdout, stderr, runErr := c.run(ctx, append(callArgs, args...)...)
	if ctx.Err() != nil {
		return fmt.Errorf("ctyun %s: %w", operation, ctx.Err())
	}
	var response envelope
	decodeErr := json.Unmarshal(stdout, &response)
	if decodeErr != nil && len(stderr) != 0 {
		decodeErr = json.Unmarshal(stderr, &response)
	}
	code := stringValue(response.ErrorCode)
	status := stringValue(response.StatusCode)
	if decodeErr == nil && status == "900" {
		switch {
		case operation == "ShowEip" && code == "Openapi.Eip.NotFound", operation == "GetEbsInfo" && code == "ebs.ebsInfo.notExists":
			return errAttachmentNotFound
		case operation == "CreateEcsInstance" && (code == "Openapi.Parameter.Error" || code == "Unknown.Parameter.InvalidError"):
			return ErrRejected
		}
	}
	if operation == "UnsubscribeEcsInstance" && status != "800" && (needsStop(response.Message, response.Msg, response.Description, stringValue(response.Details)) || needsStop(string(stderr))) {
		return errNeedsStop
	}
	if runErr != nil {
		if decodeErr == nil && status == "900" {
			return fmt.Errorf("ctyun %s: %w", operation, ErrProviderRejected)
		}
		return fmt.Errorf("ctyun %s: %w", operation, ErrCLICall)
	}
	if decodeErr != nil {
		return fmt.Errorf("ctyun %s: %w", operation, ErrInvalidResult)
	}
	result := response.ReturnObj
	accepted := status == "800"
	if service == "bill" && status == "" {
		accepted = response.Success != nil && *response.Success && code == "800"
		result = response.Result
	}
	if !accepted {
		return fmt.Errorf("ctyun %s: %w", operation, ErrProviderRejected)
	}
	if out != nil && (len(result) == 0 || bytes.Equal(result, []byte("null")) || json.Unmarshal(result, out) != nil) {
		return fmt.Errorf("ctyun %s: %w", operation, ErrInvalidResult)
	}
	return nil
}

func stringValue(raw json.RawMessage) string {
	if len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		return ""
	}
	if raw[0] == '"' {
		var text string
		if json.Unmarshal(raw, &text) != nil {
			return ""
		}
		return text
	}
	return string(raw)
}

func randomToken() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", errors.New("ctyun rental could not generate a client token")
	}
	return hex.EncodeToString(b[:]), nil
}

func jsonArg(value any) string {
	// The callers provide only strings, integers, and their typed containers.
	data, _ := json.Marshal(value)
	return string(data)
}

func decimal(raw json.RawMessage) (*big.Rat, bool) {
	text := stringValue(raw)
	if len(text) > 64 || strings.ContainsAny(text, "/xXbBoO_") {
		return nil, false
	}
	return new(big.Rat).SetString(text)
}

func scaleUp(value *big.Rat, scale int64) (int64, bool) {
	numerator := new(big.Int).Mul(value.Num(), big.NewInt(scale))
	quotient, remainder := new(big.Int).QuoRem(numerator, value.Denom(), new(big.Int))
	if remainder.Sign() > 0 {
		quotient.Add(quotient, big.NewInt(1))
	}
	return quotient.Int64(), quotient.IsInt64()
}

func quoteUnits(raw json.RawMessage) (int64, bool) {
	value, ok := decimal(raw)
	if !ok || value.Sign() <= 0 {
		return 0, false
	}
	return scaleUp(value, 100_000_000)
}
