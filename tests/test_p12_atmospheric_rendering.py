from __future__ import annotations

import base64
import json
import math
import os
import runpy
import shutil
from pathlib import Path

import numpy as np
import pytest
from test_m5b_browser import _live_server, sync_playwright
from test_m72_m73_integrated import atmosphere, integrated_config

from threebody.common.json import sha256_json
from threebody.physics.environment.atmospheric_optics import SIGMA
from threebody.physics.environment.integrated_archive import run_integrated_environment_archive
from threebody.physics.environment.integrated_models import AtmosphereInventoryConfig
from threebody.physics.longrun.runner import start_long_run
from threebody.web.worldsets import simulation_settings


def _three_star_trajectory(root: Path) -> Path:
    base = runpy.run_path(str(Path(__file__).parents[1] / "scripts/m6_five_year_acceptance.py"))
    state = base["initial_world"]()
    bodies = []
    for index, (temperature, elevation, azimuth) in enumerate(
        [(3650.0, 10.0, -19.0), (5700.0, 15.0, 0.0), (9200.0, 11.0, 19.0)]
    ):
        body = state.bodies[index]
        distance = 1.5e11 + 4e10 * index
        radius = 2e9 + 4e8 * index
        el, az = map(math.radians, (elevation, azimuth))
        bodies.append(body.model_copy(update={
            "position_m": (
                distance * math.sin(el), distance * math.cos(el) * math.sin(az),
                distance * math.cos(el) * math.cos(az),
            ),
            "velocity_mps": (0., 0., 0.),
            "radius_m": radius,
            "properties": {"luminosity_w": 4 * math.pi * radius**2 * SIGMA * temperature**4},
        }))
    bodies.append(state.bodies[-1].model_copy(update={
        "position_m": (0., 0., 0.), "velocity_mps": (0., 0., 0.),
    }))
    mass = sum(body.mass_kg for body in bodies)
    center = sum(body.mass_kg * np.array(body.position_m) for body in bodies) / mass
    barycentric = tuple(body.model_copy(update={
        "position_m": tuple(np.asarray(body.position_m) - center),
    }) for body in bodies)
    initial = state.model_copy(update={
        "bodies": barycentric,
        "config_sha256": sha256_json({"fixture": "p12-three-stars-v1"}),
    })
    run = root / "visible-triple"
    start_long_run(
        initial, simulation_settings(43200., 21600.), run, run_id=run.name,
    )
    return run


def _set_time(page, t_s: float) -> dict:
    with page.expect_response(lambda response: "/point?" in response.url) as response:
        page.locator("#time").evaluate(
            """(node, time) => {
                node.value = String(time);
                node.dispatchEvent(new Event('input', {bubbles:true}));
            }""",
            t_s,
        )
    assert response.value.ok, response.value.text()
    payload = response.value.json()["atmospheric_optics_v3"]
    page.wait_for_function(
        """target => {
            const applied = window.__P1_DIAGNOSTICS__?.optics;
            const near = (a, b) => a.every((value, i) => Math.abs(value - b[i]) < .004);
            return applied?.opticsHash === target.optics_sha256 &&
                near(applied.sky, target.sky.display_srgb) &&
                applied.stars.every((star, i) => star.visible === target.stars[i].display_disk &&
                    (!star.visible || near(star.color, target.stars[i].composited_display_srgb)));
        }""",
        arg=payload,
        timeout=15000,
    )
    return payload


def _assert_canvas_pixels(page, payload: dict, screenshot: bytes) -> list:
    # Decode a real compositor screenshot in Chromium. No image library required in CI.
    rgb = page.evaluate("""async ([png, stars]) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + png;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width; canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const pixel = (x, y) => Array.from(ctx.getImageData(Math.round(x),Math.round(y),1,1).data)
            .slice(0,3);
        const focal = image.height / (2 * Math.tan(1.05 / 2));
        return [
            pixel(image.width - 35, 40),
            ...stars.filter(s => s.display_disk).map(star => {
                const [e,u,n] = star.direction_local;
                return pixel(image.width/2 + focal*e/n, image.height/2 - focal*u/n);
            }),
        ];
    }""", [base64.b64encode(screenshot).decode(), payload["stars"]])
    expected = [
        payload["sky"]["display_srgb"],
        *(s["composited_display_srgb"] for s in payload["stars"] if s["display_disk"]),
    ]
    for pixel, reference in zip(rgb, expected, strict=True):
        assert pixel == pytest.approx([round(v * 255) for v in reference], abs=2)
    return rgb


@pytest.mark.browser
def test_p12_real_chromium_three_stars_atmosphere_and_night(tmp_path):
    orbit = _three_star_trajectory(tmp_path)
    base_gases = atmosphere().mole_fractions
    cases = {
        "reference": base_gases,
        "no2": {**base_gases, "nitrogen": base_gases["nitrogen"] - .0002,
                "nitrogen_dioxide": .0002},
    }
    screenshots = os.environ.get("THREEBODY_P12_SCREENSHOT_DIR")
    results = {}
    with sync_playwright() as api:
        browser = api.chromium.launch(
            executable_path=os.environ.get("THREEBODY_TEST_CHROMIUM"), headless=True,
        )
        for name, gases in cases.items():
            root = tmp_path / name
            root.mkdir()
            run = root / orbit.name
            shutil.copytree(orbit, run)
            config = integrated_config(atmosphere_config=AtmosphereInventoryConfig(
                column_mass_kg_m2=10330., mole_fractions=gases,
            ))
            archive = root / "integrated_environments" / run.name
            manifest = run_integrated_environment_archive(run, archive, config, end_t_s=43200.)
            with _live_server(root) as base:
                page = browser.new_page(viewport={"width": 1280, "height": 800})
                errors = []
                page.on("pageerror", lambda error, errors=errors: errors.append(str(error)))
                page.on("console", lambda message, errors=errors: errors.append(message.text)
                        if message.type == "error" else None)
                # Compare Python colours in the renderer's calibrated presentation mode.
                page.goto(base + "/game/?mode=optics-reference", wait_until="domcontentloaded")
                page.locator("#runs option").wait_for(state="attached")
                page.locator("#enter").click()
                page.wait_for_function("() => window.__P1_GAME_READY__ === true")
                frame = _set_time(page, 0.0)
                assert frame["source"]["result_sha256"] == manifest["result_sha256"]
                assert frame["model_id"] == "atmospheric_optics_v3"
                assert all(s["display_disk"] for s in frame["stars"])
                assert len({round(s["effective_temperature_k"]) for s in frame["stars"]}) == 3
                assert page.evaluate("window.__P1_DIAGNOSTICS__.webGlVersion") == 2
                page.evaluate(
                    "() => document.querySelectorAll('#hud,#settings,#map')"
                    ".forEach(e => e.hidden = true)"
                )
                day = page.screenshot()
                day_pixels = _assert_canvas_pixels(page, frame, day)
                requests = []
                page.on("request", lambda request, requests=requests: requests.append(request.url)
                        if "/point?" in request.url else None)
                page.wait_for_timeout(1100)
                assert not requests
                night = _set_time(page, 43200.0)
                assert not any(s["display_disk"] for s in night["stars"])
                assert night["sky"]["display_srgb"] == [0., 0., 0.]
                night_image = page.screenshot()
                assert _assert_canvas_pixels(page, night, night_image) == [[0, 0, 0]]
                metrics = page.evaluate("window.__P1_METRICS__")
                print("P12_RENDER=" + json.dumps({
                    "case": name, "metrics": metrics, "pixels": day_pixels,
                    "sky": frame["sky"]["display_srgb"],
                }, sort_keys=True))
                if screenshots:
                    output = Path(screenshots)
                    output.mkdir(parents=True, exist_ok=True)
                    (output / f"p12-{name}-day.png").write_bytes(day)
                    if name == "reference":
                        (output / "p12-night.png").write_bytes(night_image)
                assert not errors
                results[name] = frame, day_pixels
                page.close()
        browser.close()
    normal, normal_pixels = results["reference"]
    absorbing, absorbing_pixels = results["no2"]
    assert normal["source"]["forcing_source_sha256"] == absorbing["source"]["forcing_source_sha256"]
    assert normal_pixels != absorbing_pixels
    assert normal["sky"]["radiance_proxy_w_m2_sr"] > absorbing["sky"]["radiance_proxy_w_m2_sr"]
    assert all(a["disk_averaged_transmission"] > b["disk_averaged_transmission"] for a, b in zip(
        normal["stars"], absorbing["stars"], strict=True,
    ))
