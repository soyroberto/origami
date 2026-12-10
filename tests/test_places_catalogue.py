"""Offline catalogue build tests; synthetic GeoNames rows, no network or photos."""
import contextlib
import gzip
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

SPEC = importlib.util.spec_from_file_location('prepare_places', Path(__file__).resolve().parents[1] / '.github/scripts/prepare_places.py')
places = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(places)


def row(ident=1, name='Melbourne', latitude='-37.814', longitude='144.963', country='AU', admin='07'):
    return '\t'.join([str(ident), name, name, '', latitude, longitude, 'P', 'PPLA', country, '', admin, '', '', '', '1000', '', '0', 'Australia/Melbourne', '2026-12-10'])


class PlacesCatalogueTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.inputs = self.root / 'inputs'
        self.inputs.mkdir()
        (self.inputs / 'admin1CodesASCII.txt').write_text('AU.07\tVictoria\tVictoria\t1\n', encoding='utf-8')
        (self.inputs / 'readme.txt').write_text('Synthetic fixture — CC BY 4.0\n', encoding='utf-8')
        self.output = self.root / 'out' / 'catalogue.json.gz'

    def source(self, rows):
        with zipfile.ZipFile(self.inputs / 'cities500.zip', 'w') as archive:
            archive.writestr('cities500.txt', '\n'.join(rows) + '\n')

    def build(self, output=None):
        with contextlib.redirect_stdout(io.StringIO()):
            return places.build(self.inputs, output or self.output)

    def test_deterministic_bytes_independent_of_destination_and_gzip_name(self):
        self.source([row(2), row(1, name='Café  Local')])
        first = self.build()
        second_path = self.root / 'another-name.gz'
        second = self.build(second_path)
        self.assertEqual(self.output.read_bytes(), second_path.read_bytes())
        self.assertEqual(first['sha256'], second['sha256'])
        self.assertEqual(self.output.read_bytes()[4:8], b'\x00' * 4)
        document = json.loads(gzip.decompress(self.output.read_bytes()))
        self.assertEqual([item[0] for item in document['places']], [1, 2])
        self.assertEqual(document['places'][0][3], 'Café Local')
        self.assertEqual(document['places'][1][5], 'Victoria')
        self.assertEqual(first['rawBytes'], len(gzip.decompress(self.output.read_bytes())))

    def test_source_provenance_hashes_and_license(self):
        self.source([row()])
        result = self.build()
        self.assertEqual(result['places'], 1)
        self.assertEqual(result['source']['name'], 'GeoNames')
        self.assertEqual(result['source']['license'], 'CC BY 4.0')
        for filename, digest in result['source']['sha256'].items():
            self.assertEqual(digest, hashlib.sha256((self.inputs / filename).read_bytes()).hexdigest())
            self.assertIn(places.BASE + filename, result['source']['urls'])

    def test_zero_coordinates_and_absent_admin_are_preserved(self):
        self.source([row(latitude='0', longitude='0', admin='99')])
        self.build()
        document = json.loads(gzip.decompress(self.output.read_bytes()))
        self.assertEqual(document['places'][0], [1, 0, 0, 'Melbourne', 'AU', ''])

    def test_rejects_malformed_identity_coordinates_country_feature_and_labels(self):
        bad = [row(0), row(latitude='NaN'), row(longitude='inf'), row(latitude='90.1'), row(longitude='-180.1'), row(country='au'), row(name=''), row(name='x' * 201), row().replace('\tP\tPPLA\t', '\tA\tADM1\t'), 'too\tfew']
        for entry in bad:
            with self.subTest(entry=entry):
                self.source([entry])
                with self.assertRaises(ValueError):
                    self.build()
                self.assertFalse(self.output.exists())

    def test_duplicate_ids_and_row_budget_are_rejected(self):
        self.source([row(), row()])
        with self.assertRaises(ValueError):
            self.build()
        self.source([row(1), row(2)])
        with patch.object(places, 'MAX_ROWS', 1), self.assertRaises(ValueError):
            self.build()
        self.assertFalse(self.output.exists())

    def test_archive_and_expanded_source_budgets(self):
        self.source([row()])
        with patch.object(places, 'MAX_ZIP_BYTES', 1), self.assertRaises(ValueError):
            self.build()
        with patch.object(places, 'MAX_TEXT_BYTES', 1), self.assertRaises(ValueError):
            self.build()
        self.assertFalse(self.output.exists())

    def test_invalid_admin_row_and_missing_archive_member(self):
        self.source([row()])
        (self.inputs / 'admin1CodesASCII.txt').write_text('not a tab-separated admin row', encoding='utf-8')
        with self.assertRaises(ValueError):
            self.build()
        (self.inputs / 'admin1CodesASCII.txt').write_text('', encoding='utf-8')
        with zipfile.ZipFile(self.inputs / 'cities500.zip', 'w') as archive:
            archive.writestr('other.txt', 'not the source')
        with self.assertRaises(KeyError):
            self.build()
        self.assertFalse(self.output.exists())


if __name__ == '__main__':
    unittest.main()
