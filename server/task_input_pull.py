"""Executed on a Linux rental with python3 -ISB. Read secrets only from stdin."""
import fcntl
import hashlib
import http.client
import json
import os
import stat
import sys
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
        file.seek(start)
        file.truncate()
        try:
            require(digest(response, end + 1 - start, file) == expected)
            file.flush()
            os.fsync(file.fileno())
        except BaseException:
            file.truncate(start)
            raise
    finally:
        conn.close()


def pull(directory, name, total, start, end, expected, url):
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
            # Revalidate existing bytes on retry; never trust length alone.
            if info.st_size <= end or digest(file, end + 1 - start) != expected:
                require(not final)
                receive(file, start, end, total, url, expected)
            if not final and end + 1 == total:
                require(os.fstat(fd).st_size == total)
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
