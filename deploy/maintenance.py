"""Host-only DenAtlas maintenance. Run from the Compose project directory."""

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import sqlite3
import subprocess
import tempfile
import time
import zipfile

from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes


DATA = Path('data')
ENV = Path('.env')
STATE = Path('.maintenance.json')
IMAGE = r'ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def checksum(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def schema(root):
    database = root / 'data/db.db'
    require(database.is_file() and database.stat().st_size, 'missing database')
    connection = sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)
    try:
        require(connection.execute('PRAGMA integrity_check').fetchall() == [('ok',)],
                'database integrity failure')
        rows = connection.execute('SELECT sql FROM sqlite_schema ORDER BY type,name').fetchall()
        require(rows, 'empty schema')
        return hashlib.sha256(json.dumps(rows).encode()).hexdigest()
    finally:
        connection.close()


def transfer(source, target, cipher, remaining):
    while remaining > 0:
        chunk = source.read(min(remaining, 1024 * 1024))
        require(chunk, 'truncated archive')
        target.write(cipher.update(chunk))
        remaining -= len(chunk)
    target.write(cipher.finalize())


def restore(archive, destination, key):
    require(not os.path.lexists(destination), 'restore destination exists')
    with tempfile.TemporaryDirectory(dir=destination.parent) as scratch:
        root = Path(scratch) / 'restore'
        root.mkdir()
        with archive.open('rb') as source, tempfile.TemporaryFile(dir=scratch) as plain:
            nonce = source.read(12)
            length = source.seek(-16, 2) - 12
            cipher = Cipher(algorithms.AES(key), modes.GCM(nonce, source.read(16)))
            source.seek(12)
            transfer(source, plain, cipher.decryptor(), length)
            with zipfile.ZipFile(plain) as bundle:
                require(bundle.getinfo('manifest.json').compress_type == zipfile.ZIP_STORED,
                        'compressed manifest not supported')
                manifest = json.loads(bundle.read('manifest.json'))
                for member in bundle.infolist():
                    path = Path(member.filename)
                    require(not path.is_absolute() and '..' not in path.parts and
                            (path in (ENV, Path('manifest.json')) or DATA in path.parents)
                            and member.compress_type == zipfile.ZIP_STORED, 'unsafe archive entry')
                    target = root / path
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with target.open('xb') as output, bundle.open(member) as content:
                        shutil.copyfileobj(content, output)
        require(manifest['files'] == inventory(root), 'checksum mismatch')
        require(manifest['schema'] == schema(root), 'schema mismatch')
        root.rename(destination)
        return manifest


def inventory(root):
    files = {'.env': checksum(root / ENV)}
    for folder, directories, names in (root / DATA).walk(on_error=raise_error):
        for name in directories + names:
            path = folder / name
            require(not path.is_symlink() and not path.is_mount(), 'nested link or mount')
        for name in names:
            path = folder / name
            require(path.is_file(), 'special file in data')
            files[str(path.relative_to(root))] = checksum(path)
    return files


def raise_error(error):
    raise error


def snapshot(directory, key, image, scratch):
    manifest = dict(image=image, schema=schema(Path.cwd()), files=inventory(Path.cwd()),
                    connectors='bundled with image', excluded=['external indexes', 'NAS originals'])
    archive = directory / f'denatlas-{time.time_ns()}.da'
    with tempfile.TemporaryDirectory(dir=directory) as staging:
        pending = Path(staging) / 'pending'
        with tempfile.TemporaryFile(dir=scratch) as plain, pending.open('xb') as output:
            with zipfile.ZipFile(plain, 'w', strict_timestamps=False) as bundle:
                for name in manifest['files']:
                    bundle.write(name)
                bundle.writestr('manifest.json', json.dumps(manifest))
            nonce = os.urandom(12)
            output.write(nonce)
            encryptor = Cipher(algorithms.AES(key), modes.GCM(nonce)).encryptor()
            size = plain.tell()
            plain.seek(0)
            transfer(plain, output, encryptor, size)
            output.write(encryptor.tag)
            output.flush()
            os.fsync(output.fileno())
        restore(pending, scratch / 'verified', key)
        pending.rename(archive)
    print('Verified backup:', archive, archive.stat().st_size, 'bytes', flush=True)
    return archive, manifest


def docker(*args):
    return subprocess.run(['docker', *args], capture_output=True, check=True,
                          timeout=600, text=True).stdout.strip()


def compose(*args):
    return docker('compose', '--env-file', '.env', '-f', 'compose.yaml', *args)


def verify_release(path, public, image):
    raw = path.read_bytes()
    Ed25519PublicKey.from_public_bytes(public.read_bytes()).verify(
        Path(str(path) + '.sig').read_bytes(), raw)
    release = json.loads(raw)
    target = release['image']
    require(re.fullmatch(IMAGE, target) and target.split('@')[0] == image.split('@')[0]
            and (target == image or release['from'] == image) and release['channel'] == 'stable'
            and re.fullmatch(r'v\d+\.\d+\.\d+', release['version'])
            and release['migration'] == 'none' and release['healthy'] is True
            and release['platform'] == 'linux/' + {'x86_64': 'amd64', 'aarch64': 'arm64'}[platform.machine()]
            and release['expires'] > time.time() and release['changelog'], 'incompatible release')
    return release


def atomic(path, contents):
    with tempfile.NamedTemporaryFile(dir='.', delete=False) as output:
        output.write(contents)
        output.flush()
        os.fsync(output.fileno())
    os.replace(output.name, path)


def start(image):
    compose('up', '-d', '--no-deps', '--pull', 'never', '--wait', '--wait-timeout', '120', 'web')
    check_running(image)


def check_running(image):
    container = compose('ps', '-q', 'web')
    require(container and docker('inspect', '--format',
            '{{.Config.Image}} {{.State.Health.Status}}', container) == image + ' healthy',
            'web not healthy or wrong image')


def maintain(args, key):
    directory = args.destination.resolve(strict=True)
    require(directory.is_dir() and not directory.is_relative_to(DATA.resolve()) and
            not DATA.is_symlink() and not ENV.is_symlink(), 'unsafe deployment paths')
    if args.mount:
        mount = args.mount.resolve(strict=True)
        require(mount.is_mount() and directory.is_relative_to(mount), 'backup mount missing')
    original = ENV.read_bytes()
    pins = re.findall(r'^DENATLAS_IMAGE=(.*)$', original.decode(), re.M)
    require(len(pins) == 1 and re.fullmatch(IMAGE, pins[0]) and 'DENATLAS_IMAGE' not in os.environ,
            'expected one unquoted .env image digest without shell override')
    image = pins[0]
    release = None
    if args.command == 'update':
        require(not Path('.pause-updates').exists(), 'updates paused')
        release = verify_release(args.release, args.public, image)
        if release['image'] == image:
            require(not STATE.exists(), 'review previous maintenance journal first')
            check_running(image)
            print('Already on signed target')
            return
        print('Stable candidate:', release['version'], release['image'])
    size = sum(path.stat().st_size + 2048 for path in DATA.rglob('*')) + 2**26
    require(shutil.disk_usage(directory).free > size and shutil.disk_usage('.').free > 3 * size,
            'insufficient space')
    if not args.apply:
        print('Dry run:', args.command, directory)
        return
    check_running(image)
    state = dict(old=image, new=release and release['image'], timestamp=time.time())

    def stage(name):
        state['stage'] = name
        atomic(STATE, json.dumps(state).encode())
        print(name, flush=True)

    require(not STATE.exists(), 'review previous maintenance journal first')
    with tempfile.TemporaryDirectory(dir='.') as temporary:
        scratch = Path(temporary)
        stage('stopping')
        try:
            compose('stop', '-t', '90', 'web')
            require(not compose('ps', '--status', 'running', '-q', 'web'), 'web still running')
            stage('backup')
            archive, manifest = snapshot(directory, key, image, scratch)
            state['backup'] = str(archive)
            if release:
                require(manifest['schema'] == release['schema'], 'schema mismatch')
                stage('pull')
                docker('pull', '--platform', release['platform'], release['image'])
        except BaseException:
            start(image)
            raise
        if release:
            try:
                stage('deploy')
                atomic(ENV, re.sub(rb'^DENATLAS_IMAGE=.*$', b'DENATLAS_IMAGE=' + release['image'].encode(),
                                   original, flags=re.M))
                start(release['image'])
            except BaseException:
                stage('rollback')
                compose('stop', '-t', '90', 'web')
                require(schema(Path.cwd()) == manifest['schema'], 'schema changed: manual recovery required')
                atomic(ENV, original)
                start(image)
                stage('rolled-back-compatible-schema')
                raise
        else:
            start(image)
        stage('complete')
        STATE.replace('.maintenance-last.json')
        if args.keep and not release:
            backups = sorted(directory.glob('denatlas-*.da'), reverse=True)
            for old in backups[args.keep:]:
                if old != archive and re.fullmatch(r'denatlas-\d{19}\.da', old.name):
                    old.unlink()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['backup', 'restore', 'update'])
    parser.add_argument('destination', type=Path)
    parser.add_argument('--key', type=Path, required=True)
    parser.add_argument('--archive', type=Path)
    parser.add_argument('--mount', type=Path)
    parser.add_argument('--release', type=Path)
    parser.add_argument('--public', type=Path)
    parser.add_argument('--keep', type=int, default=0)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    require(args.keep >= 0 and not args.key.stat().st_mode & 0o077 and
            not args.key.resolve().is_relative_to(DATA.resolve()), 'invalid retention or key permissions/location')
    key = args.key.read_bytes()
    require(len(key) == 32, 'expected 32-byte recovery key')
    if args.command == 'restore':
        require(args.archive and not os.path.lexists(args.destination) and
                not args.destination.resolve().is_relative_to(DATA.resolve()), 'need archive and isolated destination')
        with tempfile.TemporaryDirectory(dir=args.destination.parent) as temporary:
            result = restore(args.archive, args.destination if args.apply else Path(temporary) / 'test', key)
            print('Verified schema:', result['schema'], 'image:', result['image'])
        return
    if args.command == 'update' and not (args.release and args.public):
        parser.error('update requires --release and --public')
    with Path('.maintenance.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        maintain(args, key)


if __name__ == '__main__':
    try:
        main()
    except (InvalidSignature, InvalidTag):
        raise SystemExit('Authentication failed; check key and file integrity')
    except (OSError, subprocess.SubprocessError, sqlite3.Error, zipfile.BadZipFile, KeyError) as error:
        raise SystemExit(f'Maintenance failed: {type(error).__name__}; check journal and service status')
