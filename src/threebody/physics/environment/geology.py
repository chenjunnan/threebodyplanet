"""Frozen morphology diagnostics from verified orbit and environment samples."""

from __future__ import annotations

import math
from itertools import islice

import numpy as np

from threebody.physics.environment.integrated_archive import IntegratedEnvironmentArchiveReader

G = 6.67430e-11


def tide_tensor(masses, relative, radius):
    """Point-mass differential acceleration gradient, in inverse seconds squared."""
    masses, relative = np.asarray(masses, dtype=float), np.asarray(relative, dtype=float)
    if (
        masses.shape != (3,)
        or relative.shape[-2:] != (3, 3)
        or not np.isfinite(masses).all()
        or np.any(masses <= 0)
        or not np.isfinite(relative).all()
        or not math.isfinite(radius)
        or radius <= 0
    ):
        raise ValueError("invalid three-star tide inputs")
    distances = np.linalg.norm(relative, axis=-1)
    if np.any(distances < 10 * radius):
        raise ValueError("stellar distance outside linear tide domain (d >= 10R)")
    unit = relative / distances[..., None]
    components = 3 * unit[..., :, None] * unit[..., None, :] - np.eye(3)
    return np.sum(components * (G * masses / distances**3)[..., None, None], axis=-3)


def time_weights(times):
    times = np.asarray(times, dtype=float)
    delta = np.diff(times)
    if len(times) < 2 or not np.isfinite(times).all() or np.any(delta <= 0):
        raise ValueError("geological reference requires ordered, finite time samples")
    weights = np.zeros(len(times))
    weights[:-1] += delta / 2
    weights[1:] += delta / 2
    return weights / np.sum(delta)


def weighted_quantile(values, weights, fraction):
    order = np.argsort(values, axis=0)
    sorted_values = np.take_along_axis(values, order, axis=0)
    expanded = weights.reshape((len(weights),) + (1,) * (values.ndim - 1))
    sorted_weights = np.take_along_axis(np.broadcast_to(expanded, values.shape), order, axis=0)
    index = np.argmax(np.cumsum(sorted_weights, axis=0) >= fraction, axis=0)
    return np.take_along_axis(sorted_values, index[None, ...], axis=0)[0]


def morphology_indices(eta_rms, eta_variation, q, temperature_range, iron, water, ice, melt):
    tide = 1 - math.exp(-math.log1p(eta_rms / 1e-6))
    variation = 1 - math.exp(-math.log1p(eta_variation / 1e-6))
    rotation = min(1.0, q / 0.1)
    thermal = min(1.0, temperature_range / 180.0)
    strength = 0.35 + 0.5 * iron
    erosion = water * (1 - 0.6 * ice)
    glacial = water * ice
    fracture = 0.12 + 0.36 * tide + 0.18 * variation + 0.15 * rotation + 0.19 * thermal
    ruggedness = (
        (0.15 + 0.76 * fracture + 0.09 * strength) * (1 - 0.7 * melt) * (1 - 0.28 * erosion)
    )
    return dict(
        tidalStress=tide,
        tidalVariation=variation,
        rotationalStress=rotation,
        thermalCycle=thermal,
        fracture=fracture,
        crustStrengthPrior=strength,
        volcanicPrior=(0.13 + 0.7 * tide + 0.17 * melt),
        erosionPrior=erosion,
        glacialPrior=glacial,
        ruggedness=ruggedness,
    )


def geological_profile(reader: IntegratedEnvironmentArchiveReader) -> dict:
    config, orbit = reader.config, reader.forcing
    thermal_times, temperatures, ice_columns, water_columns, magma = [], [], [], [], []
    start = reader.manifest["coverage_s"][0]
    for sample in islice(reader.iter_snapshots(), 512):
        if sample.t_s > start + 30 * 86400 and len(thermal_times) >= 2:
            break
        thermal_times.append(sample.t_s)
        temperatures.append([cell.surface_temperature_k for cell in sample.cells])
        ice_columns.append([cell.ice_kg_m2 for cell in sample.cells])
        # The environment's phase diagnostics count retained runoff as liquid.
        water_columns.append([cell.liquid_water_kg_m2 + cell.runoff_kg_m2 for cell in sample.cells])
        magma.append(np.mean([cell.magma_fraction for cell in sample.cells]))
    thermal_weights = time_weights(thermal_times)
    start, end = thermal_times[0], thermal_times[-1]
    mask = (orbit.times_s > start) & (orbit.times_s < end)
    times = np.concatenate(([start], orbit.times_s[mask], [end]))
    weights = time_weights(times)
    relative = np.array(
        [
            np.interp(times, orbit.times_s, orbit.relative_positions_m[:, star, axis])
            for star in range(3)
            for axis in range(3)
        ]
    ).T.reshape(-1, 3, 3)
    contact_radii = config.planet_radius_m + np.asarray(orbit.star_radii_m)
    if np.any(np.linalg.norm(relative, axis=-1) <= contact_radii):
        raise ValueError("stellar contact invalidates geological reference")
    radius, gravity = config.planet_radius_m, config.surface_gravity_m_s2
    tensor = tide_tensor(orbit.stellar_masses_kg, relative, radius)
    omega = config.rotation_rate_rad_s
    q = omega**2 * radius / gravity
    if not 0 <= q < 0.1:
        raise ValueError("rotation outside small-topography approximation")
    z = np.asarray(config.rotation_axis)
    seed_axis = np.eye(3)[0 if abs(z[0]) < 0.9 else 1]
    x = seed_axis - z * float(seed_axis @ z)
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    phase = omega * times + config.longitude_phase_rad
    east = np.cos(phase)[:, None] * x + np.sin(phase)[:, None] * y
    north = np.cross(z, east)
    basis = np.stack([east, north, np.broadcast_to(z, east.shape)], axis=-1)
    body_tensor = np.swapaxes(basis, -1, -2) @ tensor @ basis
    eigenvalues, axes = np.linalg.eigh(body_tensor)
    dominant = np.argmax(np.abs(eigenvalues), axis=1)
    eta = np.max(np.abs(eigenvalues), axis=1) * radius / gravity
    peak = int(np.argmax(eta))
    mean_tensor = np.tensordot(weights, body_tensor, axes=1)
    variation = np.linalg.norm(body_tensor - mean_tensor, ord=2, axis=(-2, -1))
    eta_rms = float(np.sqrt(weights @ eta**2))
    variability = float(radius / gravity * np.sqrt(weights @ variation**2))

    temp = np.asarray(temperatures)
    span = weighted_quantile(temp, thermal_weights, 0.95) - weighted_quantile(
        temp, thermal_weights, 0.05
    )
    ice, water = np.asarray(ice_columns), np.asarray(water_columns)
    melt = float(thermal_weights @ np.asarray(magma))
    inventory = float(thermal_weights @ np.mean(water + ice, axis=1))
    ice_fraction = float(thermal_weights @ np.mean(ice, axis=1)) / inventory if inventory else 0.0
    iron = sum(
        entry.mass_fraction
        for entry in config.material_profile.components
        if entry.material_id == "iron_nickel"
    )
    return {
        "model": "geological_profile_v1",
        "semantics": "ARCHIVED_DIAGNOSTICS_AND_PROCEDURAL_PRIORS_NO_TECTONIC_INFERENCE",
        "window_s": [start, end],
        "thermal_window_s": [thermal_times[0], thermal_times[-1]],
        "tide": {
            "eta_rms": eta_rms,
            "eta_max": float(eta[peak]),
            "eta_p95": float(weighted_quantile(eta, weights, 0.95)),
            "eta_max_step_rate_s_inv": float(np.max(np.abs(np.diff(eta) / np.diff(times)))),
            "tensor_variation_rms_eta": variability,
            "sample_count": len(times),
            "max_sample_gap_s": float(np.max(np.diff(times))),
            "peak_body_fixed_tensor_s_inv2": body_tensor[peak].tolist(),
            "peak_body_fixed_principal_axis": axes[peak, :, dominant[peak]].tolist(),
        },
        "thermal": {
            "area_time_mean_k": float(thermal_weights @ np.mean(temp, axis=1)),
            "max_local_p95_minus_p05_k": float(np.max(span)),
            "median_local_p95_minus_p05_k": float(np.median(span)),
            "max_step_rate_k_s": float(
                np.max(np.abs(np.diff(temp, axis=0)) / np.diff(thermal_times)[:, None])
            ),
            "sample_count": len(thermal_times),
            "max_sample_gap_s": float(max(np.diff(thermal_times))),
            "water_supported_freezing_crossings": int(
                np.count_nonzero(
                    ((temp[1:] >= 273.15) != (temp[:-1] >= 273.15))
                    & ((ice[1:] + ice[:-1] + water[1:] + water[:-1]) > 0)
                )
            ),
        },
        "rotation_parameter_q": q,
        "surface_gravity_m_s2": gravity,
        "condensed_water_column_kg_m2": inventory,
        "condensed_ice_fraction": ice_fraction,
        "magma_fraction": melt,
        "iron_mass_fraction_prior": iron,
        "indices": morphology_indices(
            eta_rms,
            variability,
            q,
            float(np.median(span)),
            iron,
            min(1.0, inventory / 500000),
            ice_fraction,
            melt,
        ),
    }
