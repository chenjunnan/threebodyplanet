"""Local post-integration science pipeline, separate from REBOUND.

Only committed completed runs derive M3. Collision runs receive M4 dynamics-only
classification without invented collision aftermath. Derived artifacts are immutable.
"""
from __future__ import annotations

import json
import math
import os
from importlib.resources import files
from pathlib import Path
from tempfile import TemporaryDirectory

from threebody.common.json import sha256_json
from threebody.errors import ConfigError
from threebody.experiments.longrun_assessment import assess_long_run
from threebody.experiments.longrun_environment import (
    _source_contract,
    derive_long_run_environment,
)
from threebody.physics.environment.integrated_archive import (
    IntegratedEnvironmentArchiveReader,
    run_integrated_environment_archive,
)
from threebody.physics.environment.integrated_models import (
    IntegratedEnvironmentConfig,
    atmosphere_inventory_from_world_prior,
)
from threebody.physics.environment.zonal_models import sample_planet_material_profile
from threebody.physics.longrun.archive import load_run_manifest
from threebody.physics.longrun.reader import SegmentedTrajectoryReader
from threebody.web.outcome_science import read_long_outcome
from threebody.web.thermal_science import read_long_environment
from threebody.web.world_definition import load_definition
from threebody.world.models import WorldInitialState

G = 6.67430e-11
LEGACY_GENERATOR_VERSIONS = frozenset({"0.1.0", "0.4.0", "0.4.1", "0.4.2"})


def integrated_environment_config_from_run(
    run: Path, initial_state_sha256: str,
) -> IntegratedEnvironmentConfig | None:
    """Resolve the archived world prior if its generator supplies one."""
    try:
        state = WorldInitialState.model_validate_json(
            (run / "initial_state.json").read_text(encoding="utf-8"), strict=True
        )
    except (OSError, ValueError) as exc:
        raise ConfigError(f"cannot resolve integrated environment initial state: {exc}") from exc
    if sha256_json(state) != initial_state_sha256:
        raise ConfigError("M5A initial-state hash mismatch")
    return integrated_environment_config_from_state(state)


def integrated_environment_config_from_state(
    state: WorldInitialState,
) -> IntegratedEnvironmentConfig | None:
    planet = next((body for body in state.bodies if body.id == "planet-1"), None)
    if planet is None:
        raise ConfigError("integrated environment requires planet-1")
    prior = planet.properties.get("atmosphere_hypothesis")
    if (
        "atmosphere_hypothesis" not in planet.properties
        and state.generator_version in LEGACY_GENERATOR_VERSIONS
    ):
        return None
    if not isinstance(prior, dict):
        raise ConfigError("world has no versioned atmosphere hypothesis")
    axis = planet.properties.get("rotation_axis_inertial_unit")
    rate = planet.properties.get("rotation_rate_rad_s")
    temperature = prior.get("equilibrium_temperature_proxy_k")
    albedo = prior.get("sampled_albedo")
    if (
        not isinstance(axis, (list, tuple)) or len(axis) != 3
        or not all(isinstance(value, (int, float)) and math.isfinite(value) for value in axis)
        or not isinstance(rate, (int, float)) or not math.isfinite(rate) or rate <= 0.0
        or not isinstance(temperature, (int, float))
        or not math.isfinite(temperature) or temperature <= 0.0
        or not isinstance(albedo, (int, float)) or not math.isfinite(albedo)
        or not 0.0 <= albedo <= 1.0
    ):
        raise ConfigError("world spin or atmosphere thermal prior is invalid")
    norm = math.sqrt(sum(float(value) ** 2 for value in axis))
    if not norm > 0.0:
        raise ConfigError("world rotation axis is zero")
    normalized_axis = tuple(float(value) / norm for value in axis)
    return IntegratedEnvironmentConfig(
        fidelity_mode="GAME_DEFAULT",
        world_seed=state.seed,
        latitude_count=12,
        longitude_count=24,
        planet_radius_m=planet.radius_m,
        surface_gravity_m_s2=G * planet.mass_kg / planet.radius_m**2,
        rotation_axis=normalized_axis,
        rotation_rate_rad_s=float(rate),
        longitude_phase_rad=0.0,
        bond_albedo=float(albedo),
        emissivity=0.95,
        internal_heat_flux_w_m2=0.08,
        surface_material_column_mass_kg_m2=200000.0,
        shallow_rock_column_mass_kg_m2=10000000.0,
        shallow_rock_specific_heat_j_kg_k=850.0,
        ocean_mixed_layer_column_mass_kg_m2=0.0,
        initial_surface_temperature_k=float(temperature),
        initial_rock_temperature_k=float(temperature),
        initial_ocean_temperature_k=None,
        initial_air_temperature_k=float(temperature),
        initial_surface_liquid_water_kg_m2=0.0,
        initial_surface_ice_kg_m2=0.0,
        material_profile=sample_planet_material_profile(state.seed),
        atmosphere=atmosphere_inventory_from_world_prior(state),
        surface_ocean_exchange_w_m2_k=0.0,
        max_internal_step_s=900.0,
        output_interval_s=21600.0,
        segment_output_count=32,
        max_orbit_sample_interval_s=21600.0,
    )


def _quarantine(root: Path, run_id: str, directory: Path, kind: str, raw: dict) -> None:
    """Atomically preserve a recognized archive left by an older same-name run."""
    if directory.is_symlink() or not directory.is_dir():
        raise ConfigError(f"unsafe stale {kind} archive")
    stale_root = root / "stale_derived"
    run_root = stale_root / run_id
    if stale_root.is_symlink() or run_root.is_symlink():
        raise ConfigError("unsafe stale-derived quarantine path")
    run_root.mkdir(parents=True, exist_ok=True)
    destination = run_root / f"{kind}-{sha256_json(raw)[:16]}"
    if destination.exists() or destination.is_symlink():
        raise ConfigError(f"stale {kind} archive was already quarantined")
    os.replace(directory, destination)


def _quarantine_stale_environment(
    root: Path, run_id: str, directory: Path, source_contract: dict,
) -> bool:
    if not directory.exists():
        return False
    manifest_path = directory / "long_environment_manifest.json"
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(raw, dict):
        return False
    if raw.get("kind") != "M5A_DERIVED_ENVIRONMENT":
        return False
    if (
        raw.get("source") == source_contract
        and raw.get("run_id") == source_contract["run_id"]
        and raw.get("world_id") == source_contract["world_id"]
    ):
        return False
    _quarantine(root, run_id, directory, "environment", raw)
    return True


def _quarantine_stale_checkpoints(
    root: Path, run_id: str, directory: Path, source_contract: dict,
) -> bool:
    if not directory.exists():
        return False
    manifest_path = directory / "checkpoint_manifest.json"
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(raw, dict):
        return False
    payload = raw.get("payload")
    if not isinstance(payload, dict) or payload.get("schema_version") != (
        "m6_thermal_checkpoint_v1"
    ):
        return False
    if payload.get("source_contract") == source_contract:
        return False
    _quarantine(root, run_id, directory, "thermal-checkpoints", raw)
    return True


def _quarantine_stale_outcome(
    root: Path, run_id: str, directory: Path, source_contract: dict,
    environment_manifest_sha256: str | None,
) -> bool:
    if not directory.exists():
        return False
    manifest_path = directory / "long_outcome_manifest.json"
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(raw, dict):
        return False
    if raw.get("kind") != "M5A_DERIVED_WORLD_OUTCOME":
        return False
    if (
        raw.get("m5a_source") == source_contract
        and raw.get("run_id") == source_contract["run_id"]
        and raw.get("world_id") == source_contract["world_id"]
        and raw.get("initial_state_sha256")
        == source_contract["initial_state_sha256"]
        and raw.get("environment_manifest_sha256")
        == environment_manifest_sha256
    ):
        return False
    _quarantine(root, run_id, directory, "outcome", raw)
    return True


def _quarantine_stale_integrated(
    root: Path, run_id: str, directory: Path, *, world_id: str,
) -> bool:
    if not directory.exists():
        return False
    manifest_path = directory / "integrated_environment_manifest.json"
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(raw, dict) or raw.get("model_id") != "integrated_environment_v1":
        return False
    if (
        raw.get("run_id") == run_id
        and raw.get("world_id") == world_id
    ):
        return False
    _quarantine(root, run_id, directory, "integrated-environment", raw)
    return True


def derive_run_science(root: Path, run_id: str) -> dict[str, str]:
    run = root / run_id
    manifest = load_run_manifest(run)
    source_contract = _source_contract(SegmentedTrajectoryReader(run))
    definition = load_definition(root, run_id)
    if definition and definition.initial_state_sha256 != manifest.initial_state_sha256:
        raise ConfigError("world revision initial state differs from its orbit")
    status = manifest.task.status
    if status not in {"COMPLETED", "COLLISION"}:
        raise ConfigError("science derivation requires a physical terminal archive")
    env_dir = root / "environments" / run_id
    outcome_dir = root / "outcomes" / run_id
    checkpoint_dir = root / "thermal_checkpoints" / run_id
    integrated_dir = root / "integrated_environments" / run_id
    result: dict[str, str] = {
        "thermal": "NOT_COMPUTED",
        "outcome": "NOT_COMPUTED",
        "integrated_environment": "NOT_COMPUTED",
    }
    with TemporaryDirectory(prefix="threebody-science-") as temp:
        thermal_config = Path(temp) / "thermal.yaml"
        outcome_config = Path(temp) / "outcome.yaml"
        thermal_config.write_text(
            files("threebody.web.static").joinpath("m3_default.yaml").read_text(),
            encoding="utf-8",
        )
        outcome_config.write_text(
            files("threebody.web.static").joinpath("m4_default.yaml").read_text(),
            encoding="utf-8",
        )
        if status == "COMPLETED":
            _quarantine_stale_environment(root, run_id, env_dir, source_contract)
            if env_dir.exists():
                read_long_environment(run, env_dir)
                result["thermal"] = "VERIFIED_EXISTING"
            else:
                try:
                    _quarantine_stale_checkpoints(
                        root, run_id, checkpoint_dir, source_contract
                    )
                    derive_long_run_environment(
                        run, thermal_config, env_dir,
                        checkpoint_dir=checkpoint_dir,
                    )
                    result["thermal"] = "COMPLETED"
                except (ConfigError, ValueError, ArithmeticError, RuntimeError) as exc:
                    # Solver and input-domain failures do not erase the valid M5A
                    # trajectory. M4 still runs in dynamics-only mode, and its
                    # independent reader must verify the original source chain.
                    result["thermal"] = (
                        f"UNAVAILABLE: {type(exc).__name__}: {exc}"
                    )
        else:
            result["thermal"] = "NOT_APPLICABLE_COLLISION"
        if status == "COMPLETED":
            try:
                _quarantine_stale_integrated(
                    root, run_id, integrated_dir, world_id=manifest.world_id,
                )
                if integrated_dir.exists() or integrated_dir.is_symlink():
                    integrated = IntegratedEnvironmentArchiveReader(integrated_dir, run)
                    if integrated.manifest["status"] == "COMPLETED":
                        result["integrated_environment"] = "VERIFIED_EXISTING"
                    else:
                        run_integrated_environment_archive(
                            run, integrated_dir, integrated.config,
                            end_t_s=integrated.manifest["coverage_s"][1],
                        )
                        result["integrated_environment"] = "COMPLETED"
                else:
                    integrated_config = definition.environment if definition else (
                        integrated_environment_config_from_run(
                            run, manifest.initial_state_sha256,
                        )
                    )
                    if integrated_config is None:
                        result["integrated_environment"] = (
                            "NOT_APPLICABLE_LEGACY_NO_ATMOSPHERE_PRIOR"
                        )
                    else:
                        run_integrated_environment_archive(
                            run, integrated_dir, integrated_config,
                            end_t_s=manifest.task.simulation_time_s,
                        )
                        result["integrated_environment"] = "COMPLETED"
            except (ConfigError, ValueError, ArithmeticError, RuntimeError) as exc:
                result["integrated_environment"] = (
                    f"UNAVAILABLE: {type(exc).__name__}: {exc}"
                )
        else:
            result["integrated_environment"] = "NOT_APPLICABLE_COLLISION"
        validated_env = env_dir if result["thermal"] in {
            "VERIFIED_EXISTING", "COMPLETED"
        } else None
        if validated_env is not None:
            # Coarse temperature estimates can be displayed with their uncertainty,
            # but must not silently drive M4 climate/habitability classifications.
            environment = read_long_environment(run, validated_env)
            if environment["sampling_quality"] == (
                "COARSE_UNVERIFIED_TEMPORAL_VARIABILITY"
            ):
                validated_env = None
        environment_hash = None
        if validated_env is not None:
            environment_hash = sha256_json(json.loads(
                (validated_env / "long_environment_manifest.json").read_text(
                    encoding="utf-8"
                )
            ))
        _quarantine_stale_outcome(
            root, run_id, outcome_dir, source_contract, environment_hash
        )
        if outcome_dir.exists():
            read_long_outcome(run, outcome_dir, validated_env)
            result["outcome"] = "VERIFIED_EXISTING"
        else:
            assess_long_run(
                run, outcome_config, outcome_dir, environment_dir=validated_env
            )
            result["outcome"] = "COMPLETED"
    return result
