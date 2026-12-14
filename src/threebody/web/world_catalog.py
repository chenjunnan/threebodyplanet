"""Read-only world readiness and the verified archive adapter used by both clients."""
from __future__ import annotations

import json
import math
import os
from bisect import bisect_right
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

from threebody.common.json import sha256_json
from threebody.errors import ConfigError
from threebody.physics.environment.integrated_archive import IntegratedEnvironmentArchiveReader
from threebody.physics.longrun.archive import load_run_manifest, load_run_settings
from threebody.web.closed_water_basin import closed_water_surface
from threebody.web.geology_contract import TERRAIN_MODELS, frozen_morphology
from threebody.web.integrated_environment_science import query_integrated_environment_point
from threebody.web.pipeline import integrated_environment_config_from_run
from threebody.web.planet_scenarios import PlanetScenario, build_scenario
from threebody.web.world_definition import (
    DEFINITIONS,
    WorldDefinition,
    load_definition,
)
from threebody.web.world_visibility import RESERVED, RUN_ID, check_run_id, trash_record

RUN_MARKERS = ("long_run_manifest.json", "initial_state.json", "simulation_manifest.json")


class ArchiveChanging(ConfigError):
    """An atomic publication progressed while a consumer was verifying it."""


def world_paths(root: Path, run_id: str) -> tuple[Path, Path]:
    check_run_id(run_id)
    definition = load_definition(root, run_id)
    orbit_id = (definition.orbit_source_run_id if definition else None) or run_id
    source, container = root / orbit_id, root / "integrated_environments"
    derived = container / run_id
    if any(path.is_symlink() for path in (source, container, derived)):
        raise ConfigError("world archive may not be a symlink")
    return source, derived


def _archive_stamp(source: Path, derived: Path) -> tuple:
    paths = []
    for root in (source, derived):
        for dirpath, dirs, files in os.walk(root, followlinks=False):
            relative = Path(dirpath).relative_to(root)
            if not relative.parts:
                dirs[:] = [name for name in dirs if name == "segments"]
            for name in sorted([*dirs, *files]):
                path = Path(dirpath) / name
                if path.is_symlink():
                    raise ConfigError("scientific archive contains a symlink")
                stat = path.stat()
                paths.append((
                    str(path), stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns,
                ))
            dirs.sort()
    return tuple(paths)


@lru_cache(maxsize=8)
def _verified_archive(
    source: Path, derived: Path, stamp: tuple,
) -> IntegratedEnvironmentArchiveReader:
    reader = IntegratedEnvironmentArchiveReader(derived, source)
    if (reader.manifest.get("schema_version"), reader.manifest.get("model_id")) != (
        "1.0.0", "integrated_environment_v1",
    ):
        raise ConfigError("unsupported integrated environment version")
    if _archive_stamp(source, derived) != stamp:
        raise ArchiveChanging("world archive changed during verification")
    return reader


def world_archive(root: Path, run_id: str) -> IntegratedEnvironmentArchiveReader:
    source, derived = world_paths(root, run_id)
    return _verified_archive(source, derived, _archive_stamp(source, derived))


def _verified_interval(reader: IntegratedEnvironmentArchiveReader) -> tuple[float, float]:
    start, finish = reader.forcing.coverage_s
    lower, upper = reader.manifest["coverage_s"]
    start, finish = max(start, lower), min(finish, upper)
    if not math.isfinite(start) or not math.isfinite(finish) or start >= finish:
        raise ConfigError("orbit and environment have no positive shared coverage")
    return start, finish


def scenario_parameters(
    reader: IntegratedEnvironmentArchiveReader, definition: WorldDefinition | None,
    t_s: float, latitude_deg: float = 0., longitude_deg: float = 0.,
    observer_height_m: float = 2.,
) -> PlanetScenario:
    config = reader.config
    area = 4 * math.pi * config.planet_radius_m**2
    gases = {f"{key}_mole_fraction": value
             for key, value in config.atmosphere.mole_fractions.items() if key != "nitrogen"}
    terrain = definition.terrain.model_dump(exclude={"model"}) if definition else {}
    return PlanetScenario(
        t_s=t_s, seed=config.world_seed, albedo=config.bond_albedo,
        emissivity=config.emissivity,
        atmosphere_mass_kg=config.atmosphere.column_mass_kg_m2 * area,
        molar_mass_kg_mol=config.atmosphere.mean_molar_mass_kg_mol,
        surface_water_kg=(config.initial_surface_liquid_water_kg_m2
                          + config.initial_surface_ice_kg_m2) * area,
        rotation_rate_rad_s=config.rotation_rate_rad_s, rotation_axis=config.rotation_axis,
        longitude_phase_rad=config.longitude_phase_rad,
        latitude_deg=latitude_deg, longitude_deg=longitude_deg,
        observer_height_m=observer_height_m,
        **({"mantle_thickness_m": min(2.9e6, config.planet_radius_m * .5)}
           if definition and definition.terrain.model in TERRAIN_MODELS else {}),
        **gases, **terrain,
    )


def _verify_definition(reader, definition):
    if definition and (
        sha256_json(reader.config) != sha256_json(definition.environment)
        or reader.forcing.source_contract["initial_state_sha256"] != definition.initial_state_sha256
        or reader.manifest["world_id"] != definition.initial_state.world_id
    ):
        raise ConfigError("world revision does not match its scientific archive")


@lru_cache(maxsize=32)
def _terrain_contract(reader, parameter_json: str, definition_json: str | None) -> str:
    params = PlanetScenario.model_validate_json(parameter_json, strict=True)
    definition = WorldDefinition.model_validate_json(definition_json) if definition_json else None
    return build_scenario(reader.m5a_run_dir, params, morphology=frozen_morphology(
        reader, definition
    ))["terrain_contract_sha256"]


@lru_cache(maxsize=16)
def _optics_available(reader, t_s: float) -> None:
    sample = query_integrated_environment_point(
        reader.environment_dir, reader.m5a_run_dir, t_s=t_s, latitude_deg=0.,
        longitude_deg=0., optics_view=(2., 0., 0.), verified_reader=reader,
    )
    if sample.get("atmospheric_optics_v3", {}).get("model_id") != "atmospheric_optics_v3":
        raise ConfigError("P1.2 optical query cannot initialize")


def rock_distribution_prior(definition, terrain_sha256):
    """Describe the visual selection rule without inferring a geologic history."""
    if not definition or definition.generation_provenance.get("p2310_cold_rock_prior") != 1:
        return None
    prior = {
        "model": "p2310_cold_rock_distribution_v1",
        "quality": "PROCEDURAL_VISUAL_PRIOR",
        "definition_sha256": definition.config_sha256,
        "terrain_sha256": terrain_sha256,
        "ice_candidate_modulus": 4,
        "ice_candidate_remainder": 0,
    }
    return {**prior, "source_sha256": sha256_json(prior)}


def world_scenario(
    root: Path, run_id: str, t_s: float, latitude_deg: float = 0.,
    longitude_deg: float = 0., observer_height_m: float = 2.,
) -> dict[str, Any]:
    reader = world_archive(root, run_id)
    definition = load_definition(root, run_id)
    _verify_definition(reader, definition)
    if reader.manifest["status"] != "COMPLETED":
        raise ConfigError("game requires a completed integrated environment")
    start, end = _verified_interval(reader)
    if not start <= t_s <= end:
        raise ValueError("scenario time outside the shared archive range")
    # The legacy scenario builder requires an exact M5A sample. Its terrain
    # geometry is time-independent; the environment point supplies local data
    # at the requested time through the independently verified interpolator.
    times = reader.forcing.times_s
    sample = float(times[bisect_right(times, t_s) - 1])
    result = build_scenario(reader.m5a_run_dir, scenario_parameters(
        reader, definition, sample, latitude_deg, longitude_deg, observer_height_m,
    ), morphology=frozen_morphology(reader, definition))
    config = reader.config
    has_accessible_water = (
        config.initial_surface_liquid_water_kg_m2 > 0
        or config.initial_surface_ice_kg_m2 > 0
        or config.ocean_mixed_layer_column_mass_kg_m2 > 0
        or any(component.material_id == "water_ice" and component.mass_fraction > 0
               for component in config.material_profile.components)
    )
    atmospheric_inventory_status = (
        "VACUUM" if config.atmosphere.column_mass_kg_m2 == 0 and not has_accessible_water
        else "POTENTIAL_ATMOSPHERE"
    )
    basin_payload = {}
    if definition and definition.closed_water_basin:
        basin = closed_water_surface(reader, definition, result)
        status = "PRESENT" if basin else (
            "DRY" if definition.closed_water_basin.mass_kg == 0 else "UNAVAILABLE"
        )
        basin_payload = {"closed_water_basin": basin, "closed_water_basin_status": status}
    prior = rock_distribution_prior(definition, result["terrain_contract_sha256"])
    return {
        **result,
        **({"cold_rock_prior": True, "rock_distribution_prior": prior} if prior else {}),
        **basin_payload,
        "atmospheric_inventory_status": atmospheric_inventory_status,
        "run_id": run_id,
        "orbit_run_id": reader.forcing.run_id,
        "observation_t_s": t_s,
        "scenario_anchor_t_s": sample,
        "revision_id": definition.revision_id if definition else None,
        "world_definition_id": definition.world_id if definition else None,
        "world_config_sha256": definition.config_sha256 if definition else None,
        "integrated_environment_result_sha256": reader.manifest["result_sha256"],
        "integrated_environment_coverage_s": [start, end],
        "environment_material_profile": reader.config.material_profile.model_dump(mode="json"),
    }


def readiness(root: Path, run_id: str, jobs=None) -> dict:
    result: dict[str, Any] = {
        "run_id": run_id, "world_id": None, "revision_id": None, "name": run_id,
        "state": "CREATED", "can_enter_game": False, "coverage_s": None,
        "issues": [], "next_action": None, "legacy": True, "read_only": True,
    }
    try:
        if record := trash_record(root, run_id):
            result.update(state=record["state"], name=record["name"], trashed=True,
                          issues=["该世界已移入回收站"])
            return result
        source, derived = world_paths(root, run_id)
        definition = load_definition(root, run_id)
        if definition:
            registered = root / DEFINITIONS / f"{run_id}.json"
            created_at = datetime.fromtimestamp(registered.stat().st_mtime, UTC).isoformat()
            result.update(
                created_at=created_at, world_id=definition.world_id,
                revision_id=definition.revision_id, name=definition.name,
                legacy=False, world_config_sha256=definition.config_sha256,
            )
        job = None
        if jobs:
            try:
                job = jobs.status(run_id)
            except (FileNotFoundError, KeyError):
                pass
        if job:
            result["job"] = job
        if not (source / "long_run_manifest.json").is_file():
            if not definition and not any((source / f).is_file() for f in RUN_MARKERS):
                if not any((root / namespace / run_id).is_dir() for namespace in (
                    "environments", "outcomes", "integrated_environments",
                )):
                    raise FileNotFoundError(run_id)
            phase = job and job["phase"]
            if phase in {"QUEUED", "RUNNING", "PAUSE_REQUESTED"}:
                result["state"] = "ORBIT_QUEUED" if phase == "QUEUED" else "ORBIT_RUNNING"
            elif phase in {"FAILED", "CANCELLED_BEFORE_START"}:
                result.update(state="FAILED", next_action="start")
            else:
                result.update(next_action="start" if definition else "import_initial")
            return result
        orbit = load_run_manifest(source)
        if orbit.run_id != source.name or (
            definition and orbit.world_id != definition.initial_state.world_id
        ):
            raise ConfigError("orbit identity differs from world directory")
        result.update(
            world_id=definition.world_id if definition else orbit.world_id,
            orbit_world_id=orbit.world_id, initial_state_sha256=orbit.initial_state_sha256,
            orbit_run_id=source.name,
        )
        if orbit.task.status not in {"COMPLETED", "COLLISION"}:
            phase = job["phase"] if job else orbit.task.status
            state, action = {
                "QUEUED": ("ORBIT_QUEUED", None),
                "RUNNING": ("ORBIT_RUNNING", None),
                "PAUSE_REQUESTED": ("ORBIT_RUNNING", None),
                "PAUSED": ("PAUSED", "resume"),
                "RECOVERY_REQUIRED": ("PAUSED", "resume"),
                "PENDING": ("CREATED", None),
            }.get(phase, ("FAILED", None))
            result.update(state=state, next_action=action)
            return result
        manifest_path = derived / "integrated_environment_manifest.json"
        phase = job and job["analysis_status"]
        if phase in {"QUEUED", "RUNNING"}:
            try:
                published = json.loads(manifest_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                published = None
            if not isinstance(published, dict) or published.get("status") != "COMPLETED":
                result.update(state="ENVIRONMENT_QUEUED" if phase == "QUEUED"
                              else "ENVIRONMENT_RUNNING")
                return result
        if not manifest_path.is_file():
            analysis = (job or {}).get("analysis") or {}
            reason = analysis.get("integrated_environment", "缺少集成环境归档")
            action = "analyze" if orbit.task.status == "COMPLETED" else None
            if orbit.task.status == "COLLISION":
                reason = "碰撞前轨道已保留，当前运行没有兼容的碰撞前集成环境"
            elif phase not in {"QUEUED", "RUNNING"}:
                prior = (definition.environment if definition else
                         integrated_environment_config_from_run(source, orbit.initial_state_sha256))
                if prior is None:
                    action = "import_environment_config"
                    reason = "旧版初态缺少版本化大气先验，需提供显式集成环境配置"
                elif load_run_settings(source).time.output_interval_s > (
                    prior.max_orbit_sample_interval_s
                ):
                    action = "inspect"
                    reason = "轨道采样间隔超过当前集成环境配置允许的强迫间隔"
            result.update(
                state={"QUEUED": "ENVIRONMENT_QUEUED", "RUNNING": "ENVIRONMENT_RUNNING"}
                .get(phase, "ORBIT_READY"),
                next_action=action if phase not in {"QUEUED", "RUNNING"} else None,
                issues=[reason],
            )
            return result
        reader = world_archive(root, run_id)
        _verify_definition(reader, definition)
        if reader.manifest["status"] != "COMPLETED":
            processing = job and job["analysis_status"] in {"RUNNING", "QUEUED"}
            result.update(state="ENVIRONMENT_RUNNING" if processing else "PAUSED",
                          next_action=None if processing else "analyze")
            return result
        interval = _verified_interval(reader)
        times = reader.forcing.times_s
        sample = float(times[bisect_right(times, interval[0]) - 1])
        params = scenario_parameters(reader, definition, sample)
        terrain_hash = _terrain_contract(
            reader, params.model_dump_json(), definition.model_dump_json() if definition else None,
        )
        _optics_available(reader, interval[0])
        result.update(
            state="GAME_READY", can_enter_game=True, coverage_s=list(interval),
            environment_result_sha256=reader.manifest["result_sha256"],
            terrain_contract_sha256=terrain_hash,
        )
        return result
    except ArchiveChanging:
        result.update(state="VALIDATING")
        return result
    except (ConfigError, OSError, ValueError, KeyError, TypeError, ArithmeticError) as exc:
        if isinstance(exc, FileNotFoundError) and exc.args == (run_id,):
            raise
        result.update(state="INCOMPATIBLE", issues=[str(exc)], next_action="inspect")
        return result


def catalog(root: Path, jobs=None) -> list[dict]:
    ids = {p.name for p in root.iterdir() if p.is_dir() and not p.is_symlink()
           and RUN_ID.fullmatch(p.name) and not p.name.startswith(".")
           and any((p / f).is_file() for f in RUN_MARKERS)}
    folder = root / DEFINITIONS
    if folder.is_dir() and not folder.is_symlink():
        ids.update(p.stem for p in folder.glob("*.json")
                   if RUN_ID.fullmatch(p.stem) and not p.stem.startswith("."))
    for namespace in ("environments", "outcomes", "integrated_environments"):
        container = root / namespace
        if container.is_dir() and not container.is_symlink():
            ids.update(p.name for p in container.iterdir() if p.is_dir() and not p.is_symlink()
                       and RUN_ID.fullmatch(p.name) and not p.name.startswith("."))
    results = []
    for run_id in sorted(ids - RESERVED):
        try:
            row = readiness(root, run_id, jobs)
        except FileNotFoundError:
            continue
        if not row.get("trashed"):
            results.append(row)
    return results


def clear_catalog_caches() -> None:
    _optics_available.cache_clear()
    _terrain_contract.cache_clear()
    _verified_archive.cache_clear()


def load_catalog_definition(root: Path, run_id: str) -> WorldDefinition | None:
    world_paths(root, run_id)
    return load_definition(root, run_id)
