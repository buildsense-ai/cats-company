# Prepended only for an operator-approved internal runtime profile.
import json
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
from pathlib import Path


def unpack_application(archive, work, root):
    # Write regular files before creating any symlinks. Never preserve ownership,
    # device files, setuid modes or links to the host. The digest was pinned by ops.
    links = []
    total = 0
    with tarfile.open(archive, 'r:xz') as tar:
        for i, member in enumerate(tar):
            parts = member.name.split('/')
            require(i < 100000 and parts[0] == root and len(parts) < 64)
            require(all(p not in ('', '.', '..') for p in parts))
            dest = work.joinpath(*parts)
            if member.isdir():
                dest.mkdir(parents=True, exist_ok=True)
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            if member.issym():
                require(not os.path.isabs(member.linkname) and '..' not in member.linkname.split('/'))
                links.append((dest, member.linkname))
                continue
            require(member.isreg() and not member.issparse() and member.size >= 0)
            total += member.size
            require(total <= 8 << 30)
            with dest.open('xb') as f:
                shutil.copyfileobj(tar.extractfile(member), f, CHUNK)
            if member.mode & 0o111:
                dest.chmod(0o700)
    for dest, name in links:
        dest.symlink_to(name)
    require((work / root / 'blender').is_file())


def unpack_libraries(archive, work, version, platform, digest):
    libraries = {}
    total = 0
    with tarfile.open(archive, 'r:gz') as tar:
        for i, member in enumerate(tar):
            require(i < 256 and member.isreg() and not member.issparse())
            require(re.fullmatch(r'(lib|metadata)/[A-Za-z0-9][A-Za-z0-9._+-]{0,126}', member.name))
            total += member.size
            require(0 < member.size <= 64 << 20 and total <= 256 << 20)
            dest = work / member.name
            dest.parent.mkdir(exist_ok=True)
            with dest.open('xb') as f:
                shutil.copyfileobj(tar.extractfile(member), f, CHUNK)
            if member.name.startswith('lib/'):
                require(re.fullmatch(r'lib[\w.+-]+\.so(?:\.[0-9]+)*', dest.name))
                require(not re.match(r'lib(?:c|dl|pthread|m|rt|resolv|cuda|nvidia[^.]*)\.so(?:\.|$)', dest.name))
                with dest.open('rb') as f:
                    libraries[dest.name] = hash_prefix(f, member.size, digest).hexdigest()
    manifest = work / 'metadata/manifest.json'
    require(manifest.stat().st_size <= 1 << 20)
    meta = json.loads(manifest.read_bytes())
    require(meta['schema'] == 1 and meta['name'] == 'blender' and meta['platform'] == platform)
    require(meta['version'] == version and meta['sha256'] == digest)
    require(libraries and meta['libraries'] == libraries)


# No user input or user startup scripts are evaluated by this probe.
CYCLES_PROBE = '''import bpy
s = bpy.context.scene
s.render.engine = 'CYCLES'
s.cycles.device = 'CPU'
s.cycles.samples = 1
s.cycles.use_denoising = False
s.render.resolution_x = s.render.resolution_y = 16
s.render.resolution_percentage = 100
if 'FINISHED' not in bpy.ops.render.render(): raise RuntimeError()
print('CATS_RUNTIME_OK', bpy.app.version_string.split()[0])'''


def check_runtime(work, root, version, deadline):
    binary = work / root / 'blender'
    launcher = work / 'run'
    # The executable and private library path must move together after the probe.
    launcher.write_text('#!/bin/sh\nbase=${0%/*}\nexport LD_LIBRARY_PATH="$base/lib"\nexec "$base/' + root + '/blender" "$@"\n')
    launcher.chmod(0o700)
    env = {'PATH': '/usr/bin:/bin', 'HOME': str(work), 'LANG': 'C.UTF-8', 'LD_LIBRARY_PATH': str(work / 'lib')}
    for code, argv in [(32, ['/lib64/ld-linux-x86-64.so.2', '--list', str(binary)]),
                       (33, [str(launcher), '-b', '--factory-startup', '--disable-autoexec', '--python-exit-code', '17', '--python-expr', CYCLES_PROBE])]:
        try:
            remaining = min(25, deadline - time.monotonic() - 0.5)
            if remaining <= 0:
                sys.exit(34)
            result = subprocess.run(argv, cwd=work, env=env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=remaining)
            require(result.returncode == 0)
            if code == 32:
                require(b'not found' not in result.stdout)
            if code == 33:
                require(('CATS_RUNTIME_OK ' + version).encode() in result.stdout.splitlines())
        except subprocess.TimeoutExpired:
            sys.exit(34)
        except Exception:
            sys.exit(code)


def prepare_runtime(target, size, expected, platform, seconds):
    start = time.monotonic()
    signal.signal(signal.SIGALRM, lambda *_: sys.exit(34))
    request = json.loads(sys.stdin.read(24577))
    r, version = request['runtime'], request['version']
    require(r['profile'] == 'blender-cycles-v1' and platform == 'linux-x64')
    require(re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version) and re.fullmatch(r'[a-f0-9]{64}', r['sha256']))
    root = 'blender-' + version + '-linux-x64'
    base = Path(target).parent
    require(Path(target).name == root + '.tar.xz')
    app = fetch_object(target, size, expected, request['app'])
    libs = base.parent / r['sha256'] / 'runtime.tar.gz'
    try:
        dep = fetch_object(str(libs), r['bytes'], r['sha256'], request['libs'])
    except Exception:
        sys.exit(30)
    elapsed = int((time.monotonic() - start) * 1000)
    # The downloader holds both digest locks for this process. Rebuild from the
    # rehashed archives, not a potentially modified previous installation.
    dest = base / ('env-' + r['sha256'])
    try:
        with tempfile.TemporaryDirectory(dir=base, prefix='.prepare-') as tmp:
            work = Path(tmp) / 'new'
            work.mkdir()
            try:
                unpack_libraries(libs, work, version, platform, expected)
            except Exception:
                sys.exit(30)
            unpack_application(target, work, root)
            check_runtime(work, root, version, start + seconds)
            old = Path(tmp) / 'old'
            if os.path.lexists(dest):
                require(not dest.is_symlink() and dest.is_dir())
                dest.rename(old)
            try:
                work.rename(dest)
            except OSError:
                if old.exists():
                    old.rename(dest)
                raise
    except Exception:
        sys.exit(31)
    return 'ready %d %d %d' % (app == 'reused', dep == 'reused', elapsed)
