"""Generate six independent P2.3.8 orbital/thermal base archives.

Campaign-specific claims are held separately from ordinary Game admission.
This script never modifies an existing P2.3.6/P2.3.7 definition or archive.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

from threebody.common.json import write_json_atomic
from threebody.errors import ConfigError
from threebody.physics.environment.integrated_archive import run_integrated_environment_archive
from threebody.physics.longrun.runner import start_long_run
from threebody.web.world_catalog import readiness
from threebody.web.world_definition import WorldInputs, freeze_definition, save_definition
from threebody.web.worldsets import simulation_settings

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from p236.generate_worlds import FLUX, GASES, RELIEF, assess, candidate  # noqa: E402

GASES.update({"CH4": "methane", "SO2": "sulfur_dioxide", "H2O": "water_vapor"})
BLOCKS = {
    "A01": "NO_VALIDATED_PHOTOCHEMISTRY_EOS_AND_ACID_SOLUTION",
    "A02": "NO_VERIFIED_HYDROCARBON_RESERVOIR_AND_MIXTURE_VLE",
    "A03": "NO_VALIDATED_CO2_ICE_MICROPHYSICS_AND_PRODUCTION_FIELD",
    "A04": "WATER_ARCHIVE_AVAILABLE; V4_SUNSET_RENDER_ACCEPTANCE_PENDING",
    "A05": "NO_VERIFIED_ERODIBLE_SOURCE_OR_WAVELENGTH_PHASE_FUNCTION",
    "A06": "NO_VERIFIED_ACID_SOLUTION_INVENTORY_OR_MINERAL_COMPATIBILITY",
}


def target_inputs(target):
    # Select initial stellar forcing for a screening target. All derived
    # temperatures and pressures are read back from the solved archive.
    key = target["id"]
    low, high = target["target_surface_temperature_K"]
    temperature = (low + high) / 2
    albedo = .2
    FLUX[key] = (temperature**4 * .95 * 5.670374419e-8 - .08) * 4 / (1 - albedo)
    RELIEF[key] = 18000.0
    prior = target["mass_radius_rotation_prior"]
    return {
        "id": key,
        "name_zh": target["name"] + " · 轨道与热力基准",
        "seed": target["seed"],
        "planet_input_suggestion": {
            "mass_earth": prior["mass_earth"],
            "radius_earth": prior["radius_earth"],
            "rotation_period_hours": prior["rotation_hours"],
            "reference_pressure_pa": math.sqrt(math.prod(target["target_surface_pressure_Pa"])),
            "gas_mole_fractions": target["initial_gas_mole_fraction_prior"],
            # Explicit initial planet inventory prior for the water world only.
            "surface_water_inventory_kg": target.get(
                "surface_water_inventory_prior_kg", 1.4e21 if key == "A04" else 0,
            ),
        },
    }


def run_world(root, target):
    fit = target_inputs(target)
    trials = []
    rejected = []
    for index in range(12):
        try:
            base, flux = candidate(fit, index)
            trials.append((abs(math.log(flux / FLUX[target["id"]])), base))
        except (ConfigError, ValueError) as exc:
            rejected.append({"candidate_index": index, "error": str(exc)})
    for _, base in sorted(trials, key=lambda row: row[0]):
        # Do not advertise a new chemistry world on the strength of v1.
        inputs = WorldInputs.model_validate_json(base.model_dump_json(
            include=set(WorldInputs.model_fields),
        ), strict=True)
        if target.get("initial_water_phase") == "ice":
            environment = inputs.environment
            inputs = inputs.model_copy(update={"environment": environment.model_copy(update={
                "initial_surface_ice_kg_m2": environment.initial_surface_liquid_water_kg_m2,
                "initial_surface_liquid_water_kg_m2": 0.,
            })})
        definition = freeze_definition(inputs.model_copy(update={
            "world_id": "p238-" + target["id"].lower(),
            "simulation": simulation_settings(2 * 86400.0, 1800.0),
        }))
        run = root / definition.run_id
        archive = root / "integrated_environments" / definition.run_id
        save_definition(root, definition)
        if not run.exists():
            start_long_run(definition.initial_state, definition.simulation, run,
                           run_id=definition.run_id)
        if not (archive / "integrated_environment_manifest.json").exists():
            run_integrated_environment_archive(run, archive, definition.environment)
        info = readiness(root, definition.run_id)
        if not info["can_enter_game"]:
            rejected.append({"candidate_index": definition.initial_state.candidate_index,
                             "issues": info["issues"]})
            continue
        row = assess(root, definition, fit)
        row["target"] = target
        row["science_status"] = "BASE_ARCHIVE_ONLY"
        row["target_blocker"] = BLOCKS.get(target["id"], "CLOUD_OBSERVATION_NOT_YET_VERIFIED")
        row["rejected_candidates"] = rejected
        return row
    return {"id": target["id"], "readiness": None, "target": target,
            "science_status": "UNAVAILABLE", "rejected_candidates": rejected}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    args.root.mkdir(exist_ok=True, parents=True)
    args.report.parent.mkdir(exist_ok=True, parents=True)
    results = []
    for file in sorted(Path(__file__).with_name("worlds").glob("A*.json")):
        row = run_world(args.root, json.loads(file.read_text()))
        results.append(row)
        print(row["id"], row["science_status"], flush=True)
        write_json_atomic(args.report, results)


if __name__ == "__main__":
    main()
