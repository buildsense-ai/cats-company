package server

import (
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
)

const taskInputDir = "/root/cats-inputs"

//go:embed task_input_pull.py
var taskInputPython []byte

// One bounded Range per request. Re-resolve ownership, host identity, release
// mask and deadline on every range, including retries. No URL in argv or logs.
func (h *ECSRentalHandler) pullTaskInput(ctx context.Context, z *zosUploadStorage, uid int64, key string, q taskInputRequest, m taskInputManifest, reply map[string]any) error {
	r, err := h.store.GetECSRental(ctx, uid, q.Quote)
	var doc ecsRentalDocument
	if err != nil || r == nil || r.UID != uid || r.ID != q.Quote || r.State != store.ECSRentalActive || json.Unmarshal(r.Document, &doc) != nil {
		return errTaskInput
	}
	_, machine, host, secret, reason := h.rentalTarget(*r, doc, q.Machine, time.Now())
	if reason != "" || machine.HostKey == "" {
		return errTaskInput
	}
	ttl := min(3*time.Minute, time.Until(machine.HardDeadline), time.Until(m.Expires))
	if ttl < time.Second {
		return errTaskInput
	}
	start := int64(q.Part-1) * taskInputPart
	end := start + m.length(q.Part) - 1
	span := fmt.Sprintf("bytes=%d-%d", start, end)
	u, err := z.ecsSigner(h.internalZOS(machine)).PresignHeader(ctx, http.MethodGet, z.bucket, key, ttl, nil, http.Header{"Range": {span}})
	if err != nil || u.Scheme != "https" || u.Query().Get("X-Amz-SignedHeaders") != "host;range" {
		return errTaskInput
	}
	var hashes []string
	if q.Part == len(m.Digests) {
		for _, d := range m.Digests {
			hashes = append(hashes, d[32:])
		}
	}
	budget := min(60, max(0, int(ttl/time.Second)-10))
	stdin, err := json.Marshal([]any{taskInputDir, q.ID, m.Size, start, end, m.Digests[q.Part-1][32:], u.String(), taskInputPart, hashes, budget})
	if err != nil {
		return errTaskInput
	}
	cmd := "python3 -ISB -X utf8 -c 'import base64;exec(base64.b64decode(\"" + base64.StdEncoding.EncodeToString(taskInputPython) + "\"))'"
	runner := h.commandRunner
	if runner == nil {
		runner = runBoundedSSHCommand
	}
	out, err := runner(ctx, host, secret.Password, machine.HostKey, cmd, rentalCommandOptions{Stdin: stdin, Timeout: ttl, MaxStdout: 128, MaxStderr: 256})
	if err != nil || out.Truncated || out.ExitCode != 0 {
		return errTaskInput
	}
	reply["lease_remaining_seconds"] = max(0, int(time.Until(machine.DueAt)/time.Second))
	return taskPullReceipt(strings.TrimSpace(out.Stdout), q, m, reply)
}

func taskPullReceipt(receipt string, q taskInputRequest, m taskInputManifest, reply map[string]any) error {
	last := q.Part == len(m.Digests)
	if receipt == m.Digests[q.Part-1][32:] {
		if last {
			reply["path"] = taskInputDir + "/" + q.ID
		}
		return nil
	}
	kind, value, ok := strings.Cut(receipt, " ")
	n, err := strconv.Atoi(value)
	if !last || !ok || err != nil || n < 1 || n > q.Part || strconv.Itoa(n) != value {
		return errTaskInput
	}
	switch {
	case kind == "verify" && n < q.Part:
		reply["verified_parts"] = n
	case kind == "repair":
		reply["repair_part"] = n
	default:
		return errTaskInput
	}
	return nil
}
