"""Replay v1 water columns in the v2 budget solver with prescribed archived forcing."""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

from threebody.common.json import sha256_json, write_json_atomic
from threebody.physics.environment.integrated_environment_v2 import (
    EnvironmentV2,
    Forcing,
    PhaseLaw,
    Species,
)
from threebody.physics.environment.integrated_models import GAS_MOLAR_MASS_KG_MOL
from threebody.physics.environment.integrated_v2_archive import advance_archive
from threebody.physics.environment.liquid_properties import pure_liquid_properties
from threebody.web.atmosphere_column import CP_MOLAR
from threebody.web.world_catalog import world_archive

ATOMS = {
    "nitrogen": {"N": 2}, "oxygen": {"O": 2}, "carbon_dioxide": {"C": 1, "O": 2},
    "nitrogen_dioxide": {"N": 1, "O": 2}, "methane": {"C": 1, "H": 4},
    "sulfur_dioxide": {"S": 1, "O": 2}, "water_vapor": {"H": 2, "O": 1},
    "hydrogen": {"H": 2}, "helium": {"He": 1}, "ammonia": {"N": 1, "H": 3},
    "argon": {"Ar": 1},
}


def audit(reader, output):
    sequence = list(reader.iter_snapshots())
    start = next((i for i, frame in enumerate(sequence[:-2]) if any(
        c.cloud_water_kg_m2 > 0 and 274 <= c.surface_temperature_k <= 332 for c in frame.cells
    )), None)
    if start is None:
        raise ValueError("no positive archived water cloud support in the liquid reference range")
    frames = sequence[start:start + 3]
    grid = tuple(reader.manifest["grid"])
    config = reader.config
    gravity = config.surface_gravity_m_s2
    species = tuple(Species(key, molar_mass, ATOMS[key])
                    for key, molar_mass in GAS_MOLAR_MASS_KG_MOL.items())
    names = [s.name for s in species]
    water_index = names.index("water_vapor")
    water_mass = species[water_index].molar_mass_kg_mol
    reference = pure_liquid_properties("H2O", 300.)
    # A prescribed box height and a response timescale based on the v1
    # precipitation prior. No transport or humidity is prescribed from visuals.
    height_m = 1000.
    response_s = config.precipitation_timescale_s
    source = {"environment_sha256": reader.manifest["result_sha256"], "model": "COLUMN_REPLAY",
              "frames_s": [frame.t_s for frame in frames], "box_height_m": height_m,
              "vertical_prior": "TWO_ISOTHERMAL_LAYERS_EQUAL_INITIAL_COLUMN_MASS",
              "phase_response_s": response_s, "water_reference_sha256": reference["source_sha256"],
              "forcing_and_rate_quality": "PARAMETERIZED_REFERENCE_ONLY"}
    # Prepare the saturation curve once so the non-linear phase solve at every
    # cell uses exactly the same tabulation and explicit interpolation domain.
    temperatures = np.arange(274., 333.)
    pressures = [pure_liquid_properties("H2O", t)["properties"]["saturation_pressure_pa"]
                 for t in temperatures]
    law = PhaseLaw("water_vapor", "liquid", (274., 332.),
                   reference["properties"]["latent_heat_j_kg"] * water_mass, response_s,
                   height_m / response_s, sha256_json(source),
                   lambda temperature: np.interp(temperature, temperatures, pressures))
    engine = EnvironmentV2(species, [0., height_m / 2, height_m], [law])
    gas = []
    for cell in frames[0].cells:
        total = cell.surface_pressure_pa / (gravity * cell.mean_molar_mass_kg_mol)
        gas.append([total * cell.gas_mole_fractions[key] for key in names])
    gas = np.array(gas).reshape(*grid, 1, len(names)) / 2
    state = engine.initialize(np.repeat(gas, 2, axis=2))
    state.time_s = frames[0].t_s
    cloud = np.array([
        cell.cloud_water_kg_m2 if 274 <= cell.surface_temperature_k <= 332 else 0.
        for cell in frames[0].cells
    ]).reshape(*grid, 1) / (2 * water_mass)
    state.condensate[..., water_index] = cloud
    schedule = []
    for before, after in zip(frames, frames[1:], strict=False):
        cells = after.cells
        air = np.array([c.air_temperature_k for c in cells]).reshape(*grid, 1)
        air = np.repeat(air, 2, axis=2)
        capacities = np.array([
            sum(c.gas_mole_fractions[key] * CP_MOLAR[key] for key in names)
            * c.surface_pressure_pa / (gravity * c.mean_molar_mass_kg_mol) for c in cells
        ]).reshape(*grid, 1) / 2
        capacities = np.repeat(capacities, 2, axis=2)
        zeros = np.zeros_like(air)
        forcing = Forcing(air, np.full_like(air, gravity), capacities, zeros, zeros, zeros)
        schedule.append((after.t_s - before.t_s, forcing))
    options = {"max_step_s": 300., "forcing_source_sha256": sha256_json(source)}
    expected, manifest = advance_archive(
        output / "uninterrupted", engine, state, schedule, **options,
    )
    advance_archive(output / "resumed", engine, state, schedule, limit=1, **options)
    restored, restored_report = advance_archive(
        output / "resumed", engine, state, schedule, **options,
    )
    fine, _ = advance_archive(output / "fine", engine, state, schedule,
                              **{**options, "max_step_s": 150.})
    exact = restored_report["result_sha256"] == manifest["result_sha256"] and all(
        np.array_equal(getattr(expected, name), getattr(restored, name))
        for name in ("gas", "condensate", "deposited", "heat_j_m2")
    )
    if not exact:
        raise ValueError("resumed v2 state diverged from the uninterrupted run")
    element_error = {key: value - engine.budget(state)[key]
                     for key, value in engine.budget(expected).items()}
    return {"source": source, "quality": "PRESCRIBED_FORCING_REFERENCE", "restart_exact": exact,
            "archive_sha256": manifest["result_sha256"], "element_error": element_error,
            "initial_liquid_cloud_mol_m2_sum": float(state.condensate.sum()),
            "ending_cloud_mol_m2_sum": float(expected.condensate.sum()),
            "ending_deposited_mol_m2_sum": float(expected.deposited.sum()),
            "fine_deposited_mol_m2_sum": float(fine.deposited.sum()),
            "latent_heat_j_m2_sum": float(expected.heat_j_m2.sum())}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("run")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    write_json_atomic(args.output / "v2-replay.json",
                      audit(world_archive(args.root.resolve(), args.run), args.output))
