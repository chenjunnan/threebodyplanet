"""Export verified cross-client fixtures without a renderer or a running server."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# Same archived observation coordinates as the fixed Game performance captures.
from p239.scenes import SCENES  # noqa: E402

from threebody.web.world_service import orbit_field, world_manifest, world_snapshot


def write_json(path, value):
    path.write_text(json.dumps(value, sort_keys=True, indent=2, allow_nan=False) + "\n")


def export(root: Path, destination: Path) -> None:
    destination.mkdir(exist_ok=True, parents=True)
    for key, (run, t, lat, lon, *_) in SCENES.items():
        if key == "A08":  # This extra ice-cloud scene remains in the rendering matrix.
            continue
        output = destination / key
        output.mkdir(exist_ok=True)
        write_json(output / "manifest.json", world_manifest(root, run))
        write_json(output / "snapshot.json", world_snapshot(root, run, t, lat, lon))
        descriptor, payload = orbit_field(root, run, 0, 16)
        write_json(output / "orbit.json", descriptor)
        (output / "orbit.f64le").write_bytes(payload)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    export(args.root, args.destination)
