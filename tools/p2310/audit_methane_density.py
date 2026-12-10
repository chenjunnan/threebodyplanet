"""Reproduce the measured binary density checks and a finite basin reference case."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import CoolProp.CoolProp as cp
import numpy as np
from generate_low_pressure_methane import DENSITY_DATA_HASH, WHEEL_HASH, ReferenceEOS

from threebody.common.json import write_json_atomic
from threebody.physics.environment.lake_basin import connected_lake_basin
from threebody.physics.environment.methane_nitrogen import measured_liquid_density

NBS_PDF_HASH = "51a93ecc00888b54aee3261cf36c0d25f135f8e46e1c010d0a111621328b1319"
# Hiza, Haynes and Parrish (1977), Table 3, CH4–N2 rows only. Table 2 supplies
# the molar masses. Each observation is (temperature K IPTS-68, MPa, mol/dm³).
NBS_SERIES = (
    (.04752, 16.6119, (
        (105, .138, 26.8476), (110, .199, 26.4052), (115, .263, 25.9374),
        (120, .350, 25.4522), (125, .460, 24.9496), (130, .583, 24.4210),
        (135, .730, 23.8600), (140, .920, 23.2809),
    )),
    (.30349, 19.6759, (
        (100, .345, 26.8735), (105, .466, 26.3393), (110, .618, 25.7686),
        (115, .801, 25.1790), (120, 1.011, 24.5737),
    )),
    (.49242, 21.9375, (
        (95, .330, 27.0801), (100, .465, 26.4588), (105, .637, 25.8106),
        (110, .844, 25.1387), (115, 1.097, 24.4431), (120, 1.398, 23.7096),
        (125, 1.731, 22.9315), (130, 2.110, 22.1005),
    )),
)


def checked_bytes(path: Path, expected_hash: str) -> bytes:
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected_hash:
        raise ValueError(f"source SHA-256 mismatch for {path}")
    return data


def audit(thermoml_path: Path, nbs_path: Path, wheel_path: Path) -> dict:
    thermoml = json.loads(checked_bytes(thermoml_path, DENSITY_DATA_HASH))
    checked_bytes(nbs_path, NBS_PDF_HASH)
    checked_bytes(wheel_path, WHEEL_HASH)
    if cp.get_global_param_string("version") != "7.2.0":
        raise ValueError("requires the pinned CoolProp 7.2.0 wheel")

    entry, = (entry for entry in thermoml["PureOrMixtureData"]
              if entry["nPureOrMixtureDataNumber"] == 3)
    observation, = entry["NumValues"]
    variables = {row["nVarNumber"]: row["nVarValue"] for row in observation["VariableValue"]}
    prop, = observation["PropertyValue"]
    pressure_pa, nitrogen, temperature = variables[1] * 1000, 1 - variables[2], variables[3]
    measured = measured_liquid_density(temperature, pressure_pa, nitrogen)
    density = prop["nPropValue"]
    uncertainty = prop["CombinedUncertainty"]["nCombExpandUncertValue"]
    runtime_values = (measured["density_kg_m3"], measured["expanded_uncertainty_kg_m3"])
    if runtime_values != (density, uncertainty):
        raise ValueError("runtime reference differs from the ThermoML observation")

    eos = ReferenceEOS()
    eos.at(eos.liquid, temperature, pressure_pa, nitrogen, cp.iphase_liquid)
    richardson_eos_density = eos.liquid.rhomass()
    nbs_rows = []
    for x_n2, molar_mass_g_mol, observations in NBS_SERIES:
        for t_k, p_mpa, density_mol_dm3 in observations:
            p_pa = round(p_mpa * 1e6)
            eos.at(eos.liquid, t_k, p_pa, x_n2, cp.iphase_liquid)
            measured_kg_m3 = density_mol_dm3 * molar_mass_g_mol
            nbs_rows.append([t_k, p_pa, x_n2, measured_kg_m3, eos.liquid.rhomass()])
    errors = [abs(predicted / observed - 1.) for *_, observed, predicted in nbs_rows]

    floor = np.full((5, 7), 10.)
    floor[2] = [10., 0., 1., 4., -2., -3., 10.]
    basin = connected_lake_basin(floor, np.full(floor.shape, 2.), (2, 1))
    if basin is None:
        raise ValueError("reference depression was not resolved")
    mass_kg = 9020.
    fill = basin.retain_mass(mass_kg, density)
    return {
        "model": "p2310_binary_density_audit_v1",
        "status": "REFERENCE_ONLY",
        "eos": {"backend": "HEOS", "version": "7.2.0", "wheel_sha256": WHEEL_HASH},
        "richardson": {
            **measured, "temperature_k": temperature, "pressure_pa": pressure_pa,
            "liquid_nitrogen_mole_fraction": round(nitrogen, 3),
            "eos_kg_m3": richardson_eos_density,
            "relative_error": abs(richardson_eos_density / density - 1.),
        },
        "hiza_haynes_parrish": {
            "publication": "https://doi.org/10.1016/0021-9614(77)90173-2",
            "numeric_source": "https://nvlpubs.nist.gov/nistpubs/Legacy/IR/nbsir78-894.pdf#page=80",
            "source_sha256": NBS_PDF_HASH,
            "temperature_scale": "IPTS-68, nominal temperatures used for EOS comparison",
            "columns": ["temperature_k", "pressure_pa", "liquid_nitrogen_mole_fraction",
                        "measured_density_kg_m3", "eos_density_kg_m3"],
            "rows": [[round(v, 8) for v in row] for row in nbs_rows],
            "max_absolute_relative_error": max(errors),
        },
        "basin_fixture": {
            "geometry": "analytic_grid", "input_mass_kg": mass_kg, "density_kg_m3": density,
            "mass_capacity_range_kg": [basin.capacity_m3 * (density - uncertainty),
                                       basin.capacity_m3 * (density + uncertainty)],
            "retained_kg": fill.retained_kg, "spilled_kg": fill.spilled_kg,
            "level_m": fill.fill.level_m, "capacity_m3": basin.capacity_m3,
            "wet_cells": int(fill.fill.wet.sum()),
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("thermoml", type=Path)
    parser.add_argument("nbs_pdf", type=Path)
    parser.add_argument("coolprop_wheel", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    write_json_atomic(args.output, audit(args.thermoml, args.nbs_pdf, args.coolprop_wheel))
