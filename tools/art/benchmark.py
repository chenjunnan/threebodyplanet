"""Repeated fixed-route software WebGL2 benchmark using the scientific test archive."""

from __future__ import annotations

import argparse
import json
import os
import tempfile
from pathlib import Path

from test_m5b_browser import _live_server, sync_playwright
from test_m72_m73_integrated import integrated_config
from test_p2_gameplay import seek, wait_game
from test_p12_atmospheric_rendering import _three_star_trajectory

from threebody.physics.environment.integrated_archive import run_integrated_environment_archive


def benchmark(
    root: Path, samples: int, screenshot: str | None, query: str, quality: str, frames: int,
):
    source = _three_star_trajectory(root)
    run_integrated_environment_archive(
        source, root / "integrated_environments" / source.name, integrated_config(), end_t_s=43200.0
    )
    with _live_server(root) as base, sync_playwright() as api:
        browser = api.chromium.launch(
            executable_path=os.environ.get("THREEBODY_TEST_CHROMIUM"), headless=True
        )
        for i in range(samples):
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            errors = []
            page.on("pageerror", lambda error, errors=errors: errors.append(str(error)))
            page.on(
                "console",
                lambda msg, errors=errors: errors.append(msg.text) if msg.type == "error" else None,
            )
            page.goto(base + "/game/" + (f"?{query}" if query else ""))
            page.locator("#runs option").wait_for(state="attached")
            page.locator("#enter").click()
            wait_game(page, "game.pendingTiles === 0 && game.webGlVersion === 2")
            page.locator("#graphics-quality").select_option(quality)
            page.locator("#graphics-quality").evaluate("node => node.blur()")
            seek(page, 0)
            if screenshot and i == 0:
                page.keyboard.press("KeyH")
                page.wait_for_timeout(1500)
                page.screenshot(path=screenshot)
                page.keyboard.press("KeyH")
            page.keyboard.down("KeyW")
            wait_game(page, "game.latitudeDeg >= .000037", timeout=45000)
            page.keyboard.up("KeyW")
            page.wait_for_function(
                "target => window.__P1_METRICS__?.samples >= target", arg=frames, timeout=70000,
            )
            if errors:
                detail = next((e for e in errors if "SHADER ERROR" in e), errors[0])
                raise RuntimeError(detail[:1200])
            output = page.evaluate("""() => {
                const canvas=document.querySelector('#world');
                const gl=canvas.getContext('webgl2');
                const info=gl.getExtension('WEBGL_debug_renderer_info');
                return {...window.__P1_METRICS__, art:window.__P1_DIAGNOSTICS__.art??null,
                    renderPx:[canvas.width,canvas.height], viewportPx:[innerWidth,innerHeight],
                    renderer:info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
                    driver:gl.getParameter(gl.VERSION)};
            }""")
            print("BENCH", json.dumps(output, sort_keys=True), flush=True)
            page.close()
        browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--screenshot")
    parser.add_argument("--query", default="")
    parser.add_argument("--quality", choices=("0.85", "1", "1.5", "2"), default="1.5")
    parser.add_argument("--frames", type=int, default=150)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="p231-benchmark-") as folder:
        benchmark(Path(folder), args.runs, args.screenshot, args.query, args.quality, args.frames)


if __name__ == "__main__":
    main()
