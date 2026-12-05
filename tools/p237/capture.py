"""Measure and capture real Game frames at prescribed heights or on a continuous flight."""

from __future__ import annotations

import argparse
import json
import math
import re
from pathlib import Path
from urllib.parse import urlencode

import numpy as np
from test_m5b_browser import _live_server, sync_playwright
from test_p2_gameplay import wait_game

from threebody.web.world_catalog import readiness, world_archive, world_scenario


def daylight(archive, latitude, longitude):
    config = archive.config
    pole = np.asarray(config.rotation_axis)
    ref = np.eye(3)[int(abs(pole[0]) >= 0.9)]
    x = ref - np.dot(ref, pole) * pole
    x /= np.linalg.norm(x)
    y = np.cross(pole, x)
    lat, lon = np.deg2rad((latitude, longitude))

    def light(t):
        phase = lon + config.rotation_rate_rad_s * t + config.longitude_phase_rad
        up = np.cos(lat) * (np.cos(phase) * x + np.sin(phase) * y) + np.sin(lat) * pole
        sample = archive.forcing.sample(t)
        return np.maximum(0.0, sample.star_direction_inertial @ up) @ sample.stellar_flux_w_m2

    return float(max(archive.forcing.times_s[2:-2:2], key=light))


def diagnostic_hook(route):
    response = route.fetch()
    source = response.text()
    # Attach only in the test browser, without adding a release teleport API.
    source, changes = re.subn(
        r"(diagnostics\(\)\{)(let \w+=performance\.now\(\);\(this\.artDiagnostic)",
        r"\1window.auditGame=this;\2",
        source,
    )
    if changes != 1:
        raise RuntimeError("Cannot attach to the bundled Game diagnostics")
    route.fulfill(response=response, body=source)


def visit(browser, base, root, row, out, movie, quality, feature=None, msaa=False):
    expected = row["readiness"]
    run = expected["run_id"]
    verified = readiness(root, run)
    if not verified["can_enter_game"]:
        raise ValueError(f"{run} failed Game admission")
    for key in ("initial_state_sha256", "terrain_contract_sha256", "environment_result_sha256"):
        if verified[key] != expected[key]:
            raise ValueError(f"{run} has changed {key}")
    site = row["terrain_statistics"]["landing_site"]
    pitch, yaw = -15.0, 0.0
    if feature:
        morphology = world_scenario(root, run, verified["coverage_s"][0])["terrain_model"]
        candidates = morphology[feature]
        key = "canyon_depth_fraction" if feature == "faults" else "amplitude_fraction"
        part = max(candidates, key=lambda candidate: candidate[key])
        centre = np.array(part["center_unit"])
        side = np.array(part["great_circle_normal_unit"])
        angle = part["half_width_rad"] * 0.80
        up = centre * np.cos(angle) + side * np.sin(angle)
        latitude, longitude = np.arcsin(up[2]), np.arctan2(up[1], up[0])
        east = np.array([-np.sin(longitude), np.cos(longitude), 0.0])
        north = np.cross(up, east)
        yaw = float(np.rad2deg(np.arctan2(centre @ east, centre @ north)))
        site = {"latitude": float(np.rad2deg(latitude)), "longitude": float(np.rad2deg(longitude))}
        pitch = 5.0 if feature == "ridges" else -7.0
    t = daylight(world_archive(root, run), site["latitude"], site["longitude"])
    params = urlencode(
        {
            "run": run,
            "mode": "observation",
            "t_s": t,
            "latitude_deg": site["latitude"],
            "longitude_deg": site["longitude"],
            "view_elevation_deg": pitch,
            "view_azimuth_deg": yaw,
            **({"msaa": 1} if msaa else {}),
        }
    )
    profile = {"viewport": {"width": 1152, "height": 720}}
    if movie:
        profile["viewport"] = {"width": 960, "height": 600}
        profile.update(record_video_dir=out, record_video_size={"width": 960, "height": 600})
    context = browser.new_context(**profile)
    context.route("**/assets/game-*.js", diagnostic_hook)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on(
        "console", lambda message: errors.append(message.text) if message.type == "error" else None
    )
    page.goto(f"{base}/game/?{params}", wait_until="domcontentloaded")
    page.locator("#runs option").first.wait_for(state="attached")
    page.locator("#enter").click()
    wait_game(
        page,
        "game.pendingTiles===0 && !!game.environmentHash && game.art.suit.tier==='medium'",
        timeout=70000,
    )
    if quality != "1.5":
        page.locator("#graphics-quality").select_option(quality)
        page.locator("#graphics-quality").blur()
        wait_game(
            page,
            "game.quality===arg[0] && game.art.suit.tier===arg[1]",
            [float(quality), "high" if float(quality) <= 1 else "low"],
        )
    if row["id"] == "S02" or feature:
        page.keyboard.press("KeyF")
        wait_game(page, "game.lamp")
    return context, page, errors


def shot(page, evidence, prefix, name, out, *, hud=False):
    visible = page.locator("#hud").is_visible()
    if visible != hud:
        page.keyboard.press("KeyH")
    page.wait_for_timeout(350)
    data = page.evaluate("""() => {
      const d=window.__P1_DIAGNOSTICS__, g=window.auditGame;
      const gl=g.engine._gl, c=g.scene.activeCamera;
      const ext=gl.getExtension('WEBGL_debug_renderer_info');
      return {run:d.runId,latitude:d.latitudeDeg,longitude:d.longitudeDeg,
       terrain:d.terrainHash,environment:d.environmentHash,time:d.simulationTimeS,flight:d.flight,
       quality:d.quality,viewport:[innerWidth,innerHeight],buffer:[gl.drawingBufferWidth,gl.drawingBufferHeight],
       renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):null,
       camera:d.renderCamera,near:c.minZ,far:c.maxZ,originFixedM:g.terrain.frame.originEcef,
       radiusM:g.sc.radius_m,groundM:g.terrain.elevation(d.latitudeDeg,d.longitudeDeg),
       activeTiles:d.terrainMeshes,visibleTriangles:g.scene.getActiveIndices()/3,
       globeTriangles:g.flightVisual?.triangleCount??null,glError:gl.getError(),
       art:d.art.landscape,metrics:g.monitor.snapshot(g.terrain),
       samples:gl.getParameter(gl.SAMPLES),orbit:d.orbitRendering,clouds:d.clouds};

    }""")
    data.update(evidence)
    data["path"] = f"{prefix}-{name}.jpg"
    if data["glError"]:
        raise RuntimeError(f"{name}: WebGL returned {data['glError']}")
    if (angular := data["camera"].get("planetAngularDiameterDeg")) is not None:
        radial = data["radiusM"] + data["flight"]["heightM"]
        expected = math.degrees(2 * math.asin(data["radiusM"] / radial))
        if abs(expected - angular) > 1e-7:
            raise AssertionError((expected, angular))
    page.screenshot(path=out / data["path"], type="jpeg", quality=86, timeout=30000)
    if visible != hud:
        page.keyboard.press("KeyH")
    print(data["path"], data["camera"]["frame"], data["flight"]["clearanceM"], flush=True)
    return data


def run_world(browser, base, root, out, row, movie, quality, msaa=False):
    key = row["id"]
    context, page, errors = visit(browser, base, root, row, out, movie, quality, msaa=msaa)
    evidence = {k: row["readiness"][k] for k in ("world_id", "revision_id", "initial_state_sha256")}
    results = []

    def take(name, hud=False):
        results.append(shot(page, evidence, key, name, out, hud=hud))

    take("ground")
    page.keyboard.press("KeyB")
    page.wait_for_function(
        "() => window.auditGame.flightVisual?.ready && window.auditGame.track.length>0",
        timeout=55000,
    )
    if movie:
        page.keyboard.down("Space")
        wait_game(page, "game.flight.clearanceM>10")
        page.keyboard.up("Space")
        take("hover-third")
        page.keyboard.press("KeyV")
        take("hover-first")
        if key == "T03":
            wait_game(page, "game.clouds?.local==='PARAMETERIZED'")
            height = page.evaluate(
                "() => window.__P1_DIAGNOSTICS__.clouds.localTopM"
            )
            page.locator("#flight-speed").select_option("4")
            page.locator("#flight-speed").blur()
            page.keyboard.down("Space")
            wait_game(page, "game.flight.clearanceM>arg", height*.45, timeout=85000)
            page.keyboard.up("Space")
            page.keyboard.down("KeyX")
            take("inside-cloud-column")
            page.keyboard.up("KeyX")
            page.keyboard.down("Space")
            wait_game(page, "game.flight.clearanceM>arg", height*1.25, timeout=85000)
            page.keyboard.up("Space")
            take("above-cloud-column")
        page.locator("#orbit-panel summary").click()
        command = "#orbit-low" if key == "T03" else "#orbit-whole"
        page.locator(command).click()
        wait_game(page, "game.flight.mode==='OrbitAssist'", timeout=320000)
    else:
        for label, height in (
            ("5m", 5),
            ("20m", 20),
            ("50m", 50),
            ("100m", 100),
            ("1km", 1000),
            ("10km", 10000),
            ("100km", 100000),
            ("curvature", -0.12),
            ("whole", -1.4),
        ):
            page.evaluate(
                """([clearance,lock]) => {
              const g=window.auditGame, f=g.flight;
              f.height=g.flightSurface(f.site)+(clearance<0?-clearance*g.sc.radius_m:clearance);
              f.velocity=[0,0,0];
              if(lock)g.selectOrbitTarget('planet-1');
            }""",
                [height, label == "whole"],
            )
            wait_game(
                page,
                "game.pendingTiles===0 || game.renderCamera.frame!=='local-ENU-metres'",
                timeout=20000,
            )
            take(label)
        # Sample the reference height selected by the normal orbit controller.
        page.keyboard.press("KeyO")
        page.evaluate("""() => {
          const f=window.auditGame.flight; f.height=f.orbitAltitude; f.velocity=[0,0,0];
        }""")
        wait_game(page, "game.flight.mode==='OrbitAssist'", timeout=20000)
    if page.locator("#orbit-panel").get_attribute("open") is None:
        page.locator("#orbit-panel summary").click()
    take("reference", hud=True)
    page.keyboard.press("Digit2")
    wait_game(page, "game.flight.stars===3")
    page.wait_for_timeout(500)
    take("lock-star-a", hud=True)
    page.keyboard.press("KeyU")
    wait_game(page, "game.flight.system")
    page.locator("#orbit-scale").check()
    page.locator("#orbit-scale").blur()
    take("system-navigation", hud=True)
    if movie:
        page.locator("#orbit-scale").uncheck()
        page.locator("#orbit-scale").blur()
        take("system-true", hud=True)
        page.keyboard.press("KeyL")
        wait_game(page, "game.flight.mode==='Grounded'", timeout=230000)
        take("return")
    else:
        # Use normal landing from the prescribed last regional test position.
        page.evaluate("""() => {
          const g=window.auditGame;g.flight.height=g.flightSurface(g.flight.site)+15;
          g.flight.velocity=[0,0,0]; g.flight.orbitAltitude=null;
        }""")
        page.keyboard.press("KeyL")
        wait_game(page, "game.flight.mode==='Grounded'", timeout=100000)
        take("return")
    video = page.video
    context.close()
    if video:
        video.save_as(out / f"{key}-continuous.webm")
        video.delete()
    if errors:
        raise RuntimeError(f"{key} errors: {errors[:3]}")
    return results


def landform_frames(browser, base, args, records):
    scenes = [
        ("V01", "T01", "faults"),
        ("V02", "T01", None),
        ("V03", "T01", "ridges"),
        ("V04", "T04", None),
        ("V05", "T03", None),
        ("V06", "T03", None),
    ]
    frames = []
    for label, key, feature in scenes:
        if args.world and key not in args.world:
            continue
        row = records[key]
        context, page, errors = visit(
            browser,
            base,
            args.root,
            row,
            args.out,
            False,
            args.quality,
            feature,
        )
        metadata = {
            k: row["readiness"][k]
            for k in (
                "world_id",
                "revision_id",
                "initial_state_sha256",
            )
        }
        if label in {"V05", "V06"}:
            page.keyboard.press("KeyB")
            page.wait_for_function(
                "() => window.auditGame.flightVisual?.ready && window.auditGame.track.length>0",
                timeout=55000,
            )
            if label == "V06":
                page.keyboard.press("KeyO")
            page.evaluate(
                """orbit => {
              const g=window.auditGame,f=g.flight;
              f.height=orbit?f.orbitAltitude:g.flightSurface(f.site)+1000;f.velocity=[0,0,0];
            }""",
                label == "V06",
            )
            if label == "V06":
                wait_game(page, "game.flight.mode==='OrbitAssist'")
                page.locator("#orbit-panel summary").click()
            else:
                wait_game(page, "game.flight.clearanceM>900 && game.pendingTiles===0")
        frames.append(shot(page, metadata, label, key, args.out, hud=label == "V06"))
        context.close()
        if errors:
            raise RuntimeError(f"{label} errors: {errors[:3]}")
    return frames


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("runs"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument(
        "--worlds", type=Path, default=Path("docs/development/p236-bis-ter-science/worlds.json")
    )
    parser.add_argument("--world", action="append")
    parser.add_argument("--movie", action="store_true")
    parser.add_argument("--msaa", action="store_true")
    parser.add_argument("--landforms", action="store_true")
    parser.add_argument("--quality", choices=("0.85", "1", "1.5", "2"), default="1.5")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    rows = json.loads(args.worlds.read_text())
    results = []
    with _live_server(args.root.resolve()) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        if args.landforms:
            results.extend(landform_frames(browser, base, args, {row["id"]: row for row in rows}))
            (args.out / "contexts.json").write_text(json.dumps(results, indent=2) + "\n")
            browser.close()
            return
        for row in rows:
            if args.world and row["id"] not in args.world:
                continue
            results.extend(
                run_world(
                    browser, base, args.root, args.out, row, args.movie, args.quality, args.msaa,
                )
            )
            (args.out / "contexts.json").write_text(json.dumps(results, indent=2) + "\n")
        browser.close()


if __name__ == "__main__":
    main()
