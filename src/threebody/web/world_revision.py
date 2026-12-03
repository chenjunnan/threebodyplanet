"""Translate supported Surface experiment inputs into a new frozen revision."""
from __future__ import annotations

import json
import math
from pathlib import Path

from threebody.physics.environment.integrated_models import IntegratedEnvironmentConfig
from threebody.physics.longrun.archive import load_run_settings
from threebody.web.planet_scenarios import PlanetScenario
from threebody.web.world_catalog import load_catalog_definition, world_archive
from threebody.web.world_definition import TerrainDefinition, WorldInputs
from threebody.world.models import WorldInitialState


def experiment_revision(root: Path, run_id: str, experiment: PlanetScenario) -> WorldInputs:
    reader = world_archive(root, run_id)
    parent = load_catalog_definition(root, run_id)
    orbit = reader.m5a_run_dir
    initial = WorldInitialState.model_validate_json(
        (orbit / "initial_state.json").read_text(encoding="utf-8"), strict=True,
    )
    if experiment.composition_mode != "explicit":
        raise ValueError("choose explicit gas fractions before applying the experiment")
    base = reader.config.model_dump(mode="json")
    gases = {
        gas: getattr(experiment, f"{gas}_mole_fraction")
        for gas in reader.config.atmosphere.mole_fractions if gas != "nitrogen"
    }
    gases["nitrogen"] = max(0.0, 1.0 - sum(gases.values()))
    area = 4 * math.pi * reader.config.planet_radius_m**2
    # The Surface experiment specifies bulk water; its starting phase split was
    # never an input. Preserve the parent's split, or start as liquid when absent.
    old_liquid = base["initial_surface_liquid_water_kg_m2"]
    old_ice = base["initial_surface_ice_kg_m2"]
    ice_share = old_ice / (old_liquid + old_ice) if old_liquid + old_ice > 0 else 0.
    water = experiment.surface_water_kg / area
    base.update(
        world_seed=experiment.seed, bond_albedo=experiment.albedo, emissivity=experiment.emissivity,
        atmosphere={"column_mass_kg_m2": experiment.atmosphere_mass_kg / area,
                    "mole_fractions": gases},
        initial_surface_liquid_water_kg_m2=water * (1 - ice_share),
        initial_surface_ice_kg_m2=water * ice_share,
        rotation_rate_rad_s=(experiment.rotation_rate_rad_s
                            if experiment.rotation_rate_rad_s is not None
                            else base["rotation_rate_rad_s"]),
        rotation_axis=list(experiment.rotation_axis or tuple(base["rotation_axis"])),
        longitude_phase_rad=experiment.longitude_phase_rad,
    )
    environment = IntegratedEnvironmentConfig.model_validate_json(json.dumps(base), strict=True)
    reuse_orbit = (
        environment.rotation_axis == reader.config.rotation_axis
        and environment.rotation_rate_rad_s == reader.config.rotation_rate_rad_s
    )
    if not reuse_orbit:
        old_planet = initial.bodies[-1]
        planet = old_planet.model_copy(update={"properties": {
            **old_planet.properties,
            "rotation_axis_inertial_unit": list(environment.rotation_axis),
            "rotation_rate_rad_s": environment.rotation_rate_rad_s,
        }})
        initial = initial.model_copy(update={"bodies": (*initial.bodies[:-1], planet)})
    world_id = parent.world_id if parent else initial.world_id
    return WorldInputs(
        world_id=world_id, name=f"{(parent.name if parent else run_id)[:90]} · 地表实验",
        initial_state=initial, simulation=load_run_settings(orbit), environment=environment,
        terrain=TerrainDefinition(relief_m=experiment.relief_m,
                                  terrain_shape_exponent=experiment.terrain_shape_exponent),
        orbit_source_run_id=orbit.name if reuse_orbit else None,
        parent_revision_id=parent.revision_id if parent else None,
        generation_provenance={"strategy": "SURFACE_EXPERIMENT_ADAPTER",
                               "source_run_id": run_id},
    )
