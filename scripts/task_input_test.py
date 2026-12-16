"""Local-only CLI and Linux receiver contract, with tiny synthetic parts."""
import contextlib
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import task_input as cli


class TaskInput(unittest.TestCase):
    @patch.object(cli, 'PART', 4)
    def test_resume(self):
        data = b'abcdefghij'
        parts = {1: data[:4]}
        digests = [cli.fingerprint(data[i:i + 4]) for i in range(0, len(data), 4)]

        def api(action, **fields):
            self.assertEqual(fields['id'], 'example')
            if action == 'status':
                return dict(ready=False, uploaded=[1], size=len(data), digests=digests, expires='soon')
            if action == 'put':
                self.assertNotIn(fields['part'], parts)
                return dict(url=fields['part'])
            self.assertEqual(action, 'complete')
            self.assertEqual(b''.join(parts.values()), data)
            return dict(ready=True)

        def put(n, chunk, digest):
            self.assertEqual(cli.fingerprint(chunk), digests[n - 1])
            parts[n] = chunk

        with tempfile.TemporaryFile() as src, patch.object(cli, 'put', put), contextlib.redirect_stdout(io.StringIO()):
            src.write(data)
            src.seek(0)
            cli.upload(api, src, 'example')
            src.seek(0)
            src.write(b'X')
            src.seek(0)
            with self.assertRaises(SystemExit):
                cli.upload(api, src, 'example')

    @unittest.skipUnless(os.name == 'posix', 'Linux rental script')
    def test_machine(self):
        from server import task_input_pull as remote
        data = b'firstlast'
        grant = 'https://test.invalid/bucket/input?signature=test'
        with tempfile.TemporaryDirectory() as tmp, patch.object(remote.http.client, 'HTTPSConnection') as conn, contextlib.redirect_stdout(io.StringIO()):
            target = Path(tmp) / 'example'
            partial = Path(tmp) / 'example.partial'
            response = conn.return_value.getresponse.return_value

            def transfer(start, end, body, status=206):
                span = f'{start}-{end}'
                response.status = status
                response.getheader.side_effect = {'Content-Range': f'bytes {span}/9', 'Content-Length': str(end + 1 - start)}.get
                response.read.side_effect = io.BytesIO(body).read
                hashes = [cli.fingerprint(data[i:i+5])[32:] for i in (0, 5)]
                remote.pull(tmp, target.name, 9, start, end, cli.fingerprint(data[start:end + 1])[32:], grant, 5, hashes, 60)

            transfer(0, 4, data[:5])
            conn.return_value.request.assert_called_once_with('GET', '/bucket/input?signature=test', headers={'Range': 'bytes=0-4'})
            transfer(0, 4, b'')
            self.assertEqual(conn.call_count, 1)
            for body, status in [(b'xxxx', 206), (b'la', 206), (b'last', 302)]:
                with self.assertRaises(ValueError):
                    transfer(5, 8, body, status)
                self.assertFalse(target.exists())
                self.assertEqual(partial.read_bytes(), data[:5])
            transfer(5, 8, data[5:])
            self.assertFalse(partial.exists())
            self.assertEqual(target.read_bytes(), data)
            target.rename(partial)
            target.symlink_to(partial)
            with self.assertRaises(OSError):
                transfer(0, 4, b'')

    @unittest.skipUnless(os.name == 'posix', 'Linux rental script')
    def test_final_pass_detects_changed_prefix_and_repairs_only_bad_range(self):
        from server import task_input_pull as remote
        data = b'AAAABBBBcc'
        hashes = [cli.fingerprint(data[i:i+4])[32:] for i in range(0, len(data), 4)]
        with tempfile.TemporaryDirectory() as tmp, patch.object(remote.http.client, 'HTTPSConnection') as conn:
            partial = Path(tmp) / 'input.partial'
            target = Path(tmp) / 'input'
            partial.write_bytes(data)

            def part(n, budget=0):
                start, end = n * 4, min(len(data), n * 4 + 4) - 1
                with contextlib.redirect_stdout(io.StringIO()) as out:
                    remote.pull(tmp, 'input', len(data), start, end, hashes[n],
                                'https://test.invalid/input', 4, hashes, budget)
                return out.getvalue().strip()

            self.assertEqual(part(2), 'verify 1')
            self.assertFalse(target.exists())
            with partial.open('r+b') as stream:
                stream.write(b'X')
            self.assertEqual(part(2), 'repair 1')
            self.assertFalse(target.exists())
            response = conn.return_value.getresponse.return_value
            response.status = 206
            response.getheader.side_effect = {'Content-Range': 'bytes 0-3/10', 'Content-Length': '4'}.get
            response.read.side_effect = io.BytesIO(data[:4]).read
            self.assertEqual(part(0), hashes[0])
            self.assertEqual(partial.read_bytes(), data)
            self.assertEqual(part(2), 'verify 1')
            self.assertEqual(part(2), 'verify 2')
            self.assertEqual(part(2), hashes[2])
            self.assertEqual(target.read_bytes(), data)
            self.assertFalse((Path(tmp) / 'input.verify').exists())
            conn.return_value.request.assert_called_once_with('GET', '/input?', headers={'Range': 'bytes=0-3'})

    @patch.object(cli.time, 'sleep')
    def test_cli_verification(self, _sleep):
        calls = []
        replies = iter([{}, {}, {'verified_parts': 1}, {'repair_part': 1}, {},
                        {'verified_parts': 2}, {'path': '/verified'}])

        def fetch(n):
            calls.append(n)
            return next(replies)

        with contextlib.redirect_stdout(io.StringIO()) as out:
            cli.pull_verified(fetch, 3)
            self.assertEqual(calls, [1, 2, 3, 3, 1, 3, 3])
            self.assertIn('/verified', out.getvalue())
            with self.assertRaises(SystemExit):
                cli.pull_verified(lambda n: {'repair_part': 1}, 1)
            with self.assertRaises(SystemExit):
                cli.pull_verified(lambda n: {'verified_parts': 1}, 2)
