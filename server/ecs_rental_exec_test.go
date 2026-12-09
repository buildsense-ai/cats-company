package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/openchat/openchat/server/internal/ctyunrental"
	"github.com/openchat/openchat/server/store"
)

func newRentalExecTestHandler(t *testing.T) *ECSRentalHandler {
	t.Helper()
	t.Setenv(botModelEncryptionKeyEnv, base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	codec, err := newBotModelSecretCodecFromEnv()
	if err != nil {
		t.Fatalf("build secret codec: %v", err)
	}
	return &ECSRentalHandler{codec: codec, cfg: ecsRentalConfig{AllAccounts: true}}
}

func rentalExecTestMachine(t *testing.T, h *ECSRentalHandler, name string, now time.Time, internal bool) ecsRentalMachine {
	t.Helper()
	cloud := ctyunrental.Machine{IP: "203.0.113.20"}
	if internal {
		cloud = ctyunrental.Machine{Internal: true, PrivateIP: "192.168.3.77"}
	}
	machine := ecsRentalMachine{Name: name, State: "ready", Delivered: true, ReadyAt: now.Add(-time.Minute), HardDeadline: now.Add(time.Hour), Cloud: cloud}
	if err := h.prepareMachine(38, &machine); err != nil {
		t.Fatal(err)
	}
	return machine
}

func rentalExecTestLease(machines ...ecsRentalMachine) (store.ECSRental, ecsRentalDocument) {
	return store.ECSRental{ID: "ecs_" + strings.Repeat("c", 32), UID: 38, State: store.ECSRentalActive, MachineCount: len(machines)},
		ecsRentalDocument{Machines: machines}
}

func TestECSRentalExecRunsPrivatelyThroughTheBastionChannel(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	machine := rentalExecTestMachine(t, h, "cats-rent-exec-01", now, true)
	var host, command, password, fingerprint string
	var opts rentalCommandOptions
	h.commandRunner = func(_ context.Context, ip, pass, fp, cmd string, options rentalCommandOptions) (rentalCommandResult, error) {
		host, password, fingerprint, command, opts = ip, pass, fp, cmd, options
		return rentalCommandResult{Stdout: "hello\n"}, nil
	}
	lease, doc := rentalExecTestLease(machine)

	result, structured, err := h.execCommand(context.Background(), lease, doc, ecsRentalArgs{
		Action: "exec", Command: "  echo hello  ",
		StdinBase64: base64.StdEncoding.EncodeToString([]byte("payload\n")),
	}, now)
	if err != nil || result == nil || result.IsError {
		t.Fatalf("exec should succeed: %v %+v", err, result)
	}
	view, ok := structured.(map[string]any)
	if !ok || view["stdout"] != "hello\n" || view["exit_code"] != 0 || view["machine_index"] != 0 {
		t.Fatalf("exec view is incomplete: %+v", structured)
	}
	if host != "192.168.3.77" || command != "echo hello" || password == "" || fingerprint == "" {
		t.Fatalf("runner did not receive the private address and credentials: host=%q command=%q", host, command)
	}
	if string(opts.Stdin) != "payload\n" {
		t.Fatalf("stdin was not forwarded: %q", opts.Stdin)
	}
	if opts.Timeout != rentalExecDefaultTimeout || opts.MaxStdout != rentalExecMaxStdoutBytes || opts.MaxStderr != rentalExecMaxStderrBytes {
		t.Fatalf("exec bounds are wrong: %+v", opts)
	}
}

func TestECSRentalExecReportsNonZeroExitAndCapsTimeout(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	machine := rentalExecTestMachine(t, h, "cats-rent-exec-02", now, false)
	var opts rentalCommandOptions
	h.commandRunner = func(_ context.Context, _, _, _, _ string, options rentalCommandOptions) (rentalCommandResult, error) {
		opts = options
		return rentalCommandResult{ExitCode: 3, Stderr: "boom\n"}, nil
	}
	lease, doc := rentalExecTestLease(machine)

	result, structured, err := h.execCommand(context.Background(), lease, doc, ecsRentalArgs{Action: "exec", Command: "false", TimeoutSeconds: 600}, now)
	if err != nil || result == nil || result.IsError {
		t.Fatalf("a non-zero exit code is a normal result: %v %+v", err, result)
	}
	if view := structured.(map[string]any); view["exit_code"] != 3 || view["stderr"] != "boom\n" {
		t.Fatalf("exit code or stderr was lost: %+v", structured)
	}
	if opts.Timeout != rentalExecMaxTimeout {
		t.Fatalf("timeout must be capped at %s, got %s", rentalExecMaxTimeout, opts.Timeout)
	}
}

func TestECSRentalExecRejectsUnusableTargets(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	ready := rentalExecTestMachine(t, h, "cats-rent-exec-03", now, false)
	expired := ready
	expired.HardDeadline = now.Add(-time.Second)
	provisioning := ready
	provisioning.State = "provisioning"
	outOfRange := 5
	leaseID := "ecs_" + strings.Repeat("c", 32)

	cases := []struct {
		name    string
		lease   store.ECSRental
		doc     ecsRentalDocument
		args    ecsRentalArgs
		wantErr string
	}{
		{
			name: "empty command", lease: store.ECSRental{ID: leaseID, UID: 38},
			doc: ecsRentalDocument{Machines: []ecsRentalMachine{ready}}, args: ecsRentalArgs{Command: "   "},
			wantErr: "invalid_compute_rental",
		},
		{
			name: "ambiguous machine", lease: store.ECSRental{ID: leaseID, UID: 38},
			doc: ecsRentalDocument{Machines: []ecsRentalMachine{ready, ready}}, args: ecsRentalArgs{Command: "true"},
			wantErr: "invalid_compute_rental",
		},
		{
			name: "machine index out of range", lease: store.ECSRental{ID: leaseID, UID: 38},
			doc: ecsRentalDocument{Machines: []ecsRentalMachine{ready}}, args: ecsRentalArgs{Command: "true", MachineIndex: &outOfRange},
			wantErr: "invalid_compute_rental",
		},
		{
			name: "not delivered", lease: store.ECSRental{ID: leaseID, UID: 38},
			doc: ecsRentalDocument{Machines: []ecsRentalMachine{provisioning}}, args: ecsRentalArgs{Command: "true"},
			wantErr: "compute_rental_not_ready",
		},
		{
			name: "past hard deadline", lease: store.ECSRental{ID: leaseID, UID: 38},
			doc: ecsRentalDocument{Machines: []ecsRentalMachine{expired}}, args: ecsRentalArgs{Command: "true"},
			wantErr: "compute_rental_not_ready",
		},
		{
			name: "released", lease: store.ECSRental{ID: leaseID, UID: 38, ReleaseMask: 1},
			doc: ecsRentalDocument{Machines: []ecsRentalMachine{ready}}, args: ecsRentalArgs{Command: "true"},
			wantErr: "compute_rental_not_ready",
		},
		{
			name: "unsafe path", lease: store.ECSRental{ID: leaseID, UID: 38},
			doc: ecsRentalDocument{Machines: []ecsRentalMachine{ready}}, args: ecsRentalArgs{Path: "/root/a.txt; rm -rf /", ContentBase64: "eA=="},
			wantErr: "invalid_compute_rental",
		},
		{
			name: "relative path", lease: store.ECSRental{ID: leaseID, UID: 38},
			doc: ecsRentalDocument{Machines: []ecsRentalMachine{ready}}, args: ecsRentalArgs{Path: "a.txt"},
			wantErr: "invalid_compute_rental",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
				called = true
				return rentalCommandResult{}, nil
			}
			var result *mcp.CallToolResult
			var err error
			switch tc.args.Path {
			case "":
				result, _, err = h.execCommand(context.Background(), tc.lease, tc.doc, tc.args, now)
			default:
				if tc.args.ContentBase64 != "" {
					result, _, err = h.putFileCommand(context.Background(), tc.lease, tc.doc, tc.args, now)
				} else {
					result, _, err = h.getFileCommand(context.Background(), tc.lease, tc.doc, tc.args, now)
				}
			}
			if err != nil || result == nil || !result.IsError {
				t.Fatalf("expected a tool error, got %+v %v", result, err)
			}
			text := result.Content[0].(*mcp.TextContent).Text
			if !strings.Contains(text, tc.wantErr) {
				t.Fatalf("error %q does not mention %q", text, tc.wantErr)
			}
			if called {
				t.Fatal("a rejected target must not reach the machine")
			}
		})
	}
}

func TestECSRentalExecSurfacesTheFailureCategory(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	machine := rentalExecTestMachine(t, h, "cats-rent-exec-04", now, false)
	h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
		return rentalCommandResult{Category: "timeout"}, context.DeadlineExceeded
	}
	lease, doc := rentalExecTestLease(machine)

	result, _, err := h.execCommand(context.Background(), lease, doc, ecsRentalArgs{Command: "sleep 300"}, now)
	if err != nil || result == nil || !result.IsError {
		t.Fatalf("a failed run must be reported as a tool error: %+v %v", result, err)
	}
	text := result.Content[0].(*mcp.TextContent).Text
	if !strings.Contains(text, "compute_rental_exec_failed") || !strings.Contains(text, "timeout") {
		t.Fatalf("failure category was lost: %q", text)
	}
}

func TestECSRentalPutFileWritesThroughStdin(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	machine := rentalExecTestMachine(t, h, "cats-rent-exec-05", now, true)
	content := []byte("col1,col2\n1,2\n")
	var command string
	var opts rentalCommandOptions
	h.commandRunner = func(_ context.Context, _, _, _, cmd string, options rentalCommandOptions) (rentalCommandResult, error) {
		command, opts = cmd, options
		return rentalCommandResult{Stdout: strconv.Itoa(len(content)) + "\n"}, nil
	}
	lease, doc := rentalExecTestLease(machine)

	result, structured, err := h.putFileCommand(context.Background(), lease, doc, ecsRentalArgs{
		Path: "/root/work/data.csv", ContentBase64: base64.StdEncoding.EncodeToString(content),
	}, now)
	if err != nil || result == nil || result.IsError {
		t.Fatalf("put_file should succeed: %v %+v", err, result)
	}
	if view := structured.(map[string]any); view["bytes"] != len(content) || view["path"] != "/root/work/data.csv" {
		t.Fatalf("put_file view is wrong: %+v", structured)
	}
	if string(opts.Stdin) != string(content) {
		t.Fatalf("upload payload was not forwarded: %q", opts.Stdin)
	}
	if !strings.Contains(command, "mkdir -p") || !strings.Contains(command, "cat > '/root/work/data.csv'") || !strings.Contains(command, "wc -c < '/root/work/data.csv'") {
		t.Fatalf("upload command is wrong: %q", command)
	}
}

func TestECSRentalPutFileDetectsShortWrites(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	machine := rentalExecTestMachine(t, h, "cats-rent-exec-06", now, false)
	h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
		return rentalCommandResult{Stdout: "3\n"}, nil
	}
	lease, doc := rentalExecTestLease(machine)

	result, _, err := h.putFileCommand(context.Background(), lease, doc, ecsRentalArgs{Path: "/root/data.csv", ContentBase64: "YWJjZGVm"}, now)
	if err != nil || result == nil || !result.IsError {
		t.Fatalf("a short write must fail: %+v %v", result, err)
	}
	if text := result.Content[0].(*mcp.TextContent).Text; !strings.Contains(text, "compute_rental_file_failed") {
		t.Fatalf("unexpected error text: %q", text)
	}
}

func TestECSRentalGetFileReturnsBase64Content(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	machine := rentalExecTestMachine(t, h, "cats-rent-exec-07", now, true)
	payload := []byte("result=ok\n")
	var command string
	var opts rentalCommandOptions
	h.commandRunner = func(_ context.Context, _, _, _, cmd string, options rentalCommandOptions) (rentalCommandResult, error) {
		command, opts = cmd, options
		return rentalCommandResult{Stdout: base64.StdEncoding.EncodeToString(payload)}, nil
	}
	lease, doc := rentalExecTestLease(machine)

	result, structured, err := h.getFileCommand(context.Background(), lease, doc, ecsRentalArgs{Path: "/root/out/result.txt", MaxBytes: 4096}, now)
	if err != nil || result == nil || result.IsError {
		t.Fatalf("get_file should succeed: %v %+v", err, result)
	}
	view := structured.(map[string]any)
	if view["content_base64"] != base64.StdEncoding.EncodeToString(payload) || view["bytes"] != len(payload) || view["truncated"] != false {
		t.Fatalf("get_file view is wrong: %+v", structured)
	}
	if !strings.Contains(command, "head -c 4096 -- '/root/out/result.txt'") {
		t.Fatalf("read command is wrong: %q", command)
	}
	if opts.MaxStdout < len(base64.StdEncoding.EncodeToString(payload)) {
		t.Fatalf("stdout budget is too small for the encoded payload: %d", opts.MaxStdout)
	}
}

func TestECSRentalGetFileRejectsTruncatedReads(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	machine := rentalExecTestMachine(t, h, "cats-rent-exec-08", now, false)
	h.commandRunner = func(context.Context, string, string, string, string, rentalCommandOptions) (rentalCommandResult, error) {
		return rentalCommandResult{Stdout: "YWJj", Truncated: true}, nil
	}
	lease, doc := rentalExecTestLease(machine)

	result, _, err := h.getFileCommand(context.Background(), lease, doc, ecsRentalArgs{Path: "/root/big.bin"}, now)
	if err != nil || result == nil || !result.IsError {
		t.Fatalf("a truncated read must fail instead of returning partial content: %+v %v", result, err)
	}
}

func TestRentalLimitBufferTruncatesWithoutFailingTheRun(t *testing.T) {
	buffer := &rentalLimitBuffer{limit: 4}
	if n, err := buffer.Write([]byte("abcdef")); n != 6 || err != nil {
		t.Fatalf("writer must accept the whole chunk: n=%d err=%v", n, err)
	}
	if buffer.String() != "abcd" || !buffer.truncated {
		t.Fatalf("output was not truncated: %q truncated=%t", buffer.String(), buffer.truncated)
	}
	if _, err := buffer.Write([]byte("x")); err != nil || buffer.String() != "abcd" {
		t.Fatalf("writing past the limit must be a no-op: %q", buffer.String())
	}
}

func TestRentalShellPathRejectsShellSyntax(t *testing.T) {
	for _, path := range []string{"/root/a b.txt", "/root/a;rm", "/root/$(id)", "/root/../etc/passwd", "/root//a", "root/a"} {
		if _, err := rentalShellPath(path); err == nil {
			t.Fatalf("path %q must be rejected", path)
		}
	}
	quoted, err := rentalShellPath("/root/work/data-set_1.csv")
	if err != nil || quoted != "'/root/work/data-set_1.csv'" {
		t.Fatalf("a safe path must be quoted: %q %v", quoted, err)
	}
}

func TestDialRentalSSHRequiresHopsForPrivateAddresses(t *testing.T) {
	t.Setenv(rentalSSHHopsEnv, "")
	if _, err := dialRentalSSH(context.Background(), "192.168.3.77", "secret", "SHA256:test"); err == nil ||
		!strings.Contains(err.Error(), "requires configured SSH hops") {
		t.Fatalf("a private address must not be dialed without a bastion chain: %v", err)
	}
	if _, err := dialRentalSSH(context.Background(), "not-an-address", "secret", "SHA256:test"); err == nil {
		t.Fatal("an invalid address must be rejected")
	}
}
