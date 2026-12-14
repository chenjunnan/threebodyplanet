"""Archive-bound wave diagnostics for the existing pure-water rendering path."""

from __future__ import annotations

import math

import numpy as np

from threebody.common.json import sha256_json
from threebody.physics.environment.liquid_properties import pure_liquid_properties
from threebody.physics.environment.wind_waves import MODEL, wind_spectrum
from threebody.web.atmosphere_column import _geodetic, atmosphere_surface
from threebody.web.closed_water_basin import basin_level_at
from threebody.web.integrated_environment_science import _point_payload, _snapshot_bracket
from threebody.web.planet_scenarios import environment_terrain_height

USABLE = {"COMPUTED", "PARAMETERIZED"}


def _field(point, name):
    row = point["fields"][name]
    return row["value"] if row["quality"] in USABLE else None


def _move(lat, lon, east, north, radius):
    distance = math.hypot(east, north)
    angle, az = distance/radius, math.atan2(east, north)
    a, b = math.radians(lat), math.radians(lon)
    end = math.asin(max(-1., min(1., math.sin(a)*math.cos(angle)
                                 + math.cos(a)*math.sin(angle)*math.cos(az))))
    longitude = b + math.atan2(math.sin(az)*math.sin(angle)*math.cos(a),
                              math.cos(angle)-math.sin(a)*math.sin(end))
    return math.degrees(end), (math.degrees(longitude)+180.) % 360.-180.


def _coastal_water(scene, lat, lon, east, north):
    radius = scene["radius_m"]
    params = scene["parameters"]
    sea = scene["sea_level_m"]
    if not math.isfinite(sea):
        return None
    speed = math.hypot(east, north)
    u, v = (east/speed, north/speed) if speed else (0., 1.)

    def depths(points):
        basin = scene.get("closed_water_basin")
        local = (basin_level_at(basin, *point) for point in points)
        levels = np.array([sea if level is None else level for level in local])
        return levels - environment_terrain_height(
            np.array([_geodetic(*p) for p in points]), scene["terrain_modes"],
            scene["terrain_model"], params["relief_m"], params["terrain_shape_exponent"],
        )

    nearby = [(lat, lon)] + [
        _move(lat, lon, d*math.sin(bearing), d*math.cos(bearing), radius)
        for d in (10., 35., 100., 220., 500., 1000.)
        for bearing in (i*math.pi/4 for i in range(8))
    ]
    wet = next(((site, depth) for site, depth in zip(nearby, depths(nearby), strict=True)
                if depth > .15), None)
    if wet is None:
        return None
    (water_lat, water_lon), depth = wet
    # A bounded upwind transect stops at the first land sample.
    distances = [25.*i for i in range(1, 81)]
    transect = [_move(water_lat, water_lon, -u*d, -v*d, radius) for d in distances]
    wet_fetch = 0.
    for d, h in zip(distances, depths(transect), strict=True):
        if h <= 0:
            break
        wet_fetch = d
    return water_lat, water_lon, float(depth), wet_fetch


def surface_dynamics(root, run_id, reader, point):
    t_s, lat, lon = (point["query"][k] for k in ("t_s", "latitude_deg", "longitude_deg"))
    scene = atmosphere_surface(reader, root, run_id)
    if not scene.get("water_surface_visible") and not scene.get("has_surface_water"):
        return None
    cfg = reader.config
    identity = {"run_id": run_id, "environment_sha256": reader.manifest["result_sha256"],
                "terrain_sha256": scene["terrain_contract_sha256"], "t_s": t_s}
    if basin := scene.get("closed_water_basin"):
        identity["closed_water_basin_sha256"] = basin["source_sha256"]
    basic = {"model": MODEL, "source": identity}

    def unavailable(reason):
        return {**basic, "quality": "UNAVAILABLE", "reason": reason, "bands": []}

    pressure = _field(point, "surface_pressure")
    air = _field(point, "air_density")
    wind = [_field(point, key) for key in ("eastward_wind", "northward_wind")]
    if scene["atmospheric_inventory_status"] == "VACUUM":
        return {**basic, "quality": "CALM", "reason": "VACUUM", "bands": []}
    temperature = _field(point, "surface_temperature")
    liquid = _field(point, "liquid_water")
    if pressure is None or air is None or None in wind or liquid is None or temperature is None:
        return unavailable("ARCHIVED_INPUT_UNAVAILABLE")
    table = pure_liquid_properties("H2O", temperature)
    if liquid <= 0 or table["quality"] != "EOS_INTERPOLATED":
        return unavailable("LIQUID_INVENTORY_OR_PROPERTIES_UNAVAILABLE")
    prop = table["properties"]
    if pressure < prop["saturation_pressure_pa"] or pressure > 250000:
        return unavailable("OUTSIDE_LOW_PRESSURE_LIQUID_REFERENCE_DOMAIN")
    water = _coastal_water(scene, lat, lon, *wind)
    if water is None:
        return unavailable("NO_WATER_SURFACE_NEAR_OBSERVER")
    water_lat, water_lon, depth, fetch = water
    speed = math.hypot(*wind)
    duration = 0.
    history_t = max(reader.manifest["coverage_s"][0], t_s - 3600.)
    if speed >= .25 and history_t < t_s:
        before, after, fraction = _snapshot_bracket(reader, history_t)
        if after.t_s-before.t_s <= 7200.:
            old = _point_payload(reader, before, after, fraction, lat, lon)
            prev = [_field(old, key) for key in ("eastward_wind", "northward_wind")]
            if None not in prev and math.hypot(*prev) >= .25 and (
                sum(a*b for a, b in zip(wind, prev, strict=True))
                >= .7071*speed*math.hypot(*prev)
            ):
                duration = t_s-history_t
    if speed >= .25 and duration == 0:
        return unavailable("COHERENT_WIND_HISTORY_UNAVAILABLE")
    bands, stress = wind_spectrum(
        east=wind[0], north=wind[1], duration=duration, fetch=fetch,
        gravity=cfg.surface_gravity_m_s2, air_density=air, water_depth=depth,
        density=prop["density_kg_m3"], viscosity=prop["viscosity_pa_s"],
        tension=prop["surface_tension_n_m"],
    )
    result = {**basic, "quality": "PARAMETERIZED_DISPLAY" if bands else "CALM",
              "fluid": "H2O", "latitude_deg": water_lat, "longitude_deg": water_lon,
              "surface_temperature_k": temperature, "bands": bands, "depth_m": depth,
              "fetch_sampled_m": fetch, "wind_duration_s": duration,
              "wind_stress_pa": stress, "coriolis_s_inv":
                  2*cfg.rotation_rate_rad_s*math.sin(math.radians(water_lat)),
              "source_properties_sha256": table["source_sha256"]}
    return {**result, "dynamics_sha256": sha256_json(result)}
