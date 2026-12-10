"""Offline pure-fluid saturation properties and hypsometric volume."""
from __future__ import annotations

import json
import math
from functools import lru_cache
from importlib.resources import files

import numpy as np

from threebody.common.json import sha256_json
from threebody.physics.environment.methane_nitrogen import (
    binary_vle_reference,
    low_pressure_reference,
    measured_density_reference,
)


@lru_cache(maxsize=1)
def _registry():
    return json.loads(
        files("threebody.resources").joinpath("p238_pure_liquids.json").read_text()
    )


@lru_cache(maxsize=1)
def _supplemental_registry():
    return json.loads(
        files("threebody.resources").joinpath("p2310_pure_liquids.json").read_text()
    )


@lru_cache(maxsize=1)
def liquid_capabilities():
    rows = json.loads(
        files("threebody.resources").joinpath("p2310_liquid_registry.json").read_text()
    )
    tables = {**_registry()["fluids"], **_supplemental_registry()["fluids"]}
    return {
        "model": "p2310_liquid_registry_v1",
        "mixture_references": [
            binary_vle_reference(), low_pressure_reference(), measured_density_reference(),
        ],
        "liquids": [{
            **r,
            "reference_quality": ("EOS_SATURATION_REFERENCE"
                                  if r["formula"] in tables else "UNAVAILABLE"),
            "temperature_domain_k": tables.get(r["formula"], {}).get("temperature_domain_k"),
            "production_status": ("ARCHIVED_WATER_VISUAL" if r["formula"] == "H2O"
                                  else "UNAVAILABLE"),
        } for r in rows],
    }


def pure_liquid_properties(species, temperature_k):
    """Return saturated pure-liquid properties, with no extrapolation."""
    table = _registry()
    fluid = table["fluids"].get(species)
    if fluid is None:
        table = _supplemental_registry()
        fluid = table["fluids"].get(species)
    if fluid is None:
        return {"quality": "UNAVAILABLE", "reason": "NO_VERIFIED_PURE_FLUID_TABLE"}
    low, high = fluid["temperature_domain_k"]
    if not math.isfinite(temperature_k) or not low <= temperature_k <= high:
        return {"quality": "UNAVAILABLE", "reason": "OUTSIDE_TEMPERATURE_DOMAIN"}
    rows = fluid["rows"]
    temperatures = [row["temperature_k"] for row in rows]
    result = {
        key: float(np.interp(temperature_k, temperatures, [row[key] for row in rows]))
        for key in rows[0] if key != "temperature_k"
    }
    return {
        "quality": "EOS_INTERPOLATED",
        "phase": fluid["phase"],
        "temperature_k": temperature_k,
        "properties": result,
        "refractive_index_spectrum": None,
        "source_sha256": sha256_json(table),
        "source": table["source"],
    }


def liquid_level_m(elevations_m, cell_areas_m2, volume_m3):
    """Invert the volume of level basins on a shared datum with piecewise-flat cells."""
    terrain = np.asarray(elevations_m, dtype=float).ravel()
    area = np.asarray(cell_areas_m2, dtype=float).ravel()
    if (terrain.shape != area.shape or not area.size or not np.all(np.isfinite(terrain))
            or not np.all(np.isfinite(area)) or np.any(area <= 0)
            or not math.isfinite(volume_m3) or volume_m3 < 0):
        raise ValueError("invalid basin geometry or reservoir volume")
    if volume_m3 == 0:
        return None
    order = np.argsort(terrain)
    heights = terrain[order]
    areas = area[order]
    covered = np.cumsum(areas)
    thresholds = np.cumsum(np.r_[0, np.diff(heights) * covered[:-1]])
    i = int(np.searchsorted(thresholds, volume_m3, side="right") - 1)
    return float(heights[i] + (volume_m3 - thresholds[i]) / covered[i])
