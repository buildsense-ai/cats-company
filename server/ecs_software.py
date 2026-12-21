# SSH stdin is either one private grant OR public mirror locations, never both.
import fcntl
import hashlib
import http.client
import os
import signal
import stat
import sys
from urllib.parse import urlsplit

CHUNK = 1 << 20


def require(condition):
    if not condition:
        raise ValueError()


def new_digest(expected):
    require(len(expected) in (64, 128))
    return hashlib.sha512() if len(expected) == 128 else hashlib.sha256()


def hash_prefix(f, size, expected):
    digest = new_digest(expected)
    while size:
        block = f.read(min(size, CHUNK))
        require(block)
        digest.update(block)
        size -= len(block)
    return digest


def download(url, f, offset, size, digest):
    # Direct TLS only: no environment proxies, redirects or URL diagnostics.
    require(url.scheme == "https")
    conn = http.client.HTTPSConnection(url.netloc, timeout=15)
    try:
        headers = {"Range": "bytes=%d-" % offset} if offset else {}
        conn.request("GET", url.path + "?" + url.query, headers=headers)
        response = conn.getresponse()
        require(response.status == (206 if offset else 200))
        if offset:
            require(response.getheader("Content-Range") ==
                    "bytes %d-%d/%d" % (offset, size - 1, size))
        require(response.getheader("Content-Length") == str(size - offset))
        require(response.getheader("Transfer-Encoding") is None)
        while offset < size:
            block = response.read(min(CHUNK, size - offset))
            require(block)
            require(f.write(block) == len(block))
            digest.update(block)
            offset += len(block)
    finally:
        conn.close()


def fetch():
    target, length, expected, platform, seconds = sys.argv[1:6]
    mirrors = sys.argv[6:] == ["mirrors"]
    if mirrors:
        signal.signal(signal.SIGALRM, lambda *_: os._exit(timeout_status()))
    signal.alarm(int(seconds))
    require({"x86_64": "linux-x64", "aarch64": "linux-arm64"}.get(os.uname().machine) == platform)
    if sys.argv[6:] == ["runtime"]:
        return prepare_runtime(target, int(length), expected, platform, int(seconds))
    return fetch_object(target, int(length), expected, sys.stdin.read(8193), mirrors, int(seconds))


def fetch_object(target, size, expected, source, mirrors=False, seconds=0):
    require(0 < len(source) <= 8192)
    os.umask(0o077)
    directory = os.path.dirname(target)
    os.makedirs(directory, exist_ok=True)
    require(os.path.realpath(directory) == directory)
    lock = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if os.path.lexists(target):
        info = os.lstat(target)
        require(stat.S_ISREG(info.st_mode))
        if info.st_size == size:
            with open(target, "rb") as cached:
                if hash_prefix(cached, size, expected).hexdigest() == expected:
                    return "reused"
        os.unlink(target)
    if mirrors:
        return fetch_mirrors(target, size, expected, source, int(seconds))
    partial = target + ".part"
    fd = os.open(partial, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, "r+b") as f:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        if info.st_size > size:
            f.truncate(0)
        offset = info.st_size if info.st_size <= size else 0
        digest = hash_prefix(f, offset, expected)
        if offset < size:
            download(urlsplit(source), f, offset, size, digest)
        f.flush()
        valid = os.fstat(fd).st_size == size and digest.hexdigest() == expected
    if not valid:
        os.unlink(partial)
        raise ValueError()
    os.replace(partial, target)
    return "downloaded"


try:
    print(fetch())
except Exception:
    sys.exit(1)
