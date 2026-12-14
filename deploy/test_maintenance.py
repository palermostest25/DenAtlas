import json
import os
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import patch
from types import SimpleNamespace

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import maintenance as ops
from schedule import units


class Maintenance(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(directory.name)
        Path('data/assets').mkdir(parents=True)
        Path('data/assets/file').write_bytes(b'private attachment')
        database = sqlite3.connect('data/db.db')
        database.executescript("CREATE TABLE history(note); INSERT INTO history VALUES ('saved');")
        database.close()
        self.key = os.urandom(32)
        self.old = 'ghcr.io/example/web@sha256:' + '1' * 64
        self.new = self.old.replace('1', '2')
        ops.ENV.write_text('DENATLAS_IMAGE=' + self.old + '\nSECRET=private credential\n')
        self.directory = Path('backups')
        self.directory.mkdir()
        self.args = SimpleNamespace(command='update', destination=self.directory, mount=None,
                                    public=Path('public'), release=Path('release'), apply=True, keep=0)
        signing = Ed25519PrivateKey.generate()
        self.args.public.write_bytes(signing.public_key().public_bytes_raw())
        release = {'from': self.old, 'image': self.new, 'channel': 'stable', 'version': 'v1.0.1',
                   'healthy': True, 'expires': time.time() + 60, 'migration': 'none',
                   'platform': 'linux/' + {'x86_64': 'amd64', 'aarch64': 'arm64'}[ops.platform.machine()],
                   'schema': ops.schema(Path.cwd()), 'changelog': 'fix'}
        self.args.release.write_text(json.dumps(release))
        Path('release.sig').write_bytes(signing.sign(self.args.release.read_bytes()))

    def test_round_trip(self):
        with tempfile.TemporaryDirectory() as temporary:
            archive, _ = ops.snapshot(self.directory, self.key, self.old, Path(temporary))
        self.assertNotIn(b'private', archive.read_bytes())
        restored = Path('fresh')
        ops.restore(archive, restored, self.key)
        self.assertEqual((restored / '.env').read_bytes(), ops.ENV.read_bytes())
        self.assertEqual((restored / 'data/assets/file').read_bytes(), b'private attachment')
        database = sqlite3.connect(restored / 'data/db.db')
        self.assertEqual(database.execute('SELECT note FROM history').fetchone(), ('saved',))
        database.close()
        with self.assertRaises(ValueError):
            ops.restore(archive, restored, self.key)
        with self.assertRaises(ops.InvalidTag):
            ops.restore(archive, Path('bad'), os.urandom(32))
        archive.write_bytes(archive.read_bytes() + b'x')
        with self.assertRaises(ops.InvalidTag):
            ops.restore(archive, Path('bad'), self.key)
        self.assertFalse(Path('bad').exists())

    def test_tampering(self):
        self.args.release.write_bytes(b'{}')
        with self.assertRaises(ops.InvalidSignature):
            ops.maintain(self.args, self.key)

    def test_schedule(self):
        options = dict(destination=Path('/srv/backups'), key=Path('/private/key'))
        def generate(job, at):
            return units(job, Path('/srv/atlas'), Path('/opt/venv/bin/python'), options, at)
        backup = generate('backup', '02:00')
        self.assertIn('--keep 30', backup['service'])
        self.assertIn('Persistent=true', backup['timer'])
        with self.assertRaises(ValueError):
            generate('update', '04:00')
        options.update(public=Path('/etc/public'), release=Path('/srv/release'))
        self.assertIn('Persistent=false', generate('update', '04:00')['timer'])
        with self.assertRaises(ValueError):
            generate('update', '24:01')
        options['destination'] = Path('/srv/%h')
        with self.assertRaises(ValueError):
            generate('update', '04:00')

    def test_mount(self):
        self.args.mount = self.directory
        with self.assertRaisesRegex(ValueError, 'mount missing'):
            ops.maintain(self.args, self.key)

    @patch.object(ops, 'docker')
    def test_update(self, docker):
        def emulate(*args):
            if args[0] == 'inspect':
                return ops.ENV.read_text().splitlines()[0].split('=')[1] + ' healthy'
            return 'container' if args[-2:] == ('-q', 'web') and '--status' not in args else ''

        docker.side_effect = emulate
        ops.maintain(self.args, self.key)
        self.assertIn(self.new, ops.ENV.read_text())
        self.assertFalse(ops.STATE.exists())
        docker.reset_mock()
        ops.maintain(self.args, self.key)
        self.assertEqual(docker.call_count, 2)
        self.assertEqual(docker.call_args.args[0], 'inspect')

    def test_failures(self):
        for failure in ('pull', 'health', 'backup'):
            with self.subTest(failure=failure), patch.object(ops, 'compose', return_value=''), \
                    patch.object(ops, 'check_running'), patch.object(ops, 'docker') as docker, \
                    patch.object(ops, 'start') as start, patch.object(ops, 'snapshot', wraps=ops.snapshot) as backup:
                if failure == 'pull':
                    docker.side_effect = OSError()
                elif failure == 'health':
                    start.side_effect = [OSError(), None]
                else:
                    backup.side_effect = OSError('disk full')
                with self.assertRaises(OSError):
                    ops.maintain(self.args, self.key)
                self.assertIn(self.old, ops.ENV.read_text())
                start.assert_called_with(self.old)
                with self.assertRaisesRegex(ValueError, 'journal'):
                    ops.maintain(self.args, self.key)
                ops.STATE.unlink()
