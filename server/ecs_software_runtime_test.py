"""Linux guest tests: real archive I/O and cache, no credentials or network."""
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile


source = Path(__file__).resolve().parent
program = (source / 'ecs_software_runtime.py').read_text() + '\n' + (source / 'ecs_software.py').read_text()
root = 'blender-4.5.18-linux-x64'
# Replace only the trusted application processes; inspect the invocation contract.
mock = '''
import subprocess, sys
case = sys.argv.pop()
def run(argv, **kw):
    assert kw['env']['LD_LIBRARY_PATH'].endswith('/lib')
    assert kw['timeout'] <= 25 and kw['stdin'] == subprocess.DEVNULL
    if argv[0] == '/lib64/ld-linux-x86-64.so.2':
        assert argv[1] == '--list' and argv[2].endswith('/blender')
        out = b'libXrender.so.1 => not found' if case == 'missing' else b'ok'
    else:
        assert '--factory-startup' in argv and '--disable-autoexec' in argv
        if case == 'timeout': raise subprocess.TimeoutExpired('probe', 1)
        out = b'CATS_RUNTIME_OK 4.5.18\\n' if case != 'wrong-version' else b'CATS_RUNTIME_OK 4.5.17\\n'
    return subprocess.CompletedProcess(argv, 0, out)
subprocess.run = run
'''


def archive(entries, compression):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w:' + compression) as t:
        for name, content in entries:
            info = tarfile.TarInfo(name)
            if isinstance(content, str):
                info.type, info.linkname = tarfile.SYMTYPE, content
                t.addfile(info)
            else:
                info.size = len(content)
                info.mode = 0o755
                t.addfile(info, io.BytesIO(content))
    return buf.getvalue()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def exercise(directory, case, expected):
    entries = [(root + '/blender', b'fake binary'), (root + '/lib/tool', 'other')]
    if case == 'traversal':
        entries.append((root + '/../bad', b'bad'))
    if case == 'link':
        entries.append((root + '/link', '/etc/passwd'))
    app = archive(entries, 'xz')
    library = 'libc.so.6' if case == 'libc' else 'libXrender.so.1'
    meta = dict(schema=1, name='blender', version='4.5.18', platform='linux-x64',
                sha256='0'*64 if case == 'mismatch' else digest(app), libraries={library: digest(b'lib')})
    files = [('metadata/manifest.json', json.dumps(meta).encode()), ('lib/' + library, b'changed' if case == 'badlib' else b'lib')]
    if case == 'symlink':
        files.append(('lib/escape', '../file'))
    if case == 'duplicate':
        files.append(files[-1])
    libs = archive(files, 'gz')
    appdir = directory / digest(app)
    libdir = directory / digest(libs)
    appdir.mkdir(exist_ok=True)
    libdir.mkdir(exist_ok=True)
    target = appdir / (root + '.tar.xz')
    target.write_bytes(app)
    (libdir / 'runtime.tar.gz').write_bytes(libs)
    private = 'no-network-or-disclosure'
    request = json.dumps(dict(app=private, libs=private, version='4.5.18', runtime=dict(
        profile='blender-cycles-v1', bytes=len(libs), sha256=digest(libs))))
    reply = subprocess.run([sys.executable, '-ISB', '-c', mock + program, str(target), str(len(app)), digest(app),
                            'linux-x64', '10', 'runtime', case], input=request, capture_output=True, text=True, timeout=15)
    assert reply.returncode == expected, (case, reply)
    assert not reply.stderr and private not in reply.stdout
    path = appdir / ('env-' + digest(libs))
    assert not list(appdir.glob('.prepare-*'))
    if expected:
        assert reply.stdout == '' and not path.exists()
    else:
        assert re.fullmatch(r'ready 1 1 [0-9]+\n', reply.stdout)
        assert (path / 'lib' / library).read_bytes() == b'lib'
        assert 'LD_LIBRARY_PATH' in (path / 'run').read_text()
        (path / 'lib' / library).write_bytes(b'changed')


for case, code in [('ok', 0), ('traversal', 31), ('link', 31), ('mismatch', 30), ('badlib', 30), ('duplicate', 30),
                   ('symlink', 30), ('libc', 30), ('missing', 32), ('wrong-version', 33), ('timeout', 34)]:
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), case, code)
        if code == 0:
            exercise(Path(tmp), case, code)
