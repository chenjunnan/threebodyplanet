"""Create a v4 terrain revision over an admitted, immutable P2.3.6 science run."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from shutil import copytree, ignore_patterns
from tempfile import TemporaryDirectory

from threebody.physics.environment.integrated_archive import run_integrated_environment_archive
from threebody.web.world_catalog import readiness, world_archive, world_paths
from threebody.web.world_definition import (
    WorldInputs,
    freeze_definition,
    load_definition,
    save_definition,
)


def revise(root: Path, run: str, bond_albedo: float | None = None):
    old = load_definition(root, run)
    verified = readiness(root, run)
    if old is None or old.terrain.model != "planetary_terrain_v3" or not verified["can_enter_game"]:
        raise ValueError(f"{run} is not an admitted v3 science world")
    source, environment = world_paths(root, run)
    inputs = WorldInputs.model_validate_json(
        old.model_dump_json(include=set(WorldInputs.model_fields)), strict=True,
    )
    new_environment = old.environment
    if bond_albedo is not None:
        if not 0.0 <= bond_albedo < 1.0:
            raise ValueError("Bond albedo must be between 0 inclusive and 1 exclusive")
        archive = world_archive(root, run)
        incident = float(archive.forcing.sample(0.0).stellar_flux_w_m2.sum()) / 4
        temperature = ((incident * (1 - bond_albedo) + .08)
                       / (old.environment.emissivity * 5.670374419e-8)) ** .25
        new_environment = old.environment.model_copy(update={
            "bond_albedo": bond_albedo,
            "initial_surface_temperature_k": temperature,
            "initial_rock_temperature_k": temperature,
            "initial_air_temperature_k": temperature,
        })
    definition = freeze_definition(inputs.model_copy(update={
        "environment": new_environment,
        "name": old.name[:89] + " · 地貌 v4",
        "terrain": old.terrain.model_copy(update={"model": "planetary_terrain_v4"}),
        "parent_revision_id": old.revision_id,
        "orbit_source_run_id": source.name,
    }))
    target = environment.parent / definition.run_id
    if not target.exists():
        with TemporaryDirectory(dir=environment.parent, prefix="p236-revision-") as temp:
            staged = Path(temp) / "environment"
            if bond_albedo is None:
                copytree(environment, staged, ignore=ignore_patterns("planetary_terrain_v3.json"))
            else:
                run_integrated_environment_archive(source, staged, definition.environment)
            os.rename(staged, target)
    save_definition(root, definition)
    result = readiness(root, definition.run_id)
    if not result["can_enter_game"]:
        raise ValueError(result["issues"])
    identical = ["initial_state_sha256"]
    if bond_albedo is None:
        identical.append("environment_result_sha256")
    for key in identical:
        if result[key] != verified[key]:
            raise ValueError(f"Terrain revision changed archive hash {key}")
    if result["terrain_contract_sha256"] == verified["terrain_contract_sha256"]:
        raise ValueError("Expected different terrain hashes")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", nargs="+")
    parser.add_argument("--bond-albedo", type=float, help="Recompute environment with this prior")
    parser.add_argument("--root", type=Path, default=Path("runs"))
    args = parser.parse_args()
    results = [revise(args.root, run, args.bond_albedo) for run in args.runs]
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
