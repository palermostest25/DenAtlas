"""Read-only Linux file metadata exporter. State belongs on private local storage."""

import argparse
import contextlib
import datetime
import fnmatch
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import time


DIRECTORY = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
PRIVATE = re.compile(
    r"^\.|[\x00-\x1f\x7f\\]|credential|password|passwd|secret|token|vault|keychain|"
    r"confidential|business|tax(?:es|return|\d|\b|_)|private|browser|chrome|firefox|"
    r"^(?:etc|proc|sys|dev|boot|root|var|windows|appdata|library|system.*|"
    r"program files.*|user data|profiles?|node_modules|lost\+found|\$recycle.bin)$|"
    r"^keys?$|api[_ -]?key|^id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:key|pem|p12|pfx|ppk|gpg|asc|jks|"
    r"kdbx?|1pux|env|db\d*|sqlite\d*|sql|mdb|accdb|db3)(?:$|[.-])",
    re.IGNORECASE,
)


def allowed(path, patterns):
    return not any(
        PRIVATE.search(part) or any(fnmatch.fnmatchcase(part, pattern) for pattern in patterns)
        for part in path.split("/")
    ) and not any(fnmatch.fnmatchcase(path, pattern) for pattern in patterns)


def mount_id(descriptor):
    with open(f"/proc/self/fdinfo/{descriptor}", encoding="ascii") as details:
        for line in details:
            if line.startswith("mnt_id:"):
                return int(line.split()[1])
    raise ValueError("cannot verify mount")


@contextlib.contextmanager
def directory(root, relative, device):
    descriptor = os.dup(root)
    try:
        if relative:
            for component in relative.split("/"):
                if component in ("", ".", ".."):
                    raise ValueError("unsafe directory")
                child = os.open(component, DIRECTORY, dir_fd=descriptor)
                os.close(descriptor)
                descriptor = child
                if os.fstat(descriptor).st_dev != device or mount_id(descriptor) != mount_id(root):
                    raise ValueError("mount changed")
        yield descriptor
    finally:
        os.close(descriptor)


def metadata(parent, name, device):
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if info.st_dev != device or not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
        return None
    if not os.access(name, os.R_OK, dir_fd=parent, follow_symlinks=False):
        raise PermissionError
    return info


def emit(args, path, info):
    modified = datetime.datetime.fromtimestamp(info.st_mtime, datetime.UTC).isoformat()
    name = path.rsplit("/", 1)[-1]
    text = (
        f"{path}\nRoot: {args.root_id}; share: {args.share}; dataset: {args.dataset}\n"
        f"Name: {name}; extension: {os.path.splitext(name)[1]}; "
        f"size: {info.st_size} bytes; modified: {modified}"
    )
    identity = hashlib.sha256(f"{args.root_id}\0{path}".encode()).hexdigest()
    print(json.dumps({"text": text, "source": "filesystem", "externalId": identity}))


def sync(db, args, root):
    info = os.fstat(root)
    scope = json.dumps([1, str(args.root), info.st_dev, info.st_ino, args.root_id,
                        args.share, args.dataset, sorted(args.exclude)])
    db.executescript("""
        PRAGMA cache_size=-2048;
        PRAGMA temp_store=FILE;
        CREATE TABLE IF NOT EXISTS job(scope TEXT, generation INTEGER, running INTEGER);
        CREATE TABLE IF NOT EXISTS pending(path TEXT PRIMARY KEY) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS files(
            path TEXT PRIMARY KEY, size INTEGER, modified INTEGER, seen INTEGER
        ) WITHOUT ROWID;
    """)
    job = db.execute("SELECT * FROM job").fetchone()
    if job and job[0] != scope:
        raise ValueError("source or settings changed")
    if args.search:
        if not job or job[2]:
            raise ValueError("no complete index")
        rows = db.execute("SELECT path FROM files WHERE seen=? AND instr(lower(path), lower(?))",
                          (job[1], args.search))
        for (path,) in rows:
            folder, _, name = path.rpartition("/")
            if not name or not allowed(path, args.exclude):
                continue
            with directory(root, folder, info.st_dev) as parent:
                current = metadata(parent, name, info.st_dev)
                if current and stat.S_ISREG(current.st_mode):
                    emit(args, path, current)
        return
    if not job:
        db.execute("INSERT INTO job VALUES (?, 0, 0)", (scope,))
    if not job or not job[2]:
        db.execute("UPDATE job SET generation=generation+1, running=1")
        db.execute("INSERT INTO pending VALUES ('')")
        db.commit()
    generation = db.execute("SELECT generation FROM job").fetchone()[0]
    visited = emitted = 0
    start = time.monotonic()

    def checkpoint(status):
        sys.stdout.flush()
        db.commit()
        print(json.dumps(dict(status=status, generation=generation, visited=visited,
                              emitted=emitted)), file=sys.stderr, flush=True)

    while row := db.execute("SELECT path FROM pending LIMIT 1").fetchone():
        folder = row[0]
        with directory(root, folder, info.st_dev) as parent, os.scandir(parent) as entries:
            for entry in entries:
                name = entry.name
                path = f"{folder}/{name}" if folder else name
                path.encode("utf-8")
                if PRIVATE.search(name) or (args.exclude and not allowed(path, args.exclude)):
                    continue
                current = metadata(parent, name, info.st_dev)
                if current is None:
                    continue
                if stat.S_ISDIR(current.st_mode):
                    db.execute("INSERT OR IGNORE INTO pending VALUES (?)", (path,))
                else:
                    previous = db.execute("SELECT size, modified, seen FROM files WHERE path=?",
                                          (path,)).fetchone()
                    if previous and previous[2] == generation:
                        continue
                    version = (current.st_size, current.st_mtime_ns)
                    if not previous or previous[:2] != version or previous[2] != generation - 1:
                        emit(args, path, current)
                        emitted += 1
                        db.execute("INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?)",
                                   (path, *version, generation))
                    else:
                        db.execute("UPDATE files SET seen=? WHERE path=?", (generation, path))
                visited += 1
                if args.rate:
                    delay = visited / args.rate - (time.monotonic() - start)
                    if delay > 0:
                        time.sleep(delay)
                if args.limit and emitted >= args.limit:
                    checkpoint("paused")
                    return
                if visited % 1000 == 0:
                    checkpoint("running")
        db.execute("DELETE FROM pending WHERE path=?", (folder,))
    db.execute("UPDATE job SET running=0")
    checkpoint("complete")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--root-id", required=True)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--share", default="unknown")
    parser.add_argument("--dataset", default="unknown")
    parser.add_argument("--exclude", action="append", default=[])
    parser.add_argument("--limit", type=int, help="pause after N emitted records")
    parser.add_argument("--rate", type=int, help="accepted entries per second")
    parser.add_argument("--search", help="local path substring in completed scan")
    args = parser.parse_args()
    os.umask(0o077)
    if os.geteuid() == 0 or args.root.absolute() != args.root.resolve(strict=True):
        raise ValueError("use unprivileged account and canonical root")
    args.root = args.root.absolute()
    if args.root == Path("/") or args.state.resolve().is_relative_to(args.root):
        raise ValueError("invalid scope")
    if not all(re.fullmatch(r"[\w-][\w .-]*(?:/[\w-][\w .-]*)*", label)
               for label in (args.root_id, args.share, args.dataset)):
        raise ValueError("invalid label")
    if any(value is not None and value <= 0 for value in (args.limit, args.rate)):
        raise ValueError("invalid limit")
    args.state.mkdir(mode=0o700, exist_ok=True)
    owner = args.state.lstat()
    if not stat.S_ISDIR(owner.st_mode) or owner.st_uid != os.geteuid() or owner.st_mode & 0o077:
        raise ValueError("state must be private")
    root = os.open("/", DIRECTORY)
    try:
        for component in args.root.parts[1:]:
            child = os.open(component, os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root)
            os.close(root)
            root = child
        readable = os.open(".", DIRECTORY, dir_fd=root)
        os.close(root)
        root = readable
        with contextlib.closing(sqlite3.connect(args.state / "index.sqlite")) as db:
            db.execute("PRAGMA locking_mode=EXCLUSIVE")
            sync(db, args, root)
    finally:
        os.close(root)


if __name__ == "__main__":
    try:
        main()
    except (OSError, sqlite3.Error, ValueError, OverflowError, KeyboardInterrupt) as error:
        print(json.dumps(dict(status="incomplete", error=type(error).__name__)), file=sys.stderr)
        sys.exit(1)
