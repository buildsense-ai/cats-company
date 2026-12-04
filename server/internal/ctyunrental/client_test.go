package ctyunrental

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestCloudInitUsesSuppliedHostKey(t *testing.T) {
	_, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	block, err := ssh.MarshalPrivateKey(privateKey, "rental test")
	if err != nil {
		t.Fatal(err)
	}
	keyPEM := pem.EncodeToMemory(block)
	payload, err := cloudInit("exampleR7!92", string(keyPEM))
	if err != nil {
		t.Fatal(err)
	}
	config, err := base64.StdEncoding.DecodeString(payload)
	if err != nil || !bytes.HasPrefix(config, []byte("#cloud-config\n")) {
		t.Fatal("invalid cloud-init payload")
	}
	var body struct {
		SSHKeys     map[string]string `json:"ssh_keys"`
		DisableRoot bool              `json:"disable_root"`
		SSHPassAuth bool              `json:"ssh_pwauth"`
	}
	if err := json.Unmarshal(bytes.TrimPrefix(config, []byte("#cloud-config\n")), &body); err != nil {
		t.Fatal("invalid cloud-init configuration")
	}
	publicKey, _, _, _, err := ssh.ParseAuthorizedKey([]byte(body.SSHKeys["ed25519_public"]))
	if err != nil {
		t.Fatal("invalid cloud-init public key")
	}
	expected, err := ssh.NewPublicKey(privateKey.Public())
	if err != nil || !bytes.Equal(publicKey.Marshal(), expected.Marshal()) || body.SSHKeys["ed25519_private"] != string(keyPEM) {
		t.Fatal("cloud-init did not preserve the supplied host key pair")
	}
	if !body.SSHPassAuth || body.DisableRoot {
		t.Fatal("cloud-init did not enable password authentication for root")
	}
}

func TestBillRequiresEvidenceForEveryResourceAcrossCSTCycles(t *testing.T) {
	machine := Machine{ID: "ecs", ResourceID: "ecs-billing", EIPID: "eip", EIPResourceID: "eip-billing", ProjectID: "pilot",
		Disks: []Disk{{ID: "system", Packaged: true}, {ID: "data", ResourceID: "data-billing"}}}
	client := Client{cfg: Config{ProjectID: "pilot"}}
	from := time.Date(2026, 11, 30, 22, 57, 0, 0, billingZone)
	to := time.Date(2026, 12, 1, 0, 3, 0, 0, billingZone)
	now := to.Add(2 * time.Hour)
	for _, missing := range []string{"data-billing", ""} {
		client.run = func(_ context.Context, args ...string) ([]byte, []byte, error) {
			resource := args[slices.Index(args, "--resourceId")+1]
			cycle := args[slices.Index(args, "--billingCycleId")+1]
			page := args[slices.Index(args, "--pageNo")+1]
			if !slices.Contains(args, "pilot") || resource == "system" {
				t.Fatal("unexpected billing project or resource")
			}
			var interval string
			var count int
			if cycle == "202611" && page == "1" {
				interval, count = "2026-11-30 22:00:00 - 2026-11-30 22:59:59", 1
			} else if cycle == "202612" && page == "1" {
				interval, count = "2026-11-30 23:00:00 - 2026-11-30 23:59:59", 2
			} else if cycle == "202612" && page == "2" {
				interval, count = "2026-12-01 00:00:00 - 2026-12-01 00:59:59", 2
			} else {
				t.Fatal("unexpected billing cycle or page")
			}
			rows := []map[string]string{}
			if resource == missing {
				count = 0
			} else {
				amount := "0.01"
				if resource == "eip-billing" {
					amount = "0.00"
				}
				rows = append(rows, map[string]string{"resourceId": resource, "billingCycleId": cycle, "consumeDate": interval, "payableAmount": amount})
			}
			result := map[string]any{"statusCode": 800, "returnObj": map[string]any{"result": rows, "totalCount": count}}
			return []byte(jsonArg(result)), nil, nil
		}
		bill, err := client.Bills(t.Context(), machine, from, to, now)
		if err != nil {
			t.Fatal(err)
		}
		if missing != "" && (bill.Complete || bill.Units != 3_000_000) {
			t.Fatalf("missing disk evidence was lost: %+v", bill)
		}
		if missing == "" && (!bill.Complete || bill.Units != 6_000_000) {
			t.Fatalf("billed usage was not added across pages and cycles: %+v", bill)
		}
	}
}

func TestCLIErrorDoesNotExposeArgumentsOrResponse(t *testing.T) {
	const private = "secret-request-and-response"
	client := Client{run: func(_ context.Context, _ ...string) ([]byte, []byte, error) {
		return []byte(`{"statusCode":900,"message":"` + private + `"}`), []byte(private), errors.New(private)
	}}
	err := client.call(t.Context(), "ecs", "CreateEcsInstance", nil, "--userPassword="+private)
	if err == nil || strings.Contains(err.Error(), private) {
		t.Fatal("CLI error leaked a private argument or response")
	}
}
