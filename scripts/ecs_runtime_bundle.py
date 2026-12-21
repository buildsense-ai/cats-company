#!/usr/bin/env python3
"""Publisher-only Blender runtime builder. See docs/ecs-runtime-build.md."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
import gzip
import hashlib
import io
import json
import lzma
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.request

VERSION = '4.5.18'
APP = f'blender-{VERSION}-linux-x64'
ARCHIVE_SIZE = 377791068
ARCHIVE_SHA = '1109ac2261edee8d1074283ddefc6f150a7590e1d6c73ac00144ce64cc81ffad'
MIRRORS = {'ubuntu': 'https://archive.ubuntu.com/ubuntu',
           'nju': 'https://mirrors.nju.edu.cn/ubuntu'}
KEYRING = '/usr/share/keyrings/ubuntu-archive-keyring.gpg'
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'}
BASE = {'libc6', 'libgcc-s1', 'libstdc++6'}
SYSTEM = {'ld-linux-x86-64.so.2', 'libc.so.6', 'libdl.so.2', 'libm.so.6',
          'libpthread.so.0', 'librt.so.1', 'libutil.so.1', 'libgcc_s.so.1', 'libstdc++.so.6'}
# Only these SONAME -> Ubuntu main package pairs can enter lib/. Never copy host libraries.
PROVIDERS = {
    'libX11.so.6': 'libx11-6', 'libX11-xcb.so.1': 'libx11-xcb1', 'libXau.so.6': 'libxau6',
    'libXcursor.so.1': 'libxcursor1', 'libXdmcp.so.6': 'libxdmcp6', 'libXext.so.6': 'libxext6',
    'libXfixes.so.3': 'libxfixes3', 'libXi.so.6': 'libxi6', 'libXinerama.so.1': 'libxinerama1',
    'libXrandr.so.2': 'libxrandr2', 'libXrender.so.1': 'libxrender1', 'libXt.so.6': 'libxt6',
    'libXxf86vm.so.1': 'libxxf86vm1', 'libxcb.so.1': 'libxcb1', 'libxcb-xkb.so.1': 'libxcb-xkb1',
    'libxkbcommon.so.0': 'libxkbcommon0', 'libxkbcommon-x11.so.0': 'libxkbcommon-x11-0',
    'libICE.so.6': 'libice6', 'libSM.so.6': 'libsm6', 'libuuid.so.1': 'libuuid1',
    'libbsd.so.0': 'libbsd0', 'libmd.so.0': 'libmd0', 'libGL.so.1': 'libgl1',
    'libGLX.so.0': 'libglx0', 'libGLdispatch.so.0': 'libglvnd0', 'libOpenGL.so.0': 'libopengl0',
    'libEGL.so.1': 'libegl1', 'libGLESv2.so.2': 'libgles2',
}
# dlopen entry points not necessarily listed in the main executable's DT_NEEDED.
EXTRA = {'libEGL.so.1', 'libGLESv2.so.2', 'libX11-xcb.so.1', 'libXcursor.so.1',
         'libXinerama.so.1', 'libXrandr.so.2', 'libXxf86vm.so.1', 'libxkbcommon-x11.so.0'}
FILENAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._+-]{0,126}')
MIB = 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def unpack(archive, work):
    # Read the pinned bytes into a private copy before invoking any archive parser.
    digest = hashlib.sha256()
    private = work / 'official.tar.xz'
    with archive.open('rb') as src, private.open('xb') as dst:
        require(os.fstat(src.fileno()).st_size == ARCHIVE_SIZE, 'wrong Blender archive size')
        for block in iter(lambda: src.read(MIB), b''):
            digest.update(block)
            dst.write(block)
    require(digest.hexdigest() == ARCHIVE_SHA, 'wrong Blender archive digest')
    subprocess.run(['tar', '--no-same-owner', '-xJf', private, '-C', work], env=ENV, check=True)
    return work / APP


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def download(url, limit, digest=None):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(url, timeout=30) as response:
        require(response.status == 200 and response.url == url, f'unexpected response for {url}')
        data = response.read(limit + 1)
    require(0 < len(data) <= limit, f'bad size: {url}')
    if digest is not None:
        require(len(data) == limit and sha(data) == digest, f'bad size/digest: {url}')
    return data


def index(mirror, suite, wanted, work):
    url = f'{mirror}/dists/{suite}'
    signed = work / (suite + '.InRelease')
    signed.write_bytes(download(url + '/InRelease', MIB))
    # Parse gpgv's authenticated plaintext, not the network response.
    release = subprocess.check_output(['gpgv', '--keyring', KEYRING, '--output', '-', signed],
                                      env=ENV, text=True)
    for field in ('Origin: Ubuntu', f'Suite: {suite}', 'Codename: ' + suite.split('-')[0]):
        require(field in release.splitlines(), f'wrong release: {field}')
    if '-' in suite:
        date = re.search(r'^Date: (.+)$', release, re.M).group(1)
        age = time.time() - parsedate_to_datetime(date).timestamp()
        require(-3600 <= age <= 7 * 86400, f'stale or future release: {suite}')
    path = 'main/binary-amd64/Packages.xz'
    entry = re.search(r'^ ([a-f0-9]{64}) +(\d+) ' + re.escape(path) + '$', release, re.M)
    require(entry is not None, f'missing SHA256 for {path}')
    compressed = download(url + '/' + path, int(entry[2]), entry[1])
    records = {}
    for stanza in lzma.decompress(compressed).decode().split('\n\n'):
        if stanza.partition('\n')[0].removeprefix('Package: ') not in wanted:
            continue
        fields = dict(re.findall(r'^(\w+): (.*)$', stanza, re.M))
        require(fields['Architecture'] in ('amd64', 'all'), 'wrong package architecture')
        require(fields['Filename'].startswith('pool/main/'), 'not an Ubuntu main package')
        records[fields['Package']] = {
            'suite': suite, 'version': fields['Version'], 'source': fields.get('Source', fields['Package']),
            'architecture': fields['Architecture'], 'filename': fields['Filename'],
            'sha256': fields['SHA256'], 'bytes': int(fields['Size']),
        }
    return records


def packages(mirror, distro, wanted, work):
    (work / distro).mkdir()
    suites = [distro, distro + '-updates', distro + '-security']
    selected = {}
    with ThreadPoolExecutor(4) as pool:
        for records in pool.map(lambda s: index(mirror, s, wanted, work), suites):
            for name, record in records.items():
                if name in selected:
                    result = subprocess.run(['dpkg', '--compare-versions', record['version'],
                                             'gt', selected[name]['version']], env=ENV)
                    if result.returncode == 1:
                        continue
                    result.check_returncode()
                selected[name] = record
        require(wanted == selected.keys(), f'missing packages: {wanted - selected.keys()}')

        def extract(name):
            record = selected[name]
            deb = work / f'{distro}-{name}.deb'
            deb.write_bytes(download(mirror + '/' + record['filename'], record['bytes'], record['sha256']))
            subprocess.run(['dpkg-deb', '-x', deb, work / distro / name], env=ENV, check=True)

        list(pool.map(extract, selected))
    return selected


def dynamic(path):
    with path.open('rb') as f:
        header = f.read(20)
    require(header[:6] == b'\x7fELF\x02\x01' and header[18:20] == b'\x3e\0', f'not x86-64 ELF: {path}')
    text = subprocess.check_output(['readelf', '-Wd', path], env=ENV, text=True)
    return (re.findall(r'\(SONAME\).*?\[(.*?)\]', text), re.findall(r'\(NEEDED\).*?\[(.*?)\]', text))


def member(root, rel):
    path = (root / rel).resolve(strict=True)
    require(path.is_relative_to(root) and path.is_file(), f'not a package file: {rel}')
    return path


def closure(app, jammy):
    # Include optional MaterialX GL backends too, but not the bundled GPU-only adapters.
    pending = ['blender', 'libMaterialXRenderGlsl.so.1', *sorted(EXTRA)]
    seen = set()
    libs = {}
    while pending:
        name = pending.pop()
        require(FILENAME.fullmatch(name), f'unsafe dependency: {name}')
        if name in seen or name in SYSTEM:
            continue
        seen.add(name)
        if name == 'blender':
            path = member(app, name)
        elif (app / 'lib' / name).exists():
            path = member(app, 'lib/' + name)
        else:
            require(name in PROVIDERS, f'unapproved dependency: {name}')
            package = jammy / PROVIDERS[name]
            path = member(package, 'usr/lib/x86_64-linux-gnu/' + name)
            libs[name] = path.read_bytes()
        sonames, needed = dynamic(path)
        if name in libs:
            require(sonames == [name], f'wrong SONAME: {name}')
        pending.extend(needed)
    return libs


def payload(libs, records, jammy):
    files = {'lib/' + n: data for n, data in libs.items()}
    used = {PROVIDERS[n] for n in libs} | {'base-files'}
    for pkg in used:
        copyright_file = member(jammy / pkg, f'usr/share/doc/{pkg}/copyright')
        files['metadata/copyright-' + pkg] = copyright_file.read_bytes()
    for license_name in ('GPL-2', 'GPL-3', 'LGPL-2', 'LGPL-2.1', 'LGPL-3'):
        path = member(jammy / 'base-files', 'usr/share/common-licenses/' + license_name)
        files['metadata/' + license_name] = path.read_bytes()
    manifest = {'schema': 1, 'name': 'blender', 'version': VERSION, 'platform': 'linux-x64',
                'sha256': ARCHIVE_SHA, 'libraries': {n: sha(data) for n, data in libs.items()},
                'packages': {pkg: records[pkg] for pkg in used},
                'providers': {n: PROVIDERS[n] for n in libs}}
    files['metadata/manifest.json'] = (json.dumps(manifest, sort_keys=True) + '\n').encode()
    return files


def bundle(files):
    require(0 < len(files) <= 256 and sum(map(len, files.values())) <= 256 * MIB, 'bundle limit')
    output = io.BytesIO()
    with gzip.GzipFile(fileobj=output, mode='wb', mtime=0) as gz, \
            tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as tar:
        for path, data in sorted(files.items()):
            directory, _, name = path.partition('/')
            require(directory in ('lib', 'metadata') and FILENAME.fullmatch(name), f'bad path: {path}')
            require(directory != 'lib' or name in PROVIDERS, f'forbidden library: {path}')
            require(0 < len(data) <= 64 * MIB, f'file limit: {path}')
            info = tarfile.TarInfo(path)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return output.getvalue()


RENDER = '''import bpy
s = bpy.context.scene
s.render.engine = 'CYCLES'
s.cycles.device = 'CPU'
s.cycles.samples = 1
s.cycles.use_denoising = False
s.render.resolution_x = s.render.resolution_y = 16
s.render.resolution_percentage = 100
s.render.image_settings.file_format = 'PNG'
s.render.filepath = '/tmp/cycles.png'
if bpy.ops.render.render(write_still=True) != {'FINISHED'}:
    raise RuntimeError('Cycles failed')
print('CYCLES_OK', s.cycles.device)
'''


def verify(work, distro, app, data):
    root = work / (distro + '-root')
    root.mkdir()
    for pkg in sorted(BASE):
        shutil.copytree(work / distro / pkg, root, symlinks=True, dirs_exist_ok=True)
    if distro == 'noble':
        for name in ('lib', 'lib64'):
            (root / name).symlink_to('usr/' + name)
    (root / 'tmp').mkdir()
    (root / 'tmp').chmod(0o1777)
    (root / 'proc').mkdir()
    shutil.copytree(app, root / APP, copy_function=os.link, symlinks=True)
    # Set LD_LIBRARY_PATH only *after* chroot and dropping privileges, not on host utilities.
    launch = '''import os, sys
os.chroot(sys.argv[1])
os.chdir('/')
os.setgroups([])
os.setgid(65534)
os.setuid(65534)
if sys.argv[2]:
    os.environ['LD_LIBRARY_PATH'] = sys.argv[2]
os.execv(sys.argv[3], sys.argv[3:])
'''
    cmd = ['unshare', '-nmpf', '--kill-child', '--mount-proc=' + str(root / 'proc'),
           '/usr/bin/python3', '-IB', '-c', launch, root]
    env = dict(ENV, HOME='/tmp')

    def run(*args, runtime=True):
        command = cmd + ['/runtime/lib' if runtime else '', f'/{APP}/blender', *args]
        return subprocess.run(command, env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, timeout=120)

    bare = run('--version', runtime=False)
    print(distro, bare.stdout.strip(), flush=True)
    require(bare.returncode == 127 and 'libX11.so.6: cannot open' in bare.stdout, 'unexpected baseline')
    # Exercise exactly the archive that will be published, not a developer staging tree.
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as tar:
        tar.extractall(root / 'runtime', filter='data')
    version = run('--version')
    require(version.returncode == 0 and version.stdout.startswith('Blender ' + VERSION), version.stdout)
    render = run('-b', '--factory-startup', '--disable-autoexec', '-t', '2', '--python-exit-code', '1',
                 '--python-expr', RENDER)
    require(render.returncode == 0 and 'CYCLES_OK CPU' in render.stdout, render.stdout)
    png = (root / 'tmp/cycles.png').read_bytes()
    require(png[:8] == b'\x89PNG\r\n\x1a\n' and png[16:24] == b'\0\0\0\x10' * 2, 'bad Cycles PNG')
    print(distro, version.stdout.splitlines()[0], 'Cycles CPU 16x16 PNG', len(png), sha(png), flush=True)


def publish(work, output, app, data):
    for distro in ('jammy', 'noble'):
        verify(work, distro, app, data)
    candidate = work / 'verified.tar.gz'
    candidate.write_bytes(data)
    os.link(candidate, output)  # Never replace an existing release.
    print(output, len(data), sha(data))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--mirror', choices=MIRRORS, default='ubuntu')
    args = parser.parse_args()
    require(os.geteuid() == 0 and platform.machine() == 'x86_64', 'requires Linux x86_64 root')
    require(not args.output.exists(), 'output already exists')
    mirror = MIRRORS[args.mirror]
    with tempfile.TemporaryDirectory(dir=args.output.absolute().parent) as tmp:
        work = Path(tmp)
        app = unpack(args.archive, work)
        records = packages(mirror, 'jammy', BASE | set(PROVIDERS.values()) | {'base-files'}, work)
        libs = closure(app, work / 'jammy')
        data = bundle(payload(libs, records, work / 'jammy'))
        packages(mirror, 'noble', BASE, work)
        publish(work, args.output, app, data)


if __name__ == '__main__':
    main()
