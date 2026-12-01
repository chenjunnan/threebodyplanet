"""Read-only visible-band optics for archived and parameterized surface views."""
from __future__ import annotations

import math
from dataclasses import dataclass
from functools import lru_cache
from importlib.resources import files

import numpy as np

from threebody.common.json import sha256_json
from threebody.physics.environment.integrated_models import GAS_MOLAR_MASS_KG_MOL

MODEL_ID = "atmospheric_optics_v3"
SCHEMA_VERSION = "atmospheric-optics-v3.0.0"
SPECTRAL_REFERENCE_SHA256 = "41418213178aa81ebb8be670f432e065f8ebbf28461eea8e91acdfd6ae757170"
AVOGADRO = 6.02214076e23
GAS_R = 8.31446261815324
SIGMA = 5.670374419e-8
PLANCK_H = 6.62607015e-34
LIGHT_SPEED = 299792458.0
BOLTZMANN = 1.380649e-23
# Experimental polarizability volumes (NIST CCCBDB), in cubic ångström.
POLARIZABILITY_A3 = {
    "nitrogen": 1.710, "oxygen": 1.562, "carbon_dioxide": 2.507,
    "nitrogen_dioxide": 2.910, "methane": 2.448, "sulfur_dioxide": 3.882,
    "water_vapor": 1.501, "hydrogen": 0.787, "helium": 0.208,
    "ammonia": 2.103, "argon": 1.664,
}
# Measured 532 nm Rayleigh anchors (Sneep & Ubachs 2005, Table 2).
RAYLEIGH_532_M2 = {
    "nitrogen": 5.10e-31, "carbon_dioxide": 12.4e-31,
    "methane": 12.47e-31, "argon": 4.45e-31,
}
XYZ_TO_SRGB = np.array([
    [3.24096994, -1.53738318, -0.49861076],
    [-0.96924364, 1.87596750, 0.04155506],
    [0.05563008, -0.20397696, 1.05697151],
])
VISIBLE_STELLAR_FLOOR_W_M2 = 1.0e-9
DISK_NODES, DISK_WEIGHTS = np.polynomial.legendre.leggauss(24)
PATH_NODES, PATH_WEIGHTS = np.polynomial.legendre.leggauss(48)


@dataclass(frozen=True)
class OpticalAtmosphere:
    surface_pressure_pa: float
    gas_pressure_pa: float
    temperature_k: float | None
    gravity_m_s2: float
    mole_fractions: dict[str, float]
    mean_molar_mass_kg_mol: float | None = None
    cloud_fraction: float | None = None
    source_flags: tuple[str, ...] = ()


@dataclass(frozen=True)
class OpticalStar:
    id: str
    luminosity_w: float
    radius_m: float
    position_enu_m: tuple[float, float, float]


@lru_cache(maxsize=1)
def spectral_data() -> np.ndarray:
    with files("threebody.resources").joinpath("atmospheric_optics_v3.csv").open() as table:
        data = np.loadtxt(table, delimiter=",", skiprows=1)
    data.setflags(write=False)
    return data


@lru_cache(maxsize=len(POLARIZABILITY_A3))
def gas_cross_sections_m2(gas: str) -> tuple[np.ndarray, np.ndarray]:
    wavelength_nm, _, _, _, no2, so2 = spectral_data().T
    if gas in RAYLEIGH_532_M2:
        rayleigh = RAYLEIGH_532_M2[gas] * (532.0 / wavelength_nm) ** 4
    else:
        # Isotropic dipole approximation using the static polarizability volume.
        rayleigh = (128 * math.pi**5 / 3) * (POLARIZABILITY_A3[gas] * 1.0e-30) ** 2 / (
            wavelength_nm * 1.0e-9
        ) ** 4
    if gas == "nitrogen_dioxide":
        absorption = no2
    elif gas == "sulfur_dioxide":
        absorption = so2
    else:
        absorption = np.zeros_like(wavelength_nm)
    rayleigh.setflags(write=False)
    absorption.setflags(write=False)
    return rayleigh, absorption


def stellar_local_frame(
    axis_inertial: tuple[float, float, float] | np.ndarray,
    latitude_rad: float, longitude_phase_rad: float,
) -> np.ndarray:
    """Rows transform inertial vectors to the observer's east/up/north frame."""
    axis = np.asarray(axis_inertial, dtype=float)
    axis = axis / np.linalg.norm(axis)
    reference = np.array([1., 0., 0.]) if abs(axis[0]) < .9 else np.array([0., 1., 0.])
    e0 = reference - axis * (reference @ axis)
    e0 /= np.linalg.norm(e0)
    e1 = np.cross(axis, e0)
    angle = longitude_phase_rad
    east = -math.sin(angle) * e0 + math.cos(angle) * e1
    radial = math.cos(angle) * e0 + math.sin(angle) * e1
    up = math.cos(latitude_rad) * radial + math.sin(latitude_rad) * axis
    north = np.cross(up, east)
    return np.stack((east, up, north))


def air_mass(
    elevations_rad: np.ndarray, radius_m: float, height_m: float, scale_height_m: float,
) -> np.ndarray:
    """Ray column in units of the vertical column at the surface datum."""
    mu = np.sin(elevations_rad)
    observer_radius = radius_m + height_m
    outer_height = 32.0 * scale_height_m
    outer_offset = outer_height * (2.0 * observer_radius + outer_height)
    projected = observer_radius * mu
    root = np.sqrt(projected**2 + outer_offset)
    end = np.where(
        projected >= 0.0, outer_offset / (root + np.maximum(0.0, projected)),
        root - projected,
    )
    distance = (PATH_NODES[None, :] + 1.0) * end[:, None] / 2.0
    radial_delta_squared = distance * (2.0 * projected[:, None] + distance)
    radial_change = radial_delta_squared / (
        np.sqrt(observer_radius**2 + radial_delta_squared) + observer_radius
    )
    density = np.exp(-np.maximum(0.0, height_m + radial_change) / scale_height_m)
    return (density @ PATH_WEIGHTS) * end / (2.0 * scale_height_m)


def disk_rays(
    center_rad: float, angular_radius_rad: float, horizon_rad: float,
) -> tuple[float, np.ndarray, np.ndarray]:
    """Normalized apparent-disc strip quadrature with an analytic horizon cap."""
    ratio = min(1.0, max(-1.0, (center_rad - horizon_rad) / angular_radius_rad))
    if ratio <= -1.0:
        return 0.0, np.empty(0), np.empty(0)
    fraction = (
        math.acos(-ratio) + ratio * math.sqrt(max(0.0, 1.0 - ratio**2))
    ) / math.pi
    half_span = (1.0 + ratio) / 2.0
    y = 1.0 - half_span + half_span * DISK_NODES
    weights = DISK_WEIGHTS * np.sqrt(np.maximum(0.0, 1.0 - y**2))
    weights *= fraction / weights.sum()
    elevations = np.clip(center_rad + angular_radius_rad * y, horizon_rad, math.pi / 2)
    return fraction, elevations, weights


def scatter_fraction(
    tau_rayleigh: np.ndarray, tau_extinction: np.ndarray, incoming: np.ndarray,
    outgoing: float,
) -> np.ndarray:
    """Single-interaction Rayleigh source with attenuation along the escape ray."""
    albedo = np.divide(
        tau_rayleigh, tau_extinction, out=np.zeros_like(tau_rayleigh),
        where=tau_extinction > 0,
    )
    removed = -np.expm1(-incoming[:, None] * tau_extinction)
    return removed * albedo * np.exp(-0.5 * outgoing * tau_extinction)


@lru_cache(maxsize=96)
def blackbody(luminosity_w: float, radius_m: float) -> tuple[float, np.ndarray]:
    """Effective temperature and bolometrically normalized energy in each bin."""
    temperature = (luminosity_w / (4 * math.pi * radius_m**2 * SIGMA)) ** .25
    wavelength = spectral_data()[:, 0] * 1.0e-9
    exponent = PLANCK_H * LIGHT_SPEED / (BOLTZMANN * temperature * wavelength)
    spectrum = (2 * math.pi * PLANCK_H * LIGHT_SPEED**2 / wavelength**5
                / np.expm1(np.minimum(exponent, 700))) / (SIGMA * temperature**4)
    widths = np.full(len(wavelength), 5.0e-9)
    widths[[0, -1]] *= 0.5
    bins = spectrum * widths
    bins.setflags(write=False)
    return temperature, bins


def _encode_srgb(mapped: np.ndarray) -> list[float]:
    return np.where(mapped <= .0031308, 12.92 * mapped, 1.055 * mapped**(1/2.4) - .055).tolist()


def _colors(bins: np.ndarray, exposure: float) -> dict:
    xyz = bins @ spectral_data()[:, 1:4]
    linear = XYZ_TO_SRGB @ xyz
    # Keep unclipped linear RGB for scientific inspection. Display gamut and
    # luminance are separate, with a peak-preserving hue mapping.
    positive = linear.clip(min=0)
    mapped = positive / (exposure + positive.max())
    return {
        "xyz": xyz.tolist(), "linear_srgb": linear.tolist(),
        "display_linear_srgb": mapped.tolist(), "display_srgb": _encode_srgb(mapped),
    }


def _column(
    atmosphere: OpticalAtmosphere, radius_m: float,
) -> tuple[float | None, np.ndarray, np.ndarray, dict, list[str]]:
    gases = atmosphere.mole_fractions
    flags = sorted(set(atmosphere.source_flags))
    rayleigh = np.zeros(len(spectral_data()))
    absorption = rayleigh.copy()
    pressure = atmosphere.gas_pressure_pa
    if pressure <= 0.0:
        return None, rayleigh, absorption, {}, flags
    if atmosphere.temperature_k is None:
        flags.append("MOLECULAR_COLUMN_TEMPERATURE_UNAVAILABLE")
        return None, rayleigh, absorption, {}, flags
    if (
        not math.isfinite(pressure) or atmosphere.gravity_m_s2 <= 0
        or atmosphere.temperature_k <= 0
        or not all(gas in GAS_MOLAR_MASS_KG_MOL and math.isfinite(value) and value >= 0
                   for gas, value in gases.items()) or not sum(gases.values()) > 0
    ):
        raise ValueError("incomplete molecular column inputs")
    total = sum(gases.values())
    fractions = {gas: fraction / total for gas, fraction in gases.items() if fraction > 0}
    molar_mass = atmosphere.mean_molar_mass_kg_mol or sum(
        GAS_MOLAR_MASS_KG_MOL[gas] * fraction for gas, fraction in fractions.items()
    )
    scale = GAS_R * atmosphere.temperature_k / (molar_mass * atmosphere.gravity_m_s2)
    molecules = AVOGADRO * pressure / (molar_mass * atmosphere.gravity_m_s2)
    contributions = {}
    for gas, fraction in fractions.items():
        scattering_xs, absorption_xs = gas_cross_sections_m2(gas)
        column = molecules * fraction
        scattering_depth, absorption_depth = column * scattering_xs, column * absorption_xs
        rayleigh += scattering_depth
        absorption += absorption_depth
        contributions[gas] = {
            "mole_fraction": fraction, "column_molecules_m2": column,
            "tau_rayleigh": scattering_depth.tolist(), "tau_absorption": absorption_depth.tolist(),
        }
    if scale / radius_m > .1:
        flags.append("EXTENDED_ENVELOPE_CONSTANT_GRAVITY_QUALITATIVE_ONLY")
    if atmosphere.surface_pressure_pa > 1.0e6:
        flags.append("HIGH_PRESSURE_NON_IDEAL_EFFECTS_UNRESOLVED")
    if np.max(absorption) > 1.0:
        flags.append("STRONG_ABSORPTION_FIXED_LAB_CROSS_SECTIONS_QUALITATIVE_ONLY")
    if np.max(rayleigh) > 1.0:
        flags.append("OPTICALLY_THICK_MULTIPLE_SCATTERING_UNRESOLVED")
    if fractions.get("water_vapor", 0.0) >= 0.1:
        flags.append("WATER_RICH_VISIBLE_ABSORPTION_BANDS_UNRESOLVED")
    if abs(atmosphere.temperature_k - 295.0) > 50.0 and absorption.max() > 0.0:
        flags.append("ABSORPTION_OUTSIDE_REFERENCE_LAB_TEMPERATURE")
    return scale, rayleigh, absorption, contributions, flags


def atmospheric_optics(
    atmosphere: OpticalAtmosphere, stars: list[OpticalStar], *,
    radius_m: float, observer_height_m: float,
    view_direction: tuple[float, float, float] = (0.0, 1.0, 0.0),
    source: dict | None = None,
) -> dict:
    """Evaluate a molecular column and a directional sky at one observer point."""
    height = max(0.0, observer_height_m)
    horizon = -math.acos(radius_m / (radius_m + height))
    view = np.asarray(view_direction, dtype=float)
    view = view / np.linalg.norm(view)
    scale, rayleigh, absorption, contributions, flags = _column(atmosphere, radius_m)
    extinction = rayleigh + absorption
    unavailable = (
        "SUPERCRITICAL_WATER_UNCERTAIN" in flags
        or (atmosphere.gas_pressure_pa <= 0.0 < atmosphere.surface_pressure_pa)
        or (scale is None and atmosphere.gas_pressure_pa > 0.0)
    )
    if unavailable:
        flags.append("MOLECULAR_DISPLAY_UNAVAILABLE_FOR_UNRESOLVED_ENVELOPE")
    if observer_height_m < 0.0:
        flags.append("ATMOSPHERIC_DATUM_USED_BELOW_REFERENCE_RADIUS")
    view_altitude = max(horizon, math.asin(float(np.clip(view[1], -1., 1.))))
    outgoing = 0.0 if scale is None else air_mass(
        np.array([view_altitude]), radius_m, height, scale,
    )[0]
    sky = np.zeros(len(rayleigh))
    star_results = []
    for star in stars:
        position = np.asarray(star.position_enu_m)
        distance = float(np.linalg.norm(position))
        if not 0.0 < star.radius_m < distance or star.luminosity_w <= 0.0:
            raise ValueError("invalid stellar optical geometry or luminosity")
        direction = position / distance
        center = math.asin(float(np.clip(direction[1], -1., 1.)))
        angle = math.asin(star.radius_m / distance)
        if angle > .15:
            flags.append("LARGE_STELLAR_DISK_PLANAR_STRIP_QUADRATURE")
        visible, elevations, weights = disk_rays(center, angle, horizon)
        incoming = (
            np.zeros_like(elevations) if scale is None
            else air_mass(elevations, radius_m, height, scale)
        )
        # Keep geometric blockage independent of the molecular transmission.
        if visible > 0.0 and not unavailable and scale is None:
            transmission = np.ones_like(extinction)
        elif visible > 0.0 and not unavailable:
            transmission = weights @ np.exp(-incoming[:, None] * extinction) / visible
            transmission = np.clip(transmission, 0.0, 1.0)
        else:
            transmission = np.zeros_like(extinction)
        temperature, spectrum = blackbody(star.luminosity_w, star.radius_m)
        incident = spectrum * (star.luminosity_w / (4 * math.pi * distance**2))
        transmitted = incident * transmission
        visible_flux = float(visible * np.sum(transmitted))
        if visible > 0.0 and not unavailable:
            phase = 3.0 / (16.0 * math.pi) * (1.0 + float(direction @ view)**2)
            sky += incident * (weights @ scatter_fraction(
                rayleigh, extinction, incoming, outgoing,
            )) * phase
        star_results.append({
            "id": star.id, "effective_temperature_k": temperature,
            "luminosity_w": star.luminosity_w, "radius_m": star.radius_m,
            "direction_local": direction.tolist(), "distance_m": distance,
            "altitude_rad": center, "angular_radius_rad": angle,
            "geometric_visible_disk_fraction": visible,
            "direct_transmission": (
                transmission.tolist() if visible > 0 and not unavailable else None
            ),
            "disk_integrated_visible_irradiance_w_m2": visible_flux if not unavailable else None,
            "disk_averaged_transmission": (
                float(transmitted.sum() / incident.sum())
                if visible > 0 and not unavailable and incident.sum() > 0 else None
            ),
            "intrinsic": _colors(incident, 40.0),
            "direct": _colors(transmitted, 40.0),
            "display_disk": visible_flux >= VISIBLE_STELLAR_FLOOR_W_M2 and not unavailable,
        })
    if any(
        star["geometric_visible_disk_fraction"] > 0 and star["altitude_rad"] < math.radians(5)
        for star in star_results
    ):
        flags.append("LOW_ELEVATION_REFRACTION_UNRESOLVED")
    sky_colors = _colors(sky, 10.0)
    foreground = np.asarray(sky_colors["display_linear_srgb"])
    for star in star_results:
        # Composite in display-linear space with the remaining display headroom.
        # Extinction cannot cut a dark hole through the foreground sky.
        direct = np.asarray(star["direct"]["display_linear_srgb"])
        star["composited_display_srgb"] = _encode_srgb(foreground + direct * (1.0 - foreground))
    molecules = sum(item["column_molecules_m2"] for item in contributions.values())
    result = {
        "model_id": MODEL_ID, "schema_version": SCHEMA_VERSION,
        "spectral_reference_sha256": SPECTRAL_REFERENCE_SHA256,
        "source": source or {},
        "status": "UNAVAILABLE" if unavailable else "PARAMETERIZED",
        "warnings": sorted(set(flags)),
        "wavelength_m": (spectral_data()[:, 0] * 1.0e-9).tolist(),
        "observer_height_m": observer_height_m, "planet_radius_m": radius_m,
        "horizon_elevation_rad": horizon, "view_direction_local": view.tolist(),
        "surface_pressure_pa": atmosphere.surface_pressure_pa,
        "gas_pressure_pa": atmosphere.gas_pressure_pa, "temperature_k": atmosphere.temperature_k,
        "gravity_m_s2": atmosphere.gravity_m_s2, "scale_height_m": scale,
        "column_molecules_m2": molecules,
        "mean_molar_mass_kg_mol": (
            AVOGADRO * atmosphere.gas_pressure_pa / (molecules * atmosphere.gravity_m_s2)
            if molecules > 0 else None
        ),
        "tau_rayleigh": rayleigh.tolist(), "tau_absorption": absorption.tolist(),
        "tau_extinction": extinction.tolist(), "gases": contributions,
        "cloud_fraction": atmosphere.cloud_fraction, "aerosol_optical_depth": None,
        "particulate_semantics": "SPECTRAL_CLOUD_AND_AEROSOL_OPTICS_UNRESOLVED",
        "stars": star_results,
        "sky": {
            **sky_colors,
            "band_radiance_proxy_w_m2_sr": sky.tolist() if not unavailable else None,
            "radiance_proxy_w_m2_sr": float(sky.sum()) if not unavailable else None,
        },
    }
    result["optics_sha256"] = sha256_json(result)
    return result
