from __future__ import annotations

import os
import time
from pathlib import Path
from urllib.parse import urlencode

import pytest
from test_m5b_browser import _live_server, sync_playwright
from test_m5b_readonly_web import _request, _server

from threebody.web import world_catalog
from threebody.web.world_creation import DraftRequest, draft_world
from threebody.web.world_definition import freeze_definition

DRAFT = {"world_id": "p233-test", "name": "联动世界", "seed": 20261117, "mode": "quick"}


def test_draft_and_hashes_are_reproducible():
    request = DraftRequest.model_validate(DRAFT)
    a = draft_world(request)
    b = draft_world(request)
    assert a == b
    replacement = a.model_copy(update={"name": "另一个名称"})
    assert freeze_definition(a).initial_state_sha256 == freeze_definition(
        replacement
    ).initial_state_sha256
    assert freeze_definition(a).revision_id != freeze_definition(replacement).revision_id


def wait_ready(base, run_id):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        status, _, row = _request(f"{base}/api/v1/worlds/{run_id}/readiness")
        assert status == 200
        if row["can_enter_game"]:
            return row
        if row["state"] in {"FAILED", "INCOMPATIBLE"}:
            pytest.fail(str(row))
        time.sleep(.1)
    pytest.fail(f"world did not become ready: {row}")


def create(base):
    code, _, draft = _request(base + "/api/v1/worlds/draft", method="POST", payload=DRAFT)
    assert code == 200, draft
    code, _, created = _request(base + "/api/v1/worlds/definitions", method="POST", payload=draft)
    assert code == 202, created
    return draft, created["definition"]


def test_created_world_is_readable_in_both_clients_and_bad_manifest_is_isolated(
    tmp_path, monkeypatch,
):
    bad = tmp_path / "bad-world"
    bad.mkdir()
    (bad / "long_run_manifest.json").write_text("{")
    with _server(tmp_path) as base:
        draft, definition = create(base)
        run = definition["run_id"]
        ready = wait_ready(base, run)
        assert ready["initial_state_sha256"] == definition["initial_state_sha256"]
        assert ready["world_config_sha256"] == definition["config_sha256"]
        code, _, duplicate = _request(
            base + "/api/v1/worlds/definitions", method="POST", payload=draft
        )
        assert code == 202
        assert duplicate["definition"]["run_id"] == run
        code, _, catalog = _request(base + "/api/v1/worlds/catalog")
        assert code == 200
        assert [(w["run_id"], w["state"]) for w in catalog["worlds"]] == [
            ("bad-world", "INCOMPATIBLE"), (run, "GAME_READY"),
        ]
        context = {"t_s": 20.125, "latitude_deg": 12, "longitude_deg": 24, "observer_height_m": 2}
        code, _, observed = _request(base + f"/api/v1/worlds/{run}/observe?" + urlencode(context))
        assert code == 200, observed
        code, _, game = _request(base + f"/api/v1/game/worlds/{run}/scenario?t_s=20.125")
        assert code == 200, game
        env_query = urlencode({**context, "view_elevation_deg": 0, "view_azimuth_deg": 0})
        code, _, game_point = _request(base + f"/api/v1/environment/{run}/point?" + env_query)
        assert code == 200, game_point
        assert observed["environment"] == game_point
        assert game["observation_t_s"] == 20.125
        assert game["scenario_anchor_t_s"] == 20
        assert game["terrain_contract_sha256"] == observed["scenario"]["terrain_contract_sha256"]
        assert game["integrated_environment_result_sha256"] == game_point["result_sha256"]

        stamp = world_catalog._archive_stamp
        generation = 0

        def publishing(*paths):
            nonlocal generation
            generation += 1
            return (*stamp(*paths), generation)

        with monkeypatch.context() as during_publish:
            during_publish.setattr(world_catalog, "_archive_stamp", publishing)
            code, _, changing = _request(base + f"/api/v1/worlds/{run}/readiness")
            assert code == 200
            assert changing["state"] == "VALIDATING"
            assert not changing["can_enter_game"]

    with _server(tmp_path) as base:
        assert wait_ready(base, run)["environment_result_sha256"] == ready[
            "environment_result_sha256"
        ]


@pytest.mark.browser
def test_formal_creation_and_observation_round_trip(tmp_path):
    screenshots = os.environ.get("THREEBODY_P233_SCREENSHOTS")
    with _live_server(tmp_path) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.goto(base + "/#/worlds")
        page.locator("#formal-wizard > summary").click()
        page.locator("#formal-id").fill(DRAFT["world_id"])
        page.locator("#formal-draft").click()
        page.locator("#formal-submit").click()
        page.wait_for_function(
            "() => document.querySelector('#world-readiness')"
            ".textContent.includes('GAME_READY')",
            timeout=35000,
        )
        if screenshots:
            directory = Path(screenshots)
            directory.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=directory / "formal-ready.png")
        page.locator("#catalog-surface").click()
        page.locator("#surface-lat").fill("1.25")
        page.locator("#surface-lon").fill("2.75")
        page.locator("#surface-time").fill("20.125")
        page.locator("#formal-observer button[type=submit]").click()
        page.wait_for_function(
            "() => document.querySelector('#formal-observe-data')"
            ".textContent.includes('1.25°')",
        )
        page.locator("#observe-in-game").click()
        page.locator("#enter").click()
        page.wait_for_function("() => window.__P1_GAME_READY__", timeout=35000)
        position = page.evaluate("() => window.__P1_DIAGNOSTICS__")
        assert position["latitudeDeg"] == 1.25
        assert position["longitudeDeg"] == 2.75
        assert page.locator("#time").input_value() == "20.125"
        page.keyboard.press("KeyE")
        page.keyboard.press("KeyN")
        assert page.evaluate("() => Object.keys(localStorage).length") == 0
        if screenshots:
            page.screenshot(path=directory / "game-observation.png")
        page.locator("#science-link").click()
        page.wait_for_function(
            "() => document.querySelector('#formal-observe-data')"
            ".textContent.includes('1.25°')",
        )
        assert page.locator("#surface-time").input_value() == "20.125"
        browser.close()


def test_environment_revision_reuses_the_verified_orbit(tmp_path):
    with _server(tmp_path) as base:
        _, parent = create(base)
        run = parent["run_id"]
        old = wait_ready(base, run)
        initial_manifest = tmp_path / run / "long_run_manifest.json"
        archived = initial_manifest.read_bytes()
        code, _, response = _request(
            base + f"/api/v1/worlds/{run}/revise-surface", method="POST",
            payload={"t_s": 20, "relief_m": 5000, "seed": 42, "surface_water_kg": 0},
        )
        assert code == 202, response
        revision = response["run_id"]
        assert revision != run
        changed = wait_ready(base, revision)
        assert changed["orbit_run_id"] == run
        assert changed["initial_state_sha256"] == old["initial_state_sha256"]
        assert changed["environment_result_sha256"] != old["environment_result_sha256"]
        assert changed["terrain_contract_sha256"] != old["terrain_contract_sha256"]
        assert initial_manifest.read_bytes() == archived
        assert not (tmp_path / revision).exists()
        code, _, game = _request(base + f"/api/v1/game/worlds/{revision}/scenario?t_s=20")
        assert code == 200, game
        assert game["run_id"] == revision
        assert game["parameters"]["relief_m"] == 5000
        code, _, body = _request(base + f"/api/v1/runs/{revision}/bodies")
        assert code == 200, body
        assert body["initial_state_sha256"] == old["initial_state_sha256"]


def test_legacy_orbit_enters_catalog_before_environment_recovery(tmp_path):
    from threebody.physics.longrun.runner import start_long_run

    draft = draft_world(DraftRequest.model_validate(DRAFT))
    run = "legacy-just-orbit"
    start_long_run(draft.initial_state, draft.simulation, tmp_path / run, run_id=run)
    archived = (tmp_path / run / "long_run_manifest.json").read_bytes()
    with _server(tmp_path) as base:
        _, _, catalog = _request(base + "/api/v1/worlds/catalog")
        entry, = catalog["worlds"]
        assert not entry["can_enter_game"]
        assert entry["state"] == "ORBIT_READY"
        assert entry["next_action"] == "analyze"
        code, _, recovery = _request(
            base + f"/api/v1/worlds/{run}/recover", method="POST", payload={},
        )
        assert code == 202, recovery
        assert wait_ready(base, run)["legacy"]
    assert (tmp_path / run / "long_run_manifest.json").read_bytes() == archived
