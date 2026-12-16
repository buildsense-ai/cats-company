package server

import (
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
)

const taskInputDir = "/root/cats-inputs"

//go:embed task_input_pull.py
var taskInputPython []byte

// One bounded Range per request. Re-resolve ownership, host identity, release
// mask and deadline on every range, including retries. No URL in argv or logs.
func (h *ECSRentalHandler) pullTaskInput(ctx context.Context, z *zosUploadStorage, uid int64, key string, q taskInputRequest, m taskInputManifest) error {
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
	stdin, err := json.Marshal([]any{taskInputDir, q.ID, m.Size, start, end, m.Digests[q.Part-1][32:], u.String()})
	if err != nil {
		return errTaskInput
	}
	cmd := "python3 -ISB -X utf8 -c 'import base64;exec(base64.b64decode(\"" + base64.StdEncoding.EncodeToString(taskInputPython) + "\"))'"
	runner := h.commandRunner
	if runner == nil {
		runner = runBoundedSSHCommand
	}
	out, err := runner(ctx, host, secret.Password, machine.HostKey, cmd, rentalCommandOptions{Stdin: stdin, Timeout: ttl, MaxStdout: 128, MaxStderr: 256})
	if err != nil || out.Truncated || out.ExitCode != 0 || strings.TrimSpace(out.Stdout) != m.Digests[q.Part-1][32:] {
		return errTaskInput
	}
	return nil
}
