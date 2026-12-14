"""Frozen world inputs around the existing M5A and integrated environment contracts."""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from threebody.common.json import sha256_json, write_json_atomic
from threebody.errors import ConfigError
from threebody.physics.environment.integrated_models import IntegratedEnvironmentConfig
from threebody.physics.longrun.archive import load_run_settings, verify_run_archive
from threebody.physics.longrun.models import LongRunSettings
from threebody.screening.s0 import validate_s0
from threebody.world.models import WorldInitialState

G = 6.67430e-11
DEFINITIONS = "world_definitions"


class TerrainDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    model: Literal["legacy", "planetary_terrain_v3", "planetary_terrain_v4"] = "legacy"
    relief_m: float = Field(default=18000, gt=0, le=100000)
    terrain_shape_exponent: float = Field(default=.72, ge=.5, le=1.5)


class ClosedWaterBasin(BaseModel):
    """Spatially assigned initial water kept outside the legacy climate column."""

    model_config = ConfigDict(extra="forbid", strict=True, frozen=True, allow_inf_nan=False)
    model: Literal["p2310_closed_water_basin_v1", "p2310_paired_water_basin_v2"] = (
        "p2310_closed_water_basin_v1"
    )
    latitude_deg: float = Field(gt=-89, lt=89)
    longitude_deg: float = Field(ge=-180, lt=180)
    spacing_deg: float = Field(gt=0, le=.0625)
    half_cells: int = Field(ge=2, le=128)
    mass_kg: float = Field(ge=0)

    @model_validator(mode="after")
    def bounded_latitude(self):
        if abs(self.latitude_deg) + (self.half_cells + .5) * self.spacing_deg >= 90:
            raise ValueError("basin grid crosses a pole")
        return self


class WorldInputs(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    world_id: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
    name: str = Field(min_length=1, max_length=100)
    initial_state: WorldInitialState
    simulation: LongRunSettings
    environment: IntegratedEnvironmentConfig
    terrain: TerrainDefinition = Field(default_factory=TerrainDefinition)
    closed_water_basin: ClosedWaterBasin | None = None
    parent_revision_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{16}$")
    orbit_source_run_id: str | None = Field(
        default=None, pattern=r"^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$"
    )
    generation_provenance: dict = Field(default_factory=dict)

    @model_validator(mode="after")
    def compatible_inputs(self):
        failures = validate_s0(self.initial_state)
        if failures:
            raise ValueError("initial state fails S0: " + ", ".join(failures))
        planet = next((body for body in self.initial_state.bodies if body.id == "planet-1"), None)
        if planet is None:
            raise ValueError("world requires planet-1")
        for star in self.initial_state.bodies[:3]:
            value = star.properties.get("luminosity_w")
            if (not isinstance(value, (int, float)) or isinstance(value, bool)
                    or not math.isfinite(value) or value <= 0):
                raise ValueError(f"{star.id} requires a finite positive luminosity_w")
        environment = self.environment
        if environment.planet_radius_m != planet.radius_m or not math.isclose(
            environment.surface_gravity_m_s2, G * planet.mass_kg / planet.radius_m**2,
            rel_tol=1e-7,
        ):
            raise ValueError("environment radius and gravity must match the orbital planet")
        axis = planet.properties.get("rotation_axis_inertial_unit")
        if axis is not None and (
            not isinstance(axis, (list, tuple)) or len(axis) != 3
            or any(not isinstance(value, (int, float)) or isinstance(value, bool)
                   or not math.isclose(value, expected, rel_tol=0, abs_tol=1e-10)
                   for value, expected in zip(axis, environment.rotation_axis, strict=True))
        ):
            raise ValueError("archived world and environment rotation axes must match")
        rotation = planet.properties.get("rotation_rate_rad_s")
        if rotation is not None and (
            not isinstance(rotation, (int, float)) or isinstance(rotation, bool)
            or not math.isclose(rotation, environment.rotation_rate_rad_s, rel_tol=1e-10)
        ):
            raise ValueError("archived world and environment rotation rates must match")
        if self.simulation.time.output_interval_s > environment.max_orbit_sample_interval_s:
            raise ValueError("M5A output interval exceeds the integrated environment forcing limit")
        return self


class WorldDefinition(WorldInputs):
    schema_version: Literal["world-definition-v1"] = "world-definition-v1"
    revision_id: str = Field(pattern=r"^[0-9a-f]{16}$")
    run_id: str
    initial_state_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    config_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    gameplay_generator: Literal["p231-dressing-v1"] = "p231-dressing-v1"


def freeze_definition(inputs: WorldInputs) -> WorldDefinition:
    world_id = inputs.world_id
    raw = inputs.model_dump(mode="json")
    if inputs.closed_water_basin is None:
        del raw["closed_water_basin"]
    if inputs.terrain.model == "legacy":
        del raw["terrain"]["model"]
    digest = sha256_json(raw)
    revision = digest[:16]
    return WorldDefinition.model_validate_json(
        json.dumps({
            **raw, "world_id": world_id, "revision_id": revision,
            "run_id": f"{world_id}-r-{revision}",
            "initial_state_sha256": sha256_json(inputs.initial_state),
            "config_sha256": digest,
        }, allow_nan=False), strict=True,
    )


def definition_path(root: Path, run_id: str) -> Path:
    folder = root / DEFINITIONS
    path = folder / f"{run_id}.json"
    if folder.is_symlink() or path.is_symlink():
        raise ConfigError("unsafe world definition path")
    return path


def load_definition(root: Path, run_id: str) -> WorldDefinition | None:
    path = definition_path(root, run_id)
    if not path.is_file():
        return None
    raw = WorldDefinition.model_validate_json(path.read_text(encoding="utf-8"), strict=True)
    expected = freeze_definition(WorldInputs.model_validate_json(raw.model_dump_json(
        include=set(WorldInputs.model_fields)
    ), strict=True))
    if expected != raw or raw.run_id != run_id:
        raise ConfigError("world definition identity or hash mismatch")
    return raw


def save_definition(root: Path, definition: WorldDefinition) -> None:
    current = load_definition(root, definition.run_id)
    if current is not None:
        if current != definition:
            raise ConfigError("revision already exists with different content")
        return
    if definition.parent_revision_id:
        parent = load_definition(root, f"{definition.world_id}-r-{definition.parent_revision_id}")
        if parent is None:
            raise ConfigError("parent revision does not exist for this world")
    if definition.orbit_source_run_id:
        source = root / definition.orbit_source_run_id
        if source.is_symlink():
            raise ConfigError("orbit source may not be a symlink")
        manifest = verify_run_archive(source)
        if (
            manifest.run_id != definition.orbit_source_run_id
            or manifest.task.status not in {"COMPLETED", "COLLISION"}
            or manifest.initial_state_sha256 != definition.initial_state_sha256
            or load_run_settings(source) != definition.simulation
        ):
            raise ConfigError("frozen inputs do not match the archived orbit requested for reuse")
    path = definition_path(root, definition.run_id)
    path.parent.mkdir(exist_ok=True)
    write_json_atomic(path, definition)
