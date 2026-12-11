package rental

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"

	"golang.org/x/crypto/ssh"
)

// PublicSSHUserData installs the host identity pinned by the rental service
// and makes the generated root password usable after cloud-init finishes.
func PublicSSHUserData(password, hostPrivateKey string) (string, error) {
	if len(password) < 8 || len(password) > 30 || strings.ContainsAny(password, "\r\n\x00") {
		return "", errors.New("invalid SSH bootstrap password")
	}
	key, err := ssh.ParsePrivateKey([]byte(hostPrivateKey))
	if err != nil || key.PublicKey().Type() != ssh.KeyAlgoED25519 {
		return "", errors.New("invalid Ed25519 SSH host private key")
	}
	config := map[string]any{
		"disable_root":    false,
		"ssh_pwauth":      true,
		"ssh_deletekeys":  true,
		"ssh_genkeytypes": []string{},
		"ssh_keys": map[string]string{
			"ed25519_private": hostPrivateKey,
			"ed25519_public":  string(ssh.MarshalAuthorizedKey(key.PublicKey())),
		},
		"chpasswd": map[string]any{
			"users":  []map[string]string{{"name": "root", "password": password, "type": "text"}},
			"expire": false,
		},
		"runcmd": [][]string{{"sh", "-ec", "sed -i '1i PermitRootLogin yes' /etc/ssh/sshd_config; sshd -t; systemctl restart ssh || systemctl restart sshd"}},
	}
	body, err := json.Marshal(config)
	if err != nil {
		return "", err
	}
	encoded := base64.StdEncoding.EncodeToString([]byte("#cloud-config\n" + string(body) + "\n"))
	if len(encoded) > 16384 {
		return "", errors.New("SSH bootstrap configuration exceeds user-data limit")
	}
	return encoded, nil
}
