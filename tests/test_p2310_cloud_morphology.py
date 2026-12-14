import pytest

from threebody.web.atmosphere_column import morphology_state, registry
from threebody.web.cloud_morphology import resolve_morphology, shape_config


@pytest.mark.parametrize("preset", shape_config()["presets"], ids=lambda row: row["id"])
def test_per_shape_gate_positive_negative_and_missing_evidence(preset):
    evidence = dict.fromkeys(preset["requires"], "PASS")
    species = next(s for s in registry()["species"]
                   if morphology_state(preset, s, evidence) == "PASS")
    identity = {"world": "test", "revision": "case", "seed": 19, "cell": 4, "epoch": 3}
    selected, rows = resolve_morphology([preset], species, evidence, identity)
    assert selected == preset["id"] and rows[0]["status"] == "PASS"
    for expected, state in [("FAIL", "FAIL"), ("UNAVAILABLE", None)]:
        gates = evidence.copy()
        if state:
            gates["valid_particle_optics"] = state
        else:
            del gates["valid_particle_optics"]
        selected, rows = resolve_morphology([preset], species, gates, identity)
        assert selected is None and rows[0]["status"] == expected


def test_selection_is_stable_against_configuration_order():
    presets = shape_config()["presets"]
    water = next(s for s in registry()["species"] if s["id"] == "C01")
    evidence = {g: "PASS" for p in presets for g in p["requires"]}
    identity = {"world": "test", "revision": "case", "seed": 19, "cell": 4, "epoch": 3}
    output = resolve_morphology(presets, water, evidence, identity)
    assert output[0] is not None
    assert resolve_morphology(presets[::-1], water, evidence, identity) == output


def test_dry_parcel_integrates_sign_changes_but_leaves_moist_gate_unavailable():
    from threebody.physics.environment.parcel_buoyancy import dry_parcel_buoyancy

    layer = [
        {"z_m": 0., "P_Pa": 100000., "T_K": 300.},
        {"z_m": 1000., "P_Pa": 88000., "T_K": 295.},
        {"z_m": 2000., "P_Pa": 78000., "T_K": 270.},
    ]
    result = dry_parcel_buoyancy(layer, {"nitrogen": .79, "oxygen": .20}, 9.81)
    assert result["quality"] == "DRY_PARCEL_REFERENCE"
    assert result["positive_work_j_kg"] > 0 and result["negative_work_j_kg"] > 0
    assert result["moist_convection"] == "UNAVAILABLE"
    assert dry_parcel_buoyancy(layer, {"carbon_dioxide": 1.}, 9.81)["quality"] == "UNAVAILABLE"
    assert dry_parcel_buoyancy(layer[::-1], {"nitrogen": 1.}, 9.81)["quality"] == "UNAVAILABLE"
