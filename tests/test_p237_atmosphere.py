import math

import pytest

from threebody.web.atmosphere_column import (
    capabilities,
    cloud_band,
    dilute_gas,
    dust_lifting,
    morphology_state,
    profile,
    registry,
    saturation_pa,
    wind_step,
)


def test_versions_and_saturation_reference_ranges():
    species = registry()["species"]
    assert [row["id"] for row in species] == [f"C{i:02}" for i in range(1, 21)]
    assert sum(row["saturation_curve"] is not None for row in species) == 8
    for row in species:
        curve = row["saturation_curve"]
        if curve:
            low, high = curve["T_min_K"], curve["T_max_K"]
            assert saturation_pa(row, low - .01) is None
            assert saturation_pa(row, high + .01) is None
            assert saturation_pa(row, low) < saturation_pa(row, high)
    assert saturation_pa(species[0], 273.16) == pytest.approx(611.657, abs=.2)
    assert saturation_pa(species[2], 194.67) == pytest.approx(101325, abs=4000)
    assert saturation_pa(species[3], 111.66) == pytest.approx(101325, abs=3000)
    assert saturation_pa(species[9], 250) is None


def test_column_pressure_temperature_phase_and_budget():
    air = dict(nitrogen=.79, oxygen=.18, water_vapor=.03)
    args = (air, 6.371e6, 9.81, 7.29e-5, 45, 560)
    state, levels, scale = profile(100000, 290, *args)
    assert state == "PARAMETERIZED" and len(levels) == 32 and scale > 1000
    assert all(a["P_Pa"] > b["P_Pa"] for a, b in zip(levels, levels[1:], strict=False))
    assert levels[-1]["T_K"] < levels[0]["T_K"]
    assert levels[7]["rho_kg_m3"] < levels[0]["rho_kg_m3"]
    assert all(level["N2_s_inv2"] >= 0 for level in levels)
    assert cloud_band(levels, air, None, .3)["quality"] == "UNAVAILABLE"
    assert cloud_band(levels, air, 0, 0)["quality"] == "CLEAR_CONFIRMED"
    accepted = cloud_band(levels, air, .025, .4)
    assert accepted["quality"] == "PARAMETERIZED"
    assert accepted["mass_kg_m2"] == .025 and accepted["coverage"] == .4
    assert accepted["top_agl_m"] > accepted["bottom_agl_m"]
    assert cloud_band(levels, air, .025, .4)["species_candidate"] in {"C01", "C02"}
    assert not dilute_gas(9.23e6, 400, {"carbon_dioxide": 1})
    for pressure, status in [(0, "VACUUM"), (.01, "OUT_OF_DOMAIN"), (9.23e6, "OUT_OF_DOMAIN")]:
        flag, rows, _ = profile(pressure, 400, *args)
        assert flag == status and not rows


def test_wind_linear_limits_and_dust_inventory():
    assert wind_step(0, 0, 2, -1, 0, None, 3) == (6, -3)
    north = wind_step(10, 0, 0, 0, .0001, None, 1000)
    south = wind_step(10, 0, 0, 0, -.0001, None, 1000)
    assert math.hypot(*north) == pytest.approx(10)
    assert north[0] == south[0] and north[1] == -south[1] < 0
    assert wind_step(10, 0, 0, 0, 0, 10, 10)[0] == pytest.approx(10/math.e)
    assert dust_lifting(None, .8, .4, .01, 500) is None
    assert dust_lifting(2, .3, .4, .01, 500) == 0
    assert 0 < dust_lifting(2, .8, .4, .01, 500) < 2


def test_complete_shape_library_gates_do_not_default_to_pass():
    info = capabilities()
    rows = info["morphologies"]["presets"]
    assert len(rows) == 48
    for row in rows:
        assert row["requires"][0] in info["gates"]["gates"]
    water, ice = info["species"][:2]
    assert morphology_state(rows[16], water, {}) == "FAIL"
    assert morphology_state(rows[16], ice, {}) == "UNAVAILABLE"
    evidence = {gate: "PASS" for gate in rows[16]["requires"]}
    assert morphology_state(rows[16], ice, evidence) == "PASS"
