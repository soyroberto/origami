import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile

ENTRY = Path(__file__).resolve().parents[1] / '.github/scripts/prepare_auth_release.py'
spec = importlib.util.spec_from_file_location('auth_release', ENTRY)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class AuthReleaseTests(unittest.TestCase):
    def test_deterministic_zip_with_literal_names_and_fixed_metadata(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            a = release.write_zip(root / 'a.zip', {'z.txt': b'z', 'a.txt': b'a'})
            b = release.write_zip(root / 'b.zip', {'a.txt': b'a', 'z.txt': b'z'})
            self.assertEqual(a['sha256'], b['sha256'])
            self.assertEqual((root / 'a.zip').read_bytes(), (root / 'b.zip').read_bytes())
            with zipfile.ZipFile(root / 'a.zip') as archive:
                self.assertEqual(archive.namelist(), ['a.txt', 'z.txt'])
                for info in archive.infolist():
                    self.assertEqual(info.date_time, (1980, 1, 1, 0, 0, 0))
                    self.assertEqual(info.external_attr >> 16 & 0o777, 0o644)
            with self.assertRaises(FileExistsError):
                release.write_zip(root / 'a.zip', {})

    def test_function_inventory_excludes_settings_admin_tests_and_photos(self):
        self.assertEqual(len(release.FUNCTION_FILES), 16)
        self.assertTrue({'photo_metadata.py', 'metadata_storage.py', 'metadata_sync.py'}
                        <= set(release.FUNCTION_FILES))
        self.assertNotIn('admin.py', release.FUNCTION_FILES)
        for name in release.FUNCTION_FILES:
            self.assertNotIn('settings', name)
            self.assertNotIn('test', name)
            self.assertNotIn('photos', name)

    def test_safe_reader_rejects_symlink_and_directory(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            (root / 'a').write_bytes(b'test')
            self.assertEqual(release.safe_bytes(root, 'a'), b'test')
            (root / 'alias').symlink_to(root / 'a')
            with self.assertRaises(ValueError):
                release.safe_bytes(root, 'alias')
            (root / 'directory').mkdir()
            with self.assertRaises(ValueError):
                release.safe_bytes(root, 'directory')


if __name__ == '__main__':
    unittest.main()
