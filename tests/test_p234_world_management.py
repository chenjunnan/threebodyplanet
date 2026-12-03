from __future__ import annotations

import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from test_m5b_readonly_web import _request, _server
from test_p233_world_integration import DRAFT, create, wait_ready

from threebody.physics.longrun.runner import start_long_run
from threebody.web import world_deletion
from threebody.web.world_creation import DraftRequest, draft_world
from threebody.web.world_definition import freeze_definition, save_definition
from threebody.web.worldsets import simulation_settings


def frozen(root, name):
    definition = freeze_definition(draft_world(DraftRequest.model_validate({
        **DRAFT, "world_id": name, "name": name,
    })))
    save_definition(root, definition)
    return definition


def post(base, run, action, data=None):
    return _request(f"{base}/api/v1/worlds/{run}/{action}", method="POST", payload=data or {})


def preview(base, run):
    status, _, result = _request(f"{base}/api/v1/worlds/{run}/deletion-preview")
    assert status == 200, result
    return result


def confirmation(run, plan, scope="archives"):
    return {"scope": scope, "confirmation": run, "preview_token": plan["preview_token"]}


def test_hide_restore_archive_purge_and_browsing_scope(tmp_path):
    draft = frozen(tmp_path, "unstarted")
    run = draft.run_id
    with _server(tmp_path) as base:
        plan = preview(base, run)
        assert plan["components"][0]["path"] == f"world_definitions/{run}.json"
        assert post(base, run, "delete", confirmation(run, plan, "hide"))[0] == 200
        assert (tmp_path / "world_definitions" / f"{run}.json").is_file()
        assert post(base, run, "recover")[0] == 422
        assert _request(base + "/api/v1/worlds/catalog")[2]["worlds"] == []
        assert _request(base + "/api/v1/worlds/trash")[2]["worlds"][0]["run_id"] == run
        assert post(base, run, "restore")[0] == 200
        plan = preview(base, run)
        malformed = {**confirmation(run, plan), "confirmation": "wrong"}
        assert post(base, run, "delete", malformed)[0] == 422
        assert post(base, run, "delete", confirmation(run, plan))[0] == 200
        assert post(base, run, "delete", confirmation(run, plan))[0] == 200
        assert not (tmp_path / "world_definitions" / f"{run}.json").exists()
        assert post(base, run, "purge")[0] == 422
        assert post(base, run, "purge", {"confirmation": f"永久删除 {run}"})[0] == 200
        assert post(base, run, "restore")[0] == 422
        assert not _request(base + "/api/v1/worlds/trash")[2]["worlds"]


def test_archive_delete_preserves_dependencies_and_restores_source_hashes(tmp_path):
    with _server(tmp_path) as base:
        body, draft = create(base)
        run = draft["run_id"]
        ready = wait_ready(base, run)
        status, _, child = post(base, run, "revise-surface", {
            "t_s": 0, "seed": 79, "relief_m": 13000, "surface_water_kg": 0,
        })
        assert status == 202
        child_id = child["run_id"]
        wait_ready(base, child_id)
        plan = preview(base, run)
        assert child_id in plan["dependents"] and not plan["allow_archive_delete"]
        assert post(base, run, "delete", confirmation(run, plan))[0] == 422
        stale = preview(base, child_id)
        assert post(base, child_id, "delete", confirmation(child_id, stale))[0] == 200
        assert not preview(base, run)["allow_archive_delete"]
        assert post(base, child_id, "purge", {"confirmation": f"永久删除 {child_id}"})[0] == 200
        plan = preview(base, run)
        assert plan["save_identity"]["initial_state_sha256"] == ready["initial_state_sha256"]
        archive = tmp_path / run / "long_run_manifest.json"
        original = archive.read_bytes()
        assert post(base, run, "delete", confirmation(run, plan))[0] == 200
        assert not archive.exists()
        assert post(base, run, "restore")[0] == 200
        assert archive.read_bytes() == original
        assert wait_ready(base, run)["environment_result_sha256"] == ready[
            "environment_result_sha256"
        ]
        assert body["world_id"] == draft["world_id"]


def test_delete_rechecks_busy_state_symlinks_and_transaction_resume(tmp_path, monkeypatch):
    draft = frozen(tmp_path, "migration")
    run = draft.run_id
    start_long_run(draft.initial_state, draft.simulation, tmp_path / run, run_id=run)
    busy = SimpleNamespace(status=lambda _: {"phase": "RUNNING"})
    assert not world_deletion.preview(tmp_path, run, busy)["allow_archive_delete"]
    outside = tmp_path / "unrelated"
    outside.mkdir()
    file = outside / "retained"
    file.write_text("keep")
    link = tmp_path / run / "unsafe"
    link.symlink_to(outside, target_is_directory=True)
    assert not world_deletion.preview(tmp_path, run, None)["allow_archive_delete"]
    link.unlink()
    with pytest.raises(ValueError):
        world_deletion.preview(tmp_path, "../migration", None)
    plan = world_deletion.preview(tmp_path, run, None)
    move = os.replace
    calls = 0

    def interrupted(source, target):
        nonlocal calls
        if "payload" in Path(target).parts:
            calls += 1
            if calls == 2:
                raise OSError("interrupted")
        move(source, target)

    with monkeypatch.context() as mock:
        mock.setattr(world_deletion.os, "replace", interrupted)
        with pytest.raises(OSError, match="interrupted"):
            world_deletion.move(tmp_path, run, None, confirmation(run, plan))
    assert not (tmp_path / run).exists()
    assert world_deletion.list_trash(tmp_path)[0]["state"] == "TRASHED"
    assert world_deletion.restore(tmp_path, run)["state"] == "RESTORED"
    assert (tmp_path / run / "long_run_manifest.json").is_file()
    assert file.read_text() == "keep"


def test_legacy_checks_show_multiple_missing_dependencies(tmp_path):
    legacy=tmp_path / "environments" / "old-world"
    legacy.mkdir(parents=True)
    (legacy / "long_environment_manifest.json").write_text("{}")
    with _server(tmp_path) as base:
        status, _, row = _request(base + "/api/v1/worlds/old-world/management")
        assert status == 200, row
        assert row["has_legacy_thermal"]
        missing = {entry["code"] for entry in row["checks"] if entry["status"] == "MISSING"}
        assert {"initial", "orbit", "atmosphere", "environment"} <= missing
        staging = tmp_path / ".starting-run"
        staging.mkdir()
        (staging / "initial_state.json").write_text("{}")
        worlds = _request(base + "/api/v1/worlds/catalog")[2]["worlds"]
        assert [world["run_id"] for world in worlds] == ["old-world"]


def test_legacy_orbit_diagnoses_cadence_and_source_before_environment_backfill(tmp_path):
    legacy = tmp_path / "legacy-cadence"
    draft = draft_world(DraftRequest.model_validate(DRAFT))
    start_long_run(draft.initial_state, simulation_settings(86400, 43200), legacy,
                   run_id=legacy.name)
    with _server(tmp_path) as base:
        url = f"{base}/api/v1/worlds/{legacy.name}/management"
        code, _, row = _request(url)
        assert code == 200, row
        checks = {check["code"]: check for check in row["checks"]}
        assert row["next_action"] == "inspect"
        assert checks["cadence"]["status"] == "INCOMPATIBLE"
        assert checks["environment"]["status"] == "MISSING"
        changed = draft.initial_state.model_copy(update={"seed": draft.initial_state.seed + 1})
        (legacy / "initial_state.json").write_text(changed.model_dump_json())
        code, _, row = _request(url)
        assert code == 200, row
        assert row["state"] == "INCOMPATIBLE"
        assert any("hash mismatch" in issue for issue in row["issues"])


@pytest.mark.browser
def test_browser_manage_restore_return_and_create_without_json(tmp_path):
    from test_m5b_browser import _live_server, sync_playwright

    legacy = "legacy-playtest"
    entry = draft_world(DraftRequest.model_validate(DRAFT))
    start_long_run(entry.initial_state, entry.simulation, tmp_path / legacy, run_id=legacy)
    partial = tmp_path / "environments" / "history-c0"
    partial.mkdir(parents=True)
    (partial / "long_environment_manifest.json").write_text("{}")
    frozen(tmp_path, "throwaway")
    with _live_server(tmp_path) as base, sync_playwright() as api:
        browser = api.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 1000})
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        path = os.environ.get("THREEBODY_P234_SCREENSHOTS")

        def shot(name):
            if path:
                folder = Path(path)
                folder.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=folder / (name + ".png"), animations="disabled")

        page.goto(base)
        page.get_by_role("navigation", name="工作区导航").wait_for()
        shot("01-navigation")
        page.get_by_role("link", name="游戏世界", exact=True).click()
        page.locator('#gw-list button').first.wait_for()
        assert page.locator('#page-surface #gw-list').count() == 0
        buttons = page.locator("#gw-list button")
        assert buttons.count() == 3
        shot("02-game-worlds")
        page.locator("#gw-filter").select_option("legacy")
        shot("03-historical-list")
        buttons.filter(has_text=legacy).click()
        page.locator('[data-check="environment"]').get_by_text("缺少", exact=False).first.wait_for()
        shot("05-missing-environment")
        buttons.filter(has_text="history-c0").click()
        page.locator('[data-check="initial"]').get_by_text("缺少", exact=False).first.wait_for()
        shot("06-multiple-missing")
        buttons.filter(has_text=legacy).click()
        page.locator("#world-recover").click()
        shot("07-recovery-review")
        page.locator("#gw-confirm-task").click()
        page.get_by_text("已提交科学任务", exact=True).wait_for()
        shot("07b-recovery-submitted")
        page.locator("#catalog-game").wait_for(timeout=45000)
        shot("04-playable-world")

        with context.expect_page() as opened:
            page.locator("#catalog-game").click(modifiers=["Control"])
        game = opened.value
        game.locator("#enter").click()
        game.wait_for_function("() => window.__P1_GAME_READY__", timeout=30000)
        game.keyboard.down("KeyW")
        game.wait_for_function("() => window.__P1_DIAGNOSTICS__.speedMps > 0")
        game.keyboard.up("KeyW")
        game.keyboard.press("KeyE")
        game.wait_for_function("() => window.__P1_DIAGNOSTICS__.scans > 0", timeout=20000)
        game.locator("#science-link").click()
        game.wait_for_url("**#/game-worlds")
        game.locator("#gw-time").wait_for()
        assert float(game.locator('[name="latitude_deg"]').input_value()) != 0
        if path:
            game.screenshot(path=Path(path) / "10-game-return.png")
        game.locator("#catalog-surface").click()
        game.locator("#formal-observe-data dt").first.wait_for()
        assert game.locator("#page-surface #observe-in-game").count() == 0
        if path:
            game.screenshot(path=Path(path) / "11-science-surface.png")
        game.close()

        page.locator("#gw-filter").select_option("all")
        page.locator("#gw-list button").filter(has_text="throwaway").click()
        page.locator("#gw-delete").click()
        page.locator("#gw-dialog[open]").wait_for()
        shot("08-deletion-preview")
        page.locator("#gw-cancel").click()
        assert page.locator("#gw-list button").filter(has_text="throwaway").count() == 1
        page.locator("#gw-delete").click()
        dialog = page.locator("#gw-dialog")
        dialog.get_by_role("button", name="将世界和归档移入回收站").wait_for()
        assert dialog.locator("input, select").count() == 0
        dialog.get_by_role("button", name="将世界和归档移入回收站").click()
        page.locator("#gw-restore").wait_for()
        shot("09-trash")
        page.locator("#gw-restore").click()
        page.locator("#gw-list button").filter(has_text="throwaway").wait_for()
        page.reload()
        page.locator("#gw-detail").get_by_role("heading", name="throwaway").wait_for(timeout=10000)
        page.locator("#gw-delete").click()
        dialog.get_by_role("button", name="仅移出目录（保留归档）").click()
        page.locator("#gw-restore").wait_for()
        assert page.locator("#gw-purge").count() == 0
        page.locator("#gw-restore").click()
        page.locator("#gw-delete").click()
        dialog.get_by_role("button", name="将世界和归档移入回收站").click()
        page.locator("#gw-purge").click()
        dialog.get_by_role("button", name="确认永久删除").wait_for()
        assert dialog.locator("input").count() == 0
        dialog.get_by_role("button", name="确认永久删除").click()
        page.locator("#gw-list button").filter(has_text="throwaway").wait_for(state="detached")
        page.locator('[data-route="worlds"]').click()
        page.locator("#formal-wizard > summary").click()
        page.locator("#formal-id").fill("form-world")
        page.locator("#formal-draft").click()
        page.locator("#wf-relief").fill("17000")
        page.locator("#formal-preview").click()
        shot("12-world-form")
        page.locator("#formal-submit").click()
        page.wait_for_url("**#/game-worlds?run=form-world-r-*")
        created = page.locator('#gw-list button[aria-pressed="true"]')
        created.get_by_text("form-world-r-", exact=False).wait_for()
        assert page.locator("#gw-list button").filter(has_text=".form-world-r-").count() == 0
        assert not errors, errors
        browser.close()
