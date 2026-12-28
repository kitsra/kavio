#!/usr/bin/env python3
"""Fetch locked Rust sources after age/checksum checks; never execute package code.

Requires Python 3.11+. Cargo builds stay offline and cannot resolve fresh versions.
Run from any directory: python3 scripts/prepare-native-deps.py
"""
import concurrent.futures
import datetime
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
import tarfile
import tomllib
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
NATIVE = ROOT / "native"


def fetch(url):
    request = urllib.request.Request(url, headers={"User-Agent": "Kavio locked Rust dependency preparation"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def prepare(package, cutoff):
    name, version = package["name"], package["version"]
    if package["source"] != "registry+https://github.com/rust-lang/crates.io-index":
        raise ValueError(f"Unsupported registry: {package['source']}")
    info = json.loads(fetch(f"https://crates.io/api/v1/crates/{name}/{version}"))["version"]
    published = datetime.datetime.fromisoformat(info["created_at"].replace("Z", "+00:00"))
    if published > cutoff:
        raise ValueError(f"Age policy blocks {name} {version}, published {published.isoformat()}; policy was not changed")
    archive = fetch(f"https://static.crates.io/crates/{name}/{name}-{version}.crate")
    if hashlib.sha256(archive).hexdigest() != package["checksum"]:
        raise ValueError(f"Checksum mismatch: {name} {version}")
    base = NATIVE / "vendor" / "registry"
    base.mkdir(parents=True, exist_ok=True)
    destination = base / f"{name}-{version}"
    # Never bless extra files left by an earlier extraction or local edit.
    if destination.exists():
        shutil.rmtree(destination)
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as source:
        # Rust crate archives contain one directory. Reject links and escaping paths.
        expected = f"{name}-{version}"
        for member in source.getmembers():
            parts = Path(member.name).parts
            if not parts or parts[0] != expected or ".." in parts or member.issym() or member.islnk():
                raise ValueError(f"Unsafe archive entry: {member.name}")
        source.extractall(base, filter="data")
    files = {
        p.relative_to(destination).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(destination.rglob("*"))
        if p.is_file() and p.name != ".cargo-checksum.json"
    }
    (destination / ".cargo-checksum.json").write_text(json.dumps({"package": package["checksum"], "files": files}))
    return {"name": name, "version": version, "created_at": info["created_at"], "checksum": package["checksum"]}


def main():
    workspace = (ROOT / "pnpm-workspace.yaml").read_text()
    match = re.search(r"^minimumReleaseAge:\s*(\d+)\s*$", workspace, re.MULTILINE)
    if not match:
        raise ValueError("Missing minimumReleaseAge; refusing to guess an age policy")
    minutes = int(match.group(1))
    cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=minutes)
    lock = tomllib.loads((NATIVE / "Cargo.lock").read_text())
    packages = [p for p in lock["package"] if "source" in p]
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        rows = list(pool.map(lambda package: prepare(package, cutoff), packages))
    audit = ROOT / ".cache" / "native-dependency-audit.json"
    audit.parent.mkdir(parents=True, exist_ok=True)
    audit.write_text(json.dumps({"minimumReleaseAgeMinutes": minutes, "packages": rows}, indent=2) + "\n")
    print(f"Prepared {len(rows)} locked packages; age gate {minutes} minutes; checksums verified. No package code executed.")


if __name__ == "__main__":
    main()
