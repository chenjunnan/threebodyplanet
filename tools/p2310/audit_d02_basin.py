"""Measure dry basin storage on the archived D02 reference terrain."""

from __future__ import annotations

import argparse
import math
from pathlib import Path

import numpy as np

from threebody.common.json import write_json_atomic
from threebody.physics.environment.lake_basin import connected_lake_basin
from threebody.web.planet_scenarios import environment_terrain_height
from threebody.web.world_catalog import world_scenario


def sample(scene, latitudes, longitudes):
    phi, lam = np.meshgrid(np.radians(latitudes), np.radians(longitudes), indexing="ij")
    normal = np.stack((np.cos(phi)*np.cos(lam), np.cos(phi)*np.sin(lam), np.sin(phi)), axis=-1)
    params = scene["parameters"]
    return environment_terrain_height(
        normal, scene["terrain_modes"], scene["terrain_model"], params["relief_m"],
        params["terrain_shape_exponent"],
    )


def search(scene):
    latitude = np.arange(-70., 71.)
    longitude = np.arange(-180., 180.)
    globe = sample(scene, latitude, longitude)
    center = globe[1:-1]
    minima = ((center < globe[2:]) & (center < globe[:-2]) &
              (center < np.roll(center, -1, axis=1)) & (center < np.roll(center, 1, axis=1)))
    candidates = np.argwhere(minima)
    ordering = np.argsort(center[minima])
    radius = scene["radius_m"]
    coarse_degrees, fine_degrees = 1 / 16, 1 / 256
    grid = np.arange(-128, 129)
    half_cell = math.radians(fine_degrees / 2)
    for y, x in candidates[ordering[:12]]:
        initial = sample(scene, latitude[y+1] + grid*coarse_degrees/2,
                         longitude[x] + grid*coarse_degrees/2)
        row, column = np.unravel_index(np.argmin(initial), initial.shape)
        lat = latitude[y+1] + grid[row]*coarse_degrees/2 + grid*fine_degrees
        lon = longitude[x] + grid[column]*coarse_degrees/2 + grid*fine_degrees
        floor = sample(scene, lat, lon)
        seed = tuple(int(k) for k in np.unravel_index(np.argmin(floor), floor.shape))
        if any(i in (0, len(grid)-1) for i in seed):
            continue
        edges = np.radians(lat)
        band_area = radius**2 * math.radians(fine_degrees) * (
            np.sin(edges+half_cell) - np.sin(edges-half_cell)
        )
        area = np.broadcast_to(band_area[:, None], floor.shape)
        basin = connected_lake_basin(floor, area, seed)
        if basin is None or basin.connected.sum() < 16:
            continue
        sy, sx = seed
        return {"seed_latitude_deg": lat[sy],
                "seed_longitude_deg": (lon[sx]+180.)%360.-180.,
                "terrain_sha256": scene["terrain_contract_sha256"],
                "bottom_m": floor[seed], "spill_saddle_m": basin.sill_m,
                "capacity_m3": basin.capacity_m3, "cells": int(basin.connected.sum()),
                "sample_spacing_deg": fine_degrees, "patch_shape": list(floor.shape),
                "surface_liquid_status": "UNAVAILABLE", "liquid_mass_kg": None}
    raise ValueError("no resolved closed depression on the candidate reference grid")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("run")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = search(world_scenario(args.root, args.run, 0.))
    write_json_atomic(args.output, {"run": args.run, "time_s": 0., **result})
