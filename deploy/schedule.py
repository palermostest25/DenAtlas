"""Generate private user-systemd units for a single DenAtlas deployment."""

import argparse
import os
from pathlib import Path
import re
import sys


def units(job, project, python, options, at):
    if job not in ('backup', 'update') or not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', at):
        raise ValueError('Invalid schedule')
    for path in [project, python, *options.values()]:
        if not path.is_absolute() or not re.fullmatch(r'/[A-Za-z0-9_./+-]+', str(path)):
            raise ValueError('Use absolute paths with plain filenames')
    args = [str(python), '-B', 'maintenance.py', job, str(options['destination']), '--apply']
    for name, value in options.items():
        if name != 'destination':
            args.extend(['--' + name, str(value)])
    if job == 'backup':
        args.extend(['--keep', '30'])
    elif not {'release', 'public'}.issubset(options):
        raise ValueError('Updates require a signed manifest and pinned public key')
    service = f"""[Unit]
Description=DenAtlas {job}

[Service]
Type=oneshot
UMask=0077
WorkingDirectory={project}
ExecStart={' '.join(args)}
TimeoutStartSec=infinity
"""
    timer = f"""[Unit]
Description=DenAtlas {job} at {at}

[Timer]
OnCalendar=*-*-* {at}:00
Persistent={'true' if job == 'backup' else 'false'}
AccuracySec=1min

[Install]
WantedBy=timers.target
"""
    return {'service': service, 'timer': timer}


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('job', choices=['backup', 'update'])
    parser.add_argument('destination', type=Path)
    parser.add_argument('--key', type=Path, required=True)
    parser.add_argument('--mount', type=Path)
    parser.add_argument('--release', type=Path)
    parser.add_argument('--public', type=Path)
    parser.add_argument('--at', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    options = {k: v for k, v in vars(args).items() if v and k not in ('job', 'at', 'output')}
    if args.job == 'backup' and (args.release or args.public):
        parser.error('Release options are update-only')
    project = Path(__file__).resolve().parent
    files = units(args.job, project, Path(sys.executable), options, args.at)
    args.output.mkdir(mode=0o700)
    for ext, contents in files.items():
        (args.output / ('denatlas-' + args.job + '.' + ext)).write_text(contents)
