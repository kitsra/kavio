"""Check the staged wheel against its digest and zipimport sibling before import."""
import base64
import csv
from email.parser import BytesParser
import hashlib
from importlib.metadata import Distribution
import io
import json
from pathlib import Path
import re
from zipfile import ZipFile, ZIP_STORED


def unpack(candidate, destination):
    version = candidate["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+\.dev0", version):
        raise ValueError("Invalid wheel version")
    stem = "kitsra_kavio_editor-" + version
    filename = stem + "-py3-none-any.whl"
    if candidate["file"] != filename:
        raise ValueError("Unexpected wheel name")
    raw = Path(filename).read_bytes()
    if hashlib.sha256(raw).hexdigest() != candidate["sha256"]:
        raise ValueError("Wheel checksum mismatch")
    info = stem + ".dist-info/"
    expected = {"kavio_editor/__init__.py", "kavio_editor/py.typed",
                *(info + name for name in ("licenses/LICENSE", "licenses/NOTICE",
                                            "METADATA", "WHEEL", "RECORD"))}
    with ZipFile(io.BytesIO(raw)) as archive:
        if len(archive.namelist()) != len(expected) or set(archive.namelist()) != expected:
            raise ValueError("Unexpected wheel contents")
        if any(item.compress_type != ZIP_STORED or item.external_attr >> 16 != 0o100644
               for item in archive.infolist()):
            raise ValueError("Expected stored regular files")
        files = {name: archive.read(name) for name in expected}
    record = info + "RECORD"
    rows = list(csv.reader(io.StringIO(files[record].decode())))
    required = [[record, "", ""]]
    for name, data in files.items():
        if name != record:
            encoded = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode()
            required.append([name, "sha256=" + encoded.rstrip("="), str(len(data))])
    if sorted(rows) != sorted(required):
        raise ValueError("Invalid wheel RECORD")
    with ZipFile("client.zip") as client:
        for name, original in [("kavio_editor/__init__.py", "kavio_editor.py"),
                               (info + "licenses/LICENSE", "LICENSE"),
                               (info + "licenses/NOTICE", "NOTICE")]:
            if files[name] != client.read(original):
                raise ValueError("Wheel differs from zipimport client")
    headers = BytesParser().parsebytes(files[info + "WHEEL"])
    if (headers["Wheel-Version"], headers["Root-Is-Purelib"], headers.get_all("Tag")) != (
            "1.0", "true", ["py3-none-any"]):
        raise ValueError("Invalid wheel tags")
    destination.mkdir()
    for name, data in files.items():
        path = destination / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    dist = Distribution.at(destination / info)
    if (dist.metadata["Name"] != "kitsra-kavio-editor" or dist.version != version or dist.requires
            or dist.metadata["Requires-Python"] != ">=3.9"
            or dist.metadata["License-Expression"] != "Elastic-2.0"
            or dist.metadata.get_all("License-File") != ["LICENSE", "NOTICE"]):
        raise ValueError("Unexpected distribution metadata")


if __name__ == "__main__":
    unpack(json.loads(Path("wheel.json").read_bytes()), Path("wheel-site"))
