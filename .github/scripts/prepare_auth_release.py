#!/usr/bin/env python3
"""Build two deterministic, data-free Azure ZIPs from one clean Git commit.

Run npm ci first. This script builds the ignored browser SDK, invokes the literal
Web App packager, and packages a literal Function runtime list. No Azure I/O,
credentials, Git mutations, deployment, or photo data are involved.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import zipfile

FUNCTION_FILES = (
    'function_app.py', 'config.py', 'auth.py', 'storage.py', 'graph.py', 'sync.py',
    'batch_storage.py', 'paged_graph.py', 'library_sync.py', 'resumable.py',
    'image_conversion.py', 'host.json', 'requirements.txt',
    'photo_metadata.py', 'metadata_storage.py', 'metadata_sync.py',
)


def command(root, *args):
    return subprocess.check_output(args, cwd=root, text=True).strip()


def safe_bytes(root, relative):
    target = root / relative
    for component in [root, *target.parents]:
        if component.is_symlink():
            raise ValueError('Symlink rejected')
    if target.is_symlink():
        raise ValueError('Symlink input rejected')
    fd = os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode):
            raise ValueError('Input must be a regular file')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            data = stream.read()
        after = os.fstat(fd)
        if (before.st_size, before.st_mtime_ns, before.st_ino) != (after.st_size, after.st_mtime_ns, after.st_ino) or len(data) != after.st_size:
            raise ValueError('Input changed while reading')
        return data
    finally:
        os.close(fd)


def write_zip(path, files):
    with zipfile.ZipFile(path, 'x', compression=zipfile.ZIP_STORED) as archive:
        for name, data in sorted(files.items()):
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            info.compress_type = zipfile.ZIP_STORED
            archive.writestr(info, data)
    return {'filename': path.name, 'bytes': path.stat().st_size,
            'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
            'files': {name: hashlib.sha256(data).hexdigest() for name, data in sorted(files.items())}}


def build(root, output):
    root = root.resolve(strict=True)
    output = output.absolute()
    if output.is_relative_to(root):
        raise ValueError('Output must be outside repository')
    if not output.parent.is_dir() or output.parent.resolve() != output.parent:
        raise ValueError('Output parent must exist without symlinks')
    if output.exists() or output.is_symlink():
        raise ValueError('Output already exists; never overwrite a release')
    commit = command(root, 'git', 'rev-parse', 'HEAD')
    if command(root, 'git', 'status', '--porcelain', '--untracked-files=normal'):
        raise ValueError('Commit source changes first; release requires a clean tree')
    node = command(root, 'node', '--version')
    subprocess.run(['npm', 'run', 'beta:build'], cwd=root, check=True)
    function = {name: safe_bytes(root / 'backend/onedrive-publisher', name) for name in FUNCTION_FILES}
    # Build Web App staging with its existing strict literal-file packager.
    with tempfile.TemporaryDirectory(prefix='origami-build-', dir=output.parent) as temporary:
        stage = Path(temporary) / 'webapp'
        result = command(root, 'node', '-e',
            'const p=require("./beta/package-cloud.cjs"); console.log(JSON.stringify(p.packageCloud({outputDir:process.argv[1]})));', str(stage))
        inventory = json.loads(result)['files']
        webapp = {name: safe_bytes(stage, name) for name in inventory}
    if command(root, 'git', 'status', '--porcelain', '--untracked-files=normal'):
        raise ValueError('Build changed tracked source; refusing release')
    output.mkdir(mode=0o700)
    short = commit[:12]
    records = {
        'function': write_zip(output / f'origami-function-unified-{short}.zip', function),
        'webapp': write_zip(output / f'origami-webapp-unified-{short}.zip', webapp),
    }
    metadata = {'commit': commit, 'nodeBuildVersion': node, 'format': 'fixed timestamps, sorted names, ZIP_STORED, mode 0644', 'artifacts': records}
    (output / 'release.json').write_text(json.dumps(metadata, indent=2) + '\n')
    print(json.dumps({'output': str(output), 'commit': commit,
                      'artifacts': {key: {k: v for k, v in record.items() if k != 'files'} for key, record in records.items()}}, indent=2))
    return metadata


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    build(args.repo, args.output)
