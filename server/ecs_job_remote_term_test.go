package server

import (
	"testing"
	"time"
)

func TestJobRemoteTerm(t *testing.T) {
	// Deliberately far from the guest's wall clock. Only due differences matter.
	due := time.Date(2001, 1, 1, 0, 0, 0, 0, time.UTC)
	probe := func(s remoteTestShell, rev int64, change time.Duration) {
		s.t.Helper()
		raw := s.must(jobTermProbeScript(remoteTestKey, rev, due.Add(change)))
		if state, _, _, _, err := parseJobProbe(raw); err != nil || state != "running" {
			s.t.Fatalf("term %d: %q %v", rev, raw, err)
		}
	}
	t.Run("extend_once", func(t *testing.T) {
		s := newRemoteTestShell(t)
		launch := jobLaunchTermScript(remoteTestKey, `echo x >> "$HOME/count"; sleep 2.5; echo done`, 2*time.Second, 0, 0, due)
		s.must(launch)
		probe(s, 2, 4*time.Second)
		probe(s, 1, -time.Minute) // out of order
		probe(s, 2, -time.Minute) // same generation cannot replace an accepted term
		s.must(launch)
		if out, _ := s.wait("completed", 0); out != "done\n" {
			t.Fatalf("output %q", out)
		}
		s.must(launch)
		if got := s.must("cat count"); got != "x\n" {
			t.Fatalf("replayed: %q", got)
		}
	})
	t.Run("shorten_closed_pipes_kills_group", func(t *testing.T) {
		s := newRemoteTestShell(t)
		s.must(jobLaunchTermScript(remoteTestKey, `exec >&- 2>&-
(trap '' TERM; sleep 2.8; touch "$HOME/leak") &
sleep 0.5; touch "$HOME/started"; wait`, 8*time.Second, 0, 3, due))
		probe(s, 4, -6*time.Second)
		probe(s, 3, time.Hour)
		s.wait("timeout", 124)
		time.Sleep(time.Second)
		s.must("test -e started && test ! -e leak")
	})
	t.Run("original_explicit_cap", func(t *testing.T) {
		s := newRemoteTestShell(t)
		s.must(jobLaunchTermScript(remoteTestKey, `sleep 2.3; echo renewed; sleep 1.7`, 2*time.Second, 3, 0, due))
		probe(s, 1, time.Hour)
		time.Sleep(1500 * time.Millisecond)
		probe(s, 2, 2*time.Hour)
		if out, _ := s.wait("timeout", 124); out != "renewed\n" {
			t.Fatalf("expected extension up to original user timeout, got %q", out)
		}
	})
	t.Run("disconnect_after_extension", func(t *testing.T) {
		s := newRemoteTestShell(t)
		s.must(jobLaunchTermScript(remoteTestKey, `sleep 2.3; echo renewed; sleep 1.7`, 2*time.Second, 0, 1, due))
		probe(s, 2, time.Second)
		// No probes until the last accepted deadline has passed.
		time.Sleep(3300 * time.Millisecond)
		if out, _ := s.wait("timeout", 124); out != "renewed\n" {
			t.Fatalf("last known term not respected: %q", out)
		}
	})
	t.Run("old_supervisor", func(t *testing.T) {
		s := newRemoteTestShell(t)
		root := ".cats-jobs/" + remoteTestKey
		// A pre-upgrade supervisor holds the directory lock but has no socket.
		raw := s.must("set -e\nmkdir -p " + root + "\ntouch " + root + "/claimed\nflock -x " + root + " sh -s <<'OLD'\n" + jobTermProbeScript(remoteTestKey, 1, due) + "OLD\n")
		if raw != "running -1  \n" {
			t.Fatalf("legacy probe: %q", raw)
		}
	})
}
