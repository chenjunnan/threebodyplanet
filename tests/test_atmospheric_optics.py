from __future__ import annotations

import hashlib
import math
from importlib.resources import files

import numpy as np
import pytest

from threebody.common.json import sha256_json
from threebody.physics.environment.atmospheric_optics import (
    AVOGADRO,
    SIGMA,
    OpticalAtmosphere,
    OpticalStar,
    air_mass,
    atmospheric_optics,
    disk_rays,
    gas_cross_sections_m2,
    scatter_fraction,
    spectral_data,
)

RADIUS_M = 6.371e6


def atmosphere(
    pressure: float, gases: dict[str, float], temperature: float = 288.15,
    flags: tuple[str, ...] = (),
) -> OpticalAtmosphere:
    return OpticalAtmosphere(pressure, pressure, temperature, 9.81, gases, source_flags=flags)


def star(temperature: float, elevation: float, angle: float = .0047) -> OpticalStar:
    radius = 6.96e8
    distance = radius / math.sin(angle)
    return OpticalStar(
        str(temperature), 4 * math.pi * radius**2 * SIGMA * temperature**4, radius,
        (0.0, distance * math.sin(elevation), distance * math.cos(elevation)),
    )


def optics(column: OpticalAtmosphere, stars: list[OpticalStar], **kwargs) -> dict:
    return atmospheric_optics(column, stars, radius_m=RADIUS_M, observer_height_m=0.0, **kwargs)


def test_vacuum_is_transparent_and_makes_no_scattered_light():
    result = optics(atmosphere(0, {}), [star(5800, 1)])
    assert result["aerosol_optical_depth"] is None
    assert result["cloud_fraction"] is None
    assert result["column_molecules_m2"] == 0
    table = files("threebody.resources").joinpath("atmospheric_optics_v3.csv")
    assert result["spectral_reference_sha256"] == hashlib.sha256(table.read_bytes()).hexdigest()
    assert result["sky"]["display_srgb"] == [0, 0, 0]
    observed = result["stars"][0]
    assert observed["direct"] == observed["intrinsic"]
    assert observed["composited_display_srgb"] == observed["direct"]["display_srgb"]
    assert observed["direct_transmission"] == pytest.approx([1] * 81)
    assert observed["effective_temperature_k"] == pytest.approx(5800)
    assert result["optics_sha256"] == sha256_json({
        k: v for k, v in result.items() if k != "optics_sha256"
    })


def test_single_gas_reference_and_fourth_power_blue_enhancement():
    result = optics(atmosphere(101325, {"nitrogen": 1.0}), [])
    wavelength = spectral_data()[:, 0]
    column = AVOGADRO * 101325 / (.0280134 * 9.81)
    assert result["column_molecules_m2"] == pytest.approx(column)
    expected = 5.10e-31 * (532 / wavelength)**4
    assert result["tau_rayleigh"] == pytest.approx(column * expected)
    assert result["tau_absorption"] == [0] * 81
    assert expected[14] / expected[54] == pytest.approx((650 / 450)**4)


def test_mixed_gas_depths_add_and_absorption_parameters_are_wavelength_specific():
    result = optics(atmosphere(101325, {"carbon_dioxide": .8, "nitrogen_dioxide": .2}), [])
    contribution = result["gases"]
    for gas, values in contribution.items():
        rayleigh, absorption = gas_cross_sections_m2(gas)
        assert values["tau_rayleigh"] == pytest.approx(rayleigh * values["column_molecules_m2"])
        assert values["tau_absorption"] == pytest.approx(absorption * values["column_molecules_m2"])
    rayleigh = np.sum([a["tau_rayleigh"] for a in contribution.values()], axis=0)
    absorption = np.sum([a["tau_absorption"] for a in contribution.values()], axis=0)
    assert result["tau_rayleigh"] == pytest.approx(rayleigh)
    assert result["tau_absorption"] == pytest.approx(absorption)
    assert result["tau_extinction"] == pytest.approx(rayleigh + absorption)
    assert absorption[14] > 8 * absorption[54]
    _, sulfur = gas_cross_sections_m2("sulfur_dioxide")
    assert sulfur[2] > 0
    assert sulfur[14] == 0


def test_absorption_never_counts_as_a_scattering_source():
    rayleigh = np.array([.0, .1, .2])
    path = np.array([1., 8., 20.])
    original = scatter_fraction(rayleigh, rayleigh, path, 2.)
    stronger_absorption = scatter_fraction(rayleigh, rayleigh + 1, path, 2.)
    assert np.all(stronger_absorption[:, 0] == 0)
    assert np.all(stronger_absorption[:, 1:] < original[:, 1:])


def test_planck_cie_color_distinguishes_three_stellar_temperatures():
    result = optics(atmosphere(0, {}), [star(t, .8) for t in (3200, 5800, 10500)])
    chromaticity = []
    for source in result["stars"]:
        xyz = source["intrinsic"]["xyz"]
        chromaticity.append(xyz[0] / sum(xyz))
        assert all(0 <= c <= 1 for c in source["intrinsic"]["display_srgb"])
    assert chromaticity[0] > chromaticity[1] + .06 > chromaticity[2] + .1


def test_air_mass_and_transmission_are_continuous_to_the_horizon():
    column = atmosphere(101325, {"nitrogen": 1.0})
    result = optics(column, [star(5800, float(e), 1e-6) for e in np.linspace(0., math.pi/2, 61)])
    values = [item["disk_averaged_transmission"] for item in result["stars"]]
    assert 0 < values[0] < values[-1] < 1
    assert all(a < b for a, b in zip(values, values[1:], strict=False))
    assert max(np.diff(values)) < .12
    assert air_mass(np.array([math.pi / 2]), RADIUS_M, 0, 8400)[0] == pytest.approx(1)
    assert air_mass(np.array([0]), RADIUS_M, 0, 8400)[0] == pytest.approx(34.5, abs=.2)
    assert air_mass(np.array([math.pi / 2]), RADIUS_M, 8400, 8400)[0] == pytest.approx(
        math.exp(-1)
    )
    warm_column = atmosphere(101325, {"nitrogen": 1.0}, temperature=576.3)
    warm = optics(warm_column, [star(5800, 0., 1e-6)])
    assert warm["tau_extinction"] == result["tau_extinction"]
    assert warm["scale_height_m"] == pytest.approx(2 * result["scale_height_m"])
    assert warm["stars"][0]["disk_averaged_transmission"] > values[0]


def test_finite_disk_does_not_flash_at_the_geometric_horizon():
    radius = .14
    elevations = np.linspace(-radius, radius, 121)
    fraction = [disk_rays(e, radius, 0)[0] for e in elevations]
    assert fraction[0] == 0 and fraction[-1] == 1
    assert fraction[60] == pytest.approx(.5)
    assert max(np.diff(fraction)) < .011
    result = optics(atmosphere(0, {}), [star(5800, -radius / 2, radius)])
    observed = result["stars"][0]
    assert 0 < observed["geometric_visible_disk_fraction"] < .5
    assert observed["display_disk"]
    assert observed["disk_averaged_transmission"] == pytest.approx(1)


def test_pressure_composition_view_geometry_and_unavailable_envelopes():
    column = atmosphere(12e6, {"carbon_dioxide": .79, "water_vapor": .2, "nitrogen_dioxide": .01})
    stars = [star(5800, .05)]
    zenith = optics(column, stars)
    horizon = optics(column, stars, view_direction=(0, 0, 1))
    assert zenith["sky"]["radiance_proxy_w_m2_sr"] != horizon["sky"]["radiance_proxy_w_m2_sr"]
    for flag in ("HIGH_PRESSURE", "STRONG_ABSORPTION", "OPTICALLY_THICK", "WATER_RICH"):
        assert any(w.startswith(flag) for w in zenith["warnings"])
    unresolved = OpticalAtmosphere(
        25e6, 0, None, 9.81, {}, source_flags=("SUPERCRITICAL_WATER_UNCERTAIN",),
    )
    unavailable = optics(unresolved, [])
    assert unavailable["status"] == "UNAVAILABLE"
    assert unavailable["sky"]["radiance_proxy_w_m2_sr"] is None
    assert unavailable["sky"]["display_srgb"] == [0, 0, 0]
    dark_star = optics(atmosphere(40e6, {"nitrogen": 1}), [star(5800, .01)])["stars"][0]
    assert dark_star["geometric_visible_disk_fraction"] == 1
    assert not dark_star["display_disk"]
    assert all(a >= b for a, b in zip(
        zenith["stars"][0]["composited_display_srgb"], zenith["sky"]["display_srgb"], strict=True,
    ))
