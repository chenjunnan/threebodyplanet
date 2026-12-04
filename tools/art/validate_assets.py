"""Verify runtime bytes, LOD contracts, source catalog, and glTF 2.0 validity."""

from __future__ import annotations

import argparse
import json
import struct
import subprocess

from build_assets import HERE, QUALITY, ROOT, SOURCE, digest, entry_files, gltf, triangles


def validate_stone_tint(path, doc):
    """The authored rock vertex tint is scalar occlusion, independent of the material hue."""
    data = path.read_bytes()
    start = 28 + struct.unpack_from("<I", data, 12)[0]
    for mesh in doc["meshes"]:
        for primitive in mesh["primitives"]:
            accessor = doc["accessors"][primitive["attributes"]["COLOR_0"]]
            assert accessor["componentType"] == 5123 and accessor["normalized"], path
            view = doc["bufferViews"][accessor["bufferView"]]
            offset = start + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
            step = view.get("byteStride", 8)
            for vertex in range(accessor["count"]):
                r, g, b, alpha = struct.unpack_from("<4H", data, offset + vertex * step)
                assert r == g == b and alpha == 65535, (path, vertex)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=("development", "production"), default="production")
    parser.add_argument(
        "--allow-partial", action="store_true", help="Validate a single-asset build"
    )
    args = parser.parse_args()
    directory = ROOT / (
        "game/public/art" if args.profile == "production" else "assets/generated/development/art"
    )
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    catalog = json.loads(SOURCE.read_text(encoding="utf-8"))
    expected = {
        item[0]
        for group in ("equipment", "stations", "structures", "rocks")
        for item in catalog[group]
    }
    expected.update(("surface-atlas", "astronaut"))
    assert manifest["version"] == catalog["version"] and manifest["profile"] == args.profile
    ids = [entry["asset_id"] for entry in manifest["assets"]]
    assert len(ids) == len(set(ids)) and set(ids) <= expected
    assert ids and (args.allow_partial or set(ids) == expected)
    glbs = []
    for entry in manifest["assets"]:
        assert (
            entry["license"] == "CC0-1.0" and entry["attribution"] and entry["asset_version"] == 1
        )
        assert set(entry["lod_levels"]) == set(QUALITY)
        for item in entry_files(entry):
            path = directory / item["runtime_path"]
            assert (
                path.is_file()
                and path.stat().st_size == item["file_size_bytes"]
                and digest(path) == item["sha256"]
            ), path
            if path.suffix == ".ktx2":
                assert path.read_bytes().startswith(b"\xabKTX 20\xbb\r\n\x1a\n"), path
                continue
            if path.suffix != ".glb":
                continue
            glbs.append(str(path))
            doc = gltf(path)
            assert triangles(doc) == item["triangle_count"] and item["triangle_count"] > 0, path
            assert item["material_count"] == len(doc["materials"]), path
            assert all(
                {"NORMAL", "POSITION", "TEXCOORD_0"}.issubset(p["attributes"])
                for m in doc["meshes"]
                for p in m["primitives"]
            ), path
            assert set(item["interaction_sockets"]) <= {node["name"] for node in doc["nodes"]}, path
            assert item["animation_count"] == len(doc.get("animations", [])), path
            if entry["asset_type"] == "character":
                assert len(item["interaction_sockets"]) == 9, path
                assert "EXT_meshopt_compression" not in doc.get("extensionsRequired", []), path
                assert {a["name"] for a in doc["animations"]} >= {
                    "idle", "walk", "run", "turn", "jump", "air", "land", "scan", "terminal",
                }, path
                assert "astronaut_view_arms" in {node["name"] for node in doc["nodes"]}, path
                for mesh in doc["meshes"]:
                    for primitive in mesh["primitives"]:
                        attributes = primitive["attributes"]
                        assert "JOINTS_1" not in attributes and "WEIGHTS_1" not in attributes, path
                        for kind in ("JOINTS_0", "WEIGHTS_0"):
                            assert doc["accessors"][attributes[kind]]["type"] == "VEC4", path
            if entry["asset_type"] == "rocks":
                validate_stone_tint(path, doc)
        if entry["asset_type"] != "materials":
            sizes = [entry["lod_levels"][q]["triangle_count"] for q in QUALITY]
            assert sizes == sorted(sizes, reverse=True), (entry["asset_id"], sizes)
    subprocess.run(["node", str(HERE / "validate_gltf.mjs"), *glbs], check=True)
    print(f"Verified {len(ids)} entries and local source/license in {directory.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
