"""Fetch and verify the pinned CC0 inputs used by the offline P2.3.5 asset build."""

from __future__ import annotations

import argparse
import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen

from build_assets import ROOT, SCAN_SOURCES


def fetch(destination: Path, descriptor: dict) -> None:
    path = destination / descriptor["name"]
    expected = descriptor["sha256"]
    if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == expected:
        return
    request = Request(descriptor["url"], headers={"User-Agent": "ThreeBodyPlanet/0.1"})
    with urlopen(request, timeout=45) as response:  # noqa: S310
        data = response.read()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"source changed: {descriptor['url']}")
    destination.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "assets/generated/p235-sources")
    args = parser.parse_args()
    sources = json.loads(SCAN_SOURCES.read_text(encoding="utf-8"))
    with ThreadPoolExecutor(max_workers=6) as executor:
        jobs = [
            executor.submit(fetch, args.output / entry["id"], descriptor)
            for entry in sources["materials"].values()
            for descriptor in entry["files"].values()
        ]
        jobs.extend(
            executor.submit(fetch, args.output, descriptor)
            for descriptor in sources["astronaut"].values()
        )
        for job in jobs:
            job.result()


if __name__ == "__main__":
    main()
