from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from test_m5b_browser import _live_server, sync_playwright
from test_m72_m73_integrated import integrated_config
from test_p12_atmospheric_rendering import _three_star_trajectory

from threebody.physics.environment.integrated_archive import (
    IntegratedEnvironmentArchiveReader,
    run_integrated_environment_archive,
)


def wait_game(page, condition: str, arg=None, *, timeout: float = 20000) -> None:
    page.wait_for_function(
        "arg => {const game=window.__P1_DIAGNOSTICS__;return !!game && (" + condition + ")}",
        arg=arg,
        timeout=timeout,
    )


def seek(page, seconds: float) -> dict:
    # Capture the request issued synchronously by the slider. A previous
    # automatic refresh can finish while Playwright dispatches the input.
    payload = page.locator("#time").evaluate(
        """async (node, t) => {
          const fetchPoint = window.fetch;
          let pending;
          window.fetch = (...args) => {
            const response = fetchPoint(...args);
            if (String(args[0]).includes('/point?')) {
              pending = response.then(point => point.clone());
            }
            return response;
          };
          try {
            node.value = String(t);
            node.dispatchEvent(new Event('input', {bubbles: true}));
          } finally {
            window.fetch = fetchPoint;
          }
          if (!pending) throw Error('The time slider did not request an environment point');
          const response = await pending;
          if (!response.ok) throw Error(await response.text());
          return response.json();
        }""",
        seconds,
    )
    optics = payload["atmospheric_optics_v3"]
    assert optics["source"]["t_s"] == seconds
    wait_game(page, "game.optics.opticsHash === arg", optics["optics_sha256"])
    return payload


def teleport(page, latitude: float, longitude: float) -> None:
    canvas = page.locator("#map-canvas")
    rectangle = canvas.bounding_box()
    assert rectangle is not None
    page.keyboard.down("Shift")
    page.mouse.click(
        rectangle["x"]+(longitude+180)*rectangle["width"]/360,
        rectangle["y"]+(90-latitude)*rectangle["height"]/180,
    )
    page.keyboard.up("Shift")
    wait_game(
        page,
        "Math.abs(game.latitudeDeg-arg[0]) < 1.5 && Math.abs(game.longitudeDeg-arg[1]) < 2"
        " && game.pendingTiles === 0",
        [latitude, longitude],
    )


@pytest.mark.browser
def test_p2_chromium_playable_expedition_with_archived_weather(tmp_path):
    run = _three_star_trajectory(tmp_path)
    archive = tmp_path / "integrated_environments" / run.name
    config = integrated_config(initial_temperature=278).model_copy(update={
        "initial_air_temperature_k": 235.0,
        "initial_surface_liquid_water_kg_m2": 1.2e6,
        "output_interval_s": 1800.0,
    })
    manifest = run_integrated_environment_archive(run, archive, config, end_t_s=43200)
    snapshots = list(IntegratedEnvironmentArchiveReader(archive, run).iter_snapshots())
    storm = next(
        (snapshot for snapshot in snapshots if snapshot.t_s > 0 and
         any(cell.precipitation_rate_kg_m2_s > 1e-5 for cell in snapshot.cells)), None,
    )
    assert storm is not None
    captures = os.environ.get("THREEBODY_P2_SCREENSHOT_DIR")

    with _live_server(tmp_path) as base, sync_playwright() as api:
        browser = api.chromium.launch(
            executable_path=os.environ.get("THREEBODY_TEST_CHROMIUM"), headless=True,
        )
        context = browser.new_context(viewport={"width":1280,"height":800})
        page = context.new_page()
        # Exercise the Game's asynchronous WebGL2 timer-query path in software CI.
        # WebGL2 still renders the scene. Only the GPU timer values are simulated.
        if not captures:
            page.add_init_script("""(() => {
                const gl = WebGL2RenderingContext.prototype;
                const getExtension = gl.getExtension, getQuery = gl.getQuery;
                const getParameter = gl.getParameter;
                const beginQuery = gl.beginQuery, endQuery = gl.endQuery;
                const getQueryParameter = gl.getQueryParameter;
                const timed = new WeakSet();
                const timer = {
                    TIME_ELAPSED_EXT: 0x88bf, TIMESTAMP_EXT: 0x8e28,
                    QUERY_COUNTER_BITS_EXT: 0x8864, GPU_DISJOINT_EXT: 0x8fbb,
                    QUERY_RESULT_AVAILABLE_EXT: 0x8867, QUERY_RESULT_EXT: 0x8866,
                };
                gl.getExtension = function(name) {
                    return name === 'EXT_disjoint_timer_query_webgl2'
                        ? timer : getExtension.call(this, name);
                };
                gl.getQuery = function(target, key) {
                    return target === timer.TIMESTAMP_EXT ? 0 : getQuery.call(this, target, key);
                };
                gl.beginQuery = function(target, query) {
                    if (target === timer.TIME_ELAPSED_EXT) timed.add(query);
                    else beginQuery.call(this, target, query);
                };
                gl.endQuery = function(target) {
                    if (target !== timer.TIME_ELAPSED_EXT) endQuery.call(this, target);
                };
                gl.getQueryParameter = function(query, key) {
                    return timed.has(query) ? (key === this.QUERY_RESULT_AVAILABLE ? true : 2e6)
                        : getQueryParameter.call(this, query, key);
                };
                gl.getParameter = function(key) {
                    return key === timer.GPU_DISJOINT_EXT ? false : getParameter.call(this, key);
                };
            })()""")
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("console", lambda message: errors.append(message.text)
                if message.type == "error" else None)

        def capture(name: str) -> None:
            if captures:
                target = Path(captures)
                target.mkdir(parents=True, exist_ok=True)
                page.keyboard.press("KeyH")
                page.locator("#hud").wait_for(state="hidden")
                page.wait_for_timeout(600)
                page.screenshot(path=target / ("p2-" + name + ".png"))
                page.keyboard.press("KeyH")
                page.locator("#hud").wait_for(state="visible")

        page.goto(base + "/game/", wait_until="domcontentloaded")
        page.locator("#runs option").wait_for(state="attached")
        page.locator("#enter").click()
        page.wait_for_function(
            "() => window.__P1_GAME_READY__ === true || "
            "document.querySelector('#state').textContent.startsWith('进入失败')",
            timeout=30000,
        )
        ready = page.evaluate("window.__P1_GAME_READY__ === true")
        assert ready, page.locator("#state").inner_text()
        wait_game(page, "game.pendingTiles === 0 && game.webGlVersion === 2")
        day = seek(page, 0)
        assert day["result_sha256"] == manifest["result_sha256"]
        assert all(star["display_disk"] for star in day["atmospheric_optics_v3"]["stars"])
        capture("three-stars")

        page.wait_for_function(
            "() => document.querySelector('#interaction').textContent.includes('E 扫描探索信标')"
        )
        page.keyboard.press("KeyE")
        wait_game(page, "game.scans === 1")
        assert "扫描完成" in page.locator("#interaction").inner_text()
        page.keyboard.down("KeyW")
        wait_game(page, "game.movement === 'Walk' && game.speedMps > 1")
        page.keyboard.down("Shift")
        wait_game(page, "game.movement === 'Run' && game.speedMps > 3")
        page.keyboard.up("Shift")
        page.keyboard.up("KeyW")
        page.keyboard.press("Space")
        wait_game(page, "game.movement === 'Jump' && game.feetM > 0.08")
        wait_game(page, "game.movement === 'Fall'")
        wait_game(page, "game.movement === 'Land' && game.feetM === 0")
        page.keyboard.press("KeyN")
        wait_game(page, "game.markers === 2")
        page.keyboard.press("KeyV")
        wait_game(page, "game.firstPerson")
        page.keyboard.press("KeyV")
        wait_game(page, "!game.firstPerson")
        camera_distance = page.evaluate("window.__P1_DIAGNOSTICS__.cameraDistance")
        page.mouse.move(650, 520)
        page.mouse.wheel(0, -620)
        wait_game(page, "game.cameraDistance < arg - .3", camera_distance)
        page.mouse.wheel(0, 620)

        quality = page.get_by_label("画质")
        for value in ("1", "2", "1.5"):
            quality.select_option(value)
            wait_game(page, "game.quality === arg && game.pendingTiles === 0", float(value))
        page.wait_for_function(
            "() => window.__P1_METRICS__?.samples > 30 && window.__P1_METRICS__.drawCalls > 0"
        )
        metrics = page.evaluate("window.__P1_METRICS__")
        assert 0 < metrics["mainP50Ms"] <= metrics["mainP95Ms"]
        # Includes nearby GLBs and independently animated equipment materials.
        assert metrics["materials"] < 72
        assert metrics["terrainCache"] <= 270
        assert metrics["activeTriangles"] > 0
        if not captures:
            assert metrics["gpuMs"] == pytest.approx(2)

        night = seek(page, 43200)
        assert not any(star["display_disk"] for star in night["atmospheric_optics_v3"]["stars"])
        page.keyboard.press("KeyF")
        wait_game(page, "game.lamp")
        capture("night")
        page.keyboard.press("KeyF")
        wait_game(page, "!game.lamp")
        low = seek(page, 6800)
        assert any(
            star["display_disk"] and star["altitude_rad"] < 0.21
            for star in low["atmospheric_optics_v3"]["stars"]
        )
        capture("low-angle")
        response = page.request.get(f"{base}/api/v1/game/worlds/{run.name}/scenario?t_s=0")
        assert response.ok
        landscape = response.json()
        exposed = [cell for cell in landscape["regions"]
                   if abs(cell["latitude_deg"]) < 45 and abs(cell["longitude_deg"]) < 55]
        mountain = max(exposed, key=lambda cell: cell["elevation_m"])
        teleport(page, mountain["latitude_deg"], mountain["longitude_deg"])
        assert any(star["display_disk"] for star in seek(page, 0)["atmospheric_optics_v3"]["stars"])
        page.keyboard.down("KeyW")
        wait_game(page, "game.movement === 'Walk' && game.feetM === 0")
        page.keyboard.up("KeyW")
        capture("mountains")
        coast = min((cell for cell in exposed if cell["water_depth_m"] > 15), key=lambda cell: (
            abs(cell["longitude_deg"] - 8), abs(cell["latitude_deg"]), cell["water_depth_m"],
        ))
        teleport(page, coast["latitude_deg"], coast["longitude_deg"])
        assert any(star["display_disk"] for star in seek(page, 0)["atmospheric_optics_v3"]["stars"])
        capture("shore")

        cell = max(
            (value for value in storm.cells
             if abs(value.latitude_deg) < 45 and abs(value.longitude_deg) < 55),
            key=lambda value: value.precipitation_rate_kg_m2_s * (
                1 - abs(value.longitude_deg - 8) / 70
            ),
        )
        teleport(page, cell.latitude_deg, cell.longitude_deg)
        point = seek(page, storm.t_s)
        assert point["fields"]["precipitation_rate"]["value"] > 0
        assert point["weather"]["precipitation_phase"] in {"RAIN", "SNOW"}
        assert point["fields"]["cloud_fraction"]["value"] > 0
        assert any(star["display_disk"] for star in point["atmospheric_optics_v3"]["stars"])
        capture("weather")
        saved = page.evaluate(
            "run => JSON.parse(localStorage.getItem('threebody:p1:player:'+run))", run.name,
        )
        assert saved["schema"] == "p1-player-save-v1"
        assert saved["sourceHash"]
        page.reload(wait_until="domcontentloaded")
        page.locator("#runs option").wait_for(state="attached")
        page.locator("#enter").click()
        wait_game(page, "Math.abs(game.latitudeDeg-arg) < 1e-8", saved["latitudeDeg"])
        assert not errors
        print("P2_BROWSER_METRICS=" + json.dumps(metrics, sort_keys=True))
        browser.close()
