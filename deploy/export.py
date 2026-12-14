"""Export one owner's private Atlas evidence from a restored SQLite database."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile


def export(database, owner, destination):
    if not owner or os.path.lexists(destination):
        raise ValueError("Choose an owner and a new destination")
    connection = sqlite3.connect(database.resolve(strict=True).as_uri() + "?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute("PRAGMA trusted_schema=OFF")
        connection.execute("BEGIN")
        if not connection.execute("SELECT 1 FROM user WHERE id=?", (owner,)).fetchone():
            raise ValueError("No such owner")
        queries = {
            "captures": """SELECT id,requestId,raw,why,source,externalId,account,tasks,createdAt
                FROM atlasReceipts WHERE owner=? ORDER BY createdAt,id""",
            "evidence": """SELECT receipt,entity,title,url,body FROM atlasEvidence
                WHERE owner=? ORDER BY receipt,entity""",
            "messages": """SELECT message.id, message.chatId, message.role, message.content,
                message.metadata, message.createdAt FROM chatSessions session
                JOIN chatMessages message ON message.chatId=session.id
                WHERE session.userId=? ORDER BY message.createdAt,message.id""",
        }
        with tempfile.TemporaryDirectory(dir=destination.parent) as temporary:
            root = Path(temporary) / "export"
            root.mkdir(mode=0o700)
            files = {}
            for name, query in queries.items():
                path = root / (name + ".jsonl")
                digest = hashlib.sha256()
                count = 0
                with path.open("xb") as output:
                    for row in connection.execute(query, (owner,)):
                        line = (json.dumps(dict(row), ensure_ascii=False) + "\n").encode()
                        output.write(line)
                        digest.update(line)
                        count += 1
                files[path.name] = {"rows": count, "sha256": digest.hexdigest()}
            (root / "manifest.json").write_text(json.dumps({"version": 1, "files": files}, indent=2))
            if os.path.lexists(destination):
                raise FileExistsError(destination)
            root.rename(destination)
    finally:
        connection.close()


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("owner")
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    export(args.database, args.owner, args.destination)
