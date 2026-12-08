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
