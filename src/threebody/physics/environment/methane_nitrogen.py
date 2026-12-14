"""Measured methane–nitrogen coexistence and closed isothermal/isobaric flash."""

from __future__ import annotations

import json
import math
from functools import lru_cache
from importlib.resources import files

import numpy as np
from scipy.interpolate import RegularGridInterpolator

from threebody.common.json import sha256_json

MODEL = "p2310_ch4_n2_tp_flash_v1"


@lru_cache(maxsize=1)
def _measurements():
    table = json.loads(files("threebody.resources").joinpath("p2310_ch4_n2_vle.json").read_text())
    return table, sha256_json(table)


def binary_vle_reference() -> dict:
    table, digest = _measurements()
    return {
        "model": MODEL, "species": ["CH4", "N2"], "source_sha256": digest,
        "source": table["source"], "status": "REFERENCE_ONLY",
        "measured_isotherms": [{
            "temperature_k": iso["temperature_k"],
            "mixed_pressure_domain_pa": [iso["rows"][0][0], iso["rows"][-1][0]],
        } for iso in table["isotherms"]],
    }


@lru_cache(maxsize=1)
def _low_pressure_model():
    table = json.loads(files("threebody.resources").joinpath(
        "p2310_ch4_n2_low_pressure.json"
    ).read_text())
    sampler = RegularGridInterpolator(
        (table["temperatures_k"], table["pressures_pa"]), np.asarray(table["rows"]),
        bounds_error=False, fill_value=np.nan,
    )
    return table, sha256_json(table), sampler


def low_pressure_reference() -> dict:
    table, digest, _ = _low_pressure_model()
    return {
        "model": table["model"], "species": ["CH4", "N2"], "source_sha256": digest,
        "source": table["source"], "status": table["status"],
        "temperature_domain_k": [table["temperatures_k"][0], table["temperatures_k"][-1]],
        "pressure_domain_pa": [table["pressures_pa"][0], table["pressures_pa"][-1]],
        "density_status": table["validation"]["density"]["status"],
    }


def measured_density_reference() -> dict:
    """Describe the single binary liquid density observation in the ThermoML data."""
    table, _, _ = _low_pressure_model()
    density = table["validation"]["density"]
    return {
        "model": "p2310_ch4_n2_measured_density_v1",
        "status": "REFERENCE_ONLY",
        "species": ["CH4", "N2"],
        "phase": "LIQUID",
        "source": density["source"],
        "source_sha256": density["dataset_sha256"],
        "sampling": "EXACT_MEASUREMENT_ONLY",
        "temperature_k": density["temperature_k"],
        "pressure_pa": density["pressure_pa"],
        "liquid_nitrogen_mole_fraction": density["nitrogen_fraction"],
        "density_kg_m3": density["measured_kg_m3"],
        "expanded_uncertainty_kg_m3": density["reported_expanded_uncertainty_kg_m3"],
    }


def measured_liquid_density(
    temperature_k: float, pressure_pa: float, liquid_nitrogen_mole_fraction: float,
) -> dict:
    """Look up the bulk liquid observation at its reported state, without interpolation."""
    reference = measured_density_reference()
    state = (temperature_k, pressure_pa, liquid_nitrogen_mole_fraction)
    if (not all(math.isfinite(value) for value in state) or temperature_k <= 0
            or pressure_pa <= 0 or not 0 <= liquid_nitrogen_mole_fraction <= 1):
        raise ValueError("invalid binary liquid state")
    common = {key: reference[key] for key in ("model", "source", "source_sha256")}
    measured_state = (
        reference["temperature_k"], reference["pressure_pa"],
        reference["liquid_nitrogen_mole_fraction"],
    )
    # Ignore floating-point roundoff, including N2 computed as 1 - x_CH4.
    if any(not math.isclose(value, measured, rel_tol=1e-14, abs_tol=0)
           for value, measured in zip(state, measured_state, strict=True)):
        return {**common, "quality": "UNAVAILABLE", "reason": "OUTSIDE_MEASURED_LIQUID_STATE",
                "density_kg_m3": None, "expanded_uncertainty_kg_m3": None}
    return {**common, "quality": "MEASURED_LIQUID_DENSITY",
            "density_kg_m3": reference["density_kg_m3"],
            "expanded_uncertainty_kg_m3": reference["expanded_uncertainty_kg_m3"]}


def screen_binary_vapor(temperature_k, pressure_pa, nitrogen_mole_fraction) -> dict:
    """Assess known binary gas against the reference dew composition, over a sample grid."""
    temperature = np.asarray(temperature_k, dtype=float)
    pressure = np.asarray(pressure_pa, dtype=float)
    nitrogen = np.asarray(nitrogen_mole_fraction, dtype=float)
    if (temperature.shape != pressure.shape or not temperature.size
            or not np.all(np.isfinite(temperature)) or not np.all(np.isfinite(pressure))
            or np.any(temperature <= 0) or np.any(pressure <= 0)):
        raise ValueError("invalid binary reference sample grid")
    if (nitrogen.shape not in {(), temperature.shape} or not np.all(np.isfinite(nitrogen))
            or np.any(nitrogen < 0) or np.any(nitrogen > 1)):
        raise ValueError("invalid binary vapor composition")
    nitrogen = np.broadcast_to(nitrogen, temperature.shape).ravel()
    table, digest, interpolate = _low_pressure_model()
    coexistence = interpolate(np.column_stack((temperature.ravel(), pressure.ravel())))
    dew = coexistence[:, 1]
    available = np.isfinite(dew)
    gap = nitrogen[available] - dew[available]
    buffer = table["validation"]["nitrogen_dew_screening_buffer"]
    return {
        "model": table["model"], "source_sha256": digest, "quality": "EOS_REFERENCE_SCREEN",
        "sample_count": temperature.size, "out_of_domain": int(np.count_nonzero(~available)),
        "undersaturated": int(np.count_nonzero(gap > buffer)),
        "near_boundary": int(np.count_nonzero(np.abs(gap) <= buffer)),
        "supersaturated": int(np.count_nonzero(gap < -buffer)),
        "archived_nitrogen_mole_fraction_range": [float(np.min(nitrogen)), float(np.max(nitrogen))],
        "dew_methane_mole_fraction_range": None if not gap.size else [
            float(1-np.max(dew[available])), float(1-np.min(dew[available])),
        ],
        "nitrogen_dew_screening_buffer": buffer,
    }


def tie_line(temperature_k: float, pressure_pa: float) -> dict:
    """Return the coexisting N₂ mole fractions within the measured binary envelope."""
    table, digest = _measurements()
    isotherms = table["isotherms"]
    temperatures = [row["temperature_k"] for row in isotherms]
    common = {"model": MODEL, "source_sha256": digest, "temperature_k": temperature_k,
              "pressure_pa": pressure_pa, "species": ["CH4", "N2"]}
    if (not math.isfinite(temperature_k) or not math.isfinite(pressure_pa) or pressure_pa <= 0):
        raise ValueError("invalid phase input")
    if not temperatures[0] <= temperature_k <= temperatures[-1]:
        return {**common, "quality": "UNAVAILABLE", "reason": "OUTSIDE_MEASURED_TEMPERATURE"}
    upper = int(np.searchsorted(temperatures, temperature_k))
    lower = upper if temperatures[upper] == temperature_k else upper - 1
    bounds = (isotherms[lower]["rows"], isotherms[upper]["rows"])
    if not all(rows[0][0] <= pressure_pa <= rows[-1][0] for rows in bounds):
        return {**common, "quality": "UNAVAILABLE", "reason": "OUTSIDE_MEASURED_BINARY_PRESSURE"}
    compositions = []
    for rows in bounds:
        pressure, liquid, vapor = np.asarray(rows).T
        compositions.append((np.interp(pressure_pa, pressure, liquid),
                             np.interp(pressure_pa, pressure, vapor)))
    fraction = ((temperature_k - temperatures[lower]) / (temperatures[upper] - temperatures[lower])
                if upper != lower else 0.)
    liquid_n2, vapor_n2 = (float(a + fraction * (b-a)) for a, b in zip(*compositions, strict=True))
    measured = upper == lower and any(row[0] == pressure_pa for row in bounds[0])
    return {**common, "quality": "MEASURED_TIE_LINE" if measured else "INTERPOLATED_TIE_LINE",
            "liquid_nitrogen_mole_fraction": liquid_n2, "vapor_nitrogen_mole_fraction": vapor_n2}


def flash(
    temperature_k: float, pressure_pa: float, methane_mol: float, nitrogen_mol: float,
) -> dict:
    """Partition a finite binary inventory at prescribed temperature and total pressure."""
    total = methane_mol + nitrogen_mol
    if (not all(math.isfinite(x) and x >= 0 for x in (methane_mol, nitrogen_mol))
            or not math.isfinite(total)):
        raise ValueError("invalid binary inventory")
    equilibrium = tie_line(temperature_k, pressure_pa)
    if equilibrium["quality"] == "UNAVAILABLE":
        return {**equilibrium, "phase": None, "gas_mol": None, "liquid_mol": None}
    if not total:
        return {**equilibrium, "phase": "EMPTY", "gas_mol": [0., 0.], "liquid_mol": [0., 0.]}
    x, y = equilibrium["liquid_nitrogen_mole_fraction"], equilibrium["vapor_nitrogen_mole_fraction"]
    z = nitrogen_mol / total
    vapor = min(1., max(0., (z-x) / (y-x)))
    if vapor == 0.:
        phase, gas = "LIQUID", [0., 0.]
    elif vapor == 1.:
        phase, gas = "VAPOR", [methane_mol, nitrogen_mol]
    else:
        phase = "VAPOR_LIQUID"
        gas = [min(methane_mol, total*vapor*(1-y)), min(nitrogen_mol, total*vapor*y)]
    liquid = [methane_mol-gas[0], nitrogen_mol-gas[1]]
    return {**equilibrium, "phase": phase, "gas_mol": gas, "liquid_mol": liquid}
