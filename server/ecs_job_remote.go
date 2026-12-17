package server

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	jobRemoteTailBytes = 4096
	jobRemoteReplyMax  = 16 << 10
	jobRemoteFileMax   = deliveryFileMax
	jobRemoteTotalMax  = 2 * jobRemoteFileMax
	jobRemoteCountMax  = 32
)

var (
	jobRemoteKey    = regexp.MustCompile(`^[0-9a-f]{32}$`)
	jobRemoteDigest = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

type jobRemoteFile struct {
	Path   string
	Size   int64
	SHA256 string
}

// The shell sees only a fixed, quoted here-document and a base64 argument.
// Only the job's own bash -c interprets command text. Use a non-PTY SSH exec.
func jobRemoteScript(body string, args ...any) string {
	data, err := json.Marshal(args)
	if err != nil {
		return "exit 2"
	}
	return "python3 -ISB -X utf8 - '" + base64.StdEncoding.EncodeToString(data) + "' <<'CATS_JOB_PY'\n" +
		`import base64, json, os, stat, sys
args = json.loads(base64.b64decode(sys.argv[1]))
os.umask(0o077)
` + body + "\nCATS_JOB_PY\n"
}

const jobRemoteRoot = `
import fcntl
root = os.path.join(os.path.expanduser('~'), '.cats-jobs', args[0])
output = os.path.join(root, 'output')
work = os.path.join(root, 'work')
`

// A Linux abstract datagram socket lives only as long as the supervisor.
// Scope it to the locked job directory, without exposing the job key. The
// receiver checks kernel credentials since abstract sockets have no file ACL.
const jobRemoteTerm = `
import socket, struct, time
term = struct.Struct('!qqq')  # revision, server due (ns), remote send time (ns)
def term_address(lock):
    st = os.fstat(lock)
    return '\0cats-job-%d-%d-%d' % (os.getuid(), st.st_dev, st.st_ino)
`

func jobLaunchScript(key, command string, seconds int) string {
	return jobLaunchTermScript(key, command, time.Duration(seconds)*time.Second, seconds, 0, time.Unix(0, 0))
}

func jobLaunchTermScript(key, command string, budget time.Duration, timeout int, revision int64, due time.Time) string {
	if !jobRemoteKey.MatchString(key) || budget <= 0 || strings.TrimSpace(command) == "" ||
		!utf8.ValidString(command) || strings.ContainsRune(command, 0) {
		return "exit 2"
	}
	return jobRemoteScript(jobRemoteRoot+jobRemoteTerm+`
import selectors, signal, subprocess, tempfile
_, command, budget, timeout, revision, due, limit = args
initial = time.monotonic_ns() + budget
for directory in (os.path.dirname(root), root):
    try:
        os.mkdir(directory, 0o700)
    except FileExistsError:
        if not stat.S_ISDIR(os.lstat(directory).st_mode):
            raise

# The permanent claim prevents replay even after a crash. The directory lock
# survives fork, but not exec, so a probe can detect a lost supervisor.
lock = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW)
while True:
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
    except BlockingIOError:
        if os.path.exists(root + '/claimed'):
            sys.exit(0)
        time.sleep(0.01)
try:
    os.close(os.open(root + '/claimed', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
except FileExistsError:
    sys.exit(0)

control = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
control.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
control.bind(term_address(lock))

signal.signal(signal.SIGHUP, signal.SIG_IGN)
if os.fork():
    sys.exit(0)
os.setsid()
with open(os.devnull, 'r+b', buffering=0) as null:
    for fd in (0, 1, 2):
        os.dup2(null.fileno(), fd)

tails = [b'', b'']
def publish(state, code):
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as f:
        f.write(b' '.join([state.encode(), str(code).encode(),
                           *map(base64.b64encode, tails)]) + b'\n')
    os.replace(f.name, root + '/status')

def supervise(p, current):
    # Translate changes against one fixed launch anchor. Neither a skewed
    # host clock nor repeated/delayed probes can restart either timer.
    cap = time.monotonic_ns() + timeout * 10**9 if timeout else None
    deadline = min(initial, cap) if cap else initial
    snapshot = 0
    uid = os.getuid()
    creds = struct.Struct('iII')  # pid, uid, gid
    with selectors.DefaultSelector() as sel:
        sel.register(control, selectors.EVENT_READ, None)
        for i, pipe in enumerate((p.stdout, p.stderr)):
            sel.register(pipe, selectors.EVENT_READ, i)
        while True:
            # Even with both output pipes closed we must service term changes.
            if len(sel.get_map()) == 1 and p.poll() is not None:
                break
            now = time.monotonic_ns()
            if now >= deadline:
                return ('timeout', 124)  # finally kills the group before publishing
            for key, _ in sel.select(min(0.25, (deadline - now) / 1e9)):
                if key.data is None:
                    data, ancillary, flags, _ = control.recvmsg(term.size, socket.CMSG_SPACE(creds.size))
                    if flags or len(data) != term.size or not any(
                            level == socket.SOL_SOCKET and kind == socket.SCM_CREDENTIALS and
                            creds.unpack(raw)[1] == uid for level, kind, raw in ancillary):
                        continue
                    rev, new_due, sent = term.unpack(data)
                    if rev > current and sent < deadline:
                        current = rev
                        deadline = initial + (new_due - due)
                        if cap:
                            deadline = min(deadline, cap)
                    continue
                block = os.read(key.fd, 65536)
                if not block:
                    sel.unregister(key.fd)
                else:
                    tails[key.data] = (tails[key.data] + block)[-limit:]
            if now >= snapshot:
                publish('running', -1)
                snapshot = now + 500_000_000
    code = p.returncode
    return ('completed' if code == 0 else 'failed', code if code >= 0 else 128 - code)

p = None
result = ('failed', 125)
try:
    os.mkdir(work)
    os.mkdir(output)
    p = subprocess.Popen(['/bin/bash', '-c', '--', command], cwd=work,
        env=dict(os.environ, CATS_WORKDIR=work, CATS_OUTPUT_DIR=output),
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    result = supervise(p, revision)
finally:
    # Don't reap the group leader until the pipes close or the group is killed.
    if p is not None and p.returncode is None:
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        p.wait()
    publish(*result)
`, key, command, budget.Nanoseconds(), timeout, revision, due.UnixNano(), jobRemoteTailBytes)
}

func jobProbeScript(key string) string {
	return jobTermProbeScript(key, 0, time.Time{})
}

func jobTermProbeScript(key string, revision int64, due time.Time) string {
	if !jobRemoteKey.MatchString(key) {
		return "exit 2"
	}
	// Revision zero is the initial term and cannot update any supervisor.
	if revision == 0 {
		due = time.Unix(0, 0)
	}
	return jobRemoteScript(jobRemoteRoot+jobRemoteTerm+`
try:
    lock = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW)
    os.lstat('claimed', dir_fd=lock)
except FileNotFoundError:
    print('missing -1  ')
    sys.exit(0)
try:
    fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
    active = False
except BlockingIOError:
    active = True
if active and args[2] > 0:
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as control:
        control.setblocking(False)
        try:
            control.sendto(term.pack(args[2], args[3], time.monotonic_ns()), term_address(lock))
        except ConnectionRefusedError:
            pass  # Pre-upgrade supervisor, or it finished during this probe.
try:
    fd = os.open('status', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=lock)
except FileNotFoundError:
    reply = b'running -1  \n'
else:
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        sys.exit('invalid job status')
    reply = os.read(fd, args[1] + 1)
if len(reply) > args[1]:
    sys.exit('invalid job status')
if not active and reply.startswith(b'running '):
    reply = b'lost -1  \n'
sys.stdout.buffer.write(reply)
`, key, jobRemoteReplyMax, revision, due.UnixNano())
}

// Wire format: state exit base64(stdout) base64(stderr) LF. Empty tails
// still occupy a field. Never trim the reply or infer success from no output.
func parseJobProbe(stdout string) (state string, exit int, out, errTail string, err error) {
	invalid := errors.New("invalid remote job status")
	if len(stdout) > jobRemoteReplyMax || !strings.HasSuffix(stdout, "\n") {
		return "", -1, "", "", invalid
	}
	fields := strings.Split(strings.TrimSuffix(stdout, "\n"), " ")
	if len(fields) != 4 {
		return "", -1, "", "", invalid
	}
	state = fields[0]
	exit, err = strconv.Atoi(fields[1])
	if err != nil || strconv.Itoa(exit) != fields[1] {
		return "", -1, "", "", invalid
	}
	switch {
	case (state == "missing" || state == "lost") && exit == -1 && fields[2] == "" && fields[3] == "":
	case state == "running" && exit == -1:
	case state == "completed" && exit == 0:
	case state == "failed" && exit > 0 && exit <= 255:
	case state == "timeout" && exit == 124:
	default:
		return "", -1, "", "", invalid
	}
	for i, dst := range []*string{&out, &errTail} {
		b, e := base64.StdEncoding.Strict().DecodeString(fields[i+2])
		if e != nil || len(b) > jobRemoteTailBytes || strings.ContainsAny(fields[i+2], "\r\n") {
			return "", -1, "", "", invalid
		}
		*dst = string(b)
	}
	return state, exit, out, errTail, nil
}

// Pin each component without opening devices or following user symlinks.
// Reopen only a verified regular inode via the kernel's own fd reference.
const jobRemoteFiles = `
import contextlib
@contextlib.contextmanager
def pin(path):
    if not path.startswith('/') or '..' in path.split('/'):
        sys.exit('invalid job output path')
    fd = os.open('/', os.O_PATH)
    try:
        for part in path.split('/'):
            if part and part != '.':
                child = os.open(part, os.O_PATH | os.O_NOFOLLOW, dir_fd=fd)
                os.close(fd)
                fd = child
        yield fd, os.fstat(fd)
    finally:
        os.close(fd)

def transfer(path, consume, limit, expected=None):
    with pin(path) as (fd, st):
        if not stat.S_ISREG(st.st_mode) or st.st_size > limit:
            sys.exit('not a regular file or too large')
        def version(s):
            return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
        if expected is not None and version(st) != version(expected):
            sys.exit('job output changed')
        with open('/proc/self/fd/%d' % fd, 'rb') as f:
            left = st.st_size
            while left:
                chunk = f.read(min(left, 1 << 20))
                if not chunk:
                    sys.exit('short job output')
                consume(chunk)
                left -= len(chunk)
            if f.read(1) or version(os.fstat(f.fileno())) != version(st):
                sys.exit('job output changed')
`

func jobRemotePathValid(p string) bool {
	return path.IsAbs(p) && utf8.ValidString(p) && !strings.ContainsRune(p, 0) &&
		!strings.Contains(p+"/", "/../")
}

func jobManifestScript(key string, files, dirs []string) string {
	if !jobRemoteKey.MatchString(key) {
		return "exit 2"
	}
	for _, paths := range [][]string{files, dirs} {
		for _, p := range paths {
			if !jobRemotePathValid(p) {
				return "exit 2"
			}
		}
	}
	return jobRemoteScript(jobRemoteRoot+jobRemoteFiles+`
import hashlib
_, files, dirs, max_count, max_file, max_total, max_reply = args
entries = {}
total = 0

def collect(path, want=None):
    global total
    path = os.path.normpath('/' + path.lstrip('/'))
    with pin(path) as (fd, st):
        if stat.S_ISREG(st.st_mode) and want != 'dir':
            if path not in entries:
                total += st.st_size
                if len(entries) >= max_count or st.st_size > max_file or total > max_total:
                    sys.exit('job output limit exceeded')
                entries[path] = st
        elif stat.S_ISDIR(st.st_mode) and want != 'file':
            scan = os.open('.', os.O_RDONLY | os.O_DIRECTORY, dir_fd=fd)
            try:
                with os.scandir(scan) as children:
                    for child in children:
                        collect(os.path.join(path, child.name))
            finally:
                os.close(scan)
        elif want:
            sys.exit('unexpected job output type')

collect(output, 'dir')
for p in files or []:
    collect(p, 'file')
for p in dirs or []:
    collect(p, 'dir')

reply = bytearray(('%d\n' % len(entries)).encode())
for p, st in sorted(entries.items()):
    digest = hashlib.sha256()
    transfer(p, digest.update, max_file, st)
    reply.extend(('%d %s ' % (st.st_size, digest.hexdigest())).encode())
    reply.extend(base64.b64encode(p.encode()) + b'\n')
    if len(reply) > max_reply:
        sys.exit('job manifest limit exceeded')
sys.stdout.buffer.write(reply)
`, key, files, dirs, jobRemoteCountMax, jobRemoteFileMax, jobRemoteTotalMax, jobRemoteReplyMax)
}

// Count LF followed by exactly count lines of size sha256 base64(path) LF.
// Even a truncation at a record boundary must not return a partial manifest.
func parseJobManifest(stdout string) ([]jobRemoteFile, error) {
	invalid := errors.New("invalid remote job manifest")
	if len(stdout) > jobRemoteReplyMax || !strings.HasSuffix(stdout, "\n") {
		return nil, invalid
	}
	lines := strings.Split(strings.TrimSuffix(stdout, "\n"), "\n")
	count := len(lines) - 1
	if lines[0] != strconv.Itoa(count) || count > jobRemoteCountMax {
		return nil, invalid
	}
	files := make([]jobRemoteFile, 0, count)
	seen := make(map[string]bool)
	var total int64
	for _, line := range lines[1:] {
		fields := strings.Split(line, " ")
		if len(fields) != 3 || !jobRemoteDigest.MatchString(fields[1]) || strings.ContainsRune(line, '\r') {
			return nil, invalid
		}
		size, err := strconv.ParseInt(fields[0], 10, 64)
		if err != nil || size < 0 || size > jobRemoteFileMax || strconv.FormatInt(size, 10) != fields[0] {
			return nil, invalid
		}
		total += size
		decoded, err := base64.StdEncoding.Strict().DecodeString(fields[2])
		p := string(decoded)
		if err != nil || total > jobRemoteTotalMax || !jobRemotePathValid(p) || p == "/" || path.Clean(p) != p || seen[p] {
			return nil, invalid
		}
		seen[p] = true
		files = append(files, jobRemoteFile{Path: p, Size: size, SHA256: fields[1]})
	}
	return files, nil
}

// Check the SSH exit status, byte count and digest before committing a stream.
func jobReadScript(path string) string {
	if !jobRemotePathValid(path) {
		return "exit 2"
	}
	return jobRemoteScript(jobRemoteFiles+`
transfer(args[0], sys.stdout.buffer.write, args[1])
`, path, jobRemoteFileMax)
}
