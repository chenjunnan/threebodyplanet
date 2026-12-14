"""Reference freshwater lake on a frozen regional terrain and liquid inventory."""

from __future__ import annotations

import json
import math
from functools import lru_cache

import numpy as np

from threebody.common.json import sha256_json
from threebody.physics.environment.lake_basin import connected_lake_basin, spill_receiver
from threebody.physics.environment.liquid_properties import pure_liquid_properties
from threebody.web.integrated_environment_science import _cell_id
from threebody.web.planet_scenarios import environment_terrain_height
from threebody.web.world_definition import ClosedWaterBasin


def _geometry(scene, basin):
    step = math.radians(basin.spacing_deg)
    offsets = step * np.arange(-basin.half_cells, basin.half_cells + 1)
    latitudes = math.radians(basin.latitude_deg) + offsets
    longitudes = math.radians(basin.longitude_deg) + offsets
    phi, lam = np.meshgrid(latitudes, longitudes, indexing="ij")
    direction = np.stack((np.cos(phi) * np.cos(lam), np.cos(phi) * np.sin(lam),
                          np.sin(phi)), axis=-1)
    params = scene["parameters"]
    height = environment_terrain_height(direction, scene["terrain_modes"], scene["terrain_model"],
                                        params["relief_m"], params["terrain_shape_exponent"])
    area = scene["radius_m"]**2 * step * (np.sin(phi + step / 2) - np.sin(phi - step / 2))
    return connected_lake_basin(height, area, (basin.half_cells, basin.half_cells))


def _liquid_reference(reader, cells):
    temperatures, pressures = [], []
    for snapshot in reader.iter_snapshots():
        for index in cells:
            cell = snapshot.cells[index]
            t, p = cell.surface_temperature_k, cell.surface_pressure_pa
            if not (274 <= t <= 332 and p is not None and 0 < p <= 250000):
                return None
            temperatures.append(t)
            pressures.append(p)
    if not temperatures:
        return None
    # One homogeneous reference density across the archived interval. The
    # ambient column gates this approximation but exchanges no water with it.
    low, high = min(temperatures), max(temperatures)
    reference = pure_liquid_properties("H2O", (low + high) / 2)
    upper = pure_liquid_properties("H2O", high)
    if (reference["quality"] != "EOS_INTERPOLATED" or upper["quality"] != "EOS_INTERPOLATED"
            or min(pressures) <= upper["properties"]["saturation_pressure_pa"]):
        return None
    return reference, [low, high], [min(pressures), max(pressures)]


def _spans(geometry):
    spans = []
    for index, row in enumerate(geometry.connected):
        edges = np.flatnonzero(np.diff(np.r_[False, row, False]))
        if edges.size:
            spans.append([index, *edges.tolist()])
    return spans


@lru_cache(maxsize=16)
def _surface(reader, basin_json, scene_json, revision_sha256):
    basin = ClosedWaterBasin.model_validate_json(basin_json)
    scene = json.loads(scene_json)
    if basin.mass_kg == 0:
        return None
    geometry = _geometry(scene, basin)
    if geometry is None:
        return None
    zero = basin.half_cells
    grid = reader.manifest["grid"]
    paired = basin.model == "p2310_paired_water_basin_v2"
    receiver = spill_receiver(geometry) if paired else None
    # Both reservoirs use one reference density, valid over the entire pair.
    footprint = geometry.connected
    if receiver is not None:
        footprint = footprint | receiver.connected
    rows, cols = np.nonzero(footprint)
    cells = {
        _cell_id(basin.latitude_deg + (int(row) - zero) * basin.spacing_deg,
                 (basin.longitude_deg + (int(col) - zero) * basin.spacing_deg + 180) % 360 - 180,
                 *grid) for row, col in zip(rows, cols, strict=True)
    }
    support = _liquid_reference(reader, cells)
    if support is None:
        return None
    reference, temperatures, pressures = support
    density = reference["properties"]["density_kg_m3"]
    fill = geometry.retain_mass(basin.mass_kg, density)
    if fill.fill.level_m is None or (fill.spilled_kg and not paired):
        return None
    result_extension = {}
    if paired:
        downstream = None
        if fill.spilled_kg:
            if receiver is None:
                return None
            received = receiver.retain_mass(fill.spilled_kg, density)
            if received.spilled_kg or received.fill.level_m is None:
                return None
            downstream = {
                "level_m": received.fill.level_m, "spans": _spans(receiver),
                "bottom_m": float(np.min(receiver.floor_m[receiver.connected])),
                "capacity_m3": receiver.capacity_m3, "retained_kg": received.retained_kg,
                "wet_cells": int(received.fill.wet.sum()),
            }
        result_extension["receiver"] = downstream
    result = {
        "model": basin.model, "quality": "PARAMETERIZED_CLOSED_RESERVOIR",
        "species": "H2O", "latitude_deg": basin.latitude_deg, "longitude_deg": basin.longitude_deg,
        "spacing_deg": basin.spacing_deg, "half_cells": basin.half_cells,
        **result_extension, "spans": _spans(geometry),
        "level_m": fill.fill.level_m, "spill_saddle_m": geometry.sill_m,
        "bottom_m": float(np.min(geometry.floor_m[geometry.connected])),
        "inventory_kg": basin.mass_kg,
        "retained_kg": fill.retained_kg, "spilled_kg": fill.spilled_kg,
        "density_kg_m3": density, "capacity_m3": geometry.capacity_m3,
        "wet_cells": int(fill.fill.wet.sum()),
        "reference_temperature_range_k": temperatures, "reference_pressure_range_pa": pressures,
        "coverage_s": reader.manifest["coverage_s"],
        "source": {"revision_sha256": revision_sha256,
                   "terrain_sha256": scene["terrain_contract_sha256"],
                   "environment_sha256": reader.manifest["result_sha256"],
                   "properties_sha256": reference["source_sha256"]},
    }
    return {**result, "source_sha256": sha256_json(result)}


def closed_water_surface(reader, definition, scene):
    if not definition or definition.closed_water_basin is None:
        return None
    keys = ("radius_m", "terrain_modes", "terrain_model", "terrain_contract_sha256")
    geometry = {key: scene[key] for key in keys}
    geometry["parameters"] = {
        key: scene["parameters"][key] for key in ("relief_m", "terrain_shape_exponent")
    }
    result = _surface(reader, definition.closed_water_basin.model_dump_json(),
                      json.dumps(geometry, sort_keys=True), definition.config_sha256)
    if not result or result["bottom_m"] <= scene["sea_level_m"]:
        return None
    if result.get("receiver") and result["receiver"]["bottom_m"] <= scene["sea_level_m"]:
        return None
    return result


def basin_level_at(basin, latitude_deg, longitude_deg):
    if basin is None:
        return None
    delta_lon = (longitude_deg - basin["longitude_deg"] + 180) % 360 - 180
    step, center = basin["spacing_deg"], basin["half_cells"]
    row = math.floor((latitude_deg - basin["latitude_deg"]) / step + center + .5)
    column = math.floor(delta_lon / step + center + .5)
    for pool in (basin, basin.get("receiver")):
        if pool is None:
            continue
        for index, *spans in pool["spans"]:
            if index == row and any(start <= column < end for start, end in
                                    zip(spans[::2], spans[1::2], strict=True)):
                return pool["level_m"]
    return None
