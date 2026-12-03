"""Build Blender GLBs and Basis textures into the Vite public directory."""

from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
import struct
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
SOURCE = ROOT / "assets/source/catalog.json"
SCAN_SOURCES = ROOT / "assets/source/p235-sources.json"
QUALITY = ("high", "medium", "low")
REPEAT_METRES = (8, 4, 4, 2, 2, 8, 4, 4, 4, 4, 2)


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def gltf(path: Path) -> dict:
    data = path.read_bytes()
    magic, version, length, n, kind = struct.unpack_from("<4sIIII", data)
    if magic != b"glTF" or version != 2 or length != len(data) or kind != 0x4E4F534A:
        raise ValueError(f"invalid GLB {path}")
    return json.loads(data[20 : 20 + n])


def triangles(doc: dict) -> int:
    return sum(
        doc["accessors"][primitive["indices"]]["count"] // 3
        for mesh in doc["meshes"]
        for primitive in mesh["primitives"]
    )


def meta(path: Path, stats: dict | None = None) -> dict:
    return {
        "runtime_path": path.name,
        "sha256": digest(path),
        "file_size_bytes": path.stat().st_size,
        **(stats or {}),
    }


def model_entry(asset, category: str, temporary: Path, signature: str) -> dict:
    from modeling import Model, geology, industrial

    asset_id, label, family, dimensions, seed = asset
    details = {}
    for lod, quality in enumerate(QUALITY):
        path = temporary / f"{asset_id}-{quality}.glb"
        model = Model(lod)
        if category == "rocks":
            geology(model, family, dimensions, seed)
        else:
            industrial(model, family, dimensions, seed)
        bounds, sockets = model.finish(path)
        exported = gltf(path)
        details[quality] = meta(
            path,
            {
                "triangle_count": triangles(exported),
                "material_count": len(exported.get("materials", [])),
                "bounding_box": bounds,
                "interaction_sockets": sorted(sockets),
                "animation_count": len(exported.get("animations", [])),
            },
        )
    return {
        "asset_id": asset_id,
        "asset_type": category,
        "label": label,
        "asset_version": 1,
        "license": "CC0-1.0",
        "attribution": "Three-Body Planet contributors",
        "signature": signature,
        **details["high"],
        "lod_levels": details,
        "texture_dependencies": [],
        "collision_profile": "appearance-only"
        if category != "rocks"
        else "optional-spherical-visual-proxy",
    }


def texture_entry(
    catalog: dict, temporary: Path, profile: str, toktx: str, signature: str, scans: Path,
) -> dict:
    from textures import atlases

    sizes = dict(
        zip(
            QUALITY, (2048, 1024, 512) if profile == "production" else (1024, 512, 256), strict=True
        )
    )
    details = atlases(temporary, catalog["materials"], sizes, toktx, scans, SCAN_SOURCES)
    for quality, info in details.items():
        info["maps"] = {
            kind: {
                extension: meta(temporary / f"surface-{quality}-{kind}.{extension}")
                for extension in (("ktx2", "png") if quality == "low" else ("ktx2",))
            }
            for kind in ("color", "normal", "orm")
        }
    primary = details["high"]["maps"]["color"]["ktx2"]
    return {
        "asset_id": "surface-atlas",
        "asset_type": "materials",
        "asset_version": 1,
        "label": "行星 PBR 地面图集",
        "license": "CC0-1.0",
        "attribution": "Poly Haven and Three-Body Planet contributors",
        "signature": signature,
        **primary,
        "triangle_count": 0,
        "material_count": len(catalog["materials"]),
        "lod_levels": details,
        "texture_dependencies": ["color", "normal", "orm"],
        "bounding_box": None,
        "interaction_sockets": [],
        "collision_profile": "none",
        "materials": [
            {"id": p[0], "label": p[1], "slot": i, "repeat_m": REPEAT_METRES[i]}
            for i, p in enumerate(catalog["materials"])
        ],
    }


def suit_entry(
    temporary: Path, source: Path, toktx: str, ktx: str, signature: str,
) -> dict:
    entries = json.loads(SCAN_SOURCES.read_text(encoding="utf-8"))["astronaut"]
    details = {}
    for quality in QUALITY:
        raw = entries[quality]
        path = temporary / f"astronaut-{quality}.glb"
        subprocess.run(
            ["node", str(HERE / "build_suit.mjs"), str(source / raw["name"]), str(path),
             raw["sha256"], ktx, toktx],
            check=True,
        )
        doc = gltf(path)
        bounds = doc["accessors"][doc["meshes"][0]["primitives"][0]["attributes"]["POSITION"]]
        details[quality] = meta(path, {
            "triangle_count": triangles(doc),
            "material_count": len(doc["materials"]),
            "bounding_box": [bounds["min"], bounds["max"]],
            "interaction_sockets": sorted(
                node["name"] for node in doc["nodes"] if node.get("name", "").startswith("socket_")
            ),
            "animation_count": len(doc["animations"]),
        })
    return {
        "asset_id": "astronaut", "asset_type": "character", "asset_version": 1,
        "label": "舱外勘察压力服", "license": "CC0-1.0",
        "attribution": "tevy • Astronaut in Spacesuit v1",
        "signature": signature, **details["high"], "lod_levels": details,
        "texture_dependencies": ["color", "normal", "metallic-roughness"],
        "collision_profile": "appearance-only",
    }


def entry_files(entry: dict) -> list[dict]:
    if entry["asset_type"] == "materials":
        return [
            descriptor
            for lod in entry["lod_levels"].values()
            for files in lod["maps"].values()
            for descriptor in files.values()
        ]
    return list(entry["lod_levels"].values())


def valid_cache(entry: dict | None, out: Path, signature: str) -> bool:
    return bool(
        entry
        and entry["signature"] == signature
        and all(
            (path := out / item["runtime_path"]).is_file() and digest(path) == item["sha256"]
            for item in entry_files(entry)
        )
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=("development", "production"), default="production")
    parser.add_argument(
        "--asset", action="append", help="Rebuild only the chosen ID. Repeat to pick several."
    )
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--toktx", default=os.environ.get("TOKTX", "toktx"))
    parser.add_argument("--scan-dir", type=Path, default=ROOT / "assets/generated/p235-sources")
    parser.add_argument("--ktx", default=os.environ.get("KTX", "ktx"))
    args = parser.parse_args()
    out = ROOT / (
        "game/public/art" if args.profile == "production" else "assets/generated/development/art"
    )
    out.mkdir(parents=True, exist_ok=True)
    catalog = json.loads(SOURCE.read_text(encoding="utf-8"))
    assets = {
        asset[0]: (category, asset)
        for category in ("equipment", "stations", "structures", "rocks")
        for asset in catalog[category]
    }
    assets["surface-atlas"] = ("materials", catalog["materials"])
    assets["astronaut"] = ("character", "tevy-astronaut-v1")
    requested = args.asset or list(assets)
    if unknown := set(requested) - set(assets):
        parser.error(f"unknown asset IDs: {sorted(unknown)}")
    manifest_path = out / "manifest.json"
    old = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    entries = {e["asset_id"]: e for e in old.get("assets", []) if e["asset_id"] in assets}
    version = (
        importlib.metadata.version("bpy")
        if any(assets[asset_id][0] not in {"materials", "character"} for asset_id in requested)
        else old.get("blender")
    )
    os.environ.setdefault("BLENDER_USER_CONFIG", str(ROOT / "assets/generated/blender-config"))
    recipes = {"materials": "textures.py", "character": "build_suit.mjs"}
    source_hashes = {
        name: digest(HERE / name)
        for name in {"modeling.py", "build_assets.py", *recipes.values()}
    }
    with tempfile.TemporaryDirectory(prefix="p231-art-", dir=out) as dirname:
        temporary = Path(dirname)
        for asset_id in requested:
            category, data = assets[asset_id]
            tool = (
                subprocess.check_output([args.toktx, "--version"], text=True).strip()
                if category in {"materials", "character"}
                else version
            )
            signature = hashlib.sha256(
                json.dumps(
                    [
                        data,
                        args.profile,
                        tool,
                        source_hashes["build_assets.py"],
                        source_hashes[recipes.get(category, "modeling.py")],
                        digest(SCAN_SOURCES) if category in {"materials", "character"} else None,
                    ],
                    sort_keys=True,
                ).encode()
            ).hexdigest()
            if not args.force and valid_cache(entries.get(asset_id), out, signature):
                print(f"cached {asset_id}", flush=True)
                continue
            if category == "materials":
                entry = texture_entry(
                    catalog, temporary, args.profile, args.toktx, signature, args.scan_dir,
                )
            elif category == "character":
                entry = suit_entry(temporary, args.scan_dir, args.toktx, args.ktx, signature)
            else:
                entry = model_entry(data, category, temporary, signature)
            entries[asset_id] = entry
            print(f"built {asset_id}", flush=True)
        manifest = {
            "schema": 1,
            "version": catalog["version"],
            "profile": args.profile,
            "blender": version,
            "assets": sorted(entries.values(), key=lambda item: item["asset_id"]),
        }
        for path in temporary.iterdir():
            path.replace(out / path.name)
        unopened = temporary / "manifest.json"
        unopened.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        unopened.replace(manifest_path)
    print(f"{len(entries)} entries in {manifest_path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
