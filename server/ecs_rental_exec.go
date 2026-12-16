package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"net"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/store"
	"golang.org/x/crypto/ssh"
)

// A private-only rental has no public address, so the renter cannot reach it
// directly. The actions below run work for the agent over the same operator
// bastion chain the delivery probe already uses, which keeps the credentials
// inside the platform and works from the agent's own machine.
const (
	rentalExecMaxCommandBytes = 8 << 10
	rentalExecMaxStdoutBytes  = 16 << 10
	rentalExecMaxStderrBytes  = 8 << 10
	rentalExecDefaultTimeout  = 30 * time.Second
	rentalExecMaxTimeout      = 2 * time.Minute

	// A single exec carries at most this much standard input, which is also the
	// largest file put_file writes in one call.
	rentalExecMaxStdinBytes = 4 << 20
	// get_file reads at most this much decoded content in one call.
	rentalFileMaxGetBytes  = 1 << 20
	rentalFileDefaultBytes = 256 << 10
	rentalFileMaxPathBytes = 512
)

// rentalCommandResult is one finished command. A non-zero ExitCode is a
// normal outcome; Category is only set when the run could not complete.
type rentalCommandResult struct {
	ExitCode  int
	Stdout    string
	Stderr    string
	Truncated bool
	Category  string
}

// rentalCommandOptions bounds one run. Stdin is optional; the caller decides
// how much output is worth keeping.
type rentalCommandOptions struct {
	Timeout   time.Duration
	Stdin     []byte
	MaxStdout int
	MaxStderr int
}

// rentalCommandRunner is a field on the handler so tests can exercise the
// selection, limits and reporting without a live bastion chain.
type rentalCommandRunner func(ctx context.Context, ip, password, fingerprint, command string, opts rentalCommandOptions) (rentalCommandResult, error)

// rentalExecMachine resolves which machine an action targets.
func rentalExecMachine(doc ecsRentalDocument, index *int) (int, bool) {
	if index != nil {
		if *index < 0 || *index >= len(doc.Machines) {
			return 0, false
		}
		return *index, true
	}
	if len(doc.Machines) == 1 {
		return 0, true
	}
	return 0, false
}

// rentalTarget resolves a usable machine for an agent action.
func (h *ECSRentalHandler) rentalTarget(r store.ECSRental, doc ecsRentalDocument, index *int, now time.Time) (int, ecsRentalMachine, string, ecsMachineSecret, string) {
	i, ok := rentalExecMachine(doc, index)
	if !ok {
		return 0, ecsRentalMachine{}, "", ecsMachineSecret{}, "invalid_compute_rental: 需要用 machine_index 指定机器（多台机器时必填，从 0 开始）"
	}
	m := doc.Machines[i]
	if !m.Delivered || m.State != "ready" || !now.Before(m.HardDeadline) || r.ReleaseMask&(1<<i) != 0 {
		return 0, m, "", ecsMachineSecret{}, "compute_rental_not_ready"
	}
	secret, err := h.machineSecret(r.UID, m)
	if err != nil {
		return 0, m, "", ecsMachineSecret{}, "compute_rental_credentials_unavailable"
	}
	host := m.Cloud.IP
	if m.Cloud.Internal {
		host = m.Cloud.PrivateIP
	}
	if host == "" {
		return 0, m, "", ecsMachineSecret{}, "compute_rental_not_ready"
	}
	return i, m, host, secret, ""
}

func rentalTimeout(seconds int) time.Duration {
	timeout := time.Duration(seconds) * time.Second
	if seconds <= 0 {
		timeout = rentalExecDefaultTimeout
	}
	if timeout > rentalExecMaxTimeout {
		timeout = rentalExecMaxTimeout
	}
	return timeout
}

// rentalShellPath accepts a conservative path alphabet and quotes it, so a
// caller can never append shell syntax through a file name.
func rentalShellPath(path string) (string, error) {
	if path == "" || len(path) > rentalFileMaxPathBytes || !strings.HasPrefix(path, "/") {
		return "", errors.New("invalid path")
	}
	for _, char := range path {
		switch {
		case char >= 'a' && char <= 'z', char >= 'A' && char <= 'Z', char >= '0' && char <= '9':
		case char == '/', char == '.', char == '_', char == '-', char == '+', char == '@', char == '~':
		default:
			return "", errors.New("invalid path")
		}
	}
	if strings.Contains(path, "..") || strings.Contains(path, "//") {
		return "", errors.New("invalid path")
	}
	return "'" + path + "'", nil
}

func (h *ECSRentalHandler) execCommand(ctx context.Context, r store.ECSRental, doc ecsRentalDocument, args ecsRentalArgs, now time.Time) (*mcp.CallToolResult, any, error) {
	command := strings.TrimSpace(args.Command)
	if command == "" || len(command) > rentalExecMaxCommandBytes {
		return serviceToolError("invalid_compute_rental: exec 的 command 不能为空，且最多 8192 字节"), nil, nil
	}
	stdin, err := rentalStdin(args.StdinBase64)
	if err != nil {
		return serviceToolError("invalid_compute_rental: stdin_base64 不是合法的 base64，或超过 4MB"), nil, nil
	}
	index, m, host, secret, failure := h.rentalTarget(r, doc, args.MachineIndex, now)
	if failure != "" {
		return serviceToolError(failure), nil, nil
	}
	runner := h.commandRunner
	if runner == nil {
		runner = runRentalSSHCommand
	}
	started := time.Now()
	result, err := runner(ctx, host, secret.Password, m.HostKey, command, rentalCommandOptions{
		Timeout: rentalTimeout(args.TimeoutSeconds), Stdin: stdin,
		MaxStdout: rentalExecMaxStdoutBytes, MaxStderr: rentalExecMaxStderrBytes,
	})
	elapsed := time.Since(started).Milliseconds()
	if err != nil {
		// Category keeps runs comparable without recording addresses or output.
		log.Printf("ECS rental exec failed: quote_id=%s machine_index=%d category=%s elapsed_ms=%d", r.ID, index, firstNonEmpty(result.Category, "unknown"), elapsed)
		return serviceToolError("compute_rental_exec_failed: " + firstNonEmpty(result.Category, "unknown")), nil, nil
	}
	log.Printf("ECS rental exec: quote_id=%s machine_index=%d exit=%d stdin_bytes=%d stdout_bytes=%d elapsed_ms=%d", r.ID, index, result.ExitCode, len(stdin), len(result.Stdout), elapsed)
	view := map[string]any{
		"mode": "ecs", "machine_index": index, "exit_code": result.ExitCode,
		"stdout": result.Stdout, "stderr": result.Stderr, "output_truncated": result.Truncated,
		"elapsed_ms": elapsed, "hard_deadline": m.HardDeadline,
	}
	message := fmt.Sprintf("命令已在第 %d 台云主机执行，退出码 %d。", index+1, result.ExitCode)
	if result.Truncated {
		message += "输出超过上限，已截断。"
	}
	message += "本次同步 exec 不自动归档文件。已有结果可用 get_file 取回小文件，或用托管 exec（command=\"true\"，result_files / result_dirs 指定已有绝对路径）补归档，勿重跑原命令。" +
		"生成文件或分析报告时，即使是短命令也优先用 background=true 和唯一 job_id，输出写入 $CATS_OUTPUT_DIR，用 list_artifacts 确认归档后再 release。"
	return computeTaskResult(view, message)
}

func rentalStdin(encoded string) ([]byte, error) {
	if strings.TrimSpace(encoded) == "" {
		return nil, nil
	}
	decoded, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, err
	}
	if len(decoded) > rentalExecMaxStdinBytes {
		return nil, errors.New("stdin too large")
	}
	return decoded, nil
}

func (h *ECSRentalHandler) putFileCommand(ctx context.Context, r store.ECSRental, doc ecsRentalDocument, args ecsRentalArgs, now time.Time) (*mcp.CallToolResult, any, error) {
	quoted, err := rentalShellPath(strings.TrimSpace(args.Path))
	if err != nil {
		return serviceToolError("invalid_compute_rental: path 必须是绝对路径，只允许字母、数字、/ . _ - + @ ~，且不含 .. 和 //"), nil, nil
	}
	if strings.TrimSpace(args.ContentBase64) == "" {
		return serviceToolError("invalid_compute_rental: put_file 需要 content_base64"), nil, nil
	}
	content, err := base64.StdEncoding.DecodeString(strings.TrimSpace(args.ContentBase64))
	if err != nil {
		return serviceToolError("invalid_compute_rental: content_base64 不是合法的 base64"), nil, nil
	}
	if len(content) > rentalExecMaxStdinBytes {
		return serviceToolError("invalid_compute_rental: 单次写入最多 4MB，更大的文件请分块追加或在机器上下载"), nil, nil
	}
	index, m, host, secret, failure := h.rentalTarget(r, doc, args.MachineIndex, now)
	if failure != "" {
		return serviceToolError(failure), nil, nil
	}
	runner := h.commandRunner
	if runner == nil {
		runner = runRentalSSHCommand
	}
	// wc confirms the bytes that actually landed, so a truncated upload is
	// reported instead of silently leaving a partial file.
	command := fmt.Sprintf("mkdir -p -- \"$(dirname -- %s)\" && cat > %s && wc -c < %s", quoted, quoted, quoted)
	started := time.Now()
	result, err := runner(ctx, host, secret.Password, m.HostKey, command, rentalCommandOptions{
		Timeout: rentalTimeout(args.TimeoutSeconds), Stdin: content,
		MaxStdout: 64, MaxStderr: 4 << 10,
	})
	elapsed := time.Since(started).Milliseconds()
	if err != nil {
		log.Printf("ECS rental put_file failed: quote_id=%s machine_index=%d category=%s elapsed_ms=%d", r.ID, index, firstNonEmpty(result.Category, "unknown"), elapsed)
		return serviceToolError("compute_rental_exec_failed: " + firstNonEmpty(result.Category, "unknown")), nil, nil
	}
	if result.ExitCode != 0 {
		return serviceToolError(fmt.Sprintf("compute_rental_file_failed: exit=%d %s", result.ExitCode, strings.TrimSpace(result.Stderr))), nil, nil
	}
	written, convErr := strconv.Atoi(strings.TrimSpace(result.Stdout))
	if convErr != nil || written != len(content) {
		return serviceToolError("compute_rental_file_failed: 写入字节数与发送内容不一致"), nil, nil
	}
	log.Printf("ECS rental put_file: quote_id=%s machine_index=%d bytes=%d elapsed_ms=%d", r.ID, index, written, elapsed)
	return computeTaskResult(map[string]any{
		"mode": "ecs", "machine_index": index, "path": strings.TrimSpace(args.Path), "bytes": written,
		"elapsed_ms": elapsed, "hard_deadline": m.HardDeadline,
	}, fmt.Sprintf("已写入第 %d 台云主机：%d 字节。", index+1, written))
}

func (h *ECSRentalHandler) getFileCommand(ctx context.Context, r store.ECSRental, doc ecsRentalDocument, args ecsRentalArgs, now time.Time) (*mcp.CallToolResult, any, error) {
	path := strings.TrimSpace(args.Path)
	quoted, err := rentalShellPath(path)
	if err != nil {
		return serviceToolError("invalid_compute_rental: path 必须是绝对路径，只允许字母、数字、/ . _ - + @ ~，且不含 .. 和 //"), nil, nil
	}
	limit := args.MaxBytes
	if limit <= 0 {
		limit = rentalFileDefaultBytes
	}
	if limit > rentalFileMaxGetBytes {
		limit = rentalFileMaxGetBytes
	}
	index, m, host, secret, failure := h.rentalTarget(r, doc, args.MachineIndex, now)
	if failure != "" {
		return serviceToolError(failure), nil, nil
	}
	runner := h.commandRunner
	if runner == nil {
		runner = runRentalSSHCommand
	}
	// base64 keeps binary content intact; the reader below is sized for the
	// encoded form of the requested range.
	command := fmt.Sprintf("head -c %d -- %s | base64 -w0", limit, quoted)
	started := time.Now()
	result, err := runner(ctx, host, secret.Password, m.HostKey, command, rentalCommandOptions{
		Timeout: rentalTimeout(args.TimeoutSeconds),
		// Encoded output is 4/3 of the content plus padding.
		MaxStdout: limit*4/3 + 8, MaxStderr: 4 << 10,
	})
	elapsed := time.Since(started).Milliseconds()
	if err != nil {
		log.Printf("ECS rental get_file failed: quote_id=%s machine_index=%d category=%s elapsed_ms=%d", r.ID, index, firstNonEmpty(result.Category, "unknown"), elapsed)
		return serviceToolError("compute_rental_exec_failed: " + firstNonEmpty(result.Category, "unknown")), nil, nil
	}
	if result.ExitCode != 0 {
		return serviceToolError(fmt.Sprintf("compute_rental_file_failed: exit=%d %s", result.ExitCode, strings.TrimSpace(result.Stderr))), nil, nil
	}
	if result.Truncated {
		return serviceToolError("compute_rental_file_failed: 文件接近上限，请用更小的 max_bytes 分段读取"), nil, nil
	}
	encoded := strings.TrimSpace(result.Stdout)
	content, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return serviceToolError("compute_rental_file_failed: 机器返回的内容不是合法 base64"), nil, nil
	}
	log.Printf("ECS rental get_file: quote_id=%s machine_index=%d bytes=%d elapsed_ms=%d", r.ID, index, len(content), elapsed)
	return computeTaskResult(map[string]any{
		"mode": "ecs", "machine_index": index, "path": path, "bytes": len(content),
		"content_base64": encoded, "truncated": len(content) >= limit,
		"elapsed_ms": elapsed, "hard_deadline": m.HardDeadline,
	}, fmt.Sprintf("已读取第 %d 台云主机的 %s：%d 字节%s。", index+1, path, len(content), map[bool]string{true: "（已达上限，可能还有后续内容）", false: ""}[len(content) >= limit]))
}

// rentalLimitBuffer keeps a bounded prefix of a command's output.
type rentalLimitBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (w *rentalLimitBuffer) Write(p []byte) (int, error) {
	room := w.limit - w.buf.Len()
	if room <= 0 {
		w.truncated = true
		return len(p), nil
	}
	if len(p) > room {
		w.buf.Write(p[:room])
		w.truncated = true
		return len(p), nil
	}
	w.buf.Write(p)
	return len(p), nil
}

func (w *rentalLimitBuffer) String() string { return w.buf.String() }

func runRentalSSHCommand(ctx context.Context, ip, password, fingerprint, command string, opts rentalCommandOptions) (rentalCommandResult, error) {
	timeout := opts.Timeout
	if timeout <= 0 || timeout > rentalExecMaxTimeout {
		timeout = rentalExecMaxTimeout
	}
	opts.Timeout = timeout
	return runBoundedSSHCommand(ctx, ip, password, fingerprint, command, opts)
}

// Callers must choose a fixed budget. User commands always go through
// runRentalSSHCommand; only the internal manifest may need more time.
func runBoundedSSHCommand(ctx context.Context, ip, password, fingerprint, command string, opts rentalCommandOptions) (rentalCommandResult, error) {
	result := rentalCommandResult{}
	runCtx, cancel := context.WithTimeout(ctx, opts.Timeout)
	defer cancel()
	tunnel, err := dialRentalSSH(runCtx, ip, password, fingerprint)
	if err != nil {
		result.Category = rentalSSHProbeCategory(err)
		return result, err
	}
	defer tunnel.Close()
	session, err := tunnel.target.NewSession()
	if err != nil {
		result.Category = rentalSSHProbeCategory(err)
		return result, err
	}
	defer session.Close()
	stdout := &rentalLimitBuffer{limit: opts.MaxStdout}
	stderr := &rentalLimitBuffer{limit: opts.MaxStderr}
	session.Stdout, session.Stderr = stdout, stderr
	if len(opts.Stdin) != 0 {
		session.Stdin = bytes.NewReader(opts.Stdin)
	}
	done := make(chan error, 1)
	go func() { done <- session.Run(command) }()
	select {
	case err = <-done:
	case <-runCtx.Done():
		// Closing the tunnel interrupts the running command; the timeout below
		// is the only thing that must not be reported as a shell failure.
		tunnel.Close()
		err = runCtx.Err()
	}
	result.Stdout, result.Stderr = stdout.String(), stderr.String()
	result.Truncated = stdout.truncated || stderr.truncated
	var exit *ssh.ExitError
	switch {
	case err == nil:
		return result, nil
	case errors.As(err, &exit):
		result.ExitCode = exit.ExitStatus()
		return result, nil
	default:
		result.Category = rentalSSHProbeCategory(err)
		return result, err
	}
}

// rentalSSHTunnel keeps the bastion clients alive: the target connection is a
// channel multiplexed through them, so closing a hop would drop the session.
type rentalSSHTunnel struct {
	target *ssh.Client
	hops   []*ssh.Client
}

func (t *rentalSSHTunnel) Close() error {
	if t.target != nil {
		t.target.Close()
	}
	for i := len(t.hops) - 1; i >= 0; i-- {
		t.hops[i].Close()
	}
	return nil
}

func rentalTargetSSHConfig(password, fingerprint string) *ssh.ClientConfig {
	return &ssh.ClientConfig{
		User: "root", Auth: []ssh.AuthMethod{ssh.Password(password)}, HostKeyAlgorithms: []string{ssh.KeyAlgoED25519},
		HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
			if fingerprint == "" || ssh.FingerprintSHA256(key) != fingerprint {
				return errors.New("ECS SSH host key mismatch")
			}
			return nil
		},
	}
}

func dialRentalSSH(ctx context.Context, ip, password, fingerprint string) (*rentalSSHTunnel, error) {
	addr, err := netip.ParseAddr(ip)
	if err != nil || !addr.Is4() || !addr.IsGlobalUnicast() || netip.MustParsePrefix("100.64.0.0/10").Contains(addr) {
		return nil, errors.New("ECS rental address is invalid")
	}
	var hops []rentalSSHHop
	if addr.IsPrivate() {
		hops, err = parseRentalSSHHops(os.Getenv(rentalSSHHopsEnv))
		if err != nil {
			return nil, err
		}
		if len(hops) == 0 {
			return nil, errors.New("ECS private address requires configured SSH hops")
		}
	}
	config := rentalTargetSSHConfig(password, fingerprint)
	endpoint := net.JoinHostPort(ip, "22")
	var dialer net.Dialer
	deadline, _ := ctx.Deadline()
	tunnel := &rentalSSHTunnel{}
	diag := func(conn net.Conn) {
		// The context bounds connection setup; the session has its own timeout.
		if !deadline.IsZero() {
			_ = conn.SetDeadline(deadline)
		}
	}
	clear := func(conn net.Conn) {
		if !deadline.IsZero() {
			_ = conn.SetDeadline(time.Time{})
		}
	}
	connect := func(conn net.Conn, name string, cfg *ssh.ClientConfig) (*ssh.Client, error) {
		sshConn, channels, requests, err := ssh.NewClientConn(conn, name, cfg)
		if err != nil {
			return nil, err
		}
		clear(conn)
		return ssh.NewClient(sshConn, channels, requests), nil
	}

	if len(hops) == 0 {
		conn, err := dialer.DialContext(ctx, "tcp", endpoint)
		if err != nil {
			return nil, err
		}
		diag(conn)
		target, err := connect(conn, endpoint, config)
		if err != nil {
			conn.Close()
			return nil, err
		}
		tunnel.target = target
		return tunnel, nil
	}

	hopConn, err := dialer.DialContext(ctx, "tcp", hops[0].Addr)
	if err != nil {
		return nil, err
	}
	diag(hopConn)
	first, err := connect(hopConn, hops[0].Addr, rentalSSHHopConfig(hops[0]))
	if err != nil {
		hopConn.Close()
		return nil, err
	}
	tunnel.hops = append(tunnel.hops, first)
	for _, hop := range hops[1:] {
		next, err := tunnel.hops[len(tunnel.hops)-1].Dial("tcp", hop.Addr)
		if err != nil {
			tunnel.Close()
			return nil, err
		}
		diag(next)
		client, err := connect(next, hop.Addr, rentalSSHHopConfig(hop))
		if err != nil {
			next.Close()
			tunnel.Close()
			return nil, err
		}
		tunnel.hops = append(tunnel.hops, client)
	}
	targetConn, err := tunnel.hops[len(tunnel.hops)-1].Dial("tcp", endpoint)
	if err != nil {
		tunnel.Close()
		return nil, err
	}
	diag(targetConn)
	target, err := connect(targetConn, endpoint, config)
	if err != nil {
		targetConn.Close()
		tunnel.Close()
		return nil, err
	}
	tunnel.target = target
	return tunnel, nil
}
