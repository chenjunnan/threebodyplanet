"""Structured diagnostics and verified field origins for world management."""
from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

from threebody.errors import ConfigError
from threebody.physics.environment.integrated_models import IntegratedEnvironmentConfig
from threebody.physics.longrun.archive import load_run_manifest, load_run_settings
from threebody.web.pipeline import integrated_environment_config_from_run
from threebody.web.world_catalog import readiness, world_paths
from threebody.web.world_definition import G, load_definition
from threebody.web.world_visibility import safe_path
from threebody.world.models import WorldInitialState


def _capture(read, errors: dict, key: str):
    try:
        return read()
    except (ConfigError, AttributeError, OSError, ValueError, TypeError, KeyError) as exc:
        errors[key] = str(exc)
        return None


def details(root: Path, run_id: str, jobs) -> dict:
    row = readiness(root, run_id, jobs)
    errors: dict[str, str] = {}
    checks = []

    def add(code, label, status, message, *, action=None, required=True):
        checks.append({
            "code": code, "label": label, "status": status, "message": message,
            "requiredForGame": required, "suggestedAction": action,
            "recoverable": action is not None,
        })

    source, derived = world_paths(root, run_id)
    definition = _capture(lambda: load_definition(root, run_id), errors, "definition")
    initial_path = source / "initial_state.json"
    manifest_path = source / "long_run_manifest.json"
    environment_path = derived / "integrated_environment_manifest.json"
    config_path = derived / "resolved_config.json"
    initial = definition.initial_state if definition else None
    if initial_path.is_file():
        relative = (source.name, initial_path.name)
        initial = _capture(
            lambda: WorldInitialState.model_validate_json(
                safe_path(root, relative).read_text(encoding="utf-8"), strict=True,
            ), errors, "initial",
        )
    orbit = (_capture(lambda: load_run_manifest(source), errors, "orbit")
             if manifest_path.is_file() else None)
    settings = (_capture(lambda: load_run_settings(source), errors, "settings") if orbit else None)
    environment = (_capture(lambda: json.loads(
        safe_path(root, ("integrated_environments", run_id, environment_path.name))
        .read_text(encoding="utf-8"),
    ), errors, "environment") if environment_path.is_file() else None)
    if environment is not None and not isinstance(environment, dict):
        errors["environment"] = "环境归档清单不是 JSON 对象"
        environment = None
    config = definition.environment if definition else None
    if config_path.is_file():
        config = _capture(
            lambda: IntegratedEnvironmentConfig.model_validate_json(
                safe_path(root, ("integrated_environments", run_id, config_path.name))
                .read_text(encoding="utf-8"), strict=True,
            ), errors, "config",
        )
    pending = row["state"].endswith(("_RUNNING", "_QUEUED")) or row["state"] == "VALIDATING"
    ready = row["can_enter_game"]
    bodies = initial.bodies if initial else ()
    planet = next((body for body in bodies if body.id == "planet-1"), None)
    prior = planet.properties.get("atmosphere_hypothesis") if planet else None
    status = "RUNNING" if pending else "PENDING_VALIDATION"
    add("definition", "世界定义", "INCOMPATIBLE" if "definition" in errors
        else "READY" if definition else "NOT_APPLICABLE",
        errors.get("definition", "已冻结版本" if definition else "历史归档使用已有初态"),
        required=not row["legacy"])
    add("initial", "四体初态", "FAILED" if "initial" in errors
        else "READY" if initial else "MISSING",
        errors.get("initial", "已有四体初态" if initial else "缺少可读取的四体初态"),
        action="import_initial" if initial is None else None)
    orbit_status = "FAILED" if "orbit" in errors else "READY" if orbit else (
        "RUNNING" if pending else "MISSING"
    )
    add("orbit", "M5A 轨道归档", orbit_status,
        errors.get("orbit", f"M5A {orbit.task.status}" if orbit else "尚无 M5A 轨道清单"),
        action="start" if row["next_action"] == "start" else None)
    task = row.get("job") or {}
    task_state = task.get("phase") or (orbit.task.status if orbit else row["state"])
    if orbit and orbit.task.status == "COLLISION":
        add("task", "科学任务", "NOT_APPLICABLE", "碰撞提前终止，仅可查看已计算轨道")
    else:
        task_status = "READY" if ready or orbit and orbit.task.status == "COMPLETED" else status
        if task_state in {"FAILED", "CANCELLED"}:
            task_status = "FAILED"
        add("task", "科学任务", task_status, task.get("error") or str(task_state),
            action=row["next_action"] if row["next_action"] in {"resume", "analyze"} else None)
    add("atmosphere", "初始大气", "READY" if config or prior else "MISSING",
        "归档配置" if config else "初态先验" if prior else "需提供显式大气参数",
        action="import_environment_config" if not config and not prior else None)
    add("environment_config", "集成环境配置",
        "FAILED" if "config" in errors else "READY" if config else (
            "PENDING_VALIDATION" if prior else "MISSING"
        ), errors.get("config", "已有配置" if config else "补算时从先验或显式配置生成"))
    cadence = settings.time.output_interval_s if settings else None
    cadence_config = config
    if cadence_config is None and prior and orbit:
        cadence_config = _capture(
            lambda: integrated_environment_config_from_run(source, orbit.initial_state_sha256),
            errors, "cadence_prior",
        )
    incompatible = (cadence is not None and cadence_config is not None
                    and cadence > cadence_config.max_orbit_sample_interval_s)
    add("cadence", "轨道采样兼容性", "INCOMPATIBLE" if incompatible
        else "READY" if ready or cadence is not None and cadence_config else status,
        "采样间隔大于环境配置允许的上限" if incompatible else (
            f"轨道输出间隔 {cadence:g} s" if cadence is not None else "等待读取轨道采样方案"
        ), action="inspect" if incompatible else None)
    task_issues = task.get("analysis_error") or row["issues"]
    add("environment", "M7.2/M7.3 环境归档",
        "FAILED" if "environment" in errors else "READY" if ready else (
            "RUNNING" if pending else "PENDING_VALIDATION" if environment else "MISSING"
        ), errors.get("environment", "已有通过验证的环境" if ready else
                       str(task_issues or "缺少已完成的环境结果")),
        action=row["next_action"] if not ready else None)
    for code, label, message in (
        ("identity", "初态及环境来源", "归档哈希和来源一致"),
        ("quality", "环境数据质量", (environment or {}).get("fidelity_mode") or "环境已验证"),
        ("terrain", "地形契约", "正式地形契约通过"),
        ("coverage", "轨道与环境共同覆盖", "具有已验证的可玩时间范围"),
        ("scenario", "Game 场景初始化", "场景构建通过"),
        ("optics", "运行时光学查询", "使用归档、气体和恒星数据查询 P1.2"),
    ):
        add(code, label, "READY" if ready else (
            "INCOMPATIBLE" if code == "identity" and row["state"] == "INCOMPATIBLE" else status
        ), message if ready else "等待完成验证")
    if config and config.atmosphere.column_mass_kg_m2 == 0:
        add("vacuum_weather", "真空天气", "NOT_APPLICABLE", "真空先验不要求云雨",
            required=False)
    origin = (manifest_path if manifest_path.is_file()
              else root / "world_definitions" / f"{run_id}.json")
    modified = (
        datetime.fromtimestamp(origin.stat().st_mtime, UTC).isoformat()
        if origin.is_file() else None
    )
    seed = definition.environment.world_seed if definition else (initial.seed if initial else None)
    return {
        **row, "checks": checks, "archive_modified_at": modified,
        "seed": seed,
        "planet": {"mass_kg": planet.mass_kg, "radius_m": planet.radius_m,
                   "gravity_m_s2": G * planet.mass_kg / planet.radius_m**2}
        if planet and planet.radius_m > 0 else None,
        "terrain": definition.terrain.model_dump() if definition else None,
        "environment_config": config.model_dump(mode="json") if config else None,
        "has_legacy_thermal": safe_path(root, ("environments", run_id)).is_dir(),
        "orbit_coverage_s": [settings.time.start_time_s, orbit.task.simulation_time_s]
        if settings and orbit else None,
        "environment_coverage_s": environment.get("coverage_s") if environment else None,
        "environment_prior": prior,
    }
