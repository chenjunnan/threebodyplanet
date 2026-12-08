"""Screen the first water, vacuum and rock candidates using verified archives."""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

from threebody.common.json import sha256_json, write_json_atomic
from threebody.errors import ConfigError
from threebody.physics.environment.integrated_archive import run_integrated_environment_archive
from threebody.physics.longrun.runner import start_long_run
from threebody.web.integrated_environment_science import _point_payload
from threebody.web.planet_scenarios import environment_terrain_height
from threebody.web.surface_dynamics import _move, surface_dynamics
from threebody.web.world_catalog import readiness, world_archive, world_scenario
from threebody.web.world_definition import (
    TerrainDefinition,
    WorldInputs,
    freeze_definition,
    save_definition,
)

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from p236.generate_worlds import FLUX, RELIEF, candidate  # noqa: E402

FLUID_AND_VOLCANISM_BLOCKERS = {
    "D02": "METHANE_RESERVOIR_AND_MIXTURE_EQUILIBRIUM",
    "D03": "AMMONIA_RESERVOIR_AND_MIXTURE_EQUILIBRIUM",
    "D04": "HIGH_PRESSURE_CO2_EOS_AND_RESERVOIR",
    "D05": "ACID_WATER_ACTIVITY_AND_MINERAL_NEUTRALIZATION",
    "D06": "MAGMATIC_ENERGY_AND_VOLATILE_EVENT_BUDGET",
    "D07": "SUBSURFACE_CRYOMAGMA_AND_FINITE_RELEASE",
    "D08": "VALIDATED_DEEP_CONVECTION_AND_PARTICLE_OPTICS",
    "D09": "VALIDATED_BAND_DYNAMICS",
    "D10": "COLD_ROCK_FAMILY_ASSETS_AND_COVERAGE",
}


def inputs(target, index):
    key = target["id"]
    # Reuse the production initial-state generator and its checked candidate path.
    alias = "S01" if key == "D11" else key
    prior = target["initial_target"]
    temp = prior["surface_temperature_target_K"]
    FLUX[alias] = (temp**4*.95*5.670374419e-8-.08)*4/.8
    RELIEF[alias] = 22000. if key == "D11" else 12500.
    inventory = 1.4e21 if key == "D01" else 0.
    base, flux = candidate({
        "id": alias, "name_zh": target["name_zh"], "seed": target["seed"],
        "planet_input_suggestion": {
            "mass_earth": prior["mass_earth"], "radius_earth": prior["radius_earth"],
            "rotation_period_hours": prior["rotation_period_h"],
            "reference_pressure_pa": prior["surface_pressure_target_Pa"],
            "gas_mole_fractions": prior["dry_gas_mole_fractions"],
            "surface_water_inventory_kg": inventory,
        },
    }, index)
    source = WorldInputs.model_validate_json(
        base.model_dump_json(include=set(WorldInputs.model_fields)), strict=True,
    )
    update = {"world_id": f"p2310-{key.lower()}", "name": f"{key} {target['name_zh']} · 候选归档",
              "terrain": TerrainDefinition(model="planetary_terrain_v4", relief_m=RELIEF[alias]),
              "generation_provenance": {**source.generation_provenance,
                  "p2310_candidate_config_sha256": sha256_json(target),
                  "surface_water_inventory_prior_kg": inventory}}
    if key == "D01":
        env = source.environment.model_copy(update={"surface_material_column_mass_kg_m2": 5000.})
        update["environment"] = env
    return freeze_definition(source.model_copy(update=update)), abs(math.log(flux/FLUX[alias]))


def verify(root, key, run_id):
    reader = world_archive(root, run_id)
    snapshots = list(reader.iter_snapshots())
    manifest = reader.manifest
    scene = world_scenario(root, run_id, snapshots[0].t_s)
    if key == "D11":
        maximum = max(c.surface_pressure_pa for s in snapshots for c in s.cells)
        accepted = maximum == 0 and scene["atmospheric_inventory_status"] == "VACUUM"
        return {"supported_subset": accepted, "max_surface_pressure_pa": maximum,
                "terrain_model": scene["terrain_model"]["model"]}
    if key == "D12":
        # A central-difference test on the same continuous terrain used by Game.
        radius = reader.config.planet_radius_m
        sites = [(c.latitude_deg, c.longitude_deg) for c in snapshots[0].cells]
        nearby = [(lat + y*.025, lon + x*.025) for lat, lon in sites
                  for x in (-1, 0, 1) for y in (-1, 0, 1)]
        from threebody.web.atmosphere_column import _geodetic

        def elevations(east, north):
            points = [_geodetic(*_move(lat, lon, east, north, radius)) for lat, lon in nearby]
            return environment_terrain_height(
                np.asarray(points), scene["terrain_modes"], scene["terrain_model"],
                scene["parameters"]["relief_m"], scene["parameters"]["terrain_shape_exponent"],
            )

        grade = np.hypot(elevations(3, 0)-elevations(-3, 0),
                         elevations(0, 3)-elevations(0, -3))/6
        index = next((i for i in np.argsort(-grade) if .28 <= grade[i] <= .9), None)
        if index is None:
            return {"supported_subset": False, "reason": "NO_MEASURED_SLOPE_IN_TEST_DOMAIN"}
        lat, lon = nearby[index]
        return {"supported_subset": True, "latitude_deg": lat, "longitude_deg": lon,
                "grade_m_per_m": float(grade[index]),
                "slope_deg": math.degrees(math.atan(float(grade[index]))),
                "full_slope_matrix_validated": False}
    for frame in reversed(snapshots[1:]):
        for cell in sorted(
            frame.cells,
            key=lambda c: -math.hypot(c.eastward_wind_m_s or 0., c.northward_wind_m_s or 0.),
        )[:20]:
            if cell.liquid_water_kg_m2 <= 0 or not 274 <= cell.surface_temperature_k <= 332:
                continue
            point = _point_payload(reader, frame, frame, 0., cell.latitude_deg, cell.longitude_deg)
            waves = surface_dynamics(root, run_id, reader, point)
            if waves and waves["bands"] and max(b["amplitude_m"] for b in waves["bands"]) > .001:
                return {"supported_subset": True, "point": point["query"], "waves": waves,
                        "foam_and_breaking_validated": False,
                        "environment_source_sha256": manifest["result_sha256"]}
    return {"supported_subset": False, "reason": "NO_ARCHIVED_OBSERVABLE_WIND_WAVE_POSITIVE"}


def screen(root, target):
    key = target["id"]
    trials = []
    refused = []
    for index in range(12):
        try:
            definition, score = inputs(target, index)
            trials.append((score, definition))
        except (ConfigError, ValueError) as exc:
            refused.append({"index": index, "reason": str(exc)})
    for _, definition in sorted(trials, key=lambda row: row[0]):
        run, archive = (root / definition.run_id,
                        root / "integrated_environments" / definition.run_id)
        try:
            save_definition(root, definition)
            if not run.exists():
                start_long_run(definition.initial_state, definition.simulation, run,
                               run_id=definition.run_id)
            if not (archive / "integrated_environment_manifest.json").exists():
                run_integrated_environment_archive(run, archive, definition.environment)
            info = readiness(root, definition.run_id)
            if not info["can_enter_game"]:
                refused.append({"run": definition.run_id, "reason": info["issues"]})
                continue
            evidence = verify(root, key, definition.run_id)
            if not evidence["supported_subset"]:
                refused.append({"run": definition.run_id, "readiness": info, **evidence})
                continue
            return {"id": key, "status": "SUPPORTED_SUBSET_ARCHIVED", "readiness": info,
                    "definition_sha256": definition.config_sha256, "evidence": evidence,
                    "refused": refused}
        except (ConfigError, ValueError) as exc:
            refused.append({"run": definition.run_id, "reason": str(exc)})
    return {"id": key, "status": "NO_ACCEPTED_WITNESS", "refused": refused}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    args.root.mkdir(parents=True, exist_ok=True)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    reports = []
    for file in sorted(Path(__file__).with_name("worlds").glob("D*.json")):
        target = json.loads(file.read_text())
        key = target["id"]
        row = (screen(args.root.resolve(), target) if key in {"D01", "D11", "D12"} else {
            "id": key, "status": "TARGET_UNAVAILABLE", "blocker": FLUID_AND_VOLCANISM_BLOCKERS[key],
            "candidate_sha256": sha256_json(target),
        })
        reports.append(row)
        print(key, row["status"], flush=True)
        write_json_atomic(args.report, reports)
