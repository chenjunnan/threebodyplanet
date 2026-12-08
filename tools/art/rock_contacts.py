"""Generate stable rock contact anchors from the canonical high-LOD GLB positions."""

import json
import math
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def points(path):
    data = path.read_bytes()
    json_size = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + json_size])
    start = 28 + json_size
    if any(set(node) & {"matrix", "rotation", "translation", "scale"}
           for node in doc["nodes"]):
        raise ValueError(f"Rock contact profile needs baked coordinates: {path.name}")
    for mesh in doc["meshes"]:
        for primitive in mesh["primitives"]:
            accessor = doc["accessors"][primitive["attributes"]["POSITION"]]
            view = doc["bufferViews"][accessor["bufferView"]]
            if accessor["componentType"] != 5126 or accessor["type"] != "VEC3":
                raise ValueError(f"Unsupported position stream: {path.name}")
            offset = start + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
            for i in range(accessor["count"]):
                x, y, z = struct.unpack_from("<fff", data, offset+i*view.get("byteStride", 12))
                # Babylon's glTF root converts from right-handed to left-handed coordinates.
                yield -x, y, z


def profile(vertices):
    low = min(p[1] for p in vertices)
    height = max(p[1] for p in vertices)-low
    ring = [p for p in vertices if p[1] <= low + .11*height]
    sector = {}
    for point in ring:
        x, y, z = point
        direction = int((math.atan2(z, x)+math.pi)*4/math.pi) % 8
        # Favour lower contacts with a useful lever arm within each direction.
        score = y-low-.12*math.hypot(x, z)
        if direction not in sector or score < sector[direction][0]:
            sector[direction] = (score, point)
    selected = [p for _, p in sorted(sector.values())]
    if len(selected) < 3:
        raise ValueError("canonical base has fewer than three contact sectors")
    return [[round(v, 6) for v in p] for p in selected]


def main():
    art = ROOT / "game/public/art"
    catalog = json.loads((art / "manifest.json").read_text())
    result = {
        asset["asset_id"]: profile(list(points(art / asset["lod_levels"]["high"]["runtime_path"])))
        for asset in catalog["assets"] if asset["asset_type"] == "rocks"
    }
    (ROOT / "game/src/art/rock-contacts.json").write_text(
        "{\n" + ",\n".join(f'  "{name}":{json.dumps(data, separators=(",", ":"))}'
                           for name, data in sorted(result.items())) + "\n}\n"
    )


if __name__ == "__main__":
    main()
