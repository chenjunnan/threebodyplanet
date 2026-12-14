"""Capture the D02 negative case and distinguish frozen water from liquid methane."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import urlencode

from threebody.common.json import write_json_atomic
from threebody.web.integrated_environment_science import query_integrated_environment_point
from threebody.web.world_catalog import world_archive

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tests"), str(ROOT / "tools")]

from p237.capture import daylight, diagnostic_hook  # noqa: E402
from test_m5b_browser import _live_server, sync_playwright  # noqa: E402
from test_p2_gameplay import wait_game  # noqa: E402


def capture(root, output, basin_path):
    basin = json.loads(basin_path.read_text())
    run = basin["run"]
    archive = world_archive(root, run)
    latitude, longitude = basin["seed_latitude_deg"], basin["seed_longitude_deg"]
    t_s = daylight(archive, latitude, longitude)
    point = query_integrated_environment_point(
        archive.environment_dir, archive.m5a_run_dir, t_s=t_s, latitude_deg=latitude,
        longitude_deg=longitude, verified_reader=archive,
    )
    params = urlencode({
        "run": run, "mode": "observation", "enter": 1, "diagnostics": 1, "t_s": t_s,
        "latitude_deg": latitude, "longitude_deg": longitude,
        "view_elevation_deg": 8, "view_azimuth_deg": 150,
    })
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 720, "height": 450})
        page.route("**/assets/game-*.js", diagnostic_hook)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/game/?" + params, wait_until="domcontentloaded")
        wait_game(page, "game.pendingTiles===0 && !!game.environmentHash", timeout=90000)
        page.wait_for_function("() => window.auditGame.details.ready", timeout=90000)
        page.keyboard.press("KeyB")
        wait_game(page, "game.flight.mode==='Hover'")
        speed = page.get_by_label("飞行速度")
        speed.select_option("4")
        speed.blur()
        page.keyboard.down("Space")
        try:
            wait_game(page, "game.flight.clearanceM > 850", timeout=45000)
        finally:
            page.keyboard.up("Space")
        page.keyboard.down("KeyX")
        try:
            wait_game(page, "game.flight.speedMps < 4")
        finally:
            page.keyboard.up("KeyX")
        page.keyboard.press("KeyH")
        page.locator("#world").screenshot(path=output / "D02-frozen-basin.jpg")
        result = page.evaluate("""() => {
            const d=window.__P1_DIAGNOSTICS__,game=window.auditGame;
            return {run:d.runId,latitude_deg:d.latitudeDeg,longitude_deg:d.longitudeDeg,
                environment:d.environmentHash,terrain:d.terrainHash,camera:d.renderCamera,
                optics:d.optics,
                renderer:game.engine.getGlInfo().renderer, time_s:d.simulationTimeS,
                clearance_m:d.flight.clearanceM,
                frozen_water_visible:game.terrain.flooded&&!game.terrain.appearance.waves.liquid,
                wave_geometry_bands:game.terrain.waterDiagnostics.geometryBands,
                cloud_volume_enabled:d.clouds?.enabled??false};
        }""")
        browser.close()
    assert not errors, errors
    assert result["environment"] == archive.manifest["result_sha256"]
    assert result["terrain"] == basin["terrain_sha256"]
    assert result["latitude_deg"] == latitude and result["longitude_deg"] == longitude
    assert result["time_s"] == t_s
    assert point["fields"]["liquid_water"]["value"] == 0.
    assert point["fields"]["ice"]["value"] > 0.
    assert result["frozen_water_visible"] and result["wave_geometry_bands"] == 0
    assert not result["cloud_volume_enabled"]
    write_json_atomic(output / "D02-negative-game.json", {
        **result, "archived_h2o_ice_kg_m2": point["fields"]["ice"]["value"],
        "archived_h2o_liquid_kg_m2": point["fields"]["liquid_water"]["value"],
        "methane_lake": "UNAVAILABLE",
    })


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("basin", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    capture(args.root, args.output, args.basin)
