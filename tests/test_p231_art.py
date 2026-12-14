from __future__ import annotations

import hashlib
import json
import os
import struct
from pathlib import Path

import pytest
from test_m5b_browser import _live_server, sync_playwright
from test_m72_m73_integrated import integrated_config
from test_p2_gameplay import seek, teleport, wait_game
from test_p12_atmospheric_rendering import _three_star_trajectory

from threebody.physics.environment.integrated_archive import run_integrated_environment_archive

ROOT = Path(__file__).resolve().parents[1]


def test_shipping_art_manifest_glbs_and_basis_bytes():
    source = ROOT / "game/public/art"
    packaged = ROOT / "src/threebody/web/static/game/art"
    a, b = (source / "manifest.json").read_bytes(), (packaged / "manifest.json").read_bytes()
    assert a == b
    manifest = json.loads(a)
    assert manifest["version"] == "p231-art-v1"
    catalog = json.loads((ROOT / "assets/source/catalog.json").read_text())
    expected = {"astronaut", "surface-atlas"} | {
        row[0] for group in ("equipment", "stations", "structures", "rocks")
        for row in catalog[group]
    }
    assert len(manifest["assets"]) == len(expected)
    assert {item["asset_id"] for item in manifest["assets"]} == expected
    for asset in manifest["assets"]:
        assert asset["license"] == "CC0-1.0"
        levels = asset["lod_levels"]
        assert set(levels) == {"high", "medium", "low"}
        if asset["asset_type"] == "materials":
            assert len(asset["materials"]) == 11
            assert [levels[q]["size"] for q in ("high", "medium", "low")] == [2048, 1024, 512]
            entries = [
                m
                for level in levels.values()
                for files in level["maps"].values()
                for m in files.values()
            ]
        else:
            entries = list(levels.values())
        for entry in entries:
            path = entry["runtime_path"]
            data = (packaged / path).read_bytes()
            assert data == (source / path).read_bytes()
            assert hashlib.sha256(data).hexdigest() == entry["sha256"]
            if path.endswith(".glb"):
                magic, version, length = struct.unpack_from("<4sII", data)
                assert (magic, version, length) == (b"glTF", 2, len(data))
            if path.endswith(".ktx2"):
                assert data.startswith(b"\xabKTX 20\xbb\r\n\x1a\n")


def screenshot(page, name):
    folder = os.environ.get("THREEBODY_P231_SHOTS")
    if folder:
        path = Path(folder)
        path.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=path / f"{name}.png")


@pytest.mark.browser
def test_p231_webgl2_preview_unloads_models_and_animates_authored_sockets():
    with _live_server() as base, sync_playwright() as api:
        browser = api.chromium.launch(
            executable_path=os.environ.get("THREEBODY_TEST_CHROMIUM"),
            headless=True,
        )
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.on(
            "console", lambda event: errors.append(event.text) if event.type == "error" else None
        )
        page.goto(base + "/game/?mode=art-preview", wait_until="domcontentloaded")
        page.wait_for_function("() => window.__P231_PREVIEW__?.selected === 'scanner'")
        assert page.evaluate("() => window.__P231_PREVIEW__.webGlVersion") == 2
        motion = page.locator("#art-motion")
        power = page.locator("#art-power")
        motion.check()
        page.wait_for_function("() => window.__P231_PREVIEW__.animationFrame > 4")
        assert "socket_grip" in page.evaluate("() => window.__P231_PREVIEW__.sockets")
        screenshot(page, "scanner-close")
        power.uncheck()
        page.wait_for_function("() => !window.__P231_PREVIEW__.animating")
        power.check()

        def choose(asset):
            page.locator("#art-asset").select_option(asset)
            page.wait_for_function("a => window.__P231_PREVIEW__.selected === a", arg=asset)

        for name in [
            "geology",
            "observatory",
            "probe",
            "energy-station",
            "shelter",
            "life-support",
            "wrist",
            "rock",
            "ice",
            "scene-canyon",
            "scene-camp",
        ]:
            kind = "material-" + name if name in {"rock", "ice"} else name
            choose(kind)
            if name in {"rock", "ice"}:
                assert page.evaluate("() => window.__P231_PREVIEW__.surface.format") == "ktx2-basis"
            screenshot(page, name)
        choose("landing-beacon")
        page.locator("#art-light").select_option("night")
        screenshot(page, "night-device")
        choose("scanner")
        page.locator("#art-quality").select_option("low")
        page.wait_for_function("() => !window.__P231_PREVIEW__.animating")
        assert page.evaluate("() => window.__P231_PREVIEW__.activeAssets") <= 1
        assert page.evaluate("() => window.__P231_PREVIEW__.cachedModels") <= 18
        assert not errors
        browser.close()


@pytest.mark.browser
def test_p231_archived_surface_decoration_mounts_and_optional_fallback(tmp_path):
    run = _three_star_trajectory(tmp_path)
    directory = tmp_path / "integrated_environments" / run.name
    manifest = run_integrated_environment_archive(
        run, directory, integrated_config(), end_t_s=43200.0
    )
    with _live_server(tmp_path) as base, sync_playwright() as api:
        browser = api.chromium.launch(
            executable_path=os.environ.get("THREEBODY_TEST_CHROMIUM"),
            headless=True,
        )
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.on(
            "console", lambda event: errors.append(event.text) if event.type == "error" else None
        )
        page.goto(base + "/game/", wait_until="domcontentloaded")
        page.locator("#runs option").wait_for(state="attached")
        page.locator("#enter").click()
        wait_game(
            page, "game.art.surface.format === 'ktx2-basis' && game.art.landscape.instances > 0"
        )
        wait_game(page, "game.art.suit.tier === 'medium' && game.art.surface.normalDetail")
        wait_game(page, "game.art.devices.loaded.includes('landing-beacon')")
        wait_game(page, "game.art.equipment.slots.some(x=>x.id==='life-support')")
        assert seek(page, 0)["result_sha256"] == manifest["result_sha256"]
        wait_game(
            page, "game.pendingTiles === 0 && game.art.equipment.slots.some(x=>x.id==='scanner')"
        )
        page.keyboard.press("KeyH")
        screenshot(page, "triple-wasteland")
        page.keyboard.press("KeyH")
        page.keyboard.press("KeyV")
        wait_game(page, "game.firstPerson")
        page.keyboard.press("KeyE")
        handle = page.wait_for_function("""() => {
            const art=window.__P1_DIAGNOSTICS__?.art;
            return art?.devices.animated===1 && art.equipment.scannerOnHand &&
                art.suit.clip==='scan' && art.suit.viewArms && art.suit.hands[1][2]>.36 &&
                art.equipment;
        }""")
        hand = handle.json_value()
        assert hand["handErrorM"] < 0.002
        assert {"socket_hand_r", "socket_back", "socket_wrist"}.issubset(hand["sockets"])
        if os.environ.get("THREEBODY_P231_SHOTS"):
            page.wait_for_function(
                "() => document.querySelector('#expedition-hud progress').value > .22"
            )
        screenshot(page, "live-scan")
        wait_game(page, "game.scans === 1")
        page.keyboard.press("Tab")
        wait_game(page, "game.art.suit.clip==='terminal' && game.art.suit.viewArms "
                  "&& game.art.suit.wrist[2]>.36")
        page.keyboard.press("Escape")
        wait_game(page, "!game.art.suit.viewArms")
        page.keyboard.press("KeyV")
        wait_game(page, "!game.firstPerson")
        hand_choice = page.locator("#hand-art")
        hand_choice.select_option("lamp")
        wait_game(page, "game.art.equipment.slots.some(x=>x.id==='lamp'&&x.slot==='BELT')")
        hand_choice.select_option("none")
        wait_game(page, "!game.art.equipment.slots.some(x=>x.slot==='BELT')")
        hand_choice.select_option("scanner")
        wait_game(page, "game.art.equipment.slots.some(x=>x.id==='scanner')")

        hand_choice.evaluate("node => node.blur()")
        # Track both skinned ankles relative to the hips, independent of player translation.
        legs = "game.art.suit.feet"
        separation = f"({legs}[0][2] - {legs}[1][2])"
        hands = "(game.art.suit.hands[0][2] - game.art.suit.hands[1][2])"
        page.keyboard.down("KeyW")
        wait_game(page, f"game.art.suit.clip==='walk' && {hands}>.10")
        wait_game(page, f"game.art.suit.clip==='walk' && {hands}<-.10")
        wait_game(page, f"game.art.suit.clip==='walk' && {separation}>.16")
        wait_game(page, f"game.art.suit.clip==='walk' && {separation}<-.16")
        screenshot(page, "suit-walking")
        page.keyboard.up("KeyW")
        wait_game(page, "game.movement==='Idle'")
        page.keyboard.press("Space")
        both_legs_below_hips = f"{legs}.every(foot => foot && foot[1] < -.40)"
        wait_game(page, f"game.art.suit.clip==='jump' && game.feetM>.25 && {both_legs_below_hips}")
        wait_game(page, f"game.art.suit.clip==='air' && {both_legs_below_hips}")
        screenshot(page, "suit-airborne")
        wait_game(page, f"game.movement==='Idle' && {both_legs_below_hips}")
        teleport(page, 42, 90)
        wait_game(page, "game.art.devices.loaded.length === 0 && game.scans === 1")
        for value, tier, detail in [("2", "low", "false"), ("1", "high", "true"),
                                    ("1.5", "medium", "true")]:
            page.locator("#graphics-quality").select_option(value)
            wait_game(page, f"game.art.surface.quality === '{tier}' && "
                      f"game.art.surface.normalDetail === {detail} && "
                      f"game.art.suit.tier === '{tier}' && game.pendingTiles === 0",
                      timeout=45000)
        assert not errors
        page.close()

        fallback = browser.new_page(viewport={"width": 1100, "height": 700})
        fallback.route("**/landing-beacon-medium.glb", lambda route: route.abort())
        fallback.route("**/astronaut-medium.glb", lambda route: route.abort())
        fallback.goto(base + "/game/?mode=optics-reference", wait_until="domcontentloaded")
        fallback.locator("#runs option").wait_for(state="attached")
        fallback.locator("#enter").click()
        wait_game(
            fallback, "game.art.assets.failed > 0 && game.art.reference && game.art.haze === 0"
        )
        wait_game(fallback, "game.art.suit.tier === 'fallback'")
        fallback.keyboard.press("KeyE")
        wait_game(fallback, "game.scans === 1")
        browser.close()
