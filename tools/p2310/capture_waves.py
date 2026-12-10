"""Replay archived wind-sea and calm-water controls in the production Game."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tests"), str(ROOT / "tools")]

from p237.capture import diagnostic_hook  # noqa: E402
from test_m5b_browser import _live_server, sync_playwright  # noqa: E402
from test_p2_gameplay import wait_game  # noqa: E402

SCENES = {
    "T04": ("p236-t04-r-9cb5fef3cf4f48cb", -7.180755781458282, 11.25, 234000),
    "T03": ("p236-t03-r-ce2c109a20469aee", -.8333, 52.935, 234000),
}


def capture(root, output, scenes=SCENES):
    rows = []
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        for name, (run, lat, lon, seconds) in scenes.items():
            size = {"width": 640, "height": 400}
            context = browser.new_context(
                viewport=size, record_video_dir=output, record_video_size=size,
            )
            context.route("**/assets/game-*.js", diagnostic_hook)
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda error, errors=errors: errors.append(str(error)))
            query = urlencode(dict(run=run, enter=1, mode="observation", diagnostics=1,
                                   t_s=seconds, latitude_deg=lat, longitude_deg=lon,
                                   view_elevation_deg=-9, view_azimuth_deg=18))
            page.goto(f"{base}/game/?{query}", wait_until="domcontentloaded")
            wait_game(page, "game.pendingTiles===0 && !!game.environmentHash", timeout=90000)
            page.wait_for_function("""() => {
                const s=window.auditGame.terrain.waterDiagnostics.spectrum;
                return s?.quality==='CALM'||s?.rmsHeightM>.0001;
            }""", timeout=45000)
            page.keyboard.press("KeyH")
            page.locator("#world").screenshot(path=output / f"{name}-waves.jpg")
            page.wait_for_timeout(5000)
            end = page.evaluate("""() => {
                const g=window.auditGame,d=window.__P1_DIAGNOSTICS__;
                return {run:d.runId,environment:d.environmentHash,terrain:d.terrainHash,
                  spectrum:g.env.surface_dynamics,display:g.terrain.waterDiagnostics,
                  render:g.engine.getGlInfo().renderer,camera:d.renderCamera,
                  glError:g.engine._gl?.getError()??null};
            }""")
            assert not errors and end["glError"] == 0
            if name != "T03":
                assert len(end["spectrum"]["bands"]) == 16
                assert end["display"]["spectrum"]["rmsHeightM"] > 0
            else:
                assert end["spectrum"]["bands"] == []
                assert end["display"]["spectrum"]["rmsHeightM"] == 0
            rows.append(end)
            video = page.video
            context.close()
            video.save_as(output / f"{name}-waves.webm")
            video.delete()
            (output / "wave-evidence.json").write_text(json.dumps(rows, indent=2) + "\n")
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT / "runs")
    parser.add_argument("--campaign-report", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    scenes = SCENES
    if args.campaign_report:
        row = next(r for r in json.loads(args.campaign_report.read_text()) if r["id"] == "D01")
        point = row["evidence"]["point"]
        scenes = {"D01": (row["readiness"]["run_id"], point["latitude_deg"],
                          point["longitude_deg"], point["t_s"])}
    capture(args.root.resolve(), args.output, scenes)
