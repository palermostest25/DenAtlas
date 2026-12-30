"""A made-up DenAtlas server for the app's tests. Nothing in it is real.

It keeps to the shapes of apps/web/server/atlasApi.ts and atlasConverse.ts.
"""

import json
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

NOW = "2026-12-30T05:56:28.729Z"


def record(name, about, kind="tool", tags=("selfhosted",), verdict=None, words=()):
    link = f"https://github.com/demo-lab/{name.lower()}"
    source = {"role": "repo", "title": name, "url": link, "source": "github:primary", "createdAt": NOW}
    return {
        "id": name.lower(), "title": name, "url": link, "text": f"{name} {link}", "source": "github:primary",
        "createdAt": NOW, "why": None, "kind": kind, "summary": about, "tags": list(tags),
        "verdict": verdict, "words": list(words), "sources": [source],
    }


ITEMS = {
    one["id"]: one
    for one in [
        record("Hearthlog", "Self-hosted network map for a homelab.", tags=("selfhosted", "networking")),
        record("Mirrorbox", "Self-hosted monitoring with a web UI.", tags=("selfhosted", "monitoring")),
        record("Raveline", "Self-hosted music server with a web player for a whole DJ library.", "service", ("music", "selfhosted"), "love", ("Raveline is SOOO good for DJ sets",)),
        record("Snapfold", "Self-hosted backup server.", tags=("selfhosted", "backup")),
        record("Lanternfish", "Reads articles aloud in the browser.", "link", ("reading",)),
    ]
}
STATUS = {"hearthlog": "undeployed", "mirrorbox": "undeployed", "raveline": "running", "snapfold": "unknown"}
REASON = {"undeployed": "you_said", "running": "seen_running", "unknown": "no_evidence"}
SAID = {name: [] for name in ITEMS}
SAID["raveline"] = [{"requestId": "seed", "value": "love", "scope": "dj sets", "versus": None, "words": "Raveline is SOOO good for DJ sets", "state": "current", "createdAt": NOW}]
SAVED = {}
STATE = {"down": False, "sign-ins": 0}


def standing(name):
    status = STATUS.get(name, "unknown")
    return {"status": status, "reason": REASON[status], "asOf": NOW, "fit": 2 if name in STATUS else 0, "fitWhy": "Described as self-hosted." if name in STATUS else None}


def detail(name):
    running = {"title": name, "url": "http://10.0.0.1:8900", "state": "running", "place": "agent1", "source": "arcane:primary"}
    return {
        "record": ITEMS[name],
        "opinions": {
            "revision": len(SAID[name]),
            "current": [one for one in SAID[name] if one["state"] == "current"],
            "history": SAID[name],
        },
        "status": {**standing(name), "instances": [running] if STATUS.get(name) == "running" else []},
        "marks": [{"requestId": "m1", "kind": "deploy", "value": "undeployed", "createdAt": NOW}] if name == "hearthlog" else [],
        "related": [{"item": "mirrorbox", "title": "Mirrorbox", "kind": "similar", "back": False, "why": "selfhosted"}] if name != "mirrorbox" else [],
    }


def say(name, request, part, words):
    # A note leaves the reaction as it was.
    part = {"value": ITEMS[name]["verdict"], **part}
    for one in SAID[name]:
        one["state"] = "superseded"
    SAID[name].append({"requestId": request, "value": part.get("value"), "scope": part.get("scope", ""), "versus": None, "words": words, "state": "current", "createdAt": NOW})
    ITEMS[name].update(verdict=part.get("value"), words=[words] if words else [])


def undo(request):
    for name, said in SAID.items():
        for one in said:
            if one["requestId"] == request:
                one["state"] = "undone"
                ITEMS[name].update(verdict=None, words=[])


def count(plan):
    wanted = plan["statuses"]
    rows = [name for name in STATUS if not wanted or STATUS[name] in wanted]
    breakdown = {status: list(STATUS.values()).count(status) for status in ["running", "stopped", "removed", "undeployed", "unknown"]}
    first = "**2 homelab projects are confirmed undeployed.** Another **1 has no verified deployment status**." if wanted == ["undeployed"] else f"**{len(rows)} homelab projects**."
    return {
        "kind": "count", "id": "count-1", "plan": plan, "total": len(STATUS), "breakdown": breakdown, "matched": len(rows), "borderline": 1,
        "items": [{"item": name, "title": ITEMS[name]["title"], "summary": ITEMS[name]["summary"], "verdict": ITEMS[name]["verdict"], **standing(name)} for name in rows],
        "answer": f"{first} Of 4 homelab projects: 1 running, 2 confirmed undeployed, 1 without a verified deployment status. The last successful inventory was 2 hours ago.\n\n- Hearthlog",
    }


def ask(body):
    question = body["question"].lower()
    if "how many" in question:
        return count({"homelab": True, "statuses": ["undeployed"], "topic": []})
    named = [name for name in ITEMS if name in question]
    if " is " in question:
        draft = {"requestId": body["requestId"], "parts": [{"value": "love", "scope": "", "versus": None}], "words": body["question"]}
        if not named:
            return {"kind": "opinion", "missing": question.split(" is ")[0].title(), "draft": draft, "answer": ""}
        say(named[0], body["requestId"], draft["parts"][0], body["question"])
        return {"kind": "opinion", "saved": {"item": named[0], "title": ITEMS[named[0]]["title"], "requestId": body["requestId"], "parts": SAID[named[0]][-1:]}, "answer": ""}
    return {"answer": "**Raveline** plays your music. [1]", "model": "a made-up model", "records": [ITEMS["raveline"]]}


LIBRARIAN = {"running": False, "total": 5, "remaining": 1, "unsyncedBookmarks": 0, "organizeInstructions": "", "sync": {"intervalHours": 6}}


class Handler(BaseHTTPRequestHandler):
    def reply(self, body, status=200, cookie=None):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        if cookie:
            self.send_header("Set-Cookie", f"{cookie}; Path=/; HttpOnly")
        self.end_headers()
        self.wfile.write(data)

    def handle_all(self):
        url = urlparse(self.path)
        query = {name: values[0] for name, values in parse_qs(url.query, keep_blank_values=True).items()}
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if url.path == "/test":
            STATE.update(json.loads(query.get("set", "{}")))
            if "appearance" in STATE:
                subprocess.run(["xcrun", "simctl", "ui", "booted", "appearance", STATE.pop("appearance")], check=True)
            return self.reply({**STATE, "saved": list(SAVED.values())})
        if STATE["down"]:
            return self.reply({"error": "Bad gateway"}, 502)
        if self.command != "GET" and self.headers.get("Origin") != f"http://{self.headers['Host']}":
            return self.reply({"error": "Wrong origin"}, 403)
        if url.path == "/api/auth/sign-in/email":
            if body["password"] != "made-up password":
                return self.reply({"message": "Invalid email or password"}, 401)
            STATE["sign-ins"] += 1
            return self.reply({}, cookie="session=1")
        if "session=1" not in (self.headers.get("Cookie") or ""):
            return self.reply({"error": "Unauthorized"}, 401)
        return self.atlas(query, body)

    def atlas(self, query, body):
        if self.command == "DELETE":
            SAVED.pop(body["receiptId"], None)
            return self.reply({"ok": True})
        if "ask" in query:
            if body:
                time.sleep(3)
            return self.reply(ask(body) if body else {"enabled": True, "todos": True})
        if "count" in query:
            return self.reply(count(json.loads(query["plan"])))
        if "item" in query:
            return self.reply(detail(query["item"]))
        if "catalog" in query:
            return self.reply({"totalRecords": len(ITEMS), "kinds": [{"name": "tool", "count": 3}, {"name": "service", "count": 1}, {"name": "link", "count": 1}]})
        if "librarian" in query:
            return self.reply(LIBRARIAN)
        if "todos" in query:
            return self.reply({"ok": True})
        if "mark" in query:
            if body["action"] == "undo":
                undo(body["requestId"])
                return self.reply({"undone": True})
            if body["action"] == "rate":
                if body.get("expected", len(SAID[body["item"]])) != len(SAID[body["item"]]):
                    return self.reply({"error": "It was changed somewhere else."}, 409)
                say(body["item"], body["requestId"], body["parts"][0], body["words"])
            return self.reply(detail(body["item"]))
        if self.command == "POST":
            SAVED[body["requestId"]] = body["text"]
            return self.reply({"receiptId": body["requestId"], "count": 1, "records": [{"title": body["text"][:40]}]})
        words = query.get("q", "").lower()
        rows = [
            one for one in ITEMS.values()
            if words in json.dumps(one).lower() and query.get("kind", one["kind"]) == one["kind"]
            and query.get("tag", one["tags"][0]) in one["tags"] and query.get("opinion", one["verdict"]) == one["verdict"]
        ]
        return self.reply({"records": rows, "totalMatched": len(rows)})

    do_GET = do_POST = do_DELETE = handle_all


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
