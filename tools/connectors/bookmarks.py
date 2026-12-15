"""Convert a UTF-8 Netscape bookmark export to private Atlas observations."""

import argparse
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


class Bookmarks(HTMLParser):
    def __init__(self, source):
        super().__init__()
        self.source = source
        self.stack = []
        self.folder = ""
        self.field = None
        self.current = None
        self.skipped = 0
        self.count = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("dt", "dl", "h3", "a"):
            self.flush()
            self.field = None
        if tag == "dl":
            if len(self.stack) >= 64:
                raise ValueError("Folder depth")
            self.stack.append(self.folder)
            self.folder = ""
        elif tag == "h3":
            self.folder = ""
            self.field = "folder"
        elif tag == "a":
            attrs = dict(attrs)
            self.current = dict(url=attrs.get("href") or "", added=attrs.get("add_date") or "",
                                title="", note="", folders=list(filter(None, self.stack)))
            self.field = "title"
        elif tag == "dd" and self.current:
            self.field = "note"

    def handle_endtag(self, tag):
        if tag == "dl":
            self.flush()
            if self.stack:
                self.stack.pop()
        if tag in ("dl", "a", "h3", "dd"):
            self.field = None

    def handle_data(self, data):
        if self.field == "folder":
            self.folder += data
        elif self.current and self.field:
            self.current[self.field] += data

    def flush(self):
        item, self.current = self.current, None
        if not item:
            return
        self.count += 1
        if self.count > 100000:
            raise ValueError("Record limit")
        url = item["url"]
        try:
            parts = urlsplit(url)
            _ = parts.port
            if (parts.scheme not in ("https", "http") or not parts.hostname or
                    parts.username is not None or re.search(r'[\s<>"\\\x00-\x1f\x60]', url) or
                    url.endswith((".", ",", ";", "!"))):
                raise ValueError("Unsafe URL")
        except ValueError:
            self.skipped += 1
            return
        def label(value):
            # Prevent embedded URLs in untrusted labels from creating extra entities.
            return re.sub(r"(?i)(https?)://", r"\1[:]//", " ".join(value.split()))
        lines = [url + " " + label(item["title"])]
        if item["folders"]:
            lines.append("Folder: " + " / ".join(map(label, item["folders"])))
        if item["added"].isdigit():
            lines.append("ADD_DATE: " + item["added"])
        if item["note"].strip():
            lines.append("Note: " + label(item["note"]))
        text = "\n".join(lines).strip()
        if len(text.encode("utf-16-le")) > 64000 or re.search(
                r"(?i)\b(password|api[_-]?key|access_token|token|secret|signature)\s*[:=]|"
                r"PRIVATE KEY|Bearer\s+\S+|\b(gh[pousr]_|github_pat_|sk-)[\w-]{12,}", text):
            self.skipped += 1
            return
        identity = json.dumps([url, item["folders"], item["added"]]).encode()
        print(json.dumps(dict(source=self.source, text=text, externalId=hashlib.sha256(identity).hexdigest())))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("browser", choices=["chrome", "edge", "firefox", "safari", "chromium"])
    cli.add_argument("device")
    cli.add_argument("export", type=Path)
    args = cli.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", args.device):
        cli.error("Use a short device alias")
    parser = Bookmarks(f"bookmarks:{args.browser}:{args.device}")
    try:
        with args.export.open("rb") as source:
            raw = source.read(64 * 1024 * 1024 + 1)
        if len(raw) > 64 * 1024 * 1024:
            raise ValueError("Size limit")
        parser.feed(raw.decode("utf-8-sig"))
        parser.close()
        parser.flush()
        if not parser.count:
            raise ValueError("No entries")
    except (OSError, ValueError, AssertionError):
        sys.exit("Invalid, oversized or unreadable export. Discard partial output.")
    print(f"Processed {parser.count}, skipped {parser.skipped} unsafe or unsupported entries.", file=sys.stderr)
