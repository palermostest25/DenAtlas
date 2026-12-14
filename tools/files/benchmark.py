"""Measure a killed and resumed synthetic scan on Linux tmpfs."""

import json
import os
from pathlib import Path
import resource
import subprocess
import sys
import tempfile
import time


def benchmark(base):
    root = base / "share"
    state = base / "state"
    root.mkdir()
    for group in range(200):
        folder = root / f"folder-{group:03}"
        folder.mkdir()
        seed = folder / "000.txt"
        seed.touch()
        for number in range(1, 1000):
            os.link(seed, folder / f"{number:03}.txt")
    command = [sys.executable, Path(__file__).with_name("index.py"), root,
               "--state", state, "--root-id", "fixture"]
    seen = bytearray(200000)

    def scan(interrupt=False):
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
            for count, line in enumerate(process.stdout, 1):
                path = json.loads(line)["text"].splitlines()[0]
                seen[int(path[7:10]) * 1000 + int(path[11:14])] = 1
                if interrupt and count == 50050:
                    process.kill()
                    break
            result = process.wait()
            assert result == (-9 if interrupt else 0)
            return count

    start = time.monotonic()
    first = scan(True)
    interrupted = time.monotonic()
    resumed = scan()
    finished = time.monotonic()
    assert sum(seen) == 200000 and 149000 <= resumed <= 151100
    unchanged = subprocess.check_output(command, stderr=subprocess.DEVNULL)
    assert not unchanged
    incremental = time.monotonic()
    found = subprocess.check_output([*command, "--search", "folder-137/491.txt"])
    assert json.loads(found)["text"].startswith("folder-137/491.txt\n")
    print(json.dumps({
        "before_kill_s": interrupted - start, "resumed_s": finished - interrupted,
        "total_s": finished - start, "unchanged_s": incremental - finished,
        "search_s": time.monotonic() - incremental, "recalled": sum(seen),
        "resumed_records": resumed, "replayed": first + resumed - sum(seen),
        "state_bytes": sum(item.stat().st_size for item in state.iterdir()),
        "peak_child_rss_kib": resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss,
    }, indent=2))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="/dev/shm") as temporary:
        benchmark(Path(temporary))
