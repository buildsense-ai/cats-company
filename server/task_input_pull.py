"""Executed on a Linux rental with python3 -ISB. Read secrets only from stdin."""
import fcntl
import hashlib
import http.client
import json
import os
import stat
import sys
import tempfile
import time
import urllib.parse


def require(ok):
    if not ok:
        raise ValueError('invalid range or local checkpoint')


def digest(stream, length, dst=None):
    sha = hashlib.sha256()
    while length:
        data = stream.read(min(1 << 20, length))
        require(data)
        if dst is not None:
            require(dst.write(data) == len(data))
        sha.update(data)
        length -= len(data)
    return sha.hexdigest()


def receive(file, start, end, total, url, expected):
    u = urllib.parse.urlsplit(url)
    require(u.scheme == 'https' and not u.username)
    conn = http.client.HTTPSConnection(u.netloc, timeout=60)
    try:
        span = f'{start}-{end}'
        conn.request('GET', u.path + '?' + u.query, headers={'Range': 'bytes=' + span})
        response = conn.getresponse()
        require(response.status == 206)
        require(response.getheader('Content-Range') == f'bytes {span}/{total}')
        require(response.getheader('Content-Length') == str(end + 1 - start))
        # Never discard later good ranges when patching an earlier one.
        previous = os.fstat(file.fileno()).st_size
        file.seek(start)
        try:
            require(digest(response, end + 1 - start, file) == expected)
            file.flush()
            os.fsync(file.fileno())
        except BaseException:
            if previous <= end:
                file.truncate(start)
            raise
    finally:
        conn.close()


def version(info):
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]


def verify(file, folder, name, total, width, hashes, deadline):
    """Return a bounded continuation or a one-based repair index, never a URL."""
    require(width > 0 and len(hashes) == (total + width - 1) // width)
    before = version(os.fstat(file.fileno()))
    require(before[2] == total)
    checkpoint = name + '.verify'
    identity = [before, width, hashlib.sha256(''.join(hashes).encode()).hexdigest()]
    index = 0
    try:
        fd = os.open(checkpoint, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    except FileNotFoundError:
        pass
    else:
        with os.fdopen(fd, 'rb') as saved:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.geteuid())
            try:
                state = json.loads(saved.read(1024))
                if state[0] == identity and type(state[1]) is int and 0 < state[1] < len(hashes):
                    index = state[1]
            except (ValueError, TypeError, KeyError, IndexError):
                pass  # An incomplete checkpoint is just a cache miss.
    file.seek(index * width)
    for i in range(index, len(hashes)):
        if digest(file, min(width, total - i * width)) != hashes[i]:
            return 'repair ' + str(i + 1)
        if i + 1 < len(hashes) and time.monotonic() >= deadline:
            require(version(os.fstat(file.fileno())) == before)
            with tempfile.NamedTemporaryFile(dir='/proc/self/fd/%d' % folder, delete=False) as out:
                out.write(json.dumps([identity, i + 1]).encode())
            os.replace(os.path.basename(out.name), checkpoint, src_dir_fd=folder, dst_dir_fd=folder)
            return 'verify ' + str(i + 1)
    require(version(os.fstat(file.fileno())) == before)
    try:
        os.unlink(checkpoint, dir_fd=folder)
    except FileNotFoundError:
        pass
    return None


def pull(directory, name, total, start, end, expected, url, width, hashes, budget):
    deadline = time.monotonic() + budget
    os.makedirs(directory, mode=0o700, exist_ok=True)
    folder = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(folder)
        require(info.st_uid == os.geteuid() and not info.st_mode & 0o077)
        fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
        partial = name + '.partial'
        flags = os.O_NOFOLLOW | os.O_NONBLOCK
        try:
            fd = os.open(name, flags | os.O_RDONLY, dir_fd=folder)
            final = True
        except FileNotFoundError:
            fd = os.open(partial, flags | os.O_RDWR | os.O_CREAT, 0o600, dir_fd=folder)
            final = False
        with os.fdopen(fd, 'rb' if final else 'r+b') as file:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.geteuid())
            require(start <= info.st_size <= total and (not final or info.st_size == total))
            file.seek(start)
            if info.st_size <= end or digest(file, end + 1 - start) != expected:
                require(not final)
                receive(file, start, end, total, url, expected)
            if end + 1 == total:
                snapshot = version(os.fstat(fd))
                result = verify(file, folder, name, total, width, hashes, deadline)
                if result:
                    require(not final or not result.startswith('repair '))
                    print(result)
                    return
                source = name if final else partial
                require(version(os.stat(source, dir_fd=folder, follow_symlinks=False)) == snapshot)
                if not final:
                    os.rename(partial, name, src_dir_fd=folder, dst_dir_fd=folder)
                    os.fsync(folder)
    finally:
        os.close(folder)
    print(expected)


if __name__ == '__main__':
    try:
        pull(*json.load(sys.stdin))
    except Exception:
        sys.exit(1)
