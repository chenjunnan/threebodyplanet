"""Capture the archived S01 surface and orbit with independent vacuum checks."""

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


def snapshot(page, path):
    state = page.evaluate("""() => {
        const g=window.auditGame,d=window.__P1_DIAGNOSTICS__;
        const renderer=g.engine.getGlInfo();
        return {run:d.runId,time:d.simulationTimeS,environment:d.environmentHash,
            terrain:d.terrainHash,camera:d.renderCamera,model:d.optics.actualModel,
            clear:g.scene.clearColor.asArray(),fog:g.scene.fogDensity,groundFog:d.art.groundFog,
            clouds:g.clouds?.stats.enabled??false,limb:g.flightVisual?.halo.isEnabled()??false,
            directionalLight:g.optics.lights.map(light=>light.intensity),renderer:renderer.renderer,
            skyline:g.optics.spectralView.mesh.isEnabled(),weatherRate:g.weather.precipitation.emitRate,
            rockContact:d.art.landscape.contacts??null};
    }""")
    page.locator("#world").screenshot(path=path)
    return state


def capture(root, output, run):
    label = "D11" if run.startswith("p2310-d11") else "S01"
    query = urlencode(dict(run=run, mode="observation", enter=1, diagnostics=1, t_s=3600,
                           latitude_deg=.2984, longitude_deg=.46875,
                           view_elevation_deg=4, view_azimuth_deg=0))
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 640, "height": 400})
        page.route("**/assets/game-*.js", diagnostic_hook)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/game/?" + query, wait_until="domcontentloaded")
        wait_game(page, "game.pendingTiles===0 && !!game.environmentHash", timeout=90000)
        page.wait_for_function("() => window.auditGame.details.ready")
        page.keyboard.press("KeyH")
        ground = snapshot(page, output / f"{label}-surface.jpg")
        page.keyboard.press("KeyB")
        page.wait_for_function("() => window.auditGame.flightVisual?.ready", timeout=90000)
        page.evaluate("""() => {
            const game=window.auditGame;
            game.flight.height=game.sc.radius_m*2;
            game.flight.velocity=[0,0,0];
            game.selectOrbitTarget('planet-1');
        }""")
        wait_game(page, "game.renderCamera.frame==='planet-render'", timeout=90000)
        page.wait_for_timeout(1200)
        orbit = snapshot(page, output / f"{label}-orbit.jpg")
        browser.close()
    (output / f"{label}-vacuum.json").write_text(json.dumps(
        {"surface": ground, "orbit": orbit, "page_errors": errors}, indent=2,
    ) + "\n")
    assert not errors
    assert ground["clear"] == orbit["clear"] == [0, 0, 0, 1]
    assert max(ground["directionalLight"]) > 0
    assert not any([ground["fog"], ground["groundFog"]["opacity"], ground["weatherRate"],
                    ground["clouds"], ground["skyline"], orbit["limb"]])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT / "runs")
    parser.add_argument("--run", default="p236-s01-r-ea1a55c700b71fc4")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    capture(args.root.resolve(), args.output, args.run)
