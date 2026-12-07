"""Measure a fixed production Game scene using a local Playwright browser."""

from __future__ import annotations

import argparse
import csv
import json
import sys
import time
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tests"), str(ROOT / "tools")]

from p237.capture import diagnostic_hook  # noqa: E402
from p239.scenes import SCENES  # noqa: E402
from test_m5b_browser import _live_server, sync_playwright  # noqa: E402
from test_p2_gameplay import wait_game  # noqa: E402

QUALITIES = {"low": "2", "medium": "1.5", "high": "1", "ultra": "0.85"}


def capture(page, base, args):
    run, time_s, lat, lon, pitch, yaw, clearance = SCENES[args.scene]
    fields = {
        "run": args.run or run,
        "t_s": time_s if args.time is None else args.time,
        "latitude_deg": lat if args.latitude is None else args.latitude,
        "longitude_deg": lon if args.longitude is None else args.longitude,
        "view_elevation_deg": pitch if args.pitch is None else args.pitch,
        "view_azimuth_deg": yaw if args.yaw is None else args.yaw,
        "mode": "observation",
        "diagnostics": "1",
        "backend": args.backend,
        "compute": int(args.compute),
        "perf-off": args.disable,
        "msaa": int(args.msaa),
    }
    clearance = clearance if args.clearance is None else args.clearance
    if clearance:
        page.route("**/assets/game-*.js", diagnostic_hook)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{base}/game/?{urlencode(fields, doseq=True)}", wait_until="domcontentloaded")
    page.locator("#runs option").first.wait_for(state="attached", timeout=90_000)
    page.locator("#enter").click()
    wait_game(page, "game.pendingTiles === 0 && !!game.environmentHash", timeout=90_000)
    page.locator("#graphics-quality").select_option(QUALITIES[args.quality])
    page.locator("#graphics-quality").blur()
    if clearance:
        page.keyboard.press("KeyB")
        page.wait_for_function("() => window.auditGame?.flightVisual?.ready", timeout=90_000)
        page.evaluate("""h => {
          const game=window.auditGame;
          game.flight.height=game.flightSurface(game.flight.site)+h;
          game.flight.velocity=[0,0,0];
        }""", clearance)
        wait_game(page, "game.flight.clearanceM >= arg-1", clearance, timeout=90_000)
    if args.wait_cloud:
        wait_game(page, "game.clouds?.weatherQuality === 'READY'", timeout=150_000)
    page.wait_for_timeout(args.warmup * 1000)
    starts = page.evaluate("performance.now()")
    page.wait_for_timeout(args.seconds * 1000)
    report = page.evaluate("window.__P239_PERFORMANCE_REPORT__()")
    finished = report["trace"]["toMs"]
    report["measurement"] = {"startMs": starts, "endMs": finished, "errors": errors}
    return report


def write_run(report, target):
    target.with_suffix(".json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    frames = report["trace"]["frames"]
    if not frames:
        raise RuntimeError("Game returned no frame timing")
    with target.with_suffix(".csv").open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(frames[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(
            frame for frame in frames
            if frame["atMs"] - frame["intervalMs"] >= report["measurement"]["startMs"]
        )


def monitor(page, duration, target):
    """Keep the headed browser available and record successive trace windows."""
    deadline = time.monotonic() + duration * 60
    index = 0
    while time.monotonic() < deadline and not page.is_closed():
        remaining = deadline - time.monotonic()
        page.wait_for_timeout(max(1, min(remaining, 90) * 1000))
        report = page.evaluate("window.__P239_PERFORMANCE_REPORT__?.() ?? null")
        index += 1
        output = target / f"stability-{index:03}.json"
        output.write_text(json.dumps(report or {
            "status": "NO_ACTIVE_GAME", "reason": "Chooser, loading or switching world",
        }, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT / "runs")
    parser.add_argument("--scene", choices=SCENES, default="A07")
    parser.add_argument("--backend", choices=("webgl", "webgpu", "auto"), default="webgl")
    parser.add_argument("--compute", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--require-active", action="store_true")
    parser.add_argument("--quality", choices=QUALITIES, default="medium")
    parser.add_argument("--viewport", type=int, nargs=2, default=[1920, 1080])
    parser.add_argument("--run")
    for name in ("time", "latitude", "longitude", "pitch", "yaw", "clearance"):
        parser.add_argument("--" + name, type=float)
    parser.add_argument("--warmup", type=float, default=8)
    parser.add_argument("--seconds", type=float, default=30)
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--disable", action="append", default=[])
    parser.add_argument("--msaa", action="store_true")
    parser.add_argument("--show-ui", action="store_true")
    parser.add_argument("--wait-cloud", action="store_true")
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--browser-arg", action="append", default=[])
    parser.add_argument("--monitor-minutes", type=float, default=0,
                        help="keep a headed Game session open and save its trace every 90 seconds")
    args = parser.parse_args()
    if not (0 < args.seconds <= 120 and args.repeats > 0 and args.warmup >= 0):
        parser.error("require 0 < seconds <= 120, positive repeats, nonnegative warmup")
    if args.monitor_minutes < 0 or args.monitor_minutes and (args.repeats != 1 or args.headless):
        parser.error("interactive monitoring requires --repeats 1 and a headed browser")
    args.output.mkdir(parents=True, exist_ok=True)
    resolution = {"width": args.viewport[0], "height": args.viewport[1]}
    with _live_server(args.root.resolve()) as base, sync_playwright() as api:
        for i in range(args.repeats):
            browser = api.chromium.launch(headless=args.headless, args=args.browser_arg)
            try:
                page = browser.new_page(viewport=resolution)
                report = capture(page, base, args)
                report["browserVersion"] = browser.version
                actual = report["graphics"]["backendActive"]
                target = args.output / f"{args.scene}-{args.backend}-{i+1}"
                write_run(report, target)
                if not args.show_ui:
                    page.keyboard.press("KeyH")
                page.screenshot(path=target.with_suffix(".jpg"))
                print(f"{target} · {actual} · {report['graphics']['renderer']}", flush=True)
                expected = {"webgl": "webgl2", "webgpu": "webgpu"}.get(args.backend)
                if args.require_active and expected and actual != expected:
                    raise RuntimeError(f"Requested {expected}, observed {actual}")
                if report["measurement"]["errors"]:
                    raise RuntimeError(report["measurement"]["errors"])
                if args.monitor_minutes:
                    if not args.show_ui:
                        page.keyboard.press("KeyH")
                    monitor(page, args.monitor_minutes, args.output)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
