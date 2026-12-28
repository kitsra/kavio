"""Exercise both local distribution formats without a package manager."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

from pack import pack, REPO, wheel


class WheelTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        pack(self.root / "client.zip")
        self.candidate = wheel(self.root)
        self.path = self.root / self.candidate["file"]

    def verify(self):
        (self.root / "wheel.json").write_text(json.dumps(self.candidate))
        return subprocess.run([sys.executable, "-I", "-B", str(REPO / "scripts/verify-editor-wheel.py")],
                              cwd=self.root, capture_output=True, text=True, timeout=10)

    def test_reproducible_typed_package(self):
        other = self.root / "other"
        other.mkdir()
        self.assertEqual(self.candidate, wheel(other))
        with self.assertRaises(FileExistsError):
            wheel(self.root)
        result = self.verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        package = self.root / "wheel-site/kavio_editor"
        self.assertTrue((package / "py.typed").is_file())
        self.assertEqual((package / "__init__.py").read_bytes(),
                         (REPO / "packages/python/kavio_editor.py").read_bytes())

    def test_reject_swapped_digest_and_wrong_name(self):
        self.candidate["sha256"] = "0" * 64
        self.assertIn("Wheel checksum mismatch", self.verify().stderr)
        self.candidate["file"] = "../wrong.whl"
        self.assertIn("Unexpected wheel name", self.verify().stderr)
        self.assertFalse((self.root / "wheel-site").exists())

    def test_reject_changed_record_even_with_new_digest(self):
        with ZipFile(self.path) as archive:
            entries = [(item, archive.read(item)) for item in archive.infolist()]
        with ZipFile(self.path, "w") as archive:
            for item, data in entries:
                archive.writestr(item, data + b"x" if item.filename.endswith(".py") else data)
        self.candidate["sha256"] = hashlib.sha256(self.path.read_bytes()).hexdigest()
        self.assertIn("Invalid wheel RECORD", self.verify().stderr)
        self.assertFalse((self.root / "wheel-site").exists())

    def test_reject_extra_path_before_extraction(self):
        with ZipFile(self.path, "a") as archive:
            archive.writestr("../outside", b"unexpected")
        self.candidate["sha256"] = hashlib.sha256(self.path.read_bytes()).hexdigest()
        self.assertIn("Unexpected wheel contents", self.verify().stderr)
        self.assertFalse((self.root / "outside").exists())
