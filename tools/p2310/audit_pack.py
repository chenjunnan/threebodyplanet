"""Compare a supplied P2310 reference pack with repository contracts and evidence."""

from __future__ import annotations

import argparse
import csv
import json
from collections import Counter
from hashlib import sha256
from pathlib import Path

from threebody.common.json import write_json_atomic
from threebody.physics.environment.liquid_properties import liquid_capabilities

ROOT = Path(__file__).resolve().parents[2]
DOCS = ROOT / "docs/development"
RESOURCES = ROOT / "src/threebody/resources"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def audit(pack):
    pack = pack.resolve()
    manifest = pack / "PACK_MANIFEST.json"
    verified = set()
    for row in read(manifest):
        member = (pack / row["path"]).resolve()
        if not member.is_relative_to(pack) or member in verified:
            raise ValueError("unsafe or duplicate pack member")
        data = member.read_bytes()
        if len(data) != row["bytes"] or sha256(data).hexdigest() != row["sha256"]:
            raise ValueError(f"pack integrity mismatch: {row['path']}")
        verified.add(member)

    def source(name):
        path = pack / f"{name}.json"
        if path.resolve() not in verified:
            raise ValueError(f"unlisted input: {name}")
        return read(path)

    matches = []
    for name, target in [
        ("cloud_shapes_48", "cloud_shapes"), ("geology", "geology"),
        ("morphology_gates", "morphology_gates"),
    ]:
        if source(f"config/{name}") != read(RESOURCES / f"p2310_{target}.json"):
            raise ValueError(f"contract differs from pack: {name}")
        matches.append(name)
    registry = source("config/liquid_registry_10")["liquids"]
    if [{k: r[k] for k in ("id", "name_zh", "formula")} for r in registry] != read(
        RESOURCES / "p2310_liquid_registry.json"
    ):
        raise ValueError("liquid identifiers differ from pack")
    with (DOCS / "P2310_ACCEPTANCE.csv").open(encoding="utf-8", newline="") as file:
        rows = list(csv.DictReader(file))
    cases = {r["case"]: r for r in rows}
    if len(cases) != len(rows):
        raise ValueError("duplicate acceptance case")
    for row in rows:
        if row["evidence"] and not (DOCS / row["evidence"]).exists():
            raise ValueError(f"missing evidence for {row['case']}")
    worlds = {}
    for i in range(1, 13):
        key = f"D{i:02d}"
        if source(f"worlds/{key}") != read(ROOT / f"tools/p2310/worlds/{key}.json"):
            raise ValueError(f"candidate input differs from pack: {key}")
        row = cases[key]
        if not row["run_id"] or not row["run_id"].endswith("-r-" + row["revision"]):
            raise ValueError(f"missing or mismatched run revision: {key}")
        worlds[key] = {k: row[k] for k in ("run_id", "scientific_status", "blocker")}
    clouds = source("config/cloud_shapes_48")["presets"]
    if [r["id"] for r in clouds] != [f"M{i:02d}" for i in range(1, 49)]:
        raise ValueError("incomplete morphology list")
    return {
        "schema": "p2310_pack_audit_v1",
        "manifest_sha256": sha256(manifest.read_bytes()).hexdigest(),
        "verified_members": len(verified), "matching_configs": matches,
        "liquid_identity_fields": ["id", "name_zh", "formula"],
        "liquid_capabilities": liquid_capabilities()["liquids"],
        "candidate_configs_matched": len(worlds), "reported_worlds": worlds,
        "reported_cloud_status": dict(Counter(cases[c["id"]]["scientific_status"] for c in clouds)),
        "targets_only": {
            "rock_families": len(source("config/rock_families_24")["families"]),
            "world_tendencies": len(source("config/world_tendencies")["names"]),
            "wave_presets": len(source("config/wave_spectrum")["visual_presets"]),
        },
        "scope": "CONFIG_COMPARISON_AND_EVIDENCE_PATHS_ONLY_NO_PHYSICS_OR_VISUAL_SIGNOFF",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pack", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    write_json_atomic(args.report, audit(args.pack))
