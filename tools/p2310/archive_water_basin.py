"""Build a freshwater basin revision of the verified D01 archive."""

from __future__ import annotations

import argparse
import math
from pathlib import Path

from threebody.common.json import write_json_atomic
from threebody.physics.environment.integrated_archive import run_integrated_environment_archive
from threebody.web.world_catalog import readiness, world_scenario
from threebody.web.world_definition import (
    ClosedWaterBasin,
    WorldInputs,
    freeze_definition,
    load_definition,
    save_definition,
)

D01 = "p2310-d01-r-6a10c0aad6ac6254"


def archive(root, inventory_kg, *, paired=False):
    parent = load_definition(root, D01)
    if not parent:
        raise ValueError("D01 world definition required")
    model = "p2310_paired_water_basin_v2" if paired else "p2310_closed_water_basin_v1"
    basin = ClosedWaterBasin(model=model, latitude_deg=-9.8515625, longitude_deg=79.46875,
                             spacing_deg=1/128, half_cells=24, mass_kg=inventory_kg)
    area = 4 * math.pi * parent.environment.planet_radius_m**2
    remaining = parent.environment.initial_surface_liquid_water_kg_m2 - basin.mass_kg / area
    if remaining < 0:
        raise ValueError("basin mass exceeds available initial liquid")
    inputs = WorldInputs.model_validate_json(parent.model_dump_json(
        include=set(WorldInputs.model_fields)), strict=True)
    definition = freeze_definition(inputs.model_copy(update={
        "parent_revision_id": parent.revision_id, "orbit_source_run_id": D01,
        "name": "D01 风浪海洋与独立纯水湖 · 参数化归档",
        "closed_water_basin": basin,
        "environment": inputs.environment.model_copy(update={
            "initial_surface_liquid_water_kg_m2": remaining,
        }),
    }))
    save_definition(root, definition)
    output = root / "integrated_environments" / definition.run_id
    if not (output / "integrated_environment_manifest.json").is_file():
        run_integrated_environment_archive(root / D01, output, definition.environment)
    status = readiness(root, definition.run_id)
    if not status["can_enter_game"]:
        raise ValueError(status)
    state = world_scenario(root, definition.run_id, status["coverage_s"][0])
    result = state.get("closed_water_basin")
    if inventory_kg > 0 and result is None:
        raise ValueError("candidate did not pass basin or archived phase checks")
    return {"status": status, "sea_level_m": state["sea_level_m"], "basin": result}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("report", type=Path)
    parser.add_argument("--inventory-kg", type=float, default=1e11)
    parser.add_argument("--paired", action="store_true", help="Route spill to one receiver")
    args = parser.parse_args()
    result = archive(args.root.resolve(), args.inventory_kg, paired=args.paired)
    write_json_atomic(args.report, result)
    print(result["status"]["run_id"])
