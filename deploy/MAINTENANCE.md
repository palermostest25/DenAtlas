# Host maintenance

Run from the trusted, writable Compose directory on Linux (Python 3.12+, `cryptography` 41+, Docker Compose v2 with `--wait`). Never mount the Docker socket or keys into web. The host operator has Docker authority. Use only for the matching local Compose project, sole writer `web`, `./data/db.db`, local assets and plain `DENATLAS_IMAGE=ghcr.io/owner/image@sha256:…` in `.env`. Disable Arcane image updates and other controllers; do not modify a Git-managed or generated project. Keep project files private, outside version control. Use encrypted local storage for plaintext staging. Allow downtime for a full backup and verification.

Generate a **new** recovery key once, never overwrite an existing one. Escrow a separate offline copy; losing it makes recovery impossible. Use an existing dedicated backup directory. Local backups are not disaster recovery: also use an approved restricted independent TrueNAS mount with `--mount /mnt/atlas` and a destination beneath it. Never omit `--mount` for remote storage. No S3 support. Keep separate copies of the matching Compose bundle, external secrets and original NAS files.

```sh
umask 077
python3 -c 'import os; open("/etc/denatlas.key", "xb").write(os.urandom(32))'
python3 maintenance.py backup /srv/atlas-backups --key /etc/denatlas.key
python3 maintenance.py backup /srv/atlas-backups --key /etc/denatlas.key --apply --keep 30
python3 maintenance.py restore /srv/atlas-drill --archive /srv/atlas-backups/denatlas-TIMESTAMP.da --key /etc/denatlas.key --apply
```

Without `--apply`, backup/update check configuration only; restore performs a full temporary drill. AES-256-GCM protects the uncompressed ZIP (12-byte nonce, ciphertext, 16-byte tag), including `.env`, files and SHA-256 manifest. Every backup runs a restore and SQLite integrity check before publication. Empty directories and filesystem metadata are not preserved. Default retention is unlimited; `--keep N` prunes older matching files only after successful backup and restart. Use a **different directory for update backups**. Schedule the applied backup nightly via host cron after a successful drill, e.g. `0 2 * * * cd /opt/denatlas && python3 maintenance.py backup /srv/atlas-backups --key /etc/denatlas.key --apply --keep 30`. Monitor cron failures.

Restores refuse existing destinations. Verify the recovered image pin, ownership, settings and attachments before use. Set data ownership for the web UID, supply matching Compose files and test with isolated networking and disconnected integrations. Rebuild external search indexes. During cutover stop writes, preserve the failed directory and reconcile later writes before switching. Never downgrade a migrated database in place.

## Automated maintenance with user systemd

Use these timers as an alternative to cron. Run as the deployment owner with Docker access. Enable lingering for that user on the host if needed so timers survive logout. Ensure the user service manager can reach Docker. Run the generator from the same permanent Python environment with cryptography installed. Use a private, operator-owned directory outside the checkout for the 32-byte key, readable only by this user. First complete a manual backup and isolated restore. Substitute your existing dedicated directories and key path.

```sh
python3 schedule.py backup /srv/atlas-backups --key /etc/denatlas.key --at 02:00 --output backup-units
systemd-analyze --user verify backup-units/*
systemctl --user link "$PWD"/backup-units/*
systemctl --user daemon-reload
systemctl --user enable --now denatlas-backup.timer
systemctl --user list-timers denatlas-backup.timer
journalctl --user -u denatlas-backup.service
```

Add `--mount /mnt/atlas` for a remote destination beneath that mount. A missed backup runs at next startup and may interrupt service. The timer keeps 30 archives. To stop scheduling use `systemctl --user disable --now denatlas-backup.timer`. Keep generated files in place. The generator refuses existing output directories.

Only after configuring the trusted stable publisher below, generate the update pair with `python3 schedule.py update /srv/atlas-upgrades --key /etc/denatlas.key --release /srv/releases/stable.json --public /etc/denatlas-release.pub --at 04:00 --output update-units` and repeat verification, linking and activation with `update-units` and `denatlas-update.timer`. Use separate windows. Updates skip missed starts. A valid signed target already installed performs a health check without restarting web. Expired manifests fail closed. Monitor failed units and review the maintenance journal before retrying. The beta has no public stable feed.

## Portable evidence

From this directory, use `python3 export.py /srv/atlas-drill/data/db.db OWNER_ID /srv/private/atlas-export` with a verified isolated restore and the exact internal user ID. The parent must exist and be private. The new directory contains plaintext JSONL captures, evidence and chat messages for this owner and a manifest with row counts and SHA-256 checksums. Protect it like the live database. This export excludes attachments, legacy bookmarks, secrets and settings. Keep the encrypted backup for full recovery.

## Optional stable updates

```sh
python3 maintenance.py update /srv/atlas-upgrades --key /etc/denatlas.key --release /srv/releases/stable.json --public /etc/denatlas-release.pub --apply
```

Only schedule in an approved maintenance window with a trusted release process. Create `.pause-updates` to defer. Supply a pinned raw Ed25519 public key independently and a raw detached `stable.json.sig` over exact JSON bytes. Required fields: `channel` stable, `version` vX.Y.Z, `from` exact installed digest reference, `image` new digest reference in same repository, `platform` linux/amd64 or linux/arm64, `expires` Unix seconds, `healthy` true, `changelog` nonempty, `migration` none, `schema` SQL fingerprint from restore. Publisher must certify backward-compatible writes and no migrations. No automatic release fetching or signing infrastructure is assumed. Docker health is checked, not authenticated application smoke flows.

On failure or interruption inspect `.maintenance.json`, `docker compose ps` and service logs. A failed health check stops web and reuses the prior image only on unchanged schema, preserving writes. For interrupted operations verify the pin and schema against the backup before restarting with `docker compose up -d --wait web`; otherwise recover separately as above. Archive the journal after recovery to unblock further maintenance. `.maintenance-last.json` records success. Run synthetic tests with `python3 -B -m unittest test_maintenance` here; Docker is simulated.
