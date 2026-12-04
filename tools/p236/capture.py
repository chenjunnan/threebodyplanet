"""Capture actual Game rendering and uncut Playwright flight recordings."""

import argparse
import json
import math
from pathlib import Path
from urllib.parse import urlencode

import numpy as np
from test_m5b_browser import _live_server, sync_playwright
from test_p2_gameplay import wait_game

from threebody.web.world_catalog import world_archive, world_scenario

parser = argparse.ArgumentParser()
parser.add_argument("--out", type=Path, required=True)
parser.add_argument("--root", type=Path, default=Path("runs"))
parser.add_argument("--worlds", type=Path, default=Path("/tmp/p236-worlds.json"))
parser.add_argument("--flight", default="S03")
parser.add_argument("--all-views", action="store_true")
parser.add_argument("--landforms", action="store_true")
parser.add_argument("--retakes", action="store_true")
parser.add_argument("--globe-still", action="store_true")
parser.add_argument("--surfaces", action="store_true")
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)
results = {}
records = {r["id"]: r for r in json.loads(args.worlds.read_text()) if r["readiness"]}


def evidence(page, name):
    frame = page.evaluate("""() => {
      const d=window.__P1_DIAGNOSTICS__;
      const canvas=document.querySelector('#world');
      const gl=canvas.getContext('webgl2');
      const debug=gl.getExtension('WEBGL_debug_renderer_info');
      return {run:d.runId,latitude:d.latitudeDeg,longitude:d.longitudeDeg,
        terrain:d.terrainHash,environment:d.environmentHash,time:d.simulationTimeS,
        flight:d.flight,quality:d.quality,render:[canvas.width,canvas.height],
        viewport:[innerWidth,innerHeight],camera:d.renderCamera,
        renderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):null,
        metrics:window.__P1_METRICS__};
    }""")
    hud = page.locator("#hud").is_visible()
    if hud and not name.endswith("-system"):
        page.keyboard.press("KeyH")
    page.screenshot(path=args.out / (name + ".png"), timeout=30000)
    if hud and not name.endswith("-system"):
        page.keyboard.press("KeyH")
    run = next(
        row["readiness"] for row in records.values() if row["readiness"]["run_id"] == frame["run"]
    )
    frame.update(
        world=run["world_id"],
        revision=run["revision_id"],
        initial=run["initial_state_sha256"],
        path=name + ".png",
    )
    results[name] = frame
    (args.out / "contexts.json").write_text(json.dumps(results, indent=2) + "\n")
    print(name, frame["flight"], flush=True)


def launch(browser, base, key, record=False, feature=None):
    run = records[key]["readiness"]["run_id"]
    site = records[key].get("terrain_statistics", {}).get("landing_site") or {
        "latitude": 0,
        "longitude": 0,
    }
    archive = world_archive(args.root, run)
    cfg = archive.config
    yaw, pitch = 0.0, -15.0
    if feature:
        model = world_scenario(args.root, run, records[key]["readiness"]["coverage_s"][0])[
            "terrain_model"
        ]
        selected = max(
            model[feature],
            key=lambda part: part.get("amplitude_fraction", part.get("canyon_depth_fraction", 0)),
        )
        center = np.array(selected["center_unit"])
        perpendicular = np.array(selected["great_circle_normal_unit"])
        if feature == "faults":
            angle = selected["half_width_rad"] * 0.55
            focus = np.cos(angle) * center + np.sin(angle) * perpendicular
            direction = center - np.dot(center, focus) * focus
        else:
            focus = center
            direction = np.cross(perpendicular, center)
        lat, lon = math.asin(focus[2]), math.atan2(focus[1], focus[0])
        east = np.array([-math.sin(lon), math.cos(lon), 0.0])
        north = np.cross(focus, east)
        site = {"latitude": math.degrees(lat), "longitude": math.degrees(lon)}
        yaw = math.degrees(math.atan2(direction @ east, direction @ north))
        pitch = 4.0
    phi, longitude = map(math.radians, (site["latitude"], site["longitude"]))
    spin_axis = np.array(cfg.rotation_axis)
    ref = np.eye(3)[0 if abs(spin_axis[0]) < 0.9 else 1]
    first = ref - np.dot(ref, spin_axis) * spin_axis
    first /= np.linalg.norm(first)
    second = np.cross(spin_axis, first)

    def illumination(t):
        phase = longitude + cfg.rotation_rate_rad_s * t + cfg.longitude_phase_rad
        normal = math.cos(phi) * (math.cos(phase) * first + math.sin(phase) * second)
        normal += math.sin(phi) * spin_axis
        stars = archive.forcing.sample(t)
        return float(
            np.maximum(0.0, stars.star_direction_inertial @ normal) @ stars.stellar_flux_w_m2
        )

    daylight = max(archive.forcing.times_s[2:-2:2], key=illumination).item()
    q = {
        "run": run,
        "mode": "observation",
        "t_s": daylight,
        "latitude_deg": site["latitude"],
        "longitude_deg": site["longitude"],
        "view_elevation_deg": pitch,
        "view_azimuth_deg": yaw,
    }
    context = browser.new_context(
        viewport={"width": 1152, "height": 720},
        **(
            {"record_video_dir": str(args.out), "record_video_size": {"width": 960, "height": 600}}
            if record
            else {}
        ),
    )
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda e: errors.append(e.text) if e.type == "error" else None)
    page.goto(base + "/game/?" + urlencode(q), wait_until="domcontentloaded")
    page.locator("#runs option").first.wait_for(state="attached")
    page.locator("#enter").click()
    try:
        wait_game(
            page,
            "game.pendingTiles===0 && !!game.environmentHash && game.art.suit.tier==='medium'",
            timeout=50000,
        )
    except Exception:
        print(
            key,
            q,
            page.locator("#state").text_content(),
            page.evaluate("window.__P1_DIAGNOSTICS__"),
            errors[:2],
            flush=True,
        )
        raise
    page.wait_for_timeout(1100)
    if key == "S02" or feature:
        page.keyboard.press("KeyF")
        wait_game(page, "game.lamp")
    return context, page, errors


with _live_server(args.root.resolve()) as base, sync_playwright() as api:
    browser = api.chromium.launch(headless=True)
    if args.globe_still:
        key = args.flight
        context, page, errors = launch(browser, base, key)
        page.keyboard.press("KeyB")
        page.wait_for_timeout(1000)
        page.keyboard.press("KeyO")
        radius = records[key]["parsed_inputs"]["environment"]["planet_radius_m"]
        wait_game(page, "game.flight.clearanceM>arg", radius*.59, timeout=85000)
        evidence(page, key + "-planet")
        page.keyboard.press("KeyU")
        wait_game(page, "game.flight.system && game.flight.stars===3", timeout=12000)
        evidence(page, key + "-system")
        context.close()
        if errors:
            raise RuntimeError(errors[0][:2500])
    elif args.landforms:
        for key, feature in (
            ("T01", "faults"),
            ("S04", "faults"),
            ("T01", "ridges"),
            ("S03", "ridges"),
        ):
            context, page, errors = launch(browser, base, key, feature=feature)
            evidence(page, key + "-" + feature)
            context.close()
            if errors:
                raise RuntimeError(errors[0][:2500])
    elif args.retakes:
        for key in records:
            context, page, errors = launch(browser, base, key)
            evidence(page, key + "-start")
            page.keyboard.press("KeyB")
            page.keyboard.down("Space")
            wait_game(page, "game.flight.clearanceM>12", timeout=15000)
            page.keyboard.up("Space")
            evidence(page, key + "-hover")
            page.keyboard.down("ArrowDown")
            wait_game(page, "game.viewPitchDeg < -60", timeout=10000)
            page.keyboard.up("ArrowDown")
            page.keyboard.press("KeyO")
            wait_game(page, "game.flight.clearanceM>2000", timeout=45000)
            evidence(page, key + "-high")
            context.close()
            if errors:
                raise RuntimeError(errors[0][:2500])
    elif args.surfaces:
        for key in records:
            context, page, errors = launch(browser, base, key)
            page.keyboard.press("KeyH")
            evidence(page, key + "-surface")
            context.close()
            if errors:
                raise RuntimeError(errors[0][:1000])
    else:
        for key in records if args.all_views else [args.flight]:
            record = not args.all_views
            context, page, errors = launch(browser, base, key, record)
            evidence(page, key + "-start")
            page.keyboard.press("KeyB")
            page.keyboard.down("Space")
            wait_game(page, "game.flight.clearanceM>12", timeout=15000)
            page.keyboard.up("Space")
            page.keyboard.down("KeyX")
            page.wait_for_timeout(450)
            page.keyboard.up("KeyX")
            evidence(page, key + "-hover")
            page.keyboard.down("ArrowDown")
            wait_game(page, "game.viewPitchDeg < -60", timeout=7000)
            page.keyboard.up("ArrowDown")
            page.keyboard.press("KeyO")
            wait_game(page, "game.flight.clearanceM>1700", timeout=35000)
            evidence(page, key + "-high")
            if record:
                wait_game(page, "game.flight.mode==='OrbitAssist'", timeout=160000)
            else:
                radius = records[key]["parsed_inputs"]["environment"]["planet_radius_m"]
                wait_game(page, "game.flight.clearanceM>arg", radius * 0.44, timeout=80000)
            evidence(page, key + "-planet")
            page.keyboard.press("KeyU")
            wait_game(page, "game.flight.system && game.flight.stars===3", timeout=12000)
            evidence(page, key + "-system")
            page.keyboard.press("KeyL")
            wait_game(page, "game.flight.mode==='Grounded'", timeout=170000)
            evidence(page, key + "-landing")
            video = page.video
            context.close()
            if video:
                video.save_as(args.out / (key + "-continuous-flight.webm"))
            if errors:
                raise RuntimeError(errors[0][:2500])
    browser.close()
