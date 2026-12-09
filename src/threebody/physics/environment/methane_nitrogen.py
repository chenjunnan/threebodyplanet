"""Measured methane–nitrogen coexistence and closed isothermal/isobaric flash."""

from __future__ import annotations

import json
import math
from functools import lru_cache
from importlib.resources import files

import numpy as np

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
