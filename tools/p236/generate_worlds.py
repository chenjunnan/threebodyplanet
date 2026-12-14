"""Generate and assess the eight P2.3.6 target worlds using production archive readers."""

from __future__ import annotations

import argparse
import json
import math
import os
from importlib.resources import files
from pathlib import Path

import numpy as np

from threebody.common.json import write_json_atomic
from threebody.errors import ConfigError
from threebody.physics.environment.geology import G, tide_tensor, time_weights
from threebody.physics.environment.integrated_archive import run_integrated_environment_archive
from threebody.physics.environment.integrated_models import IntegratedEnvironmentConfig
from threebody.physics.longrun.runner import start_long_run
from threebody.web.world_catalog import readiness, world_archive, world_scenario
from threebody.web.world_creation import DraftRequest, draft_world
from threebody.web.world_definition import TerrainDefinition, freeze_definition, save_definition
from threebody.web.worldsets import simulation_settings

GASES = {"N2": "nitrogen", "O2": "oxygen", "CO2": "carbon_dioxide", "Ar": "argon",
         "CH4": "methane", "NH3": "ammonia", "SO2": "sulfur_dioxide"}
# Screening objectives for initial irradiance, not archived environmental outcomes.
FLUX = dict(
    T01=6800.0, T02=410.0, T03=1375.0, T04=1850.0, S01=8400.0, S02=3500.0, S03=1380.0, S04=590.0
)
RELIEF = dict(
    T01=69000.0,
    T02=31000.0,
    T03=27000.0,
    T04=42000.0,
    S01=18000.0,
    S02=23000.0,
    S03=23000.0,
    S04=42000.0,
)


def interval(lower, upper=None):
    return dict(min=lower, max=lower if upper is None else upper, distribution="uniform")


def candidate(target, index):
    key = target["id"]
    suggested = target["planet_input_suggestion"]
    mass = suggested["mass_earth"] * 5.9722e24
    radius = suggested["radius_earth"] * 6.371e6
    separation = math.sqrt(3.828e26 / (4 * math.pi * FLUX[key]))
    mapping = json.loads(files("threebody.web.static").joinpath("world_preset.json").read_text())
    generator = mapping["world_generation"]["generator"]
    generator["stars"]["mass_solar"] = interval(0.91, 1.09)
    generator["planet"] = {
        "mass_earth": interval(suggested["mass_earth"]),
        "density_kg_m3": interval(mass / (4 / 3 * math.pi * radius**3)),
    }
    generator["planet_rotation"]["period_s"] = interval(suggested["rotation_period_hours"] * 3600)
    geometry = generator["geometry"]
    for lane, distance in (("inner", 1.1e12), ("outer", 5e12), ("planet", separation)):
        geometry[lane]["periapsis_m"] = interval(0.84 * distance, 1.04 * distance)
        geometry[lane]["eccentricity"] = interval(0.0, 0.12)
    geometry["planet"]["host_weights"] = {"star-1": 1, "star-2": 0, "star-3": 0, "barycenter": 0}
    constraints = generator["initial_constraints"]
    constraints["planet_speed"].update(absolute_max_mps=200000, escape_speed_fraction_max=0.98)
    inputs = draft_world(
        DraftRequest(
            world_id=f"p236-{key.lower()}",
            name=f"{key} {target['name_zh']} · 候选归档",
            seed=target["seed"],
            profile="vacuum" if key == "S01" else "random",
            candidate_index=index,
            generator_config=mapping,
        )
    )
    *stars, planet = inputs.initial_state.bodies
    relative = np.array([star.position_m for star in stars]) - planet.position_m
    distances = np.linalg.norm(relative, axis=1)
    flux = sum(
        star.properties["luminosity_w"] / (4 * math.pi * d**2)
        for star, d in zip(stars, distances, strict=True)
    )
    tide_tensor([star.mass_kg for star in stars], relative, planet.radius_m)
    environment = inputs.environment.model_dump(mode="json")
    gravity = G * planet.mass_kg / planet.radius_m**2
    column = suggested["surface_water_inventory_kg"] / (4 * math.pi * planet.radius_m**2)
    pressure = suggested["reference_pressure_pa"]
    gases = {GASES[g]: value for g, value in suggested["gas_mole_fractions"].items()}
    albedo = 0.59 if key == "T02" else 0.28 if key in {"S03", "T03"} else 0.20
    temperature = ((flux * (1 - albedo) / 4 + 0.08) / (0.95 * 5.670374419e-8)) ** 0.25
    environment.update(
        fidelity_mode="CUSTOM",
        latitude_count=8,
        longitude_count=16,
        max_internal_step_s=300.0,
        output_interval_s=3600.0,
        max_orbit_sample_interval_s=1800.0,
        bond_albedo=albedo,
        initial_surface_temperature_k=temperature,
        initial_rock_temperature_k=temperature,
        initial_air_temperature_k=temperature,
        atmosphere={
            "column_mass_kg_m2": pressure / gravity,
            "mole_fractions": {
                gas: (gases or {"nitrogen": 1.0}).get(gas, 0.0)
                for gas in environment["atmosphere"]["mole_fractions"]
            },
        },
        initial_surface_ice_kg_m2=column if key == "T02" else 0.0,
        initial_surface_liquid_water_kg_m2=0.0 if key == "T02" else column,
        surface_air_exchange_w_m2_k=1.0 if 0 < pressure < 1000 else 12.0,
        horizontal_air_exchange_w_m2_k=0.1 if 0 < pressure < 1000 else 0.5,
        surface_material_column_mass_kg_m2=1200.0 if key in {"T04", "S01"} else 200000.0,
    )
    environment = IntegratedEnvironmentConfig.model_validate_json(json.dumps(environment))
    return freeze_definition(
        inputs.model_copy(
            update={
                "environment": environment,
                "simulation": simulation_settings(3 * 86400.0, 1800.0),
                "terrain": TerrainDefinition(model="planetary_terrain_v3", relief_m=RELIEF[key]),
            }
        )
    ), float(flux)


def assess(root, definition, target):
    info = readiness(root, definition.run_id)
    if not info["can_enter_game"]:
        raise ConfigError(str(info["issues"]))
    reader = world_archive(root, definition.run_id)
    scenario = world_scenario(root, definition.run_id, info["coverage_s"][0])
    profile = scenario["terrain_model"]["geology_profile"]
    snapshots = list(reader.iter_snapshots())
    times = [s.t_s for s in snapshots]
    weights = time_weights(times)
    pressure = weights @ [np.mean([c.surface_pressure_pa for c in s.cells]) for s in snapshots]
    flux = np.array([np.sum(reader.forcing.sample(t).stellar_flux_w_m2) for t in times])
    return dict(
        id=target["id"],
        readiness=info,
        profile=profile,
        candidate_index=definition.initial_state.candidate_index,
        parsed_inputs=definition.model_dump(mode="json"),
        mean_pressure_pa=float(pressure),
        mean_top_of_atmosphere_flux_w_m2=float(weights @ flux),
        grid=reader.manifest["grid"],
        terrain_statistics=scenario.get("terrain_statistics"),
        archive=str(reader.environment_dir.relative_to(root)),
    )


def evaluate_targets(records):
    by_id = {r["id"]: r for r in records if r.get("readiness")}
    s03 = by_id.get("S03")
    for key, row in by_id.items():
        profile = row["profile"]
        temperature = profile["thermal"]["area_time_mean_k"]
        pressure = row["mean_pressure_pa"]
        terrain = row["terrain_statistics"]
        sea = terrain["sea_coverage"]
        ice = profile["condensed_ice_fraction"]
        gases = row["parsed_inputs"]["environment"]["atmosphere"]["mole_fractions"]
        checks = {
            "T01": {
                "temperature_ge_400k": temperature >= 400,
                "tides_ge_10_times_s03": (
                    profile["tide"]["eta_rms"] >= 10 * s03["profile"]["tide"]["eta_rms"]
                    if s03
                    else None
                ),
            },
            "T02": {"temperature_le_240k": temperature <= 240, "ice_fraction_ge_0_8": ice >= 0.8},
            "T03": {
                "temperate": 273 <= temperature <= 310,
                "liquid_fraction_ge_0_5": ice <= 0.5,
                "ocean_coverage_ge_0_6": sea >= 0.6,
                "dry_landing_site": bool(terrain["landing_site"]),
            },
            "T04": {
                "local_temperature_p95_p05_ge_100k": profile["thermal"]["max_local_p95_minus_p05_k"]
                >= 100
            },
            "S01": {"vacuum": pressure == 0},
            "S02": {
                "temperature_ge_400k": temperature >= 400,
                "pressure_ge_1mpa": pressure >= 1e6,
                "co2_fraction_ge_0_9": gases["carbon_dioxide"] >= 0.9,
            },
            "S03": {"temperate": 273 <= temperature <= 310, "water_and_land": 0 < sea < 1},
            "S04": {
                "temperature_le_260k": temperature <= 260,
                "pressure_100_to_2000pa": 100 <= pressure <= 2000,
                "co2_fraction_ge_0_9": gases["carbon_dioxide"] >= 0.9,
            },
        }[key]
        row["target_checks"] = checks
        row["target_pass"] = all(checks.values())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("targets", type=Path)
    parser.add_argument("--root", type=Path, default=Path("runs"))
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--world", action="append")
    parser.add_argument(
        "--selection",
        type=Path,
        help="Prefer verified candidate indices recorded in a previous evaluation",
    )
    args = parser.parse_args()
    targets = json.loads(args.targets.read_text())["worlds"]
    selection = json.loads(args.selection.read_text()) if args.selection else {}
    records = []
    search = args.root / ".p236-candidates"
    search.mkdir(parents=True, exist_ok=True)
    (search / "integrated_environments").mkdir(exist_ok=True)
    (search / "world_definitions").mkdir(exist_ok=True)
    for target in targets:
        key = target["id"]
        if args.world and key not in args.world:
            continue
        errors, candidates = [], []
        for index in range(12):
            try:
                definition, flux = candidate(target, index)
                priority = 0 if selection.get(key) == index else 1
                candidates.append(((priority, abs(math.log(flux / FLUX[key]))), definition))
            except (ConfigError, ValueError) as exc:
                errors.append(f"candidate {index}: {exc}")
        for _, definition in sorted(candidates, key=lambda row: row[0]):
            selected = (args.root / "world_definitions" / f"{definition.run_id}.json").is_file()
            try:
                if selected:
                    result = assess(args.root, definition, target)
                else:
                    run = search / definition.run_id
                    archive = search / "integrated_environments" / definition.run_id
                    save_definition(search, definition)
                    if not run.exists():
                        start_long_run(
                            definition.initial_state,
                            definition.simulation,
                            run,
                            run_id=definition.run_id,
                        )
                    manifest = archive / "integrated_environment_manifest.json"
                    if not manifest.exists() or json.loads(manifest.read_text())["status"] != (
                        "COMPLETED"
                    ):
                        run_integrated_environment_archive(run, archive, definition.environment)
                    result = assess(search, definition, target)
                    save_definition(args.root, definition)
                    (args.root / "integrated_environments").mkdir(exist_ok=True)
                    os.rename(run, args.root / definition.run_id)
                    os.rename(archive, args.root / "integrated_environments" / definition.run_id)
                    result = assess(args.root, definition, target)
                result["rejected_candidates"] = errors
                records.append(result)
                print(key, definition.run_id, "GAME_READY", flush=True)
                break
            except (ConfigError, ValueError, OSError) as exc:
                errors.append(f"candidate {definition.initial_state.candidate_index}: {exc}")
        else:
            records.append(dict(id=key, readiness=None, rejected_candidates=errors))
            print(key, "NOT_READY", errors[-1:] or "no candidate", flush=True)
        args.report.parent.mkdir(parents=True, exist_ok=True)
        write_json_atomic(args.report, records)
    evaluate_targets(records)
    write_json_atomic(args.report, records)


if __name__ == "__main__":
    main()
