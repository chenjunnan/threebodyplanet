"""Capture repeatable P2310 gameplay-prior witnesses from local verified archives."""

from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path

from threebody.common.json import write_json_atomic
from threebody.web.integrated_environment_science import _point_payload, _snapshot_bracket
from threebody.web.procedural_environment import WEATHER_WINDOW_S, procedural_environment
from threebody.web.world_catalog import load_catalog_definition, world_archive


def audit(root, run_id):
    reader = world_archive(root, run_id)
    definition = load_catalog_definition(root, run_id)
    start, end = reader.manifest["coverage_s"]
    counts = Counter()
    witnesses = {}
    volcano_windows = set()

    def record(label, result, t, cell):
        counts[label] += 1
        if label not in witnesses:
            witnesses[label] = {
                "t_s": t, "latitude_deg": cell.latitude_deg, "longitude_deg": cell.longitude_deg,
                "result": result,
            }

    for index in range(int((end - start) // WEATHER_WINDOW_S) + 1):
        t = start + index * WEATHER_WINDOW_S
        bracket = _snapshot_bracket(reader, t)
        for cell in bracket[0].cells:
            point = _point_payload(reader, *bracket, cell.latitude_deg, cell.longitude_deg)
            prior = procedural_environment(reader, point, t, definition.world_id)
            for liquid in prior["nonwater_liquids"]["candidates"]:
                record(f'{liquid["formula"]}:{liquid["status"]}', liquid, t, cell)
            weather = prior["water_weather"]
            record(f'WEATHER:{weather.get("state", weather["status"])}', weather, t, cell)
            volcano = prior["volcanic_vent"]
            window = (cell.cell_id, volcano["window"]["window_index"])
            if window not in volcano_windows:
                volcano_windows.add(window)
                selected = volcano.get("selected")
                label = ("SELECTED" if selected else "NOT_SELECTED"
                         if selected is not None else volcano["status"])
                record(f"VENT:{label}", volcano, t, cell)
    return {
        "run_id": run_id,
        "environment_sha256": reader.manifest["result_sha256"],
        "orbit_sha256": reader.forcing.source_sha256,
        "coverage_s": [start, end],
        "counts": counts,
        "first_witnesses": witnesses,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("roots", type=Path, nargs="+")
    args = parser.parse_args()
    rows = []
    for root in args.roots:
        for path in sorted((root / "world_definitions").glob("p2310-d0[2-9]-r-*.json")):
            row = audit(root, path.stem)
            rows.append(row)
            print(path.stem, dict(row["counts"]), flush=True)
    if not rows:
        parser.error("no archived P2310 D02–D09 definitions")
    write_json_atomic(args.report, {
        "model": "p2310_procedural_environment_v1", "quality": "PROCEDURAL_GAMEPLAY_PRIOR",
        "sampling": "ALL_ARCHIVE_CELLS_EVERY_3H_VENTS_COUNTED_ONCE_PER_CELL_DAY",
        "worlds": sorted(rows, key=lambda row: row["run_id"]),
    })
