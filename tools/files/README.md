# Read-only filesystem inventory

Run as a dedicated non-root user on Linux with Python 3.13 and procfs. Provide one approved read-only share, no nested mounts, a trusted mount point and a separate private local state directory per workspace and root. Verify the share is mounted before starting the first scan. Do not use a broad service account. No network service, content extraction, hashing of contents or external AI is involved.

```sh
umask 077
python3 tools/files/index.py /mnt/approved --root-id archive --share docs \
  --dataset tank/docs --state /var/lib/denatlas/archive --exclude 'legal*' \
  >> inventory.jsonl
```

- Use a unique, stable root ID. stdout is JSONL with `source: "filesystem"`, `externalId` (SHA-256 of root ID, NUL and relative path), and `text` containing path and metadata. Treat filenames as private, untrusted input. Never send to AI automatically. Built-in sensitive-name exclusions are heuristics; restrict the mount and repeat `--exclude` for case-sensitive component or relative path globs.
- Repeat the same command to resume, then run periodically for reconciliation. `--limit N` pauses after N exports. `--rate N` paces accepted entries per second. Single worker, streamed directory reads, SQLite pending queue, 2 MiB cache target. Progress on stderr every 1,000 accepted entries; check for `complete` vs `paused`. An interrupted directory is enumerated again. Changes during a scan may need another pass.
- Output flush precedes checkpoint commit, not downstream acknowledgement. Keep the append-only spool until import succeeds, handle a torn final line after a crash and upsert by source and external ID. A direct pipe cannot guarantee delivery. Use a fresh state directory for full replay or changed configuration. Never infer deletion from absent output: subsequent scans emit only new, reappearing or size/mtime-changed files. Prior metadata stays in SQLite. No downstream revocation or tombstones; enforce authorization independently in the importer and retrieval layer.
- Append `--search 'folder/report'` to query a completed local inventory (substring scan, ASCII case-insensitive). Results recheck access and current metadata. Symlinks and special files are skipped. Permission errors, invalid UTF-8 names, changed root identity and unavailable sources fail closed with nonzero exit; fix access or restore the source and rerun. This is not a TrueNAS API connector or a live NAS validation.

## Synthetic verification

Run `python3 tools/files/test_index.py -v` and `python3 tools/files/benchmark.py` as non-root. Fixtures are temporary under `/dev/shm`. Five CLI tests cover exclusions, output contract, incremental resume, reappearance, access denial, mount replacement, directory symlink substitution and state isolation.

Linux tmpfs, Intel Xeon E5-2658A v3 @ 2.20 GHz, Python 3.13.5: 200 directories × 1,000 regular-file paths (hard links to one empty inode per directory to conserve memory; not 200,000 independent inodes). Fixture creation excluded. SIGKILL after 50,050 JSONL records at 3.18 s; restart took 7.79 s, 10.96 s overall including consumer parsing. Recovered 200,000/200,000 distinct paths with 250 replayed records. Peak child RSS 21,412 KiB, final SQLite storage 11,608,064 bytes. Unchanged scan 4.18 s, zero exports. One exact path substring lookup returned the expected single result in 0.126 s. These are local fixture measurements, not network storage performance or semantic search recall.
