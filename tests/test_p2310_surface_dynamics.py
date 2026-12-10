import math

import pytest

from threebody.physics.environment.liquid_properties import (
    liquid_capabilities,
    pure_liquid_properties,
)
from threebody.physics.environment.wind_waves import dispersion, wind_spectrum


def test_wave_dispersion_resolves_depth_and_capillary_term():
    assert dispersion(1., 9.81, 1000., 0., 90.) == pytest.approx(math.sqrt(9.81))
    assert dispersion(1., 9.81, 1000., 0., .1) < dispersion(1., 9.81, 1000., 0., 90.)
    assert dispersion(800., 9.81, 1000., .072, 2.) > dispersion(800., 9.81, 1000., 0., 2.)
    with pytest.raises(ValueError):
        dispersion(1., 9.81, 1000., .072, math.inf)


def test_surface_spectrum_controls():
    base = dict(east=12., north=0., duration=3600., fetch=1900., gravity=9.81,
                air_density=1.2, water_depth=14., density=1000., viscosity=.001, tension=.072)
    bands, stress = wind_spectrum(**base)
    weaker, weaker_stress = wind_spectrum(**{**base, "fetch": 50.})
    turned, _ = wind_spectrum(**{**base, "east": 0., "north": 12.})
    assert stress == pytest.approx(.22464)
    assert weaker_stress == stress
    assert len(bands) == 16
    assert sum(b["amplitude_m"]**2 for b in bands) > sum(b["amplitude_m"]**2 for b in weaker)
    assert turned[0]["north"] == pytest.approx(bands[0]["east"])
    for updates in ({"air_density": 0.}, {"duration": 0.}, {"east": 0.}, {"water_depth": 0.}):
        assert wind_spectrum(**{**base, **updates}) == ([], 0.)


def test_supplemental_liquid_tables_do_not_admit_nonwater_worlds():
    rows = {r["formula"]: r for r in liquid_capabilities()["liquids"]}
    assert len(rows) == 10
    for name, temperature in [("NH3", 225.), ("CO2", 250.)]:
        result = pure_liquid_properties(name, temperature)
        assert result["quality"] == "EOS_INTERPOLATED"
        assert result["properties"]["saturation_pressure_pa"] > 0
        assert rows[name]["production_status"] == "UNAVAILABLE"
    assert pure_liquid_properties("CO2", 200.)["quality"] == "UNAVAILABLE"
    assert pure_liquid_properties("H2SO4_H2O", 300.)["quality"] == "UNAVAILABLE"
