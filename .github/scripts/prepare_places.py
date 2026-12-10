#!/usr/bin/env python3
"""Build a deterministic private GeoNames catalogue from downloaded public files.

No network, photographs, credentials, Azure operations or Git changes occur.
Source: https://download.geonames.org/export/dump/readme.txt — CC BY 4.0.
"""
import argparse
import gzip
import hashlib
import io
import json
import math
from pathlib import Path
import re
import unicodedata
import zipfile

BASE = 'https://download.geonames.org/export/dump/'
MAX_ROWS = 300000
MAX_ZIP_BYTES = 32 * 1024 * 1024
MAX_TEXT_BYTES = 160 * 1024 * 1024


def label(text):
    text = ''.join(' ' if unicodedata.category(c) == 'Cc' else c for c in text)
    text = ' '.join(text.split())
    if len(text) > 200:
        raise ValueError('Geographic label exceeds limit')
    return text


def build(inputs, output):
    archive_path = inputs / 'cities500.zip'
    admin_path = inputs / 'admin1CodesASCII.txt'
    readme_path = inputs / 'readme.txt'
    if archive_path.stat().st_size > MAX_ZIP_BYTES or admin_path.stat().st_size > 1024 * 1024:
        raise ValueError('Source file exceeds limit')
    admin = {}
    for line in admin_path.read_text(encoding='utf-8-sig').splitlines():
        if not line or line.startswith('#'):
            continue
        fields = line.split('\t')
        if len(fields) != 4:
            raise ValueError('Invalid admin row')
        admin[fields[0]] = label(fields[1])
    places, ids = [], set()
    with zipfile.ZipFile(archive_path) as archive:
        info = archive.getinfo('cities500.txt')
        if info.file_size > MAX_TEXT_BYTES:
            raise ValueError('Expanded source exceeds limit')
        with archive.open(info) as stream:
            for raw in stream:
                fields = raw.decode('utf-8').rstrip('\r\n').split('\t')
                if len(fields) != 19:
                    raise ValueError('Invalid city row')
                ident, lat, lon = int(fields[0]), float(fields[4]), float(fields[5])
                if ident <= 0 or ident in ids or not (math.isfinite(lat) and math.isfinite(lon)):
                    raise ValueError('Invalid city identity or coordinates')
                if not (-90 <= lat <= 90 and -180 <= lon <= 180) or fields[6] != 'P':
                    raise ValueError('Invalid city location or feature')
                cc = fields[8]
                if not re.fullmatch('[A-Z]{2}', cc):
                    raise ValueError('Invalid country code')
                name = label(fields[1])
                if not name:
                    raise ValueError('Missing city name')
                ids.add(ident)
                places.append([ident, lat, lon, name, cc, admin.get(cc + '.' + fields[10], '')])
                if len(places) > MAX_ROWS:
                    raise ValueError('Catalogue exceeds row limit')
    places.sort(key=lambda item: item[0])
    source_files = [archive_path, admin_path, readme_path]
    catalogue = {'version': 1, 'source': {'name': 'GeoNames', 'license': 'CC BY 4.0',
        'urls': [BASE + p.name for p in source_files],
        'sha256': {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in source_files}},
        'places': places}
    raw = (json.dumps(catalogue, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n').encode('utf-8')
    compressed = io.BytesIO()
    with gzip.GzipFile(filename='', mode='wb', fileobj=compressed, mtime=0, compresslevel=9) as stream:
        stream.write(raw)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(compressed.getvalue())
    result = {'file': str(output), 'places': len(places), 'rawBytes': len(raw),
              'gzipBytes': output.stat().st_size, 'sha256': hashlib.sha256(output.read_bytes()).hexdigest(),
              'source': catalogue['source']}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inputs-dir', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    build(args.inputs_dir, args.output)
