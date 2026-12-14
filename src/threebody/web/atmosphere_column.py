"""Read-only vertical diagnostic above the archived M7.3 surface column."""
from __future__ import annotations

import cmath
import json
import math
from functools import lru_cache
from importlib.resources import files

import numpy as np

from threebody.common.json import sha256_json
from threebody.physics.environment.atmospheric_optics import stellar_local_frame
from threebody.physics.environment.integrated_models import GAS_MOLAR_MASS_KG_MOL
from threebody.physics.environment.parcel_buoyancy import dry_parcel_buoyancy

MODEL = "p237-atmosphere-column-v1"
GAS_R = 8.31446261815324
GAS_KEYS = {
    "H2O": "water_vapor", "CO2": "carbon_dioxide", "CH4": "methane", "NH3": "ammonia",
    "SO2": "sulfur_dioxide", "N2": "nitrogen", "O2": "oxygen",
}
# K and Pa. Used for a deliberately conservative dilute-gas screen, not an EOS.
CRITICAL = {
    "nitrogen": (126.2, 3.40e6), "oxygen": (154.6, 5.04e6), "carbon_dioxide": (304.1, 7.38e6),
    "methane": (190.6, 4.60e6), "ammonia": (405.4, 11.3e6), "sulfur_dioxide": (430.3, 7.88e6),
    "water_vapor": (647.1, 22.06e6), "argon": (150.7, 4.86e6), "hydrogen": (33.2, 1.30e6),
    "helium": (5.2, .227e6),
}
CP_MOLAR = {
    "nitrogen": 29.1, "oxygen": 29.4, "carbon_dioxide": 37.1, "methane": 35.7,
    "ammonia": 35.1, "sulfur_dioxide": 39.9, "water_vapor": 33.6, "argon": 20.8,
    "hydrogen": 28.8, "helium": 20.8, "nitrogen_dioxide": 37.0,
}
USABLE = {"COMPUTED", "PARAMETERIZED"}


@lru_cache(maxsize=1)
def registry():
    resource = files("threebody.web.static").joinpath("species_registry_20.json")
    return json.loads(resource.read_text())


@lru_cache(maxsize=1)
def capabilities():
    static = files("threebody.web.static")
    presets = json.loads(static.joinpath("cloud_shapes_48.json").read_text())
    gates = json.loads(static.joinpath("morphology_gates.json").read_text())
    species = [
        {**row, "live_support": (
            "ARCHIVED_WATER_LAYER_VISUAL" if row["id"] in {"C01", "C02"}
            else "VALID_DIAGNOSTIC" if row["saturation_curve"]
            else row["reference_capability"]
        )}
        for row in registry()["species"]
    ]
    return {"model": MODEL, "species": species, "morphologies": presets, "gates": gates}


def morphology_state(preset, species, evidence):
    """All diagnostic gates must be provided. FAIL outweighs missing evidence."""
    if (species["id"] not in preset["allowed_species_candidates"]
            or species["particle_class"] not in preset["allowed_particle_classes"]
            or (preset["phase_requirement"] != "any_compatible"
                and preset["phase_requirement"] != species["phase"])):
        return "FAIL"
    values = [evidence.get(gate, "UNAVAILABLE") for gate in preset["requires"]]
    if "FAIL" in values:
        return "FAIL"
    return "PASS" if all(value == "PASS" for value in values) else "UNAVAILABLE"


def saturation_pa(species, temperature):
    curve = species.get("saturation_curve")
    t = temperature
    if curve is None or not curve["T_min_K"] <= t <= curve["T_max_K"]:
        return None
    if curve["kind"] == "antoine_bar":
        return 1e5 * 10 ** (curve["A"] - curve["B"] / (t + curve["C"]))
    if curve["kind"] == "murphy_koop_ice":
        return math.exp(9.550426 - 5723.265 / t + 3.53068 * math.log(t) - .00728332 * t)
    return math.exp(
        54.842763 - 6763.22 / t - 4.21 * math.log(t) + .000367 * t
        + math.tanh(.0415 * (t - 218.8))
        * (53.878 - 1331.22 / t - 9.44523 * math.log(t) + .014025 * t)
    )


def dilute_gas(pressure, temperature, mixture):
    # Weight reduced pressure by composition. A low reduced-temperature
    # constituent is screened more strictly to avoid near-condensation misuse.
    return all(
        gas in CRITICAL
        and pressure * fraction / CRITICAL[gas][1]
        < .05 * min(1, (temperature / CRITICAL[gas][0]) ** 2)
        for gas, fraction in mixture.items() if fraction > 0
    )


def wind_step(east, north, ax, ay, coriolis, drag_s, elapsed_s):
    k = complex(0 if drag_s is None else 1 / drag_s, coriolis)
    q = k * elapsed_s
    decay = cmath.exp(-q)
    response = (
        elapsed_s * (1 - q / 2 + q * q / 6) if abs(q) < 1e-4 else (1 - decay) / k
    )
    velocity = complex(east, north) * decay + complex(ax, ay) * response
    return velocity.real, velocity.imag


def dust_lifting(inventory, friction_velocity, threshold, transfer_m2_s, elapsed):
    """Bounded source candidate. The production archive lacks these source inputs."""
    if None in (inventory, friction_velocity, threshold, transfer_m2_s, elapsed):
        return None
    if not all(math.isfinite(x) and x >= 0 for x in (
        inventory, friction_velocity, threshold, transfer_m2_s, elapsed,
    )):
        raise ValueError("invalid dust input")
    return inventory * -math.expm1(-transfer_m2_s * max(0, friction_velocity-threshold) * elapsed)


def profile(pressure, temperature, mixture, radius, gravity, omega, latitude, flux):
    if pressure == 0:
        return "VACUUM", [], None
    if (temperature is None or pressure < .2 or not mixture
            or not dilute_gas(pressure, temperature, mixture)):
        return "OUT_OF_DOMAIN", [], None
    molar = sum(mixture[k] * GAS_MOLAR_MASS_KG_MOL[k] for k in mixture)
    if molar <= 0:
        return "UNAVAILABLE", [], None
    r_spec = GAS_R / molar
    cp = sum(mixture[k] * CP_MOLAR[k] for k in mixture) / molar
    centrifugal = omega**2 * radius * math.cos(math.radians(latitude))**2
    g0 = gravity - centrifugal
    if g0 <= .2 * gravity:
        return "OUT_OF_DOMAIN", [], None
    scale = r_spec * temperature / g0
    top = min(8 * scale, .05 * radius)
    # Dry lapse with a bounded sensitivity to the local archived absorbed
    # flux. Neither the lapse nor the tropopause is an archived observation.
    lapse = g0 / cp * (.48 + .24 * flux / (flux + 550))
    floor = max(45, temperature * .58)
    layers = []
    dz = top / 31
    for i in range(32):
        z = i * dz
        t = max(floor, temperature - lapse * z)
        g = gravity / (1 + z / radius)**2 - centrifugal * (1 + z / radius)
        if i:
            mid = max(floor, temperature - lapse * (z - dz / 2))
            pressure *= math.exp(-.5 * (layers[-1]["gravity_m_s2"] + g) * dz / (r_spec * mid))
        if g <= 0 or pressure < .2 or not dilute_gas(pressure, t, mixture):
            break
        layers.append({
            "z_m": z, "P_Pa": pressure, "T_K": t, "rho_kg_m3": pressure / (r_spec * t),
            "gravity_m_s2": g, "theta_K": t * ((layers[0]["P_Pa"] if i else pressure) / pressure)
            ** (r_spec / cp),
        })
    for i, layer in enumerate(layers):
        if len(layers) < 2:
            layer["N2_s_inv2"] = None
            continue
        lower, upper = layers[max(0, i-1)], layers[min(len(layers)-1, i+1)]
        layer["N2_s_inv2"] = (
            layer["gravity_m_s2"] * (upper["theta_K"] - lower["theta_K"])
            / (layer["theta_K"] * (upper["z_m"] - lower["z_m"]))
        )
    return "PARAMETERIZED", layers, scale


def cloud_band(layers, mixture, condensate, coverage):
    """Map the existing one-column water budget onto a bounded display profile."""
    if not layers or condensate is None or coverage is None:
        return {"quality": "UNAVAILABLE"}
    if condensate == 0 or coverage == 0:
        return {"quality": "CLEAR_CONFIRMED", "mass_kg_m2": condensate, "coverage": coverage}
    water = mixture.get("water_vapor")
    if water is None or water <= 0:
        return {"quality": "UNAVAILABLE"}
    group = []
    for layer in layers:
        key = "C01" if layer["T_K"] >= 273.16 else "C02"
        sat = saturation_pa(registry()["species"][int(key[1:]) - 1], layer["T_K"])
        if sat is not None and water * layer["P_Pa"] >= sat:
            if group and group[-1][1] != key:
                break
            group.append((layer, key))
        elif group:
            break
    if not group:
        return {"quality": "UNAVAILABLE", "reason": "archived mass without supported phase layer"}
    bottom = group[0][0]["z_m"]
    # Keep only the first, shallow part of a well-mixed saturation candidate.
    # The archive supplies neither vertical mass profile nor ice/liquid split.
    top = min(group[-1][0]["z_m"] + layers[1]["z_m"], bottom + 1.7 * layers[1]["z_m"])
    radius_m = 12e-6 if group[0][1] == "C01" else 28e-6
    rho_particle = 1000 if group[0][1] == "C01" else 917
    return {
        "quality": "PARAMETERIZED", "species_candidate": group[0][1],
        "mass_kg_m2": condensate, "bottom_agl_m": bottom, "top_agl_m": top,
        "coverage": coverage, "mass_profile": "uniform_within_diagnostic_band",
        "optical_depth_visual": 1.5 * condensate / (radius_m * rho_particle),
    }


def source_value(first, second, fraction, name, status):
    if first.quality[status] not in USABLE or second.quality[status] not in USABLE:
        return None
    a, b = getattr(first, name), getattr(second, name)
    return None if a is None or b is None else a + (b-a) * fraction


def _sample_column(reader, cell_a, cell_b, fraction, stars):
    cfg = reader.config
    lat, lon = cell_a.latitude_deg, cell_a.longitude_deg
    mixture = {
        gas: value + (cell_b.gas_mole_fractions[gas]-value) * fraction
        for gas, value in cell_a.gas_mole_fractions.items()
    }
    local = stellar_local_frame(cfg.rotation_axis, math.radians(lat), stars[0]+math.radians(lon))
    incidence = np.maximum(0., stars[1] @ local[1]) * stars[2]
    vacuum = cfg.atmosphere.column_mass_kg_m2 == 0 and (
        cell_a.surface_pressure_pa == cell_b.surface_pressure_pa == 0
    )
    p = 0. if vacuum else source_value(cell_a, cell_b, fraction, "surface_pressure_pa",
                                      "surface_pressure_pa")
    if p is None:
        return "UNAVAILABLE", [], None, mixture, incidence.tolist(), False
    quality, layers, scale = profile(
        p, source_value(cell_a, cell_b, fraction, "air_temperature_k", "air_temperature_k"),
        mixture, cfg.planet_radius_m, cfg.surface_gravity_m_s2, cfg.rotation_rate_rad_s,
        lat, float(incidence.sum()) * (1-cfg.bond_albedo),
    )
    phase_ok = (
        all(cell.quality["humidity"] in USABLE for cell in (cell_a, cell_b))
        and all("SUPERCRITICAL_WATER_UNCERTAIN" not in cell.uncertainty_flags
                for cell in (cell_a, cell_b))
    )
    return quality, layers, scale, mixture, incidence.tolist(), phase_ok


def _geodetic(lat, lon):
    phi, lam = np.radians([lat, lon])
    return np.array([math.cos(phi)*math.cos(lam), math.cos(phi)*math.sin(lam), math.sin(phi)])


def _wind_levels(reader, bracket, terrain, columns, index):
    a, b, fraction = bracket
    first, second = a.cells[index], b.cells[index]
    latitude, longitude = first.latitude_deg, first.longitude_deg
    cfg = reader.config
    levels = columns[index][1]
    if columns[index][0] == "VACUUM":
        return {"quality": "VACUUM", "levels": []}
    if not levels:
        return {"quality": "UNAVAILABLE", "levels": []}
    u0 = source_value(first, second, fraction, "eastward_wind_m_s", "wind")
    v0 = source_value(first, second, fraction, "northward_wind_m_s", "wind")
    if u0 is None or v0 is None:
        return {"quality": "UNAVAILABLE", "levels": []}
    # Nearby columns are compared at common geometric altitude above the
    # reference radius. A tangent-plane least squares fit avoids dividing by f.
    direction = _geodetic(latitude, longitude)
    east = np.array([-math.sin(math.radians(longitude)), math.cos(math.radians(longitude)), 0])
    north = np.cross(direction, east)
    vectors = np.array([_geodetic(cell.latitude_deg, cell.longitude_deg) for cell in a.cells])
    nearby = np.argsort(-(vectors @ direction), kind="stable")[1:9]
    offsets = (vectors[nearby]-direction) @ np.stack([east, north]).T * cfg.planet_radius_m
    slope = np.linalg.lstsq(offsets, terrain[nearby]-terrain[index], rcond=None)[0]
    result = [{
        "z_m": 0, "u_m_s": u0, "v_m_s": v0, "quality": "ARCHIVED",
        "orographic_m_s": float(np.clip(np.dot(slope, [u0, v0]), -15, 15)),
    }]
    for i in np.unique(np.linspace(1, len(levels)-1, 4, dtype=int)) if len(levels) > 1 else ():
        current = levels[i]
        altitude = terrain[index] + current["z_m"]
        geometry, pressure_deltas = [], []
        for other, offset in zip(nearby, offsets, strict=True):
            adjacent = columns[other][1]
            if not adjacent:
                continue
            z = [x["z_m"] + terrain[other] for x in adjacent]
            if not z[0] <= altitude <= z[-1]:
                continue
            p = np.interp(altitude, z, [x["P_Pa"] for x in adjacent])
            pressure_deltas.append(p-current["P_Pa"])
            geometry.append(offset)
        row = {"z_m": current["z_m"], "u_m_s": None, "v_m_s": None, "quality": "UNAVAILABLE"}
        if len(geometry) >= 3 and np.linalg.matrix_rank(geometry) == 2:
            acceleration = -np.linalg.lstsq(geometry, pressure_deltas, rcond=None)[0]
            acceleration /= current["rho_kg_m3"]
            f = 2 * cfg.rotation_rate_rad_s * math.sin(math.radians(latitude))
            wind = wind_step(u0, v0, *acceleration, f, 900, 450)
            if math.hypot(*wind) <= 120:
                row.update(u_m_s=wind[0], v_m_s=wind[1], quality="PARAMETERIZED",
                           pressure_gradient_acceleration_m_s2=acceleration.tolist())
        result.append(row)
    stability = {layer["z_m"]: layer["N2_s_inv2"] for layer in levels}
    for lower, upper in zip(result, result[1:], strict=False):
        if upper["u_m_s"] is not None and lower["u_m_s"] is not None:
            upper["shear_s_inv"] = math.hypot(
                upper["u_m_s"]-lower["u_m_s"], upper["v_m_s"]-lower["v_m_s"],
            ) / (upper["z_m"]-lower["z_m"])
            shear = upper["shear_s_inv"]
            if shear > 1e-9 and stability[upper["z_m"]] is not None:
                upper["richardson"] = stability[upper["z_m"]] / shear**2
    return {"quality": "PARAMETERIZED" if any(
        row["quality"] == "PARAMETERIZED" for row in result
    ) else "ARCHIVED", "levels": result}


@lru_cache(maxsize=3)
def cloud_diagnostics(reader, t, terrain_contract, heights):
    from threebody.web.integrated_environment_science import _snapshot_bracket

    a, b, fraction = _snapshot_bracket(reader, t)
    forcing = reader.forcing.sample(t)
    config = reader.config
    stars = (config.longitude_phase_rad + config.rotation_rate_rad_s*t,
             forcing.star_direction_inertial, forcing.stellar_flux_w_m2)
    columns = [_sample_column(reader, x, y, fraction, stars)
               for x, y in zip(a.cells, b.cells, strict=True)]
    grid = []
    for first, second, h, column in zip(a.cells, b.cells, heights, columns, strict=True):
        fields = [
            source_value(first, second, fraction, key, "precipitation")
            for key in ("cloud_water_kg_m2", "cloud_fraction")
        ]
        cloud = cloud_band(column[1], column[3], *fields) if column[5] and len(column[1]) > 1 else {
            "quality": "VACUUM" if column[0] == "VACUUM" else "UNAVAILABLE",
        }
        grid.append({
            "cell_id": first.cell_id, "latitude_deg": first.latitude_deg,
            "longitude_deg": first.longitude_deg, "ground_m": h,
            "wind_east_m_s": source_value(first, second, fraction, "eastward_wind_m_s", "wind"),
            "wind_north_m_s": source_value(first, second, fraction, "northward_wind_m_s", "wind"),
            **cloud,
        })
    result = {
        "model": MODEL, "t_s": t, "coverage_s": reader.manifest["coverage_s"],
        "source_bracket_s": [a.t_s, b.t_s], "environment_sha256": reader.manifest["result_sha256"],
        "terrain_sha256": terrain_contract, "forcing_sha256": reader.forcing.source_sha256,
        "initial_sha256": reader.forcing.source_contract["initial_state_sha256"],
        "grid": reader.manifest["grid"], "cells": grid,
    }
    return result, columns, (a, b, fraction)


@lru_cache(maxsize=12)
def atmosphere_surface(reader, artifact_root, run_id):
    from threebody.web.world_catalog import world_scenario

    initial = max(reader.forcing.coverage_s[0], reader.manifest["coverage_s"][0])
    return world_scenario(artifact_root, run_id, initial)


def atmosphere_diagnostics(reader, scenario, t, latitude, longitude):
    from threebody.web.integrated_environment_science import _cell_id
    from threebody.web.planet_scenarios import environment_terrain_height

    nl, nc = reader.manifest["grid"]
    directions = [_geodetic(math.degrees(math.asin(2*(i+.5)/nl-1)), 360*(j+.5)/nc-180)
                  for i in range(nl) for j in range(nc)]
    parameters = scenario["parameters"]
    heights = environment_terrain_height(
        np.asarray(directions), scenario["terrain_modes"], scenario["terrain_model"],
        parameters["relief_m"], parameters["terrain_shape_exponent"],
    )
    result, columns, bracket = cloud_diagnostics(
        reader, t, scenario["terrain_contract_sha256"], tuple(heights.tolist()),
    )
    index = _cell_id(latitude, longitude, nl, nc)
    status, layers, scale, mixture, incidence, phase_ok = columns[index]
    diagnostics = []
    for layer in layers:
        ratios = {}
        for species in registry()["species"]:
            gas = GAS_KEYS.get(species["gas_key"])
            if gas not in mixture or (gas == "water_vapor" and not phase_ok):
                continue
            p_sat = saturation_pa(species, layer["T_K"])
            if p_sat is not None:
                partial = mixture[gas] * layer["P_Pa"]
                ratios[species["id"]] = {"p_sat_Pa": p_sat, "p_i_Pa": partial,
                                         "S": partial / p_sat, "quality": "VALID_DIAGNOSTIC"}
        diagnostics.append({**layer, "saturation": ratios})
    return {
        **result, "cloud_field_sha256": sha256_json(result),
        "run_id": scenario["run_id"], "world_id": scenario["world_definition_id"],
        "revision_id": scenario["revision_id"], "cell_id": index,
        "column": {"quality": status, "layers": diagnostics, "scale_height_m": scale,
                   "gas_mole_fractions": mixture, "stellar_incident_w_m2": incidence},
        "wind": _wind_levels(reader, bracket, heights, columns, index),
        "dry_parcel_buoyancy": dry_parcel_buoyancy(
            diagnostics, mixture, reader.config.surface_gravity_m_s2,
        ),
        "registry_sha256": sha256_json(registry()),
    }
