"""Record an uncut keyboard-driven flight through T04's archived cloud band."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tests"), str(ROOT / "tools")]

from test_m5b_browser import _live_server, sync_playwright  # noqa: E402
from test_p2_gameplay import wait_game  # noqa: E402

RUN = "p236-t04-r-9cb5fef3cf4f48cb"
SITE = {"t_s": 237600, "latitude_deg": 22.024312837, "longitude_deg": -11.25}


def capture(root, output):
    query = urlencode(dict(run=RUN, mode="observation", enter=1, diagnostics=1,
                           view_elevation_deg=4, view_azimuth_deg=0, **SITE,
                           **{"cloud-target": 1, "cloud-history": 1}))
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        size = {"width": 540, "height": 340}
        context = browser.new_context(viewport=size, record_video_dir=output,
                                      record_video_size=size)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        url = f"{base}/api/v1/environment/{RUN}/atmosphere?{urlencode(SITE)}"
        field = context.request.get(url).json()
        cell = field["cells"][field["cell_id"]]
        bottom = cell["ground_m"] + cell["bottom_agl_m"]
        top = cell["ground_m"] + cell["top_agl_m"]
        page.goto(base + "/game/?" + query, wait_until="domcontentloaded")
        wait_game(page, "game.pendingTiles===0 && game.clouds?.weatherQuality==='READY'"
                  f" && game.clouds.field==='{field['cloud_field_sha256']}'", timeout=90000)

        marks = []

        def mark(name):
            d = page.evaluate("""() => {
                const g=window.__P1_DIAGNOSTICS__;
                return {wall_s:performance.now()/1000,environment:g.environmentHash,
                  terrain:g.terrainHash,time:g.simulationTimeS,flight:g.flight,cloud:g.clouds,
                  elevation_m:g.elevationM,observer_m:g.observerHeightM,camera:g.renderCamera};
            }""")
            marks.append({"stage": name, "bottom_m": bottom, "top_m": top, **d})
            page.locator("#world").screenshot(path=output / f"T04-{name}.jpg")
            print(name, d["flight"]["heightM"], bottom, top, flush=True)

        page.keyboard.press("KeyH")
        mark("surface")
        assert marks[-1]["elevation_m"] < bottom
        page.keyboard.press("KeyB")
        wait_game(page, "game.flight.mode==='Hover'")
        page.keyboard.press("KeyH")
        speed = page.get_by_label("飞行速度")
        speed.select_option("4")
        speed.blur()
        page.keyboard.press("KeyH")

        def climb_and_mark(height, name):
            page.keyboard.down("Space")
            try:
                wait_game(page, f"game.flight.heightM > {height}", timeout=90000)
            finally:
                page.keyboard.up("Space")
            page.keyboard.down("KeyX")
            try:
                wait_game(page, "game.flight.speedMps<4", timeout=30000)
                mark(name)
            finally:
                page.keyboard.up("KeyX")

        climb_and_mark(bottom + (top - bottom) * .36, "inside")
        assert bottom < marks[-1]["observer_m"] < top
        assert marks[-1]["cloud"]["volumeTargetSize"] is None
        climb_and_mark(top + 550, "above")
        assert marks[-1]["flight"]["heightM"] > top
        page.keyboard.press("KeyL")
        wait_game(page, "game.flight.mode==='Grounded'", timeout=120000)
        mark("landed")
        assert not errors, errors
        video = page.video
        context.close()
        video.save_as(output / "T04-continuous-cloud-flight.webm")
        video.delete()
        browser.close()
    (output / "T04-flight.json").write_text(json.dumps(marks, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT / "runs")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    capture(args.root.resolve(), args.output)
