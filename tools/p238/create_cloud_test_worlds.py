"""Create and qualify independent Game worlds for liquid-water and ice cloud flight."""
from __future__ import annotations

import argparse
import math
from pathlib import Path
from urllib.parse import urlencode

from generate_worlds import run_world

from threebody.common.json import write_json_atomic
from threebody.web.atmosphere_column import _sample_column, cloud_band
from threebody.web.world_catalog import world_archive

WORLDS = (
    ("A07", "液态水云飞行测试", 23807, (280, 298), "liquid", "C01"),
    ("A08", "水冰晶云飞行测试", 23808, (241, 259), "ice", "C02"),
)


def cloud_site(archive, species):
    config = archive.config
    candidates = []
    for snapshot in archive.iter_snapshots():
        if snapshot.t_s <= 0:
            continue
        sample = archive.forcing.sample(snapshot.t_s)
        forcing = (config.longitude_phase_rad+config.rotation_rate_rad_s*snapshot.t_s,
                   sample.star_direction_inertial, sample.stellar_flux_w_m2)
        for cell in snapshot.cells:
            if not cell.cloud_water_kg_m2 or not cell.cloud_fraction:
                continue
            _, layers, _, mixture, incidence, has_humidity = _sample_column(
                archive, cell, cell, 0., forcing,
            )
            if len(layers) < 2 or not has_humidity:
                continue
            band = cloud_band(layers, mixture, cell.cloud_water_kg_m2, cell.cloud_fraction)
            if band.get("species_candidate") != species or sum(incidence) <= 0:
                continue
            mass, coverage = band["mass_kg_m2"], band["coverage"]
            # Prefer visible mass with daylight and report the actual archive values.
            score = mass * math.sqrt(coverage * sum(incidence))
            candidates.append((score, {
                "t_s": snapshot.t_s, "latitude_deg": cell.latitude_deg,
                "longitude_deg": cell.longitude_deg, "species": species,
                "cloud": band, "stellar_incident_w_m2": incidence,
            }))
    return max(candidates, key=lambda entry: entry[0])[1] if candidates else None


def check_world(root, row, species):
    if row["readiness"] is None:
        return row
    info = row["readiness"]
    run = info["run_id"]
    scene = cloud_site(world_archive(root, run), species)
    row["cloud_test"] = scene
    if scene is None:
        row["science_status"] = "NO_ARCHIVE_SUPPORTED_CLOUD_FOR_TARGET"
        return row
    row["science_status"] = "VERIFIED_WATER_CLOUD_SCENE"
    row["target_blocker"] = None
    params = {
        "run": run, "mode": "observation",
        "t_s": scene["t_s"], "latitude_deg": scene["latitude_deg"],
        "longitude_deg": scene["longitude_deg"], "view_elevation_deg": 12,
        "world": info["world_id"], "revision": info["revision_id"],
        "terrain": info["terrain_contract_sha256"], "result": info["environment_result_sha256"],
    }
    row["game_observation_path"] = "/game/?" + urlencode(params)
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    args.root.mkdir(exist_ok=True, parents=True)
    rows = []
    for key, name, seed, temperature, phase, species in WORLDS:
        target = {
            "id": key, "name": name, "seed": seed,
            "target_surface_temperature_K": temperature,
            "target_surface_pressure_Pa": [80000, 120000],
            "initial_gas_mole_fraction_prior": {"N2": .78, "O2": .21, "Ar": .0096, "CO2": .0004},
            "mass_radius_rotation_prior": {
                "mass_earth": 1, "radius_earth": 1, "rotation_hours": 24,
            },
            "initial_water_phase": phase, "surface_water_inventory_prior_kg": 1.4e21,
        }
        row = check_world(args.root, run_world(args.root, target), species)
        rows.append(row)
        write_json_atomic(args.report, rows)
        print(key, row["science_status"], row.get("game_observation_path", ""), flush=True)


if __name__ == "__main__":
    main()
