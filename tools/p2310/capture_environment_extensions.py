"""Verify the freshwater reservoir and cold rock prior in the packaged Game."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from capture_ground_regression import (
    ROOT,
    _live_server,
    diagnostic_hook,
    open_site,
    sync_playwright,
)
from p237.capture import daylight

from threebody.common.json import write_json_atomic
from threebody.web.world_catalog import world_archive


def capture(root, output, water, dry, cold):
    output.mkdir(parents=True, exist_ok=True)
    result = {}
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        basin = water["basin"]
        witness = cold["evidence"]["relief_witness"]
        time = daylight(world_archive(root, water["status"]["run_id"]),
                        basin["latitude_deg"], basin["longitude_deg"])
        sites = [
            ("D01-lake", water, basin, time), ("D01-dry", dry, basin, time),
            ("D10-cold-rock", cold, witness, 259200.),
        ]
        if basin.get("receiver"):
            # Fixed control inside the D01 downstream pool, three rows north.
            site = {**basin, "latitude_deg": basin["latitude_deg"] + 3 * basin["spacing_deg"],
                    "level_m": basin["receiver"]["level_m"]}
            sites.insert(1, ("D01-receiver", water, site, time))
        for name, record, site, seconds in sites:
            page = browser.new_page(viewport={"width": 720, "height": 450})
            page.route("**/assets/game-*.js", diagnostic_hook)
            errors = []
            page.on("pageerror", lambda e, errors=errors: errors.append(str(e)))
            status = record.get("status") if name.startswith("D01") else record["readiness"]
            identity = open_site(page, base, root, status["run_id"], seconds,
                                 site["latitude_deg"], site["longitude_deg"], -18, 35)
            page.wait_for_function("() => auditGame.details.ready", timeout=90000)
            frame = page.evaluate("""() => {
                const g=auditGame, d=g.details, t=g.terrain;
                const basins=g.scene.meshes.filter(m=>m.isEnabled()&&m.metadata?.closedBasin);
                return {lakeHash:t.waterDiagnostics.closedBasin??null,
                        basinMeshes:basins.length, surfaceM:t.support(g.lat,g.lon),
                        terrainM:t.elevation(g.lat,g.lon), seaLevelM:g.sc.sea_level_m,
                        coldRockPrior:g.sc.cold_rock_prior??false,
                        priorHash:g.sc.rock_distribution_prior?.source_sha256??null,
                        dressing:[...new Set([...d.placements].filter(([,p])=>p).map(
                            ([id])=>id.split('/').at(-1)))].sort(),
                        renderer:g.engine.getGlInfo().renderer, glError:g.engine._gl.getError()};
            }""")
            assert not errors and frame["glError"] == 0, (errors, frame)
            if name in {"D01-lake", "D01-receiver"}:
                assert frame["lakeHash"] == basin["source_sha256"] and frame["basinMeshes"] > 0
                assert abs(frame["surfaceM"] - (site["level_m"] + .025)) < .001, frame
            elif name == "D01-dry":
                assert frame["lakeHash"] is None and frame["basinMeshes"] == 0
                assert abs(frame["surfaceM"] - frame["terrainM"]) < 2, frame
            else:
                assert frame["priorHash"] and frame["coldRockPrior"] and any(
                    row.startswith(("boulder-", "cliff-", "spire-")) for row in frame["dressing"]
                ), frame
            page.locator("#world").screenshot(path=output / f"{name}.jpg")
            result[name] = {"identity": identity, **frame}
            page.close()
        browser.close()
    write_json_atomic(output / "environment-extensions.json", result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("water", type=Path)
    parser.add_argument("dry", type=Path)
    parser.add_argument("cold", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT / "runs")
    args = parser.parse_args()
    capture(args.root, args.output, *(json.loads(p.read_text())
                                     for p in (args.water, args.dry, args.cold)))
