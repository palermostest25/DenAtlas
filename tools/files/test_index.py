import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class IndexTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir="/dev/shm")
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        self.root = self.base / "share"
        self.root.mkdir()
        self.state = self.base / "state"

    def scan(self, *options, success=True):
        result = subprocess.run(
            [sys.executable, Path(__file__).with_name("index.py"), self.root,
             "--state", self.state, "--root-id", "test", *options],
            capture_output=True, text=True, timeout=10,
        )
        self.assertEqual(result.returncode, 0 if success else 1, result.stderr)
        self.assertNotIn(str(self.base), result.stderr + result.stdout)
        return [json.loads(line) for line in result.stdout.splitlines()]

    def test_scope_and_contract(self):
        outside = self.base / "outside"
        outside.write_text("hidden")
        (self.root / "link").symlink_to(outside)
        (self.root / "directory").symlink_to(self.base)
        os.mkfifo(self.root / "pipe")
        for name in (".env", "keys.pem", "finance.sqlite-wal", "taxes", "omit.txt",
                     "passwords.csv", "credentials.json", "Business", "Firefox"):
            (self.root / name).touch()
        document = self.root / "résumé.md"
        document.write_text("never export")
        record, = self.scan("--exclude", "omit*")
        self.assertEqual(set(record), {"source", "externalId", "text"})
        self.assertEqual(record["source"], "filesystem")
        self.assertIn(document.name, record["text"])
        self.assertNotIn("never export", record["text"])
        self.scan(success=False)

    def test_incremental_resume_and_reappearance(self):
        for number in range(10):
            (self.root / str(number)).touch()
        first = self.scan("--limit", "3")
        self.assertEqual(len(first), 3)
        records = first + self.scan()
        self.assertEqual(len({row["externalId"] for row in records}), 10)
        self.assertEqual(self.scan(), [])
        target = self.root / "5"
        target.write_text("changed")
        changed, = self.scan()
        self.assertIn(changed["externalId"], {row["externalId"] for row in records})
        self.assertEqual(self.scan("--search", "5"), [changed])
        target.rename(self.base / "saved")
        self.assertEqual(self.scan(), [])
        (self.base / "saved").rename(target)
        self.assertEqual(self.scan(), [changed])

    def test_acl_and_mount_identity(self):
        document = self.root / "report"
        document.touch()
        self.scan()
        document.chmod(0)
        self.assertEqual(self.scan("--search", "report", success=False), [])
        self.scan(success=False)
        document.chmod(0o600)
        self.root.rename(self.base / "offline")
        self.scan(success=False)
        self.root.mkdir()
        self.scan(success=False)
        self.root.rmdir()
        (self.base / "offline").rename(self.root)
        self.assertEqual(self.scan(), [])

    def test_directory_swapped_during_pause(self):
        folder = self.root / "documents"
        folder.mkdir()
        (folder / "one").touch()
        (folder / "two").touch()
        self.assertEqual(len(self.scan("--limit", "1")), 1)
        folder.rename(self.base / "original")
        folder.symlink_to(self.base)
        self.assertEqual(self.scan(success=False), [])
        folder.unlink()
        (self.base / "original").rename(folder)
        self.assertEqual(len(self.scan()), 1)

    def test_refuse_nested_state(self):
        self.state = self.root / "internal"
        self.scan(success=False)
        self.assertFalse(self.state.exists())


if __name__ == "__main__":
    unittest.main()
