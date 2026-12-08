"""Compare direct, detached and history paths for the same archived Game camera."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tests"), str(ROOT / "tools")]

from p237.capture import diagnostic_hook  # noqa: E402
from p239.scenes import SCENES  # noqa: E402
from test_m5b_browser import _live_server, sync_playwright  # noqa: E402
from test_p2_gameplay import wait_game  # noqa: E402


def capture(root, output, scene):
    if scene == "T04":
        run = "p236-t04-r-9cb5fef3cf4f48cb"
        time, lat, lon, pitch, yaw = 237600, 22.024312837, -11.25, 4, 0
    else:
        run, time, lat, lon, pitch, yaw, _ = SCENES[scene]
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        for name, target, history in (("direct", 0, 0), ("target", 1, 0), ("history", 1, 1)):
            page = browser.new_page(viewport={"width": 640, "height": 400})
            page.route("**/assets/game-*.js", diagnostic_hook)
            errors = []
            page.on("pageerror", lambda error, errors=errors: errors.append(str(error)))
            page.on("console", lambda msg, errors=errors: (
                errors.append(msg.text) if msg.type == "error" else None
            ))
            query = urlencode({
                "run": run, "t_s": time, "latitude_deg": lat, "longitude_deg": lon,
                "view_elevation_deg": pitch, "view_azimuth_deg": yaw, "mode": "observation",
                "enter": 1, "diagnostics": 1, "cloud-target": target, "cloud-history": history,
            })
            page.goto(f"{base}/game/?{query}", wait_until="domcontentloaded")
            wait_game(page, "game.pendingTiles===0 && game.clouds?.weatherQuality==='READY'",
                      timeout=90000)
            page.wait_for_timeout(1800)
            page.keyboard.press("KeyH")
            page.locator("#world").screenshot(path=output / f"{scene}-{name}.jpg")
            row = page.evaluate("""() => {
                const g=window.auditGame;
                return {cloud:g.clouds.stats,gl:g.engine._gl.getError(),
                    profiler:window.__P239_PERFORMANCE_REPORT__()};
            }""")
            row["errors"] = errors
            (output / f"{scene}-{name}.json").write_text(json.dumps(row, indent=2) + "\n")
            print(name, row["gl"], errors[:2], flush=True)
            assert row["gl"] == 0 and not errors
            # A07's historical sightline is now guarded at the ground camera.
            enabled = scene == "T04" and bool(target)
            assert (row["cloud"]["volumeTargetSize"] is not None) == enabled
            assert row["cloud"]["volumeTargetHistory"] == (enabled and bool(history))
            page.close()
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT / "runs")
    parser.add_argument("--scene", choices=("A07", "T04"), default="T04")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    capture(args.root.resolve(), args.output, args.scene)
