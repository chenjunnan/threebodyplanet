"""Versioned P2310 gameplay priors evaluated from archived environmental inputs."""

from __future__ import annotations

import math
from hashlib import sha256

import numpy as np

from threebody.physics.environment.geology import tide_tensor
from threebody.physics.environment.liquid_properties import pure_liquid_properties

MODEL = "p2310_procedural_environment_v1"
LIQUIDS = {"methane": "CH4", "ammonia": "NH3", "carbon_dioxide": "CO2"}


def _unit(value: float) -> float:
    return min(1.0, max(0.0, value))


def draw_uniform(seed: str, cell_id: int, window: int, process: str) -> float:
    key = f"{MODEL}:{seed}:{cell_id}:{window}:{process}".encode()
    # Keep 53 exactly representable random bits so the draw is always below one.
    return (int.from_bytes(sha256(key).digest()[:8], "big") >> 11) / 2**53


def liquid_candidates(temperature_k, pressure_pa, partial_pressures_pa):
    if temperature_k is None or pressure_pa is None:
        return {"status": "UNAVAILABLE", "candidates": []}
    if pressure_pa == 0:
        return {"status": "VACUUM", "candidates": []}

    candidates = []
    for gas, formula in LIQUIDS.items():
        partial = partial_pressures_pa.get(gas, 0.0)
        if partial <= 0:
            continue
        reference = pure_liquid_properties(formula, temperature_k)
        candidate = {"formula": formula, "partial_pressure_pa": partial}
        if reference["quality"] != "EOS_INTERPOLATED":
            candidates.append({**candidate, "status": reference["reason"]})
            continue
        properties = reference["properties"]
        saturation = properties["saturation_pressure_pa"]
        ratio = partial / saturation
        candidates.append({
            **candidate,
            "status": "CONDENSATION_PLAUSIBLE" if ratio >= 1 else "BELOW_PURE_SATURATION",
            "pure_saturation_pressure_pa": saturation,
            "partial_to_saturation_ratio": ratio,
            "saturated_pure_density_kg_m3": properties["density_kg_m3"],
            "source_sha256": reference["source_sha256"],
        })
    return {
        "status": "PURE_SATURATION_PROXY",
        "temperature_k": temperature_k,
        "total_pressure_pa": pressure_pa,
        "candidates": candidates,
        "surface_liquid_inventory_kg": None,
    }


def weather_prior(temperature_k, pressure_pa, humidity, vapor_kg_m2, incident_w_m2,
                  cloud_draw, rain_draw):
    if pressure_pa == 0:
        return {"status": "VACUUM"}
    if None in (temperature_k, pressure_pa, humidity, vapor_kg_m2):
        return {"status": "UNAVAILABLE"}

    # Relative humidity supplies the water constraint. Solar input and a mild
    # temperature range only modulate the procedural chance.
    moisture = _unit(humidity) * vapor_kg_m2 / (1.0 + vapor_kg_m2)
    heating = _unit(incident_w_m2 / 700.0) * _unit((temperature_k - 250.0) / 55.0)
    cloud_probability = _unit(moisture * (0.60 + 0.35 * heating))
    rain_probability_if_cloudy = _unit((moisture - 0.55) / 0.45) * (0.25 + 0.55 * heating)
    cloudy = cloud_draw < cloud_probability
    wet = cloudy and rain_draw < rain_probability_if_cloudy
    state = "CLEAR"
    if wet:
        state = "SNOW_LIKE" if temperature_k < 273.15 else "RAIN_LIKE"
    elif cloudy:
        state = "CLOUDY"
    return {
        "status": "PROCEDURAL_WATER_WEATHER",
        "state": state,
        "inputs": {"air_temperature_k": temperature_k, "pressure_pa": pressure_pa,
                   "relative_humidity": humidity, "water_vapor_kg_m2": vapor_kg_m2,
                   "stellar_incident_w_m2": incident_w_m2},
        "cloud_probability": cloud_probability,
        "precipitation_probability_if_cloudy": rain_probability_if_cloudy,
        "draws": {"cloud": cloud_draw, "precipitation": rain_draw},
    }


def volcanic_prior(temperature_k, latitude_rad, up, config, masses, positions, draw, *, cryo):
    if temperature_k is None:
        return {"status": "UNAVAILABLE"}
    radius, gravity = config.planet_radius_m, config.surface_gravity_m_s2
    try:
        tensor = tide_tensor(masses, positions, radius)
    except ValueError:
        return {"status": "OUTSIDE_LINEAR_TIDE_DOMAIN"}
    radial_tide = abs(float(up @ tensor @ up)) * radius / gravity
    rotation = (config.rotation_rate_rad_s * math.cos(latitude_rad))**2 * radius / gravity
    tidal_weight = radial_tide / (radial_tide + 1e-6)
    spin_weight = rotation / (rotation + 0.01)
    thermal_weight = (_unit(1.0 - abs(temperature_k - 140.0) / 65.0) if cryo
                      else _unit((temperature_k - 250.0) / 350.0))
    # Weights set game frequency per cell/day. The stellar term is local
    # differential acceleration, not uniform acceleration toward the stars.
    probability = thermal_weight * (0.02 + 0.12 * tidal_weight + 0.06 * spin_weight)
    return {
        "status": "PROCEDURAL_VENT_OCCURRENCE",
        "type": "CRYOVOLCANIC" if cryo else "MAGMATIC",
        "selected": draw < probability,
        "probability": probability,
        "draw": draw,
        "inputs": {"surface_temperature_k": temperature_k, "radial_tide_over_gravity": radial_tide,
                   "local_centrifugal_over_gravity": rotation},
    }


def local_incident_flux(up, forcing) -> float:
    return float(np.maximum(0.0, forcing.star_direction_inertial @ up) @ forcing.stellar_flux_w_m2)
