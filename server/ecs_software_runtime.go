package server

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Profiles select reviewed code, never a command, path or URL from the caller.
type softwareRuntime struct {
	Profile string `json:"profile"`
	SHA256  string `json:"sha256"`
	Bytes   int64  `json:"bytes"`
}

var runtimeVersion = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)

func (p softwarePackage) validRuntime() bool {
	r := p.Runtime
	return r == nil || (r.Profile == "blender-cycles-v1" && p.Name == "blender" && p.Platform == "linux-x64" &&
		runtimeVersion.MatchString(p.Version) && path.Base(p.Key) == "blender-"+p.Version+"-linux-x64.tar.xz" &&
		jobRemoteDigest.MatchString(r.SHA256) && r.SHA256 != p.SHA256 && r.Bytes > 0 && r.Bytes <= 256<<20)
}

//go:embed ecs_software_runtime.py
var runtimeScript string

func (h *ECSRentalHandler) prepareRuntime(ctx context.Context, p softwarePackage, region, bucket string, index int, host, password, hostKey string, budget time.Duration) (*mcp.CallToolResult, any, error) {
	start := time.Now()
	r := p.Runtime
	key := path.Join(path.Dir(p.Key), "runtime-"+r.SHA256+".tar.gz")
	appGrant, err := softwareGrant(ctx, region, bucket, p.Key, budget-time.Second)
	if err != nil {
		return softwareSourceError(errSoftware.Error()), nil, nil
	}
	libsGrant, err := softwareGrant(ctx, region, bucket, key, budget-time.Second)
	if err != nil {
		return softwareSourceError(errSoftware.Error()), nil, nil
	}
	input, err := json.Marshal(map[string]any{"app": appGrant, "libs": libsGrant, "version": p.Version, "runtime": r})
	if err != nil || len(input) > 24<<10 {
		return softwareSourceError(errSoftware.Error()), nil, nil
	}
	base := "/root/.cats-software/" + p.SHA256
	file := base + "/" + path.Base(p.Key)
	entry := base + "/env-" + r.SHA256 + "/run"
	script := runtimeScript + "\n" + softwareScript
	command := fmt.Sprintf("python3 -ISB -c '%s' %s %d %s %s %d runtime", strings.ReplaceAll(script, "'", `'\''`), file, p.Bytes, p.SHA256, p.Platform, int(budget.Seconds())-1)
	runner := h.commandRunner
	if runner == nil {
		runner = runRentalSSHCommand
	}
	res, err := runner(ctx, host, password, hostKey, command, rentalCommandOptions{Stdin: input, Timeout: budget, MaxStdout: 64, MaxStderr: 0})
	// A tenant controls the guest. Do not forward its text, filenames or URLs.
	if ctx.Err() == context.DeadlineExceeded {
		return serviceToolError("compute_software_budget_exhausted"), nil, nil
	}
	if err == nil && !res.Truncated {
		switch res.ExitCode {
		case 30:
			return serviceToolError("compute_software_runtime_bundle_failed: 依赖包获取或校验失败，勿改用公网或提交作业。"), nil, nil
		case 31:
			return serviceToolError("compute_software_runtime_unpack_failed: 运行环境解包失败，请检查磁盘和包版本。"), nil, nil
		case 32:
			return serviceToolError("compute_software_runtime_dependencies_failed: 动态库缺失或 ABI 不兼容，环境不可用。"), nil, nil
		case 33:
			return serviceToolError("compute_software_runtime_probe_failed: 启动或微型渲染自检失败，请停止正式作业。"), nil, nil
		case 34:
			return serviceToolError("compute_software_budget_exhausted"), nil, nil
		}
	}
	var appCached, libsCached, transferMS int
	const format = "ready %d %d %d\n"
	if _, scanErr := fmt.Sscanf(res.Stdout, format, &appCached, &libsCached, &transferMS); err != nil || scanErr != nil || ctx.Err() != nil || res.Truncated || res.ExitCode != 0 ||
		res.Stdout != fmt.Sprintf(format, appCached, libsCached, transferMS) || appCached < 0 || appCached > 1 || libsCached < 0 || libsCached > 1 || transferMS < 0 || int64(transferMS) > budget.Milliseconds() {
		return serviceToolError("compute_software_fetch_failed: 未获得完整的运行环境自检结果，勿启动正式作业。"), nil, nil
	}
	return computeTaskResult(map[string]any{
		"mode": "ecs", "machine_index": index, "software_id": p.id(), "software_source": "internal",
		"bytes": p.Bytes, "sha256": p.SHA256, "path": file, "reused": appCached == 1,
		"runtime": r, "runtime_reused": libsCached == 1, "runtime_ready": true, "executable": entry,
		"transfer_ms": transferMS, "elapsed_ms": time.Since(start).Milliseconds(),
	}, "已解包并通过动态库和 Cycles CPU 微型自检。直接调用 executable："+entry+"，不要重新解包或绕开此入口。此测试不验证 GPU 或用户场景。")
}
