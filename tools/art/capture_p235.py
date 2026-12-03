"""Capture fixed P2.3.5 observations and motion from the shipped Game renderer."""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
from urllib.parse import urlencode

from test_m5b_browser import _live_server, sync_playwright
from test_p2_gameplay import wait_game

from threebody.web.world_catalog import readiness as world_readiness

# Sites follow the seed's actual spherical ridges and faults. No camera-only geometry.
SCENES = {
    "mountain": ("my-world-2-3", 43200, 75.979024, -52.794206, 140, 8, False, False),
    "wasteland-near": ("my-world-2-3", 54000, 0, 0, -98, -41, True, False),
    "wasteland-mid": ("my-world-2-3", 54000, 0, 0, -98, -9, True, False),
    "wasteland-far": ("my-world-2-3", 54000, 0, 0, -98, 3, False, False),
    "canyon": ("my-world-2-3", 0, 60.664755, 30.212963, 10, 8, False, False),
    "ice-mid": ("my-world-002", 334800, 75.979024, -52.794206, 140, -12, True, True),
    "ice-near": ("my-world-002", 334800, 75.979024, -52.794206, 140, -46, True, True),
    "night": ("my-world-2-3", 432000, -37.974583, 60.755266, -60, 3, False, True),
}


def evidence(page, run, t_s, lat, lon, yaw, pitch):
    data = page.evaluate("""() => {
        const game = window.__P1_DIAGNOSTICS__;
        const canvas = document.querySelector('#world');
        const gl = canvas.getContext('webgl2');
        const info = gl?.getExtension('WEBGL_debug_renderer_info');
        return {
            simulation_time_s: game.simulationTimeS, latitude_deg: game.latitudeDeg,
            longitude_deg: game.longitudeDeg, terrain_contract_sha256: game.terrainHash,
            environment_result_sha256: game.environmentHash, optics_sha256: game.optics.opticsHash,
            elevation_m: game.elevationM, observer_height_m: game.observerHeightM,
            camera_yaw_deg: game.viewYaw * 180 / Math.PI, camera_pitch_deg: game.viewPitchDeg,
            fov_deg: game.fovDeg, first_person: game.firstPerson,
            camera_distance_m: game.cameraDistance,
            viewport_px: [innerWidth, innerHeight], render_px: [canvas.width, canvas.height],
            hardware_scaling: game.quality,
            gpu: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
            driver: gl?.getParameter(gl.VERSION), art: game.art
        }
    }""")
    return {
        "run_id": run, "requested_time_s": t_s, "requested_latitude_deg": lat,
        "requested_longitude_deg": lon, "requested_yaw_deg": yaw, "requested_pitch_deg": pitch,
        "fov_deg": math.degrees(1.05), **data,
    }


def capture(browser, base, name, root, output, quality, suit, query):
    run, t_s, lat, lon, yaw, pitch, first, lamp = SCENES[name]
    observation = urlencode({
        "run": run, "mode": "observation", "t_s": t_s, "latitude_deg": lat, "longitude_deg": lon,
        "view_azimuth_deg": yaw, "view_elevation_deg": pitch,
    })
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.goto(f"{base}/game/?{observation}&{query}")
    page.locator("#runs option").first.wait_for(state="attached")
    page.locator("#enter").click()
    page.locator("#graphics-quality").select_option(quality)
    page.locator("#graphics-quality").evaluate("node=>node.blur()")
    tier = {"1": "high", "1.5": "medium", "2": "low"}[quality]
    wait_game(page, "game.pendingTiles===0 && !!game.optics.opticsHash "
              f"&& game.art.surface.quality==='{tier}'", timeout=45000)
    if suit:
        wait_game(page, f"game.art.suit.tier==='{tier}'", timeout=45000)
    if first:
        page.keyboard.press("KeyV")
        wait_game(page, "game.firstPerson")
    if lamp:
        page.keyboard.press("KeyF")
        wait_game(page, "game.lamp")
    page.keyboard.press("KeyH")
    page.locator("#hud").wait_for(state="hidden")
    page.wait_for_timeout(600)
    path = output / f"{name}.png"
    page.screenshot(path=path)
    data = evidence(page, run, t_s, lat, lon, yaw, pitch)
    readiness = world_readiness(root, run)
    data.update(
        world_id=readiness["world_id"], revision_id=readiness["revision_id"],
        initial_state_sha256=readiness["initial_state_sha256"], screenshot_path=path.name,
        exposure="Game default", first_person=first, suit_lamp=lamp, query=query,
    )
    page.close()
    if errors:
        detail = next((error for error in errors if "SHADER ERROR" in error), errors[0])
        raise RuntimeError(f"{name}: " + detail[:2000])
    print(name, path, flush=True)
    return data


def capture_motion(browser, base, output):
    frames = {}

    def frame(page, name):
        page.screenshot(path=output / f"motion-{name}.png")
        frames[name] = page.evaluate("""() => {
            const game=window.__P1_DIAGNOSTICS__;
            return {runId:game.runId, time:game.simulationTimeS,
                latitude:game.latitudeDeg, longitude:game.longitudeDeg,
                camera:game.firstPerson?'first':'third', pose:game.art.suit,
                equipment:game.art.equipment, optics:game.optics.opticsHash,
                terrain:game.terrainHash, environment:game.environmentHash};
        }""")
        (output / "motion-contexts.json").write_text(json.dumps(frames, indent=2) + "\n")

    page = browser.new_page(viewport={"width": 1280, "height": 720})
    page.goto(f"{base}/game/?run=my-world-2-3")
    page.locator("#runs option").first.wait_for(state="attached")
    page.locator("#enter").click()
    wait_game(page, "game.art.suit.tier==='medium' && game.pendingTiles===0")
    page.locator("#play").click()
    page.keyboard.press("KeyE")
    wait_game(page, "game.art.suit.clip==='scan'", timeout=35000)
    page.wait_for_timeout(400)
    frame(page, "scan")
    wait_game(page, "game.scans===1")
    page.keyboard.press("KeyH")
    moves = [
        ("walk", "walk", ["KeyW"]), ("run", "run", ["Shift", "KeyW"]),
        ("side", "walk", ["KeyD"]), ("front", "walk", ["KeyS"]),
        ("jump", "jump", ["Space"]),
    ]
    for label, clip, keys in moves:
        for key in keys:
            page.keyboard.down(key)
        wait_game(page, f"game.art.suit.clip==='{clip}'")
        frame(page, label)
        for key in reversed(keys):
            page.keyboard.up(key)
        if clip != "jump":
            wait_game(page, "game.art.suit.clip==='idle'")
    wait_game(page, "game.art.suit.clip==='air'")
    frame(page, "air")
    page.close()

    page = browser.new_page(viewport={"width": 1280, "height": 720})
    page.goto(f"{base}/game/?run=my-world-2-3")
    page.locator("#runs option").first.wait_for(state="attached")
    page.locator("#enter").click()
    wait_game(page, "game.art.suit.tier==='medium' && game.pendingTiles===0")
    page.keyboard.press("KeyV")
    wait_game(page, "game.firstPerson")
    page.keyboard.press("KeyE")
    wait_game(page, "game.art.suit.clip==='scan' && game.art.equipment.scannerOnHand")
    frame(page, "first-person")
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("runs"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--scene", choices=SCENES, action="append")
    parser.add_argument("--quality", default="1.5", choices=("1", "1.5", "2"))
    parser.add_argument("--baseline", action="store_true", help="Do not expect the new suit")
    parser.add_argument("--motion", action="store_true")
    parser.add_argument("--query", default="")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    root = args.root.resolve()
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(
            executable_path=os.environ.get("THREEBODY_TEST_CHROMIUM"), headless=True,
        )
        contexts = {}
        for name in (args.scene or SCENES):
            contexts[name] = capture(
                browser, base, name, root, args.output, args.quality, not args.baseline, args.query,
            )
            (args.output / "contexts.json").write_text(json.dumps(contexts, indent=2) + "\n")
        if args.motion:
            capture_motion(browser, base, args.output)
        browser.close()


if __name__ == "__main__":
    main()
