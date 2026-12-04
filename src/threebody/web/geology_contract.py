"""World revision binding for the shared P2.3.6 scientific terrain contract."""
from __future__ import annotations

import json
import os
from tempfile import NamedTemporaryFile

import numpy as np

from threebody.common.json import sha256_json
from threebody.errors import ConfigError
from threebody.physics.environment.geology import geological_profile


def generate_morphology(base, profile, seed, radius, relief):
    indices = profile["indices"]
    fracture, rugged = indices["fracture"], indices["ruggedness"]
    rng = np.random.default_rng(np.random.SeedSequence([seed, 0x50323336]))
    gravity = profile["surface_gravity_m_s2"]
    relief_factor = (1 - .63 * profile["magma_fraction"]) / (1 + .025 * gravity)
    base["base_scale"] *= .85 + .25 * relief_factor
    peak_axis = np.asarray(profile["tide"]["peak_body_fixed_principal_axis"])
    # Give several neighboring segments a shared direction with separate local centers.
    for i, ridge in enumerate(base["ridges"]):
        normal = np.asarray(ridge["great_circle_normal_unit"])
        normal = normal * (1 - .4 * fracture) + peak_axis * (.4 * fracture)
        normal /= np.linalg.norm(normal)
        position = np.asarray(ridge["center_unit"])
        position -= normal * (normal @ position)
        position /= np.linalg.norm(position)
        ridge.update(
            center_unit=position.tolist(), great_circle_normal_unit=normal.tolist(),
            amplitude_fraction=(.22 + .78 * rugged) * relief_factor,
            half_width_rad=max(4 * relief / radius / 30, ridge["half_width_rad"] * .6),
            profile_exponent=.94 if i % 2 else 1.1,
            extent_rad=min(1.35, ridge["extent_rad"] * 1.38),
            crest_frequency=ridge["crest_frequency"] * .34,
        )
    for fault in base["faults"]:
        fault["half_width_rad"] *= 1 - .55 * fracture
        fault["canyon_depth_fraction"] = (.12 + .85 * fracture) * relief_factor
        fault["scarp_height_fraction"] = (.08 + .37 * fracture) * relief_factor
    for mode in base["rugged_modes"]:
        mode["amplitude_fraction"] *= .5 + 2 * rugged
    basins = []
    for kind, amount, count in (
        ("crater", 1 - indices["erosionPrior"], 8),
        ("volcanic", indices["volcanicPrior"], 3),
        ("glacial", indices["glacialPrior"], 4),
    ):
        for _ in range(count):
            center = rng.normal(size=3)
            center /= np.linalg.norm(center)
            width = float(rng.uniform(.008, .065))
            basins.append(dict(kind=kind, center_unit=center.tolist(), width_rad=width,
                               amplitude=float(amount * relief_factor * rng.uniform(.14, .38))))
    base.update(model="planetary_terrain_v3", basins=basins,
                geology_profile=profile, semantics=profile["semantics"])
    return base


def frozen_morphology(reader, definition):
    if definition is None or definition.terrain.model != "planetary_terrain_v3":
        return None
    from threebody.web.planet_scenarios import environment_terrain_model

    path = reader.environment_dir / "planetary_terrain_v3.json"
    source = dict(initial_sha256=definition.initial_state_sha256,
                  orbit_forcing_sha256=reader.forcing.source_sha256,
                  environment_result_sha256=reader.manifest["result_sha256"],
                  world_config_sha256=definition.config_sha256)

    if path.is_symlink():
        raise ConfigError("unsafe geological contract path")
    if not path.exists():
        if reader.manifest["status"] != "COMPLETED":
            raise ConfigError("geology requires completed environment")
        profile = geological_profile(reader)
        profile["source"] = source
        config = reader.config
        base = environment_terrain_model(
            config.world_seed, reference_temperature_k=profile["thermal"]["area_time_mean_k"],
            reference_pressure_pa=config.atmosphere.column_mass_kg_m2
            * config.surface_gravity_m_s2,
            rotation_parameter_q=profile["rotation_parameter_q"],
            surface_water_mass_fraction=profile["condensed_water_column_kg_m2"]
            * 4 * np.pi * config.planet_radius_m**2
            / (config.surface_gravity_m_s2 * config.planet_radius_m**2 / 6.67430e-11),
        )
        payload = generate_morphology(
            base, profile, config.world_seed, config.planet_radius_m, definition.terrain.relief_m,
        )
        # Atomic no-replace publication preserves the first verified reference window.
        with NamedTemporaryFile(mode="w", dir=path.parent) as pending:
            json.dump({"payload": payload, "sha256": sha256_json(payload)},
                      pending, allow_nan=False)
            pending.flush()
            try:
                os.link(pending.name, path)
            except FileExistsError:
                pass
    frozen = json.loads(path.read_text(encoding="utf-8"))
    payload = frozen["payload"]
    if (frozen["sha256"] != sha256_json(payload) or payload["model"] != "planetary_terrain_v3"
            or payload["geology_profile"]["source"] != source):
        raise ConfigError("frozen geology does not match this world revision and environment")
    return payload
