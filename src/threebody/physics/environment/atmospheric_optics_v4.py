"""Visible-band spherical direct and single-scatter reference for P2.3.8."""
from __future__ import annotations

import math

import numpy as np

from threebody.common.json import sha256_json
from threebody.physics.environment.atmospheric_optics import (
    AVOGADRO,
    GAS_R,
    SPECTRAL_REFERENCE_SHA256,
    XYZ_TO_SRGB,
    OpticalStar,
    _colors,
    blackbody,
    disk_rays,
    gas_cross_sections_m2,
    spectral_data,
)

MODEL_ID = "atmospheric_optics_v4"


def _roots(origin_radius, mu, radius):
    # Avoid subtracting two squared planetary radii at small altitude differences.
    impact = (origin_radius * mu) ** 2 + (radius - origin_radius) * (radius + origin_radius)
    root = np.sqrt(np.maximum(0.0, impact))
    center = -origin_radius * mu
    valid = impact >= 0
    return np.maximum(0.0, center - root), np.maximum(0.0, center + root), valid


def _paths(origin_radius, mu, radii):
    """Lengths through successive shells on the forward, ground-clipped ray."""
    direction = np.atleast_1d(mu)[:, None]
    near, far, visible = _roots(origin_radius, direction, radii[None, :])
    ground = np.where(visible[:, 0:1], near[:, 0:1], np.inf)
    # A tangent touches without entering the opaque planet.
    impact_ground = origin_radius**2 * (1 - direction**2)
    blocked = (direction < 0) & (impact_ground < radii[0] ** 2)
    limit = np.where(blocked, ground, np.inf)
    inside = np.where(visible, np.maximum(0.0, np.minimum(far, limit) - near), 0.0)
    return np.diff(inside, axis=-1)


def sky_view_lut(radial, radii, density, rayleigh, extinction, sources):
    """Directional single-scattered radiance, with denser samples at the horizon."""
    width, height = 64, 32
    azimuth = (np.arange(width) + .5) * (2*math.pi / width)
    vertical = 2 * (np.arange(height) + .5) / height - 1
    elevation = np.sign(vertical) * vertical**2 * math.pi / 2
    rays = np.array(np.broadcast_arrays(
        np.cos(elevation[:, None]) * np.sin(azimuth), np.sin(elevation[:, None]),
        np.cos(elevation[:, None]) * np.cos(azimuth),
    )).reshape(3, -1).T
    values = np.zeros((len(rays), 3))
    if not density.size:
        return width, height, values
    mu = rays[:, 1]
    near, far, _ = _roots(radial, mu[:, None], radii[None, :])
    impact_ground = radial**2 * (1 - mu**2)
    limit = np.where((mu < 0) & (impact_ground < radii[0]**2), near[:, 0], np.inf)
    starts = np.concatenate((near[:, 1:], np.maximum(near[:, 1:], far[:, :-1])), axis=1)
    ends = np.concatenate((np.minimum(far[:, 1:], near[:, :-1]), far[:, 1:]), axis=1)
    # The first interval covers the incoming traverse of a shell. When the
    # ray misses the inner boundary, only the second interval is nonempty.
    ends = np.minimum(ends, limit[:, None])
    view_index, segment = np.nonzero(ends > starts)
    distance = (ends[view_index, segment] + starts[view_index, segment]) / 2
    position = rays[view_index] * distance[:, None]
    position[:, 1] += radial
    point_radius = np.linalg.norm(position, axis=1)
    normals = position / point_radius[:, None]
    reverse = -np.einsum("ij,ij->i", normals, rays[view_index])
    past = np.einsum("ij,j->i", _paths(radial, -mu, radii), density)
    outgoing = np.maximum(0, np.einsum(
        "ij,j->i", _paths(point_radius[:, None], reverse, radii), density,
    ) - past[view_index])
    mass = (ends[view_index, segment] - starts[view_index, segment]) * density[
        segment % len(density)
    ]
    visible_rgb = spectral_data()[:, 1:4] @ XYZ_TO_SRGB.T
    for direction, incident in sources:
        toward = np.einsum("ij,j->i", normals, direction)
        unobscured = (toward >= 0) | (point_radius**2 * (1-toward**2) >= radii[0]**2)
        selected = np.flatnonzero(unobscured)
        incident_scatter = incident * rayleigh
        for offset in range(0, selected.size, 8192):
            active = selected[offset:offset+8192]
            incoming = np.einsum("ij,j->i", _paths(
                point_radius[active, None], toward[active], radii,
            ), density)
            scatter_cos = np.einsum("ij,j->i", rays[view_index[active]], direction)
            factor = mass[active] * (3*(1+scatter_cos**2)/(16*math.pi))
            depths = incoming + outgoing[active]
            spectrum = np.exp(-depths[:, None] * extinction) * incident_scatter
            colors = np.einsum("ij,jk->ik", spectrum, visible_rgb)
            np.add.at(values, view_index[active], colors*factor[:, None])
    return width, height, values


def layered_visible_optics(
    radius_m: float, observer_height_m: float, layers: list[dict],
    mixture: dict[str, float], stars: list[OpticalStar], view_enu, source: dict,
    *, include_sky_view: bool = False,
) -> dict:
    """Integrate molecular extinction across spherical, piecewise-constant layers."""
    height = float(observer_height_m)
    if not math.isfinite(radius_m) or radius_m <= 0 or not 0 <= height <= radius_m:
        raise ValueError("invalid spherical geometry")
    view = np.asarray(view_enu, dtype=float)
    if view.shape != (3,) or not np.all(np.isfinite(view)) or np.linalg.norm(view) == 0:
        raise ValueError("invalid view direction")
    view /= np.linalg.norm(view)
    if layers:
        edges = np.array([layer["z_m"] for layer in layers], dtype=float)
        temperature = np.array([layer["T_K"] for layer in layers])
        pressure = np.array([layer["P_Pa"] for layer in layers])
        if (len(edges) < 2 or edges[0] != 0 or np.any(np.diff(edges) <= 0)
                or np.any(temperature <= 0) or np.any(pressure < 0)
                or not np.all(np.isfinite([edges, temperature, pressure]))
                or any(not math.isfinite(v) or v < 0 for v in mixture.values())
                or not math.isclose(sum(mixture.values()), 1.0, abs_tol=1e-6)):
            raise ValueError("invalid optical column")
        molecular_density = pressure / (GAS_R * temperature) * AVOGADRO
        number_density = (molecular_density[:-1] + molecular_density[1:]) / 2
        rayleigh_xs = np.zeros(len(spectral_data()))
        absorption_xs = rayleigh_xs.copy()
        for species, fraction in mixture.items():
            scattering, absorption = gas_cross_sections_m2(species)
            rayleigh_xs += fraction * scattering
            absorption_xs += fraction * absorption
        radii = radius_m + edges
    else:
        radii = np.array([radius_m])
        number_density = np.empty(0)
        rayleigh_xs = absorption_xs = np.zeros(len(spectral_data()))
    result = []
    total_direct = np.zeros_like(rayleigh_xs)
    total_sky = total_direct.copy()
    # Dipole single-scattering preview uses a homogeneous azimuthal column.
    # Directional source and outgoing attenuation are evaluated per layer.
    radial = radius_m + height
    horizon = -math.acos(radius_m / radial)
    view_distance = _paths(radial, view[1], radii)[0]
    extinction_xs = rayleigh_xs + absorption_xs
    angle_mu = np.clip(view[1], -1, 1)
    sources = []
    for star in stars:
        position = np.array(star.position_enu_m, dtype=float)
        distance = np.linalg.norm(position)
        if (not np.all(np.isfinite(position)) or not 0 < star.radius_m < distance
                or not math.isfinite(star.luminosity_w) or star.luminosity_w <= 0):
            raise ValueError("invalid optical star")
        direction = position / distance
        elevation = math.asin(direction[1])
        angular = math.asin(star.radius_m / distance)
        fraction, angles, weights = disk_rays(elevation, angular, horizon)
        _, bins = blackbody(star.luminosity_w, star.radius_m)
        incident = bins * (star.luminosity_w / (4 * math.pi * distance**2))
        sources.append((direction, incident))
        molecular_column = _paths(radial, np.sin(angles), radii) @ number_density
        rayleigh_depth = molecular_column[:, None] * rayleigh_xs
        absorption_depth = molecular_column[:, None] * absorption_xs
        direct = (weights @ np.exp(-rayleigh_depth - absorption_depth)) * incident
        sky = np.zeros_like(direct)
        # At the tangent, a ray may cross one layer twice. The outgoing term
        # uses the near-to-far path midpoint of each crossing independently.
        for i, (inner, outer, density) in enumerate(zip(
            radii[:-1], radii[1:], number_density, strict=True,
        )):
            if view_distance[i] == 0:
                continue
            near, far, _ = _roots(radial, angle_mu, outer)
            inner_near, inner_far, inner_hit = _roots(radial, angle_mu, inner)
            if inner_hit and inner_far > 0:
                intervals = ((near, min(far, inner_near)), (max(near, inner_far), far))
            else:
                intervals = ((near, far),)
            ground_near, _, ground_hit = _roots(radial, angle_mu, radius_m)
            limit = ground_near if angle_mu < 0 and ground_hit else np.inf
            for start, stop in intervals:
                stop = min(stop, limit)
                if stop <= start:
                    continue
                s = (start + stop) / 2
                local_position = np.array([0., radial, 0.]) + s * view
                location_radius = np.linalg.norm(local_position)
                sun_mu = float(local_position @ direction / location_radius)
                if sun_mu < 0 and location_radius**2 * (1-sun_mu**2) < radius_m**2:
                    continue
                incoming = _paths(location_radius, sun_mu, radii)[0] @ number_density
                # Reverse toward the observer and subtract the ray beyond it.
                reverse_mu = -float(local_position @ view / location_radius)
                path_back = _paths(location_radius, reverse_mu, radii)[0]
                path_past_observer = _paths(radial, -view[1], radii)[0]
                outgoing = max(0.0, (path_back - path_past_observer) @ number_density)
                source_phase_sr = 3 * (1 + float(view @ direction)**2) / (16 * math.pi)
                sky += incident * np.exp(-(incoming+outgoing)*extinction_xs) * (
                    (stop-start) * density * rayleigh_xs * source_phase_sr
                )
        total_direct += direct
        total_sky += sky
        center_column = (float(_paths(radial, direction[1], radii)[0] @ number_density)
                         if elevation >= horizon else None)
        result.append({
            "id": star.id,
            "elevation_deg": math.degrees(elevation),
            "visible_disk_fraction": fraction,
            "direction_enu": direction.tolist(),
            "angular_radius_rad": angular,
            "direct_color": _colors(direct, 20.0),
            "incident_color": _colors(incident, 20.0),
            "incident_w_m2_per_bin": incident.tolist(),
            "direct_w_m2_per_bin": direct.tolist(),
            "sky_w_m2_sr_per_bin": sky.tolist(),
            "center_tau_rayleigh": (center_column * rayleigh_xs).tolist()
            if center_column is not None else None,
            "center_tau_absorption": (center_column * absorption_xs).tolist()
            if center_column is not None else None,
        })
    payload = {
        "model": MODEL_ID,
        "quality": "CLEAR_MOLECULAR_SINGLE_SCATTER" if layers else "VACUUM",
        "wavelength_nm": spectral_data()[:, 0].tolist(),
        "stars": result,
        "direct_w_m2_per_bin": total_direct.tolist(),
        "sky_w_m2_sr_per_bin": total_sky.tolist(),
        "direct_color": _colors(total_direct, 20.0),
        "directional_sky_color": _colors(total_sky, 20.0),
        "view_enu": view.tolist(),
        "limitations": {
            key: "UNAVAILABLE" for key in
            ("uv", "near_infrared", "particle_scattering", "multiple_scattering", "refraction")
        },
        "source": {**source, "visible_reference_sha256": SPECTRAL_REFERENCE_SHA256},
    }
    if include_sky_view:
        width, rows, linear = sky_view_lut(
            radial, radii, number_density, rayleigh_xs, extinction_xs, sources,
        )
        payload["sky_view"] = {
            "size": [width, rows], "projection": "AZIMUTH_SIGNED_SQRT_ELEVATION",
            "linear_srgb": linear.ravel().tolist(),
        }
    return {**payload, "optics_sha256": sha256_json(payload)}
