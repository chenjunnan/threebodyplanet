"""Versioned scientific world resources shared by render clients."""
from __future__ import annotations

import math
from hashlib import sha256
from importlib.resources import files
from pathlib import Path
from urllib.parse import quote

import numpy as np

from threebody.common.json import sha256_json
from threebody.web.atmosphere_column import MODEL as ATMOSPHERE_MODEL
from threebody.web.atmosphere_column import atmosphere_diagnostics
from threebody.web.integrated_environment_science import query_integrated_environment_point
from threebody.web.planet_scenarios import environment_terrain_height
from threebody.web.procedural_environment import MODEL as PROCEDURAL_MODEL
from threebody.web.procedural_environment import has_procedural_environment, procedural_environment
from threebody.web.science import BODY_IDS, query_body_metadata
from threebody.web.world_catalog import (
    readiness,
    rock_distribution_prior,
    world_archive,
    world_scenario,
)
from threebody.web.world_definition import load_definition

SCHEMA = "1.0.0"
UNAVAILABLE = {
    "integrated_environment_v2": "NO_V2_CHEMISTRY_ARCHIVE",
    "nonwater_clouds": "NO_VERIFIED_PRODUCTION_SOURCE",
    "nonwater_liquids": "NO_VERIFIED_PRODUCTION_RESERVOIR",
    "global_spectral_optics": "LOCAL_VISIBLE_LIGHT_ONLY",
    "geologic_events": "NO_VERIFIED_EVENT_ARCHIVE",
    "rock_distribution": "NO_ARCHIVED_ROCK_DISTRIBUTION",
}


def world_manifest(root: Path, run_id: str) -> dict:
    ready = readiness(root, run_id)
    if not ready["can_enter_game"]:
        raise ValueError("WORLD_UNAVAILABLE: no verified playable archive")
    archive = world_archive(root, run_id)
    bodies = query_body_metadata(archive.m5a_run_dir)
    config = archive.config
    if (ready["environment_result_sha256"] != archive.manifest["result_sha256"]
            or ready["initial_state_sha256"] != bodies["initial_state_sha256"]):
        raise ValueError("WORLD_SOURCE_CHANGED")
    encoded = quote(run_id, safe="")
    world_url = f"/api/v1/worlds/{encoded}"
    environment_url = f"/api/v1/environment/{encoded}"
    assets = files("threebody.web.static").joinpath("game/art/manifest.json").read_bytes()
    definition = load_definition(root, run_id)
    prior = rock_distribution_prior(definition, ready["terrain_contract_sha256"])
    return {
        "schema_version": SCHEMA,
        "world_id": ready["world_id"],
        "revision_id": ready["revision_id"],
        "run_id": run_id,
        "scientific_model_versions": {
            "orbit": archive.forcing.kind,
            "environment": archive.manifest["model_id"],
            "environment_schema": archive.manifest["schema_version"],
            "atmosphere_diagnostics": ATMOSPHERE_MODEL,
            "optics": "atmospheric_optics_v4",
        },
        "initial_state_sha256": ready["initial_state_sha256"],
        "orbit_sha256": archive.forcing.source_sha256,
        "environment_sha256": ready["environment_result_sha256"],
        "terrain_contract_sha256": ready["terrain_contract_sha256"],
        "scientific_time_range": {
            "start_s": ready["coverage_s"][0], "end_s": ready["coverage_s"][1],
            "time_origin": "M5A_RUN_T0", "interpolation": "ARCHIVE_MODEL_SPECIFIC",
        },
        "planet_parameters": {
            "radius_m": config.planet_radius_m,
            "gravity_m_s2": config.surface_gravity_m_s2,
            "mass_kg": bodies["bodies"][-1]["mass_kg"],
        },
        "stellar_body_ids": list(BODY_IDS[:-1]),
        **({"rock_distribution_prior": prior} if prior else {}),
        "terrain_resources": {"descriptor": f"{world_url}/snapshot"},
        "atmosphere_resources": {"column": f"{environment_url}/atmosphere"},
        "cloud_resources": {
            "field": f"{environment_url}/atmosphere",
            "morphology_diagnostics": f"{environment_url}/cloud-morphology",
        },
        "liquid_resources": {
            "local_water_state": f"{world_url}/snapshot",
            "surface_dynamics": f"{environment_url}/point?surface_dynamics=1",
            "capabilities": "/api/v1/liquids/capabilities",
            **({"closed_water_basin": f"{world_url}/snapshot"}
               if definition and definition.closed_water_basin else {}),
        },
        "weather_resources": {"wind_profile": f"{environment_url}/atmosphere"},
        **({"procedural_environment_resource": {
            "model": PROCEDURAL_MODEL, "uri": f"{world_url}/snapshot",
            "quality": "PROCEDURAL_GAMEPLAY_PRIOR",
        }} if has_procedural_environment(definition) else {}),
        "optics_resources": {"local_visible_spectrum": f"{environment_url}/spectrum"},
        "orbit_resources": {"relative_positions_binary": f"{world_url}/orbit-field"},
        "asset_manifest": {"uri": "/game/art/manifest.json", "sha256": sha256(assets).hexdigest()},
        "available_capabilities": {
            "water_phase_cloud_diagnostics": "PARAMETERIZED_WHERE_SUPPORTED",
            "surface_meteorology": "ARCHIVED",
            "water_surface_dynamics": "PARAMETERIZED_WHERE_SUPPORTED",
            "cloud_morphology_diagnostics": "GATE_EVALUATION_ONLY",
            "molecular_optics": "PARAMETERIZED_WITHIN_VALID_DOMAIN",
        },
        "unavailable_features": UNAVAILABLE.copy(),
    }


def world_snapshot(root: Path, run_id: str, t: float, lat: float, lon: float) -> dict:
    if not all(math.isfinite(x) for x in (t, lat, lon)) or abs(lat) > 90 or abs(lon) > 180:
        raise ValueError("INVALID_COORDINATES")
    manifest = world_manifest(root, run_id)
    scenario = world_scenario(root, run_id, t, lat, lon)
    archive = world_archive(root, run_id)
    if (manifest["orbit_sha256"] != archive.forcing.source_sha256
            or manifest["terrain_contract_sha256"] != scenario["terrain_contract_sha256"]
            or manifest["environment_sha256"] != archive.manifest["result_sha256"]):
        raise ValueError("WORLD_SOURCE_CHANGED")
    derived = archive.environment_dir
    point = query_integrated_environment_point(
        derived, archive.m5a_run_dir, t_s=t, latitude_deg=lat, longitude_deg=lon,
        verified_reader=archive,
    )
    atmosphere = atmosphere_diagnostics(archive, scenario, t, lat, lon)
    sample = archive.forcing.sample(t)
    # Copy the source bracket directly; relative positions stay in metres and
    # use the same linear interpolation as the environment forcing contract.
    bracket = [float(value) for value in sample.source_bracket_s]
    indices = archive.forcing.times_s.searchsorted(bracket)
    positions = archive.forcing.relative_positions_m[indices]
    fraction = (t - bracket[0]) / (bracket[1] - bracket[0]) if bracket[1] > bracket[0] else 0
    relative = positions[0] + (positions[1] - positions[0]) * fraction
    latitude, longitude = math.radians(lat), math.radians(lon)
    radial = np.array([[math.cos(latitude) * math.cos(longitude),
                        math.cos(latitude) * math.sin(longitude), math.sin(latitude)]])
    parameters = scenario["parameters"]
    height = environment_terrain_height(
        radial, scenario["terrain_modes"], scenario["terrain_model"],
        parameters["relief_m"], parameters["terrain_shape_exponent"],
    )
    fields = point["fields"]
    snapshot = {
        "schema_version": SCHEMA,
        "identity": {key: manifest[key] for key in ("world_id", "revision_id", "run_id")},
        "provenance": {key: manifest[key] for key in (
            "initial_state_sha256", "orbit_sha256", "environment_sha256", "terrain_contract_sha256"
        )},
        "valid_time_range": manifest["scientific_time_range"],
        "t_s": t, "latitude_deg": lat, "longitude_deg": lon,
        "orbit": {
            "frame": "PLANET_CENTRED_INERTIAL",
            "body_ids": manifest["stellar_body_ids"],
            "relative_positions_m": relative.tolist(),
            "source_bracket_s": bracket, "interpolation": sample.interpolation,
        },
        "planet": manifest["planet_parameters"],
        "rotation": {
            "axis_inertial_unit": list(archive.config.rotation_axis),
            "rate_rad_s": archive.config.rotation_rate_rad_s,
            "longitude_phase_rad": archive.config.longitude_phase_rad,
        },
        "terrain": {
            **({"rock_distribution_prior": scenario["rock_distribution_prior"]}
               if "rock_distribution_prior" in scenario else {}),
            "height_above_reference_radius_m": float(height[0]),
            "descriptor": {
                "model": scenario["terrain_model"], "modes": scenario["terrain_modes"],
                "relief_m": parameters["relief_m"],
                "shape_exponent": parameters["terrain_shape_exponent"],
                "source_semantics": scenario["terrain_source_semantics"],
            },
        },
        "surface": {"temperature": fields["surface_temperature"],
                    "pressure": fields["surface_pressure"]},
        "atmosphere": atmosphere["column"],
        "clouds": {
            "sha256": atmosphere["cloud_field_sha256"], "cell_id": atmosphere["cell_id"],
            "grid": atmosphere["grid"], "cells": atmosphere["cells"],
        },
        "wind": atmosphere["wind"],
        "liquids": {"water": {key: value for key, value in fields.items()
                             if key.startswith("liquid_water") or key.startswith("ice")},
                    **{key: scenario[key] for key in (
                        "closed_water_basin", "closed_water_basin_status",
                    ) if key in scenario},
                    "nonwater": "UNAVAILABLE"},
        "lighting": {"stellar_incident_w_m2": sample.stellar_flux_w_m2.tolist(),
                     "optics_resource": manifest["optics_resources"]["local_visible_spectrum"]},
    }
    if "procedural_environment_resource" in manifest:
        snapshot["procedural_environment"] = procedural_environment(
            archive, point, t, manifest["world_id"],
        )
    return {**snapshot, "snapshot_sha256": sha256_json(snapshot)}


def orbit_field(root: Path, run_id: str, offset: int, limit: int) -> tuple[dict, bytes]:
    if offset < 0 or not 1 <= limit <= 4096:
        raise ValueError("INVALID_RANGE: limit must be 1–4096 and offset nonnegative")
    manifest = world_manifest(root, run_id)
    forcing = world_archive(root, run_id).forcing
    if manifest["orbit_sha256"] != forcing.source_sha256:
        raise ValueError("WORLD_SOURCE_CHANGED")
    if offset >= len(forcing.times_s):
        raise ValueError("INVALID_RANGE: offset outside archive")
    rows = slice(offset, offset + limit)
    times = forcing.times_s[rows]
    data = np.column_stack((times, forcing.relative_positions_m[rows].reshape(len(times), 9)))
    payload = data.astype("<f8", copy=False).tobytes()
    return {
        "schema_version": SCHEMA, "data_type": "float64", "byte_order": "little",
        "shape": list(data.shape), "axis_order": ["sample", "field"], "compression": "none",
        "units": ["s", *["m"] * 9], "source_sha256": forcing.source_sha256,
        "payload_sha256": sha256(payload).hexdigest(), "offset": offset,
        "total_samples": len(forcing.times_s), "frame": "PLANET_CENTRED_INERTIAL",
        "body_ids": manifest["stellar_body_ids"],
    }, payload
