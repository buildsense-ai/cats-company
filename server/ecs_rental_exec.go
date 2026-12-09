package server

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/netip"
	"os"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/store"
	"golang.org/x/crypto/ssh"
)

// A private-only rental has no public address, so the renter cannot reach it
// directly. exec runs one non-interactive command for the agent over the same
// operator bastion chain the delivery probe already uses, which keeps the
// credentials inside the platform and works from the agent's own machine.
const (
	rentalExecMaxCommandBytes = 8 << 10
	rentalExecMaxStdoutBytes  = 16 << 10
	rentalExecMaxStderrBytes  = 8 << 10
	rentalExecDefaultTimeout  = 30 * time.Second
	rentalExecMaxTimeout      = 2 * time.Minute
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

// rentalCommandRunner is a field on the handler so tests can exercise the
// selection, limits and reporting without a live bastion chain.
type rentalCommandRunner func(ctx context.Context, ip, password, fingerprint, command string, timeout time.Duration) (rentalCommandResult, error)

// rentalExecMachine resolves which machine an exec call targets.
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

func (h *ECSRentalHandler) execCommand(ctx context.Context, r store.ECSRental, doc ecsRentalDocument, args ecsRentalArgs, now time.Time) (*mcp.CallToolResult, any, error) {
	command := strings.TrimSpace(args.Command)
	if command == "" || len(command) > rentalExecMaxCommandBytes {
		return serviceToolError("invalid_compute_rental: exec 的 command 不能为空，且最多 8192 字节"), nil, nil
	}
	index, ok := rentalExecMachine(doc, args.MachineIndex)
	if !ok {
		return serviceToolError("invalid_compute_rental: exec 需要用 machine_index 指定机器（多台机器时必填，从 0 开始）"), nil, nil
	}
	m := doc.Machines[index]
	if !m.Delivered || m.State != "ready" || !now.Before(m.HardDeadline) || r.ReleaseMask&(1<<index) != 0 {
		return serviceToolError("compute_rental_not_ready"), nil, nil
	}
	secret, err := h.machineSecret(r.UID, m)
	if err != nil {
		return serviceToolError("compute_rental_credentials_unavailable"), nil, nil
	}
	host := m.Cloud.IP
	if m.Cloud.Internal {
		host = m.Cloud.PrivateIP
	}
	if host == "" {
		return serviceToolError("compute_rental_not_ready"), nil, nil
	}
	timeout := time.Duration(args.TimeoutSeconds) * time.Second
	if args.TimeoutSeconds <= 0 {
		timeout = rentalExecDefaultTimeout
	}
	if timeout > rentalExecMaxTimeout {
		timeout = rentalExecMaxTimeout
	}
	runner := h.commandRunner
	if runner == nil {
		runner = runRentalSSHCommand
	}
	started := time.Now()
	result, err := runner(ctx, host, secret.Password, m.HostKey, command, timeout)
	elapsed := time.Since(started).Milliseconds()
	if err != nil {
		// Category keeps runs comparable without recording addresses or output.
		log.Printf("ECS rental exec failed: quote_id=%s machine_index=%d category=%s elapsed_ms=%d", r.ID, index, firstNonEmpty(result.Category, "unknown"), elapsed)
		return serviceToolError("compute_rental_exec_failed: " + firstNonEmpty(result.Category, "unknown")), nil, nil
	}
	log.Printf("ECS rental exec: quote_id=%s machine_index=%d exit=%d stdout_bytes=%d elapsed_ms=%d", r.ID, index, result.ExitCode, len(result.Stdout), elapsed)
	view := map[string]any{
		"mode": "ecs", "machine_index": index, "exit_code": result.ExitCode,
		"stdout": result.Stdout, "stderr": result.Stderr, "output_truncated": result.Truncated,
		"elapsed_ms": elapsed, "hard_deadline": m.HardDeadline,
	}
	message := fmt.Sprintf("命令已在第 %d 台云主机执行，退出码 %d。", index+1, result.ExitCode)
	if result.Truncated {
		message += "输出超过上限，已截断。"
	}
	return computeTaskResult(view, message)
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

func runRentalSSHCommand(ctx context.Context, ip, password, fingerprint, command string, timeout time.Duration) (rentalCommandResult, error) {
	result := rentalCommandResult{}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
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
	stdout := &rentalLimitBuffer{limit: rentalExecMaxStdoutBytes}
	stderr := &rentalLimitBuffer{limit: rentalExecMaxStderrBytes}
	session.Stdout, session.Stderr = stdout, stderr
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
	hops, err := parseRentalSSHHops(os.Getenv(rentalSSHHopsEnv))
	if err != nil {
		return nil, err
	}
	if addr.IsPrivate() && len(hops) == 0 {
		return nil, errors.New("ECS private address requires configured SSH hops")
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
