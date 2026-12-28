"""Build local, reproducible Python candidates using only the standard library."""
import argparse
import base64
import csv
import hashlib
import io
import json
from pathlib import Path
import re
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parents[1]


def _write(output, files):
    with ZipFile(output, "x") as archive:
        for name, data in files.items():
            entry = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data)
    return hashlib.sha256(output.read_bytes()).hexdigest()


def pack(output: Path) -> str:
    return _write(output, {path.name: path.read_bytes() for path in (
        ROOT / "kavio_editor.py", ROOT / "README.md", REPO / "LICENSE", REPO / "NOTICE")})


def wheel(directory: Path) -> dict:
    cli = json.loads((ROOT.parent / "cli/package.json").read_bytes())["version"]
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", cli):
        raise ValueError("Expected a stable three-component CLI version")
    version = cli + ".dev0"
    stem = "kitsra_kavio_editor-" + version
    filename = stem + "-py3-none-any.whl"
    info = stem + ".dist-info/"
    metadata = f"""Metadata-Version: 2.4
Name: kitsra-kavio-editor
Version: {version}
Summary: Typed POSIX client for the local Kavio editing CLI
Requires-Python: >=3.9
Classifier: Operating System :: POSIX
License-Expression: Elastic-2.0
License-File: LICENSE
License-File: NOTICE

Requires the separately provisioned Kavio CLI and media tools.
"""
    files = {
        "kavio_editor/__init__.py": (ROOT / "kavio_editor.py").read_bytes(),
        "kavio_editor/py.typed": b"",
        info + "licenses/LICENSE": (REPO / "LICENSE").read_bytes(),
        info + "licenses/NOTICE": (REPO / "NOTICE").read_bytes(),
        info + "METADATA": metadata.encode(),
        info + "WHEEL": (b"Wheel-Version: 1.0\nGenerator: kavio-pack\n"
                         b"Root-Is-Purelib: true\nTag: py3-none-any\n"),
    }
    record = io.StringIO(newline="")
    writer = csv.writer(record, lineterminator="\n")
    for name, data in files.items():
        digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=")
        writer.writerow([name, "sha256=" + digest.decode(), len(data)])
    writer.writerow([info + "RECORD", "", ""])
    files[info + "RECORD"] = record.getvalue().encode()
    return {"file": filename, "version": version, "sha256": _write(directory / filename, files)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wheel", action="store_true", help="Write a wheel in an existing directory")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(json.dumps(wheel(args.output)) if args.wheel else pack(args.output))
