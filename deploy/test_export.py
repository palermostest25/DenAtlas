import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from export import export


class ExportTest(unittest.TestCase):
    def test_snapshot_is_scoped_and_checksums_cover_exact_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "db.db"
            target = Path(directory) / "portable"
            connection = sqlite3.connect(database)
            connection.executescript("CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES ('one'),('two');")
            migrations = Path(__file__).resolve().parents[1] / "packages/db/drizzle"
            for filename in ("0088_add_chat_tables.sql", "0099_atlas_evidence.sql"):
                connection.executescript((migrations / filename).read_text())
            for owner in ("one", "two"):
                connection.execute("INSERT INTO atlasReceipts VALUES(?,?,?,'原文',NULL,'Manual',NULL,NULL,'[]','2026')", (owner, owner, owner))
                connection.execute("INSERT INTO atlasEvidence(owner,receipt,entity,title,body) VALUES(?,?,?,'title','body')", (owner, owner, owner))
                connection.execute("INSERT INTO chatSessions VALUES(?,'thread',?,1,1)", (owner, owner))
                connection.execute("INSERT INTO chatMessages VALUES(?,?,'user',?,NULL,1)", (owner, owner, owner))
            connection.commit()
            connection.close()
            export(database, "one", target)
            files = json.loads((target / "manifest.json").read_text())["files"]
            self.assertEqual(len(files), 3)
            for name, entry in files.items():
                contents = (target / name).read_bytes()
                self.assertEqual(entry["sha256"], hashlib.sha256(contents).hexdigest())
                self.assertEqual(entry["rows"], 1)
                self.assertNotIn(b"two", contents)
            with self.assertRaises(ValueError):
                export(database, "two", target)
            with self.assertRaises(ValueError):
                export(database, "missing", target.parent / "missing")
