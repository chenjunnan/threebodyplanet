"""Take fixed production Game screenshots against verified scientific archives."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path
from urllib.parse import urlencode

from test_m5b_browser import _live_server, sync_playwright
from test_p2_gameplay import wait_game

from threebody.common.json import write_json_atomic
from threebody.web.world_catalog import readiness

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from p237.capture import diagnostic_hook, shot  # noqa: E402

SCENES = {
    "A04": ("p238-a04-r-588567c2637f39db", 91440, -9.29155323877, -4.25486882019, 4, 49.59, 9),
    "A07": ("p238-a07-r-48398fd900fe12b5", 162000, 61.044975628, 11.25, 12, 0, 1200),
    "A08": ("p238-a08-r-c15d52071ae26ea2", 169200, 22.024312837, -78.75, 12, 0, 1200),
    "A03": ("p238-a03-r-cb5cfa54f118f286", 172800, 0.2984, 0.46875, 4, 0, 0),
    "T01": ("p236-t01-r-5a150213915fac39", 183600, 0.2984, .46875, -10, 0, 0),
    "T03": ("p236-t03-r-ce2c109a20469aee", 234000, -0.89528, 52.96875, -10, 0, 100000),
    "S01": ("p236-s01-r-ea1a55c700b71fc4", 3600, .2984, .46875, 4, 0, 0),
    "S03": ("p236-s03-r-3028225a3840e351", 248400, .2984, .46875, 8, 0, 0),
}


def capture(root, out, keys, wait_v4):
    rows = []
    with _live_server(root.resolve()) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        for key in keys:
            run, t, lat, lon, pitch, azimuth, fly = SCENES[key]
            info = readiness(root, run)
            if not info["can_enter_game"]:
                raise ValueError(info["issues"])
            params = urlencode({
                "mode": "observation", "run": run, "t_s": t, "latitude_deg": lat,
                "longitude_deg": lon, "view_elevation_deg": pitch, "view_azimuth_deg": azimuth,
            })
            context = browser.new_context(viewport={"width": 960, "height": 600})
            context.route("**/assets/game-*.js", diagnostic_hook)
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda e, errors=errors: errors.append(str(e)))
            page.on("console", lambda e, errors=errors: (
                errors.append(e.text) if e.type == "error" else None
            ))
            page.goto(f"{base}/game/?{params}", wait_until="domcontentloaded")
            page.locator("#runs option").first.wait_for(state="attached", timeout=90000)
            page.locator("#enter").click()
            wait_game(page, "game.pendingTiles===0 && !!game.environmentHash", timeout=90000)
            if fly:
                page.keyboard.press("KeyB")
                page.wait_for_function("() => window.auditGame.flightVisual?.ready", timeout=90000)
                page.evaluate("""h=>{const g=window.auditGame;
                    g.flight.height=g.flightSurface(g.flight.site)+h;g.flight.velocity=[0,0,0]}""",
                    fly)
                wait_game(page, "game.flight.clearanceM >= arg-1", fly, timeout=90000)
            if wait_v4 and key != "T03":
                wait_game(page, "game.optics.actualModel==='atmospheric_optics_v4' || "
                          "Boolean(game.optics.fallbackReason && game.optics.fallbackReason !== 'PENDING')",
                          timeout=45000)
            page.wait_for_timeout(1100)
            identity = ("world_id", "revision_id", "initial_state_sha256")
            meta = {name: info[name] for name in identity}
            meta.update(page.evaluate("""() => {
              const g=window.auditGame,d=window.__P1_DIAGNOSTICS__;
              return {optics:d.optics,
                optics_status:document.querySelector('#optics-status').textContent,
                waves:g.terrain.appearance.waves.bandCount,
                ocean:g.terrain.flooded?'water-or-ice':null,
                camera_absolute_altitude_m:d.observerHeightM};
            }"""))
            try:
                rows.append(shot(page, meta, key, "fixed", out))
            except RuntimeError as exc:
                raise RuntimeError(str(exc), errors[:8], meta) from exc
            if errors:
                raise RuntimeError(errors[:4])
            context.close()
            write_json_atomic(out / "contexts.json", rows)
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("--root", type=Path, default=Path("runs"))
    parser.add_argument("--world", action="append", choices=list(SCENES))
    parser.add_argument("--wait-v4", action="store_true")
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    capture(args.root, args.out, args.world or list(SCENES), args.wait_v4)
