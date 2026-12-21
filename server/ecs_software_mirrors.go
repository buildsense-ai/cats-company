package server

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"path"
	"strings"
)

//go:embed ecs_software_mirrors.py
var mirrorScript string

// Only the administrator can associate a public release with a private package.
// No caller-selected host, query, scheme, port or storage credential is accepted.
type softwareMirror struct {
	Site string `json:"site"`
	Path string `json:"path"`
}

var softwareSites = map[string]string{
	"nju":     "mirrors.nju.edu.cn",
	"aliyun":  "mirrors.aliyun.com",
	"tuna":    "mirrors.tuna.tsinghua.edu.cn",
	"ustc":    "mirrors.ustc.edu.cn",
	"blender": "download.blender.org",
	"python":  "www.python.org",
	"ffmpeg":  "ffmpeg.org",
}

func (p softwarePackage) validMirrors() bool {
	if len(p.Mirrors) > 4 {
		return false
	}
	seen := make(map[string]bool)
	for _, m := range p.Mirrors {
		if softwareSites[m.Site] == "" || seen[m.Site] || len(m.Path) > 512 || path.Base(m.Path) != path.Base(p.Key) {
			return false
		}
		seen[m.Site] = true
		for _, part := range strings.Split(m.Path, "/") {
			if !softwareFilename.MatchString(part) {
				return false
			}
		}
	}
	return true
}

func (p softwarePackage) mirrorURLs() []string {
	urls := make([]string, len(p.Mirrors))
	for i, m := range p.Mirrors {
		urls[i] = "https://" + softwareSites[m.Site] + "/" + m.Path
	}
	return urls
}

func mirrorNetworkAvailable(m ecsRentalMachine) bool {
	if m.Spec.BandwidthMbps <= 0 || m.Spec.EgressBudgetGB <= 0 {
		return false
	}
	if m.Cloud.Internal {
		return m.Price.SharedNAT && (m.Provider == "ctyun" || m.Provider == "")
	}
	return m.Cloud.PublicIPAttached || m.Cloud.EIPID != ""
}

// The unified tool's schema also covers exec, put_file and other actions. Never
// accept those options, alternate field spellings or arbitrary sources here.
func validSoftwareFetchArgs(raw []byte) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return false
	}
	for key, value := range fields {
		if string(value) == "null" {
			return false
		}
		switch key {
		case "action", "mode", "quote_id", "machine_index", "software_id":
		case "software_source":
			var source string
			if json.Unmarshal(value, &source) != nil || (source != "internal" && source != "mirrors") {
				return false
			}
		case "timeout_seconds":
			var seconds int
			if json.Unmarshal(value, &seconds) != nil || seconds < 10 || seconds > 120 {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// Convert bounded counters and a source bitset to labels from the local manifest.
// Never pass through text from the instance (the renter may have root access).
func (p softwarePackage) acceptDownloadResult(out string, public bool, result map[string]any) bool {
	if out == "reused\n" || !public {
		return out == "reused\n" || out == "downloaded\n"
	}
	var mask, retries int
	var resumed int64
	const format = "downloaded %d %d %d\n"
	if _, err := fmt.Sscanf(out, format, &mask, &retries, &resumed); err != nil ||
		out != fmt.Sprintf(format, mask, retries, resumed) || mask < 0 || mask >= 1<<len(p.Mirrors) ||
		retries < 0 || retries > 4096 || resumed < 0 || resumed > p.Bytes || (mask == 0 && resumed != p.Bytes) {
		return false
	}
	used := []string{}
	for i, mirror := range p.Mirrors {
		if mask&(1<<i) != 0 {
			used = append(used, mirror.Site)
		}
	}
	result["mirror_sites"], result["mirror_retries"], result["resumed_bytes"] = used, retries, resumed
	return true
}
