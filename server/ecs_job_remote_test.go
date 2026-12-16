package server

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"os/exec"
	"runtime"
	"strings"
	"testing"
	"time"
)

const remoteTestKey = "0123456789abcdef0123456789abcdef"

func TestJobRemoteParsers(t *testing.T) {
	for _, s := range []string{"", "unknown 0  \n", "completed 0  ", "completed 1  \n", "failed 0  \n",
		"timeout 0  \n", "completed 0 ? \n", "completed 0  \n\n", "completed 0 " + strings.Repeat("A", 6000) + " \n"} {
		if state, _, _, _, err := parseJobProbe(s); err == nil || state == "completed" {
			t.Errorf("accepted invalid probe: %.50q", s)
		}
	}
	record := func(size int64, p string) string {
		return fmt.Sprintf("%d %064x %s\n", size, 1, base64.StdEncoding.EncodeToString([]byte(p)))
	}
	one := record(0, "/one")
	for _, s := range []string{"", "0", "1\n", "2\n" + one, "2\n" + one + one, "1\n0 bad L2E=\n",
		"1\n" + record(0, "relative"), "1\n" + record(-1, "/a"), "1\n" + record(jobRemoteFileMax+1, "/a"),
		"3\n" + record(jobRemoteFileMax, "/a") + record(jobRemoteFileMax, "/b") + record(1, "/c")} {
		if files, err := parseJobManifest(s); err == nil || len(files) != 0 {
			t.Errorf("accepted invalid manifest: %.50q", s)
		}
	}
	if files, err := parseJobManifest("0\n"); err != nil || len(files) != 0 {
		t.Fatal("empty manifest", err)
	}
	for _, key := range []string{"", remoteTestKey + "0", strings.ToUpper(remoteTestKey), "../../tmp"} {
		if jobLaunchScript(key, "true", 1) != "exit 2" || jobProbeScript(key) != "exit 2" || jobManifestScript(key, nil, nil) != "exit 2" {
			t.Fatal("invalid key accepted")
		}
	}
}

// Each exec has new pipes and a fresh shell, as with separate SSH sessions.
// Keep HOME private even on WSL; Go removes the entire fixture after the test.
type remoteTestShell struct {
	t    *testing.T
	dir  string
	home string
}

func newRemoteTestShell(t *testing.T) remoteTestShell {
	t.Helper()
	s := remoteTestShell{t: t, dir: t.TempDir()}
	if runtime.GOOS != "linux" && runtime.GOOS != "windows" {
		t.Skip("requires Linux or WSL")
	}
	if _, err := s.run("python3 -ISB -c 'import fcntl, os; assert os.O_PATH'"); err != nil {
		t.Skipf("requires Linux Python 3: %v", err)
	}
	s.home = strings.TrimSuffix(s.must("pwd -P"), "\n")
	return s
}

func (s remoteTestShell) run(script string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "sh", "-s")
	if runtime.GOOS == "windows" {
		cmd = exec.CommandContext(ctx, "wsl.exe", "-e", "sh", "-s")
	}
	cmd.Dir = s.dir
	cmd.Stdin = strings.NewReader("export HOME=\"$(pwd -P)\"\n" + script + "\n")
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if e, ok := err.(*exec.ExitError); ok {
		err = fmt.Errorf("%w: %s", e, e.Stderr)
	}
	return string(out), err
}

func (s remoteTestShell) must(script string) string {
	s.t.Helper()
	out, err := s.run(script)
	if err != nil {
		s.t.Fatal(err)
	}
	return out
}

func (s remoteTestShell) reject(script string) {
	s.t.Helper()
	if out, err := s.run(script); err == nil || out != "" {
		s.t.Fatalf("wanted failure without partial output, got %.60q %v", out, err)
	}
}

func (s remoteTestShell) wait(want string, code int) (string, string) {
	s.t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for {
		state, exit, out, tail, err := parseJobProbe(s.must(jobProbeScript(remoteTestKey)))
		if err == nil && state == want && exit == code {
			return out, tail
		}
		if err != nil || state != "running" || time.Now().After(deadline) {
			s.t.Fatalf("wanted %s %d, got %s %d %.100q %v", want, code, state, exit, tail, err)
		}
		time.Sleep(80 * time.Millisecond)
	}
}

func TestJobRemoteDetachedOnce(t *testing.T) {
	s := newRemoteTestShell(t)
	s.wait("missing", -1)
	launch := jobLaunchScript(remoteTestKey, `set -eu
[ "$PWD" = "$CATS_WORKDIR" ]
printf x >> "$HOME/count"
while [ ! -e "$HOME/go" ]; do sleep 0.05; done
head -c 100000 /dev/zero
head -c 100000 /dev/zero >&2
printf '%s' "it's done"
printf '\377err' >&2`, 15)
	done := make(chan error, 4)
	for i := 0; i < cap(done); i++ {
		go func() { _, err := s.run(launch); done <- err }()
	}
	for i := 0; i < cap(done); i++ {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	s.wait("running", -1)
	s.must("touch go")
	out, tail := s.wait("completed", 0)
	if len(out) != jobRemoteTailBytes || len(tail) != jobRemoteTailBytes || !strings.HasSuffix(out, "it's done") || !strings.HasSuffix(tail, "\xfferr") {
		t.Fatalf("bad tails: %d %d", len(out), len(tail))
	}
	s.must(launch)
	if got := s.must("cat count"); got != "x" {
		t.Fatalf("ran more than once: %q", got)
	}
	s.must("rm .cats-jobs/" + remoteTestKey + "/status")
	s.wait("lost", -1)
	// After a reboot the last running snapshot can survive without its lock.
	s.must("printf 'running -1  \\n' > .cats-jobs/" + remoteTestKey + "/status")
	s.wait("lost", -1)
}

func TestJobRemoteExitAndTimeout(t *testing.T) {
	s := newRemoteTestShell(t)
	s.must(jobLaunchScript(remoteTestKey, "exit 124", 5))
	s.wait("failed", 124)
	s = newRemoteTestShell(t)
	s.must(jobLaunchScript(remoteTestKey, `(trap '' TERM; sleep 1.5; touch "$HOME/leak") & echo ready; wait`, 1))
	out, _ := s.wait("timeout", 124)
	if out != "ready\n" {
		t.Fatalf("missing output: %q", out)
	}
	time.Sleep(700 * time.Millisecond)
	s.must("test ! -e leak")
}

func TestJobRemoteCollectAndRead(t *testing.T) {
	s := newRemoteTestShell(t)
	s.must(jobLaunchScript(remoteTestKey, `set -eu
mkdir -p "$HOME/more/sub" "$CATS_OUTPUT_DIR/nested"
printf '\000\377abc' > "$CATS_OUTPUT_DIR/nested/auto"
printf xyz > "$HOME/more/sub/data"
printf abc > "$HOME/it's "'$(echo hi)'
ln -s "$HOME/more" "$CATS_OUTPUT_DIR/link"
ln -s "$HOME/more/sub/data" "$CATS_OUTPUT_DIR/filelink"`, 5))
	s.wait("completed", 0)
	quoted := s.home + "/it's $(echo hi)"
	output := s.home + "/.cats-jobs/" + remoteTestKey + "/output"
	sub := s.home + "/more/sub/data"
	raw := s.must(jobManifestScript(remoteTestKey, []string{quoted, sub}, []string{s.home + "/more/"}))
	files, err := parseJobManifest(raw)
	if err != nil || len(files) != 3 {
		t.Fatalf("manifest %q: %v", raw, err)
	}
	want := map[string]string{quoted: "abc", sub: "xyz", output + "/nested/auto": "\x00\xffabc"}
	for _, f := range files {
		data, ok := want[f.Path]
		if !ok || f.Size != int64(len(data)) || f.SHA256 != fmt.Sprintf("%x", sha256.Sum256([]byte(data))) || s.must(jobReadScript(f.Path)) != data {
			t.Fatalf("bad remote file: %+v", f)
		}
	}
	for _, p := range []string{"relative", s.home + "/missing", "/dev/null", output + "/filelink", output + "/link/sub/data"} {
		s.reject(jobManifestScript(remoteTestKey, []string{p}, nil))
		s.reject(jobReadScript(p))
	}
	s.reject(jobManifestScript(remoteTestKey, nil, []string{s.home + "/missing"}))
	s.reject(jobManifestScript(remoteTestKey, nil, []string{output + "/link"}))
}

func TestJobRemoteManifestLimits(t *testing.T) {
	s := newRemoteTestShell(t)
	s.must(jobLaunchScript(remoteTestKey, "true", 5))
	s.wait("completed", 0)
	manifest := jobManifestScript(remoteTestKey, nil, nil)
	setup := "set -eu\ncd .cats-jobs/" + remoteTestKey + "/output\n"
	s.must(setup + fmt.Sprintf("truncate -s %d big", jobRemoteFileMax+1))
	s.reject(manifest)
	s.must(setup + fmt.Sprintf("truncate -s %d big second; truncate -s 1 third", jobRemoteFileMax))
	s.reject(manifest)
	s.must(setup + "rm big second third; touch $(seq 1 32)")
	if files, err := parseJobManifest(s.must(manifest)); err != nil || len(files) != 32 {
		t.Fatalf("at count limit: %v %d", err, len(files))
	}
	s.must(setup + "touch 33")
	s.reject(manifest)
	s.must(setup + `rm 33; d=$(printf '%0200d' 1); mkdir -p "$d/$d"; mv $(seq 1 32) "$d/$d/"`)
	s.reject(manifest)
}
