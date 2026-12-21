# Prepended to ecs_software.py only for an explicit public mirror request.
# One process per SSH invocation, inside the same cache lock and hard alarm.
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from collections import deque
import json
import time

PART = 8 << 20
PROBE = 128 << 10
IDLE = 5
LANES = 4
# One invocation per process. Probes and data from earlier calls do not count.
wrote_data = False


def timeout_status():
    return 23 if wrote_data else 22


class BadMirror(Exception):
    pass


def read_range(url, start, stop, total, deadline):
    # Stop is exclusive. Never send cookies, storage grants or auth headers.
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError()
    conn = http.client.HTTPSConnection(url.netloc, timeout=min(IDLE, left))
    try:
        span = "%d-%d" % (start, stop - 1)
        conn.request("GET", url.path, headers={"Range": "bytes=" + span,
                                              "Accept-Encoding": "identity"})
        r = conn.getresponse()
        if (r.status != 206 or r.getheader("Content-Range") != "bytes %s/%d" % (span, total)
                or r.getheader("Content-Length") != str(stop - start)
                or r.getheader("Content-Encoding") not in (None, "identity")
                or r.getheader("Transfer-Encoding") is not None):
            raise BadMirror()
        window, received = time.monotonic(), 0
        while start < stop:
            # read1 returns after one socket read. A trickle must not keep a
            # blocking read alive for the entire preparation budget.
            block = r.read1(min(64 << 10, stop - start))
            now = time.monotonic()
            if not block or now >= deadline:
                raise TimeoutError()
            yield block
            start += len(block)
            received += len(block)
            if now - window >= IDLE and start < stop:
                if received < (64 << 10) * (now - window):
                    raise TimeoutError()
                window, received = now, 0
    finally:
        conn.close()


def probe(url, start, size, deadline):
    begin = time.monotonic()
    stop = min(size, start + PROBE)
    try:
        for _ in read_range(url, start, stop, size, min(deadline, begin + IDLE)):
            pass
        return (stop - start) / max(0.001, time.monotonic() - begin)
    except (BadMirror, OSError, http.client.HTTPException):
        return 0


def part_file(name):
    fd = os.open(name, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    f = os.fdopen(fd, "r+b", buffering=0)
    info = os.fstat(fd)
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    return f


def transfer(url, piece, size, deadline):
    global wrote_data
    name, start, stop = piece
    with part_file(name) as f:
        offset = start + f.seek(0, os.SEEK_END)
        require(start <= offset < stop)
        begin = time.monotonic()
        try:
            for block in read_range(url, offset, stop, size, deadline):
                if f.write(block) != len(block):
                    raise ValueError()
                wrote_data = True
        except BadMirror:
            return -1
        except (OSError, http.client.HTTPException):
            # The next attempt reopens this same file, including short reads.
            return 0
        return (stop - offset) / max(0.001, time.monotonic() - begin)


def fill_parts(urls, missing, size, deadline):
    # Only the coordinator changes queue, scores and concurrency. Never have
    # two writers for a piece, even when another source takes over mid-range.
    pending = deque(missing)
    active = {}
    limit, mask, retries = 2, 0, 0
    with ThreadPoolExecutor(max_workers=LANES) as pool:
        speeds = list(pool.map(lambda u: probe(u, missing[0][1], size, deadline), urls))
        failures = [0] * len(urls)
        while pending or active:
            if time.monotonic() >= deadline:
                sys.exit(timeout_status())
            while pending and len(active) < limit:
                busy = [i for i, _ in active.values()]
                candidates = [i for i, speed in enumerate(speeds) if speed > 0 and busy.count(i) < 2]
                if not candidates:
                    break
                i = max(candidates, key=lambda j: speeds[j] / (1 + busy.count(j)))
                piece = pending.popleft()
                active[pool.submit(transfer, urls[i], piece, size, deadline)] = i, piece
                mask |= 1 << i
            if not active:
                sys.exit(20)
            done, _ = wait(active, return_when=FIRST_COMPLETED)
            for future in done:
                i, piece = active.pop(future)
                rate = future.result()
                if rate <= 0:
                    failures[i] += 1
                    # Prefer every healthy alternative over a failed source.
                    # Protocol errors (403, redirect, bad range) are permanent.
                    speeds[i] = 0 if rate < 0 or failures[i] >= 2 else 1
                    pending.appendleft(piece)
                    retries += 1
                    limit = max(1, limit // 2)
                else:
                    if speeds[i] > 1:
                        speeds[i] = rate
                    if rate >= 512 << 10:
                        limit = min(LANES, limit + 1)
    return mask, retries


def fetch_mirrors(target, size, expected, source, seconds):
    deadline = time.monotonic() + seconds - 0.5
    raw = json.loads(source)
    require(isinstance(raw, list) and 1 <= len(raw) <= LANES)
    urls = [urlsplit(x) for x in raw]
    for url in urls:
        require(url.scheme == "https" and url.hostname == url.netloc and url.path.startswith("/")
                and not url.query and not url.fragment)
    pieces = [(target + ".range.%d" % start, start, min(size, start + PART))
              for start in range(0, size, PART)]
    missing = []
    resumed = mask = retries = 0
    for piece in pieces:
        name, start, stop = piece
        with part_file(name) as f:
            length = f.seek(0, os.SEEK_END)
            if length > stop - start:
                f.truncate(0)
                length = 0
            resumed += length
            if length < stop - start:
                missing.append(piece)
    if missing:
        mask, retries = fill_parts(urls, missing, size, deadline)
    # Range boundaries alone never prove identity. Re-read even previously
    # completed segments and publish only the pinned, verified whole object.
    staging = target + ".assembling"
    digest = new_digest(expected)
    with part_file(staging) as out:
        out.truncate(0)
        for name, start, stop in pieces:
            with part_file(name) as f:
                require(os.fstat(f.fileno()).st_size == stop - start)
                while True:
                    block = f.read(CHUNK)
                    if not block:
                        break
                    digest.update(block)
                    require(out.write(block) == len(block))
        require(out.tell() == size)
    if digest.hexdigest() != expected:
        os.unlink(staging)
        for name, _, _ in pieces:
            os.unlink(name)
        sys.exit(21)
    os.replace(staging, target)
    for name, _, _ in pieces:
        os.unlink(name)
    return "downloaded %d %d %d" % (mask, retries, resumed)
