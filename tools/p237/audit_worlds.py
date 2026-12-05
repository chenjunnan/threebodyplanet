"""Audit P237 diagnostics over the eight archived P236 worlds."""
from __future__ import annotations

import argparse
import json
import math
from collections import Counter
from pathlib import Path

from threebody.web.atmosphere_column import atmosphere_diagnostics, atmosphere_surface
from threebody.web.integrated_environment_science import _snapshot_bracket
from threebody.web.world_catalog import readiness, world_archive


def audit(root, rows):
    result = []
    for row in rows:
        expected = row["readiness"]
        run = expected["run_id"]
        current = readiness(root, run)
        if not current["can_enter_game"]:
            raise ValueError(f"{run} failed admission")
        identity = ("initial_state_sha256", "environment_result_sha256", "terrain_contract_sha256")
        for field in identity:
            if current[field] != expected[field]:
                raise ValueError(f"{run} changed {field}")
        reader = world_archive(root, run)
        site = row["terrain_statistics"]["landing_site"]
        scenario = atmosphere_surface(reader, root, run)
        start, end = current["coverage_s"]
        queries = []
        for t in (start, (start+end)*.5, start+(end-start)*2/3, end):
            diagnostics = atmosphere_diagnostics(
                reader, scenario, t, site["latitude"], site["longitude"],
            )
            a, b, fraction = _snapshot_bracket(reader, t)
            for tile in diagnostics["cells"]:
                mass = tile.get("mass_kg_m2")
                if mass is None:
                    continue
                i = tile["cell_id"]
                initial = a.cells[i].cloud_water_kg_m2
                final = b.cells[i].cloud_water_kg_m2
                if not math.isclose(initial+(final-initial)*fraction, mass, rel_tol=1e-12):
                    raise ValueError((run, t, tile))
            queries.append({
                "t_s": t, "source_bracket_s": diagnostics["source_bracket_s"],
                "field_sha256": diagnostics["cloud_field_sha256"],
                "column_quality": diagnostics["column"]["quality"],
                "cloud_cells": dict(Counter(tile["quality"] for tile in diagnostics["cells"])),
                "species_candidates": sorted({
                    c["species_candidate"] for c in diagnostics["cells"] if "species_candidate" in c
                }),
                "max_supported_cloud_water_kg_m2": max(
                    (tile["mass_kg_m2"] for tile in diagnostics["cells"]
                     if tile["quality"] == "PARAMETERIZED"), default=None,
                ),
                "layers": len(diagnostics["column"]["layers"]),
                "wind": diagnostics["wind"],
            })
        if row["id"] == "S01" and any(q["column_quality"] != "VACUUM" for q in queries):
            raise ValueError("vacuum invariant")
        if row["id"] == "S02" and any(q["species_candidates"] for q in queries):
            raise ValueError("unsupported high-pressure clouds")
        result.append({"id": row["id"], "readiness": current, "queries": queries})
        print(row["id"], [q["column_quality"] for q in queries], flush=True)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("runs"))
    parser.add_argument("--worlds", type=Path, default=Path(
        "docs/development/p236-bis-ter-science/worlds.json",
    ))
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    rows = json.loads(args.worlds.read_text())
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(audit(args.root, rows), ensure_ascii=False, indent=2) + "\n")
