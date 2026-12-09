package server

import (
	"bytes"
	"context"
	"encoding/base64"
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

func rentalExecTestLease(machines ...ecsRentalMachine) (store.ECSRental, ecsRentalDocument) {
	return store.ECSRental{ID: "ecs_" + strings.Repeat("c", 32), UID: 38, State: store.ECSRentalActive, MachineCount: len(machines)},
		ecsRentalDocument{Machines: machines}
}

func TestECSRentalExecRunsPrivatelyThroughTheBastionChannel(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	machine := ecsRentalMachine{
		Name: "cats-rent-exec-01", State: "ready", Delivered: true, ReadyAt: now.Add(-time.Minute), HardDeadline: now.Add(time.Hour),
		Cloud: ctyunrental.Machine{Internal: true, PrivateIP: "192.168.3.77"},
	}
	if err := h.prepareMachine(38, &machine); err != nil {
		t.Fatal(err)
	}
	var host, command, password, fingerprint string
	var timeout time.Duration
	h.commandRunner = func(_ context.Context, ip, pass, fp, cmd string, limit time.Duration) (rentalCommandResult, error) {
		host, password, fingerprint, command, timeout = ip, pass, fp, cmd, limit
		return rentalCommandResult{Stdout: "hello\n"}, nil
	}
	lease, doc := rentalExecTestLease(machine)

	result, structured, err := h.execCommand(context.Background(), lease, doc, ecsRentalArgs{Action: "exec", Command: "  echo hello  "}, now)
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
	if timeout != rentalExecDefaultTimeout {
		t.Fatalf("default timeout should apply, got %s", timeout)
	}
}

func TestECSRentalExecReportsNonZeroExitAndCapsTimeout(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	machine := ecsRentalMachine{Name: "cats-rent-exec-02", State: "ready", Delivered: true, HardDeadline: now.Add(time.Hour), Cloud: ctyunrental.Machine{IP: "203.0.113.20"}}
	if err := h.prepareMachine(38, &machine); err != nil {
		t.Fatal(err)
	}
	var timeout time.Duration
	h.commandRunner = func(_ context.Context, _, _, _, _ string, limit time.Duration) (rentalCommandResult, error) {
		timeout = limit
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
	if timeout != rentalExecMaxTimeout {
		t.Fatalf("timeout must be capped at %s, got %s", rentalExecMaxTimeout, timeout)
	}
}

func TestECSRentalExecRejectsUnusableTargets(t *testing.T) {
	now := time.Now().UTC()
	h := newRentalExecTestHandler(t)
	ready := ecsRentalMachine{Name: "cats-rent-exec-03", State: "ready", Delivered: true, HardDeadline: now.Add(time.Hour), Cloud: ctyunrental.Machine{IP: "203.0.113.21"}}
	if err := h.prepareMachine(38, &ready); err != nil {
		t.Fatal(err)
	}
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
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			h.commandRunner = func(context.Context, string, string, string, string, time.Duration) (rentalCommandResult, error) {
				called = true
				return rentalCommandResult{}, nil
			}
			result, _, err := h.execCommand(context.Background(), tc.lease, tc.doc, tc.args, now)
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
	machine := ecsRentalMachine{Name: "cats-rent-exec-04", State: "ready", Delivered: true, HardDeadline: now.Add(time.Hour), Cloud: ctyunrental.Machine{IP: "203.0.113.22"}}
	if err := h.prepareMachine(38, &machine); err != nil {
		t.Fatal(err)
	}
	h.commandRunner = func(context.Context, string, string, string, string, time.Duration) (rentalCommandResult, error) {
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
