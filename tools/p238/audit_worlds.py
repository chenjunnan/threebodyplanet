"""Audit each campaign archive and record source-bound column diagnostics."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

from threebody.common.json import write_json_atomic
from threebody.physics.environment.phase_equilibrium import pure_phase_candidates
from threebody.web.atmosphere_column import _sample_column
from threebody.web.environment_v2_science import query_spectrum
from threebody.web.world_catalog import readiness, world_archive


def audit(root, row):
    run = row["readiness"]["run_id"]
    status = readiness(root, run)
    for field in (
        "initial_state_sha256", "environment_result_sha256", "terrain_contract_sha256",
    ):
        if not status["can_enter_game"] or status[field] != row["readiness"][field]:
            raise ValueError(f"{run}: archive identity or admission failed ({field})")
    archive = world_archive(root, run)
    cfg = archive.config
    snapshots = list(archive.iter_snapshots())
    checks = []
    for index in (0, len(snapshots)//2, len(snapshots)-1):
        snapshot = snapshots[index]
        orbit = archive.forcing.sample(snapshot.t_s)
        stars = (cfg.longitude_phase_rad + cfg.rotation_rate_rad_s*snapshot.t_s,
                 orbit.star_direction_inertial, orbit.stellar_flux_w_m2)
        columns = [_sample_column(archive, cell, cell, 0., stars) for cell in snapshot.cells]
        phase = [v for column in columns for v in pure_phase_candidates(column[1], column[3])]
        positive = [x for x in phase if x["ratio"] > 1.0]
        valid = [x for column in columns for x in column[1]]
        checks.append({
            "t_s": snapshot.t_s,
            "status_count": {
                quality: sum(column[0] == quality for column in columns)
                for quality in sorted({column[0] for column in columns})
            },
            "valid_layers": len(valid),
            "maximum_archived_water_cloud_kg_m2": max(c.cloud_water_kg_m2 for c in snapshot.cells),
            "supersaturated_layers": len(positive),
            "supersaturated_species": sorted({x["species"] for x in positive}),
            "max_saturation_ratio": max((x["ratio"] for x in phase), default=None),
            "nonwater_production_cloud": "UNAVAILABLE",
        })
    return {"id": row["id"], "readiness": status, "samples": checks}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("worlds", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--a04-spectrum", nargs=2, type=Path, metavar=("CONTEXT", "OUTPUT"))
    args = parser.parse_args()
    rows = json.loads(args.worlds.read_text())
    write_json_atomic(args.output, [audit(args.root, row) for row in rows])
    if args.a04_spectrum:
        row = next(row for row in rows if row["id"] == "A04")
        archive = world_archive(args.root, row["readiness"]["run_id"])
        contexts, output = args.a04_spectrum
        frame = next(row for row in json.loads(contexts.read_text())
                     if row["path"] == "A04-sunset.jpg")
        pitch, yaw, _ = frame["camera"]["rotation"]
        spectrum = query_spectrum(
            archive, frame["time"], frame["latitude"], frame["longitude"],
            frame["flight"]["heightM"], -math.degrees(pitch), math.degrees(yaw),
        )
        write_json_atomic(output, spectrum)


if __name__ == "__main__":
    main()
