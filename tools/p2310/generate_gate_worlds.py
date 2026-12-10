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
from threebody.physics.environment.methane_nitrogen import screen_binary_vapor
from threebody.physics.longrun.runner import start_long_run
from threebody.web.integrated_environment_science import _point_payload
from threebody.web.planet_scenarios import environment_terrain_height
from threebody.web.surface_dynamics import surface_dynamics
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


def check_slopes(scene, radius):
    # Cover the globe, then sample the vicinities of narrow scarps in the archived model.
    model = scene["terrain_model"]
    index = np.arange(1 << 15)
    z = 1 - (index + .5) * 2 / index.size
    longitude = index * (math.pi * (3 - math.sqrt(5)))
    equatorial = np.sqrt(1 - z**2)
    sites = [np.column_stack((equatorial * np.cos(longitude),
                              equatorial * np.sin(longitude), z))]
    for fault in model["faults"]:
        normal = np.array(fault["great_circle_normal_unit"])
        center = np.array(fault["center_unit"])
        center -= normal * np.dot(normal, center)
        center /= np.linalg.norm(center)
        along = np.linspace(-1, 1, 65) * fault["extent_rad"]
        across = np.linspace(-1.25, 1.25, 97) * fault["half_width_rad"]
        trace = np.cos(along)[:, None] * center + np.sin(along)[:, None] * np.cross(normal, center)
        grid = np.cos(across)[None, :, None] * trace[:, None, :]
        grid += np.sin(across)[None, :, None] * normal
        sites.append(grid.reshape(-1, 3))

    points = np.concatenate(sites)
    east = np.column_stack((-points[:, 1], points[:, 0], np.zeros(len(points))))
    east /= np.linalg.norm(east, axis=1)[:, None]
    north = np.cross(points, east)
    offset = 3. / radius

    def height(direction):
        shifted = points * math.cos(offset) + direction * math.sin(offset)
        return environment_terrain_height(
            shifted, scene["terrain_modes"], model, scene["parameters"]["relief_m"],
            scene["parameters"]["terrain_shape_exponent"],
        )

    grade = np.hypot(height(east)-height(-east), height(north)-height(-north)) / 6
    eligible = np.flatnonzero((grade >= .28) & (grade <= .9))
    measurement = {"sampling": "GLOBAL_FIBONACCI_AND_ARCHIVED_FAULTS",
                   "sample_count": len(points), "max_sampled_grade": float(np.max(grade)),
                   "eligible_count": len(eligible)}
    if not len(eligible):
        return {"supported_subset": False, "reason": "NO_MEASURED_SLOPE_IN_TEST_DOMAIN",
                **measurement}
    best = eligible[np.argmax(grade[eligible])]
    x, y, z = points[best]
    return {"supported_subset": True, "latitude_deg": math.degrees(math.asin(z)),
            "longitude_deg": math.degrees(math.atan2(y, x)), "grade_m_per_m": float(grade[best]),
            "slope_deg": math.degrees(math.atan(grade[best])),
            "full_slope_matrix_validated": False, **measurement}


def verify(root, key, run_id):
    reader = world_archive(root, run_id)
    snapshots = list(reader.iter_snapshots())
    manifest = reader.manifest
    if key == "D02":
        config = reader.config
        cells = [cell for frame in snapshots for cell in frame.cells]
        if any(not math.isclose(c.gas_mole_fractions["nitrogen"]+c.gas_mole_fractions["methane"],
                                1., abs_tol=1e-12, rel_tol=0.) for c in cells):
            return {"supported_subset": False, "reason": "NONBINARY_ATMOSPHERE"}
        temperature = [cell.surface_temperature_k for cell in cells]
        pressure = [cell.surface_pressure_pa for cell in cells]
        nitrogen = [cell.gas_mole_fractions["nitrogen"] for cell in cells]
        result = screen_binary_vapor(temperature, pressure, nitrogen)
        within = result["sample_count"] - result["out_of_domain"]
        reason = "NO_SAMPLES_INSIDE_LOW_PRESSURE_EOS_DOMAIN"
        if within:
            reason = ("UNDERSATURATED_BASELINE_GAS_NO_VERIFIED_SURFACE_RESERVOIR"
                      if result["undersaturated"] == within
                      else "NO_VERIFIED_SURFACE_EXCHANGE_AND_MIXTURE_DENSITY")
        return {"supported_subset": False,
                "reason": reason, "binary_vapor_screen": result,
                "surface_temperature_range_k": [min(temperature), max(temperature)],
                "surface_pressure_range_pa": [min(pressure), max(pressure)],
                "initial_methane_gas_kg_m2": config.atmosphere.initial_species_column_mass()[
                    "methane"
                ],
                "forcing": "INTEGRATED_ENVIRONMENT_V1_REFERENCE_ONLY",
                "surface_methane_inventory_kg": None}
    scene = world_scenario(root, run_id, snapshots[0].t_s)
    if key == "D11":
        maximum = max(c.surface_pressure_pa for s in snapshots for c in s.cells)
        accepted = maximum == 0 and scene["atmospheric_inventory_status"] == "VACUUM"
        return {"supported_subset": accepted, "max_surface_pressure_pa": maximum,
                "terrain_model": scene["terrain_model"]["model"]}
    if key == "D12":
        return check_slopes(scene, reader.config.planet_radius_m)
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
    parser.add_argument("--research-d02", action="store_true",
                        help="screen D02 under a separate p2310-research subdirectory")
    args = parser.parse_args()
    args.root.mkdir(parents=True, exist_ok=True)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    reports = []
    for file in sorted(Path(__file__).with_name("worlds").glob("D*.json")):
        target = json.loads(file.read_text())
        if args.research_d02:
            if target["id"] == "D02":
                row = screen(args.root / "p2310-research", target)
                reports.append(row)
                write_json_atomic(args.report, reports)
                print(row["id"], row["status"], flush=True)
            continue
        key = target["id"]
        row = (screen(args.root.resolve(), target) if key in {"D01", "D11", "D12"} else {
            "id": key, "status": "TARGET_UNAVAILABLE", "blocker": FLUID_AND_VOLCANISM_BLOCKERS[key],
            "candidate_sha256": sha256_json(target),
        })
        reports.append(row)
        print(key, row["status"], flush=True)
        write_json_atomic(args.report, reports)
