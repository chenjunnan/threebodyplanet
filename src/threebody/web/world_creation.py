"""Reproducible parameter drafts using the established 0.4.3 generator."""
from __future__ import annotations

import json
from importlib.resources import files
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from threebody.config.loader import resolve_mapping
from threebody.errors import ConfigError
from threebody.physics.environment.integrated_models import IntegratedEnvironmentConfig
from threebody.web.pipeline import integrated_environment_config_from_state
from threebody.web.world_definition import TerrainDefinition, WorldInputs
from threebody.web.worldsets import simulation_settings
from threebody.world.generators import generate_initial_state_with_metadata

MODES = {"quick": (60., 10.), "standard": (604800., 3600.), "science": (31557600., 21600.)}


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    world_id: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
    name: str = Field(min_length=1, max_length=100)
    seed: int = Field(ge=0, le=2**32-1)
    candidate_index: int = Field(default=0, ge=0, le=10000)
    mode: Literal["quick", "standard", "science"] = "quick"
    generator_config: dict | None = None
    profile: Literal["random", "temperate", "arid", "ice", "hot", "vacuum", "dense"] = "random"


def _apply_profile(
    config: IntegratedEnvironmentConfig, profile: str,
) -> IntegratedEnvironmentConfig:
    if profile == "random":
        return config
    temperatures = {"temperate": 288., "arid": 315., "ice": 245., "hot": 1000.}
    raw = config.model_dump(mode="json")
    if profile in temperatures:
        for key in ("initial_surface_temperature_k", "initial_air_temperature_k",
                    "initial_rock_temperature_k"):
            raw[key] = temperatures[profile]
    if profile in {"vacuum", "temperate", "dense", "ice"}:
        gas_profiles = {
            "temperate": {"nitrogen": .78, "oxygen": .21, "argon": .009, "carbon_dioxide": .001},
            "dense": {"nitrogen": .22, "carbon_dioxide": .77, "argon": .01},
            "ice": {"nitrogen": .96, "carbon_dioxide": .03, "argon": .01},
            "vacuum": {"nitrogen": 1.},
        }
        pressure = {"temperate": 101325., "dense": 350000., "ice": 80000., "vacuum": 0.}[profile]
        gas = raw["atmosphere"]["mole_fractions"]
        raw["atmosphere"] = {
            "column_mass_kg_m2": pressure / config.surface_gravity_m_s2,
            "mole_fractions": {key: gas_profiles[profile].get(key, 0.) for key in gas},
        }
    raw["initial_surface_liquid_water_kg_m2"] = 250. if profile == "temperate" else 0.
    raw["initial_surface_ice_kg_m2"] = 500. if profile == "ice" else 0.
    if profile == "vacuum":
        components = raw["material_profile"]["components"]
        for item in components:
            if item["material_id"] == "water_ice":
                replacement = next(
                    (other for other in components if other["material_id"] == "basaltic_silicate"),
                    None,
                )
                if replacement:
                    replacement["mass_fraction"] += item["mass_fraction"]
                else:
                    item["material_id"] = "basaltic_silicate"
                    continue
                item["mass_fraction"] = 0.
        raw["material_profile"]["components"] = [x for x in components if x["mass_fraction"] > 0.]
    return IntegratedEnvironmentConfig.model_validate_json(json.dumps(raw), strict=True)


def draft_world(request: DraftRequest) -> WorldInputs:
    mapping = request.generator_config
    if mapping is None:
        source = files("threebody.web.static").joinpath("world_preset.json")
        mapping = json.loads(source.read_text(encoding="utf-8"))
    mapping = {**mapping, "experiment": {**mapping["experiment"], "seed": request.seed}}
    resolved, source_hash = resolve_mapping(mapping)
    generator = resolved.world_generation.generator
    state, _meta, contacts = generate_initial_state_with_metadata(
        generator, request.seed, request.candidate_index, source_hash,
    )
    if contacts:
        raise ConfigError("initial contact; choose another seed or candidate index")
    environment = integrated_environment_config_from_state(state)
    if environment is None:
        raise ConfigError("generator has no integrated environment prior; supply explicit inputs")
    environment = _apply_profile(environment, request.profile)
    return WorldInputs(
        world_id=request.world_id, name=request.name, initial_state=state,
        simulation=simulation_settings(*MODES[request.mode]),
        environment=environment,
        terrain=TerrainDefinition(model="planetary_terrain_v3"),
        generation_provenance={
            "strategy": "GENERATOR_0_4_3_WITH_EXPLICIT_OVERRIDES",
            "algorithm": "PCG64",
            "generator_version": generator.version,
            "generator_config": resolved.model_dump(mode="json"),
            "generator_config_sha256": source_hash,
            "seed": request.seed,
            "candidate_index": request.candidate_index,
            "mode": request.mode,
            "profile": request.profile,
        },
    )
