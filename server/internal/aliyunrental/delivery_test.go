package aliyunrental

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/internal/rental"
	"golang.org/x/crypto/ssh"
)

func TestAliyunCreateBootstrapsPinnedSSH(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	want, err := ssh.NewPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	block, err := ssh.MarshalPrivateKey(priv, "test")
	if err != nil {
		t.Fatal(err)
	}
	const password = "T8!qExamplePassword"
	client := newFakeClient(t, Config{RegionID: "cn-hangzhou", ImageID: "gpu-image", SystemDiskGB: 100}, func(w http.ResponseWriter, r *http.Request, region string) {
		if defaultNetwork(w, r, region) {
			return
		}
		query := r.URL.Query()
		if query.Get("Action") != "RunInstances" || r.Method != http.MethodPost || query.Has("Password") || query.Has("UserData") {
			t.Error("unexpected create method or secret in query")
		}
		if query.Get("InstanceChargeType") != "PostPaid" || query.Get("SystemDisk.Size") != "100" {
			t.Error("quote/create defaults not applied")
		}
		if err := r.ParseForm(); err != nil || r.PostForm.Get("Password") != password {
			t.Error("missing create form password")
		}
		raw, err := base64.StdEncoding.DecodeString(r.PostForm.Get("UserData"))
		var cfg struct {
			Keys         map[string]string `json:"ssh_keys"`
			PasswordAuth bool              `json:"ssh_pwauth"`
		}
		if err != nil || !strings.HasPrefix(string(raw), "#cloud-config\n") || json.Unmarshal(raw[len("#cloud-config\n"):], &cfg) != nil || !cfg.PasswordAuth {
			t.Error("invalid SSH bootstrap")
			return
		}
		key, err := ssh.ParsePrivateKey([]byte(cfg.Keys["ed25519_private"]))
		if err != nil || ssh.FingerprintSHA256(key.PublicKey()) != ssh.FingerprintSHA256(want) {
			t.Error("bootstrap did not carry the pinned host private key")
		}
		writeJSON(w, `{"InstanceIdSets":{"InstanceIdSet":["i-created"]}}`)
	})
	order, err := client.Create(t.Context(), rental.Spec{FlavorName: "ecs.test"}, "cats-rent-test", "token", password, string(pem.EncodeToMemory(block)))
	if err != nil || order.ID != "i-created" {
		t.Fatal("create did not return an instance")
	}
	m := rental.Machine{ID: "i-created", PublicIPAttached: true, Disks: []rental.Disk{{ID: "disk", System: true, SizeGB: 100, Type: "cloud_essd"}}}
	if !client.MatchesDisks(m, rental.Spec{}) || client.MatchesDisks(m, rental.Spec{SystemDiskGB: 40}) {
		t.Fatal("delivery disk verification did not use the configured image size")
	}
}

func TestAliyunCreateDoesNotFailOverAfterServerError(t *testing.T) {
	client := newFakeClient(t, Config{RegionID: "cn-hangzhou", Regions: []string{"cn-hangzhou", "cn-shanghai"}, ImageID: "image"}, func(w http.ResponseWriter, r *http.Request, region string) {
		if region != "cn-hangzhou" {
			t.Error("probed another region after an ambiguous create")
		}
		if defaultNetwork(w, r, region) {
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable)
		writeJSON(w, `{"Code":"InternalError","Message":"test detail"}`)
	})
	_, err := client.Create(t.Context(), rental.Spec{FlavorName: "ecs.test"}, "cats-rent-test", "token", "placeholder", "")
	if err == nil || errors.Is(err, ErrRejected) || ErrorCode(err) != "InternalError" {
		t.Fatal("server error incorrectly classified")
	}
}
