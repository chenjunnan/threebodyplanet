from __future__ import annotations

import json
import math
import os
from pathlib import Path

import pytest
from test_m5b_browser import _live_server, playwright, sync_playwright
from test_m72_m73_integrated import integrated_config
from test_p2_gameplay import seek, teleport, wait_game
from test_p12_atmospheric_rendering import _three_star_trajectory

from threebody.physics.environment.integrated_archive import run_integrated_environment_archive


def walk_to_objective(page, target_key: str, radius_m: float) -> float:
    """Drive real movement through the keyboard. Survey speed shortens fixture travel."""
    wait_game(page, "game.expedition.target?.key === arg", target_key)
    target = page.evaluate("window.__P1_DIAGNOSTICS__.expedition.target")
    def position():
        g = page.evaluate("window.__P1_DIAGNOSTICS__")
        a, b = map(math.radians, (g["latitudeDeg"], target["latitude"]))
        delta = math.radians(target["longitude"] - g["longitudeDeg"])
        bearing = math.atan2(
            math.sin(delta) * math.cos(b),
            math.cos(a) * math.sin(b) - math.sin(a) * math.cos(b) * math.cos(delta),
        )
        distance = 2 * radius_m * math.asin(math.sqrt(
            math.sin((b-a)/2)**2 + math.cos(a)*math.cos(b)*math.sin(delta/2)**2,
        ))
        return g, bearing, distance

    _, _, remaining = position()
    speed = page.get_by_label("移动速度")
    for travel, range_m, minimum in [("100", 70, 115), ("10", 14, 23), ("1", 4.0, 4.0)]:
        g, bearing, distance = position()
        if distance <= minimum:
            continue
        turn = math.remainder(bearing - g["viewYaw"], 2 * math.pi)
        if abs(turn) > .055:
            key = "ArrowRight" if turn > 0 else "ArrowLeft"
            page.keyboard.down(key)
            try:
                wait_game(page, "Math.abs(Math.sin((game.viewYaw-arg)/2)) < .034", bearing)
            finally:
                page.keyboard.up(key)
        speed.select_option(travel)
        speed.evaluate("(control) => control.blur()")
        print(f"P23_TRAVEL {target_key} {travel}x from {distance:.1f} m", flush=True)
        for attempt in range(3):
            # A window blur releases the Game controls. Press again if the
            # browser lost a held key, while keeping the same walk time budget.
            page.keyboard.down("KeyW")
            try:
                wait_game(page, """Math.hypot((game.latitudeDeg-arg[0].latitude)*Math.PI/180,
                  (game.longitudeDeg-arg[0].longitude)*Math.PI/180)*arg[1] < arg[2]""",
                          [target, radius_m, range_m], timeout=14000)
            except playwright.TimeoutError:
                if attempt == 2:
                    print(f"P23_TRAVEL_STATE {position()}", flush=True)
                    raise
            else:
                break
            finally:
                page.keyboard.up("KeyW")
        page.wait_for_timeout(330)
    speed.select_option("1")
    speed.evaluate("(control) => control.blur()")
    print(f"P23_LEG {target_key} {remaining:.1f} m", flush=True)
    return remaining



@pytest.mark.browser
def test_p23_chromium_completes_chapter_and_resumes(tmp_path):
    run = _three_star_trajectory(tmp_path)
    archive = tmp_path / "integrated_environments" / run.name
    config = integrated_config()
    manifest = run_integrated_environment_archive(run, archive, config, end_t_s=43200.0)
    screenshots = os.environ.get("THREEBODY_P23_SCREENSHOT_DIR")
    with _live_server(tmp_path) as base, sync_playwright() as api:
        browser = api.chromium.launch(
            executable_path=os.environ.get("THREEBODY_TEST_CHROMIUM"), headless=True,
        )
        page = browser.new_page(viewport={"width":1280,"height":800}, accept_downloads=True)
        errors: list[str] = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("console", lambda message: errors.append(message.text)
                if message.type == "error" else None)

        def enter():
            page.locator("#runs option").wait_for(state="attached")
            assert page.locator("#runs").input_value() == run.name
            page.locator("#enter").click()
            wait_game(page, "game.pendingTiles === 0 && game.webGlVersion === 2")

        def shot(name):
            if screenshots:
                target = Path(screenshots)
                target.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=target / f"p23-{name}.png")

        def action(name):
            page.locator("#quest-action").get_by_role("button", name=name, exact=True).click()

        def scan(count):
            page.keyboard.press("KeyE")
            wait_game(page, "game.expedition.activeScan")
            if count == 2:
                shot("mineral-scan")
            wait_game(page, "game.scans === arg && !game.expedition.activeScan", count)

        page.goto(base + "/game/", wait_until="domcontentloaded")
        enter()
        day = seek(page, 0)
        assert day["result_sha256"] == manifest["result_sha256"]
        assert all(star["display_disk"] for star in day["atmospheric_optics_v3"]["stars"])
        shot("landing")
        action("接取 着陆确认")
        page.keyboard.press("Tab")
        page.get_by_role("heading", name="探索扫描器").wait_for()
        page.keyboard.press("Escape")
        scan(1)
        action("领取 着陆确认 奖励")
        page.locator("#map-canvas").click(position={"x":150,"y":80})
        wait_game(page, "game.expedition.target?.key === 'landing-beacon'")
        action("取消导航")
        action("接取 初次勘察")
        page.get_by_role("button", name="任务区域", exact=True).click()
        shot("navigation")

        distances = []
        for count, objective in enumerate(("mineral", "landform", "relic"), 2):
            distances.append(walk_to_objective(page, objective, config.planet_radius_m))
            scan(count)
        assert all(distance > 20 for distance in distances)
        exp_after_scan = page.evaluate("window.__P1_DIAGNOSTICS__.expedition.progress.exp")
        page.keyboard.press("KeyE")
        wait_game(page, "game.scans === 4 && game.expedition.progress.exp === arg", exp_after_scan)
        action("领取 初次勘察 奖励")
        action("接取 三恒星观察")
        walk_to_objective(page, "sky", config.planet_radius_m)
        night = seek(page, 43200)
        assert not any(star["display_disk"] for star in night["atmospheric_optics_v3"]["stars"])
        scan(5)
        action("保存观测报告")
        panel = page.locator("#expedition-panel")
        panel.get_by_role("button", name="环境", exact=True).click()
        panel.get_by_text("此次归档时刻没有可见星盘，已记录遮挡。", exact=True).wait_for()
        shot("sky-report")
        panel.get_by_role("button", name="确认并保存观测报告", exact=True).click()
        page.keyboard.press("Escape")
        action("领取 三恒星观察 奖励")
        action("接取 勘察报告")
        walk_to_objective(page, "landing-beacon", config.planet_radius_m)
        page.keyboard.press("KeyE")
        action("确认章节报告")
        panel.get_by_role("button", name="确认第一章勘察报告", exact=True).click()
        page.keyboard.press("Escape")
        action("领取 勘察报告 奖励")
        panel.get_by_text("章节完成", exact=False).wait_for()
        panel.get_by_role("button", name="任务", exact=True).click()
        shot("chapter-complete")
        snapshot = page.evaluate("window.__P1_DIAGNOSTICS__.expedition")
        assert snapshot["status"] == ["REWARDED"] * 4 + ["AVAILABLE"]
        assert snapshot["models"] <= 8
        assert snapshot["progress"]["exp"] >= 420

        with page.expect_download() as downloaded:
            panel.get_by_role("button", name="导出存档", exact=True).click()
        backup = tmp_path / "backup.json"
        downloaded.value.save_as(backup)
        payload = json.loads(backup.read_text(encoding="utf-8"))["save"]
        assert payload["schema"] == "p23-game-save-v1"
        assert payload["identity"]["environmentHash"] == manifest["result_sha256"]
        assert len(payload["progress"]["scanned"]) == 5
        assert len(payload["progress"]["claimed"]) == 8
        assert all(record["archived"] for record in payload["campaign"]["records"])

        # Travelling to the opposite side unloads local meshes but preserves chapter state.
        page.keyboard.press("Escape")
        page.get_by_role("button", name="附近详情", exact=True).click()
        page.get_by_role("button", name="全局地图", exact=True).click()
        teleport(page, 42, 90)
        wait_game(page, "game.expedition.models === 0 && game.scans === 5")
        page.reload(wait_until="domcontentloaded")
        enter()
        wait_game(page, "game.scans === 5 && game.expedition.status[3] === 'REWARDED'")
        restored = page.evaluate("window.__P1_DIAGNOSTICS__.expedition.progress")
        assert restored == snapshot["progress"]

        page.keyboard.press("KeyJ")
        invalid = tmp_path / "invalid.json"
        content = backup.read_text(encoding="utf-8").replace(manifest["result_sha256"], "b" * 64)
        invalid.write_text(content, encoding="utf-8")
        panel.locator('input[type="file"]').set_input_files(invalid)
        page.locator("#expedition-notice").filter(has_text="存档无效").wait_for()
        panel.get_by_role("button", name="重新开始本章…", exact=True).click()
        panel.get_by_role("button", name="确认重新开始", exact=True).click()
        wait_game(page, "game.scans === 0 && game.expedition.status[0] === 'AVAILABLE'")
        page.keyboard.press("KeyJ")
        panel.locator('input[type="file"]').set_input_files(backup)
        wait_game(page, "game.scans === 5 && game.expedition.status[3] === 'REWARDED'")
        assert not errors
        print("P23_CHAPTER=" + json.dumps({"walkLegsM":distances,"progress":snapshot["progress"]}))
        browser.close()
