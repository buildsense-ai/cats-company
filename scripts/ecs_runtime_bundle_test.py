"""Offline unit tests. Both Linux render tests are mandatory inside the publisher."""

import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import ecs_runtime_bundle as builder


class RuntimeBundleTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_verify_before_unpack(self):
        archive = self.root / 'wrong.tar.xz'
        archive.write_bytes(b'bad')
        with patch.object(builder, 'ARCHIVE_SIZE', 3), patch('subprocess.run') as run:
            with self.assertRaisesRegex(ValueError, 'digest'):
                builder.unpack(archive, self.root)
            run.assert_not_called()

    def test_bad_signature_stops_before_packages(self):
        with patch.object(builder, 'download', return_value=b'invalid') as fetch, \
                patch('subprocess.check_output', side_effect=subprocess.CalledProcessError(1, 'gpgv')):
            with self.assertRaises(subprocess.CalledProcessError):
                builder.index('https://example.invalid', 'jammy', set(), self.root)
            self.assertEqual(fetch.call_count, 1)

    def test_digest_and_size_required(self):
        with patch('urllib.request.build_opener') as opener:
            response = opener.return_value.open.return_value.__enter__.return_value
            response.url, response.status = 'https://example.invalid', 200
            response.read.return_value = b'abc'
            for size, digest in [(4, builder.sha(b'abc')), (3, builder.sha(b'bad')), (2, None)]:
                with self.subTest(size=size), self.assertRaises(ValueError):
                    builder.download(response.url, size, digest)

    def test_transitive_closure_and_wrong_soname(self):
        app = self.root / 'app'
        (app / 'lib').mkdir(parents=True)
        (app / 'blender').touch()
        (app / 'lib/libMaterialXRenderGlsl.so.1').touch()
        libraries = ['libX11.so.6', 'libxcb.so.1']
        for name in libraries:
            folder = self.root / builder.PROVIDERS[name] / 'usr/lib/x86_64-linux-gnu'
            folder.mkdir(parents=True)
            (folder / name).write_bytes(name.encode())
        needed = {'blender': ['libc.so.6', libraries[0]], libraries[0]: [libraries[1]],
                  libraries[1]: [libraries[0]]}

        def dynamic(path):
            return [path.name], needed.get(path.name, [])

        with patch.object(builder, 'EXTRA', set()), patch.object(builder, 'dynamic', dynamic):
            self.assertEqual(set(builder.closure(app, self.root)), set(libraries))
            needed['blender'] = ['libcuda.so.1']
            with self.assertRaisesRegex(ValueError, 'unapproved'):
                builder.closure(app, self.root)
        with patch.object(builder, 'EXTRA', {libraries[0]}), \
                patch.object(builder, 'dynamic', return_value=(['libc.so.6'], [])):
            with self.assertRaisesRegex(ValueError, 'SONAME'):
                builder.closure(app, self.root)

    def test_archive_is_deterministic_and_flat(self):
        files = {'metadata/manifest.json': b'{}', 'lib/libX11.so.6': b'data'}
        data = builder.bundle(files)
        self.assertEqual(data, builder.bundle(dict(reversed(list(files.items())))))
        self.assertEqual(data[4:8], bytes(4))
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as tar:
            self.assertEqual(tar.getnames(), sorted(files))
            for info in tar:
                self.assertTrue(info.isreg())
                self.assertEqual((info.mode, info.mtime, info.uid, info.gid), (0o644, 0, 0, 0))
                self.assertEqual(tar.extractfile(info).read(), files[info.name])

    def test_deny_paths_drivers_and_limits(self):
        for path in ['lib/libcuda.so.1', 'lib/ld-linux-x86-64.so.2', 'lib/libc.so.6',
                     'lib/libstdc++.so.6', 'etc/passwd', 'metadata/.env', 'metadata/x/y',
                     'metadata/a\nb', 'metadata/' + 'x' * 128, '/metadata/ok', 'metadata/..']:
            with self.subTest(path=path), self.assertRaises(ValueError):
                builder.bundle({path: b'x'})
        with self.assertRaises(ValueError):
            builder.bundle({f'metadata/{i}': b'x' for i in range(257)})
        with patch.object(builder, 'MIB', 1):
            with self.assertRaisesRegex(ValueError, 'file limit'):
                builder.bundle({'metadata/test': bytes(65)})
            with self.assertRaisesRegex(ValueError, 'bundle limit'):
                builder.bundle({f'metadata/{i}': bytes(64) for i in range(5)})

    def test_manifest_binds_primary_and_libraries(self):
        records = {'libx11-6': {'version': '1'}, 'base-files': {}, 'libc6': {}}
        with patch.object(builder, 'member', return_value=Path(__file__)):
            files = builder.payload({'libX11.so.6': b'data'}, records, self.root)
        manifest = json.loads(files['metadata/manifest.json'])
        self.assertEqual(manifest['sha256'], builder.ARCHIVE_SHA)
        self.assertEqual(manifest['libraries'], {'libX11.so.6': builder.sha(b'data')})
        self.assertEqual(set(manifest['packages']), {'libx11-6', 'base-files'})
        self.assertIn('metadata/copyright-libx11-6', files)

    def test_no_output_when_second_render_fails(self):
        output = self.root / 'runtime.tar.gz'
        with patch.object(builder, 'verify', side_effect=[None, ValueError('render failed')]):
            with self.assertRaisesRegex(ValueError, 'render failed'):
                builder.publish(self.root, output, self.root, b'invalid')
        self.assertEqual(list(self.root.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
