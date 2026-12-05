"""Screen archived water-cloud columns for fixed Game comparisons."""
from __future__ import annotations

import argparse
import math
from pathlib import Path

from threebody.common.json import write_json_atomic
from threebody.web.atmosphere_column import (
    _sample_column,
    atmosphere_diagnostics,
    cloud_band,
)
from threebody.web.world_catalog import readiness, world_archive, world_scenario

RUNS = (
    "p238-a04-r-588567c2637f39db", "p238-a07-r-48398fd900fe12b5", "p238-a08-r-c15d52071ae26ea2",
    "p236-t03-r-ce2c109a20469aee", "p236-t04-r-9cb5fef3cf4f48cb", "p236-s03-r-3028225a3840e351",
)


def screen(root, run):
    identity = readiness(root, run)
    if not identity["can_enter_game"]:
        raise ValueError(identity["issues"])
    reader = world_archive(root, run)
    cfg = reader.config
    best = None
    supported = elevated = 0
    for snapshot in reader.iter_snapshots():
        instant = snapshot.t_s
        orbit = reader.forcing.sample(instant)
        stellar = (cfg.longitude_phase_rad + cfg.rotation_rate_rad_s*instant,
                   orbit.star_direction_inertial, orbit.stellar_flux_w_m2)
        for cell in snapshot.cells:
            if not cell.cloud_water_kg_m2 or not cell.cloud_fraction:
                continue
            _, layers, _, gas, sun, valid = _sample_column(reader, cell, cell, 0, stellar)
            if not valid or len(layers) < 2:
                continue
            band = cloud_band(layers, gas, cell.cloud_water_kg_m2, cell.cloud_fraction)
            if band["quality"] != "PARAMETERIZED":
                continue
            supported += 1
            bottom = band["bottom_agl_m"]
            top = band["top_agl_m"]
            if (bottom < 300 or top-bottom < 1800 or band["mass_kg_m2"] < .02
                    or band["coverage"] < .12 or band["optical_depth_visual"] < 2
                    or sum(sun) < 100):
                continue
            elevated += 1
            score = band["mass_kg_m2"] * math.sqrt(band["coverage"]*sum(sun))
            if best is None or score > best[0]:
                best = (score, {
                    "t_s": instant, "lat": cell.latitude_deg, "lon": cell.longitude_deg,
                    "stellar_incidence_w_m2": sun, "water_band": band,
                    "stability_n2_s_inv2": [
                        layer["N2_s_inv2"] for layer in layers if bottom <= layer["z_m"] <= top
                    ],
                })
    result = {
        "run": run, "source": identity, "supported_cell_samples": supported,
        "elevated_candidate_samples": elevated, "best": best[1] if best else None,
        "tower_morphology_validated": False,
    }
    if best:
        point = best[1]
        scene = world_scenario(root, run, point["t_s"])
        diagnostics = atmosphere_diagnostics(
            reader, scene, point["t_s"], point["lat"], point["lon"],
        )
        point["wind"] = diagnostics["wind"]
        point["terrain_coverage"] = scene.get("terrain_statistics")
        point["cloud_field_sha256"] = diagnostics["cloud_field_sha256"]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("result", type=Path)
    args = parser.parse_args()
    write_json_atomic(args.result, [screen(args.root, run) for run in RUNS])
