"""Exercise the actual embedded script in isolated processes, with no network."""
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
import types
import threading

DATA = b"01234567" * 65536


def simulate(case):
    global DATA
    if case == "parallel":
        DATA *= 32  # exactly two 8 MiB parts; neither can finish alone
        barrier = threading.Barrier(2, timeout=3)
    clock, shift = time.monotonic, 0
    time.monotonic = lambda: clock() + shift
    os.uname = lambda: types.SimpleNamespace(machine="x86_64")
    if os.name == "nt":
        sys.modules["fcntl"] = types.SimpleNamespace(flock=lambda *_: None, LOCK_EX=1, LOCK_NB=2)
        signal.SIGALRM, signal.alarm, signal.signal = 14, lambda _: None, lambda *_: None
        os.O_DIRECTORY, os.O_NOFOLLOW, os.O_NONBLOCK = -1, 0, 0
        original = os.open
        os.open = lambda name, flags, *args: 0 if flags == -1 else original(name, flags | os.O_BINARY, *args)

    class Connection:
        def __init__(self, host, timeout):
            assert 0 < timeout <= 5 and case != "cached"
            self.host = host

        def request(self, method, path, headers):
            assert method == "GET" and path == "/pkg" and set(headers) == {"Range", "Accept-Encoding"}
            lo, hi = map(int, headers["Range"][6:].split("-"))
            is_probe = hi - lo + 1 == 128 << 10
            self.status = {"redirect": 302, "denied": 403, "ignored": 200}.get(case, 206)
            self.headers = {"Content-Length": str(hi - lo + 1), "Content-Range": "bytes %d-%d/%d" % (lo, hi, len(DATA))}
            if case == "range":
                self.headers["Content-Range"] = "bytes 0-5/6"
            if case == "encoded":
                self.headers["Content-Encoding"] = "gzip"
            if case == "length":
                self.headers["Content-Length"] = "2"
            body = DATA[lo:hi+1]
            if is_probe and self.host == "second.invalid":
                time.sleep(0.05)
            if not is_probe:
                if case == "parallel":
                    barrier.wait()
                if case == "stall" and self.host == "first.invalid":
                    raise TimeoutError()
                if case == "slow" and self.host == "second.invalid":
                    assert lo == 1024
                if case == "switch":
                    if self.host == "first.invalid":
                        assert lo == 0
                        body = body[:12345]
                    else:
                        assert lo == 12345
                elif case == "partial":
                    body = body[:1024] if lo == 0 else b""
                elif case == "resume":
                    assert lo == 1024
                elif case == "bad":
                    body = b"!" + body[1:]
            self.read1 = io.BytesIO(body).read
            if case == "parallel" and self.host == "second.invalid":
                self.status = 403
            if not is_probe and self.host == "first.invalid" and case in ("slow", "timeout", "idle"):
                stream = io.BytesIO(body)

                def trickle(_):
                    nonlocal shift
                    if case == "slow":
                        shift += 5.1
                    elif stream.tell() or case == "idle":
                        shift += 16
                    return stream.read(1024)

                self.read1 = trickle

        def getresponse(self):
            return self

        def getheader(self, key):
            return self.headers.get(key)

        def close(self):
            pass

    http.client.HTTPSConnection = Connection
    script = sys.stdin.read()
    sys.stdin = io.StringIO(json.dumps(["https://first.invalid/pkg", "https://second.invalid/pkg"]))
    exec(compile(script, "<embedded>", "exec"), {})


def test(directory):
    script = sys.stdin.read()
    target = Path(directory) / "pkg"

    def run(case, exit_code, output="", algorithm=hashlib.sha256):
        data = DATA * 32 if case == "parallel" else DATA
        digest = algorithm(data).hexdigest()
        proc = subprocess.run([sys.executable, "-ISB", __file__, case, str(target), str(len(data)),
                               digest, "linux-x64", "15", "mirrors"], input=script, text=True,
                              capture_output=True, timeout=20)
        assert proc.returncode == exit_code and proc.stdout.strip() == output, (case, proc.returncode, proc.stdout, proc.stderr)
        if exit_code:
            assert not target.exists()
        else:
            assert target.read_bytes() == data

    for case in ("redirect", "denied", "ignored", "range", "length", "encoded"):
        run(case, 20)
    run("partial", 20)
    assert Path(str(target) + ".range.0").stat().st_size == 1024
    run("resume", 0, "downloaded 1 0 1024")
    run("cached", 0, "reused")
    target.write_bytes(b"!" * len(DATA))
    run("bad", 21)
    run("switch", 0, "downloaded 3 1 0", hashlib.sha512)
    run("cached", 0, "reused", hashlib.sha512)
    target.write_bytes(b"!" * len(DATA))
    run("bad", 21, algorithm=hashlib.sha512)
    assert not list(target.parent.glob("pkg*"))
    run("switch", 0, "downloaded 3 1 0")
    for case in ("slow", "stall"):
        target.unlink()
        run(case, 0, "downloaded 3 1 0")
    target.unlink()
    run("timeout", 23)
    run("idle", 22)  # probes and existing partial bytes are NOT new progress
    run("resume", 0, "downloaded 1 0 1024")
    target.unlink()
    run("parallel", 0, "downloaded 1 0 0")
    assert not list(target.parent.glob("pkg.*"))


if __name__ == "__main__":
    if len(sys.argv) == 2:
        test(sys.argv[1])
    else:
        simulate(sys.argv.pop(1))
