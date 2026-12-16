#!/usr/bin/env python3
"""Cats task inputs: upload before renting; explicitly pull to one ready machine."""
import argparse
import base64
import getpass
import hashlib
import http.client
import json
import os
import re
import stat
import sys
import time
from urllib.parse import urlsplit

PART = 128 << 20
MAX_SIZE = 512 << 30


def post(host, path, data, token=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    conn = http.client.HTTPSConnection(host, timeout=260)
    try:
        conn.request('POST', path, json.dumps(data).encode(), headers)
        response = conn.getresponse()
        if response.status == 429:
            raise SystemExit('请求过快，稍后重试或使用 --resume。')
        if response.status != 200:
            raise SystemExit(f'Cats HTTP {response.status}，请核对登录、输入有效期、租单、磁盘与服务配置。')
        return json.loads(response.read(1 << 20))
    finally:
        conn.close()


def fingerprint(data):
    return hashlib.md5(data, usedforsecurity=False).hexdigest() + hashlib.sha256(data).hexdigest()


def put(url, data, digest):
    # Never send a Cats token on the storage connection, or follow redirects.
    u = urlsplit(url)
    if u.scheme != 'https' or not u.hostname or u.username is not None or u.fragment:
        raise SystemExit('无效的分片授权。')
    conn = http.client.HTTPSConnection(u.netloc, timeout=900)
    try:
        md5 = base64.b64encode(bytes.fromhex(digest[:32])).decode()
        conn.request('PUT', u.path + '?' + u.query, data, {'Content-MD5': md5})
        response = conn.getresponse()
        if response.status != 200 or response.getheader('ETag', '').strip('"') != digest[:32]:
            raise SystemExit('ZOS 写入或校验失败，请用 --resume 重试。')
    finally:
        conn.close()


def upload(api, file, resume):
    info = os.fstat(file.fileno())
    size = info.st_size
    if not stat.S_ISREG(info.st_mode) or not 0 < size <= MAX_SIZE:
        raise SystemExit('需要非空普通文件，最多 512 GiB。')
    print('正在本地计算分片摘要…', flush=True)
    digests = [fingerprint(file.read(min(PART, size - i))) for i in range(0, size, PART)]
    if resume:
        session = api('status', id=resume)
        if size != session['size'] or digests != session['digests']:
            raise SystemExit('文件与原始输入不一致。')
        done = set(session.get('uploaded', []))
        if session['ready']:
            print('已完成', resume)
            return
        key = resume
    else:
        session = api('create', size=size, digests=digests)
        key = session['id']
        done = set()
    print('输入 ID:', key, '过期时间:', session['expires'], flush=True)
    for n, digest in enumerate(digests, 1):
        if n in done:
            continue
        file.seek((n - 1) * PART)
        data = file.read(PART)
        if fingerprint(data) != digest:
            raise SystemExit('文件已变化，请重新上传。')
        grant = api('put', id=key, part=n)
        put(grant['url'], data, digest)
        del data
        print(f'已上传 {n}/{len(digests)}', flush=True)
    if not api('complete', id=key)['ready']:
        raise SystemExit('合成未确认，请检查 status。')
    print('已完成', key)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--server', required=True, help='可信的 Cats HTTPS 站点根地址')
    commands = parser.add_subparsers(dest='action', required=True)
    up = commands.add_parser('upload', help='先上传，无需租机')
    up.add_argument('file')
    up.add_argument('--resume', metavar='ID')
    commands.add_parser('status', help='检查上传进度').add_argument('id')
    pull = commands.add_parser('pull', help='拉取到指定的已就绪机器，重复执行可续传')
    pull.add_argument('id')
    pull.add_argument('quote_id')
    pull.add_argument('machine_index', type=int)
    args = parser.parse_args()
    if not re.fullmatch(r'https://[a-zA-Z0-9.-]+(?::[0-9]+)?/?', args.server):
        parser.error('需要 Cats HTTPS 站点根地址')
    host = urlsplit(args.server).netloc
    if not sys.stdin.isatty():
        raise SystemExit('请在个人终端交互登录。')
    account = input(f'登录 {host}，输入 Cats 用户名或邮箱: ')
    token = post(host, '/api/auth/login', {'account': account, 'password': getpass.getpass('Password: ')})['token']

    def api(action, **fields):
        return post(host, '/api/task-inputs', dict(action=action, **fields), token)

    if args.action == 'upload':
        with open(args.file, 'rb') as file:
            upload(api, file, args.resume)
        return
    session = api('status', id=args.id)
    count = session['parts']
    ready = session['ready']
    print('字节:', session['size'], '分片:', count if ready else len(session['uploaded']), '/', count,
          '已合成:', ready, '过期时间:', session['expires'])
    if args.action == 'pull':
        if not ready:
            raise SystemExit('请先用 upload --resume 完成上传。')
        pull_verified(lambda n: api('pull', id=args.id, quote_id=args.quote_id,
                                    machine_index=args.machine_index, part=n), count)


def pull_verified(fetch, count):
    repairs = set()
    verified = 0
    part = 1
    while part <= count:
        started = time.monotonic()
        reply = fetch(part)
        if part < count:
            print(f'机器已校验分片 {part}/{count}', flush=True)
            part = count if part in repairs else part + 1
        elif reply.get('path'):
            print('机器路径:', reply['path'])
            return
        elif 'repair_part' in reply:
            part = reply['repair_part']
            if not 1 <= part <= count or part in repairs:
                raise SystemExit('输入反复损坏，请检查机器磁盘及并发写入后重试。')
            repairs.add(part)
            verified = 0
            print(f'终检发现第 {part} 片损坏，正在单独修复。', flush=True)
        elif verified < reply.get('verified_parts', 0) < count:
            verified = reply['verified_parts']
            print(f'机器正在终检 {verified}/{count}', flush=True)
        else:
            raise SystemExit('机器终检未完成，请重试原 pull 命令。')
        remaining = reply.get('lease_remaining_seconds')
        if remaining is not None and remaining < 120:
            print(f'租期剩余约 {remaining} 秒，请留足终检时间。', flush=True)
        time.sleep(max(0, started + 0.55 - time.monotonic()))


if __name__ == '__main__':
    try:
        main()
    except (Exception, KeyboardInterrupt):
        # Do not print URLs, request bodies, credentials, filenames or tracebacks.
        sys.exit('已中断。请检查文件与网络，用 upload --resume 或原 pull 命令重试。')
