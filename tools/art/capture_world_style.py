"""Capture actual archived-world terrain, optical sky and third-person composition."""
from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
from urllib.parse import urlencode

from test_m5b_browser import _live_server, sync_playwright
from test_p2_gameplay import wait_game

from threebody.web.world_catalog import world_scenario


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("runs"))
    parser.add_argument("--run", default="my-world-2-3")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    root = args.root.resolve()
    scenario = world_scenario(root, args.run, 0.)
    start, end = scenario["integrated_environment_coverage_s"]

    def location(kind):
        x, y, z = scenario["terrain_model"][kind][0]["center_unit"]
        return math.degrees(math.asin(z)), math.degrees(math.atan2(y, x))

    fault_lat, fault_lon = location("faults")
    ridge_lat, ridge_lon = location("ridges")
    shots = [
        ("reference-warm", min(end, start + 86400), 0, 0, -98, 10),
        ("reference-strata", start, fault_lat + .22, fault_lon, -175, -7),
        ("reference-third-person", start, ridge_lat + .18, ridge_lon + .15, -113, -4),
    ]
    if args.run == "my-world-2-3":
        # Camera positions selected against the archived continuous height function.
        shots[1] = ("reference-strata", min(end, start + 105840), 10.979, -68.128, 58.608, 5)
        shots[2] = ("reference-third-person", min(end, start + 105840),
                    5.015, -69.783, 103.33, 5)
    checks = {}
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(
            executable_path=os.environ.get("THREEBODY_TEST_CHROMIUM"), headless=True,
        )
        for name, t, lat, lon, azimuth, pitch in shots:
            query = urlencode({
                "run": args.run, "mode": "observation", "t_s": t, "latitude_deg": lat,
                "longitude_deg": lon, "view_azimuth_deg": azimuth, "view_elevation_deg": pitch,
            })
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.goto(base + "/game/?" + query)
            page.locator("#runs option").first.wait_for(state="attached")
            page.locator("#enter").click()
            wait_game(page, "game.webGlVersion===2 && game.pendingTiles===0 "
                      "&& !!game.environmentHash")
            wait_game(page, "game.art.landscape.instances>0 "
                      "&& game.art.surface.format==='ktx2-basis'")
            page.keyboard.press("KeyH")
            page.locator("#hud").wait_for(state="hidden")
            page.wait_for_timeout(800)
            page.screenshot(path=args.output / f"{name}.png")
            checks[name] = page.evaluate("""() => {
              const game=window.__P1_DIAGNOSTICS__;
              return {t_s:game.simulationTimeS, latitude:game.latitudeDeg,
                longitude:game.longitudeDeg, terrain:game.terrainHash,
                environment:game.environmentHash, webgl:game.webGlVersion};
            }""")
            checks[name].update(view_azimuth_deg=azimuth, view_elevation_deg=pitch)
            page.close()
        studio = browser.new_page(viewport={"width": 1280, "height": 800})
        studio.goto(base + "/game/?mode=art-preview&asset=geology")
        studio.wait_for_function("() => window.__P231_PREVIEW__?.selected === 'geology'")
        studio.locator("#art-motion").check()
        studio.wait_for_function("() => window.__P231_PREVIEW__?.animationFrame > 4")
        studio.screenshot(path=args.output / "reference-device.png")
        browser.close()
    (args.output / "contexts.json").write_text(json.dumps(checks, indent=2) + "\n")


if __name__ == "__main__":
    main()
