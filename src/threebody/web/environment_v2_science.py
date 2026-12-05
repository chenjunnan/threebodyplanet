"""P2.3.8 diagnostics bound to a completed world and its archived forcing."""
from __future__ import annotations

import math
from functools import lru_cache

import numpy as np

from threebody.physics.environment.atmospheric_optics import OpticalStar, stellar_local_frame
from threebody.physics.environment.atmospheric_optics_v4 import MODEL_ID, layered_visible_optics
from threebody.physics.environment.liquid_properties import pure_liquid_properties
from threebody.physics.environment.phase_equilibrium import pure_phase_candidates
from threebody.web.atmosphere_column import _geodetic, _sample_column, atmosphere_surface
from threebody.web.integrated_environment_science import (
    _cell_id,
    _point_payload,
    _snapshot_bracket,
)


@lru_cache(maxsize=12)
def game_lighting_spectrum(root, run_id, reader, t_s, lat, lon, height_m, elevation, azimuth):
    """Use the archived terrain elevation as the datum for the local radial column."""
    from threebody.web.planet_scenarios import environment_terrain_height

    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("invalid spectrum location")
    scene = atmosphere_surface(reader, root, run_id)
    params = scene["parameters"]
    surface = float(environment_terrain_height(
        np.array([_geodetic(lat, lon)]), scene["terrain_modes"], scene["terrain_model"],
        params["relief_m"], params["terrain_shape_exponent"],
    )[0])
    return query_spectrum(
        reader, t_s, lat, lon, height_m, elevation, azimuth, include_sky_view=True,
        surface_altitude_m=surface, terrain_sha256=scene["terrain_contract_sha256"],
    )


def query_spectrum(reader, t_s, latitude_deg, longitude_deg, height_m, elevation_deg, azimuth_deg,
                   *, include_sky_view=False, surface_altitude_m=0.0, terrain_sha256=None):
    if not all(math.isfinite(x) for x in (
        t_s, latitude_deg, longitude_deg, height_m, elevation_deg, azimuth_deg,
    )) or not (-90 <= latitude_deg <= 90 and -180 <= longitude_deg <= 180
               and -90 <= elevation_deg <= 90 and -180 <= azimuth_deg <= 180):
        raise ValueError("invalid spectrum query")
    before, after, fraction = _snapshot_bracket(reader, t_s)
    config = reader.config
    sample = reader.forcing.sample(t_s)
    cell_id = _cell_id(latitude_deg, longitude_deg, *reader.manifest["grid"])
    point = _point_payload(reader, before, after, fraction, latitude_deg, longitude_deg)
    status, layers, _, gas, _, _ = _sample_column(
        reader, before.cells[cell_id], after.cells[cell_id], fraction, (
            config.longitude_phase_rad + config.rotation_rate_rad_s * t_s,
            sample.star_direction_inertial, sample.stellar_flux_w_m2,
        ),
    )
    source = {
        "run_id": reader.manifest["run_id"],
        "terrain_sha256": terrain_sha256,
        "initial_sha256": reader.forcing.source_contract["initial_state_sha256"],
        "environment_sha256": reader.manifest["result_sha256"],
        "forcing_sha256": reader.forcing.source_sha256,
        "source_bracket_s": [before.t_s, after.t_s],
        "orbit_bracket_s": list(sample.source_bracket_s),
        "t_s": t_s,
        "latitude_deg": latitude_deg,
        "longitude_deg": longitude_deg,
        "height_m": height_m,
        "optical_surface_altitude_m": surface_altitude_m,
        "cell_id": cell_id,
    }
    fields = point["fields"]
    water = fields["liquid_water"]["value"]
    liquid = (pure_liquid_properties("H2O", fields["surface_temperature"]["value"])
              if water > 0 else {"quality": "NO_ARCHIVED_SURFACE_LIQUID"})
    result = {
        "source": source,
        "atmospheric_composition": point["gas_partial_pressures_pa"],
        "archive_model": reader.manifest["model_id"],
        "phase_diagnostics": pure_phase_candidates(layers, gas),
        "dynamic_chemistry": {"quality": "UNAVAILABLE", "reason": "NO_V2_CHEMISTRY_ARCHIVE"},
        "surface_liquid": {"archived_water_kg_m2": water, "pure_water_reference": liquid},
    }
    view_height_m = height_m - surface_altitude_m
    if (status not in {"PARAMETERIZED", "VACUUM"} or not 0 <= view_height_m <= 100_000
            or status == "PARAMETERIZED" and len(layers) < 2):
        reason = "OUTSIDE_VIEW_HEIGHT_DOMAIN" if not 0 <= view_height_m <= 100_000 else status
        result["optics"] = {"model": MODEL_ID, "quality": "UNAVAILABLE", "reason": reason}
        return result
    frame = stellar_local_frame(
        config.rotation_axis, math.radians(latitude_deg),
        math.radians(longitude_deg) + config.longitude_phase_rad + config.rotation_rate_rad_s * t_s,
    )
    stars = []
    for i, star_radius_m in enumerate(reader.forcing.star_radii_m):
        luminosity = float(reader.forcing.luminosities[i])
        distance = math.sqrt(luminosity / (4 * math.pi * float(sample.stellar_flux_w_m2[i])))
        local = frame @ (sample.star_direction_inertial[i] * distance)
        local[1] -= config.planet_radius_m + height_m
        stars.append(OpticalStar(f"star-{i+1}", luminosity, star_radius_m, tuple(local)))
    elevation, azimuth = map(math.radians, (elevation_deg, azimuth_deg))
    direction = (math.cos(elevation)*math.sin(azimuth), math.sin(elevation),
                 math.cos(elevation)*math.cos(azimuth))
    result["optics"] = layered_visible_optics(
        config.planet_radius_m + surface_altitude_m, view_height_m, layers, gas, stars, direction,
        source, include_sky_view=include_sky_view,
    )
    return result
